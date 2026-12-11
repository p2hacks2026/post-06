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

let client: GoogleGenAI | undefined;

function getClient(): GoogleGenAI {
  if (!client) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY が設定されていません（backend/.env を確認してください）");
    }
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

function getStatus(err: unknown): number | undefined {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { status: unknown }).status;
    return typeof status === "number" ? status : undefined;
  }
  return undefined;
}

export async function convertToMelo(text: string): Promise<string[]> {
  const { systemInstruction, input } = await buildPrompt(text);

  let lastError: unknown;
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
      console.warn(`[gemini] ${model} が失敗（${status ?? "timeout等"}）。次のモデルを試します`);
    }
  }
  throw lastError;
}

async function convertWithModel(
  model: string,
  systemInstruction: string,
  input: string,
): Promise<string[]> {
  const interaction = await getClient().interactions.create({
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
  }, { timeout: TIMEOUT_MS, maxRetries: MAX_RETRIES });

  const outputText = interaction.output_text;
  if (!outputText) {
    throw new Error("Gemini から空の返事が返ってきました");
  }

  const parsed: unknown = JSON.parse(outputText);
  const candidates =
    parsed && typeof parsed === "object" && "candidates" in parsed
      ? (parsed as { candidates: unknown }).candidates
      : undefined;

  if (!Array.isArray(candidates)) {
    throw new Error("Gemini の返事に candidates がありません");
  }

  const cleaned = candidates
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.trim())
    .filter((c) => c.length > 0)
    .slice(0, CANDIDATE_COUNT);

  if (cleaned.length < CANDIDATE_COUNT) {
    throw new Error(`候補が ${CANDIDATE_COUNT} つそろいませんでした`);
  }
  return cleaned;
}
