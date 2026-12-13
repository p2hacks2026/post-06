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

// AI に考えさせる量。.env の GEMINI_THINKING_LEVEL で変更できます。
// minimal / low / medium / high の順に、出来が良くなりやすいかわりに遅くなります。
export const THINKING_LEVEL = process.env.GEMINI_THINKING_LEVEL || "low";

// 返事が遅いとき、次のモデルにも同時に頼み始めるまでの時間（ミリ秒）。
// 先に返ってきたほうを使い、残りは取り消します。
// 混んでいるときに早く頼みすぎると、1回の変換で Gemini を何回も呼んで回数（無料枠）をすぐ使い切るので、長めに待つ
const HEDGE_DELAY_MS = 8_000;

// 同時に返事を待つモデルは2つまで（混んでいるときに3つ全部へ頼んで、回数を3倍使わないように）
const MAX_PARALLEL = 2;

// 1つのモデルを待つ時間の上限（ミリ秒）。これを過ぎたら諦めて次のモデルへ
const TIMEOUT_MS = 20_000;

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

// Gemini の1日の回数（無料枠）を使い切ったときに、画面に出す案内
// 無料枠は、アメリカ西海岸の0時（日本時間の17時ごろ）に回復します
export const QUOTA_MESSAGE = "今日のAIの利用回数がいっぱいになりました。日本時間の17時ごろに回復します。";

/** 全部のモデルが回数切れ（429）で失敗したか。runWithModels の最後のエラーで判断します */
export function isQuotaError(err) {
  return getStatus(err) === 429;
}

/**
 * エラーを、ログに出しやすい短い文にします（例：「400 API key not valid...」）。
 * @param {unknown} err
 * @returns {string}
 */
export function describeError(err) {
  const status = getStatus(err);
  let message;
  try {
    // Gemini のエラーは、本当の理由が body（JSON の文字列）の中に入っている
    const body = JSON.parse(err?.body);
    message = (Array.isArray(body) ? body[0] : body)?.error?.message;
  } catch {
    // body が JSON でなければ、ふつうのエラーメッセージを使う
  }
  message ??= err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return [status, message.split("\n")[0].slice(0, 150)].filter(Boolean).join(" ");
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
  return runWithModels((model, signal) => generateOnce(model, prompt, { signal }));
}

/**
 * MODELS の順にモデルへ頼み、いちばん先に成功した結果を返します（変換・メロ会話・採点で共通）。
 *
 * 1つ目のモデルに頼み、HEDGE_DELAY_MS たっても返事がなければ次のモデルにも同時に頼みます
 * （同時に待つのは MAX_PARALLEL 個まで）。失敗したときも、すぐ次のモデルに頼みます。
 *
 * @template T
 * @param {(model: string, signal: AbortSignal) => Promise<T>} generate 1つのモデルに頼む処理
 * @param {{ hedgeDelayMs?: number }} [options] 次のモデルにも頼み始めるまでの時間（ミリ秒）
 * @returns {Promise<T>}
 */
export function runWithModels(generate, { hedgeDelayMs = HEDGE_DELAY_MS } = {}) {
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
        (result) => {
          running--;
          if (finished) return;
          console.log(`[gemini] ${model} で成功（${seconds()}秒）`);
          finish(() => resolve(result));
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
          const next = nextIndex < MODELS.length ? "。次のモデルを試します" : "";
          console.warn(`[gemini] ${model} が失敗（${describeError(err)}、${seconds()}秒）${next}`);
          startNext();
        },
      );

      // 返事が遅ければ、次のモデルにも頼み始める（同時に待つのは MAX_PARALLEL 個まで）
      if (running >= MAX_PARALLEL) return;
      hedgeTimer = setTimeout(() => {
        if (nextIndex < MODELS.length) {
          console.warn(`[gemini] ${model} の返事が遅いので、${MODELS[nextIndex]} にも頼みます`);
        }
        startNext();
      }, hedgeDelayMs);
    };

    startNext();
  });
}

/**
 * 1つのモデルに1回だけ頼んで、返ってきた JSON を読んだ結果を返します（予備のモデルは使いません）。
 * @param {string} model モデル名
 * @param {object} params interactions.create に渡す中身（system_instruction・input・response_format など）
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [options]
 * @returns {Promise<any>}
 */
export async function requestInteraction(
  model,
  params,
  { signal = new AbortController().signal, timeoutMs = TIMEOUT_MS } = {},
) {
  const interaction = await getClient().interactions.create(
    { model, ...params },
    {
      // 同じモデルでのやり直しはしない（遅くなるだけなので、すぐ次のモデルへ）
      retries: { strategy: "none" },
      // 「取り消し」と「時間切れ」のどちらかが起きたら止める
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    },
  );

  const outputText = interaction.output_text;
  if (!outputText) {
    throw new Error("Gemini から空の返事が返ってきました");
  }
  return JSON.parse(outputText);
}

/**
 * 1つのモデルに1回だけ頼んで、メロい候補を3つ受け取ります（予備のモデルは使いません）。
 * npm run compare / npm run eval からも使います。
 * @param {string} model モデル名
 * @param {{ systemInstruction: string, input: string }} prompt buildPrompt の結果
 * @param {{ signal?: AbortSignal, thinkingLevel?: string, timeoutMs?: number }} [options]
 * @returns {Promise<string[]>}
 */
export async function generateOnce(
  model,
  { systemInstruction, input },
  { signal, thinkingLevel = THINKING_LEVEL, timeoutMs = TIMEOUT_MS } = {},
) {
  const result = await requestInteraction(
    model,
    {
      system_instruction: systemInstruction,
      input,
      generation_config: {
        temperature: 1.0, // 高めにすると表現のバリエーションが増えます
        thinking_level: thinkingLevel, // 考える量（少ないほど速い）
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
    },
    { signal, timeoutMs },
  );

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
