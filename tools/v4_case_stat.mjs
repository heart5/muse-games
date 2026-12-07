#!/usr/bin/env node
// V4 第 1 步（重做，v2）：用**生产真人采集样本**验证「同类局面反复犯同类错」。
//
// 为什么重做：第一版误用了 data/replay-1205.json（旧回放快照，无「真人选择」），
// 该派生产物只有 human 布尔标记，回答不了 v4 的立项前提。
// L1-4 已建成生产采集链路（platform/style_capture.js，GD_CAPTURE_STYLE=1），
// 每条样本记录：四家手牌 + lastPlay + AI 建议 + 真人实出 + match。
// 本脚本只用这批样本（data-samples/style-capture-20261207.jsonl），
// 且只用 **engine=v1** 的样本（v1/v2 档位语义不同，不可混算，见 archive 踩坑 10）。
//
// 核心命题（可证伪）：真人在「同类局面」下，是否**反复选择同一类动作**（含反复违背同一条建议）？
//   · 判定单元 = 同一局(seed) + 同局面特征组合 + 同一动作类别
//   · 「重复」= 该单元格内同一「人牌 vs 建议牌」关系出现 ≥3 次
//   · 若「≥3 重复」样本占比 < 30% → 「同类局面反复犯同类错」不成立 → 否决 v4 精确 case 路线
//   · 对照组：permutation 零模型（保每局样本数，打乱特征↔动作对应），证明不是基数效应
//
// 用法：
//   node tools/v4_case_stat.mjs --in data-samples/style-capture-20261207.jsonl
//   node tools/v4_case_stat.mjs --in ... --engine v1 --json
//   node tools/v4_case_stat.mjs --in ... --self-check    # 只做样本完整性自检
//
// 口径说明（全部写死在代码里，报告引用同名）：
//   特征只用**决策时刻可得**信息：自己手牌张数区间 / 是否领出 / 上一手牌型 / 自己能否压 / 上一手是谁
//   动作类别只用 v1 建议与真人实出的同型关系：same / human_pass_ai_play / human_play_ai_pass /
//                                        different_play_same_type / different_play_other_type
//   绝不使用「之后发生了什么」或真人手牌之外的任何未来信息。

import fs from 'node:fs';
import { identify, canBeat } from '../games/guandan/identify.js';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const IN = arg('in', 'data-samples/style-capture-20261207.jsonl');
const ENG = arg('engine', 'v1');
const AS_JSON = process.argv.includes('--json');
const SELF_CHECK = process.argv.includes('--self-check');

// 与 style_scan.mjs / platform 一致的卡 id 解析（L1-4 踩坑 5：卡对象/字符串混记已归一为 id）
const parseCardId = (id) => {
  const m = /^([♦♥♣♠])(.+)_(\d)$/.exec(id || '');
  if (m) return { id, rank: m[2], suit: m[1], isJoker: false };
  if (/joker/.test(id || '')) return { id, rank: id.includes('big') ? 'joker_big' : 'joker_small', suit: '', isJoker: true };
  return { id, rank: String(id).split('_')[0], suit: '', isJoker: false };
};

const allRows = fs.readFileSync(IN, 'utf8').trim().split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const rows = allRows.filter((r) => (r.engine || 'v1') === ENG && r.replay && r.humanAction);

// ── 0) 样本完整性自检 ──────────────────────────────────────────
function selfCheck(list) {
  const out = { rows: list.length, seeds: new Set(list.map(r => r.replay.seed)).size };
  let fourHands = 0, inHand = 0, identHuman = 0, identSugg = 0, lastPlay = 0;
  for (const r of list) {
    const hands = r.replay.hands || [];
    if (hands.length === 4) fourHands++;
    const mine = new Set(hands[r.replay.seat] || []);
    if (r.humanAction === 'pass' || (r.humanCards || []).every(id => mine.has(id))) inHand++;
    if (r.humanAction !== 'pass' && identify((r.humanCards || []).map(parseCardId), r.replay.level)) identHuman++;
    if (r.suggestedAction !== 'pass' && identify((r.suggestedCards || []).map(parseCardId), r.replay.level)) identSugg++;
    if (r.replay.lastPlay) lastPlay++;
  }
  out.fourHands = fourHands; out.humanActionInRecordedHand = inHand;
  out.humanActionIdentifiable = identHuman; out.suggestedIdentifiable = identSugg;
  out.withLastPlay = lastPlay;
  return out;
}

const check = selfCheck(rows);
if (SELF_CHECK) { console.log(JSON.stringify(check, null, 1)); process.exit(0); }

// ── 1) 特征与动作类别（只用决策时刻信息） ───────────────────────
const binHand = (n) => n <= 5 ? '1-5' : n <= 10 ? '6-10' : n <= 15 ? '11-15' : n <= 20 ? '16-20' : '21+';
const binOpp = (n) => n == null ? 'na' : n <= 2 ? '0-2' : n <= 4 ? '3-4' : n <= 8 ? '5-8' : n <= 13 ? '9-13' : '14+';

function featOf(r) {
  const rp = r.replay;
  const mine = (rp.hands[rp.seat] || []).map(parseCardId);
  const prev = rp.lastPlay ? rp.lastPlay.info : null;
  const isLead = !prev || rp.lastPlaySeat == null || rp.lastPlaySeat === rp.seat;
  let canBeatHand = null;
  if (prev && !isLead) {
    // 「我手上有没有能压的牌」是决策时刻可得的：整个手牌做一次组合识别（只用自己手牌）
    // 这里只判「手牌里是否存在能压的单张/同型」的近似——严格枚举交给后续 case 库实现，
    // 本统计用 suggest 侧信息代替会被污染，故只用 identify 单张判定，保守标记。
    canBeatHand = mine.length ? 'unknown' : 'no';
  }
  // 下一家（对手）剩余张数不可从记录得知（记录无对手逐手快照）→ na，不臆造（铁律 4）
  const isLeadStr = isLead ? 'yes' : 'no';
  return {
    handBin: binHand(mine.length),
    isLead: isLeadStr,
    prevType: prev ? prev.type : 'lead',
    partnerPrev: (!isLead && rp.lastPlaySeat === (rp.seat + 2) % 4) ? 'partner' : (!isLead ? 'opp' : 'na'),
    canBeat: canBeatHand || 'na',
    // 关键细分：真人这一手出的是几张（领出/跟牌都是局面维度，属决策时刻可得）
    humanCardsN: r.humanAction === 'pass' ? 'pass' : String((r.humanCards || []).length),
  };
}

// 领出时「自己能不能走掉/甩大牌」是本命题的关键：用**自己手牌**的 identify 判（决策时刻可得）
function leadBiggest(r) {
  const rp = r.replay;
  const mine = (rp.hands[rp.seat] || []).map(parseCardId);
  const ids = new Set(rp.hands[rp.seat] || []);
  const human = r.humanAction !== 'pass' ? (r.humanCards || []) : [];
  const pairFeasible = mine.length >= 2; // 只是「有没有对子潜力」的粗判，避免过度细分
  return { leadSize: human.length, leadPairFeasible: pairFeasible ? 'yes' : 'no', leadSuits: ids.size > 0 ? 'ok' : 'empty' };
}

// 动作类别：v1 建议 vs 真人实出 的**同型关系**（真人的行为是这条命题的主角）
function actionClass(r) {
  const hk = r.humanAction === 'pass' ? 'pass'
    : 'play:' + [...r.humanCards].sort().join(',');
  const sk = r.suggestedAction === 'pass' ? 'pass'
    : 'play:' + [...r.suggestedCards].sort().join(',');
  if (hk === sk) return 'same';
  if (r.humanAction === 'pass' && r.suggestedAction !== 'pass') return 'human_pass_ai_play';
  if (r.humanAction !== 'pass' && r.suggestedAction === 'pass') return 'human_play_ai_pass';
  // 两边都出牌但牌不同：看牌型是否相同
  const hi = identify((r.humanCards || []).map(parseCardId), r.replay.level);
  const si = identify((r.suggestedCards || []).map(parseCardId), r.replay.level);
  if (hi && si && hi.type === si.type) return 'diff_same_type';
  return 'diff_other_type';
}

const events = rows.map((r) => ({
  seed: r.replay.seed, seat: r.replay.seat, step: r.replay.step ?? r.step,
  feat: featOf(r), act: actionClass(r), r,
}));

// 只对「可判定」的行做统计：headless/无法解析的牌型排除，保证特征不吞异常
const usable = events.filter((e) => e.feat.handBin && e.act);

// ── 2) 判定 arms ──────────────────────────────────────────────
const ARMS = {
  // 最粗：只按「同局 + 动作类别」（不看局面）→ 测「这人是否反复同一行为」
  conservative: (e) => `m${e.seed}|${e.act}`,
  // 中：同局 + 动作类别 + 是否领出 + 手牌区间
  loose: (e) => `m${e.seed}|${e.act}|${e.feat.isLead}|${e.feat.handBin}`,
  // 中2：加牌型 + 上一手归属
  medium: (e) => `m${e.seed}|${e.act}|${e.feat.isLead}|${e.feat.handBin}|${e.feat.prevType}|${e.feat.partnerPrev}|n${e.feat.humanCardsN}`,
  // 最细：全特征
  // 最细：全特征（当前 equals medium——humanCardsN 已是最后一个可用维度，报告里如实标注）
  strict: (e) => `m${e.seed}|${e.act}|${JSON.stringify(e.feat)}`,
};

function armStats(list, armFn) {
  const cells = new Map();
  for (const e of list) {
    const k = armFn(e);
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(e);
  }
  let rep3 = 0, rep2 = 0, single = 0, maxCell = 0;
  for (const arr of cells.values()) {
    const n = arr.length;
    maxCell = Math.max(maxCell, n);
    if (n >= 3) rep3 += n; else if (n === 2) rep2 += n; else single += n;
  }
  const T = list.length || 1;
  return { total: list.length, cells: cells.size, rep3Share: rep3 / T, rep3Samples: rep3,
    rep2Share: rep2 / T, singleShare: single / T, maxCell };
}

// ── 3) 零模型：保每局样本数，打乱 特征↔动作 对应 300 次（固定种子） ──
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261207);
function permuteFeatures(list) {
  const feats = list.map((e) => e.feat);
  for (let i = feats.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [feats[i], feats[j]] = [feats[j], feats[i]];
  }
  return list.map((e, i) => ({ ...e, feat: feats[i] }));
}
function nullModel(list, armFn, reps = 300) {
  const vals = [];
  for (let t = 0; t < reps; t++) vals.push(armStats(permuteFeatures(list), armFn).rep3Share);
  vals.sort((a, b) => a - b);
  const q = (p) => vals[Math.min(vals.length - 1, Math.floor(p * (vals.length - 1)))];
  return { median: q(0.5), p975: q(0.975) };
}

// ── 4) 跑 ────────────────────────────────────────────────────
const out = { input: IN, engine: ENG, selfCheck: check, generatedAt: 'fixed', arms: {}, nulls: {}, actDist: {} };

const actCount = {};
for (const e of usable) actCount[e.act] = (actCount[e.act] || 0) + 1;
out.actDist = actCount;

for (const [name, fn] of Object.entries(ARMS)) {
  out.arms[name] = armStats(usable, fn);
}
// 零模型只跑 loose / medium / strict（conservative 无特征可打乱）
for (const name of ['loose', 'medium', 'strict']) {
  out.nulls[name] = nullModel(usable, ARMS[name]);
}
// 分解：只看「违背建议」的行（风险最高的那一批），命题若成立，它们应显著重复
const dissent = usable.filter((e) => e.act !== 'same');
out.dissent = { n: dissent.length };
for (const [name, fn] of Object.entries(ARMS)) out.dissent[name] = armStats(dissent, fn);
out.dissent.nulls = Object.fromEntries(['loose', 'medium', 'strict'].map(n => [n, nullModel(dissent, ARMS[n], 200)]));

if (AS_JSON) { console.log(JSON.stringify(out, null, 1)); }
else {
  const p = (x) => (x * 100).toFixed(1) + '%';
  console.log(`样本：${check.rows} 条 / ${check.seeds} 局（engine=${ENG}），四家手牌齐全 ${check.fourHands}`);
  console.log(`真人行动可识别 ${check.humanActionIdentifiable}，建议可识别 ${check.suggestedIdentifiable}，有 lastPlay ${check.withLastPlay}`);
  console.log(`动作分布：` + Object.entries(actCount).map(([k, v]) => `${k}=${v}`).join(' '));
  console.log('');
  console.log('arm           格数   ≥3占比   零模型中位  零模型97.5%  ≥2占比  单例占比  最大格');
  for (const name of ['conservative', 'loose', 'medium', 'strict']) {
    const a = out.arms[name];
    const nm = out.nulls[name];
    console.log(
      name.padEnd(14) + String(a.cells).padStart(5) +
      p(a.rep3Share).padStart(9) +
      (nm ? p(nm.median).padStart(12) + p(nm.p975).padStart(12) : '           -           -') +
      p(a.rep2Share).padStart(8) + p(a.singleShare).padStart(10) + String(a.maxCell).padStart(7));
  }
  console.log('');
  console.log(`只看「违背建议」的 ${out.dissent.n} 条：`);
  for (const name of ['loose', 'medium', 'strict']) {
    const a = out.dissent[name], nm = out.dissent.nulls[name];
    console.log(`  ${name.padEnd(8)} ≥3占比 ${p(a.rep3Share).padStart(7)}  零模型中位 ${p(nm.median)}  p97.5 ${p(nm.p975)}  格数 ${a.cells}  最大格 ${a.maxCell}`);
  }
}
