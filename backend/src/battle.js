// 対戦：2人が同じお題に返信して、AI がいっしょに採点し、点数で勝ち負けを決めます。
//
//   POST /api/battle/rooms               部屋を作る → { code }
//   POST /api/battle/rooms/:code/join    部屋に入る（2人そろうと対戦開始）
//   GET  /api/battle/rooms/:code         いまの様子（画面は2秒ごとにこれを聞きに来る）
//   POST /api/battle/rooms/:code/reply   { text } 返信を送る
//
// どれもユーザー登録が必要です（ヘッダー Authorization: Bearer <token>）。
// 部屋はサーバーのメモリにだけあり、サーバーを止めると消えます（対戦結果は保存しません）。

import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import { buildPrompt } from "./prompt.js";
import { describeError, requestInteraction, runWithModels } from "./gemini.js";
import { userFromRequest } from "./users.js";

const TOPICS_FILE = fileURLToPath(new URL("../prompts/battle-topics.txt", import.meta.url));
const REPLY_SECONDS = 60; // 返信の制限時間
const GRACE_MS = 3_000; // 通信の遅れのぶん、締め切りを少しだけ延ばす
const ROOM_LIFETIME_MS = 15 * 60_000; // 部屋は15分で消す
const REPLY_LIMIT = 200;
const COMMENT_LIMIT = 300;
const MAX_SCORES = { consideration: 30, naturalness: 30, melo: 40 };
const FIELDS = Object.keys(MAX_SCORES);

/** @type {Map<string, any>} 部屋番号 → 部屋 */
const rooms = new Map();

// 古い部屋をときどき片づける
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) if (now - room.createdAt > ROOM_LIFETIME_MS) rooms.delete(code);
}, 60_000).unref();

async function pickTopic() {
  const topics = (await readFile(TOPICS_FILE, "utf8"))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (topics.length === 0) throw new Error("prompts/battle-topics.txt にお題がありません");
  return topics[randomInt(topics.length)];
}

function newCode() {
  for (;;) {
    const code = String(randomInt(1000, 10000));
    if (!rooms.has(code)) return code;
  }
}

// ---- AI の採点 ----

const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const text = (maxLength) => ({ type: "string", minLength: 1, maxLength });
const playerSchema = {
  type: "object",
  properties: {
    ...Object.fromEntries(FIELDS.map((f) => [f, integer(0, MAX_SCORES[f])])),
    comment: text(COMMENT_LIMIT),
  },
  required: [...FIELDS, "comment"],
};
const judgeSchema = {
  type: "object",
  properties: { playerA: playerSchema, playerB: playerSchema, summary: text(COMMENT_LIMIT) },
  required: ["playerA", "playerB", "summary"],
};

function readPlayer(result) {
  if (!FIELDS.every((f) => Number.isInteger(result?.[f]) && result[f] >= 0 && result[f] <= MAX_SCORES[f]) ||
      typeof result?.comment !== "string" || !result.comment.trim()) {
    throw new Error("Invalid battle score");
  }
  const breakdown = Object.fromEntries(FIELDS.map((f) => [f, result[f]]));
  return { breakdown, total: FIELDS.reduce((sum, f) => sum + result[f], 0), comment: result.comment.trim() };
}

// 改行はスペースにする（返信の中に「プレイヤーB：」などと書いて、区切りをごまかせないように）
const oneLine = (value) => value.replace(/\s*[\r\n]+\s*/g, " ");

async function judge(topic, a, b) {
  const input = [
    `お題（相手からのメッセージ）：${oneLine(topic)}`,
    `プレイヤーA（名前：${oneLine(a.name)}）の返信：${oneLine(a.reply)}`,
    `プレイヤーB（名前：${oneLine(b.name)}）の返信：${oneLine(b.reply)}`,
  ].join("\n");
  const { systemInstruction, input: userInput } = await buildPrompt(input, "battle.md");
  return runWithModels(async (model, signal) => {
    const result = await requestInteraction(model, {
      system_instruction: systemInstruction,
      input: userInput,
      store: false,
      generation_config: { temperature: 0.2, thinking_level: "low" }, // 公平さのため、ランダムさは低く
      response_format: { type: "text", mime_type: "application/json", schema: judgeSchema },
    }, { signal, timeoutMs: 20_000 });
    if (typeof result?.summary !== "string" || !result.summary.trim()) throw new Error("Invalid battle score");
    return { a: readPlayer(result.playerA), b: readPlayer(result.playerB), summary: result.summary.trim() };
  }, { hedgeDelayMs: 10_000 });
}

// 結果を決める。返信しなかった人は不戦敗（AI は呼ばない）
async function finish(room) {
  const [a, b] = room.players;
  if (a.reply && b.reply) {
    const scored = await judge(room.topic, a, b);
    a.score = scored.a;
    b.score = scored.b;
    room.summary = scored.summary;
    room.winner = a.score.total === b.score.total ? null : a.score.total > b.score.total ? a.userId : b.userId;
  } else {
    room.summary = !a.reply && !b.reply ? "2人とも時間内に返信しなかったので、引き分けです。" : "時間内に返信しなかったので、不戦勝です。";
    room.winner = a.reply ? a.userId : b.reply ? b.userId : null;
  }
  room.status = "done";
}

// 2人とも返信したか、締め切りを過ぎたら採点を始める（1部屋につき1回だけ）
function maybeFinish(room) {
  if (room.status !== "playing") return;
  const allIn = room.players.every((p) => p.reply);
  if (!allIn && Date.now() < room.deadline + GRACE_MS) return;
  room.status = "judging";
  room.judging = finish(room).catch((err) => {
    console.warn(`[battle] 採点に失敗：${describeError(err)}`);
    room.status = "error";
  });
}

// ---- 画面に返す様子（相手の返信は、結果が出るまで見せない） ----

function view(room, userId) {
  const me = room.players.find((p) => p.userId === userId);
  const done = room.status === "done";
  const show = (p) => ({
    name: p.name,
    isMe: p.userId === userId,
    submitted: Boolean(p.reply),
    ...(done ? { reply: p.reply ?? null, score: p.score ?? null } : {}),
  });
  return {
    code: room.code,
    status: room.status, // waiting / playing / judging / done / error
    topic: room.topic ?? null,
    secondsLeft: room.deadline ? Math.max(0, Math.ceil((room.deadline - Date.now()) / 1000)) : null,
    myReply: me?.reply ?? null,
    players: room.players.map(show),
    ...(done ? {
      summary: room.summary,
      result: room.winner === null ? "draw" : room.winner === userId ? "win" : "lose",
    } : {}),
  };
}

// ---- API ----

async function requireUser(req, res, next) {
  try {
    req.user = await userFromRequest(req);
    if (!req.user) return void res.status(401).json({ error: "対戦するには「設定」でユーザー登録してください。" });
    next();
  } catch (err) {
    next(err);
  }
}

function findRoom(req, res) {
  const room = rooms.get(String(req.params.code));
  if (!room) res.status(404).json({ error: "その番号の部屋はありません。番号を確かめるか、新しく部屋を作ってください。" });
  return room;
}

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    console.error(`[battle] ${req.method} ${req.path} に失敗：${err?.message ?? err}`);
    res.status(500).json({ error: "サーバーでエラーが起きました。もう一度試してください。" });
  }
};

export const battleRouter = Router();
battleRouter.use(requireUser);

battleRouter.post("/rooms", handle(async (req, res) => {
  const code = newCode();
  const room = { code, status: "waiting", createdAt: Date.now(), players: [{ userId: req.user.id, name: req.user.name }] };
  rooms.set(code, room);
  res.status(201).json(view(room, req.user.id));
}));

battleRouter.post("/rooms/:code/join", handle(async (req, res) => {
  const room = findRoom(req, res);
  if (!room) return;
  if (room.players.some((p) => p.userId === req.user.id)) return void res.json(view(room, req.user.id));
  if (room.status !== "waiting") return void res.status(409).json({ error: "その部屋はもう対戦が始まっています。" });
  room.players.push({ userId: req.user.id, name: req.user.name });
  room.topic = await pickTopic();
  room.deadline = Date.now() + REPLY_SECONDS * 1000;
  room.status = "playing";
  res.json(view(room, req.user.id));
}));

battleRouter.get("/rooms/:code", handle(async (req, res) => {
  const room = findRoom(req, res);
  if (!room) return;
  if (!room.players.some((p) => p.userId === req.user.id)) return void res.status(403).json({ error: "この部屋の参加者ではありません。" });
  maybeFinish(room);
  res.json(view(room, req.user.id));
}));

battleRouter.post("/rooms/:code/reply", handle(async (req, res) => {
  const room = findRoom(req, res);
  if (!room) return;
  const me = room.players.find((p) => p.userId === req.user.id);
  if (!me) return void res.status(403).json({ error: "この部屋の参加者ではありません。" });
  if (room.status !== "playing" || Date.now() > room.deadline + GRACE_MS) {
    return void res.status(409).json({ error: "返信の受付は終わりました。" });
  }
  if (me.reply) return void res.status(409).json({ error: "もう返信を送っています。" });
  const reply = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!reply || reply.length > REPLY_LIMIT) {
    return void res.status(400).json({ error: `返信は1〜${REPLY_LIMIT}文字で書いてください。` });
  }
  me.reply = reply;
  maybeFinish(room);
  res.json(view(room, req.user.id));
}));
