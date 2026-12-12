// テスト用の文（eval/inputs.txt）を全部まとめて変換して、結果を表にします。
// 「プロンプトを直す → 全部試す → 点をつける → また直す」をくり返すための道具です。
//
//   npm run eval                          … いま使っているプロンプト（.env の GEMINI_PROMPT）で試す
//   npm run eval -- melo-mine.md          … prompts/melo-mine.md で試す
//   npm run eval -- melo.md melo-mine.md  … 2つのプロンプトを同じ文で試して比べる
// （Windows の PowerShell では npm.cmd run eval -- melo-mine.md）
//
// 結果は eval/results/ に保存されます（Git には入りません）。
//   日時.csv … Excel で開いて「点」「メモ」を埋める用
//   日時.md  … VS Code などで読む用
//
// 無料枠は「1つのモデルにつき1日の回数」が決まっています。
// 回数制限（429）になったら、次のモデルで続けます（.env の EVAL_MODEL、なければ GEMINI_MODEL の順）。
// 全部のモデルが回数制限になったら、残りは試さずに終わります。

import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildPrompt, PROMPT_NAME } from "../src/prompt.js";
import { describeError, generateOnce, MODELS, THINKING_LEVEL } from "../src/gemini.js";

// テストに使うモデル。.env の EVAL_MODEL に書くと、アプリ本体（GEMINI_MODEL）とは別のモデルでテストできます。
// こうしておくと、テストで回数制限になっても、アプリ本体のモデルの回数は減りません。
const EVAL_MODELS = process.env.EVAL_MODEL
  ? process.env.EVAL_MODEL.split(",").map((m) => m.trim()).filter(Boolean)
  : MODELS;

const INPUTS_FILE = fileURLToPath(new URL("../eval/inputs.txt", import.meta.url));
const RESULTS_DIR = fileURLToPath(new URL("../eval/results/", import.meta.url));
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

// 回数制限（429）になったモデル。以降はそのモデルを使わない
const limitedModels = new Set();

// 1つの文を変換する（失敗したら理由を返す）
async function convert(promptName, text) {
  const prompt = await buildPrompt(text, promptName);
  let lastError = "使えるモデルがありません";
  for (const model of EVAL_MODELS) {
    if (limitedModels.has(model)) continue;
    const startedAt = Date.now();
    try {
      const candidates = await generateOnce(model, prompt, { timeoutMs: TIMEOUT_MS });
      return { candidates, model, seconds: (Date.now() - startedAt) / 1000 };
    } catch (err) {
      lastError = describeError(err);
      // 429＝回数制限、404＝そのモデルが無い → 今回はもうそのモデルを使わない
      if (err?.status === 429 || err?.status === 404) limitedModels.add(model);
      // 混雑（5xx）や時間切れも次のモデルで試す。それ以外（キーの間違いなど）はあきらめる
      const tryNext = [404, 408, 429, 500, 502, 503, 504].includes(err?.status) || err?.name === "TimeoutError";
      if (!tryNext) return { error: lastError, model };
    }
  }
  return { error: `すべてのモデルで失敗：${lastError}` };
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
let markdown = `# メロさテスト ${stamp}\n\nモデル：${EVAL_MODELS.join(" → ")} / 考える量：${THINKING_LEVEL}\n\n`;
// Excel 用の表（1行目は見出し）
const csvRows = [["プロンプト", "#", "場面", "元の文", "候補1", "候補2", "候補3", "点", "メモ", "モデル"]];
markdown += "点のつけ方：送られたらキュンとする＝5、ふつう＝3、変・キザすぎ・意味が変わった＝1\n\n";

for (const promptName of promptNames) {
  console.log(`\n■ ${promptName} で ${inputs.length} 件を変換しています…`);
  const results = await runAll(inputs.map(({ text }) => () => convert(promptName, text)));

  markdown += `## ${promptName}\n\n| # | 場面 | 元の文 | 候補1 | 候補2 | 候補3 | 点 | メモ |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n`;
  results.forEach((r, i) => {
    const { scene, text } = inputs[i];
    const c = r.error ? [`（失敗：${r.error}）`, "", ""] : r.candidates;
    markdown += `| ${i + 1} | ${cell(scene)} | ${cell(text)} | ${c.map(cell).join(" | ")} |  |  |\n`;
    csvRows.push([promptName, i + 1, scene, text, ...c, "", "", r.model ?? ""]);

    console.log(`\n${i + 1}. [${scene}] ${text}`);
    if (r.error) console.log(`   失敗：${r.error}`);
    else r.candidates.forEach((x, n) => console.log(`   ${n + 1}) ${x}`));
  });
  markdown += "\n";
}

await mkdir(RESULTS_DIR, { recursive: true });
// CSV は「"」で囲み、中の「"」は2つにする。先頭の BOM で Excel が日本語を正しく読める
const csv = "\uFEFF" + csvRows.map((row) => row.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\r\n") + "\r\n";
await writeFile(`${RESULTS_DIR}${stamp}.csv`, csv);
await writeFile(`${RESULTS_DIR}${stamp}.md`, markdown);

const failed = csvRows.slice(1).filter((row) => String(row[4]).startsWith("（失敗")).length;
console.log(`\n結果を保存しました：eval/results/${stamp}.csv（Excel で開いて点をつける用）`);
console.log(`                    eval/results/${stamp}.md（読む用）`);
if (failed > 0) {
  console.log(`※ ${failed} 件が失敗しました。429（回数制限）なら、時間をおくか、.env の EVAL_MODEL に別のモデルを足してください。`);
}
