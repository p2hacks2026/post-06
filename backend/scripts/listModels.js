// 自分の API キーで使えるモデルの一覧を表示します： npm run models
import "dotenv/config";
import { GoogleGenAI } from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("GEMINI_API_KEY が未設定です。backend/.env を作ってください");
  process.exit(1);
}

const ai = new GoogleGenAI({ apiKey });
const pager = await ai.models.list();
for await (const model of pager) {
  if (model.supportedActions?.includes("generateContent")) {
    console.log(`${model.name?.replace("models/", "")}\t${model.displayName ?? ""}`);
  }
}
