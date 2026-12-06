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
ck('G', 'style 取值链 p.style ?? room.aiStyle ?? DEFAULT_ROOM_STYLE（L1-3b：不再是 \'balanced\'）',
  /const style = normalizeStyle\(p\.style \?\? room\.aiStyle \?\? DEFAULT_ROOM_STYLE\)/.test(wsCode));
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
ck('G2', '托管风格经 normalizeStyle 归一（脏值不抛错），兜底引用 DEFAULT_ROOM_STYLE',
  /const style = normalizeStyle\(room\.aiStyle \?\? DEFAULT_ROOM_STYLE\)/.test(wsCode));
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
  const balBad = bal.filter((h) => h !== 'platform/lobby.js:20:balanced');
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
  //   ws     4 = import + :124 建房 + :542 托管兜底 + :629 AI 行动兜底
  //   lobby  7 = 1 定义 + 2 构造/归一 + 4 处 publicState 下发
  //   suspend 3 = import 1 + :44 快照 1 + :82 恢复 1
  ck('J2', `各文件引用 DEFAULT_ROOM_STYLE 恰为约定处数：ws ${wsRefs}=4 / lobby ${lbRefs}=7 / suspend ${spRefs}=3`,
    wsRefs === 4 && lbRefs === 7 && spRefs === 3, `ws=${wsRefs} lobby=${lbRefs} suspend=${spRefs}`);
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
    const L542 = find(/const style = normalizeStyle\(room\.aiStyle \?\? DEFAULT_ROOM_STYLE\);/);
    const L627 = find(/const style = normalizeStyle\(p\.style \?\? room\.aiStyle \?\? DEFAULT_ROOM_STYLE\);/);
    ck('J5', '托管兜底（原 :542）normalizeStyle(room.aiStyle ?? DEFAULT_ROOM_STYLE) 恰 1 处，位置仍是 :542',
      L542.length === 1 && L542[0] === 542, `lines=${L542}`);
    // 行号说明：L1-3b 在两处兜底上方各加了 2 行注释 → 实际落在 :542 / :629（任务书写的是 :627）；
    // 锚点唯一性才是防回流的主判据，行号只做「没被挪走」的辅助核对。
    ck('J5', 'AI 行动兜底（原 :627 → L1-3b 注释后 :629）normalizeStyle(p.style ?? room.aiStyle ?? DEFAULT_ROOM_STYLE) 恰 1 处，位置 :629',
      L627.length === 1 && L627[0] === 629, `lines=${L627}`);
    ck('J5', "两处兜底都仍包在 normalizeStyle 里（脏值最终落到内核清洗默认）",
      L542.length === 1 && L627.length === 1 && /normalizeStyle\(/.test(wsLines2[542 - 1] || '') && /normalizeStyle\(/.test(wsLines2[629 - 1] || ''));
  }

  // J5（扩展）：engines/index.js:57 的 style 参数已去掉默认值——调用方漏传即抛错，不再静默兜底
  const enginesSrc2 = readFileSync(path.join(ROOT, 'games/guandan/engines/index.js'), 'utf8');
  const engLine = enginesSrc2.split('\n').findIndex((l) => /^export function decideWithAxes\(/.test(l));
  ck('J5', 'decideWithAxes 的 style 参数无默认值（不再 = balanced）',
    engLine >= 0 && !/style\s*=\s*/.test(enginesSrc2.split('\n')[engLine])
    && /throw new TypeError\('decideWithAxes: style 必传/.test(enginesSrc2), `第 ${engLine + 1} 行`);
}

// ══ 输出 ═════════════════════════════════════════════════════
const bad = checks.filter((c) => !c.ok);
if (AS_JSON) {
  console.log(JSON.stringify({ ok: !bad.length, checks }, null, 2));
} else {
  console.log('L1-3 平台层 style 接线自检');
  for (const g of ['G', 'G2', 'H', 'I', 'I2', 'J', 'E2E']) {
    // 'G2'/'I2'/'J1' 这类带数字的组名：g 先精确匹配，再匹配「g + 编号」
    const list = checks.filter((c) => c.group === g || new RegExp(`^${g}\\d+$`).test(c.group));
    if (!list.length) { console.log(`  [${g}] 跳过（${g === 'E2E' ? '未开 --e2e' : '本组未产生断言'}）`); continue; }
    console.log(`  [${g}] ${list.filter((c) => c.ok).length}/${list.length}`);
    for (const c of list) console.log(`    ${c.ok ? 'OK ' : 'BAD'} ${c.name}${c.detail ? ` | ${c.detail}` : ''}`);
  }
  console.log(bad.length
    ? `\nL1-3 平台接线自检失败：${bad.length} 项`
    : `\nL1-3 平台接线自检通过：${checks.length}/${checks.length}`);
}
process.exit(bad.length ? 1 : 0);

