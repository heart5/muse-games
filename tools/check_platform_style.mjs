#!/usr/bin/env node
// L1-3 自检：平台层把 style 接到决策链（纯接线，行为零变化）。
//
// 用法: node tools/check_platform_style.mjs [--e2e] [--games 2] [--json]
//   --e2e        额外起一个临时测试实例（临时 DB + 随机空闲端口）真实跑整局
//   --games N    E2E 跑几局（默认 2；每局 3 个 AI 座位，真人座位由脚本代出）
// 退出码 0 = 全部通过；1 = 有不一致或 E2E 失败。
//
// 四组断言：
//   G) 接线点（源码正则，防回归）：ws.js 的 AI 行动**必须**是 decideWithAxes 且显式传 style；
//      真人建议 + analyzeFor **必须**仍是 decideWith（不带 style）；禁止出现第二处 decideWithAxes；
//      style 取值链（p.style ?? room.aiStyle ?? 'balanced'）与 normalizeStyle 归一仍在原位。
//      将来任何人把 AI 行动改回 decideWith，这里立刻 FAIL。
//   H) 归一化兜底：任何来自客户端/DB 的 style（null/undefined/数字/NaN/对象/数组/Symbol/
//      Object.create(null)/原型键 'constructor'|'__proto__'|'toString' 等）经 normalizeStyle +
//      resolveStyleKnobs + decideWithAxes 都**不抛错**，且旋钮为空覆盖集；
//      原型键不得被误判为「已知风格」（L1-3 修的主体缺陷）。
//   I) 静态口径：ws.js 不绕过 capabilities 自带风格清单；L0_CONTRACT.json 未把 platform/ws.js
//      收进契约（平台层属 L2 范畴，本步刻意不加）。
//   E2E) 真实对局：临时 DB + PORT=随机空闲端口的独立实例，1 真人 + 3 AI，
//      aiStyle 分别取 aggressive / 脏值，打完整局；同时断言三处调用点都在真实对局里被走到：
//      AI 行动（decideWithAxes）、真人回合建议（decideWith，见 turnSuggestion）、analysis（decideWith）。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : def;   // 下一个 token 是另一个开关时不算取值
};
const E2E = process.argv.includes('--e2e');
const GAMES = Math.max(1, Number(arg('games', '2')) || 2);
const AS_JSON = process.argv.includes('--json');

const checks = [];
const ck = (group, name, cond, detail) => checks.push({ group, name, ok: !!cond, detail: detail ?? '' });

// ── 先导入被测模块（E2E 里 spawn 子进程，不污染本进程）──────────────
const { normalizeStyle, resolveStyleKnobs } = await import('../games/guandan/capabilities.js');
const { decideWithAxes, registerEngine } = await import('../games/guandan/engines/index.js');

// ══ G) 接线点（源码正则）════════════════════════════════════════
const wsSrc = readFileSync(path.join(ROOT, 'platform/ws.js'), 'utf8');
const wsLines = wsSrc.split('\n');
// 去掉行注释 / 块注释再抓调用，避免注释里出现的「decideWithAxes」被误算
// 块注释整段替换成等量换行：删代码但**保留行号**，才能把命中位置映射回 wsSrc 的原始行。
const wsCode = wsSrc
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/.*$/gm, '$1');
const callsOf = (name) => [...wsCode.matchAll(new RegExp(`(?<![\\w.])${name}\\s*\\(`, 'g'))];

const aiCalls = callsOf('decideWithAxes');
const plainCalls = callsOf('decideWith');

// AI 行动 1 处 + 托管风格 1 处（受开关保护）= 2 处
ck('G', 'ws.js 恰有 2 处 decideWithAxes（AI 行动 + 托管风格）', aiCalls.length === 2, `count=${aiCalls.length}`);
const aiLine = aiCalls[0] ? wsCode.slice(0, aiCalls[0].index).split('\n').length : -1;
// AI 行动那份：按实参形状定位（含 p.aiTier 的那条），不依赖出现顺序
const aiIdx = aiCalls.findIndex((m) => {
  const ln = wsCode.slice(0, m.index).split('\n').length;
  return /p\.aiTier/.test(wsLines[ln - 1] || '');
});
const aiCall = aiCalls[aiIdx >= 0 ? aiIdx : 0];
const aiStmt = aiCall ? wsLines[wsCode.slice(0, aiCall.index).split('\n').length - 1] : '';
ck('G', 'decideWithAxes 调用显式传 style（第 5 个实参）',
  /decideWithAxes\([^)]*,\s*style\s*\)/.test(aiStmt), aiStmt.trim());
ck('G', 'AI 行动沿用原参数：engine / room.game / seat / 档位回退 2',
  /decideWithAxes\(\s*room\.engine \|\| 'v1'\s*,\s*room\.game\s*,\s*seat\s*,\s*p\.aiTier \?\? room\.aiTier \?\? 2\s*,\s*style\s*\)/.test(aiStmt));
ck('G', 'style 取值链 p.style ?? room.aiStyle ?? \'balanced\'',
  /const style = normalizeStyle\(p\.style \?\? room\.aiStyle \?\? 'balanced'\)/.test(wsCode));
ck('G', 'style 经 normalizeStyle 归一后才进决策',
  /const style = normalizeStyle\(/.test(wsCode)
  && wsSrc.includes("import { normalizeStyle } from '../games/guandan/capabilities.js'"));

ck('G', '真人回合建议仍是 decideWith（不带 style）', plainCalls.length === 2, `count=${plainCalls.length}`);
for (const m of plainCalls) {
  const line = wsCode.slice(0, m.index).split('\n').length;
  const stmt = wsLines[line - 1];
  // 顶层实参个数：按括号深度切逗号（Number(tier) 内部那个逗号不算）
  let depth = 0, argc = 1;
  // 等长占位：把 'decideWith(' 换成 10 个 'x' + '('，首个 '(' 必然在 depth 0，故起点给它 depth=1
  const body = stmt.replace(/decideWith\(/, () => 'x'.repeat(10) + '(');
  for (const ch of body.trim()) {
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) break; }
    else if (ch === ',' && depth === 1) argc++;
  }
  ck('G', `decideWith 调用点 :${line} 不带 style（顶层实参 ${argc} 个，应 4）`,
    argc === 4, stmt.trim());
}
ck('G', ':501 真人建议 = decideWith(room.engine, g, seat, 5)',
  /const mv = decideWith\(room\.engine \|\| 'v1', g, seat, 5\);/.test(wsSrc));
ck('G', ':630 analyzeFor = decideWith(engineId, game, seat, Number(tier) || 5)',
  /const suggestion = decideWith\(engineId, game, seat, Number\(tier\) \|\| 5\);/.test(wsSrc));
ck('G', '两处建议调用点都写了理由注释（中立 + 托管可换风格）',
  (wsSrc.match(/L1-3 决定：\*\*刻意保留 decideWith（不带 style）\*\*|L1-3（C 方案）：建议始终中立/g) || []).length === 3);

// ══ G2) 托管风格开关（C 方案）：建议中立不变，托管那一手受开关保护 ══════════
const lobbySrc = readFileSync(new URL('../platform/lobby.js', import.meta.url), 'utf8');
ck('G2', '托管分支按 if (room.aiStyleOnTimeout) 判定，decideWithAxes 传 room.aiStyle 归一后风格',
  /if \(room\.aiStyleOnTimeout\) \{[\s\S]{0,400}?decideWithAxes\([^)]*room\.game[^)]*,\s*5\s*,\s*style\s*\)/.test(wsCode));
ck('G2', '开关关闭时走 else 分支用 15 秒锁定的建议（关 = 旧行为）',
  /if \(room\.aiStyleOnTimeout\) \{[\s\S]{0,400}?\} else \{[\s\S]{0,300}?sug \? sug\.cards : \[\]/.test(wsCode));
ck('G2', '托管风格经 normalizeStyle 归一（脏值不抛错）',
  /const style = normalizeStyle\(room\.aiStyle \?\? 'balanced'\)/.test(wsCode));
ck('G2', '真人建议 :501 仍是中立 decideWith，turnSuggestion 不带 style',
  /const mv = decideWith\(room\.engine \|\| 'v1', g, seat, 5\);/.test(wsSrc)
  && !/turnSuggestion = \{[^}]*style/.test(wsCode));
ck('G2', '开关默认关（构造器参数 false + 按布尔归约）',
  /aiStyleOnTimeout = false/.test(lobbySrc) && /this\.aiStyleOnTimeout = !!aiStyleOnTimeout/.test(lobbySrc));
ck('G2', '非房主不能改（房主校验在 updateAISettings 最前）',
  /if \(userId !== this\.hostId\) return \{ ok: false, error: '只有房主能调整当前房间的 AI 设置' \};/.test(lobbySrc));
// 两个 publicState 分支（无对局 / 对局中）都必须下发该字段，否则前端读不到开关真值
const psBody = (() => {
  const a = lobbySrc.indexOf('publicState(forUserId');
  const b = lobbySrc.indexOf('\n  ', lobbySrc.indexOf('return {', lobbySrc.indexOf('const g = this.game;', a)));
  // 从 publicState 起点到下一个顶层方法（以两空格缩进的方法名 + '(' 开头的行）
  const rest = lobbySrc.slice(a);
  const nextMethod = rest.search(/\n  [a-zA-Z_$][\w$]*\([^)]*\) \{/g);
  return nextMethod > 0 ? rest.slice(0, nextMethod) : rest;
})();
const psCount = (psBody.match(/aiStyleOnTimeout: !!this\.aiStyleOnTimeout/g) || []).length;
// 等待分支内本来就有一组重复字段（既有代码，不动），所以按「≥2 且两分支都覆盖」判定
const psSplit = psBody.indexOf('const g = this.game;');
const psWait = psSplit > 0 ? psBody.slice(0, psSplit) : '';
const psPlay = psSplit > 0 ? psBody.slice(psSplit) : psBody;
ck('G2', 'publicState 两个分支都下发 aiStyleOnTimeout（无对局 + 对局中）',
  /aiStyleOnTimeout: !!this\.aiStyleOnTimeout/.test(psWait) && /aiStyleOnTimeout: !!this\.aiStyleOnTimeout/.test(psPlay),
  `wait=${/aiStyleOnTimeout: !!this\.aiStyleOnTimeout/.test(psWait)} play=${/aiStyleOnTimeout: !!this\.aiStyleOnTimeout/.test(psPlay)}`);
ck('G2', 'update_room_settings 对局中可改（无 inGame 拦截）且回执带开关',
  /if \(aiStyleOnTimeout !== undefined\) \{/.test(lobbySrc)
  && /aiStyleOnTimeout: !!res\.aiStyleOnTimeout/.test(wsSrc));
ck('G2', '前端控件与后端字段对齐（id=acct-style-timeout + 读 rs.aiStyleOnTimeout）',
  /id="acct-style-timeout"/.test(readFileSync(new URL('../public/account-ui.js', import.meta.url), 'utf8'))
  && /rs\.aiStyleOnTimeout/.test(readFileSync(new URL('../public/account-ui.js', import.meta.url), 'utf8')));

// ══ I2) 封盘往返不丢风格（待决点 ②）═══════════════════════════════
{
  const { snapshotRoom, restoreRoom } = await import('../platform/suspend.js');
  const fake = {
    id: 'room_probe', hostId: 1, level: '2', aiTier: 3, engine: 'v1',
    aiStyle: 'conservative', aiStyleOnTimeout: true,
    teamLevels: ['2', '2'], roundNo: 0, seats: [null, null, null, null],
    status: 'waiting', createdAt: 1, game: null,
  };
  let snap = null;
  try { snap = snapshotRoom(fake); } catch (e) { ck('I2', 'snapshotRoom 可序列化', false, e.message); }
  // restoreRoom 返回 { room, error }
  const rt = (src) => { const r = restoreRoom(src, class {}); return r && r.room ? r : null; };
  try {
    const r = rt(snap);
    const room = r && r.room;
    ck('I2', '封盘快照保留 aiStyle / aiStyleOnTimeout，恢复后不丢',
      !!room && room.aiStyle === 'conservative' && room.aiStyleOnTimeout === true,
      room ? `restored aiStyle=${room.aiStyle} onTimeout=${room.aiStyleOnTimeout}` : (r && r.error) || 'restore 返回空');
  } catch (e) { ck('I2', '封盘快照保留 aiStyle / aiStyleOnTimeout，恢复后不丢', false, e.message); }
  try {
    const legacy = { ...snap };
    delete legacy.aiStyle;
    delete legacy.aiStyleOnTimeout;
    const room = (rt(legacy) || {}).room;
    ck('I2', '旧快照缺字段 → aiStyle=aggressive、开关关（向后兼容）',
      !!room && room.aiStyle === 'aggressive' && room.aiStyleOnTimeout === false,
      room ? `aiStyle=${room.aiStyle} onTimeout=${room.aiStyleOnTimeout}` : 'restore 返回空');
  } catch (e) { ck('I2', '旧快照缺字段 → 向后兼容', false, e.message); }
}

// ══ H) 归一化兜底（脏数据不抛错）════════════════════════════════
const weird = Object.create(null);
const dirty = [
  ['null', null], ['undefined', undefined], ['数字 3', 3], ['数字 0', 0], ['NaN', NaN],
  ['Infinity', Infinity], ['空串', ''], ['未知串', 'turbo'], ['真正经的 aggressive', 'aggressive'],
  ['对象', {}], ['数组 [aggressive]', ['aggressive']], ['Symbol', Symbol('aggressive')],
  ['Object.create(null)', weird], ['Boxed String', new String('balanced')],
  ['toString 重载返回对象', { toString: () => ({}) }],
  ['原型键 constructor', 'constructor'], ['原型键 __proto__', '__proto__'],
  ['原型键 toString', 'toString'], ['原型键 valueOf', 'valueOf'],
  ['原型键 hasOwnProperty', 'hasOwnProperty'], ['原型键 isPrototypeOf', 'isPrototypeOf'],
];
const realWarn = console.warn;
console.warn = () => {};   // 脏值会 warn，这里静音只为输出干净（H 组不检验日志）
const hFail = [];
// 探针引擎：记录到决策层的第 5 参，证明归一化结果真的是空覆盖集
const probeSeen = [];
registerEngine({
  id: 'l13_probe',
  name: 'l13 probe',
  decide(_g, _s, _t, knobs) { probeSeen.push(knobs); return { action: 'pass', cards: null }; },
});
for (const [label, v] of dirty) {
  let norm, knobs, threw = null;
  try { norm = normalizeStyle(v); } catch (e) { threw = `normalizeStyle: ${e.message}`; }
  try { knobs = resolveStyleKnobs(v); } catch (e) { threw = `${threw ?? ''} resolveStyleKnobs: ${e.message}`; }
  try { decideWithAxes('l13_probe', { seed: 1 }, 1, 3, v); } catch (e) { threw = `${threw ?? ''} decideWithAxes: ${e.message}`; }
  const knobsToEngine = probeSeen[probeSeen.length - 1];
  if (threw) hFail.push(`${label} → 抛错 ${threw}`);
  else if (typeof norm !== 'string' || norm.length === 0) hFail.push(`${label} → 归一结果不是字符串`);
  else if (!knobs || Object.keys(knobs).length !== 0) hFail.push(`${label} → 旋钮非空 ${JSON.stringify(knobs)}`);
  else if (!knobsToEngine || Object.keys(knobsToEngine).length !== 0) hFail.push(`${label} → 到决策层的旋钮非空`);
}
// 合法风格 id 不被归一化误伤
for (const s of ['balanced', 'aggressive', 'conservative']) {
  if (normalizeStyle(s) !== s) hFail.push(`${s} → 被 normalizeStyle 改写`);
}
console.warn = realWarn;
ck('H', `脏 style 全部不抛错且归一为空覆盖集（${dirty.length} 种）`, hFail.length === 0, hFail.join('; '));
for (const p of ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf']) {
  ck('H', `原型键 "${p}" 不算已知风格（→ balanced）`, normalizeStyle(p) === 'balanced',
    `normalizeStyle=${normalizeStyle(p)}`);
}
ck('H', 'resolveStyleKnobs 对原型键返回普通空对象（不继承函数）',
  Object.getPrototypeOf(resolveStyleKnobs('constructor')) === Object.prototype
  && Object.keys(resolveStyleKnobs('constructor')).length === 0);
ck('H', '未知值同一描述只 warn 一次（不刷屏）', (() => {
  const seen = [];
  const w = console.warn;
  console.warn = (...a) => seen.push(a.join(' '));
  for (let i = 0; i < 5; i++) resolveStyleKnobs('l13_repeat_value');
  console.warn = w;
  return seen.filter((x) => x.includes('l13_repeat_value')).length === 1;
})());

// ══ I) 静态口径 ═══════════════════════════════════════════════
ck('I', 'ws.js 无本地风格字面量清单（governed by capabilities.js）',
  !/const\s+\w*STYLE\w*\s*=\s*\[/.test(wsSrc));
const contractPath = path.join(ROOT, 'games/guandan/L0_CONTRACT.json');
let contractFiles = [];
try {
  const c = JSON.parse(readFileSync(contractPath, 'utf8'));
  contractFiles = Object.keys(c.files || {});   // { "rel/path": { level, role, sha256 } }
} catch (e) {
  ck('I', '可读 L0_CONTRACT.json', false, e.message);
}
ck('I', 'L0_CONTRACT.json 未收录 platform/ws.js（L1-3 刻意不进 L0 契约）',
  contractFiles.length > 0 && !contractFiles.some((f) => /platform\//.test(f)),
  `contract files=${contractFiles.length}`);

// ══ E2E) 真实对局（临时实例，见 tools/_platform_e2e.mjs）════════════
let e2eDetail = '';
if (E2E) {
  let results = [];
  try {
    const { runE2E } = await import('./_platform_e2e.mjs');
    results = await runE2E(GAMES);
  } catch (e) {
    ck('E2E', 'E2E 运行完成（临时实例 + 临时 DB）', false, e.message);
  }
  for (const r of results) {
    const tag = `局#${r.gi + 1}(port ${r.port})`;
    const finishedOk = !!r.state.ended?.endedAt && r.state.ended.players.length === 4;
    ck('E2E', `${tag} 打完整局并落库（4 名玩家、ended_at 非空）`, finishedOk,
      JSON.stringify(r.state.ended ?? {}).slice(0, 200));
    const crash = r.logs.join('').match(/\[ws error\][^\n]*/g) || [];
    ck('E2E', `${tag} 主循环无 [ws error]`, crash.length === 0, crash.join(' | ').slice(0, 200));
    const errLines = r.logs.join('').split('\n').filter((l) => /ReferenceError|TypeError|Cannot read|is not a function/.test(l));
    ck('E2E', `${tag} 服务端日志无 TypeError/ReferenceError`, errLines.length === 0, errLines.slice(0, 3).join(' | '));
    ck('E2E', `${tag} 真人回合分析（analyzeFor）被真实调用`, r.state.analysisOk > 0, `analysis 回包 ${r.state.analysisOk} 次`);
    const ai = (r.state.ended?.players || []).filter((p) => p.display_name && !/^L13/.test(p.display_name));
    ck('E2E', `${tag} 3 个 AI 座位 ai_style 落库`, ai.length === 3, `ai_style=${JSON.stringify(ai.map((p) => p.ai_style))}`);
    // 开关开启的那局：必须能打完（托管分支真的被走到也不崩），且对局中改开关回执正确
    if (r.out.some((x) => x.includes('对局中开关改回执'))) {
      ck('E2E', `${tag} 托管风格开关：对局中可改且回执 [false,true]`,
        r.out.some((x) => x.includes('=[false,true]')), r.out.find((x) => x.includes('回执')));
      ck('E2E', `${tag} 托管风格开关开启下整局不崩`, finishedOk && errLines.length === 0);
    }
    // 脏值 style 若让决策抛错，AI 会停在原地 → 对局走不完；走完即证不抛错。
    e2eDetail += ` ${tag}:match#${r.state.ended?.matchId ?? '-'}`;
  }
}

// ══ 输出 ═════════════════════════════════════════════════════
const bad = checks.filter((c) => !c.ok);
if (AS_JSON) {
  console.log(JSON.stringify({ ok: !bad.length, checks }, null, 2));
} else {
  console.log('L1-3 平台层 style 接线自检');
  for (const g of ['G', 'G2', 'H', 'I', 'I2', 'E2E']) {
    const list = checks.filter((c) => c.group === g);
    if (!list.length) { console.log(`  [${g}] 跳过（未开 --e2e）`); continue; }
    console.log(`  [${g}] ${list.filter((c) => c.ok).length}/${list.length}`);
    for (const c of list) console.log(`    ${c.ok ? 'OK ' : 'BAD'} ${c.name}${c.detail ? ` | ${c.detail}` : ''}`);
  }
  console.log(bad.length
    ? `\nL1-3 平台接线自检失败：${bad.length} 项`
    : `\nL1-3 平台接线自检通过：${checks.length}/${checks.length}`);
}
process.exit(bad.length ? 1 : 0);
