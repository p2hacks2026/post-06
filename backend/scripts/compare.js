// 1つの文を、いくつかの設定で同時に変換して、出来と時間を比べます。
//   npm run compare -- 明日ひま？
// （Windows の PowerShell では npm.cmd run compare -- 明日ひま？）
//
// 比べる設定は、下の SETUPS を書き換えれば自由に変えられます。
//   prompt   : prompts フォルダのファイル名
//   model    : モデル名（npm run models で一覧が見られます）
//   thinking : 考える量（minimal / low / medium / high）

import "dotenv/config";
import { buildPrompt } from "../src/prompt.js";
import { describeError, generateOnce } from "../src/gemini.js";

const SETUPS = [
  { name: "いまの設定", prompt: "melo.md", model: "gemini-3.5-flash", thinking: "low" },
  { name: "新プロンプト", prompt: "melo-v2.md", model: "gemini-3.5-flash", thinking: "low" },
  { name: "新プロンプト＋よく考える", prompt: "melo-v2.md", model: "gemini-3.5-flash", thinking: "medium" },
  { name: "新プロンプト＋別のモデル", prompt: "melo-v2.md", model: "gemini-3.8-flash", thinking: "low" },
  { name: "新プロンプト＋上位モデル", prompt: "melo-v2.md", model: "gemini-4-hydrogen", thinking: "low" },
];

const TIMEOUT_MS = 60_000; // 比べるときは、遅い設定も最後まで待つ

if (!process.env.GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY が未設定です。backend/.env を作ってください");
  process.exit(1);
}

const text = process.argv.slice(2).join(" ").trim() || "明日ひま？";
console.log(`元の文：${text}\n${SETUPS.length} 通りの設定で同時に変換しています…\n`);

// 全部同時に頼む（1つずつより早く終わる）
const results = await Promise.allSettled(
  SETUPS.map(async (setup) => {
    const startedAt = Date.now();
    const prompt = await buildPrompt(text, setup.prompt);
    const candidates = await generateOnce(setup.model, prompt, {
      thinkingLevel: setup.thinking,
      timeoutMs: TIMEOUT_MS,
    });
    return { candidates, seconds: (Date.now() - startedAt) / 1000 };
  }),
);

results.forEach((result, i) => {
  const s = SETUPS[i];
  console.log(`■ ${s.name}（${s.prompt} / ${s.model} / ${s.thinking}）`);
  if (result.status === "fulfilled") {
    console.log(`  ${result.value.seconds.toFixed(1)}秒`);
    result.value.candidates.forEach((c, n) => console.log(`  ${n + 1}. ${c}`));
  } else {
    console.log(`  失敗：${describeError(result.reason)}`);
  }
  console.log("");
});
