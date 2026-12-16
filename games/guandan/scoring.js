// 积分规则（唯一事实源，严格零和）：
//   赢队：头游 +3，头游队友 +1；输队：名次靠前者 −1，名次靠后者 −3。
//   四个座位恰好拿到 +3 / +1 / −1 / −3，每局总和恒为 0（输赢对等，方便当场兑付筹码）。
//   筹码 = 积分 × 10：头游收 30、队友收 10、输队一人付 10、末游付 30。
// 仅对「真人注册用户」计分；AI / 无主座位不参与 accumulator。
// 供 recordMatch 落库、/api/matches 回显本局±分、结算浮层亮分、本场累计三处复用，
// 避免算分规则在多处漂移。
//
// 变更历史：
//   旧规则（+3/+2/−1/−2，每局总和 +2）→ 零和规则（+3/+1/−1/−3，2026-12-17）。
//   历史 score / final_scores 已按新规则回填重算（见 ops 记录）。

/**
 * 由一局的 finishRank 与赢家座位，算出每个座位的本局积分增量（严格零和）。
 * @param {{finishRank: Record<number,number>, winnerSeat?: number}} game 牌局状态
 * @returns {Record<number, number>} seat -> delta
 */
export function scoreDeltas(game) {
  const ranks = game?.finishRank || {};
  const winnerSeat = game?.result?.winnerSeat ?? game?.winnerSeat;
  const first = winnerSeat !== undefined ? Number(winnerSeat) : undefined;

  const deltas = {};
  // 无赢家信息时无法判定阵营，全 0（不误算，调用方应保证结果完整）。
  if (first === undefined) {
    for (const seat of Object.keys(ranks)) deltas[Number(seat)] = 0;
    return deltas;
  }

  const winnerTeam = new Set([first, (first + 2) % 4]);
  // 输队：不在赢队里的两个座位，按名次升序分 −1 / −3（靠前付 10，靠后付 30）。
  const losers = Object.keys(ranks)
    .map(Number)
    .filter((s) => !winnerTeam.has(s))
    .sort((a, b) => Number(ranks[a]) - Number(ranks[b]));

  for (const [seat, rank] of Object.entries(ranks)) {
    const s = Number(seat);
    if (s === first) { deltas[s] = 3; continue; }
    if (winnerTeam.has(s)) { deltas[s] = 1; continue; }
  }
  if (losers[0] !== undefined) deltas[losers[0]] = -1;
  if (losers[1] !== undefined) deltas[losers[1]] = -3;
  return deltas;
}

/**
 * 计算单个座位的本局积分增量（供落库循环复用）。
 */
export function scoreDeltaFor(game, seat) {
  return scoreDeltas(game)[Number(seat)] ?? 0;
}
