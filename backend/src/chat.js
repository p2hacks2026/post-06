import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Router } from "express";
import { buildPrompt } from "./prompt.js";
import { describeError, isQuotaError, QUOTA_MESSAGE, requestInteraction, runWithModels } from "./gemini.js";
import { diagnoseReply } from "./reply-diagnosis.js";
import { findSavedScore, GENDERS, publicScore, saveScore } from "./store.js";
import { userFromRequest } from "./users.js";

const USER_LIMIT = 200;
const AI_LIMIT = 300;
const FEEDBACK_LIMIT = 300;
const MAX_MISSED_POINTS = 2;
const OPENING_TOPICS = [
  "食べ物", "休日", "学校・仕事", "趣味", "音楽", "服装",
  "日常の発見", "小さな成功", "軽い失敗や相談",
];
const OPENING_STYLES = ["質問", "ちょっとした報告", "軽いぼやき", "短い相談"];
const remainingTopics = new Map();
const conversationKey = randomBytes(32);
const MAX_SCORES = { consideration: 30, naturalness: 30, melo: 40 };
const scoreFields = Object.keys(MAX_SCORES);
const ZERO_SCORE_REPLIES = new Set(["あね", "へー", "おけ", "ふーん", "どうでもいい"]);

function findZeroScoreReplies(history) {
  return history.filter(({ role }) => role === "user")
    .map(({ text }, index) => ({ replyNumber: index + 1, text }))
    .filter(({ text }) => ZERO_SCORE_REPLIES.has(text.trim()));
}
const scorePolicies = {
  male: {
    mode: "激辛判定",
    points: (baseScore) => Math.round(60 * (baseScore / 100) ** 2),
    tone: "辛口の講評。返信の表現に対して率直で具体的に指摘し、良かった点も根拠を挙げて伝える。",
  },
  female: {
    mode: "激甘判定",
    points: (baseScore) => Math.round(75 + 20 * (baseScore / 100)),
    tone: "甘口の講評。返信の良い表現を具体的に取り上げ、積極的に褒め、改善例も前向きに添える。",
  },
};
const standardPolicy = {
  mode: "通常判定",
  points: (baseScore) => baseScore,
  tone: "中立の講評。良かった表現と改善できる点を、落ち着いた調子で具体的に伝える。",
};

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
  missedPoints: {
    type: "array",
    minItems: 0,
    maxItems: MAX_MISSED_POINTS,
    items: objectSchema({ replyNumber: integer(1, 3), reason: shortText(FEEDBACK_LIMIT) }),
  },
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
function formatForTurn(history, mode) {
  if (history.length === 0) {
    // 全カテゴリを一巡するまで、同じカテゴリを引かない。
    if (!remainingTopics.get(mode)?.length) remainingTopics.set(mode, [...OPENING_TOPICS]);
    const topics = remainingTopics.get(mode);
    const [topic] = topics.splice(randomInt(topics.length), 1);
    const style = OPENING_STYLES[randomInt(OPENING_STYLES.length)];
    return `開始設定（サーバー指定）\n話題カテゴリ：${topic}\n切り出し方：${style}\n\n（まだ会話はありません）`;
  }
  return history
    .map(({ role, text }) => `${role === "user" ? "ユーザー" : "あなた（相手役）"}：${oneLine(text)}`)
    .join("\n");
}

// 開始時の相手役だけを署名付きで返し、会話履歴をサーバーに保存しない。
function signConversation(value) {
  return createHmac("sha256", conversationKey).update(value).digest("hex");
}

function startConversation(gender) {
  const mode = gender === "male" ? "woman" : gender === "female" ? "man" : "neutral";
  const value = `${mode}.${randomBytes(16).toString("hex")}`;
  return { mode, token: `${value}.${signConversation(value)}` };
}

function readConversation(token) {
  const match = typeof token === "string" &&
    /^(woman|man|neutral)\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token);
  if (!match) return null;
  const [, mode, nonce, signature] = match;
  const expected = signConversation(`${mode}.${nonce}`);
  if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))) return null;
  return { mode, token };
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
      !isText(result?.improvement, FEEDBACK_LIMIT) ||
      !Array.isArray(result?.missedPoints) ||
      result.missedPoints.length > MAX_MISSED_POINTS ||
      !result.missedPoints.every((point) =>
        isInteger(point?.replyNumber, 1, 3) && isText(point?.reason, FEEDBACK_LIMIT))) {
    throw new Error("Invalid chat score");
  }
  const breakdown = Object.fromEntries(scoreFields.map((field) => [field, result[field]]));
  return {
    baseScore: Object.values(breakdown).reduce((sum, points) => sum + points, 0),
    breakdown,
    bestReplyNumber: result.bestReplyNumber,
    reason: result.reason.trim(),
    missedPoints: result.missedPoints.map(({ replyNumber, reason }) => ({ replyNumber, reason: reason.trim() })),
    improvementReplyNumber: result.improvementReplyNumber,
    improvement: result.improvement.trim(),
  };
}

function scoreResponse(score, saved) {
  return { ...publicScore(score), saved, diagnosis: diagnoseReply(score.total) };
}

function chatHandler({ lengths, file, format, schema, generationConfig, timeoutMs, hedgeDelayMs, validate, failure, scoring = false }) {
  return async (req, res) => {
    const history = readHistory(req.body?.history, lengths);
    if (!history) {
      res.status(400).json({ error: "会話の順番、回数、または文章の長さが正しくありません。" });
      return;
    }
    try {
      // 前に同じ会話の結果があれば、AI を呼ばずにそれを返す
      const user = scoring ? await userFromRequest(req) : null;
      const scoreGender = GENDERS.includes(user?.gender) ? user.gender : null;
      const policy = scorePolicies[scoreGender] ?? standardPolicy;
      const saved = user && await findSavedScore(user.id, history);
      if (saved) {
        res.json(scoreResponse(saved, true));
        return;
      }
      const zeroScoreReplies = scoreGender === "male" ? findZeroScoreReplies(req.body.history) : [];
      let conversation;
      if (!scoring) {
        conversation = history.length ? readConversation(req.body.conversationToken) :
          startConversation((await userFromRequest(req))?.gender);
        if (!conversation) {
          res.status(400).json({ error: "会話を続けられません。「やり直す」から新しい会話を始めてください。" });
          return;
        }
      }
      const { systemInstruction, input } = await buildPrompt(format(history, conversation?.mode), file);
      const role = conversation && await readFile(
        new URL(`../prompts/chat-${conversation.mode}.md`, import.meta.url), "utf8",
      );
      const instruction = scoring ?
        `${systemInstruction}\n\n【サーバー指定の講評口調】\n${policy.tone}` :
        `${systemInstruction}\n\n【この会話の相手役】\n${role.trim()}`;
      const result = await runWithModels(
        async (model, signal) => validate(
          await requestInteraction(model, {
            system_instruction: instruction,
            input,
            store: false,
            generation_config: generationConfig,
            response_format: { type: "text", mime_type: "application/json", schema },
          }, { signal, timeoutMs }),
        ),
        { hedgeDelayMs },
      );
      if (!scoring) {
        res.json({ ...result, conversationToken: conversation.token });
        return;
      }
      const finalScore = {
        ...result,
        total: zeroScoreReplies.length ? 0 : policy.points(result.baseScore),
        mode: policy.mode,
        scoreGender,
        ...(zeroScoreReplies.length ? { zeroScoreReplies } : {}),
      };
      if (!user) {
        res.json(scoreResponse(finalScore, false));
        return;
      }
      const { score } = await saveScore(user.id, history, finalScore);
      res.json(scoreResponse(score, true));
    } catch (error) {
      console.warn(`[chat] ${file} に失敗：${describeError(error)}`);
      if (isQuotaError(error)) {
        res.status(429).json({ error: QUOTA_MESSAGE });
        return;
      }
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
  timeoutMs: 20_000,
  hedgeDelayMs: 8_000,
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
  scoring: true,
}));
