// Gemini API を呼び出して、メロい候補を3つ受け取る処理です。

import { GoogleGenAI } from "@google/genai";
import { buildPrompt } from "./prompt.js";

export const CANDIDATE_COUNT = 3;

// 使うモデル。.env の GEMINI_MODEL で変更できます。
export const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";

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

export async function convertToMelo(text: string): Promise<string[]> {
  const { systemInstruction, input } = await buildPrompt(text);

  const interaction = await getClient().interactions.create({
    model: MODEL,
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
  });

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
