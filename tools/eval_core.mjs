// L0-b 评测口径统一入口：固定 seed 生成、配对镜像、归属自检、统计输出。
//
// 纯函数、无状态、不认识任何引擎——只封装对打台的「口径」部分，
// 胜负判定与各工具 CLI 行为仍由调用方（arena_core/ab_collide/tier_arena）负责。
// 目的：消除「同代码不同工具跑出不同分」的口径噪声（铁律 9/11）。
//
// 统一评测口径入口：seed / 配对镜像 / 归属自检 / 统计聚合（唯一真源）。

// ── 固定 seed 随机源（LCG，与原 arena_core.seedRng 逐字一致）────
export function makeSeedRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ── tier_arena 风格 seedRng（xorshift，与原 tier_arena.seedRng 逐字一致）──
export function makeTierSeedRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── 配对镜像 seed 生成 ─────────────────────────────────────────
// arena_core 口径：seed = 9000 + idx*7 + lo*100 + hi
export function arenaSeed(idx, lo, hi) {
  return 9000 + idx * 7 + lo * 100 + hi;
}

// ab_collide 口径：seed = 9100 + idx*13 + tier*100
export function collideSeed(idx, tier) {
  return 9100 + idx * 13 + tier * 100;
}

// tier_arena 口径：seed = 9000 + i*7 + a*100 + b（a=低档, b=高档）
export function tierArenaSeed(i, a, b) {
  return 9000 + i * 7 + a * 100 + b;
}

// ── 配对镜像归属 ────────────────────────────────────────────────
// 偶数 idx 不换边、奇数 idx 换边（两工具一致）
export function isSwap(idx) {
  return idx % 2 === 1;
}

// 档次分配：低档在偶/奇座位随 swap 翻转
export function assignTiers(lo, hi, swap) {
  return swap ? [hi, lo, hi, lo] : [lo, hi, lo, hi];
}

// 赢家是否偶座
export function winnerIsEven(winner) {
  return winner === 0 || winner === 2;
}

// 低档是否获胜：配对镜像下低档归属偶座的奇偶性由 swap 决定
export function lowWon(winner, swap) {
  return winnerIsEven(winner) === !swap;
}

// ── 统计聚合（arena_core 口径）──────────────────────────────────
export function aggregate(parts) {
  let games = 0, lowWin = 0, highWin = 0, errs = 0;
  for (const p of parts) {
    games += p.games || 0;
    lowWin += p.lowWin || 0;
    highWin += p.highWin || 0;
    errs += p.errs || 0;
  }
  return {
    games, lowWin, highWin, errs,
    rate: games ? lowWin / games : 0,
  };
}

// ── 归属自检：A@B 与 B@A 胜率互补（铁律 9）────────────────────
// aWinsWhenAeven / aWinsWhenAodd 是「A 方胜场 / 总场次」两个口径，
// 真配对镜像下两者应互补（和≈1）。用于 ab_collide 空对照抓翻转失效。
export function complementCheck(rateAeven, rateAodd, tol = 0.08) {
  const sum = rateAeven + rateAodd;
  return { sum, ok: Math.abs(sum - 1) <= tol };
}

// ── 统计输出格式化 ──────────────────────────────────────────────
export function formatResult(label, agg, ms) {
  const sec = ms == null ? null : (ms / 1000).toFixed(1);
  return `${label}  ${agg.games} 局  (${agg.lowWin}:${agg.highWin})  `
    + `低档胜率 ${(agg.rate * 100).toFixed(1)}%  err=${agg.errs}`
    + (sec != null ? `  ${sec}s` : '');
}
