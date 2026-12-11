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
import { fallbackDecide } from './v1/compat.js';
// 2026-12-11 路线 a · 方案 β：v2 自有启发式底座（零 v1 依赖）。
// GD_V2_OWNBASE=1 时 v2 用自己的底座取代 v1 compat，实现真正的引擎独立；
// 默认 0 保持生产现状（仍借 v1），行为零变化。
import { decide as ownBaseDecide, decideWithMCTS as ownBaseMCTS } from './v2/base.js';
import { CFG } from './shared/decision_base.js';
import { setRng } from '../foundation/rng.js';
import { enumeratePlays } from '../foundation/enumeration.js';
import { solveEndgame, solveEndgame2 } from '../foundation/endgame.js';
import { PHASE, aiTributeCard } from '../game.js';
// P1-2：贡还上移 L0，统一经 decideTributeFor；v2/trib.js 仅保留 shim 供旧 import 兼容。
import { decideTributeFor } from '../tribute.js';
import { readSitu } from './v2/situ.js';
import { pickLead } from './v2/compo.js';
import { judgeRole, shouldPassToPartner } from './v2/role.js';
import { mlFollow } from './v2/mlbel.js';   // B 线第五层：ML 信念跟牌（GD_V2_MLBEL=1 开）
// 阶段二新增 v2 专属决策层（开关默认关，GD_V2_TEMPO=1 / GD_V2_TOPGUARD=1 分别开启）。
// 两者都在「领出」这一 v1 硬规则 blockAt 的盲区里工作（decision.js:275 带 !isLead）。
import { tempoOn, judgeBombWaste } from './v2/tempo.js';
import { topguardOn, pickTopLead } from './v2/topguard.js';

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
  core: 'engines/v2/{situ,trib,compo,role,tempo,topguard}.js + endgame.js 短路 + tier2 回落',
  capabilities: ['knowledge-driven', 'tribute-strategy', 'endgame-solver', 'compo-planning', 'role-division', 'bomb-tempo', 'lead-topping', 'heuristic-fallback'],
  baseline: '默认干净底座：贡还策略 + 残局求解 + tier2 回落（COMPO/ROLE/TEMPO/TOPGUARD 默认关，GD_V2_*=1 显式开启）',
  frozen: false,
});

/**
 * 统一决策接口（与 v1 同签名）：
 *   decide(game, seat, tier=2, styleKnobs?) -> { action:'play'|'pass', cards? }
 * 进贡阶段返回 { action:'tribute', card, reason }。
 * @param {object} [styleKnobs] 本次决策的风格旋钮覆盖集（L1-2 透传给 core 回落层）。
 *   贡还（trib）/ 残局（endgame）/ 角色（role）层不读 CFG，无需覆盖。
 */
/**
 * v2 决策核心选择：自有底座（GD_V2_OWNBASE=1）或借 v1 compat（默认）。
 * 所有内部决策点都经此函数，保证开关只在一处生效、行为可整体切换。
 */
function coreDecide(game, seat, tier, styleKnobs) {
  if (process.env.GD_V2_OWNBASE !== '1') return fallbackDecide(game, seat, tier, styleKnobs);
  // 自有底座 + 共享 MCTS（GD_V2_OWNBASE_MCTS=1，且强档才搜索）：
  // 这是路线 a 的完整形态——v2 用自有启发式作策略，复用共享搜索，零 v1 依赖。
  if (process.env.GD_V2_OWNBASE_MCTS === '1' && tier >= 4) {
    const cfg = { ...CFG[tier], mcts: true };
    return ownBaseMCTS(game, seat, cfg, tier, styleKnobs);
  }
  return ownBaseDecide(game, seat, tier, styleKnobs);
}

export function decide(game, seat, tier = 2, styleKnobs) {
  // 1) 贡还窗口：统一经 L0（P1-2 彻底上移）
  if (game.phase === PHASE.TRIBUTE && game.tributeTask && game.tributeTask.from === seat) {
    const r = decideTributeFor(game, seat, true);
    if (r && r.card) return { action: 'tribute', card: r.card, reason: r.reason };
    // 进贡 / 策略无解：交内置最大牌（规则强制）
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
        // 残局解的空放闸门（GD_V2_TEMPO=1 才启用）。
        //
        // 为什么残局解也要过这道闸：solveEndgame 只优化「最少手数走完」，
        // 它的目标函数里没有炸弹成本 —— 于是会出现「明明有普通牌可走，
        // 却领出一枚炸弹收尾」。这类空放在复现里占 36 条中的 9 条（25%），
        // 而且全部因为残局短路在 tempo 层之前 return 而被漏掉。
        //
        // 口径收得很紧：只有当「炸弹并不比自己走普通牌更省手数」时才改选，
        // 若炸弹确实是走完的最快路径（bombHands < altHands），原样放行。
        if (tempoOn() && eg.action === 'play' && eg.cards?.length && !game.lastPlay) {
          const egPlays = enumeratePlays(hand, game.level, null);
          const egBomb = egPlays.find((p) => {
            const ids = (p.cards || []).map((c) => c.id).sort().join(',');
            return ids === (eg.cards || []).map((c) => c.id).sort().join(',');
          });
          if (egBomb) {
            const verdict = judgeBombWaste(game, seat, egBomb, egPlays);
            if (verdict.waste && verdict.best) {
              return { action: 'play', cards: verdict.best.cards, reason: `残局炸弹空放改选（${verdict.reason}）` };
            }
          }
        }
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
      const t2 = coreDecide(game, seat, tier, styleKnobs);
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

    // 阶段二：v2 专属领出层（两个开关默认关，关闭时本段整体跳过，零行为变化）
    //
    // 为什么插在 compo 之后、回落之前：这两层只处理「领出」（无上家），
    // 且需要全部候选才能判断「有没有更好的出法」，回落只给单一动作不够用。
    // 关闭任一开关不影响另一层；两个都关时这段不产生任何调用。
    if (!prevInfo && hand.length > 0 && (tempoOn() || topguardOn())) {
      const plays = enumeratePlays(hand, game.level, null);

      // 顶牌层：对手临门时按「难被接走 + 更快走完」改选
      if (topguardOn()) {
        const top = pickTopLead(game, seat, plays);
        if (top) return { action: 'play', cards: top.cards, reason: `顶牌（${top.reason}）` };
      }

      // 节奏层：领出的炸弹若并不比自己走普通牌更省手数 → 空放，改出普通牌
      if (tempoOn()) {
        const t2 = coreDecide(game, seat, tier, styleKnobs);
        if (t2 && t2.action === 'play') {
          const bombPlay = plays.find((p) => {
            const ids = (p.cards || []).map((c) => c.id).sort().join(',');
            return ids === (t2.cards || []).map((c) => c.id).sort().join(',');
          });
          if (bombPlay) {
            const verdict = judgeBombWaste(game, seat, bombPlay, plays);
            if (verdict.waste && verdict.best) {
              return { action: 'play', cards: verdict.best.cards, reason: `炸弹空放改选（${verdict.reason}）` };
            }
          }
        }
      }
    }

    // 3) 回落 core 启发式（跟牌/非改选场景，非法动作风险为零）
    // 2026-12-04 修 bug：原来硬编码 tier=2，导致传入的档位被忽略，
    // 「v2 档位3」实际跑的是 2 档逻辑，档位设置对 v2 完全无效。
    const mv = coreDecide(game, seat, tier, styleKnobs);
    if (mv) return mv; // 保留内部 reason（v2-MCTS / v2 底座 / 回落层各自标注）
  }

  // 兜底（不应到达）
  return coreDecide(game, seat, tier, styleKnobs) || { action: 'pass' };
}

// 贡还阶段专用口：生产 ws.js 的 AI 代选直接调它（不经 decide）。
// 进贡无选择权（强制最大牌），只有还贡返回策略选牌。
export function decideTribute(game, seat) {
  const r = decideTributeFor(game, seat, true);
  if (r && r.card) return r;
  const card = aiTributeCard(game, seat);
  return card ? { card, reason: '进贡强制交最大牌' } : null;
}

// 随机源透传（回落层 core 需要；对打台/单测靠它复现）
export { setRng };

export function config() { return null; } // v2 无时间预算可调

// 态势只读口（调试/轨迹用）
export function situ(game, seat) { return readSitu(game, seat); }
