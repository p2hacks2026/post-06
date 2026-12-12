// prompts フォルダのプロンプト（ふだんは melo.md）を読み込んで、Gemini に渡す形に分ける処理です。
// プロンプトの「中身」を変えたいときは、このファイルではなく prompts/melo.md を編集してください。

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const PROMPTS_DIR = fileURLToPath(new URL("../prompts/", import.meta.url));

// 使うプロンプトファイル。.env の GEMINI_PROMPT で変更できます（例：melo-v2.md）
export const PROMPT_NAME = process.env.GEMINI_PROMPT || "melo.md";

const SYSTEM_MARK = "---SYSTEM---";
const USER_MARK = "---USER---";

// 行の頭から終わりまでが mark だけの行（前後の空白はOK）を探す
const markLine = (mark) => new RegExp(`^[ \\t]*${mark}[ \\t]*\\r?$`, "m");

/**
 * プロンプトファイルを読み込み、入力文を埋め込んで返します。
 * @param {string} text ユーザーが入力した文章
 * @param {string} [promptName] prompts フォルダの中のファイル名（省略すると PROMPT_NAME）
 * @returns {Promise<{ systemInstruction: string, input: string }>}
 */
export async function buildPrompt(text, promptName = PROMPT_NAME) {
  // prompts フォルダの外のファイルは読まない（"../" などを防ぐ）
  if (!/^[\w.-]+\.md$/.test(promptName) || promptName.startsWith(".")) {
    throw new Error(`プロンプトのファイル名が正しくありません: ${promptName}`);
  }
  // 毎回ファイルを読み直すので、編集がすぐ反映されます
  const raw = await readFile(PROMPTS_DIR + promptName, "utf8");

  // 区切りは「その行に ---SYSTEM--- だけが書いてある行」だけを見ます。
  // 説明文の中の `---SYSTEM---` のような文字は区切りとして扱いません。
  const systemMatch = markLine(SYSTEM_MARK).exec(raw);
  const userMatch = markLine(USER_MARK).exec(raw);
  if (!systemMatch || !userMatch || userMatch.index < systemMatch.index) {
    throw new Error(
      `prompts/${promptName} には "${SYSTEM_MARK}" と "${USER_MARK}" を、それぞれ1行だけで、この順番で書いてください`,
    );
  }

  const systemInstruction = raw
    .slice(systemMatch.index + systemMatch[0].length, userMatch.index)
    .trim();
  const userTemplate = raw.slice(userMatch.index + userMatch[0].length).trim();

  if (!userTemplate.includes("{{text}}")) {
    throw new Error(`prompts/${promptName} の ---USER--- 部分に {{text}} がありません`);
  }

  return {
    systemInstruction,
    // replaceAll に関数を渡すと、入力に "$&" などが含まれていてもそのまま入ります
    input: userTemplate.replaceAll("{{text}}", () => text),
  };
}
