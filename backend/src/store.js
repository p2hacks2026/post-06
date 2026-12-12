// ユーザーと採点結果を、backend/data/ の JSON ファイルに保存する処理です。
// データベースを使わずに済むよう、ファイル1つに全部書きます（ハッカソン規模なら十分な速さです）。
//   data/users.json  … ユーザー（名前・性別・合い言葉のハッシュ）
//   data/scores.json … 採点結果
// data フォルダは Git に入りません。消すと全員の登録と記録が消えます。

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const DATA_DIR = fileURLToPath(new URL("../data/", import.meta.url));

export const GENDERS = ["male", "female", "other", "none"]; // none ＝ 回答しない
export const NAME_MAX_LENGTH = 20;

// 読み込んだ中身をメモリにも持っておく（毎回ファイルを読むと遅いので）
const cache = new Map();

async function load(name) {
  if (!cache.has(name)) {
    try {
      cache.set(name, JSON.parse(await readFile(DATA_DIR + name, "utf8")));
    } catch (err) {
      if (err.code !== "ENOENT") throw err; // ファイルが壊れているときは、上書きせずに止める
      cache.set(name, []);
    }
  }
  return cache.get(name);
}

// 書き込みは1つずつ順番に行う（同時に書くとファイルが壊れることがあるため）
let writing = Promise.resolve();
function save(name) {
  const task = writing.then(async () => {
    await mkdir(DATA_DIR, { recursive: true });
    const tmp = `${DATA_DIR}${name}.tmp`;
    await writeFile(tmp, JSON.stringify(cache.get(name), null, 2));
    await rename(tmp, DATA_DIR + name); // 書き終わってから入れ替えるので、途中で落ちても壊れない
  });
  writing = task.catch(() => {});
  return task;
}

const hash = (text) => createHash("sha256").update(text).digest("hex");

// 名前の重複チェック用（全角・半角や大文字・小文字の違いは同じ名前とみなす）
const nameKey = (name) => name.normalize("NFKC").toLowerCase();

/** 名前を整えて、使えない名前なら null を返します。 */
export function cleanName(name) {
  if (typeof name !== "string") return null;
  const cleaned = name.normalize("NFC").replace(/\s+/g, " ").trim();
  if (cleaned.length === 0 || [...cleaned].length > NAME_MAX_LENGTH) return null;
  if (/\p{Cc}|\p{Cf}/u.test(cleaned)) return null; // 見えない文字・制御文字は使えない
  return cleaned;
}

/** 画面に返してよい情報だけにする（合い言葉のハッシュは返さない） */
export const publicUser = ({ id, name, gender, createdAt }) => ({ id, name, gender, createdAt });

/**
 * ユーザーを登録して、合い言葉（token）を返します。token はこのときしか分かりません。
 * @returns {Promise<{ user: object, token: string } | { error: "name_taken" }>}
 */
export async function createUser(name, gender) {
  const users = await load("users.json");
  if (users.some((u) => nameKey(u.name) === nameKey(name))) return { error: "name_taken" };
  const token = randomBytes(32).toString("base64url");
  const user = { id: randomUUID(), name, gender, tokenHash: hash(token), createdAt: new Date().toISOString() };
  users.push(user);
  await save("users.json");
  return { user, token };
}

/** 合い言葉からユーザーを探します。見つからなければ null。 */
export async function findUserByToken(token) {
  if (typeof token !== "string" || token.length < 20) return null;
  const tokenHash = hash(token);
  return (await load("users.json")).find((u) => u.tokenHash === tokenHash) ?? null;
}

/** 名前・性別を変更します。 */
export async function updateUser(user, { name, gender }) {
  const users = await load("users.json");
  if (name !== undefined && users.some((u) => u.id !== user.id && nameKey(u.name) === nameKey(name))) {
    return { error: "name_taken" };
  }
  if (name !== undefined) user.name = name;
  if (gender !== undefined) user.gender = gender;
  await save("users.json");
  return { user };
}

/**
 * 採点結果を保存します。同じ人が同じ会話をもう一度採点させた場合は、前の結果を返します
 * （何度も採点し直して、良い点が出るまで粘ることを防ぐため）。
 */
export async function saveScore(userId, history, result) {
  const scores = await load("scores.json");
  const historyHash = hash(JSON.stringify(history));
  const existing = scores.find((s) => s.userId === userId && s.historyHash === historyHash);
  if (existing) return { score: existing, duplicate: true };
  const score = { id: randomUUID(), userId, historyHash, history, ...result, createdAt: new Date().toISOString() };
  scores.push(score);
  await save("scores.json");
  return { score, duplicate: false };
}

/** 同じ会話の、前回の採点結果を探します（なければ null）。 */
export async function findSavedScore(userId, history) {
  const historyHash = hash(JSON.stringify(history));
  return (await load("scores.json")).find((s) => s.userId === userId && s.historyHash === historyHash) ?? null;
}

/** 画面に返す採点結果（内部用の項目を除く） */
export const publicScore = ({ id, total, mode = "旧方式", zeroScoreReplies, bestReplyNumber, reason, missedPoints = [], improvementReplyNumber, improvement, history, createdAt }) =>
  ({ id, total, mode, zeroScoreReplies, bestReplyNumber, reason, missedPoints, improvementReplyNumber, improvement, history, createdAt });

/** ある人の採点結果を、新しい順に返します。 */
export async function listScores(userId, limit = 50) {
  return (await load("scores.json"))
    .filter((s) => s.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/**
 * ランキング：1人につき最高点1つで並べます。同点なら、先にその点を出した人が上です。
 * @returns {Promise<Array<{ rank: number, userId: string, name: string, gender: string, best: number, mode: string, plays: number }>>}
 */
export async function ranking() {
  const users = new Map((await load("users.json")).map((u) => [u.id, u]));
  const byUser = new Map();
  for (const s of await load("scores.json")) {
    if (!users.has(s.userId)) continue;
    const entry = byUser.get(s.userId) ?? { best: -1, bestAt: "", plays: 0 };
    entry.plays++;
    if (s.total > entry.best || (s.total === entry.best && s.createdAt < entry.bestAt)) {
      entry.best = s.total;
      entry.bestAt = s.createdAt;
      entry.mode = s.mode ?? "旧方式";
      // 最高点を出したときの会話（上位3位の人だけ、順位の画面で公開する）
      entry.talk = { history: s.history, bestReplyNumber: s.bestReplyNumber, reason: s.reason };
    }
    byUser.set(s.userId, entry);
  }
  const rows = [...byUser]
    .map(([userId, e]) => ({ userId, name: users.get(userId).name, gender: users.get(userId).gender, best: e.best, mode: e.mode, bestAt: e.bestAt, plays: e.plays, talk: e.talk }))
    .sort((a, b) => b.best - a.best || a.bestAt.localeCompare(b.bestAt));
  // 同点は同じ順位にする（例：1位, 2位, 2位, 4位）
  let rank = 0;
  return rows.map(({ bestAt, ...row }, i) => {
    if (i === 0 || rows[i - 1].best !== row.best) rank = i + 1;
    return { rank, ...row };
  });
}

// ---- 対戦の記録（data/battles.json） ----

/**
 * 対戦の結果を1試合ぶん保存します。2人以上が返信した試合だけ呼びます（不戦勝は数えない）。
 * @param {Array<{ userId: string, rank: number | null }>} players rank は返信しなかった人だけ null
 */
export async function recordBattle(players) {
  const battles = await load("battles.json");
  battles.push({ id: randomUUID(), players, createdAt: new Date().toISOString() });
  await save("battles.json");
}

/**
 * 対戦の勝ち数ランキング：1位になった回数の多い順。同じなら試合数が少ない人（勝率が高い人）が上。
 * 連勝は、試合に出るたびに 1位なら+1、それ以外なら0に戻して数えます。
 * @returns {Promise<Array<{ rank: number, userId: string, name: string, gender: string, wins: number, plays: number, streak: number, bestStreak: number }>>}
 */
export async function battleRanking() {
  const users = new Map((await load("users.json")).map((u) => [u.id, u]));
  const stats = new Map();
  const battles = [...(await load("battles.json"))].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const battle of battles) {
    for (const { userId, rank } of battle.players) {
      if (!users.has(userId)) continue;
      const s = stats.get(userId) ?? { wins: 0, plays: 0, streak: 0, bestStreak: 0 };
      s.plays++;
      if (rank === 1) {
        s.wins++;
        s.streak++;
        s.bestStreak = Math.max(s.bestStreak, s.streak);
      } else {
        s.streak = 0;
      }
      stats.set(userId, s);
    }
  }
  const rows = [...stats]
    .filter(([, s]) => s.wins > 0) // 1位になったことがある人だけ載せる
    .map(([userId, s]) => ({ userId, name: users.get(userId).name, gender: users.get(userId).gender, ...s }))
    .sort((a, b) => b.wins - a.wins || a.plays - b.plays);
  let rank = 0;
  return rows.map((row, i) => {
    if (i === 0 || rows[i - 1].wins !== row.wins || rows[i - 1].plays !== row.plays) rank = i + 1;
    return { rank, ...row };
  });
}
