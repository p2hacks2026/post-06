// Gemini API を呼び出して、メロい候補を3つ受け取る処理です。

import { GoogleGenAI } from "@google/genai";
import { buildPrompt } from "./prompt.js";

export const CANDIDATE_COUNT = 3;

// 使うモデル。.env の GEMINI_MODEL で変更できます。
// カンマ区切りで複数書くと、前のモデルが混雑・回数制限で失敗したときに次のモデルを試します。
const DEFAULT_MODELS = "gemini-3.5-flash,gemini-3.8-flash,gemini-3.5-flash-lite";
export const MODELS = (process.env.GEMINI_MODEL || DEFAULT_MODELS)
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

// 返事が遅いとき、次のモデルにも同時に頼み始めるまでの時間（ミリ秒）。
// 先に返ってきたほうを使い、残りは取り消します。
const HEDGE_DELAY_MS = 4_000;

// 1つのモデルを待つ時間の上限（ミリ秒）。これを過ぎたら諦めて次のモデルへ
const TIMEOUT_MS = 12_000;

// この HTTP ステータスのときは「混雑・一時的なエラー」とみなして次のモデルを試す
const RETRYABLE_STATUS = new Set([404, 408, 429, 500, 502, 503, 504]);

let client;

function getClient() {
  if (!client) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY が設定されていません（backend/.env を確認してください）");
    }
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

// エラーから HTTP ステータス（429 や 503 など）を取り出す。なければ undefined
function getStatus(err) {
  return typeof err?.status === "number" ? err.status : undefined;
}

/**
 * 文章をメロい文章に変換して、候補を3つ返します。
 *
 * 1つ目のモデルに頼み、HEDGE_DELAY_MS たっても返事がなければ次のモデルにも同時に頼みます。
 * 失敗したときも、すぐ次のモデルに頼みます。いちばん先に成功した答えを使います。
 *
 * @param {string} text ユーザーが入力した文章
 * @returns {Promise<string[]>} 候補3つ
 */
export async function convertToMelo(text) {
  const prompt = await buildPrompt(text);
  return runWithModels((model, signal) => convertWithModel(model, prompt, signal));
}

export function runWithModels(generate) {
  const startedAt = Date.now();
  const seconds = () => ((Date.now() - startedAt) / 1000).toFixed(1);

  return new Promise((resolve, reject) => {
    const controllers = []; // 頼んだ分を、あとで取り消すためのもの
    let nextIndex = 0; // 次に頼むモデルの番号
    let running = 0; // 返事待ちの数
    let finished = false;
    let lastError;
    let hedgeTimer;

    const finish = (callback) => {
      finished = true;
      clearTimeout(hedgeTimer);
      controllers.forEach((c) => c.abort()); // 返事待ちの残りを取り消す
      callback();
    };

    const startNext = () => {
      clearTimeout(hedgeTimer);
      if (finished) return;
      if (nextIndex >= MODELS.length) {
        // もう頼めるモデルがない。全部失敗していたら諦める
        if (running === 0) finish(() => reject(lastError));
        return;
      }

      const model = MODELS[nextIndex++];
      const controller = new AbortController();
      controllers.push(controller);
      running++;

      generate(model, controller.signal).then(
        (candidates) => {
          running--;
          if (finished) return;
          console.log(`[gemini] ${model} で成功（${seconds()}秒）`);
          finish(() => resolve(candidates));
        },
        (err) => {
          running--;
          if (finished) return;
          lastError = err;
          const status = getStatus(err);
          // キーの間違いなど、ほかのモデルでも直らないエラーはすぐ諦める
          if (status !== undefined && !RETRYABLE_STATUS.has(status)) {
            finish(() => reject(err));
            return;
          }
          const reason = status ?? "通信・応答エラー";
          const next = nextIndex < MODELS.length ? "。次のモデルを試します" : "";
          console.warn(`[gemini] ${model} が失敗（${reason}、${seconds()}秒）${next}`);
          startNext();
        },
      );

      // 返事が遅ければ、次のモデルにも頼み始める
      hedgeTimer = setTimeout(() => {
        if (nextIndex < MODELS.length) {
          console.warn(`[gemini] ${model} の返事が遅いので、${MODELS[nextIndex]} にも頼みます`);
        }
        startNext();
      }, HEDGE_DELAY_MS);
    };

    startNext();
  });
}

export async function requestInteraction(model, params, cancelSignal) {
  const interaction = await getClient().interactions.create(
    { model, ...params },
    {
      retries: { strategy: "none" },
      signal: AbortSignal.any([cancelSignal, AbortSignal.timeout(TIMEOUT_MS)]),
    },
  );
  if (!interaction.output_text) {
    throw new Error("Gemini から空の返事が返ってきました");
  }
  return JSON.parse(interaction.output_text);
}

async function convertWithModel(model, { systemInstruction, input }, cancelSignal) {
  const result = await requestInteraction(model, {
    system_instruction: systemInstruction,
    input,
    generation_config: {
      temperature: 1.0, // 高めにすると表現のバリエーションが増えます
      thinking_level: "low", // 考えすぎないようにして、返事を速くします
    },
    // 「candidates に文字列を3つ入れた JSON」で返すように指定します
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: {
        type: "object",
        properties: {
          candidates: {
            type: "array",
            items: { type: "string" },
            minItems: CANDIDATE_COUNT,
            maxItems: CANDIDATE_COUNT,
          },
        },
        required: ["candidates"],
      },
    },
  }, cancelSignal);

  const candidates = result?.candidates;
  if (!Array.isArray(candidates)) {
    throw new Error("Gemini の返事に candidates がありません");
  }

  const cleaned = candidates
    .filter((c) => typeof c === "string")
    .map((c) => c.trim())
    .filter((c) => c.length > 0)
    .slice(0, CANDIDATE_COUNT);

  if (cleaned.length < CANDIDATE_COUNT) {
    throw new Error(`候補が ${CANDIDATE_COUNT} つそろいませんでした`);
  }
  return cleaned;
}
