// テスト用の文（eval/inputs.txt）を全部まとめて変換して、結果を表にします。
// 「プロンプトを直す → 全部試す → 点をつける → また直す」をくり返すための道具です。
//
//   npm run eval                          … いま使っているプロンプト（.env の GEMINI_PROMPT）で試す
//   npm run eval -- melo-mine.md          … prompts/melo-mine.md で試す
//   npm run eval -- melo.md melo-mine.md  … 2つのプロンプトを同じ文で試して比べる
// （Windows の PowerShell では npm.cmd run eval -- melo-mine.md）
//
// 結果は eval/results/ に Markdown の表で保存されます（Git には入りません）。

import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildPrompt, PROMPT_NAME } from "../src/prompt.js";
import { describeError, generateOnce, MODELS, THINKING_LEVEL } from "../src/gemini.js";

const INPUTS_FILE = fileURLToPath(new URL("../eval/inputs.txt", import.meta.url));
const RESULTS_DIR = fileURLToPath(new URL("../eval/results/", import.meta.url));
const MODEL = MODELS[0];
const PARALLEL = 3; // 同時に頼む数（多すぎると 429：回数制限 になりやすい）
const TIMEOUT_MS = 60_000;

if (!process.env.GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY が未設定です。backend/.env を作ってください");
  process.exit(1);
}

const promptNames = process.argv.slice(2).length > 0 ? process.argv.slice(2) : [PROMPT_NAME];

// inputs.txt を「場面」と「文」に分ける
const inputs = (await readFile(INPUTS_FILE, "utf8"))
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"))
  .map((line) => {
    const i = line.search(/[:：]/);
    return i === -1
      ? { scene: "", text: line }
      : { scene: line.slice(0, i).trim(), text: line.slice(i + 1).trim() };
  });

// 1つの文を変換する（失敗したら理由を返す）
async function convert(promptName, text) {
  const startedAt = Date.now();
  try {
    const prompt = await buildPrompt(text, promptName);
    const candidates = await generateOnce(MODEL, prompt, { timeoutMs: TIMEOUT_MS });
    return { candidates, seconds: (Date.now() - startedAt) / 1000 };
  } catch (err) {
    return { error: describeError(err) };
  }
}

// PARALLEL 個ずつ同時に進める
async function runAll(jobs) {
  const results = new Array(jobs.length);
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await jobs[i]();
      done++;
      process.stdout.write(`\r  ${done} / ${jobs.length} 件`);
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  process.stdout.write("\n");
  return results;
}

// 表の中で使えない文字を逃がす
const cell = (s) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");

const stamp = new Date().toISOString().slice(0, 16).replace("T", "_").replace(":", "");
let markdown = `# メロさテスト ${stamp}\n\nモデル：${MODEL} / 考える量：${THINKING_LEVEL}\n\n`;
markdown += "点のつけ方：送られたらキュンとする＝5、ふつう＝3、変・キザすぎ・意味が変わった＝1\n\n";

for (const promptName of promptNames) {
  console.log(`\n■ ${promptName} で ${inputs.length} 件を変換しています…`);
  const results = await runAll(inputs.map(({ text }) => () => convert(promptName, text)));

  markdown += `## ${promptName}\n\n| # | 場面 | 元の文 | 候補1 | 候補2 | 候補3 | 点 | メモ |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n`;
  results.forEach((r, i) => {
    const { scene, text } = inputs[i];
    const c = r.error ? [`（失敗：${r.error}）`, "", ""] : r.candidates;
    markdown += `| ${i + 1} | ${cell(scene)} | ${cell(text)} | ${c.map(cell).join(" | ")} |  |  |\n`;

    console.log(`\n${i + 1}. [${scene}] ${text}`);
    if (r.error) console.log(`   失敗：${r.error}`);
    else r.candidates.forEach((x, n) => console.log(`   ${n + 1}) ${x}`));
  });
  markdown += "\n";
}

await mkdir(RESULTS_DIR, { recursive: true });
const outFile = `${RESULTS_DIR}${stamp}.md`;
await writeFile(outFile, markdown);
console.log(`\n結果を保存しました：eval/results/${stamp}.md`);
console.log("このファイルの「点」と「メモ」の列を埋めて、チームで見せ合ってください。");
