// 3C-1b：酒令分经济（登录送分 / 押注赢输，纯账户余额）
// 设计红线：与 games/guandan/scoring.js 的「零和对局分」严格隔离——
//   对局分 +3/+1/-1/-3 只算名次/升级，永不作为余额消费；
//   酒令分是账户余额，只在这里读写，登录送、押注赢输、可赊账（设下限）。
// 防重复领：服务端 UTC+8 日期串（YYYY-MM-DD）判重，不信设备时间/IP 时区。
import db from './db.js';

export const ECON = {
  DAILY_LOGIN: 20,      // 每日首次登录送分
  STAKE: 10,            // 每局押注分
  PAYBACK: { 1: 20, 2: 10, 3: 0, 4: 0 }, // 名次回本（头游/二游回本+奖励，输家不回）
  FLOOR: -50,           // 赊账下限，防止无限负分
};

// 服务端 UTC+8 日期串（不依赖本机时区设置）
export function todayCN() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

// 每日首次登录送分：幂等。今天已领则不动，返回 { granted, amount, balance }。
export function dailyLoginReward(uid) {
  if (!uid) return { granted: false, amount: 0, balance: 0 };
  const today = todayCN();
  const row = db.prepare('SELECT jiuling, last_reward_date FROM users WHERE id=?').get(uid);
  if (!row) return { granted: false, amount: 0, balance: 0 };
  if (row.last_reward_date === today) {
    return { granted: false, amount: 0, balance: row.jiuling ?? 0 };
  }
  // 登录送分直接入账（赊账下限由 settleJiuling 的输家兜底把持，这里不额外压低）
  const before = Number(row.jiuling) || 0;
  const balance = before + ECON.DAILY_LOGIN;
  db.prepare('UPDATE users SET jiuling=?, last_reward_date=? WHERE id=?')
    .run(balance, today, uid);
  return { granted: true, amount: ECON.DAILY_LOGIN, balance };
}

// 一局结算：按每个真人名次增减酒令分。entries = [{ userId, rank }]。
// 押注 STAKE 已从余额扣（开局时），这里按名次回本；输家不回本即净亏押金。
// 为简化，采用「净变动」口径：头游 +PAYBACK[1]-STAKE，二游 +PAYBACK[2]-STAKE，三四 -STAKE。
export function settleJiuling(entries) {
  const out = [];
  for (const e of entries) {
    if (!e.userId) continue;
    const rank = Number(e.rank) || 0;
    const payback = ECON.PAYBACK[rank] || 0;
    const net = payback - ECON.STAKE;   // 头游 +10、二游 0、三四 -10
    const row = db.prepare('SELECT jiuling FROM users WHERE id=?').get(e.userId);
    if (!row) continue;
    const before = Number(row.jiuling) || 0;
    const after = Math.max(ECON.FLOOR, before + net);  // 输家兜底不低于赊账下限
    db.prepare('UPDATE users SET jiuling=? WHERE id=?').run(after, e.userId);
    out.push({ userId: e.userId, rank, net, balance: after });
  }
  return out;
}

export function getJiuling(uid) {
  const row = db.prepare('SELECT jiuling FROM users WHERE id=?').get(uid);
  return Number(row?.jiuling) || 0;
}
