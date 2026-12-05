// 快速推进：与 game.play 语义一致的极简实现（用于成千上万次 rollout，
// 避免 game.play 里 history/日志的开销）。utils 通过等价性测试校验。

import { identify } from '../../games/guandan/identify.js';
import { PHASE } from '../../games/guandan/game.js';

export function clonePlaying(g) {
  return {
    level: g.level,
    hands: g.hands.map((h) => h.slice()),
    discard: (g.discard || []).slice(),
    lastPlay: g.lastPlay ? { seat: g.lastPlay.seat, cards: g.lastPlay.cards.slice(), info: g.lastPlay.info } : null,
    lastPlaySeat: g.lastPlaySeat,
    passCount: g.passCount || 0,
    currentSeat: g.currentSeat,
    finished: (g.finished || []).slice(),
    finishRank: { ...(g.finishRank || {}) },
    history: [],
    seatPlays: {},
    responders: new Set(g.responders || []),
    phase: PHASE.PLAYING,
    players: g.players,
    seed: g.seed,
  };
}

export function applyMove(game, seat, mv) {
  const isPass = mv.action === 'pass' || !mv.cards || !mv.cards.length;
  if (isPass) {
    game.responders.add(seat);
  } else {
    const info = identify(mv.cards, game.level);
    const ids = new Set(mv.cards.map((c) => c.id));
    game.hands[seat] = game.hands[seat].filter((c) => !ids.has(c.id));
    for (const c of mv.cards) game.discard.push(c);
    game.lastPlay = { seat, cards: mv.cards.slice(), info };
    game.lastPlaySeat = seat;
    game.responders = new Set();
    game.seatPlays[seat] = { cards: mv.cards, info };
    if (!game.hands[seat].length && !game.finishRank[seat]) {
      game.finished.push(seat);
      game.finishRank[seat] = game.finished.length;
    }
    if (game.finished.length >= 3) {
      const remain = [0, 1, 2, 3].find((s) => !game.finishRank[s]);
      if (remain !== undefined) {
        game.finished.push(remain);
        game.finishRank[remain] = 4;
      }
      game.phase = PHASE.FINISHED;
      return;
    }
  }
  advanceSeat(game, seat);
}

function advanceSeat(game, from) {
  let next = from;
  for (let i = 0; i < 4; i++) {
    next = (next + 1) % 4;
    if (!game.finishRank[next]) break;
  }
  if (game.lastPlay) {
    const playSeat = game.lastPlaySeat;
    const active = [0, 1, 2, 3].filter((s) => !game.finishRank[s]);
    const others = active.filter((s) => s !== playSeat);
    if (others.every((s) => game.responders.has(s))) {
      game.lastPlay = null;
      game.lastPlaySeat = null;
      game.seatPlays = {};
      game.responders = new Set();
      let leader = playSeat;
      if (game.finishRank[playSeat]) {
        const partner = (playSeat + 2) % 4;
        leader = !game.finishRank[partner] ? partner : next;
      }
      game.currentSeat = leader;
      return;
    }
  }
  game.currentSeat = next;
}
