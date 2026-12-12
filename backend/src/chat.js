import { Router } from "express";
import { buildPrompt } from "./prompt.js";
import { describeError, requestInteraction, runWithModels } from "./gemini.js";
import { findSavedScore, publicScore, saveScore } from "./store.js";
import { userFromRequest } from "./users.js";

const USER_LIMIT = 200;
const AI_LIMIT = 300;
const FEEDBACK_LIMIT = 300;
const MAX_SCORES = { consideration: 30, naturalness: 30, melo: 40 };
const scoreFields = Object.keys(MAX_SCORES);

const integer = (minimum, maximum) => ({ type: "integer", minimum, maximum });
const shortText = (maxLength) => ({ type: "string", minLength: 1, maxLength });
const objectSchema = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
});

const turnSchema = objectSchema({ reply: shortText(AI_LIMIT) });
const scoreSchema = objectSchema({
  ...Object.fromEntries(scoreFields.map((field) => [field, integer(0, MAX_SCORES[field])])),
  bestReplyNumber: integer(1, 3),
  reason: shortText(FEEDBACK_LIMIT),
  improvementReplyNumber: integer(1, 3),
  improvement: shortText(FEEDBACK_LIMIT),
});

function isText(value, limit) {
  return typeof value === "string" && value.length <= limit && value.trim() !== "";
}

function isInteger(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function readHistory(history, lengths) {
  if (!Array.isArray(history) || !lengths.includes(history.length)) return null;
  if (!history.every((message, index) => {
    const fromUser = index % 2 === 1;
    return message?.role === (fromUser ? "user" : "assistant") &&
      isText(message?.text, fromUser ? USER_LIMIT : AI_LIMIT);
  })) return null;
  return history.map(({ role, text }) => ({ role, text: text.trim() }));
}

// 発言の中の改行はスペースにする（「AI：」などの見出しを自分で書いて、発言の区切りをごまかせないように）
const oneLine = (text) => text.replace(/\s*[\r\n]+\s*/g, " ");

// 会話の相手役（chat.md）に渡す履歴。AI が読みやすいように、1行に1発言の文章にする
function formatForTurn(history) {
  if (history.length === 0) return "（まだ会話はありません）";
  return history
    .map(({ role, text }) => `${role === "user" ? "ユーザー" : "あなた（相手役）"}：${oneLine(text)}`)
    .join("\n");
}

// 採点（score.md）に渡す履歴。ユーザーの返信に【返信1】〜【返信3】の番号を先につけておく
// （AI に数えさせると、AI の発言まで数えて番号を間違えることがあるため）
function formatForScore(history) {
  let replyNumber = 0;
  return history
    .map(({ role, text }) =>
      role === "user" ? `【返信${++replyNumber}】ユーザー：${oneLine(text)}` : `AI：${oneLine(text)}`,
    )
    .join("\n");
}

function validateTurn(result) {
  if (!isText(result?.reply, AI_LIMIT)) throw new Error("Invalid chat reply");
  return { reply: result.reply.trim() };
}

function validateScore(result) {
  if (!scoreFields.every((field) => isInteger(result?.[field], 0, MAX_SCORES[field])) ||
      !isInteger(result?.bestReplyNumber, 1, 3) ||
      !isInteger(result?.improvementReplyNumber, 1, 3) ||
      !isText(result?.reason, FEEDBACK_LIMIT) ||
      !isText(result?.improvement, FEEDBACK_LIMIT)) {
    throw new Error("Invalid chat score");
  }
  const breakdown = Object.fromEntries(scoreFields.map((field) => [field, result[field]]));
  return {
    total: Object.values(breakdown).reduce((sum, points) => sum + points, 0),
    breakdown,
    bestReplyNumber: result.bestReplyNumber,
    reason: result.reason.trim(),
    improvementReplyNumber: result.improvementReplyNumber,
    improvement: result.improvement.trim(),
  };
}

function chatHandler({ lengths, file, format, schema, generationConfig, timeoutMs, hedgeDelayMs, validate, failure, cached, onResult }) {
  return async (req, res) => {
    const history = readHistory(req.body?.history, lengths);
    if (!history) {
      res.status(400).json({ error: "会話の順番、回数、または文章の長さが正しくありません。" });
      return;
    }
    try {
      // 前に同じ会話の結果があれば、AI を呼ばずにそれを返す
      const saved = cached ? await cached(req, history) : null;
      if (saved) {
        res.json(saved);
        return;
      }
      const { systemInstruction, input } = await buildPrompt(format(history), file);
      const result = await runWithModels(
        async (model, signal) => validate(
          await requestInteraction(model, {
            system_instruction: systemInstruction,
            input,
            store: false,
            generation_config: generationConfig,
            response_format: { type: "text", mime_type: "application/json", schema },
          }, { signal, timeoutMs }),
        ),
        { hedgeDelayMs },
      );
      res.json(onResult ? await onResult(req, history, result) : result);
    } catch (error) {
      console.warn(`[chat] ${file} に失敗：${describeError(error)}`);
      res.status(502).json({ error: failure });
    }
  };
}

export const chatRouter = Router();
chatRouter.post("/turn", chatHandler({
  lengths: [0, 2, 4],
  file: "chat.md",
  format: formatForTurn,
  schema: turnSchema,
  // 会話は自然さ・バリエーション重視。考える量は少なめにして、すぐ返事する
  generationConfig: { temperature: 1.0, thinking_level: "low" },
  timeoutMs: 12_000,
  hedgeDelayMs: 4_000,
  validate: validateTurn,
  failure: "AIの返信を取得できませんでした。もう一度お試しください。",
}));
chatRouter.post("/score", chatHandler({
  lengths: [6],
  file: "score.md",
  format: formatForScore,
  schema: scoreSchema,
  // 採点は「同じ会話なら同じくらいの点」になってほしいので、ランダムさ（temperature）を低くする
  generationConfig: { temperature: 0.2, thinking_level: "low" },
  // 採点は少し時間がかかるので長めに待つ。すぐ予備のモデルに頼むと回数を2倍使うので、10秒は待つ
  timeoutMs: 20_000,
  hedgeDelayMs: 10_000,
  validate: validateScore,
  failure: "採点できませんでした。同じ会話で採点を再試行できます。",
  // 登録済みのユーザーなら、採点結果を保存する（saved: true で画面に知らせる）
  cached: async (req, history) => {
    const user = await userFromRequest(req);
    const score = user && (await findSavedScore(user.id, history));
    return score ? { ...publicScore(score), saved: true } : null;
  },
  onResult: async (req, history, result) => {
    const user = await userFromRequest(req);
    if (!user) return { ...result, saved: false };
    const { score } = await saveScore(user.id, history, result);
    return { ...publicScore(score), saved: true };
  },
}));
