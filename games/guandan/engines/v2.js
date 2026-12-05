// Guandan-Knowledge v2「谋定 Tactician」——知识驱动引擎（P1 最小可用）。
//
// 与 v1 磐石的根本差异：v1 搜索驱动（IS-MCTS 现场算），
// v2 知识驱动（分层知识模块先谋后动，P1 已落地：态势层 + 贡还策略层）。
//
// P1 决策流：
//   1. 进贡/还贡阶段 → trib.js 三原则/双模式选牌（v1 在此永远交最大/最小）
//   2. 残局（≤8 张）→ endgame.js 精确求解短路（tier2 档也能享受残局精确）
//   3. 其余出牌 → 回落 core tier2 启发式（保证不出非法/离谱动作）
//
// P2 计划：组牌规划 compo.js + 角色分工 role.js；
// P3 计划：playbook.js 技巧库 + tempo.js 炸弹时机。
import { decide as tier2Decide, setRng, enumeratePlays } from '../ai.js';
import { solveEndgame, solveEndgame2 } from '../endgame.js';
import { PHASE, aiTributeCard } from '../game.js';
import { chooseTributeAction } from './v2/trib.js';
import { readSitu } from './v2/situ.js';
import { pickLead } from './v2/compo.js';
import { judgeRole, shouldPassToPartner } from './v2/role.js';
import { mlFollow } from './v2/mlbel.js';   // B 线第五层：ML 信念跟牌（GD_V2_MLBEL=1 开）

// P2 消融开关。
// 2026-12-04 翻转默认值：由「默认开」改为「默认关」。
// §23 + 1000 对干净消融证实 COMPO 是稳定负贡献（-8~-9 点）、ROLE 中性，
// 纯 tier2 底座（知识层全关）才是 v2 当前最强形态。生产默认改为干净底座，
// 显式设 GD_V2_COMPO=1 / GD_V2_ROLE=1 才开启对应层（消融/研究用）。
const LAYERS = { compo: false, role: false };
// 层开关每次决策动态读 env（GD_V2_COMPO/GD_V2_ROLE）：未设或非 '1' 一律关闭。
// （原来只在 import 时读一次，同档碰撞工具在局中按座位切换环境变量完全无效。）
// 2026-12-04 P0 修死代码：原来 layerOn 只读 env，LAYERS/__setLayers 完全不生效，
// 导致 tools/v2_ab_test.mjs 左右手跑同一策略（§24 遗留）。
// 新语义：env 显式设为 '2' 或未设时，由 LAYERS 决定（进程内切换）；
// env 显式设 '1'/'0' 时以 env 为准（保留 ab_collide 的按座位同档碰撞能力）。
function layerOn(name) {
  if (name === 'mlbel') return process.env.GD_V2_MLBEL === '1';
  const env = process.env[name === 'compo' ? 'GD_V2_COMPO' : 'GD_V2_ROLE'];
  if (env === '1') return true;
  if (env === '0') return false;
  // env 未设 或 设为 '2'（交给进程内 LAYERS）
  return !!LAYERS[name];
}
export function __setLayers(o = {}) {
  if ('compo' in o) LAYERS.compo = !!o.compo;
  if ('role' in o) LAYERS.role = !!o.role;
}

export const id = 'v2';
export const name = '谋定 Tactician';
export const meta = Object.freeze({
  id,
  name,
  label: 'Guandan-Knowledge v2',
  core: 'engines/v2/{situ,trib,compo,role}.js + endgame.js 短路 + tier2 回落',
  capabilities: ['knowledge-driven', 'tribute-strategy', 'endgame-solver', 'compo-planning', 'role-division', 'heuristic-fallback'],
  baseline: '默认干净底座：贡还策略 + 残局求解 + tier2 回落（COMPO/ROLE 默认关，GD_V2_*=1 显式开启）',
  frozen: false,
});

/**
 * 统一决策接口（与 v1 同签名）：
 *   decide(game, seat, tier=2, styleKnobs?) -> { action:'play'|'pass', cards? }
 * 进贡阶段返回 { action:'tribute', card, reason }。
 * @param {object} [styleKnobs] 本次决策的风格旋钮覆盖集（L1-2 透传给 core 回落层）。
 *   贡还（trib）/ 残局（endgame）/ 角色（role）层不读 CFG，无需覆盖。
 */
export function decide(game, seat, tier = 2, styleKnobs) {
  // 1) 贡还窗口：进贡无选择权（强制最大牌），只有还贡走知识层策略
  if (game.phase === PHASE.TRIBUTE && game.tributeTask && game.tributeTask.from === seat) {
    const t = game.tributeTask;
    if (t.kind === 'return') {
      const r = chooseTributeAction(game, seat);
      if (r && r.card) return { action: 'tribute', card: r.card, reason: r.reason };
    }
    // 进贡 / 知识层无解：交内置最大牌（规则强制）
    const card = aiTributeCard(game, seat);
    if (card) return { action: 'tribute', card, reason: '进贡强制交最大牌' };
  }

  // 2) 出牌阶段：残局求解短路（≤8 张，解分 ≥2 才采用，与 v1 同阈值）
  // §27 C1：GD_V2_EG2=1 时用双方对抗解 solveEndgame2「互斥替代」单方解；
  // 默认（未设/0）完全走原 solveEndgame，与生产干净底座一致。两路不叠加。
  if (game.phase === PHASE.PLAYING) {
    const hand = game.hands[seat] || [];
    if (hand.length > 0 && hand.length <= 8) {
      const useEG2 = process.env.GD_V2_EG2 === '1';
      let eg = null;
      try {
        eg = useEG2 ? solveEndgame2(game, seat, game.level) : solveEndgame(game, seat, game.level);
      } catch { /* 求解失败走回落 */ }
      if (eg && eg.score >= 2) {
        return { action: eg.action, cards: eg.cards, reason: useEG2 ? '残局对抗求解(EG2)' : '残局精确求解' };
      }
    }

    const prevInfo = game.lastPlay ? game.lastPlay.info : null;
    const prevSeat = game.lastPlaySeat;

    // P2-R1：助攻跟牌让权（谁打谁收）——先于一切候选逻辑
    if (layerOn('role') && prevInfo && prevSeat === (seat + 2) % 4) {
      const role = judgeRole(game, seat);
      if (shouldPassToPartner(game, seat, role, prevInfo)) {
        return { action: 'pass', reason: `R1 让权（${role.reason}）` };
      }
    }

    // B 线第五层：ML 信念跟牌——tier2 给出 pass 且 MLP 判定两家对手都压不住时，
    // 改为便宜跟牌。只动 pass→play 一个决策维度，收益归因干净（§25）。
    // 插入点在 tier2 回落之前？不——需要 tier2 的 pass 结论，所以包在回落外层：
    if (layerOn('mlbel')) {
      const t2 = tier2Decide(game, seat, tier, styleKnobs);
      const ml = t2 ? mlFollow(game, seat, tier, t2.action === 'pass' ? 'pass' : { cards: t2.cards }) : null;
      if (ml) return ml;
      if (t2) return { ...t2, reason: '回落 tier2 启发式' };
    }

    // P2-C：领出知识改选——tier2 全候选之上按组牌心法重排
    if (layerOn('compo') && !prevInfo && hand.length > 0) {
      const plays = enumeratePlays(hand, game.level, null);
      const lead = pickLead(game, seat, plays);
      if (lead) return { action: 'play', cards: lead.cards, reason: `领出组牌心法（${lead.info.type}）` };
    }

    // 3) 回落 core 启发式（跟牌/非改选场景，非法动作风险为零）
    // 2026-12-04 修 bug：原来硬编码 tier=2，导致传入的档位被忽略，
    // 「v2 档位3」实际跑的是 2 档逻辑，档位设置对 v2 完全无效。
    const mv = tier2Decide(game, seat, tier, styleKnobs);
    if (mv) return { ...mv, reason: '回落 tier2 启发式' };
  }

  // 兜底（不应到达）
  return tier2Decide(game, seat, tier, styleKnobs) || { action: 'pass' };
}

// 贡还阶段专用口：生产 ws.js 的 AI 代选直接调它（不经 decide）。
// 进贡无选择权（强制最大牌），只有还贡返回策略选牌。
export function decideTribute(game, seat) {
  if (!game || !game.tributeTask || game.tributeTask.from !== seat) return null;
  const t = game.tributeTask;
  if (t.kind === 'return') {
    const r = chooseTributeAction(game, seat);
    if (r && r.card) return r;
  }
  const card = aiTributeCard(game, seat);
  return card ? { card, reason: '进贡强制交最大牌' } : null;
}

// 随机源透传（回落层 core 需要；对打台/单测靠它复现）
export { setRng };

export function config() { return null; } // v2 无时间预算可调

// 态势只读口（调试/轨迹用）
export function situ(game, seat) { return readSitu(game, seat); }
