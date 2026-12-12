import { Router } from "express";
import { buildPrompt } from "./prompt.js";
import { requestInteraction, runWithModels } from "./gemini.js";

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

function chatHandler({ lengths, file, schema, validate, failure }) {
  return async (req, res) => {
    const history = readHistory(req.body?.history, lengths);
    if (!history) {
      res.status(400).json({ error: "会話の順番、回数、または文章の長さが正しくありません。" });
      return;
    }
    try {
      const { systemInstruction, input } = await buildPrompt(JSON.stringify(history), file);
      const result = await runWithModels(async (model, signal) => validate(
        await requestInteraction(model, {
          system_instruction: systemInstruction,
          input,
          store: false,
          response_format: { type: "text", mime_type: "application/json", schema },
        }, { signal }),
      ));
      res.json(result);
    } catch (error) {
      const upstreamStatus = Number.isInteger(error?.status) ? error.status : "通信・応答エラー";
      console.warn(`[chat] ${file} に失敗（${upstreamStatus}）`);
      res.status(502).json({ error: failure });
    }
  };
}

export const chatRouter = Router();
chatRouter.post("/turn", chatHandler({
  lengths: [0, 2, 4],
  file: "chat.md",
  schema: turnSchema,
  validate: validateTurn,
  failure: "AIの返信を取得できませんでした。もう一度お試しください。",
}));
chatRouter.post("/score", chatHandler({
  lengths: [6],
  file: "score.md",
  schema: scoreSchema,
  validate: validateScore,
  failure: "採点できませんでした。同じ会話で採点を再試行できます。",
}));
