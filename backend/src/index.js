// サーバー本体です。`npm run dev` で起動します。

import "dotenv/config"; // backend/.env の中身を process.env に読み込む（一番最初に書く）
import express from "express";
import cors from "cors";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";
import { convertToMelo, describeError, isQuotaError, MODELS, QUOTA_MESSAGE, THINKING_LEVEL } from "./gemini.js";
import { PROMPT_NAME } from "./prompt.js";
import { chatRouter } from "./chat.js";
import { usersRouter } from "./users.js";
import { battleRouter } from "./battle.js";
import { ACCESS_CODE, guardAi } from "./guard.js";

const PORT = Number(process.env.PORT) || 3000;
const MAX_TEXT_LENGTH = 500; // 長すぎる入力は断る（API 料金・時間の節約）

// CORS：どのサイト（フロント）からの呼び出しを許可するか。
// .env の CORS_ORIGIN にカンマ区切りで書きます。未設定なら全部許可（開発用）。
const allowedOrigins = (process.env.CORS_ORIGIN ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const app = express();
app.use(cors({ origin: allowedOrigins.length > 0 ? allowedOrigins : true }));
app.use(express.json({ limit: "10kb" }));
// AI を使う API には、合い言葉と使いすぎ防止の守りをつける（guard.js）
app.use("/api/chat", guardAi, chatRouter);
app.post("/api/battle/rooms/:code/start", guardAi);
app.use("/api/battle", battleRouter);
app.use("/api", usersRouter);

// 画面に必要なファイルだけを配信する。
const frontendRoot = fileURLToPath(new URL("../../", import.meta.url));
for (const file of [
  "index.html", "style.css", "script.js", "chat.js", "account.js", "battle.js", "manifest.webmanifest",
  "icons/onetsu-180.png", "icons/onetsu-192.png", "icons/onetsu-512.png",
]) {
  app.get(file === "index.html" ? ["/", "/index.html"] : `/${file}`, (req, res) => {
    // 画面を直したとき、ブラウザが古いファイルを使い続けないように「毎回確認して」と伝える
    res.sendFile(file, { root: frontendRoot, headers: { "Cache-Control": "no-cache" } });
  });
}

// 画面が最初に聞きに来る設定（合い言葉の欄を出すかどうか）
app.get("/api/config", (req, res) => {
  res.json({ accessCode: Boolean(ACCESS_CODE) });
});

// 動作確認用：ブラウザで http://localhost:3000/api/health を開くと確認できます
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", models: MODELS, thinkingLevel: THINKING_LEVEL, prompt: PROMPT_NAME });
});

// メイン API：{ "text": "..." } を受け取り、{ "candidates": [...] } を返します
app.post("/api/convert", guardAi, async (req, res) => {
  const text = req.body?.text;

  if (typeof text !== "string" || text.trim() === "") {
    res.status(400).json({ error: "text（文字列）を送ってください" });
    return;
  }
  if (text.length > MAX_TEXT_LENGTH) {
    res.status(400).json({ error: `text は ${MAX_TEXT_LENGTH} 文字以内にしてください` });
    return;
  }

  try {
    const candidates = await convertToMelo(text.trim());
    res.json({ candidates });
  } catch (err) {
    console.error(`[convert] 変換に失敗しました：${describeError(err)}`);
    if (isQuotaError(err)) {
      res.status(429).json({ error: QUOTA_MESSAGE });
      return;
    }
    res.status(502).json({ error: "メロ変換に失敗しました。時間をおいてもう一度試してください" });
  }
});

// JSON の形が壊れているときなどのエラー（引数が4つあると Express がエラー処理用だと判断します）
app.use((err, req, res, next) => {
  console.warn("[request] リクエストの処理に失敗しました");
  res.status(400).json({ error: "リクエストの形式が正しくありません" });
});

app.listen(PORT, () => {
  console.log(`メロ変換 API 起動: http://localhost:${PORT}`);
  // 同じ Wi-Fi のほかの人は、こちらの住所で開けます
  for (const nets of Object.values(networkInterfaces())) {
    for (const net of nets ?? []) {
      if (net.family === "IPv4" && !net.internal) console.log(`  ほかの人はこちら: http://${net.address}:${PORT}`);
    }
  }
  console.log(ACCESS_CODE ? "  合い言葉: あり（登録した人だけ使えます）" : "  合い言葉: なし（だれでも使えます）");
  console.log(`  モデル: ${MODELS.join(", ")} / 考える量: ${THINKING_LEVEL} / プロンプト: ${PROMPT_NAME}`);
  if (!process.env.GEMINI_API_KEY) {
    console.warn("⚠ GEMINI_API_KEY が未設定です。backend/.env を作ってください");
  }
});
