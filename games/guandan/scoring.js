// 积分规则（唯一事实源）：
//   头游 +3，头游队友 +2，第二名 −1，其余 −2。
// 仅对「真人注册用户」计分；AI / 无主座位不参与。
// 供 recordMatch 落库、/api/matches 回显本局±分、结算浮层亮分三处复用，
// 避免算分规则在多处漂移。

/**
 * 由一局的 finishRank 与赢家座位，算出每个座位的本局积分增量。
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
  const winners = new Set([first, (first + 2) % 4]);

  for (const [seat, rank] of Object.entries(ranks)) {
    const s = Number(seat);
    const r = Number(rank);
    let delta = 0;
    if (s === first) delta = 3;
    else if (winners.has(s)) delta = 2;
    else if (r === 2) delta = -1;
    else delta = -2;
    deltas[s] = delta;
  }
  return deltas;
}

/**
 * 计算单个座位的本局积分增量（供落库循环复用）。
 */
export function scoreDeltaFor(game, seat) {
  return scoreDeltas(game)[Number(seat)] ?? 0;
}
