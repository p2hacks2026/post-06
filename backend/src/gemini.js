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

// 1つのモデルにかける時間の上限（ミリ秒）と、同じモデルでのやり直し回数
const TIMEOUT_MS = 15_000;
const MAX_RETRIES = 1;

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
 * @param {string} text ユーザーが入力した文章
 * @returns {Promise<string[]>} 候補3つ
 */
export async function convertToMelo(text) {
  const { systemInstruction, input } = await buildPrompt(text);

  let lastError;
  for (const model of MODELS) {
    try {
      return await convertWithModel(model, systemInstruction, input);
    } catch (err) {
      lastError = err;
      const status = getStatus(err);
      // 時間切れ（status なし）や混雑系なら次のモデルへ。それ以外（キー間違いなど）はすぐ諦める
      if (status !== undefined && !RETRYABLE_STATUS.has(status)) {
        throw err;
      }
      const reason = status ?? (err instanceof Error ? `${err.name}: ${err.message}` : String(err));
      console.warn(`[gemini] ${model} が失敗（${reason}）。次のモデルを試します`);
    }
  }
  throw lastError;
}

async function convertWithModel(model, systemInstruction, input) {
  const interaction = await getClient().interactions.create(
    {
      model,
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
    },
    { timeout: TIMEOUT_MS, maxRetries: MAX_RETRIES },
  );

  const outputText = interaction.output_text;
  if (!outputText) {
    throw new Error("Gemini から空の返事が返ってきました");
  }

  const candidates = JSON.parse(outputText)?.candidates;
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
