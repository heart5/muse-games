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
//   J) 房间默认风格唯一出口（L1-3b）：platform/ 无裸 'balanced'、'aggressive' 只出现在
//      DEFAULT_ROOM_STYLE 定义与 AI_STYLES 白名单；DEFAULT_ROOM_STYLE='aggressive' 且
//      capabilities.DEFAULT_STYLE='balanced' 且两者不同；脏值覆盖集为空且不共享 aggressive 引用；
//      ws.js 两处兜底（原 :542/:627）确实引用 DEFAULT_ROOM_STYLE。
//   K) L1-3c：托管开关打开时「界面亮着的牌 === 实际出的牌」。
//      K1 建议计算有开/关两分支（开=decideWithAxes+normalizeStyle，关=4 参 decideWith）；
//      K2 托管分支不再二次 decideWithAxes（复用 turnSuggestion）；K3 publicState 四个分支都下发
//         defaultStyle；K4 public/ 无硬编码兜底字面量（前端走服务端下发的默认值）；
//      K5 运行时：开/关两种房态各造一个 Room，断言 turnSuggestion 与决策函数直接算的一致，
//         并用探针引擎证明「开关开时确实走了 axes 那条路径」。
//   E2E) 真实对局：临时 DB + PORT=随机空闲端口的独立实例，1 真人 + 3 AI，
//      aiStyle 分别取 aggressive / 脏值，打完整局；同时断言三处调用点都在真实对局里被走到：
//      AI 行动（decideWithAxes）、真人回合建议（decideWith，见 turnSuggestion）、analysis（decideWith）。

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
const { sanitizeEngineId, __allowEngineIdForSelfCheck } = await import('../platform/lobby.js');

// ══ G) 接线点（源码正则）════════════════════════════════════════
const wsSrc = readFileSync(path.join(ROOT, 'platform/ws.js'), 'utf8');
const wsLines = wsSrc.split('\n');
// 去掉行注释 / 块注释再抓调用，避免注释里出现的「decideWithAxes」被误算
// 块注释整段替换成等量换行：删代码但**保留行号**，才能把命中位置映射回 wsSrc 的原始行。
// 行注释只把注释正文换成空格、保留开头的缩进（否则 /^\s{2}方法/ 之类的结构判断会失效）。
// J 组同样用 stripComments 扫字面量：注释里提到 'balanced' 是说明，不是兜底值。
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/^([ \t]*)\/\/.*$/gm, '$1')
  .replace(/([^:])\/\/.*$/gm, '$1');
const wsCode = stripComments(wsSrc);
const callsOf = (name) => [...wsCode.matchAll(new RegExp(`(?<![\\w.])${name}\\s*\\(`, 'g'))];

const aiCalls = callsOf('decideWithAxes');
const plainCalls = callsOf('decideWith');

// AI 行动 1 处 + 真人建议「开关开」分支 1 处（原来那处「托管风格」在 L1-3c 已被移走）= 2 处
ck('G', 'ws.js 恰有 2 处 decideWithAxes（AI 行动 + 真人建议开关开分支）', aiCalls.length === 2, `count=${aiCalls.length}`);
const aiLine = aiCalls[0] ? wsCode.slice(0, aiCalls[0].index).split('\n').length : -1;
// AI 行动那份：按实参形状定位（含 p.aiTier 的那条），不依赖出现顺序
const aiIdx = aiCalls.findIndex((m) => {
  const ln = wsCode.slice(0, m.index).split('\n').length;
  return /p\.aiTier/.test(wsLines[ln - 1] || '');
});
const aiCall = aiCalls[aiIdx >= 0 ? aiIdx : 0];
const aiStmt = aiCall ? wsLines[wsCode.slice(0, aiCall.index).split('\n').length - 1] : '';
ck('G', 'decideWithAxes 调用显式传 style（第 5 个实参）',
  /decideWithAxes\([^;]*,\s*style\s*\)/.test(aiStmt), aiStmt.trim());
ck('G', 'AI 行动沿用原参数：engine / room.game / seat / 档位回退 2',
  /decideWithAxes\(\s*sanitizeEngineId\(room\.engine\)\s*,\s*room\.game\s*,\s*seat\s*,\s*p\.aiTier \?\? room\.aiTier \?\? 2\s*,\s*style\s*\)/.test(aiStmt));
ck('G', 'style 取值链 p.style ?? room.aiStyle ?? DEFAULT_ROOM_STYLE（L1-3b：不再是 \'balanced\'）',
  /const style = normalizeStyle\(p\.style \?\? room\.aiStyle \?\? DEFAULT_ROOM_STYLE\)/.test(wsCode));
ck('G', 'style 经 normalizeStyle 归一后才进决策',
  /const style = normalizeStyle\(/.test(wsCode)
  // normalizeStyle 由内核重导出，源码从 index.js 或 capabilities.js 导入均可（仅验证已被导入）。
  && /^\s*import\s*\{[^}]*\bnormalizeStyle\b[^}]*\}\s*from\s*['"][^'"]+['"]/m.test(wsSrc));

// 2 处 4 参调用：scheduleAITurn 的「开关关」分支 + analyzeFor 的算牌。
// 开关开分支走 decideWithAxes，不计入这里；两条路径由 K1/K5 分别盯着。
ck('G', '4 参 decideWith 恰 2 处（建议开关关分支 + analyzeFor）', plainCalls.length === 2, `count=${plainCalls.length}`);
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
ck('G', '真人建议「开关关」分支 = decideWith(room.engine, g, seat, 3)（P1-A 档位 5→3）',
  /: decideWith\(sanitizeEngineId\(room\.engine\), g, seat, 3\);/.test(wsSrc));
ck('G', 'analyzeFor = decideWith(engineId, game, seat, Number(tier) || 3)（默认档 3，算牌恒中立）',
  /const suggestion = decideWith\(engineId, game, seat, Number\(tier\) \|\| 3\);/.test(wsSrc));
ck('G', '两处建议调用点都写了理由注释（中立情形 + 开关开的例外，旧「建议始终中立」表述已删除）',
  /L1-3 决定：\*\*刻意保留 decideWith（不带 style）\*\*/.test(wsSrc)          // analyzeFor：恒中立
  && /L1-3 的中立理由仍成立/.test(wsSrc)                                        // 建议「开关关」分支：中立
  && !/建议始终中立/.test(wsSrc)                                               // 旧表述已删
  && /开关开时不再成立/.test(wsSrc));                                          // 设计变更已写明

// ══ G2) 托管风格开关：L1-3c 起开关作用点前移到「建议怎么算」，托管只照建议落子 ══════════
const lobbySrc = readFileSync(new URL('../platform/lobby.js', import.meta.url), 'utf8');
// L1-3c：托管不再按开关分支另算，而是照 turnSuggestion 落子；开关作用点前移到「建议怎么算」
ck('G2', '托管分支直接复用 turnSuggestion（无开关分支，取 sug.action / sug.cards）',
  /const sug = room\.turnSuggestion;[\s\S]{0,300}?const action = sug \? sug\.action : 'pass';[\s\S]{0,200}?const ids = sug \? sug\.cards : \[\];/.test(wsCode));
ck('G2', '托管定时器内不再出现 room.aiStyleOnTimeout / decideWith（不再二次计算）', (() => {
  const i = wsCode.indexOf('room._turnTimer = setTimeout');
  const j = wsCode.indexOf('HUMAN_TURN_MS);', i);
  const block = i >= 0 && j > i ? wsCode.slice(i, j) : '';
  return block.length > 0 && !/aiStyleOnTimeout/.test(block) && !/decideWith/.test(block);
})());
ck('G2', '建议开关开时的风格经 normalizeStyle 归一（脏值不抛错），兜底引用 DEFAULT_ROOM_STYLE',
  /normalizeStyle\(room\.aiStyle \?\? DEFAULT_ROOM_STYLE\)/.test(wsCode));
ck('G2', '真人建议「开关关」分支仍是 4 参 decideWith（档位 3），turnSuggestion 不带 style',
  /: decideWith\(sanitizeEngineId\(room\.engine\), g, seat, 3\);/.test(wsSrc)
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
    id: 'room_probe', hostId: 1, level: '2', aiTier: 3, engine: 'v3',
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
  // 注意：undefined 不是「脏值」而是「没传」——L1-3b 让 decideWithAxes 的 style 必传，
  // 漏传直接抛 TypeError（见下面单独的 H 断言 + J5）。清洗路径只受理「有值但坏了」。
  ['null', null], ['数字 3', 3], ['数字 0', 0], ['NaN', NaN],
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
ck('H', 'decideWithAxes 漏传 style → 立即 TypeError（不再静默按 balanced 兜底）', (() => {
  try { decideWithAxes('l13_probe', { seed: 1 }, 1, 3); return false; }
  catch (e) { return e instanceof TypeError && /style 必传/.test(e.message); }
})());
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

// ══ J) 房间默认风格唯一出口（L1-3b）════════════════════════════════
// 设计意图：内核 DEFAULT_STYLE 是**脏值清洗目标**（必须中立），平台 DEFAULT_ROOM_STYLE 是
// **业务默认**（aggressive）。两者刻意不同、不可合并；平台层不许再散落裸字面量，
// 否则 L1-4 填值后「房间的 aggressive 被静默换成 balanced」会变成难查的 bug。
{
  const lobbySrc2 = lobbySrc;   // 上面 G2 已读过 platform/lobby.js
  const STR_LIT = /(['"`])(aggressive|balanced)\1/g;
  // 所有被扫的 platform/ 源码文件：git 可见的 .js 非备份（*.bak* 被 .gitignore 排除）
  let tracked = [];
  try {
    tracked = execFileSync('git', ['ls-files', '-z', 'platform'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0').filter((f) => f && f.endsWith('.js') && !/\.bak/.test(f));
  } catch { /* 非 git 环境 → 退化为固定清单 */ }
  if (!tracked.length) tracked = ['platform/lobby.js', 'platform/ws.js', 'platform/suspend.js'];
  // stripComments 只把注释换成等长空白 → 行号与磁盘原文一一对应，J1/J2 报出的 file:line 可直接跳转
  const files = {};
  for (const f of tracked) files[f] = stripComments(readFileSync(path.join(ROOT, f), 'utf8'));

  const hits = (re) => Object.entries(files).flatMap(([f, txt]) =>
    [...txt.matchAll(STR_LIT)]
      .filter((m) => re(m[2]))
      .map((m) => `${f}:${txt.slice(0, m.index).split('\n').length}:${m[2]}`));

  // J1：不许出现裸 'balanced' —— 决策兜底处尤其（防回流到内核清洗默认）。
  //     AI_STYLES 白名单是**唯一豁免**：它是「合法风格 id 清单」（与内核 STYLE_IDS 同集），
  //     不是默认值；把 balanced 移出白名单会让客户端的合法选择失效，属另一类改动。
  const bal = hits((v) => v === 'balanced');
  // 豁免 = AI_STYLES 白名单所在行（行号会随注释增删漂移，动态取而非写死 :20）。
  const aiStylesLine = 'platform/lobby.js:'
    + (lobbySrc.split('\n').findIndex((l) => /^\s*const AI_STYLES\s*=/.test(l)) + 1);
  const balBad = bal.filter((h) => h !== `${aiStylesLine}:balanced`);
  ck('J1', "platform/ 无裸 'balanced' 字面量（唯一豁免：AI_STYLES 白名单）",
    balBad.length === 0, balBad.length ? balBad.join(', ') : `豁免 ${bal.length} 处：AI_STYLES 白名单`);

  // J2：'aggressive' 只允许两处「定义位置」——DEFAULT_ROOM_STYLE 定义行 + AI_STYLES 白名单行；
  //     其余风格默认值都必须引用 DEFAULT_ROOM_STYLE。
  const agg = hits((v) => v === 'aggressive');
  const aggBad = agg.filter((h) => {
    const ln = readFileSync(path.join(ROOT, h.split(':')[0]), 'utf8').split('\n')[Number(h.split(':')[1]) - 1] || '';
    return !(/^\s*export const DEFAULT_ROOM_STYLE = 'aggressive';\s*$/.test(ln)
      || /^\s*const AI_STYLES = \['aggressive', 'conservative', 'balanced'\];\s*$/.test(ln));
  });
  ck('J2', "platform/ 的 'aggressive' 仅出现在 DEFAULT_ROOM_STYLE 定义与 AI_STYLES 白名单",
    aggBad.length === 0, aggBad.join(', '));
  const refCount = (txt, re) => (txt.match(re) || []).length;
  const wsRefs = refCount(files['platform/ws.js'] || '', /DEFAULT_ROOM_STYLE/g);
  const lbRefs = refCount(files['platform/lobby.js'] || '', /DEFAULT_ROOM_STYLE/g);
  const spRefs = refCount(files['platform/suspend.js'] || '', /DEFAULT_ROOM_STYLE/g);
  // 约定处数（`git grep -n DEFAULT_ROOM_STYLE` 可复核）：
  //   ws     4 = import + :124 建房 + 建议开关开分支归一 + AI 行动兜底（L1-3c 去掉托管二次计算）
  //   lobby 11 = 1 定义 + 2 构造/归一 + 4 处 aiStyle 下发 + 4 处 defaultStyle 下发（L1-3c 新增）
  //   suspend 3 = import 1 + :44 快照 1 + :82 恢复 1
  ck('J2', `各文件引用 DEFAULT_ROOM_STYLE 恰为约定处数：ws ${wsRefs}=4 / lobby ${lbRefs}=11 / suspend ${spRefs}=3`,
    wsRefs === 4 && lbRefs === 11 && spRefs === 3, `ws=${wsRefs} lobby=${lbRefs} suspend=${spRefs}`);
  ck('J2', 'lobby.js 导出 DEFAULT_ROOM_STYLE（平台层唯一业务默认出口）',
    /^export const DEFAULT_ROOM_STYLE = 'aggressive';$/m.test(lobbySrc2));
  ck('J2', 'platform/ 不 import 内核 DEFAULT_STYLE 来充当房间默认（两者不得互相引用）',
    !/import[^;]*\bDEFAULT_STYLE\b[^;]*from[^;]*capabilities/.test(Object.values(files).join('\n')));

  // J3：设计意图的机器化——两个默认值必须**不同**；有人为「统一」改成一样，立刻 FAIL
  const { DEFAULT_STYLE } = await import('../games/guandan/capabilities.js');
  const { DEFAULT_ROOM_STYLE } = await import('../platform/lobby.js');
  ck('J3', "DEFAULT_ROOM_STYLE === 'aggressive'", DEFAULT_ROOM_STYLE === 'aggressive', String(DEFAULT_ROOM_STYLE));
  ck('J3', "capabilities.DEFAULT_STYLE === 'balanced'（内核清洗默认必须中立）",
    DEFAULT_STYLE === 'balanced', String(DEFAULT_STYLE));
  ck('J3', '两者必须不同（业务默认 ≠ 脏值清洗默认，不可合并）',
    DEFAULT_ROOM_STYLE !== DEFAULT_STYLE, `${DEFAULT_ROOM_STYLE} vs ${DEFAULT_STYLE}`);
  const { STYLE_IDS } = await import('../games/guandan/capabilities.js');
  ck('J3', 'DEFAULT_ROOM_STYLE 是合法风格 id（∈ STYLE_IDS）', STYLE_IDS.includes(DEFAULT_ROOM_STYLE));

  // J4：脏值 → 清洗 → 到决策层覆盖集为空，且 ≠ aggressive 的覆盖集。
  //     预设全空的今天，两者都是 {}，判空相等只说明「现在无差异」；
  //     **有牙的判据是两个对象互不共享引用**：L1-4 给 aggressive 填值后，
  //     脏值仍拿一个新的空对象，这条立刻从「空 == 空」变成「{} ≠ 非空」。
  const seenJ = [];
  registerEngine({
    id: 'l13b_probe',
    decide(_g, _s, _t, knobs) { seenJ.push(knobs); return { action: 'pass', cards: null }; },
  });
  const runJ = (v) => {
    seenJ.length = 0;
    decideWithAxes('l13b_probe', { seed: 1 }, 1, 3, v);
    return seenJ[seenJ.length - 1];
  };
  const w0 = console.warn; console.warn = () => {};
  let aggSet, aggNorm, dirtyFail = [];
  try {
    aggSet = resolveStyleKnobs('aggressive');
    aggNorm = runJ('aggressive');
    for (const [label, v] of [['__proto__', '__proto__'], ['null', null], ['数字 3', 3],
                              ['Object.create(null)', Object.create(null)], ['Symbol', Symbol('aggressive')]]) {
      const k = runJ(v);
      if (!k || typeof k !== 'object' || Object.keys(k).length !== 0) dirtyFail.push(`${label} → 覆盖集非空`);
      else if (k === aggSet || k === aggNorm) dirtyFail.push(`${label} → 与 aggressive 共享引用（脏值被当成风格）`);
    }
  } finally { console.warn = w0; }
  ck('J4', '脏值归一后到决策层覆盖集为空，且不等于 aggressive 的覆盖集（不共享引用）',
    dirtyFail.length === 0 && aggSet !== null && typeof aggSet === 'object',
    dirtyFail.join('; ') || `aggressive=${JSON.stringify(aggSet)}（L1-4 填值后本项自动变为「{} ≠ 非空」）`);

  // J5：两处语义分叉点（原 ws.js:542 / :627）确实引用 DEFAULT_ROOM_STYLE。
  //     按锚点而不是行号定位（上方注释/代码变动不会让本项假失败），并单独核对行号一致。
  {
    const wsLines2 = (files['platform/ws.js'] || '').split('\n');
    const find = (re) => wsLines2.reduce((acc, l, i) => (re.test(l) ? acc.concat(i + 1) : acc), []);
    // L1-3c：原 :542「托管那一手按风格另算」已删除（它是问题 1 的根因）；
    // 风格归一随建议计算前移到 scheduleAITurn 的开关开分支（由 K1 盯着）。
    const L542gone = find(/decideWithAxes\(sanitizeEngineId\(room\.engine\), room\.game, seat, 5, style\)/);
    const L627 = find(/const style = normalizeStyle\(p\.style \?\? room\.aiStyle \?\? DEFAULT_ROOM_STYLE\);/);
    ck('J5', '原托管二次计算 decideWithAxes(engine, game, seat, 5, style) 已消失',
      L542gone.length === 0, `残留行=${L542gone}`);
    // 行号说明：L1-3b 在两处兜底上方各加了 2 行注释 → 实际落在 :542 / :629（任务书写的是 :627）；
    // 锚点唯一性才是防回流的主判据，行号只做「没被挪走」的辅助核对。
    ck('J5', 'AI 行动兜底（原 :627 → L1-3b :629 → L1-3c 抽出 runTurnTimer 后 :645）normalizeStyle(p.style ?? room.aiStyle ?? DEFAULT_ROOM_STYLE) 恰 1 处',
      L627.length === 1, `lines=${L627}`);
    ck('J5', 'AI 行动兜底仍包在 normalizeStyle 里（脏值最终落到内核清洗默认）',
      L627.length === 1 && /normalizeStyle\(/.test(wsLines2[L627[0] - 1] || ''));
  }

  // J5（扩展）：engines/index.js:57 的 style 参数已去掉默认值——调用方漏传即抛错，不再静默兜底
  const enginesSrc2 = readFileSync(path.join(ROOT, 'games/guandan/engines/index.js'), 'utf8');
  const engLine = enginesSrc2.split('\n').findIndex((l) => /^export function decideWithAxes\(/.test(l));
  ck('J5', 'decideWithAxes 的 style 参数无默认值（不再 = balanced）',
    engLine >= 0 && !/style\s*=\s*/.test(enginesSrc2.split('\n')[engLine])
    && /throw new TypeError\('decideWithAxes: style 必传/.test(enginesSrc2), `第 ${engLine + 1} 行`);
}

// ══ K) L1-3c：开关打开时「界面亮着的牌 === 实际出的牌」 + 前端默认值去硬编码 ══════
{
  // ── K1：建议计算有开/关两个分支（P1-C 起计算体在 publishTurnSuggestion 内）────
  const sugStart = wsCode.indexOf('function publishTurnSuggestion(room, seat, gen) {');
  // 终点用 stripComments 后仍存在的代码锚点（中文行注释会被剥掉，不能当锚点）
  const sugEnd = wsCode.indexOf('function runTurnTimer(room, seat)', sugStart);
  const sugBody = sugStart >= 0 && sugEnd > sugStart ? wsCode.slice(sugStart, sugEnd) : '';
  ck('K1', 'scheduleAITurn 内先按 room.aiStyleOnTimeout 选路（const styleOn = !!room.aiStyleOnTimeout）',
    /const styleOn = !!room\.aiStyleOnTimeout;/.test(sugBody), `body=${sugBody.length}B`);
  ck('K1', '开分支：styleOn ? decideWithAxes(room.engine || \'v1\', g, seat, 3, normalizeStyle(room.aiStyle ?? DEFAULT_ROOM_STYLE))（P1-A 档位 3）',
    /const mv = styleOn\s*\?\s*decideWithAxes\(sanitizeEngineId\(room\.engine\), g, seat, 3,\s*\n\s*normalizeStyle\(room\.aiStyle \?\? DEFAULT_ROOM_STYLE\)\)\s*\n\s*: decideWith\s*\(sanitizeEngineId\(room\.engine\), g, seat, 3\)/.test(sugBody),
    `styleOn? =${/const styleOn\s*=\s*!!room\.aiStyleOnTimeout;/.test(sugBody)}`);
  ck('K1', '关分支：: decideWith(room.engine || \'v1\', g, seat, 3)（4 参，P1-A 档位 3）',
    /: decideWith\(sanitizeEngineId\(room\.engine\), g, seat, 3\);/.test(sugBody));
  ck('K1', 'turnSuggestion 由这条 mv 生成（开/关共用同一个落点，界面与出牌同源）',
    /room\.turnSuggestion = \{ seat, action, cards: suggestion \};/.test(sugBody));
  ck('K1', '旧表述「建议始终中立」已删除，并写明了开关开的例外',
    !/建议始终中立/.test(wsSrc) && /开关开时不再成立/.test(wsSrc));

  // ── P1-C：建议计算异步化────────────────────────────────────────────────────
  const schedIdx = wsCode.indexOf('function scheduleAITurn(room) {');
  const pubIdx = wsCode.indexOf('function publishTurnSuggestion(room, seat, gen) {');
  const schedBody = schedIdx >= 0 && pubIdx > schedIdx ? wsCode.slice(schedIdx, pubIdx) : '';
  ck('K1', 'P1-C：scheduleAITurn 只调度异步计算（setTimeout 0），不在同步栈算牌',
    /setTimeout\(\(\) => publishTurnSuggestion\(room, seat, gen\), 0\)/.test(schedBody)
    && !/decideWith/.test(schedBody), `sched=${schedBody.length}B`);
  ck('K1', 'P1-C：代次令牌 _turnGen 在 scheduleAITurn / cancelTurnTimer / turnTouch 三处作废过期建议',
    /room\._turnGen = \(room\._turnGen \|\| 0\) \+ 1;/.test(schedBody)
    && (wsCode.match(/room\._turnGen = \(room\._turnGen \|\| 0\) \+ 1;/g) || []).length >= 4);
  ck('K1', 'P1-C：publishTurnSuggestion 入口按 gen !== _turnGen 丢弃过期结果',
    /if \(gen !== room\._turnGen\) return;/.test(sugBody));
  ck('K1', 'P1-C：决策异常回落 pass 兜底，不让回合卡死',
    /catch \(err\)/.test(sugBody) && /action = 'pass'/.test(sugBody));
  ck('K1', 'P1-C：20s deadline 从建议发布时刻起算',
    /room\.turnDeadline = Date\.now\(\) \+ HUMAN_TURN_MS;.*从发布时刻起算/s.test(wsSrc)
    || /room\.turnDeadline = Date\.now\(\) \+ HUMAN_TURN_MS;/.test(sugBody));

  // ── K2：托管分支不再第二次 decideWithAxes（复用 turnSuggestion）────────────
  // L1-3c 把内联回调提成命名函数 runTurnTimer（行为逐字不变，只为让 K5 能直接调），
  // 所以这里按函数体定位：从 `function runTurnTimer(` 到下一个顶层 `function`。
  const timerIdx = wsCode.indexOf('function runTurnTimer(room, seat) {');
  const nextFn = timerIdx >= 0 ? wsCode.indexOf('\nfunction ', timerIdx + 10) : -1;
  const timerBlock = timerIdx >= 0 ? wsCode.slice(timerIdx, nextFn > 0 ? nextFn : undefined) : '';
  ck('K2', 'runTurnTimer 存在且 _turnTimer 通过它调度（内联回调已提出）',
    timerBlock.length > 0
    && /room\._turnTimer = setTimeout\(\(\) => runTurnTimer\(room, seat\), HUMAN_TURN_MS\);/.test(wsCode),
    `block=${timerBlock.length}B`);
  ck('K2', 'P1-C：_turnTimer 从 publishTurnSuggestion（而非同步 scheduleAITurn）调度',
    /room\._turnTimer = setTimeout\(\(\) => runTurnTimer\(room, seat\), HUMAN_TURN_MS\);/.test(sugBody));
  ck('K2', 'runTurnTimer 里没有任何 decideWithAxes（托管不再二次计算）', !/decideWithAxes/.test(timerBlock));
  ck('K2', 'runTurnTimer 里没有任何 decideWith 调用（含 4 参版本，也不再读 aiStyleOnTimeout）',
    !/decideWith/.test(timerBlock) && !/aiStyleOnTimeout/.test(timerBlock));
  ck('K2', '全文件 decideWithAxes 恰 2 处，且都不在 runTurnTimer 里',
    callsOf('decideWithAxes').length === 2
    && callsOf('decideWithAxes').every((m) => m.index < timerIdx || m.index > timerIdx + timerBlock.length));
  // 注意：stripComments 之后中文注释全部消失，锚点只能用代码本身
  ck('K2', '兜底不变：turnSuggestion 为 null 时 action=pass（sug ? sug.action : \'pass\'），牌已不在手时放弃本轮',
    /const action = sug \? sug\.action : 'pass';/.test(timerBlock)
    && /const ids = sug \? sug\.cards : \[\];/.test(timerBlock)
    && /if \(action === 'play' && \(!cards \|\| !cards\.length\)\) return;/.test(timerBlock));

  // ── K3：publicState 四个分支都下发 defaultStyle ────────────────────────────
  const psStart = lobbySrc.indexOf('publicState(forUserId');
  const psRest = lobbySrc.slice(psStart);
  // 截到下一个「类方法」为止：缩进恰好两个空格且形如 name(...) {。
  // 注意必须同时排除模块级函数（缩进 0 或 1 个空格）与 export function —— 否则
  // 类结束后的模块级函数会被误算进 publicState 的返回块（2026-12-07 踩过：
  // 新增 auditOrphanMatches 后 K3 报 returns=4，实为检查器截断过宽）。
  const nextMethod = psRest.search(/\n  {2}[a-zA-Z_$][\w$]*\([^)]*\) \{\n/);
  const classEnd = psRest.search(/\n}\n/); // 类体收尾（顶格 }）
  const limit = [nextMethod, classEnd].filter((n) => n > 0).reduce((a, b) => Math.min(a, b), Number.MAX_SAFE_INTEGER);
  const psAll = limit !== Number.MAX_SAFE_INTEGER ? psRest.slice(0, limit) : psRest;
  // 按「返回块」切：每个 return { 起一个新块
  const rets = [...psAll.matchAll(/return \{/g)].map((m) => m.index);
  const branches = rets.map((i, k) => psAll.slice(i, k + 1 < rets.length ? rets[k + 1] : psAll.length));
  const covered = branches.filter((b) => /defaultStyle: DEFAULT_ROOM_STYLE,/.test(b)).length;
  ck('K3', 'publicState 的 return 块数 = 2（无对局 / 有对局），每个块都含 defaultStyle',
    branches.length === 2 && covered === branches.length, `returns=${branches.length} covered=${covered}`);
  ck('K3', '文件内 defaultStyle: DEFAULT_ROOM_STYLE 出现 4 次（与 4 处 aiStyle 下发一一配对）',
    (lobbySrc.match(/defaultStyle: DEFAULT_ROOM_STYLE,/g) || []).length === 4
    && (lobbySrc.match(/aiStyle: this\.aiStyle \|\| DEFAULT_ROOM_STYLE,/g) || []).length === 4,
    `defaultStyle=${(lobbySrc.match(/defaultStyle: DEFAULT_ROOM_STYLE,/g) || []).length}`);
  ck('K3', '每个 defaultStyle 都与同一 return 块内的 aiStyle 并排（不落到别的分支）',
    [...psAll.matchAll(/aiStyle: this\.aiStyle \|\| DEFAULT_ROOM_STYLE,\n\s*\/\/[^\n]*\n\s*defaultStyle: DEFAULT_ROOM_STYLE,/g)].length === 4);
  // 运行时再验一次：真实 Room 的 publicState 两条路径都带 defaultStyle
  const { Lobby, DEFAULT_ROOM_STYLE: K3_DEFAULT_ROOM_STYLE } = await import('../platform/lobby.js');
  {
    const DEFAULT_ROOM_STYLE = K3_DEFAULT_ROOM_STYLE;
    const lb = new Lobby();
    const host = { id: 9001, username: 'l13c_k3', nickname: 'L13C' };
    const room = lb.create({ host });
    const wait = room.publicState(host.id);
    ck('K3', `无对局分支 publicState.defaultStyle === ${DEFAULT_ROOM_STYLE}`,
      wait.defaultStyle === DEFAULT_ROOM_STYLE, String(wait.defaultStyle));
    room.sit(9002, 'L13CB');
    room.start(20261206);
    const play = room.publicState(host.id);
    ck('K3', `对局中分支 publicState.defaultStyle === ${DEFAULT_ROOM_STYLE}`,
      play.defaultStyle === DEFAULT_ROOM_STYLE, String(play.defaultStyle));
  }

  // ── K4：public/ 不再硬编码风格默认值 ─────────────────────────────────────
  const pubFiles = ['public/app.js', 'public/account-ui.js', 'public/email-ui.js', 'public/replay.js', 'public/index.html']
    .filter((f) => { try { readFileSync(path.join(ROOT, f)); return true; } catch { return false; } });
  const pubBad = [];
  const pubLit = [];
  for (const f of pubFiles) {
    const txt = stripComments(readFileSync(path.join(ROOT, f), 'utf8'));
    // ① `|| 'aggressive'` / `?? 'balanced'` 之类的兜底写法一律禁止
    for (const m of txt.matchAll(/(?:\|\||\?\?)\s*(['"])(aggressive|balanced|conservative)\1/g)) {
      pubBad.push(`${f}:${txt.slice(0, m.index).split('\n').length}:${m[0]}`);
    }
    for (const m of txt.matchAll(/(['"`])(aggressive|balanced|conservative)\1/g)) {
      pubLit.push(`${f}:${txt.slice(0, m.index).split('\n').length}:${m[2]}`);
    }
  }
  ck('K4', "public/ 无 `|| 'aggressive'` / `?? 'balanced'` 式硬编码兜底", pubBad.length === 0, pubBad.join(', '));
  // 允许的裸字面量：AI_STYLES 展示清单 3 条 + BOOT_DEFAULT_STYLE 定义 1 处 = 4
  ck('K4', 'public/ 风格字面量仅剩 AI_STYLES 展示清单(3) + BOOT_DEFAULT_STYLE 定义(1)',
    pubLit.length === 4, pubLit.join(', '));
  ck('K4', 'BOOT_DEFAULT_STYLE 是显式命名的常量（不是内联字面量），并注释为「服务端尚未下发时的一屏兜底」',
    /const BOOT_DEFAULT_STYLE = '(aggressive|balanced|conservative)';/.test(readFileSync(path.join(ROOT, 'public/app.js'), 'utf8'))
    && /服务端尚未下发时的一屏兜底/.test(readFileSync(path.join(ROOT, 'public/app.js'), 'utf8')));
  const appSrc = readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const acctSrc = readFileSync(path.join(ROOT, 'public/account-ui.js'), 'utf8');
  ck('K4', '前端取值链：localStorage[aiStyleServerDefault] → noteServerDefaultStyle(defaultStyle) → 常量',
    /localStorage\.getItem\(STYLE_SERVER_DEFAULT_KEY\) \|\| BOOT_DEFAULT_STYLE/.test(appSrc)
    && /function noteServerDefaultStyle\(v\)/.test(appSrc)
    && /noteServerDefaultStyle\(msg\.room\.defaultStyle\)/.test(appSrc));
  ck('K4', 'account-ui.js 读服务端默认值（rs.defaultStyle / aiStyleServerDefault），无字面量兜底',
    /rs\.defaultStyle/.test(acctSrc) && /aiStyleServerDefault/.test(acctSrc));
  ck('K4', 'BOOT_DEFAULT_STYLE 与平台 DEFAULT_ROOM_STYLE 一致（改一边忘另一边立刻 FAIL）',
    (() => {
      const m = appSrc.match(/const BOOT_DEFAULT_STYLE = '([a-z]+)';/);
      return !!m && m[1] === K3_DEFAULT_ROOM_STYLE;
    })(), `boot=${(appSrc.match(/const BOOT_DEFAULT_STYLE = '([a-z]+)';/) || [])[1]} room=${K3_DEFAULT_ROOM_STYLE}`);
}

// ── K5：运行时——开/关两种房态各造一个 Room，断言 turnSuggestion 就是那一手 ──────────
// 做法：把 room.engine 换成「探针引擎」——它先记下收到的第 5 参（style 覆盖集），再转调离线冻结基线 v1
// 的 decide 得出真实决策。这样既能对上 decideWith / decideWithAxes 的直接结果，
// 又能证明「开关开时确实走了 axes 那条路径」（空预设下两条路径的牌必然相同，只能靠探针区分）。
{
  const { Lobby } = await import('../platform/lobby.js');
  const idx = await import('../games/guandan/engines/index.js');
  const { decideWith: dw, decideWithAxes: dwa } = idx;
  const { __l13cInternals } = await import('../platform/ws.js');
  const scheduleAITurn = __l13cInternals && __l13cInternals.scheduleAITurn;
  const publishTurnSuggestion = __l13cInternals && __l13cInternals.publishTurnSuggestion;
  const rawFns = __l13cInternals;   // { scheduleAITurn, publishTurnSuggestion, runTurnTimer, fns: { play } }
  ck('K5', 'ws.js 导出 __l13cInternals（scheduleAITurn / publishTurnSuggestion / runTurnTimer 自检钩子，生产不调用）',
    typeof scheduleAITurn === 'function' && typeof publishTurnSuggestion === 'function'
    && typeof rawFns === 'object' && !!rawFns);
  const probeSeenK5 = [];
  // v1 不注册进生产 registry；K5 用静态决策导入离线冻结基线作确定性参考实现。
  const { decide: baseV1Decide } = await import('../games/guandan/engines/v1/index.js');
  const baseV1 = { decide: baseV1Decide };
  // 关键：v1 离线基线的默认随机源是 Math.random()（与共享 foundation/rng.js 同源）。
  // 要比对「建议 == 决策函数直接算的那一手」，必须固定随机源并在**同一局对象**上对照，
  // 否则两次调用（甚至两局同 seed）都会不同 —— 这是 rng 序列，不是逻辑差异。
  const rngmod = await import('../games/guandan/foundation/rng.js');
  const seededRng = (seed) => {
    let a = seed >>> 0;
    return () => {                       // mulberry32：确定性、与引擎内部用法无关
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  __allowEngineIdForSelfCheck('l13c_k5_probe');
  registerEngine({
    id: 'l13c_k5_probe',
    name: 'l13c k5 probe',
    // 探针只记录，不改变决策：knobs 原样转给 v1
    decide(g, seat, tier, knobs) {
      probeSeenK5.push(knobs);
      return baseV1.decide(g, seat, tier, knobs);
    },
  });
  const SEED = 20261206;
  // 造两个「同 seed、同座次、同真人座」的房间；只有开关/风格不同
  const mk = (on, style) => {
    const lb = new Lobby();
    const host = { id: 9100, username: 'l13c_k5', nickname: 'L13C5' };
    const room = lb.create({ host });
    room.sit(9101, 'HO');
    room.start(SEED);
    room.engine = 'l13c_k5_probe';
    room.aiStyle = style;
    room.aiStyleOnTimeout = on;
    const seat = room.game.currentSeat;
    // 当前出牌座位换成本房真人（其余保持 AI），让 scheduleAITurn 接手
    room.seats[seat] = { userId: 9100, name: 'L13C5', isAI: false, style, aiTier: 5 };
    return { room, seat, g: room.game };
  };
  // 让出事件循环：scheduleAI 用裸 setTimeout 调度 scheduleAITurn，0ms 定时器会先于
  // setImmediate/IO 触发（实测顺序 micro → setTimeout0 → setImmediate），所以用 0ms 定时器最稳。
  const waitSug = () => new Promise((r) => setTimeout(r, 0));
  const runScheduleTurn = async (on, style, seed = 424242) => {
    const T = mk(on, style);
    probeSeenK5.length = 0;
    // ① 真实 scheduleAITurn：固定随机源，得到界面上的建议
    rngmod.setRng(seededRng(seed));
    if (typeof scheduleAITurn === 'function') scheduleAITurn(T.room);
    await waitSug();
    const sug = T.room.turnSuggestion
      ? { action: T.room.turnSuggestion.action, cards: [...(T.room.turnSuggestion.cards || [])].sort() }
      : null;
    const knobsSeen = probeSeenK5.slice();
    // ② 清掉 15s/20s 定时器：自检进程不得挂起，也不真出牌（game 对象保持未被修改）
    for (const k of ['_turnTimer', '_turnLockTimer', '_turnIdleTimer']) { clearTimeout(T.room[k]); T.room[k] = null; }
    T.room.turnSuggestion = null;
    T.room.turnDeadline = null;
    // ③ 对照：同一局对象 + 同一随机源重放一次 → 两次调用之间引擎无全局状态漂移
    probeSeenK5.length = 0;
    rngmod.setRng(seededRng(seed));
    const refOff = dw('l13c_k5_probe_inline', T.g, T.seat, 3);
    const refOn = dwa('l13c_k5_probe_inline', T.g, T.seat, 3, normalizeStyle(T.room.aiStyle));
    rngmod.setRng(null);   // 还原默认随机源，别把种子带出本组
    return { T, sug, knobsSeen, refOff, refOn };
  };
  const fmt = (mv) => JSON.stringify({ action: mv.action, cards: (mv.cards || []).map((c) => c.id).sort() });
  const sugFmt = (sug) => JSON.stringify(sug);

  if (typeof scheduleAITurn === 'function') {
    // ① 开关关：建议 = 4 参 decideWith 直接算的那一手；且决策层收到的是 undefined（不是 {}）
    let inlineCalls = 0;
    __allowEngineIdForSelfCheck('l13c_k5_probe_inline');
    registerEngine({
      id: 'l13c_k5_probe_inline',
      name: 'l13c k5 probe inline',
      decide(g, seat, tier, knobs) { inlineCalls++; return baseV1.decide(g, seat, tier, knobs); },
    });
    const A = await runScheduleTurn(false, 'aggressive');
    ck('K5', '开关关：turnSuggestion 与 decideWith(engine, g, seat, 3)（P1-A 档位，同局同随机源）完全一致',
      !!A.sug && sugFmt(A.sug) === fmt(A.refOff), `sug=${sugFmt(A.sug)} ref=${fmt(A.refOff)}`);
    ck('K5', '开关关：走的是 4 参路径（探针收到的第 5 参是 undefined）',
      A.knobsSeen.length > 0 && A.knobsSeen.every((k) => k === undefined),
      `knobs=${JSON.stringify(A.knobsSeen)}`);
    ck('K5', '对照用的 4 参 decideWith 也走 probe_inline（第 5 参 undefined），与判定口径一致',
      inlineCalls > 0, `inlineCalls=${inlineCalls}`);

    // ② 开关开：建议 = decideWithAxes(..., aiStyle) 直接算的那一手；且探针收到的是对象（覆盖集）
    const B = await runScheduleTurn(true, 'aggressive');
    ck('K5', '开关开：turnSuggestion 与 decideWithAxes(engine, g, seat, 3, normalizeStyle(aiStyle))（P1-A 档位，同局同随机源）完全一致',
      !!B.sug && sugFmt(B.sug) === fmt(B.refOn), `sug=${sugFmt(B.sug)} ref=${fmt(B.refOn)}`);
    ck('K5', '开关开：确实走了 axes 那条路径（探针收到第 5 参且是对象，不是 undefined）',
      B.knobsSeen.length > 0 && B.knobsSeen.every((k) => k !== undefined && typeof k === 'object'),
      `knobs=${JSON.stringify(B.knobsSeen)}`);
    // 探针「有牙」自检：预填值时必须能把两条路径区分开（今天空集下 A/B 的牌必然相同）
    ck('K5', '探针能区分两条路径（关=undefined / 开=对象），不依赖空预设下的巧合',
      A.knobsSeen.length > 0 && B.knobsSeen.length > 0 && A.knobsSeen.every((k) => k === undefined)
      && B.knobsSeen.every((k) => k !== undefined));

    // ③ 托管执行 == 建议：直接跑真实的 20 秒回调体（runTurnTimer），断言打出去的就是建议那一手。
    //    回调内部 play 不可注入（它是模块内 import），所以这里真出牌，然后用 game.history
    //    的末条（play 动作）核对；afterAction 会继续调度，所以出完立刻清掉新定时器。
    if (rawFns && typeof rawFns.runTurnTimer === 'function') {
      const C = mk(true, 'aggressive');
      probeSeenK5.length = 0;
      if (typeof scheduleAITurn === 'function') scheduleAITurn(C.room);
      await waitSug();   // P1-C：建议改为异步发布，等一个事件循环 tick
      const sug = C.room.turnSuggestion ? JSON.parse(JSON.stringify(C.room.turnSuggestion)) : null;
      clearTimeout(C.room._turnLockTimer);
      clearTimeout(C.room._turnTimer);
      C.room._turnLockTimer = null; C.room._turnTimer = null;
      let threw = null;
      const histLen = C.room.game.history.length;
      try { rawFns.runTurnTimer(C.room, C.seat); } catch (e) { threw = e.message; }
      // 无论真实出牌还是放弃本轮，都不能让继续调度的定时器挂住进程
      for (const k of ['_turnTimer', '_turnLockTimer', '_turnIdleTimer', '_tributeTimer']) {
        clearTimeout(C.room[k]); C.room[k] = null;
      }
      const last = C.room.game.history[C.room.game.history.length - 1];
      const played = last && C.room.game.history.length > histLen && last.seat === C.seat
        ? { action: last.action, cards: (last.action === 'pass' ? [] : (last.cards || []).map((c) => c.id)).sort() }
        : null;
      const sugCards = [...((sug && sug.cards) || [])].sort();
      ck('K5', '托管执行 == 建议（开关开时打出的正是界面亮着的那一手）',
        threw === null && !!played && !!sug
        && played.action === sug.action
        && JSON.stringify(played.cards) === JSON.stringify(sug.action === 'play' ? sugCards : []),
        threw || `sug=${JSON.stringify(sug)} played=${JSON.stringify(played)}`);
    } else {
      ck('K5', '托管执行 == 建议（需要 ws.js 导出 __l13cInternals.runTurnTimer）', false, '缺 runTurnTimer');
    }

    // ③b P1-C 过期建议防护：schedule 后、发布 tick 前手动出牌/接管（++_turnGen），
    //    异步发布体必须丢弃结果，不能把旧建议复活。
    const S = mk(true, 'aggressive');
    scheduleAITurn(S.room);
    S.room._turnGen = (S.room._turnGen || 0) + 1;   // 模拟玩家接管，代次作废
    clearTimeout(S.room._turnSuggestTimer);
    await waitSug();
    ck('K5', 'P1-C：代次作废后异步建议不复活（turnSuggestion 保持 null）',
      S.room.turnSuggestion === null, `sug=${JSON.stringify(S.room.turnSuggestion)}`);
    for (const k of ['_turnTimer', '_turnLockTimer', '_turnIdleTimer', '_turnSuggestTimer']) {
      clearTimeout(S.room[k]); S.room[k] = null;
    }
    // 决策中途作废：直接以过期 gen 调发布体，入口必须拒绝（不写 turnSuggestion）
    const S2 = mk(true, 'aggressive');
    publishTurnSuggestion(S2.room, S2.seat, (S2.room._turnGen || 0) - 1);
    ck('K5', 'P1-C：过期 gen 直调发布体被拒（决策中途作废也不落地）',
      S2.room.turnSuggestion === null && S2.room._turnTimer == null,
      `sug=${JSON.stringify(S2.room.turnSuggestion)}`);

    // ④ 兜底：turnSuggestion 为 null → 放弃本轮（不崩）
    const D = mk(true, 'aggressive');
    let threw = null, playedWhenNull = null;
    try {
      D.room.turnSuggestion = null;
      playedWhenNull = rawFns.runTurnTimer(D.room, D.seat);
    } catch (e) { threw = e.message; }
    ck('K5', '兜底：turnSuggestion 为 null 时托管按「放弃本轮」处理，不抛错、不改局（返回 undefined）',
      threw === null && playedWhenNull === undefined, threw || `ret=${JSON.stringify(playedWhenNull)}`);
    ck('K5', '兜底：放弃本轮时牌局状态未变（仍是同一回合、同一手牌数）',
      threw === null && D.room.game.currentSeat === D.seat
      && D.room.game.hands[D.seat].length === D.g.hands[D.seat].length);
  }
}

// ══ 输出 ═════════════════════════════════════════════════════
const bad = checks.filter((c) => !c.ok);
if (AS_JSON) {
  console.log(JSON.stringify({ ok: !bad.length, checks }, null, 2));
} else {
  console.log('L1-3/L1-3c 平台层 style 接线自检');
  for (const g of ['G', 'G2', 'H', 'I', 'I2', 'J', 'K1', 'K2', 'K3', 'K4', 'K5', 'E2E']) {
    // 'G2'/'I2'/'J1' 这类带数字的组名：g 先精确匹配，再匹配「g + 编号」
    const list = g === 'J'
      ? checks.filter((c) => /^J\d+$/.test(c.group))
      : checks.filter((c) => c.group === g);
    if (!list.length) { console.log(`  [${g}] 跳过（${g === 'E2E' ? '未开 --e2e' : '本组未产生断言'}）`); continue; }
    console.log(`  [${g}] ${list.filter((c) => c.ok).length}/${list.length}`);
    for (const c of list) console.log(`    ${c.ok ? 'OK ' : 'BAD'} ${c.name}${c.detail ? ` | ${c.detail}` : ''}`);
  }
  console.log(bad.length
    ? `\nL1-3c 平台接线自检失败：${bad.length} 项`
    : `\nL1-3c 平台接线自检通过：${checks.length}/${checks.length}`);
}
process.exit(bad.length ? 1 : 0);

