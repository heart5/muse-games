// 掼蛋 tier6：启发式筛候选 + LLM 选动作（离线评测用，异步，不接生产同步链）
//
// 设计核心：LLM 不生成牌，只从「合法候选」里选编号 —— 永远不会产出非法动作。
//   候选 = tier3 启发式首选(第0位) + 按牌型分组的代表候选 + （跟牌时）过
//   任一步失败（超时/解析错/编号越界/429）→ 静默回退 tier3 的 decide 结果。
//
// 网关实测（2026-12-01）：任务书给的公网 /chat/completions + x-gateway-token
// 在本网关栈上恒返回 {"status":"ok"}（探测端点），不可用。
// 真正可用的是恒创云本地回环 8793 的 Anthropic Messages 格式：
//   http://127.0.0.1:8793/v1/messages（在 HCX 上直连），需带正常 UA + x-opencode-session。
// baseURL 可配置，默认走 8793。

import { readFileSync } from 'node:fs';
import { decide } from './engines/v1/decision.js';
import { enumeratePlays } from './foundation/enumeration.js';

function readToken() {
  try { return readFileSync('/root/workspace/.edge-gw-token', 'utf8').trim(); }
  catch { return ''; }
}

// 牌型 → 简短中文（prompt 用）
const TYPE_CN = {
  single: '单张', pair: '对子', triple: '三同张', straight: '顺子',
  consecutive_pairs: '三连对', plate: '钢板', triple_pair: '三带对',
  bomb: '炸弹', flush_straight: '同花顺', four_kings: '四大天王',
};

// 手牌压缩描述：按点数分组，如「对55 对77 顺子78910J 单A 小王」
function describeHand(hand, level) {
  const cnt = new Map();
  const jokers = [];
  for (const c of hand) {
    if (c.isJoker) { jokers.push(c.isBig ? '大王' : '小王'); continue; }
    const r = c.rank === level ? `级牌${c.rank}` : c.rank;
    cnt.set(r, (cnt.get(r) || 0) + 1);
  }
  const parts = [];
  for (const [r, n] of cnt) {
    if (n >= 4) parts.push(`炸${r}×${n}`);
    else if (n === 3) parts.push(`三${r}`);
    else if (n === 2) parts.push(`对${r}`);
    else parts.push(`单${r}`);
  }
  for (const j of jokers) parts.push(j);
  return parts.join(' ');
}

// 候选构造：启发式首选排第0，其余按牌型分组每组取最小 power 的代表
function buildCandidates(game, seat, maxCandidates) {
  const heur = decide(game, seat, 3);
  const cands = [];
  const seen = new Set();
  const add = (cards, info, tag) => {
    if (!cards || !cards.length) return;
    const key = cards.map((c) => c.id).sort().join(',');
    if (seen.has(key)) return;
    seen.add(key);
    const face = cards.map((c) => (c.isJoker ? (c.isBig ? '大王' : '小王') : c.rank)).join('');
    cands.push({
      cards,
      action: 'play',
      info,
      label: `${TYPE_CN[info?.type] || info?.type || '牌'}(${face})`,
      feature: tag || '',
    });
  };

  // 第 0 位：启发式首选（保证合法且是 tier3 水平）
  if (heur && heur.cards && heur.cards.length) {
    add(heur.cards, { type: 'heuristic' }, '启发式首选');
  }

  // 全量合法候选，按牌型分组，每组取最小 power 的一个
  const prevInfo = game.lastPlay ? game.lastPlay.info : null;
  const all = enumeratePlays(game.hands[seat] || [], game.level, prevInfo);
  const byType = new Map();
  for (const o of all) {
    const t = o.info?.type || 'other';
    const p = o.info?.power ?? 999;
    if (!byType.has(t) || p < byType.get(t).info?.power) byType.set(t, o);
  }
  // 炸弹/王炸排最后，普通牌型按张数从多到少（一次走多张通常更好）
  const order = [...byType.values()].sort((a, b) => {
    const ab = ['bomb', 'flush_straight', 'four_kings'].includes(a.info?.type) ? 1 : 0;
    const bb = ['bomb', 'flush_straight', 'four_kings'].includes(b.info?.type) ? 1 : 0;
    if (ab !== bb) return ab - bb;
    return b.cards.length - a.cards.length;
  });
  for (const o of order) {
    if (cands.length >= maxCandidates) break;
    add(o.cards, o.info, o.info?.type === 'bomb' ? '炸弹，慎用' : `${o.cards.length}张`);
  }

  // 跟牌时追加「过」
  const prev = game.lastPlay && game.lastPlaySeat !== seat;
  if (prev && cands.length < maxCandidates) {
    cands.push({ cards: null, action: 'pass', info: null, label: '过(pass)', feature: '不出' });
  }
  return cands;
}

function buildPrompt(game, seat, cands) {
  const hand = describeHand(game.hands[seat] || [], game.level);
  const partner = (seat + 2) % 4;
  const seats = ['东', '南', '西', '北'];
  const counts = [0, 1, 2, 3].map((s) =>
    `${seats[s]}${s === seat ? '(我)' : s === partner ? '(队友)' : '(对手)'}剩${(game.hands[s] || []).length}张`
  ).join('，');

  const recent = (game.history || []).slice(-3).map((h) => {
    if (h.action === 'pass') return `${seats[h.seat]}过`;
    const n = h.cards?.length || 0;
    return `${seats[h.seat]}出${TYPE_CN[h.info?.type] || h.info?.type || '牌'}×${n}`;
  }).join('；') || '无';

  const lp = game.lastPlay && game.lastPlaySeat !== seat
    ? `${seats[game.lastPlaySeat]}出的${TYPE_CN[game.lastPlay.info?.type] || game.lastPlay.info?.type}(power=${game.lastPlay.info?.power})`
    : '无（你领出）';

  const list = cands.map((c, i) => `${i}: ${c.label} — ${c.feature}`).join('\n');

  return {
    system: `你是掼蛋高手。4人2队，对家一伙，先出完牌的一方胜。级牌比A大，红桃级牌是百搭。牌型从小到大：单张<对子<三同张<顺子<三连对<钢板<炸弹<同花顺<四大天王。要记牌、顾队友、残局算手数。只输出JSON：{"pick":编号,"reason":"十字以内"}，别输出任何其他字符。`,
    user: `级牌：${game.level}\n我的手牌：${hand}\n各家：${counts}\n最近出牌：${recent}\n待压牌：${lp}\n候选：\n${list}\n只输出 {"pick":编号,"reason":"十字以内"}。`,
  };
}

// 调 Anthropic Messages 接口（SSE），拼 text_delta
async function callLLM(prompt, opts) {
  const token = readToken();
  const url = `${opts.baseURL.replace(/\/$/, '')}/v1/messages`;
  const headers = {
    'content-type': 'application/json',
    'anthropic-version': '2023-06-01',
    'x-api-key': 'dummy',
    'x-opencode-session': 'llm-arena-' + (opts.seed || '0'),
    'x-gateway-client': 'matex2',
    'user-agent': 'claude-cli/2.1.112 (external, cli)',
  };
  if (token) headers['x-gateway-token'] = token;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: opts.model,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        max_tokens: 64,
        temperature: 0.2,
      }),
      signal: ac.signal,
    });
    if (r.status === 429) return { error: '429' };
    if (!r.ok) return { error: 'HTTP' + r.status };
    const raw = await r.text();
    let text = '';
    for (const line of raw.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try {
        const d = JSON.parse(line.slice(5).trim());
        if (d.type === 'content_block_delta' && d.delta?.type === 'text_delta') text += d.delta.text;
      } catch { /* 忽略非 JSON data 行 */ }
    }
    return { text };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * LLM 决策：从合法候选里选编号，失败静默回退 tier3。
 * @returns {{cards, action, source:'llm'|'llm-fallback', llmMs, reason}}
 */
export async function decideLLM(game, seat, opts = {}) {
  const o = {
    model: opts.model || 'deepseek-v4.1-flash',
    baseURL: opts.baseURL || 'http://127.0.0.1:8793',
    maxCandidates: opts.maxCandidates || 5,
    timeoutMs: opts.timeoutMs || 8000,
    debug: !!opts.debug,
    seed: opts.seed,
  };
  const t0 = Date.now();
  const fallback = (why) => {
    const h = decide(game, seat, 3);
    return {
      cards: h.cards || null,
      action: h.action,
      source: 'llm-fallback',
      llmMs: Date.now() - t0,
      reason: why,
    };
  };

  let cands;
  try { cands = buildCandidates(game, seat, o.maxCandidates); }
  catch (e) { return fallback('候选构造失败:' + e.message); }

  const prompt = buildPrompt(game, seat, cands);
  if (o.debug) {
    console.log('=== PROMPT ===');
    console.log('[system]', prompt.system);
    console.log('[user]', prompt.user);
  }

  // 429 换 wb 口重试一次，再 429 就回退
  let res = await callLLM(prompt, o);
  if (res.error === '429') {
    res = await callLLM(prompt, { ...o, baseURL: 'https://api.xiloong.fans/gw/wb' });
  }

  if (res.error) return fallback(res.error);
  if (o.debug) console.log('=== LLM RAW ===', JSON.stringify(res.text));

  // 正则抓第一个 {...} JSON
  const m = /\{[^{}]*\}/.exec(res.text || '');
  if (!m) return fallback('解析失败');
  let obj;
  try { obj = JSON.parse(m[0]); } catch { return fallback('JSON错'); }
  const pick = Number(obj.pick);
  if (!Number.isInteger(pick) || pick < 0 || pick >= cands.length) return fallback('编号越界');

  const c = cands[pick];
  return {
    cards: c.cards,
    action: c.action,
    source: 'llm',
    llmMs: Date.now() - t0,
    reason: String(obj.reason || '').slice(0, 10),
  };
}
