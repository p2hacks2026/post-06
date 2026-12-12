// インターネットに公開するときの守りです。
//
// ① 合い言葉：.env に ACCESS_CODE=〇〇 と書くと、
//    ・登録するときに合い言葉が必要になります
//    ・登録していない人は、変換・診断（AI を使う機能）を使えなくなります
//    書かなければ（空なら）、今までどおりだれでも使えます（同じ Wi-Fi で遊ぶとき用）。
//
// ② 使いすぎ防止：1人が10分間に AI を呼べる回数に上限をつけます（ACCESS_CODE がなくても効きます）。
//    知らない人や連打で、Gemini の回数（無料枠）を使い切られないようにするためです。

import { timingSafeEqual } from "node:crypto";
import { userFromRequest } from "./users.js";

export const ACCESS_CODE = (process.env.ACCESS_CODE ?? "").trim();

const WINDOW_MS = 10 * 60_000; // 10分
const AI_LIMIT_PER_WINDOW = Number(process.env.AI_LIMIT_PER_10MIN) || 30;

/** 合い言葉が合っているか（合い言葉を設定していなければ、いつも OK） */
export function checkAccessCode(value) {
  if (!ACCESS_CODE) return true;
  if (typeof value !== "string") return false;
  const a = Buffer.from(value.trim());
  const b = Buffer.from(ACCESS_CODE);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * AI を使う API の前に置きます。
 * 合い言葉を設定しているときは登録済みの人だけ通し、1人あたりの回数も数えます。
 */
export async function guardAi(req, res, next) {
  try {
    const user = await userFromRequest(req);
    if (ACCESS_CODE && !user) {
      res.status(401).json({ error: "この機能を使うには、合い言葉を入れてユーザー登録してください。" });
      return;
    }
    // 登録済みならユーザーごと、そうでなければ接続元ごとに数える
    const key = user ? `user:${user.id}` : `ip:${req.ip}`;
    if (!takeOne(key)) {
      res.status(429).json({ error: "短い時間にたくさん使ったので、少し休憩してください（10分ほどで戻ります）。" });
      return;
    }
    next();
  } catch (err) {
    next(err);
  }
}

// ---- 回数を数える（サーバーのメモリに、直近10分の使った時刻を覚えておく） ----

const usage = new Map();

function takeOne(key) {
  const now = Date.now();
  const recent = (usage.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= AI_LIMIT_PER_WINDOW) {
    usage.set(key, recent);
    return false;
  }
  recent.push(now);
  usage.set(key, recent);
  return true;
}

// 古い記録をときどき片づける
setInterval(() => {
  const now = Date.now();
  for (const [key, times] of usage) {
    const recent = times.filter((t) => now - t < WINDOW_MS);
    if (recent.length === 0) usage.delete(key);
    else usage.set(key, recent);
  }
}, WINDOW_MS).unref();
