// ユーザー登録・マイページ・ランキングの API です。
//
//   POST  /api/users          { name, gender } で登録 → { user, token }
//   GET   /api/me             自分の情報（ヘッダー Authorization: Bearer <token> が必要）
//   PATCH /api/me             { name?, gender? } で変更
//   GET   /api/me/scores      自分の採点結果（新しい順）
//   GET   /api/ranking        ランキング（1人1つ、最高点の順。性別つき、「回答しない」の人は性別なし）
//
// token は登録したときに1回だけ返します。画面はこれをブラウザ（localStorage）に保存して、
// 以後のリクエストに付けて送ります。パスワードの代わりなので、他人に見せないでください。

import { Router } from "express";
import { checkAccessCode } from "./guard.js";
import {
  cleanName,
  createUser,
  findUserByToken,
  GENDERS,
  listScores,
  NAME_MAX_LENGTH,
  publicScore,
  publicUser,
  battleRanking,
  ranking,
  updateUser,
} from "./store.js";

const RANKING_LIMIT = 20;
const PUBLIC_TALK_RANK = 3; // この順位までの人は、最高点のときの会話をだれでも見られる

const NAME_ERROR = `名前は1〜${NAME_MAX_LENGTH}文字で入力してください。`;
const GENDER_ERROR = "性別を選んでください。";
const NAME_TAKEN = "その名前はすでに使われています。別の名前にしてください。";

/** リクエストのヘッダーから token を取り出して、ユーザーを探します（いなければ null）。 */
export async function userFromRequest(req) {
  const match = /^Bearer (\S+)$/.exec(req.get("authorization") ?? "");
  return match ? findUserByToken(match[1]) : null;
}

// ログインが必要な API の前に置く
async function requireUser(req, res, next) {
  try {
    const user = await userFromRequest(req);
    if (!user) {
      res.status(401).json({ error: "ユーザー登録が必要です。「設定」から登録してください。" });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

// async の処理で起きたエラーを、500 として返す
const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    console.error(`[users] ${req.method} ${req.path} に失敗：${err?.message ?? err}`);
    res.status(500).json({ error: "サーバーでエラーが起きました。時間をおいてもう一度試してください。" });
  }
};

export const usersRouter = Router();

usersRouter.post("/users", handle(async (req, res) => {
  const name = cleanName(req.body?.name);
  const gender = req.body?.gender;
  if (!name) return void res.status(400).json({ error: NAME_ERROR });
  if (!GENDERS.includes(gender)) return void res.status(400).json({ error: GENDER_ERROR });
  if (!checkAccessCode(req.body?.accessCode)) {
    return void res.status(403).json({ error: "合い言葉がちがいます。チームの人に確認してください。" });
  }

  const result = await createUser(name, gender);
  if (result.error) return void res.status(409).json({ error: NAME_TAKEN });
  res.status(201).json({ user: publicUser(result.user), token: result.token });
}));

usersRouter.get("/me", requireUser, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

usersRouter.patch("/me", requireUser, handle(async (req, res) => {
  const changes = {};
  if (req.body?.name !== undefined) {
    changes.name = cleanName(req.body.name);
    if (!changes.name) return void res.status(400).json({ error: NAME_ERROR });
  }
  if (req.body?.gender !== undefined) {
    if (!GENDERS.includes(req.body.gender)) return void res.status(400).json({ error: GENDER_ERROR });
    changes.gender = req.body.gender;
  }
  const result = await updateUser(req.user, changes);
  if (result.error) return void res.status(409).json({ error: NAME_TAKEN });
  res.json({ user: publicUser(result.user) });
}));

usersRouter.get("/me/scores", requireUser, handle(async (req, res) => {
  res.json({ scores: (await listScores(req.user.id)).map(publicScore) });
}));

usersRouter.get("/ranking", handle(async (req, res) => {
  const me = await userFromRequest(req);
  const rows = await ranking();
  // 自分の順位は、上位に入っていなくても返す
  const mine = me ? rows.find((r) => r.userId === me.id) ?? null : null;
  // 「回答しない」の人は、性別を返さない。会話は上位3位の人の分だけ返す（ほかの人の会話は公開しない）
  const strip = ({ userId, gender, talk, ...row }) => ({
    ...row,
    ...(row.rank <= PUBLIC_TALK_RANK && talk?.history ? { talk } : {}),
    ...(gender === "none" ? {} : { gender }),
    isMe: Boolean(me && userId === me.id),
  });
  res.json({
    ranking: rows.slice(0, RANKING_LIMIT).map(strip),
    me: mine && strip(mine),
    players: rows.length,
  });
}));

// 対戦の勝ち数ランキング（1位になったことがある人だけ）
usersRouter.get("/ranking/battle", handle(async (req, res) => {
  const me = await userFromRequest(req);
  const rows = await battleRanking();
  const mine = me ? rows.find((r) => r.userId === me.id) ?? null : null;
  const strip = ({ userId, gender, ...row }) => ({
    ...row,
    ...(gender === "none" ? {} : { gender }),
    isMe: Boolean(me && userId === me.id),
  });
  res.json({ ranking: rows.slice(0, RANKING_LIMIT).map(strip), me: mine && strip(mine), players: rows.length });
}));
