// prompts/melo.md を読み込んで、Gemini に渡す形に分ける処理です。
// プロンプトの「中身」を変えたいときは、このファイルではなく prompts/melo.md を編集してください。

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";


const SYSTEM_MARK = "---SYSTEM---";
const USER_MARK = "---USER---";

/**
 * プロンプトファイルを読み込み、入力文を埋め込んで返します。
 * @param {string} text ユーザーが入力した文章
 * @returns {Promise<{ systemInstruction: string, input: string }>}
 */
export async function buildPrompt(text, file = "melo.md") {
  // 毎回ファイルを読み直すので、編集がすぐ反映されます
  const raw = await readFile(fileURLToPath(new URL(`../prompts/${file}`, import.meta.url)), "utf8");

  const systemStart = raw.indexOf(SYSTEM_MARK);
  const userStart = raw.indexOf(USER_MARK);
  if (systemStart === -1 || userStart === -1 || userStart < systemStart) {
    throw new Error(
      `prompts/${file} には "${SYSTEM_MARK}" と "${USER_MARK}" をこの順番で書いてください`,
    );
  }

  const systemInstruction = raw.slice(systemStart + SYSTEM_MARK.length, userStart).trim();
  const userTemplate = raw.slice(userStart + USER_MARK.length).trim();

  if (!userTemplate.includes("{{text}}")) {
    throw new Error(`prompts/${file} の ---USER--- 部分に {{text}} がありません`);
  }

  return {
    systemInstruction,
    // replaceAll に関数を渡すと、入力に "$&" などが含まれていてもそのまま入ります
    input: userTemplate.replaceAll("{{text}}", () => text),
  };
}
