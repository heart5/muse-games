#!/usr/bin/env node
// L0 共享模块自检：纯函数出口 + identify 64/64 + 回放工具输出契约。
//
// 用法: node tools/check_l0_modules.mjs
// 不依赖外部 DB：用合成动作日志验证 actions.js 的纯函数不变式；
// identify 通过 node --test 子进程跑；回放工具输出契约在报告中由真实 DB 比对记录。

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inferLevel, inferDealer, levelRank, rankFromCardId, isBombInfo, isPartnerSteal, isNextSeat } from '../games/guandan/actions.js';
import { LEVEL_CARD_VALUE } from '../games/guandan/evaluation.js';
import { TIER_CAPABILITIES, STYLE_PRESETS, strengthToTier, normalizeStyle } from '../games/guandan/capabilities.js';
// 只在源码层确认 decideWithAxes 接口预留存在（V1 退役后生产 registry 仅 v3/v2）。

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const checks = [];
const ck = (name, cond) => { checks.push({ name, ok: !!cond }); };

// 1) actions.js 纯函数
ck('levelRank(11..14)', levelRank(11) === 'J' && levelRank(12) === 'Q' && levelRank(13) === 'K' && levelRank(14) === 'A');
ck('rankFromCardId', rankFromCardId('♥K_1') === 'K' && rankFromCardId('joker_big_0') === 'joker_big');
ck('isBombInfo', isBombInfo({ type: 'bomb' }) && isBombInfo({ type: 'four_kings' }) && !isBombInfo({ type: 'single' }));
ck('isPartnerSteal', isPartnerSteal(0, 2) && !isPartnerSteal(0, 1));
ck('isNextSeat', isNextSeat(0, 1) && isNextSeat(3, 0) && !isNextSeat(0, 2));
const acts = [
  { action: 'play', seat: 1, payload: JSON.stringify({ cards: ['♥2_0'], info: { power: LEVEL_CARD_VALUE, type: 'single' } }) },
  { action: 'tribute', seat: 3, payload: JSON.stringify({ from: 2, to: 0, cards: ['♠5_0'] }) },
];
ck('inferLevel', inferLevel(acts) === '2');
ck('inferDealer 进贡方', inferDealer(acts) === 2);
ck('inferDealer 无进贡', inferDealer([{ action: 'play', seat: 3 }]) === 3);

// 2) identify 全绿（子进程）。基线随测试数量同步：2026-12-10 顺序无关 +6 → 64，
//    王对三带对规则补正 +3 → 67，2026-12-17 歧义牌型 alts 回归 +1 → 68/68。
const t = spawnSync(process.execPath, ['--test', 'games/guandan/identify.test.js'], { cwd: ROOT, encoding: 'utf8' });
const pass = t.stdout.match(/^ℹ pass (\d+)$/m);
ck('identify.test.js 68/68', t.status === 0 && pass && Number(pass[1]) === 68);

// 3) P2 能力契约
ck('TIER_CAPABILITIES 1-5', Object.keys(TIER_CAPABILITIES).length === 5 && TIER_CAPABILITIES[5].belief === true);
// L1-4 后：conservative 已填值；balanced/aggressive 仍为空（恒等/无数据占位）。
ck('STYLE_PRESETS 三档且 balanced/aggressive 恒等',
  Object.keys(STYLE_PRESETS).length === 3
  && Object.keys(STYLE_PRESETS.balanced).length === 0
  && Object.keys(STYLE_PRESETS.aggressive).length === 0
  && Object.keys(STYLE_PRESETS.conservative).length === 2);
ck('strengthToTier', strengthToTier(3) === 3 && strengthToTier('tier5') === 5 && strengthToTier('x') === 2);
ck('normalizeStyle', normalizeStyle('aggressive') === 'aggressive' && normalizeStyle('nope') === 'balanced');
const enginesSrc = readFileSync(join(ROOT, 'games/guandan/engines/index.js'), 'utf8');
ck('decideWithAxes 接口预留', /export function decideWithAxes\(/.test(enginesSrc) && /return decideWith\(/.test(enginesSrc));

// 4) 共享模块 hash 登记（与 L0_CONTRACT 的 P-2 精神一致：模块存在且可加载）
for (const f of ['games/guandan/actions.js', 'games/guandan/replay.js']) {
  try { createHash('sha256').update(readFileSync(join(ROOT, f))).digest('hex'); ck(`模块可读 ${f}`, true); }
  catch { ck(`模块可读 ${f}`, false); }
}

for (const c of checks) console.log(`  ${c.ok ? 'OK ' : 'BAD'} ${c.name}`);
const bad = checks.filter((c) => !c.ok).length;
console.log(bad ? `\nL0 模块自检失败：${bad}/${checks.length}` : `\nL0 模块自检通过：${checks.length}/${checks.length}`);
process.exit(bad ? 1 : 0);
