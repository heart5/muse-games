// Muse Games 前端
// 真实可视高度（横屏修正）：微信 webview / Edge 横屏下 100dvh 可能大于实际可视区，
// 导致底部按钮排被工具栏挤出视口。visualViewport.height 是浏览器报告的可见 CSS 像素高，
// 写入 --vvh 供横屏 CSS 按真实高度做布局；不支持时回退 innerHeight，再回退 100dvh。
(function syncViewportHeight() {
  const apply = () => {
    const vv = window.visualViewport;
    const h = vv && vv.height ? vv.height : window.innerHeight;
    if (h > 0) document.documentElement.style.setProperty('--vvh', h + 'px');
  };
  apply();
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', apply);
    window.visualViewport.addEventListener('scroll', apply);
  }
  window.addEventListener('resize', apply);
})();

const API = '';
// 最小埋点：版本号取 index.html 里 app.js 的 ?v=（bump-assets 自动更新，零维护），
// 渠道取 URL ?ch=（缺省 organic）。只用于 app_launch 一条事件，失败静默。
const VER = (() => {
  const s = document.querySelector('script[src*="app.js"]');
  const m = s && /(?:^|[?&])v=(\d+)/.exec(s.getAttribute('src') || '');
  return m ? m[1] : '';
})();
const CHANNEL = (() => {
  try {
    const c = new URLSearchParams(location.search).get('ch');
    return c && /^[A-Za-z0-9_-]{1,40}$/.test(c) ? c : 'organic';
  } catch { return 'organic'; }
})();

// 设备/浏览器丰富采集：登录与启动事件共用。只读浏览器公开属性，不采 GPS、
// 不采 Canvas/WebGL 指纹（隐私争议大、收益有限）。挂全局供 account-ui / email-ui / admin 复用。
function collectDeviceInfo() {
  try {
    const n = navigator, s = screen;
    const ua = String(n.userAgent || '').slice(0, 500);
    const browsers = [
      [/Edg(?:e|A|iOS)?\/([\d.]+)/, 'Edge'], [/OPR\/([\d.]+)/, 'Opera'],
      [/Firefox\/([\d.]+)/, 'Firefox'], [/Chrome\/([\d.]+)/, 'Chrome'],
      [/Version\/([\d.]+).*Safari/, 'Safari'], [/MicroMessenger\/([\d.]+)/, '微信'],
    ];
    let browser = '';
    for (const [re, name] of browsers) { const m = re.exec(ua); if (m) { browser = (name + ' ' + (m[1] || '')).trim(); break; } }
    const oss = [
      [/Windows NT ([\d.]+)/, 'Windows'], [/Android ([\d.]+)/, 'Android'],
      [/iPhone OS ([\d_]+)/, 'iOS'], [/iPad.*OS ([\d_]+)/, 'iPadOS'],
      [/Mac OS X ([\d_]+)/, 'macOS'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux'],
    ];
    let os = '';
    for (const [re, name] of oss) { const m = re.exec(ua); if (m) { os = (name + ' ' + (m[1] || '').replace(/_/g, '.')).trim(); break; } }
    let device = '';
    const dm = /Android [^;]+; ([^;)]+)\)/.exec(ua);
    if (dm) device = dm[1].trim().slice(0, 80);
    return {
      ua, browser, os, device,
      screen: s ? (s.width + 'x' + s.height) : '',
      dpr: n.devicePixelRatio || null,
      lang: n.language || '', tz: (Intl.DateTimeFormat().resolvedOptions().timeZone || '').slice(0, 60),
      platform: String(n.platform || '').slice(0, 60),
      touch: n.maxTouchPoints || 0, cores: n.hardwareConcurrency || null,
      memory: n.deviceMemory || null, cookie_enabled: n.cookieEnabled === true,
      referrer: String(document.referrer || '').slice(0, 200),
      wechat: /MicroMessenger/i.test(ua),
    };
  } catch { return {}; }
}
window.museDeviceInfo = collectDeviceInfo;  // 其他脚本（account-ui / email-ui / admin）复用

let launchTracked = false;  // 本次会话是否已上报过启动（避免多次进 lobby 重复计数）
function trackLaunch() {
  if (launchTracked || !TOKEN) return;
  launchTracked = true;
  try {
    fetch(API + '/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ event: 'app_launch', ver: VER, channel: CHANNEL, device: collectDeviceInfo() }),
    }).catch(() => {});
  } catch {}
}
let TOKEN = localStorage.getItem('muse_token') || '';
// L：顶层脏 localStorage 不能让整个 app.js 挂掉（否则登录/试玩按钮全部无绑定）。
// 复用下方 init() 的容错思路：解析失败按未登录处理并清掉脏键。
let USER = null;
try {
  USER = JSON.parse(localStorage.getItem('muse_user') || 'null');
} catch {
  USER = null;
  try { localStorage.removeItem('muse_user'); } catch {}
}
// J：所有服务端文本进入 innerHTML 前的统一转义出口（积木化、可审计）。
// 与 account-ui.js 的 esc() 同义，但 app.js 是普通脚本、account-ui.js 后加载，
// 这里自带一份，避免加载顺序依赖。白名单实体覆盖 HTML 属性与文本两种上下文。
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
let ws = null;
let _pingTimer = null;   // M：心跳绑定连接生命周期，连接关闭/替换时清理
let currentRoomId = null;
let roomState = null;
// 参观：watchingRoomId 非空表示正在只读参观某房间；watchShownRoom 保存最近一份公开状态。
// 两条状态与「我的房间」的 currentRoomId/roomState 完全隔离，互不覆盖。
let watchingRoomId = null;
let watchShownRoom = null;
function refreshSettingsUI() {
  if (typeof window.refreshAcctSettings === 'function') window.refreshAcctSettings();
  renderTableSettings();
}
// 顶栏「第几局」后的 AI 设置摘要：2026-12-20 起永久隐藏（顶栏信息过多，档位/引擎/风格
// 统一从大厅或账户面板「设置」查看）。保留 DOM 与渲染函数仅为兼容，不再显示。
function roomHasAI(g) {
  return !!(g && Array.isArray(g.seats) && g.seats.some((s) => s && s.isAI));
}
function renderTableSettings() {
  // 顶栏精简（2026-12-20）：AI 摘要（档位/引擎/风格）不再占顶栏，
  // 统一从大厅或账户面板「设置」查看。DOM 保留仅为兼容，恒隐藏。
  const btn = $('#table-settings-mini');
  if (btn) btn.style.display = 'none';
}
let leftRoom = false;   // 主动点过「退出」后为 true，防止房间广播把视图拽回去
let _inWatchExit = false;  // exitWatch 内部直接切 DOM，防止 showView 钩子递归
// 「恢复牌局」待解封的房间 id：点按钮时登记，收到该房间的 room 状态回执后再发
// resume_room。用于取代原先 join_room + resume_room 几乎同时连发的写法（有竞态）。
let pendingResumeRoomId = null;
// ── Phase 1 块1：微型 store + 操作队列（交互态单一入口）──────────────────
// 病根（2026-12-17 修复）：旧代码把「按钮重绘」当成出牌成功的主释放点——
// setButtons() 开头无条件 clearPlayPending()，而任何带 room 的消息都会 renderTable→setButtons。
// 于是出牌请求后、ack 到达前若服务端先推一条无关 room 广播，就会提前解锁，
// 15s 兜底与 seq 精确匹配（ackAction 回执）全部失效 → 玩家可连点重复提交。
// 新纪律：按钮态 与 pending 锁彻底分离。setButtons 只管 display/enabled/text；
// pending 锁只由操作队列的 4 条明确路径解除：seq 匹配的 ack / error / 15s 超时 / 断线。
let actionSeq = 0;            // 出牌/不要共用的单调序号，服务端 action_ack 原样回执
// 当前在途请求 {kind:'play'|'pass', seq}；同一时刻最多一个，串行挡连点。
// null 表示空闲。play 的 seq 必被 ack 精确匹配；pass 也分配 seq 纳入同一队列。
let pendingAction = null;
let pendingActionTimer = null;  // 兜底解锁定时器（防服务端静默丢弃导致按钮卡死）
// 断线重连/弱网时 15s 锁太久（微信 XWEB 下体感「按钮点不动」）；
// 10s 无回执即解锁允许重试，服务端仍按 seq 幂等去重，不会重复出牌。
const PLAY_TIMEOUT_MS = 10000;

// 出牌按钮「上锁/解锁」的 UI 表现：只由操作队列调用，setButtons 不再碰。
function setPlayBtn(pending) {
  const b = document.getElementById('btn-play');
  if (!b) return;
  b.disabled = !!pending;
  b.textContent = pending ? '出牌中…' : '出牌';
}
// 队列是否忙碌（供按钮 handler 挡连点/挡在途 pass）。
function actionBusy() { return pendingAction !== null; }

// 单一上锁入口：分配 seq、置在途请求、锁按钮、起兜底定时器。
// kind='play' 锁出牌按钮；'pass' 只记在途（靠二次确认态表现）；
// 'start'/'next' 锁对应按钮并显示 loading（2026-12-19：消除连点重复开局）。
// 所有 kind 共用同一 seq 队列，解锁只认精确匹配的回执/超时/断线。
function beginAction(kind, opts = {}) {
  const seq = ++actionSeq;
  const rec = { kind, seq };
  // start/next：记住按钮与原文案，上锁显示 loading，超时/失败改为「重试：…」
  if ((kind === 'start' || kind === 'next') && opts.btn) {
    const btn = opts.btn;
    rec.btn = btn;
    rec.restoreText = btn.textContent;
    rec.retryText = opts.retryText || `重试：${rec.restoreText}`;
    btn.disabled = true;
    btn.textContent = opts.loadingText || '处理中…';
  }
  pendingAction = rec;
  clearTimeout(pendingActionTimer);
  const timeoutToast = {
    play: '出牌没被确认，可以重试',
    pass: '过牌没被确认，可以重试',
    start: '开局没被确认，可以重试',
    next: '发牌没被确认，可以重试',
  }[kind];
  pendingActionTimer = setTimeout(() => {
    if (!pendingAction || pendingAction.seq !== seq) return;
    resolveAction(seq, 'timeout');
    if (timeoutToast) toast(timeoutToast);
  }, PLAY_TIMEOUT_MS);
  return seq;
}

// 单一解锁入口：只有 seq 精确匹配的在途请求才会被解除，杜绝延迟旧 ack 误清新请求。
// reason: 'ack' | 'error' | 'timeout' | 'disconnect'。返回被解除的请求（null 表示不匹配/已空闲）。
function resolveAction(seq, reason) {
  if (!pendingAction) return null;
  if (Number.isInteger(seq) && seq !== pendingAction.seq) return null;
  const done = pendingAction;
  pendingAction = null;
  clearTimeout(pendingActionTimer);
  pendingActionTimer = null;
  if (done.kind === 'play') setPlayBtn(false);
  if ((done.kind === 'start' || done.kind === 'next') && done.btn) {
    if (done.btn.isConnected) {
      done.btn.disabled = false;
      // 超时/失败回「重试：…」，成功（ack ok）由 game_started 的视图重绘接管按钮态。
      done.btn.textContent = (reason === 'ack') ? done.restoreText : done.retryText;
    }
  }
  return done;
}
// 「不要」二次确认：仅在「已选牌」时启用——防止手滑把一手能压的牌过掉。
// 未选牌时点一次直接过（熟手零摩擦）。armed 态必须有超时与多点撤销，绝不滞留。
let passArmed = false;
let passArmTimer = null;
const PASS_ARM_MS = 3500;
// 统一复位入口：文本、样式、定时器、状态一起收，所有「换手/改选/托管/重绘」都走这里。
function resetPassArm() {
  passArmed = false;
  clearTimeout(passArmTimer);
  passArmTimer = null;
  const b = document.getElementById('btn-pass');
  if (b) {
    b.classList.remove('confirm-arm');
    // 领出回合「轮到你领出」由 setButtons 决策，这里只回退到普通文案；
    // 随后若处于领出态，setButtons 会再改成「轮到你领出」。
    if (b.textContent === '确认不出') b.textContent = '不要';
  }
}
// 连接与操作质量打点（只在内存里，不上报）。用于回答「卡顿是不是网络造成的」：
//   connects/reconnects —— 连接次数与断线次数，重连多说明链路不稳；
//   samples —— 每次连接建立耗时（TCP+TLS+WS），即每次重连要重付的成本；
//   playRtts —— 出牌往返延迟，直接对应「按了多久才有反应」。
// 在浏览器控制台执行 __museConnStat() 即可查看。
const connStat = { connects: 0, reconnects: 0, connectAt: 0, lastConnectMs: 0, lastCloseAt: 0, samples: [], playRtts: [] };
// 出牌往返计时起点：点击出牌时记时间，轮次推进时结算差值（0 表示没有进行中的测量）。
let playRttStart = 0;
// ── 连接状态可见化（A）──────────────────────────────────
// #table-status 拆为「状态文案 #status-text」+「连接态 #conn-status」两个独立子节点，
// 牌局文案只写 #status-text，绝不再覆盖整个 #table-status——否则连接态会被擦掉（2026-12-19）。
function setStatusText(t, opts) {
  const el = document.getElementById('status-text');
  if (!el) return;
  if (opts && opts.hint) {
    el.innerHTML = `<span class="st-main">${esc(t)}</span><span class="st-hint">${esc(opts.hint)}</span>`;
    el.classList.add('has-hint');
  } else {
    el.textContent = t;
    el.classList.remove('has-hint');
  }
  el.classList.toggle('status-end', !!(opts && opts.end));
}
// 仅在签名变化时写 DOM，避免每秒重绘造成抖动。
let _connSig = null;
let _connResetTimer = null;
function updateConnStatus() {
  const el = document.getElementById('conn-status');
  if (!el) return;
  let text = '';
  if (connStat.reconnects > 0 && Date.now() < _connOkUntil) {
    text = '已恢复连接';
  } else if (connStat.reconnects > 0 && _connDown) {
    text = `连接中断，正在重连（第 ${connStat.reconnects} 次）`;
  } else {
    // 默认在线态：带一个轻量圆点，不撑高度（复用 #table-status 的 span）。
    text = '● 在线';
  }
  if (text === _connSig) return;
  _connSig = text;
  el.textContent = '';
  el.style.display = text ? '' : 'none';
  if (!text) return;
  el.appendChild(document.createTextNode(text));
  if (_connDown) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'conn-retry';
    btn.textContent = '重试连接';
    btn.onclick = () => manualReconnect();
    el.appendChild(btn);
  }
}
// 手动立即重连：清掉退避/握手超时，关掉僵死连接并重建。
// 微信内置浏览器下若 WS 长时间停在 CONNECTING，用户不必干等退避结束。
function manualReconnect() {
  clearTimeout(_reconnectTimer);
  _reconnectTimer = null;
  clearTimeout(_connectTimeout);
  _connectTimeout = null;
  const old = ws;
  ws = null;   // 先置空，令旧实例 onclose/onmessage 失效
  try { old?.close(); } catch { /* ignore */ }
  connStat.connectAt = Date.now();
  updateConnStatus();
  connectWS();
}
let _connDown = false;      // 当前是否处于断线状态
let _connOkUntil = 0;       // 「已恢复连接」展示截止时间，过时回默认「在线」（无文字）
let _reconnectTimer = null; // 退避重连定时器（手动重试可提前触发）
let _connectTimeout = null; // 握手超时：微信 XWEB 弱网下可能长时间停在 CONNECTING 不触发 onclose
const WS_CONNECT_TIMEOUT_MS = 8000;
window.__museConnStat = () => {
  const s = [...connStat.samples];
  const r = [...connStat.playRtts];
  const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
  return {
    connects: connStat.connects,
    reconnects: connStat.reconnects,
    建连耗时_ms: { 样本: s, 平均: avg(s), 最大: s.length ? Math.max(...s) : null },
    出牌往返_ms: { 样本: r, 平均: avg(r), 最大: r.length ? Math.max(...r) : null },
  };
};
let selected = new Set();
// 出牌被服务端判非法（不是合法牌型/管不上）时保留已选牌，并亮出「重选」按钮，
// 玩家不必重新一张张点。真正进入下一手/出牌成功/换局时才清掉。
let _badSelection = false;
let _tributeCdTimer = null;
let _shownAntiKey = null;
let authMode = 'login';
let replayData = null;
let replayStep = 0;
let replayPlaying = false, replaySpeed = 900, replayTimer = null;
let _lastAnalyzedHand = null;
let _analysisShown = false;
// Phase 2：缓存最近一次 analysis 下发的权威可出牌型与建议，供实时预览 / 点选 / 定位复用。
// 数据只来自服务端 analyzeFor，前端不做任何合法性判定。
let _lastPlayable = [];
let _lastSuggestion = [];
// Phase 2 修复：静默 analysis —— 仅为实时预览拉取权威 playable，不弹分析面板。
// 每次进入自己的回合自动请求一次；用户点「提示」时清空该标志，正常弹面板。
let _silentAnalysis = false;
// 真人回合倒计时托管：15 秒模拟选中建议牌、20 秒服务端自动出牌
let _turnDeadline = null;       // 绝对截止时刻（ms）
let _turnAction = null;         // 'play' | 'pass'
let _turnCards = [];            // 建议的牌 id
let _turnTickTimer = null;
let _turnAutoSelected = false;  // 15 秒是否已模拟选中（避免重复）
// O：服务端 turn_timer 下发 duration/selectAt，前端不再硬编码，避免注册表漂移时
// 「界面亮着的牌」与「托管实际打出的牌」不一致。缺省值对齐平台当前常量。
let _turnDuration = 20000;
let _turnSelectAt = 15000;
let _handOrder = [];            // 手牌 DOM 顺序 → card.id，供托管模拟选中
let _lastTurnKey = null;        // 轮次签名：推进时清掉旧选中态
const PLAY_ERROR_RE = /不是合法牌型|管不上这手牌|未选择牌|手牌里没有这张|有重复的牌/;
// Phase 1 块4：结构化错误码优先。只有「牌本身非法」才保留选中+亮重选；
// 回合/房间类错误（NOT_YOUR_TURN/ROOM_STATE 等）不该亮重选。
// code 缺失时回退中文正则，兼容尚未升级的服务端。
const BAD_CARD_CODES = ['ILLEGAL_PATTERN', 'CANNOT_BEAT', 'BAD_CARDS'];
function isBadCardsError(code, message) {
  if (code) return BAD_CARD_CODES.includes(code);
  return PLAY_ERROR_RE.test(message || '');
}

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// ── 选牌状态 ─────────────────────────────────────────
// 非法出牌：保留选中牌，亮「重选」，避免玩家从头再点一遍。
function markBadSelection() {
  _badSelection = true;
  const row = $('#actions-row');
  const btn = $('#btn-reset');
  if (btn) btn.style.display = '';
  if (row) row.classList.add('show-reset');
}
// 只清「非法」标记与重选按钮，不动已选牌。
// 非法出牌后玩家想改选时走这里：保留原来的选中牌，让玩家可以逐张增删，
// 而不是一点牌就被 clearSelection() 全清、只亮刚点的那一张（会误以为“同样牌变合法了”）。
function clearBadSelection() {
  _badSelection = false;
  const row = $('#actions-row');
  const btn = $('#btn-reset');
  if (btn) btn.style.display = 'none';
  if (row) row.classList.remove('show-reset');
}
function clearSelection() {
  selected.clear();
  clearBadSelection();
  resetPassArm();  // 改选/清选中视为撤销过牌意图
  document.querySelectorAll('#myhand .card.selected').forEach((n) => n.classList.remove('selected'));
}

// 「记住当前房间」按账号隔离：同一浏览器换人登录不会串到别人的房间。
// 老版本存的是裸 room id，读出来发现 key 不匹配就丢弃。
function roomMemKey(uid) { return `muse_room_${uid}`; }
// 3B-B2：房间记忆升级 localStorage（跨标签/跨会话），sessionStorage 仅作旧数据迁移读取。
// 服务端 my_active_room 是跨设备权威来源，本地记忆只用来加速同一浏览器重连。
function saveRoomMem(rid) {
  try {
    if (!rid || !USER) return;
    localStorage.setItem(roomMemKey(USER.id), rid);
  } catch {}
}
function clearRoomMem() {
  try { sessionStorage.removeItem('muse_room'); } catch {}
  if (USER) {
    try { localStorage.removeItem(roomMemKey(USER.id)); } catch {}
    try { sessionStorage.removeItem(roomMemKey(USER.id)); } catch {}
  }
}
function loadRoomMem() {
  // 裸的旧格式 muse_room 不认账号，是串房的根源，直接忽略（并清掉）。
  try { sessionStorage.removeItem('muse_room'); } catch {}
  if (USER) {
    try {
      const local = localStorage.getItem(roomMemKey(USER.id));
      if (local) return local;
      // 迁移：旧 sessionStorage 里有、localStorage 没有则搬过来。
      const old = sessionStorage.getItem(roomMemKey(USER.id));
      if (old) { localStorage.setItem(roomMemKey(USER.id), old); return old; }
    } catch {}
  }
  return null;
}

function showView(id) {
  // 参观中切到别的视图（回大厅/退出登录等）：自动退订，防止参观状态残留。
  // exitWatch 内部会再调 showView('lobby')，用 flag 挡住递归。
  if (id !== 'table' && watchingRoomId && !_inWatchExit) exitWatch();
  // 离开复盘视图时停止自动播放，避免计时器在别的界面继续跳动
  if (id !== 'replay' && typeof replayPlaying !== 'undefined' && replayPlaying) {
    clearTimeout(replayTimer);
    replayPlaying = false;
  }
  $$('.view').forEach((v) => v.classList.remove('active'));
  $(`#view-${id}`).classList.add('active');
}

// ── 贵酱令品牌文案层（仅 toast 包装，不改按钮/操作名）────────────────
// 原则：只在 jiangjiu 主题下把高频「信息型」短句映射成酱酒说法；
// 错误/网络/流程类文案一字不改（功能信息优先）；未命中的原样透传。
// 品牌红线：习令龙系列（天窖龙/天窖喜/天窖令）不运营、不呈现。
const JJ_TOAST = {
  '牌局开始': '开席 · 贵酱令',
  '房间已解散': '席散',
  '已加入房间': '入席 · 贵酱令',
  '轮到你出': '该你举杯',
  '出牌': '落牌',
  '过牌': '这杯不跟',
  '提示': '举杯建议',
};
function brandToast(msg) {
  if (document.documentElement.dataset.theme !== 'jiangjiu') return msg;
  if (typeof msg !== 'string') return msg;
  // 功能信息（连接/失败/错误/等待/确认/丢失/加载）绝不主题化
  if (/连接|重连|中断|失败|错误|丢失|处理中|稍等|网络|确认中|未生效|加载|超时|恢复后|重试/.test(msg)) return msg;
  return JJ_TOAST[msg] || msg;
}
function toast(msg, ms = 2000) {
  const el = $('#toast');
  el.textContent = brandToast(msg);
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), ms);
}

// ── 古风确认弹窗：替代浏览器原生 confirm（白底英文按钮，跟牌桌不搭）──
// 用法：const ok = await uiConfirm('确定退出？', { title: '退出牌局' });
// 同一时刻只显示一个；点遮罩=取消，Esc=取消，确定键金色实心。
function uiConfirm(msg, opts = {}) {
  const mask = $('#modal-mask');
  const titleEl = $('#modal-title');
  const msgEl = $('#modal-msg');
  const cancelBtn = $('#modal-cancel');
  const okBtn = $('#modal-ok');
  if (!mask || !cancelBtn || !okBtn) return Promise.resolve(globalThis.confirm(msg));
  titleEl.textContent = opts.title || '请确认';
  msgEl.textContent = msg;
  cancelBtn.textContent = opts.cancelText || '取消';
  okBtn.textContent = opts.okText || '确定';
  mask.style.display = '';
  return new Promise((resolve) => {
    let done = false;
    const close = (val) => {
      if (done) return;
      done = true;
      mask.style.display = 'none';
      cancelBtn.onclick = okBtn.onclick = mask.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(false); };
    cancelBtn.onclick = () => close(false);
    okBtn.onclick = () => close(true);
    mask.onclick = (e) => { if (e.target === mask) close(false); };
    document.addEventListener('keydown', onKey);
    okBtn.focus();
  });
}
globalThis.uiConfirm = uiConfirm;

// ── 贵酱令 · 操作音效（阶段二B）────────────────────────────────────────
// 红线：仅 jiangjiu 主题、默认关、只做操作音（落牌/炸弹/头游），不碰社交表情。
// JJSfx 在 sfx.js 中定义（app.js 之前加载）；缺失时全部降级为空操作。
function sfx() { return window.JJSfx || null; }
function syncSfxToggle() {
  const btn = $('#btn-sfx');
  if (!btn) return;
  const on = isJJ() && !!(sfx() && sfx().enabled());
  btn.style.display = isJJ() ? '' : 'none';
  btn.textContent = on ? '🔊' : '🔇';
  btn.title = on ? '操作音效：开' : '操作音效：关';
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
}
function initSfx() {
  syncSfxToggle();
  window.addEventListener('themechange', syncSfxToggle);
  const btn = $('#btn-sfx');
  if (btn) btn.onclick = () => {
    const s = sfx();
    if (!s) return;
    const next = !s.enabled();
    s.setEnabled(next);          // 内部会 unlock（用户手势）
    syncSfxToggle();
    toast(next ? '操作音效已开' : '操作音效已关', 1500);
  };
  // 首次任意手势解锁 AudioContext（浏览器自动播放限制）：仅在主题为酱酒且偏好开启时生效。
  const unlockOnce = () => {
    if (isJJ() && sfx() && sfx().enabled()) sfx().unlock();
    document.removeEventListener('pointerdown', unlockOnce);
    document.removeEventListener('keydown', unlockOnce);
  };
  document.addEventListener('pointerdown', unlockOnce);
  document.addEventListener('keydown', unlockOnce);
}
function isJJ() { return document.documentElement.dataset.theme === 'jiangjiu'; }
// 音效触发：落牌（普通）/ 大牌型（钢板·三连对）/ 炸弹（含同花顺·四大天王）。
// 轻量判定仅用于选音效，不参与规则；用 card 的 rank/suit/isJoker 字段，比数 id 可靠。
// 返回 'bomb' | 'big' | 'play'。
function sfxCardKind(cards) {
  if (!Array.isArray(cards) || !cards.length) return 'play';
  const isJoker = (c) => c && (c.isJoker || /^joker_/.test(String(c.id || '')));
  const rankOf = (c) => String(c && c.rank || '').toUpperCase();
  const suitOf = (c) => String(c && c.suit || '');
  const jokers = cards.filter(isJoker).length;
  // 四大天王：4 张王（大小王各 2）
  if (jokers === 4) return 'bomb';
  // 双王炸：2 张王
  if (cards.length === 2 && jokers === 2) return 'bomb';
  const normals = cards.filter((c) => !isJoker(c));
  if (!normals.length) return 'play';
  const ranks = normals.map(rankOf);
  const suits = normals.map(suitOf);
  const allSameRank = ranks.every((r) => r === ranks[0]);
  // 同花顺：5 张同花 + 连续点数（轻量：同花且 5 张不同点数即视为大牌型走炸弹音）
  if (cards.length === 5 && suits.every((x) => x && x === suits[0]) && new Set(ranks).size === 5) return 'bomb';
  // 炸弹：同点数 4 张及以上（含百搭补位的近似：4+ 张同点）
  if (allSameRank && normals.length >= 4) return 'bomb';
  // 钢板：连续点数、每点 3 张（6/9/12 张）；三连对：连续点数、每点 2 张（6 张）
  const counts = new Map();
  ranks.forEach((r) => counts.set(r, (counts.get(r) || 0) + 1));
  const keys = [...counts.keys()];
  const consecutive = (arr) => {
    if (arr.length < 2) return false;
    const order = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
    const idx = arr.map((r) => order.indexOf(r)).filter((i) => i >= 0);
    if (idx.length !== arr.length) return false;
    idx.sort((a, b) => a - b);
    return idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  };
  const vals = [...counts.values()];
  if (consecutive(keys) && vals.every((v) => v === 3)) return 'big';   // 钢板
  if (keys.length === 3 && vals.every((v) => v === 2)) return 'big';   // 三连对
  return 'play';
}
function sfxPlay(cards) {
  const s = sfx();
  if (!s || !isJJ()) return;
  const kind = sfxCardKind(cards);
  if (kind === 'bomb') s.bomb();
  else if (kind === 'big') s.big();
  else s.play();
}
function sfxWin() {
  const s = sfx();
  if (s && isJJ()) s.win();
}
initSfx();
window.addEventListener('themechange', () => syncEmoteUI());

// ── 3C-1c：轻表情（一点即发 / 气泡锚座位 / 默认静音 / 限流）────────────
// 红线：服务端只认 code，主题化映射全在前端（jiangjiu 酱酒调性、classic 通用）。
// 静音是接收方偏好（默认开=不弹气泡），不影响发送；与 Phase 3C 表情口径不冲突——
// 这里只做固定 6 枚快捷表情，无自由输入、无私聊（防传牌暗号）。
const EMOTE_SET = [
  { code: 'cheers', jj: '🍻', cl: '🍻', label: '举杯' },
  { code: 'like',   jj: '👍', cl: '👍', label: '赞' },
  { code: 'clap',   jj: '👏', cl: '👏', label: '鼓掌' },
  { code: 'think',  jj: '🤔', cl: '🤔', label: '思考' },
  { code: 'cheer',  jj: '🏆', cl: '💪', label: '加油' },
  { code: 'thanks', jj: '🙏', cl: '🙏', label: '多谢' },
];
const EMOTE_MUTE_KEY = 'muse_guandan_emote_mute';
const emoteMuted = () => { try { return localStorage.getItem(EMOTE_MUTE_KEY) !== '0'; } catch (e) { return true; } };
const emoteGlyph = (code, jj) => {
  const item = EMOTE_SET.find((x) => x.code === code);
  if (!item) return '❓';
  return jj ? item.jj : item.cl;
};
let emoteOpen = false;
let emoteLast = { code: null, ts: 0 };
function toggleEmotePanel() {
  const panel = $('#emote-panel');
  if (!panel) return;
  emoteOpen = !emoteOpen;
  panel.style.display = emoteOpen ? '' : 'none';
  panel.setAttribute('aria-hidden', emoteOpen ? 'false' : 'true');
}
function sendEmote(code) {
  if (!roomState || !roomState.id) return;
  const now = Date.now();
  if (emoteLast.code === code && now - emoteLast.ts < 3000) return;  // 前端同表情冷却
  emoteLast = { code, ts: now };
  sendWS({ type: 'emote', roomId: roomState.id, code });
  toggleEmotePanel();
}
// 接收：静音时只静默（不弹气泡）；非静音时气泡锚在出牌者座位头像上方。
function onEmote(msg) {
  if (emoteMuted()) return;
  const glyph = emoteGlyph(msg.code, isJJ());
  // 找座位节点：我的座位用 #self-seat，其他按 data-seat
  const seatEl = msg.seat === roomState?.mySeat
    ? $('#self-seat')
    : document.querySelector(`.seat[data-seat="${Number(msg.seat)}"]`);
  if (!seatEl) return;
  const bubble = document.createElement('div');
  bubble.className = 'emote-bubble';
  bubble.textContent = glyph;
  seatEl.appendChild(bubble);
  setTimeout(() => bubble.remove(), 2400);
}
function initEmote() {
  const btn = $('#btn-emote');
  if (btn) btn.onclick = toggleEmotePanel;
  // 面板由 JS 注入（主题化表情），挂在牌桌视图内
  const panel = $('#emote-panel');
  if (panel && !panel.dataset.built) {
    panel.innerHTML = EMOTE_SET.map((e) =>
      `<button class="emote-item" data-code="${e.code}" title="${e.label}" aria-label="${e.label}">${e.jj}</button>`
    ).join('') + '<button id="emote-mute" class="emote-mute" type="button"></button>';
    panel.dataset.built = '1';
    panel.addEventListener('click', (ev) => {
      const mute = ev.target.closest('#emote-mute');
      if (mute) {
        try { localStorage.setItem(EMOTE_MUTE_KEY, emoteMuted() ? '0' : '1'); } catch (e) {}
        syncEmoteUI();
        toast(emoteMuted() ? '表情已静音（不弹气泡）' : '表情气泡已开', 1500);
        return;
      }
      const item = ev.target.closest('.emote-item');
      if (item) sendEmote(item.dataset.code);
    });
  }
  syncEmoteUI();
}
function syncEmoteUI() {
  const btn = $('#btn-emote');
  if (btn) btn.style.display = roomState ? '' : 'none';
  const panel = $('#emote-panel');
  if (panel && panel.dataset.built) {
    const jj = isJJ();
    panel.querySelectorAll('.emote-item').forEach((el) => {
      const e = EMOTE_SET.find((x) => x.code === el.dataset.code);
      if (e) el.textContent = jj ? e.jj : e.cl;
    });
    const mute = panel.querySelector('#emote-mute');
    if (mute) mute.textContent = emoteMuted() ? '🔇 已静音' : '🔊 显示气泡';
  }
}
initEmote();

function api(path, opts = {}) {
  return fetch(API + path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
      ...(opts.headers || {}),
    },
  }).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  });
}

/* ---------- 登录 ---------- */
$$('.tab').forEach((t) => {
  if (!t.dataset.tab) return;
  t.onclick = () => {
    authMode = t.dataset.tab;
    $$('.tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
    // 昵称输入已后置到账户面板；保留 null 判断兼容旧 DOM/邮箱 tab 回切。
    const nick = $('#nickname');
    if (nick) nick.style.display = authMode === 'register' ? 'block' : 'none';
    $('#btn-auth').textContent = authMode === 'login' ? '登录' : '注册';
    $('#auth-error').textContent = '';
  };
});

/* 一键试玩：服务端建游客账号发 token，成功后走与登录完全相同的路径。
   失败一律显示在 #auth-error，任何一步都不跳过 clearRoomMem（防串账号房间记忆）。 */
$('#btn-guest').onclick = async () => {
  const btn = $('#btn-guest');
  btn.disabled = true;
  try {
    const data = await api('/api/auth/guest', { method: 'POST', body: JSON.stringify({ device: collectDeviceInfo(), channel: CHANNEL }) });
    clearRoomMem();          // 先清掉上一账号（含旧格式）的房间记忆
    TOKEN = data.token;
    USER = data.user;
    localStorage.setItem('muse_token', TOKEN);
    localStorage.setItem('muse_user', JSON.stringify(USER));
    currentRoomId = null;
    roomState = null;
    leftRoom = false;
    enterLobby();
  } catch (e) {
    $('#auth-error').textContent = e.message;
  } finally {
    btn.disabled = false;
  }
};

$('#btn-auth').onclick = async () => {
  const username = $('#username').value.trim();
  const password = $('#password').value;
  if (!username || !password) return ($('#auth-error').textContent = '请填写用户名和密码');
  $('#btn-auth').disabled = true;
  try {
    const data = await api(`/api/auth/${authMode}`, {
      method: 'POST',
      body: JSON.stringify({ username, password, device: collectDeviceInfo(), channel: CHANNEL }),  // nickname 后置，后端缺省用 username
    });
    clearRoomMem();          // 先清掉上一账号（含旧格式）的房间记忆
    TOKEN = data.token;
    USER = data.user;
    localStorage.setItem('muse_token', TOKEN);
    localStorage.setItem('muse_user', JSON.stringify(USER));
    // 换账号登录：绝不沿用上一个账号的状态/房间，否则会串到别人的牌桌。
    currentRoomId = null;
    roomState = null;
    leftRoom = false;
    enterLobby();
  } catch (e) {
    $('#auth-error').textContent = e.message;
  } finally {
    $('#btn-auth').disabled = false;
  }
};

// 退出登录：供账户面板里的「退出登录」按钮复用（window.museLogout()）。
// 顶栏 #btn-logout 已移除，此处不再绑定 DOM，逻辑保持原样。
window.museLogout = function museLogout() {
  clearRoomMem();
  TOKEN = '';
  USER = null;
  currentRoomId = null;
  roomState = null;
  leftRoom = false;
  localStorage.removeItem('muse_token');
  localStorage.removeItem('muse_user');
  if (ws) ws.close();
  showView('login');
};

/* ---------- 大厅 ---------- */
// C：创建房间按钮下方的当前 AI 配置摘要（进入大厅 / 配置变更时刷新）
// 文案示例：当前配置：高手 · 谋定 v2 · 稳健；id 找不到对应项时回退显示 id 本身。
// 引擎是否消费「强度档位/风格」两轴（2026-12-18 诚实化）：
// v3 潜渊走 RL 主路径，tier/style 对决策零影响（capabilities.V3_CAPABILITIES 官方声明
// styleKnobsConsumed=false / mctsProfileConsumed=false；生产 9312 手 conservative 挂 v3 零消费）。
// 只有 v2 真正消费档位与风格。UI 据此隐藏 v3 下的无效选项，避免虚假选择。
function engineAxesActive(engineId) {
  return engineId !== 'v3';
}
// 供账户设置页调用：无参时取当前引擎（对局中读 roomState.aiEngine，否则读本地偏好）。
window.MuseEngineAxesActive = function () {
  const rs = (typeof roomState !== 'undefined') ? roomState : null;
  const id = (rs && rs.status === 'playing' && rs.aiEngine) ? rs.aiEngine : aiEngine;
  return engineAxesActive(id);
};

window.renderCreateConfigHint = function renderCreateConfigHint() {
  const el = document.querySelector('#create-config-hint');
  if (!el) return;
  const engine = AI_ENGINES.find((e) => e.id === aiEngine);
  const engineName = engine ? engine.name : aiEngine;
  if (!engineAxesActive(aiEngine)) {
    // v3：档位/风格无效，摘要只显示引擎（避免展示无意义的档位/风格）
    el.textContent = `当前配置：${engineName}（统一强度；档位/风格仅对磐石/谋定生效）`;
    return;
  }
  const tier = AI_TIERS.find((t) => t.id === aiTier);
  const style = AI_STYLES.find((s) => s.id === aiStyle);
  const tierName = tier ? tier.name : aiTier;
  const styleName = style ? style.name : aiStyle;
  el.textContent = `当前配置：${tierName} · ${engineName} · ${styleName}`;
};

function enterLobby() {
  trackLaunch();  // 最小埋点：真正进入大厅时报一次 app_launch（去重在 trackLaunch 内）
  renderTierPicker();
  renderCreateConfigHint();
  showView('lobby');
  $('#user-name').textContent = USER.nickname || USER.username;
  // 游客转正引导已移入账户面板，由 renderAccount() 按 USER.is_guest 决定是否渲染。
  connectWS();
  loadRankings();
  loadMyMatches();
  loadSessions();
  loadLobbyAnnouncement();
}

// 大厅公告：管理员在后台编辑，公开只读；有内容才显示。
async function loadLobbyAnnouncement() {
  const el = $('#lobby-announce');
  if (!el) return;
  try {
    const r = await fetch('/api/announcement');
    const d = await r.json();
    const text = String(d.content || '').trim();
    if (text) {
      el.textContent = '📢 ' + text;
      el.style.display = 'block';
    } else {
      el.style.display = 'none';
    }
  } catch (e) { el.style.display = 'none'; }
}

function connectWS() {
  if (!TOKEN) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws?token=${encodeURIComponent(TOKEN)}`;
  const thisWS = new WebSocket(url);
  ws = thisWS;
  connStat.connectAt = Date.now();

  // 握手超时兜底：微信 XWEB 偶发 CONNECTING 僵死，不触发 onclose/onerror 也不进 onopen。
  clearTimeout(_connectTimeout);
  _connectTimeout = setTimeout(() => {
    if (ws !== thisWS || thisWS.readyState === 1) return;
    try { thisWS.close(); } catch { /* ignore */ }
    // 若僵死连接 close() 也不触发 onclose，直接走手动重连路径兜底。
    setTimeout(() => { if (ws === thisWS && thisWS.readyState !== 1) manualReconnect(); }, 200);
  }, WS_CONNECT_TIMEOUT_MS);

  // M：心跳挂到本次连接实例上，onclose（仅当前实例）清理，杜绝永不回收的定时器。
  clearInterval(_pingTimer);
  _pingTimer = setInterval(() => {
    if (thisWS === ws && thisWS.readyState === 1) sendWS({ type: 'ping' });
  }, 30000);

  thisWS.onopen = () => {
    clearTimeout(_connectTimeout);
    _connectTimeout = null;
    // 连接建立耗时（含 TCP + TLS + WS 升级）：公网实测 500~1500 ms，
    // 这就是每次重连后第一手牌「明显慢」的来源，打点便于量化。
    if (connStat.connectAt) {
      connStat.lastConnectMs = Date.now() - connStat.connectAt;
      connStat.connects++;
      connStat.samples.push(connStat.lastConnectMs);
      if (connStat.samples.length > 20) connStat.samples.shift();
    }
    // 重连成功：显示「已恢复连接」2s，然后回默认「在线」（隐藏连接标）。
    if (connStat.reconnects > 0) {
      _connDown = false;
      _connOkUntil = Date.now() + 2000;
      updateConnStatus();
      clearTimeout(_connResetTimer);
      _connResetTimer = setTimeout(() => { _connOkUntil = 0; updateConnStatus(); }, 2000);
    } else {
      updateConnStatus();
    }
    // 刷新/断线重连后，先尝试回到原来的房间；服务端允许对局中原座位直接恢复
    const saved = currentRoomId || loadRoomMem();
    if (saved) {
      currentRoomId = saved;
      leftRoom = false;
      sendWS({ type: 'join_room', roomId: saved });
    }
    // 参观订阅随连接走：断线时服务端清了订阅，重连后要按当前参观目标重新订阅。
    if (watchingRoomId) sendWS({ type: 'watch_room', roomId: watchingRoomId });
    sendWS({ type: 'list_rooms' });
    sendWS({ type: 'my_active_room' }); // 3B-B1：按账号查我仍在打的局（换设备续局用）
    sendWS({ type: 'get_engines' });   // O：拉取服务端引擎注册表，替换本地兜底常量
  };

  thisWS.onmessage = (ev) => {
    // M：只接受当前实例的消息，旧连接残余事件不得污染新状态
    if (ws !== thisWS) return;
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handleWS(msg);
  };

  thisWS.onclose = () => {
    // M：实例守卫——游客转正等主动换连时旧 ws 的 onclose 仍会触发，
    // 若不是当前实例，直接返回，避免排一个多余重连定时器造成短命双连接/误报。
    if (ws !== thisWS) { clearInterval(_pingTimer); return; }
    clearTimeout(_connectTimeout);
    _connectTimeout = null;
    // 连接质量打点：记录断线次数与原因，用于判断「体感卡顿」是否源于频繁重连。
    // 公网实测 TCP+TLS 建连 500~1500 ms，每重连一次都要重付这个成本。
    connStat.reconnects++;
    connStat.lastCloseAt = Date.now();
    // A：立即显示「连接中断」，不等下一次重连尝试。
    _connDown = true;
    _connOkUntil = 0;
    clearTimeout(_connResetTimer);
    updateConnStatus();
    // B：断线时若有在途请求，立即解锁并提示，避免 15s 内卡死或重连后重复提交。
    // Phase 1 块1：走 resolveAction 的 disconnect 路径（不清 seq，直接丢弃在途请求）。
    const done = resolveAction(null, 'disconnect');
    if (done?.kind === 'play') {
      playRttStart = 0;
      toast('连接中断，上一手未确认，恢复后请重试');
    }
    // 重连退避：原来固定等 2500 ms，网络抖动时太慢。前几次快速重试，
    // 连续失败再拉长间隔，避免服务端不可用时疯狂重连。
    clearInterval(_pingTimer);   // M：心跳随连接关闭而清理
    const delay = connStat.reconnects <= 3 ? 300 * connStat.reconnects : Math.min(5000, 1000 * connStat.reconnects);
    clearTimeout(_reconnectTimer);
    _reconnectTimer = setTimeout(() => {
      _reconnectTimer = null;
      if (TOKEN && ws === thisWS) connectWS();   // 重连前再核对实例：期间已被换连则放弃
    }, delay);
  };

  thisWS.onerror = () => {};
}

function sendWS(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}
// 出牌/不要请求带单调序号，服务端用 action_ack 原样回执，前端据此精确解锁与计 RTT。
// Phase 1 块1：seq 一律由 beginAction() 分配，sendAction 只透传，杜绝两处分配导致错配。
function sendAction(obj, seq) {
  obj.seq = seq;
  sendWS(obj);
  return obj.seq;
}

function handleWS(msg) {
  // 参观分支：参观中的房间广播只更新参观视图，绝不覆盖「我的房间」状态。
  // watchingRoomId 在先，判断放最前；leftRoom 在参观入口被置 true，普通房间广播也不会拽走画面。
  if (msg.room && watchingRoomId && msg.room.id === watchingRoomId) {
    watchShownRoom = msg.room;
    renderWatchTable();
    return;
  }
  // 任何携带「完整房间状态」的消息都刷新牌桌（但已主动离开时不再接管视图）。
  // my_active_room 只带轻量坐标（无 seats/hand），必须排除，否则 renderTable 会因
  // 缺少 seats 崩溃，且把续局横幅数据误当成牌桌状态（2026-12-18 实测：刷新后恢复牌局异常）。
  if (msg.room && !leftRoom && msg.type !== 'my_active_room') {
    roomState = msg.room;
    // 「恢复牌局」的第二步：确认人已经进了目标房间，再发解封。
    // 用回执驱动而非连发，避免 join/resume 竞态（见 renderRooms 里的说明）。
    if (pendingResumeRoomId && msg.room.id === pendingResumeRoomId) {
      const rid = pendingResumeRoomId;
      pendingResumeRoomId = null;
      // K：publicState() 无布尔 paused 字段（只在房间列表里有），封盘状态看 status。
      if (msg.room.status === 'paused') sendWS({ type: 'resume_room', roomId: rid });
    }
    // L1-3c：服务端下发的默认风格（四分支都带）→ 覆盖首屏兜底值
    noteServerDefaultStyle(msg.room.defaultStyle);
    refreshSettingsUI();
    renderTable();
  }
  switch (msg.type) {
    case 'hello':
      break;
    case 'rooms':
      renderRooms(msg.rooms);
      break;
    case 'my_active_room':
      // 3B-B1/B2：服务端按账号定位我仍在打的局；只在大厅展示续局横幅，不自动跳转。
      renderResumeBanner(msg.room);
      break;
    case 'engines':
      // O：用服务端注册表刷新引擎列表，避免本地 AI_ENGINES 常量与服务端漂移。
      // 只在返回合法数组时替换，空/异常响应保留本地兜底。
      if (Array.isArray(msg.engines) && msg.engines.length) {
        window.MuseEngines.list = msg.engines;
        if (!msg.engines.some((e) => e.id === aiEngine)) aiEngine = DEFAULT_AI_ENGINE;
        if (typeof renderAcctEngines === 'function') renderAcctEngines();
        renderTableSettings();
      }
      break;
    case 'room_settings_updated':
      // O：房主改设置被跳过/延后时给可见反馈（此前前端完全忽略此回执）。
      if (msg.skipped && msg.skipped.length) {
        toast(`设置未生效（对局中被跳过：${msg.skipped.join('、')}）`, 3000);
      } else if (msg.deferred) {
        toast('设置已记录，下一局生效', 2600);
      }
      // 用服务端确认值回填本地状态，避免界面显示与房间实际值不一致。
      if (msg.aiEngine && window.MuseEngines.list.some((e) => e.id === msg.aiEngine)) {
        aiEngine = msg.aiEngine;
        try { localStorage.setItem('aiEngine', aiEngine); } catch {}
      }
      break;
    case 'watch_joined':
      // 服务端确认参观订阅成功；room 消息可能先到/后到，不依赖顺序。
      if (msg.roomId === watchingRoomId) toast('进入参观：只看实况，不亮手牌');
      break;
    case 'watch_ended':
      // 房间解散/封盘/被回收：服务端已清订阅，前端回大厅即可，不再发 unwatch。
      if (msg.roomId === watchingRoomId) {
        const reason = msg.reason === 'dissolved' ? '房间已解散，返回大厅'
          : msg.reason === 'swept' ? '房间已回收，返回大厅' : '房间已结束，返回大厅';
        exitWatch(reason);
      }
      break;
    case 'watch_left':
      // 前端主动退出时已清；这里是兜底，防止漏清的状态残留。
      if (msg.roomId === watchingRoomId) {
        watchingRoomId = null;
        watchShownRoom = null;
      }
      break;
    case 'room_created':
      currentRoomId = msg.roomId;
      leftRoom = false;
      clearTableResidue();   // 新房间从干净牌桌开始，不叠上一房间残影
      // 记住当前房间：页面刷新后靠它自动重连回牌桌
      saveRoomMem(currentRoomId);
      break;
    case 'tribute_step':
    case 'tribute_done':
      showTributeFx(msg.room && msg.room.tribute);
      break;
    case 'game_started': {
      // 参观时只跟 room 广播刷新牌面，不弹玩家专属的结算/动画/toast。
      if (watchingRoomId && msg.room && msg.room.id === watchingRoomId) break;
      document.querySelectorAll('.result-mask').forEach((n) => n.remove());
      // 抗贡开局没有 tribute_step/done 消息可触发动画，只在真正的新开局补播一次；
      // 恢复牌局/刷新重进不会收到 game_started，也就不会误弹浮层。
      const room = msg.room || roomState;
      const log = (room && room.tribute) || [];
      const key = room ? room.id + ':' + room.roundNo : null;
      const anti = log.find((x) => x.type === 'anti_tribute');
      if (anti && key && _shownAntiKey !== key) {
        _shownAntiKey = key;
        showTributeFx(log);
      }
      {
        const sku = (msg.room || roomState)?.themeName;
        toast(document.documentElement.dataset.theme === 'jiangjiu' && sku
          ? '开席 · ' + sku : '牌局开始');
      }
      break;
    }
    case 'game_finished':
      // 参观者不是玩家：不弹「我方/对方」结算浮层（服务端仍会发 watch_ended 或结束态 room）。
      if (watchingRoomId && msg.room && msg.room.id === watchingRoomId) break;
      showResult(msg.room);
      break;
    case 'emote':
      onEmote(msg);
      break;
    case 'analysis':
      unlockHint();
      renderAnalysis(msg.data);
      break;
    case 'turn_timer':
      // 参观者没有自己的回合，不启动「模拟选中/托管」倒计时。
      if (!watchingRoomId) onTurnTimer(msg);
      break;
    case 'auto_played':
      // 服务端托管已出牌，清掉倒计时与模拟选中态
      stopTurnTimer();
      break;
    case 'turn_cancel':
      // 服务端确认：本轮托管已取消（玩家手动点过牌）
      stopTurnTimer();
      break;
    case 'kicked': {
      // 被房主请离：自己已不在座位，回大厅并清掉房间态，避免被广播拽回牌桌。
      renderResumeBanner(null);
      if (roomState && roomState.id === msg.roomId) {
        roomState = null;
        currentRoomId = null;
        leftRoom = true;
        clearRoomMem();
        showView('lobby');
        toast(msg.message || '你已被房主请离房间', 3200);
        sendWS({ type: 'list_rooms' });
        sendWS({ type: 'my_active_room' });
      }
      break;
    }
    case 'room_dissolved':
      // 续局横幅（my_active_room 渲染）与房间列表是两处独立 DOM，解散后都要清：
      // 横幅此前只在 onopen 拉一次，解散分支漏发 my_active_room 会让它一直挂着旧房间（点不进去）。
      // 放在守卫外，确保「大厅看到横幅但没进房、房间被解散」时也能清掉。
      renderResumeBanner(null);
      sendWS({ type: 'my_active_room' });   // 服务端权威刷新（可能还有其他活跃局）
      if (roomState && roomState.id === msg.roomId) {
        roomState = null;
        currentRoomId = null;
        clearRoomMem();
        showView('lobby');
        toast('房间已解散', 2600);
        sendWS({ type: 'list_rooms' });
      }
      break;
    case 'info':
      toast(msg.message, 3000);
      break;
    case 'action_ack': {
      // C：出牌/不要的服务端回执。仅单播给发起者，seq 原样带回。
      // Phase 1 块1：解锁统一走 resolveAction，seq 精确匹配才生效——延迟旧 ack 不得误清新请求。
      const done = resolveAction(msg.seq, 'ack');
      if (!done) break;  // 无在途请求或 seq 不匹配：忽略（含老客户端无 seq 的兼容场景）
      if (done.kind === 'play') {
        const ok = msg.ok !== false;
        const rtt = playRttStart ? Date.now() - playRttStart : 0;
        if (ok && rtt) {
          // 只有成功才计入往返统计（失败是客户端错误，不代表网络质量）。
          // 与轮次推进处的结算互斥：那里靠 if (playRttStart) 守卫，这里已置 0 故不会重复。
          connStat.playRtts.push(rtt);
          if (connStat.playRtts.length > 30) connStat.playRtts.shift();
        }
        playRttStart = 0;
        // Phase 1 块4：优先用结构化 code 判断「牌本身非法→保留选中+亮重选」；
        // 老服务端无 code 时回退中文正则，保持兼容。
        if (!ok && isBadCardsError(msg.code, msg.error) && selected.size) markBadSelection();
      }
      break;
    }
    case 'error':
      toast(msg.message, 2800);
      // 「恢复牌局」失败（房间不存在/已在别处恢复等）：清掉待解封标记，
      // 否则它会一直挂着，下一次进任何房间都可能被误当成待恢复目标。
      pendingResumeRoomId = null;
      // 出牌/过牌被拒时服务端回 error，但**不会**广播 room。
      // Phase 1 块1：解锁统一走 resolveAction，不校验 seq（error 无 seq），清空在途请求。
      // 这修复了 2026-12-07 用户实测的「牌点错了一直显示出牌中」卡死 bug。
      const done = resolveAction(null, 'error');
      if (done?.kind === 'play') playRttStart = 0;  // 出牌失败不计入往返统计
      // 非法牌型/管不上：保留已选牌，亮「重选」，不用从头再点一遍。
      // Phase 1 块4：code 优先，中文正则兜底老服务端。
      if (isBadCardsError(msg.code, msg.message) && selected.size) markBadSelection();
      break;
  }
}

// ── AI 档次选择 ──────────────────────────────────────────
const AI_TIERS = [
  { id: 1, name: '入门', desc: '只会出最小的牌，不爱用炸弹' },
  { id: 2, name: '普通', desc: '会拆牌型，偶尔留大牌' },
  { id: 3, name: '熟练', desc: '算手数，炸弹时机合理' },
  { id: 4, name: '高手', desc: '记牌、配合队友、残局收口' },
  { id: 5, name: '大师', desc: '全量记牌 + 对手推断，几乎不失误' },
];
let aiTier = Number(localStorage.getItem('aiTier') || 4);
if (!AI_TIERS.some((t) => t.id === aiTier)) aiTier = 4;

// ── AI 引擎选择（v3 潜渊默认，v2 谋定唯一兜底）──────────────────
// 档位决定「多强」，引擎决定「用哪套算法」。默认 v3；v1 已退役，仅作离线冻结基线。
// 首屏本地兜底列表；连上服务端后由 get_engines 下发的注册表替换（单一真源）。
const AI_ENGINES = [
  { id: 'v2', name: '谋定 v2', desc: '知识驱动：态势+贡还策略+残局求解（v3 唯一兜底）' },
  { id: 'v3', name: '潜渊 v3', desc: 'guandan-rl 深度强化学习（默认，对 v1/v2 胜率约 91%）' },
];
const DEFAULT_AI_ENGINE = 'v3';
let aiEngine = localStorage.getItem('aiEngine') || DEFAULT_AI_ENGINE; // 新用户默认潜渊 v3（2026-12-16 用户拍板）；老用户 localStorage 显式选择保持
if (!AI_ENGINES.some((e) => e.id === aiEngine)) aiEngine = DEFAULT_AI_ENGINE;

// ── AI 风格偏好（展示/命名；强度由档位决定）──────────────────────
const AI_STYLES = [
  { id: 'aggressive', name: '激进', desc: 'AI 对手更主动抢牌、激进争上游' },
  { id: 'conservative', name: '稳健', desc: 'AI 对手偏保守，稳扎稳打' },
  { id: 'balanced', name: '均衡', desc: 'AI 对手攻守均衡' },
];

// L1-3c：默认风格以**服务端**为准，前端不再硬编码。
// 取值链（优先级从高到低）：
//   ① 服务端下行：publicState.defaultStyle（lobby.js DEFAULT_ROOM_STYLE，四个分支都下发）
//      收到即写内存变量 aiStyleServerDefault，并落 localStorage['aiStyleServerDefault'] 供
//      首屏（还没连上房间时）使用；
//   ② localStorage 里上次记住的服务端值（同上键）；
//   ③ BOOT_DEFAULT_STYLE：**服务端尚未下发时的一屏兜底**，正常路径永远走服务端值。
//      它不是业务默认（业务默认只有一个出口：platform/lobby.js DEFAULT_ROOM_STYLE）；
//      两个值理论上应一致，chk_platform_style K4 会静态盯住这里，避免改一边忘另一边。
const BOOT_DEFAULT_STYLE = 'aggressive';
const STYLE_SERVER_DEFAULT_KEY = 'aiStyleServerDefault';
let aiStyleServerDefault = localStorage.getItem(STYLE_SERVER_DEFAULT_KEY) || BOOT_DEFAULT_STYLE;

const isStyleId = (id) => AI_STYLES.some((s) => s.id === id);
// 把服务端下发的默认风格记下来（收到任意带 defaultStyle 的 room 状态就调用，幂等）
function noteServerDefaultStyle(v) {
  if (!isStyleId(v) || v === aiStyleServerDefault) return;
  aiStyleServerDefault = v;
  try { localStorage.setItem(STYLE_SERVER_DEFAULT_KEY, v); } catch {}
}

let aiStyle = localStorage.getItem('aiStyle') || aiStyleServerDefault;
if (!isStyleId(aiStyle)) aiStyle = aiStyleServerDefault;

// 设置同步：根据房间状态与房主身份决定动作。
//  - 对局中(playing)：房主 → 推当前房间立即生效（风格只读，后端会拒绝）；非房主 → 不发
//  - 底牌/封盘(waiting|finished|paused)：只改 localStorage，作用于将来新建房间
function syncAISettings() {
  if (!currentRoomId || !roomState) return; // 不在房里：纯本地偏好
  const isHost = roomState.hostId != null && Number(roomState.hostId) === Number(USER && USER.id);
  if (!isHost) return; // 非房主不打牌时也不改当前房间，只留本地偏好
  if (roomState.status === 'playing') {
    // L1-3（C）：托管风格开关随设置一起推（对局中也可改，后端立即生效）
    sendWS({ type: 'update_room_settings', roomId: currentRoomId, aiTier, aiEngine, aiStyle,
             aiStyleOnTimeout: localStorage.getItem('aiStyleOnTimeout') === '1' });
  }
  // waiting/finished/paused：只改本地偏好，下次建房生效
}

window.MuseEngines = {
  list: AI_ENGINES,
  get: () => window.MuseEngines.list.find((e) => e.id === aiEngine) || window.MuseEngines.list[0],
  set: (id) => {
    aiEngine = window.MuseEngines.list.some((e) => e.id === id) ? id : DEFAULT_AI_ENGINE;
    localStorage.setItem('aiEngine', aiEngine);
    if (typeof renderAcctEngines === 'function') renderAcctEngines();
    renderCreateConfigHint();
    syncAISettings();
  },
};

// account-ui.js 的最终兜底：本文件没执行完也不回落到任何字面量
window.MuseStyleDefault = BOOT_DEFAULT_STYLE;

window.MuseStyles = {
  list: AI_STYLES,
  get: () => AI_STYLES.find((s) => s.id === aiStyle) || AI_STYLES[0],
  // 当前生效的「服务端默认风格」（首屏未收到房间快照时是 BOOT_DEFAULT_STYLE）
  getDefault: () => aiStyleServerDefault,
  // 供 account-ui.js 在 app.js 尚未执行完（极端加载顺序）时兜底读取
  bootDefault: () => BOOT_DEFAULT_STYLE,
  set: (id) => {
    aiStyle = isStyleId(id) ? id : aiStyleServerDefault;
    localStorage.setItem('aiStyle', aiStyle);
    if (typeof renderAcctStyles === 'function') renderAcctStyles();
    renderCreateConfigHint();
    syncAISettings();
  },
};

// 供账户菜单里的「游戏设置」读写（account-ui.js 调用）
window.MuseTiers = {
  list: AI_TIERS,
  get: () => AI_TIERS.find((t) => t.id === aiTier) || AI_TIERS[3],
  set: (id) => {
    const n = Math.max(1, Math.min(5, Number(id) || 4));
    aiTier = n;
    localStorage.setItem('aiTier', String(n));
    if (typeof renderTierPicker === 'function') renderTierPicker();
    syncAISettings();
  },
};

function renderTierPicker() {
  const row = $('#tier-row');
  if (!row) return;
  row.innerHTML = AI_TIERS.map(
    (t) => `<button class="tier-btn${t.id === aiTier ? ' on' : ''}" data-tier="${t.id}">${t.name}</button>`
  ).join('');
  const cur = AI_TIERS.find((t) => t.id === aiTier) || AI_TIERS[1];
  $('#tier-cur').textContent = `${cur.name} · ${cur.desc}`;
  row.querySelectorAll('.tier-btn').forEach((b) => {
    b.onclick = () => {
      aiTier = Number(b.dataset.tier);
      localStorage.setItem('aiTier', String(aiTier));
      renderTierPicker();
      renderCreateConfigHint();
    };
  });
}

$('#btn-create').onclick = () => {
  if (watchingRoomId) exitWatch();
  sendWS({ type: 'create_room', level: '2', aiTier, aiEngine, aiStyle,
           aiStyleOnTimeout: localStorage.getItem('aiStyleOnTimeout') === '1' });
};

$('#btn-dissolve').onclick = async () => {
  if (!currentRoomId) return;
  if (!await uiConfirm('解散后房间消失、本场进度不保留。确定解散？', { title: '解散房间' })) return;
  sendWS({ type: 'dissolve_room', roomId: currentRoomId });
};

$('#btn-suspend').onclick = async () => {
  if (!currentRoomId) return;
  const between = roomState && roomState.status === 'finished';
  const msg = between
    ? '封盘后本场进度会保存（打几、第几局都在），随时回来接着打。确定封盘？'
    : '封盘后本局暂停，AI 也会停下，随时可以恢复继续。确定封盘？';
  if (!await uiConfirm(msg, { title: '封盘收工' })) return;
  sendWS({ type: 'suspend_room', roomId: currentRoomId });
};

$('#btn-resume').onclick = () => {
  if (!currentRoomId) return;
  sendWS({ type: 'resume_room', roomId: currentRoomId });
};

// 大厅同步时间戳：进入大厅即显示「等待同步」，WS 广播 (renderRooms) 或手动刷新都更新。
function stampLobbyUpdated() {
  const stamp = $('#lobby-updated');
  if (!stamp) return;
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  stamp.textContent = `已同步 · ${hh}:${mm}:${ss}`;
}

$('#btn-refresh').onclick = () => {
  // 房间列表本就靠服务端广播自动同步；这里做「手动兜底 + 全量重拉」并给出明确反馈，
  // 让三个页签（房间/排行榜/我的战绩）一次性对齐到最新，避免点了像没反应。
  const btn = $('#btn-refresh');
  if (btn.disabled) return;
  btn.disabled = true;
  btn.classList.add('refreshing'); // 悬浮圈：转圈替代「刷新中…」文案，保持 ↻ 可读
  sendWS({ type: 'list_rooms' });
  loadRankings();
  loadMyMatches();
  loadSessions();
  stampLobbyUpdated();
  toast('已刷新房间、排行榜和战绩');
  setTimeout(() => {
    if (btn.isConnected) {
      btn.disabled = false;
      btn.classList.remove('refreshing');
    }
  }, 700);
};

// 结束态：牌桌上的「下一局」按钮（关掉战果面板后仍可继续）
function requestNextGame(btn) {
  const rid = roomState?.id || currentRoomId;
  if (!rid) return toast('房间信息丢失，请重进');
  if (actionBusy()) return toast('上一手还在处理中，稍等…', 1500);
  const passed = !!roomState?.passed;
  const seq = beginAction('next', {
    btn, loadingText: '正在发牌…',
    retryText: passed ? '重试：再来一场' : '重试：开始下一局',
  });
  sendAction({ type: passed ? 'restart_match' : 'next_game', roomId: rid }, seq);
}
$('#btn-next').onclick = () => requestNextGame($('#btn-next'));

// 房间卡片的「建桌」相对时间：兼容秒级 / 毫秒级 epoch
function formatRoomAge(createdAt) {
  let ms = Number(createdAt);
  if (!Number.isFinite(ms)) return '未知';
  if (ms < 1e12) ms *= 1000; // 秒级 epoch 补成毫秒
  const diff = Math.max(0, Date.now() - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚建桌';
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  return `${Math.floor(hour / 24)} 天前`;
}

// 3B-B2：按服务端 my_active_room 回执渲染「继续上次对局」横幅。
// 只在大厅显示、显式点击才 join（不偷偷跳转）；paused 房设 pendingResumeRoomId，
// 复用既有「收到该房 room 回执且 status=paused 再发 resume_room」机制避免竞态。
function renderResumeBanner(room) {
  const el = $('#resume-banner');
  if (!el) return;
  if (!room || !room.id) { el.style.display = 'none'; el.innerHTML = ''; return; }
  const statusText = room.paused ? '已封盘 · 点此继续' :
    room.status === 'finished' ? '等下一局 · 点此回到牌桌' : '进行中 · 点此续上';
  const sub = `第 ${room.roundNo ?? '?'} 局 · 打${room.level ?? '?'}${room.pausedAt ? ' · ' + formatRoomAge(room.pausedAt) + '封盘' : ''}`;
  el.innerHTML = `<div class="rb-info"><div class="rb-title">🃏 继续上次的对局</div>` +
    `<div class="rb-meta">${statusText} · ${sub}</div></div>` +
    `<button type="button" id="btn-resume-active">继续</button>`;
  el.style.display = '';
  const btn = el.querySelector('#btn-resume-active');
  if (btn) btn.onclick = () => {
    const rid = room.id;
    if (room.paused) pendingResumeRoomId = rid;   // 回执驱动解封
    currentRoomId = rid;
    leftRoom = false;
    saveRoomMem(rid);
    sendWS({ type: 'join_room', roomId: rid });
  };
}

function renderRooms(rooms) {
  stampLobbyUpdated(); // WS 广播更新房间列表时也刷新时间戳
  const el = $('#room-list');
  if (!rooms.length) {
    el.innerHTML =
      '<div class="room-empty">' +
        '<div class="room-empty-icon">🃏</div>' +
        '<div class="room-empty-title">还没有房间，开一桌吧</div>' +
        '<div class="room-empty-desc">AI 陪练随时开局，不需要等人</div>' +
        '<button id="btn-empty-create" class="primary">创建第一桌</button>' +
      '</div>';
    const emptyCreate = $('#btn-empty-create');
    if (emptyCreate) emptyCreate.onclick = () => $('#btn-create').click();
    return;
  }
  // 房间分组排序意图：先推「别人建的、还能进的桌」，再是「我参与的桌」，最后是「其他」。
  // roomGroup: 0=可加入（别人建的 waiting 且未满），1=我参与，2=其他（对局中/封盘/已满/等下一局）。
  const roomGroup = (r) => {
    if (!r.mine && r.status === 'waiting' && !r.full) return 0;
    if (r.mine) return 1;
    return 2;
  };
  // createdAt 兼容秒/毫秒级 epoch，统一归一到毫秒再比较
  const createdMs = (r) => {
    const n = Number(r.createdAt);
    return Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : 0;
  };
  // 我参与的桌内部优先级：需恢复牌局 > 等下一局 > 其余
  const mineRank = (r) => (r.canResume ? 2 : r.status === 'finished' ? 1 : 0);
  const sorted = [...rooms].sort((a, b) => {
    const ga = roomGroup(a), gb = roomGroup(b);
    if (ga !== gb) return ga - gb; // 先按分组排
    if (ga === 0) {
      // 可加入：快满的优先（players 降序），人数相同则早建的在前（createdAt 升序）
      if (a.players !== b.players) return b.players - a.players;
      return createdMs(a) - createdMs(b);
    }
    if (ga === 1) {
      // 我参与：恢复牌局/等下一局优先，同级按建桌时间降序（最近建的在前）
      if (mineRank(a) !== mineRank(b)) return mineRank(b) - mineRank(a);
      return createdMs(b) - createdMs(a);
    }
    // 其他：按人数降序
    return b.players - a.players;
  });
  const seatName = ['东', '南', '西', '北'];
  const seatPos = ['top', 'right', 'bottom', 'left']; // 与牌桌四座位同向，迷你桌顺时针落座
  // F: 主区 = 可加入 + 我参与（组 0/1）；折叠区 = 对局中/封盘/已满/别人等下一局（组 2）
  const active = sorted.filter((r) => roomGroup(r) !== 2);
  const inactive = sorted.filter((r) => roomGroup(r) === 2);
  // 单张房间卡片 HTML：主区与折叠区共用，避免重复生成逻辑
  const roomCardHtml = (r) => {
        const statusText = r.paused ? '已封盘' : r.status === 'playing' ? '进行中'
          : r.status === 'finished' ? '一局结束 · 等下一局' : '等待中 · 可加入';
        const mineTag = r.mine
          ? `<span class="room-mine">我参与 · ${seatName[r.mySeat] || ''}${r.mySeat === 0 ? '(房主)' : ''}</span>`
          : '';
        // 按钮状态：能进的才可点，进不去的直接说明原因，不再让人白点一次。
        // 参观优先：进行中且有人在座的别人的桌，给「参观」入口（不写房间记忆）。
        // 双重判断：优先用服务端 watchable 标记；老路径漏字段时按原始字段兜底，
        // 不能再出现「新开浏览器只看到灰的对局中」。
        const canWatch = r.watchable === true
          || (r.status === 'playing' && r.humans > 0 && r.mine === false);
        let btnText, btnAttr = '', btnData = '';
        if (canWatch && !r.mine) { btnText = '参观'; btnData = ` data-watch="${r.id}"`; }
        else if (r.canResume) btnText = '恢复牌局';
        else if (r.mine) btnText = '回到牌桌';
        else if (r.paused) { btnText = '已封盘'; btnAttr = ' disabled'; }
        else if (r.status === 'playing') { btnText = '对局中'; btnAttr = ' disabled'; }
        else if (r.status === 'finished') { btnText = '等下一局'; btnAttr = ' disabled'; }
        else if (r.full) { btnText = '已满'; btnAttr = ' disabled'; }
        else btnText = '加入';
        // 满员时在标题旁给个提示，和按钮状态对应
        const fullTag = r.full && !r.mine ? '<span class="room-full">满</span>' : '';
        const tierName = AI_TIERS.find((t) => t.id === r.aiTier)?.name || '未知';
        const engineName = window.MuseEngines.list.find((e) => e.id === r.aiEngine)?.name || r.aiEngine || DEFAULT_AI_ENGINE;
        const aiCount = r.players - r.humans;
        // 贵酱令四款产品徽标：服务端按房间编号派生 themeName（元/亨/利/贞）
        const skuTag = r.themeName ? `<span class="room-sku">${esc(r.themeName)}</span>` : '';
        // B+ 牌桌质感：迷你桌四个座位按「真人在前、AI 在后、空座垫底」排布，
        // 我参与的桌把我的座位高亮出来；大厅广播无逐座头像，故只表达在座/AI/空座，不虚构昵称。
        // 若参与，先按我的座位号旋转四座，让「我」固定落在桌子的下方（与真实牌桌视角一致）。
        const seatTypes = [];
        for (let i = 0; i < r.players; i++) seatTypes.push(i < r.humans ? 'human' : 'ai');
        while (seatTypes.length < 4) seatTypes.push('empty');
        if (r.mine && Number.isInteger(r.mySeat) && r.mySeat >= 0 && r.mySeat < 4) {
          const rot = [];
          for (let k = 1; k <= 4; k++) rot.push(seatTypes[(r.mySeat + k) % 4]);
          rot[3] = 'me';
          seatTypes.splice(0, 4, ...rot);
        }
        const tableDots = seatTypes.map((kind, i) =>
          `<span class="rt-seat ${kind} pos-${seatPos[i]}" title="${kind === 'me' ? '我' : kind === 'human' ? '真人' : kind === 'ai' ? 'AI' : '空位'}"></span>`).join('');
        const statusClass = r.paused ? 'paused' : r.status === 'playing' ? 'playing'
          : r.status === 'finished' ? 'finished' : 'waiting';
        return `
    <div class="room-item${r.mine ? ' mine' : ''} status-${statusClass}">
      <div class="room-table" aria-hidden="true">
        <div class="rt-felt">${tableDots}<span class="rt-mark">掼</span></div>
      </div>
      <div class="info">
        <div class="title">${skuTag}房间 ${r.id.replace('room_', '')} · 打 ${r.level} · <span class="room-tier">${tierName}</span><span class="room-engine">${engineName}</span>${mineTag}${fullTag}</div>
        <div class="meta"><span class="room-status-pill">${statusText}</span> · ${r.players}/4 人（真人 ${r.humans} · AI ${aiCount}）· 建桌 ${formatRoomAge(r.createdAt)}</div>
      </div>
      <button${btnData || ` data-join="${r.id}"${r.canResume ? ' data-resume="1"' : ''}`}${btnAttr}>${btnText}</button>
    </div>`;
  };
  // F: 主区始终显示；主区为空但有折叠桌时给一句轻提示
  const onlyInactive = active.length === 0 && inactive.length > 0
    ? '<div class="room-only-inactive">当前没有可加入的桌，下面这些还在进行中</div>' : '';
  const toggleBtn = inactive.length
    ? `<button id="btn-toggle-inactive" class="room-toggle">还有 ${inactive.length} 桌不可加入 ▾</button>` : '';
  const inactiveBox = inactive.length
    ? `<div id="inactive-rooms" class="room-list inactive-rooms" hidden>${inactive.map(roomCardHtml).join('')}</div>` : '';
  el.innerHTML = onlyInactive + active.map(roomCardHtml).join('') + toggleBtn + inactiveBox;
  // F: 折叠控件切换显隐与文案；renderRooms 重渲染后默认恢复隐藏
  const toggle = $('#btn-toggle-inactive');
  if (toggle) {
    toggle.onclick = () => {
      const box = $('#inactive-rooms');
      if (!box) return;
      const hidden = box.hasAttribute('hidden');
      if (hidden) box.removeAttribute('hidden'); else box.setAttribute('hidden', '');
      toggle.textContent = hidden
        ? `收起不可加入的桌 ▴` : `还有 ${inactive.length} 桌不可加入 ▾`;
    };
  }
  el.querySelectorAll('[data-join]:not([disabled])').forEach((b) => {
    b.onclick = () => {
      // 参观中改进房：先退订，否则 is-watching 会挂在牌桌上、旧房间广播还会被路由到参观视图。
      if (watchingRoomId) exitWatch();
      // 每次点击进房都重置待解封标记：上一个是「恢复牌局」但没等到回执、
      // 用户改点别的房间时，旧标记绝不能打到新房间上。
      pendingResumeRoomId = null;
      currentRoomId = b.dataset.join;
      leftRoom = false;
      saveRoomMem(currentRoomId);
      sendWS({ type: 'join_room', roomId: currentRoomId });
      // 「恢复牌局」：**不能**紧接着就发 resume_room。
      // 两条消息几乎同时出门，服务端处理顺序不保证；若 resume_room 先到，
      // 房间还没把这个人接进来（或 currentRoomId 尚未被 room_created 覆写），
      // 就会解封到错误目标 / 报「你不在这个房间」。2026-12-07 用户实测画面混乱即此路径。
      // 改为：先登记「待恢复房间」，等收到该房间的 room 状态回执再发解封。
      if (b.dataset.resume === '1') pendingResumeRoomId = currentRoomId;
    };
  });
  // 参观入口：清掉房客语义但不写房间记忆（刷新后不该自动重连进别人的牌桌）。
  el.querySelectorAll('[data-watch]:not([disabled])').forEach((b) => {
    b.onclick = () => {
      const roomId = b.dataset.watch;
      // 参观中又点另一桌：先退掉旧的，避免同时订阅多桌（前端只显示一份）。
      if (watchingRoomId && watchingRoomId !== roomId) exitWatch();
      pendingResumeRoomId = null;
      currentRoomId = null;
      watchingRoomId = roomId;
      watchShownRoom = null;
      leftRoom = true;   // 参观期间不接收普通房间广播的接管
      sendWS({ type: 'watch_room', roomId });
      toast('正在进入参观…');
    };
  });
}

function loadRankings() {
  api('/api/rankings?game=guandan')
    .then((d) => {
      const el = $('#rank-list');
      if (!d.rankings.length) return (el.innerHTML = '<div class="empty">还没有战绩</div>');
      const medal = ['🥇', '🥈', '🥉'];
      el.innerHTML = d.rankings
        .map(
          (r, i) => `
        <div class="rank-item">
          <span class="idx ${i === 0 ? 'top1' : ''}">${medal[i] || i + 1}</span>
          <span class="nm">${esc(r.nickname)}</span>
          <span class="wins">${r.wins}胜${r.losses}负</span>
          <span class="sc">${r.score}</span>
        </div>`
        )
        .join('');
    })
    .catch(() => {});
}

$$('.panel')[0];
$$('.tab').forEach((t) => {
  if (!t.dataset.panel) return;
  t.onclick = () => {
    $$('.tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
    $$('.panel').forEach((p) => p.classList.remove('active'));
    $(`#panel-${t.dataset.panel}`).classList.add('active');
    // 切入排行榜/战绩时每次重新拉取，保证看到最新数据；房间 tab 无额外加载。
    if (t.dataset.panel === 'rankings') loadRankings();
    if (t.dataset.panel === 'matches') { loadMyMatches(); loadSessions(); }
  };
});

// 对局时间是 UTC（ISO 带 Z，或数据库 datetime 的空格分隔无时区标记）。
// app.js 先于 account-ui.js 加载，且 fmtDeviceTime 补 Z 会令带 Z 的 ISO 解析失败，
// 这里在 app.js 内用与它等价的逻辑（含相对时间）自行转换。
function fmtMatchTime(s) {
  if (!s) return '';
  const x = String(s).trim();
  // 带 Z / 偏移量的 ISO 按自身标记解析；无标记（DB 空格格式等）补 Z 按 UTC 解析。
  const t = /[zZ+-]\d\d:?\d\d$|[zZ]$/.test(x)
    ? Date.parse(x)
    : Date.parse(x.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(t)) return String(s);
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  const abs = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  const diff = Date.now() - t;
  let rel = '';
  if (diff >= 0) {
    if (diff < 60e3) rel = '刚刚';
    else if (diff < 3600e3) rel = `${Math.floor(diff / 60e3)} 分钟前`;
    else if (diff < 86400e3) rel = `${Math.floor(diff / 3600e3)} 小时前`;
    else if (diff < 7 * 86400e3) rel = `${Math.floor(diff / 86400e3)} 天前`;
  }
  return rel ? `${abs}（${rel}）` : abs;
}

function loadMyMatches() {
  api('/api/matches')
    .then((d) => {
      const el = $('#match-list');
      if (!d.matches.length) return (el.innerHTML = '<div class="empty">还没有对局记录</div>');
      el.innerHTML = d.matches
        .map((m) => {
          const rank = m.finish_rank;
          const ongoing = !m.ended_at;
          const res = ongoing ? '进行中'
            : rank === 1 ? '头游' : rank === 2 ? '二游' : rank === 3 ? '三游' : '末游';
          const d = m.delta ?? 0;
          const dTxt = ongoing ? '' : d > 0 ? `+${d}` : `${d}`;
          const dCls = ongoing ? '' : d > 0 ? 'plus' : d < 0 ? 'minus' : '';
          return `<div class="match-item" data-mid="${m.id}">
            <div class="grow">
              <div>第 ${m.id} 局 · ${res}</div>
              <div class="sub">${fmtMatchTime(m.started_at)}</div>
            </div>
            ${dTxt ? `<span class="mdelta ${dCls}">${dTxt}</span>` : ''}
            <span style="color:var(--gold);font-size:13px">复盘 ›</span>
          </div>`;
        })
        .join('');
      el.querySelectorAll('[data-mid]').forEach((n) => {
        n.onclick = () => openReplay(n.dataset.mid);
      });
    })
    .catch(() => {});
}

// 场次列表（整场：从 2 打到过 A）——回溯入口：点开看这一场每局明细
function loadSessions() {
  api('/api/sessions')
    .then((d) => {
      const el = $('#session-list');
      if (!el) return;
      if (!d.sessions.length) return (el.innerHTML = '<div class="empty">还没有场次记录</div>');
      el.innerHTML = d.sessions
        .map((s) => {
          const my = s.myScore;
          const chip = my === null || my === undefined ? '' : `${my >= 0 ? '+' : ''}${my} 分`;
          return `<div class="match-item session-item" data-sid="${s.id}">
            <div class="grow">
              <div>第 ${s.id} 场 · ${s.rounds} 局${s.passed ? ' · 已通关' : ''}</div>
              <div class="sub">${fmtMatchTime(s.startedAt)}</div>
            </div>
            ${chip ? `<span class="mdelta ${my > 0 ? 'plus' : my < 0 ? 'minus' : ''}">${chip}</span>` : ''}
            <span style="color:var(--gold);font-size:13px">明细 ›</span>
          </div>`;
        })
        .join('');
      el.querySelectorAll('[data-sid]').forEach((n) => {
        n.onclick = () => toggleSessionDetail(n.dataset.sid, n);
      });
    })
    .catch(() => {});
}

// 展开某一场的每局明细（再点收起）
function toggleSessionDetail(sid, node) {
  const next = node.nextElementSibling;
  if (next && next.classList.contains('session-detail')) return next.remove();
  api(`/api/sessions/${sid}`)
    .then((d) => {
      const rows = (d.rounds || [])
        .map((r) => {
          const rk = r.finishRank;
          const nm = rk === 1 ? '头游' : rk === 2 ? '二游' : rk === 3 ? '三游' : '末游';
          const dv = r.delta ?? 0;
          return `<div class="session-round">
            <span>第 ${r.roundNo} 局 · ${nm}</span>
            <span class="mdelta ${dv > 0 ? 'plus' : dv < 0 ? 'minus' : ''}">${dv >= 0 ? '+' : ''}${dv} 分</span>
          </div>`;
        })
        .join('');
      const box = document.createElement('div');
      box.className = 'session-detail';
      box.innerHTML = rows || '<div class="empty">暂无明细</div>';
      node.after(box);
    })
    .catch(() => toast('场次明细加载失败'));
}

/* ---------- 牌桌 ---------- */
// 牌桌采用「我的视角」：座位以我为基准重排，提示里的称呼也要跟上，
// 不能再露出「东/南/西/北」这种桌面上看不到的方位（进贡/还贡专属）。
// 统一短名：牌桌上的玩家名最多显示 5 个字，超出的截掉并加省略号。
// 收口到一处，名牌/待压提示/结算/积分明细显示一致，不会出现有的长有的短。
function shortName(name, max = 5) {
  const s = String(name ?? '');
  const chars = [...s];
  return chars.length > max ? chars.slice(0, max).join('') + '…' : s;
}

function relSeatName(seat) {
  const me = roomState && roomState.mySeat;
  // 参观者没有座位（mySeat=-1），退回绝对方位，别让进贡提示里的名字变空白。
  if (!(me >= 0) || seat == null) {
    return seat == null ? '' : (['东', '南', '西', '北'][Number(seat)] || '');
  }
  const rel = (Number(seat) - Number(me) + 4) % 4;
  return ['我', '下家', '对家', '上家'][rel] || '';
}

// 统一控制底部按钮区，避免多处切换导致按钮丢失
// 进贡阶段：显示任务条，手牌照常可点选；返回 'tribute'/'return'（轮到我）或 null（等待）
function renderTribute(g) {
  const bar = $('#tribute-banner');
  if (!bar) return null;
  if (!g || g.phase !== 'tribute' || !g.tributeTask) {
    bar.style.display = 'none';
    return null;
  }
  const t = g.tributeTask;
  const mine = g.mySeat === t.from;
  bar.style.display = '';
  // 倒计时（服务端给绝对 deadline，避免重连后错乱）
  let cd = '';
  if (mine && g.tributeDeadline) {
    const sec = Math.max(0, Math.ceil((g.tributeDeadline - Date.now()) / 1000));
    cd = `${sec}s`;
    clearTimeout(_tributeCdTimer);
    _tributeCdTimer = setTimeout(() => renderTable(), 1000);  // 每秒重绘刷新数字
  }
  // 闪烁治理：正文没变就不重建（每秒的倒计时数字除外，它有独立节点）
  if (mine) {
    const give = t.kind === 'tribute';
    const to = relSeatName(t.to);
    const html = `<span class="tb-tag">${give ? '进贡' : '还贡'}</span>` +
      `<span>给<b>${to}</b>一张${give ? '牌（红桃级牌除外）' : '不大于 10 的牌（不含级牌与王）'}</span>`;
    if (bar.dataset.sig !== html) { bar.dataset.sig = html; bar.innerHTML = html + '<span class="tb-cd"></span>'; }
    const cdEl = bar.querySelector('.tb-cd');
    if (cdEl) cdEl.textContent = cd;
  } else {
    const from = relSeatName(t.from);
    const to = relSeatName(t.to);
    const html = `<span class="tb-tag wait">等待</span>` +
      `<span>${from}正在${t.kind === 'tribute' ? '进贡' : '还贡'}给${to}…</span>`;
    if (bar.dataset.sig !== html) { bar.dataset.sig = html; bar.innerHTML = html; }
  }
  return mine ? t.kind : null;
}

function setButtons(mode, opts = {}) {
  const start = $('#btn-start');
  const play = $('#btn-play');
  const pass = $('#btn-pass');
  const hint = $('#btn-hint');
  if (!start || !play || !pass || !hint) return;

  const next = $('#btn-next');

  // 每次进入任何模式都先复位文本，避免进贡阶段改过的「确定还贡」残留到出牌阶段。
  // Phase 1 块1：重绘只管按钮显示，绝不再碰 pending 锁——解锁只认操作队列的 4 条明确路径。
  // 若出牌在途（pendingAction.kind==='play'），保留「出牌中…」锁态，别被重绘覆盖回去。
  play.textContent = pendingAction?.kind === 'play' ? '出牌中…' : '出牌';
  resetPassArm();  // 重绘即撤销上一手残留的过牌确认态
  pass.textContent = '不要';
  if (next) { next.textContent = '下一局'; next.classList.remove('next-highlight'); }

  if (mode === 'tribute') {
    // 进贡：只留一个确认按钮，出牌/不要/提示全部收起
    start.style.display = 'none';
    play.style.display = '';
    pass.style.display = 'none';
    hint.style.display = 'none';
    if (next) next.style.display = 'none';
    play.disabled = false;
    play.textContent = opts.label || '确定进贡';
    return;
  }
  if (mode === 'watch') {
    // 参观中：出牌相关按钮一律隐藏（顶栏另由 CSS 隐藏），只看不操作。
    start.style.display = 'none';
    play.style.display = 'none';
    pass.style.display = 'none';
    hint.style.display = 'none';
    if (next) next.style.display = 'none';
    return;
  }
  if (mode === 'paused') {
    // 封盘中：出牌相关全部隐藏，避免点了没反应
    start.style.display = 'none';
    play.style.display = 'none';
    pass.style.display = 'none';
    hint.style.display = 'none';
    if (next) next.style.display = 'none';
    return;
  }
  if (mode === 'waiting') {
    start.style.display = '';
    start.disabled = false;
    play.style.display = 'none';
    pass.style.display = 'none';
    hint.style.display = 'none';
    if (next) next.style.display = 'none';
  } else if (mode === 'finished') {
    // 本局已结束：只留「下一局」，避免点了没反应的死按钮
    start.style.display = 'none';
    play.style.display = 'none';
    pass.style.display = 'none';
    hint.style.display = 'none';
    if (next) {
      next.style.display = '';
      next.disabled = false;
      const label = opts.label || '开始下一局';
      next.innerHTML = opts.nextHint
        ? `<span class="next-main">${esc(label)}</span><span class="next-hint">${esc(opts.nextHint)}</span>`
        : esc(label);
      next.classList.toggle('next-highlight', !!opts.highlight);
    }
  } else {
    // 对局中：出牌/不要/提示始终显示
    start.style.display = 'none';
    play.style.display = '';
    pass.style.display = '';
    hint.style.display = '';
    if (next) next.style.display = 'none';
    // 出牌在途时强制保持禁用（pending 锁优先于回合态），防止重绘期间连点重复提交。
    play.disabled = !opts.isMyTurn || pendingAction?.kind === 'play';
    // 领出回合「不要」可点但不能真发 pass（内核规定领出方不能过）：点了给明确提示，
    // 避免禁用按钮点了毫无反应、玩家误以为卡死（2026-12-13 实测反馈）。
    pass.disabled = !opts.isMyTurn;
    pass.textContent = opts.isMyTurn && !opts.hasLastPlay ? '轮到你领出' : '不要';
    hint.disabled = !opts.isMyTurn;
  }
}

// 进贡结算浮层：把最后一两条 tribute 记录用动画显示出来
let _tributeFxTimer = null;
function showTributeFx(log) {
  if (!Array.isArray(log) || !log.length) return;
  let box = document.querySelector('#tribute-fx');
  if (!box) {
    box = document.createElement('div');
    box.id = 'tribute-fx';
    box.className = 'tribute-fx';
    document.body.appendChild(box);
  }
  const anti = log.find((x) => x.type === 'anti_tribute');
  if (anti) {
    box.innerHTML = `<div class="fx-card">抗贡成功！<small>头游先出</small></div>`;
  } else {
    const last = log.slice(-2).map((x) => {
      const c = x.card ? `${x.card.rank}${x.card.suit}` : '';
      if (x.type === 'tribute') return `${relSeatName(x.from)} → ${relSeatName(x.to)} 进贡 ${c}`;
      return `${relSeatName(x.to)} 还贡 ${c}`;
    }).join('<br>');
    box.innerHTML = `<div class="fx-card">${last}</div>`;
  }
  box.classList.remove('show');
  void box.offsetWidth;  // 触发重排以重启动画
  box.classList.add('show');
  clearTimeout(_tributeFxTimer);
  _tributeFxTimer = setTimeout(() => { box.classList.remove('show'); }, 2600);
}

// 等待/换房时清空上一房间牌桌残影（2026-12-20）。
// 根因：waiting 分支早 return，跳过 renderTableBody，旧房间的出牌槽/级数/局数/战绩
// 仍留在 DOM 上，与新选座面板叠加成「打4/第3局/牌堆竖排」。这里统一清干净。
function clearTableResidue() {
  const clear = (sel) => {
    const el = $(sel);
    if (!el) return;
    el.innerHTML = '';
    el.dataset.sig = '';
  };
  ['#play-top', '#play-left-slot', '#play-right-slot', '#self-play-center',
   '#last-play', '#turn-countdown', '#analysis', '#tribute-banner', '#emote-panel'].forEach(clear);
  // 级数条 / 本场战绩 / 音效按钮：隐藏并清签名
  ['#lv-mine', '#lv-rival', '#score-strip', '#btn-sfx'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.style.display = 'none';
    el.dataset.sig = '';
  });
  // 顶栏局数交给 renderTableBody 重算；waiting 下先清空，避免显示旧房间局数
  const lv = $('#table-level');
  if (lv) lv.textContent = '';
  const sku = $('#table-sku');
  if (sku) sku.textContent = '';
  const st = $('#status-text');
  if (st) st.textContent = '';
}

function renderTable() {
  if (!roomState) return;
  showView('table');
  syncEmoteUI();   // 3C-1c：进房间显示表情入口

  // 解散按钮：仅房主可见，且对局中不显示（要先封盘）。
  // 必须放在各个 return 分支之前，否则等待/封盘状态下永远执行不到。
  const dbx = $('#btn-dissolve');
  if (dbx) {
    const isHost = Number(roomState.hostId) === Number(USER && USER.id);
    dbx.style.display = isHost && roomState.status !== 'playing' ? '' : 'none';
  }

  if (roomState.status === 'waiting') {
    $('#view-table')?.classList.remove('is-paused');
    clearTableResidue();   // 先清上一房间残影，再设状态（否则状态文字被一起清掉）
    setStatusText('等待开始');
    const anchor = $('#table-anchor');
    if (anchor) anchor.style.display = 'none';   // waiting 下整层牌桌锚点让位给独立选座面板
    $('#table-wrap')?.classList.add('waiting-mode');
    const occupied = roomState.seats.filter((s) => s.occupied).length;
    renderWaiting(occupied);
    setButtons('waiting');
    return;
  }
  $('#table-wrap')?.classList.remove('waiting-mode');
  const anchor = $('#table-anchor');
  if (anchor) anchor.style.display = '';
  const wp = $('#waiting-panel');
  if (wp) { wp.style.display = 'none'; wp.innerHTML = ''; }

  // ── 封盘：隐藏牌桌动态层（出牌/级数/手牌/按钮），只留遮罩上的「恢复牌局」
  // table-anchor / self-area 是 #view-table 的直接子元素，不在遮罩所在的
  // .table-wrap 层叠上下文内（z-index:2 > 遮罩的容器 z-index:1），会盖在遮罩之上
  // 透出内容干扰阅读；封盘时用 is-paused 统一隐藏，面板才是视觉主体。
  const mask = $('#paused-mask');
  const viewTable = $('#view-table');
  if (roomState.status === 'paused') {
    viewTable?.classList.add('is-paused');
    setStatusText('已封盘');
    const sb = $('#btn-suspend');
    if (sb) sb.style.display = 'none';
    if (mask) {
      mask.style.display = '';
      const sub = $('#paused-sub');
      if (sub) {
        const by = roomState.pausedBy ? `由 ${roomState.pausedBy} 封盘 · ` : '';
        const what = roomState.pausedFrom === 'finished' ? '本场已暂停' : '本局已暂停';
        sub.textContent = `${by}${what} · 打${roomState.level} · 本场第${roomState.roundNo}局 · 随时可以恢复`;
      }
    }
    // 底下的牌桌照常渲染，只是不可操作
    renderTableBody();
    setStatusText('已封盘');   // 必须在渲染之后，否则被覆盖
    setButtons('paused');
    return;
  }
  if (mask) mask.style.display = 'none';
  viewTable?.classList.remove('is-paused');
  const sb2 = $('#btn-suspend');
  // 局中和局间都能封盘：局间封盘保住的是整场进度（打几、第几局、下局进贡）
  if (sb2) {
    sb2.style.display =
      roomState.status === 'playing' || roomState.status === 'finished' ? '' : 'none';
    sb2.textContent = roomState.status === 'finished' ? '封盘收工' : '封盘';
  }

  renderTableBody();
}

// ── 参观牌桌：只读渲染，复用现有牌桌主体但不碰「我的房间」状态 ──
// 服务端只在 status==='playing' 时接受 watch_room，这里再兜一层，
// 防止迟到的状态（封盘/结束）把参观画面画成不可用的样子。
function renderWatchTable() {
  if (!watchShownRoom || watchShownRoom.status !== 'playing') {
    exitWatch('牌局已结束，返回大厅');
    return;
  }
  const g = watchShownRoom;
  showView('table');
  const view = $('#view-table');
  view?.classList.add('is-watching');
  view?.classList.remove('is-paused');          // 清掉可能残留的封盘遮罩态
  const mask = $('#paused-mask');
  if (mask) mask.style.display = 'none';

  // 临时借用 roomState 走现成的 renderTableBody（级数条/座位/待压/手牌统一布局）。
  // 强制 mySeat=-1、myHand=null：绝不亮任何人的手牌。
  const saved = roomState;
  roomState = { ...g, mySeat: -1, myHand: null };
  try {
    renderTableBody();
    // renderTableBody 按 mySeat=-1 只画了上/左/右三家，下方那家没画。
    // 参观视角四家一视同仁：把 0 号位补成和另外三家同款的圆形座位卡，
    // 放进 .seats 的下方格；房客专用的 .self-seat 横条则清空。
    renderWatchBottomSeat(g);
    setButtons('watch');
  } finally {
    roomState = saved;
  }

  // 顶栏状态：覆盖 renderTableBody 写的「等待他人」等语义
  setStatusText('参观中 · 不亮手牌');
  // 手牌区：renderMyHand([]) 会画空区，参观时给一句明确提示
  const myhand = $('#myhand');
  if (myhand) {
    myhand.dataset.sig = '';
    myhand.innerHTML = '<div class="myhand-hint">参观模式 · 手牌不公开</div>';
  }
  // 四向出牌槽：renderPlaySlots 对 mySeat=-1 会清空所有槽位，
  // 这里按座位绝对方向补画（0=下方我方位置、1=右、2=上、3=左），复用 orderedCards/miniCard。
  renderWatchPlays(g);
}

// 参观视角的下方玩家：和上/左/右同款圆形座位卡，塞进 .seats 的下方格。
// 房客专用的 .self-seat 横条在参观时不适用（样式和另外三家不一致）。
function renderWatchBottomSeat(g) {
  const box = document.querySelector('.seats');
  const self = $('#self-seat');
  if (self) { self.dataset.sig = ''; self.innerHTML = ''; }
  if (!box) return;
  const s = (g.seats || []).find((x) => x.seat === 0);
  if (!s) return;
  const html = seatBlock(s, g, 0, 'pos-bottom');
  let host = box.querySelector('.watch-bottom-seat');
  if (!host) {
    host = document.createElement('div');
    host.className = 'watch-bottom-seat';
    box.appendChild(host);
  }
  if (host.dataset.sig !== html) { host.dataset.sig = html; host.innerHTML = html; }
}

// 补画参观视角的四向出牌：用绝对座位号，不相对「我」（参观者没有座位）。
function renderWatchPlays(g) {
  const slots = { 2: '#play-top', 3: '#play-left-slot', 1: '#play-right-slot' };
  const paint = (el, html) => {
    if (!el) return;
    if (el.dataset.sig !== html) { el.dataset.sig = html; el.innerHTML = html; }
  };
  for (const [seat, id] of Object.entries(slots)) {
    const p = g.seatPlays?.[seat];
    let html = '';
    // 过牌不在各家面前重复显示，统一收敛到桌心过牌汇总行
    html = p && p.cards && p.cards.length ? orderedCards(p.cards).map(miniCard).join('') : '';
    paint($(id), html);
  }
  // 下方我方位置的出牌：renderSelfSeat 在 mySeat=-1 时清空了，这里补上
  const me = g.seatPlays?.[0];
  paint($('#self-play-center'), me && me.cards && me.cards.length ? orderedCards(me.cards).map(miniCard).join('') : '');
}

// 退出参观：退订 + 清状态 + 回大厅 + 刷新列表。
// 不调 clearRoomMem()：参观从未写过房间记忆，不能误清玩家自己的房间。
function exitWatch(msg) {
  const rid = watchingRoomId;
  if (rid) sendWS({ type: 'unwatch_room', roomId: rid });
  watchingRoomId = null;
  watchShownRoom = null;
  roomState = null;
  leftRoom = true;
  currentRoomId = null;
  $('#view-table')?.classList.remove('is-watching');
  $('#view-table')?.classList.remove('is-paused');
  // showView 有参观联动钩子：置 flag 让它直接切 DOM，不再递归调 exitWatch。
  _inWatchExit = true;
  try { showView('lobby'); } finally { _inWatchExit = false; }
  refreshSettingsUI();
  if (msg) toast(msg);
  sendWS({ type: 'list_rooms' });
}

// 参观模式的「退出参观」按钮：绑定一次，常驻（按钮默认隐藏由 CSS 控制）
$('#btn-watch-exit').onclick = () => exitWatch();

// 牌桌主体（封盘时也照常画，只是盖遮罩）
// 下一局打的级数属于哪一方：赢了的那一队升级，下一局就打它家的级
function ownerOfNext(g) {
  const myTeam = g && g.mySeat >= 0 ? Number(g.mySeat) % 2 : -1;
  if (myTeam < 0) return '';
  return Number(g.lastWinTeam) === myTeam ? '我方' : '对方';
}

// 双方级数徽章：左角＝我方、右角＝对方，与对家平齐；本局打的那方金色高亮
function renderLevelBar(g) {
  const mine = $('#lv-mine');
  const rival = $('#lv-rival');
  if (!mine || !rival) return;
  const tl = (g && g.teamLevels) || [];
  if (tl.length !== 2) { mine.style.display = 'none'; rival.style.display = 'none'; return; }
  mine.style.display = '';
  rival.style.display = '';

  const myTeam = g.mySeat >= 0 ? Number(g.mySeat) % 2 : -1;
  // 旁观者看不到「我方」，退回东西 / 南北的说法
  const mineName = myTeam >= 0 ? '我方' : '东西';
  const rivalName = myTeam >= 0 ? '对方' : '南北';
  const mineLv = myTeam >= 0 ? tl[myTeam] : tl[0];
  const rivalLv = myTeam >= 0 ? tl[1 - myTeam] : tl[1];
  const cur = String(g.level ?? '');
  const mark = (lv) => (String(lv) === cur ? ' act' : '');

  const mh = `<span class="lv-name">${mineName}</span><b>${mineLv}</b>`;
  const rh = `<b>${rivalLv}</b><span class="lv-name">${rivalName}</span>`;
  const mcls = 'lv-badge' + mark(mineLv);
  const rcls = 'lv-badge' + mark(rivalLv);
  // 闪烁治理：签名比对，没变不重写
  if (mine.dataset.sig !== mh) { mine.dataset.sig = mh; mine.innerHTML = mh; }
  if (rival.dataset.sig !== rh) { rival.dataset.sig = rh; rival.innerHTML = rh; }
  if (mine.dataset.cls !== mcls) { mine.dataset.cls = mcls; mine.className = mcls; }
  if (rival.dataset.cls !== rcls) { rival.dataset.cls = rcls; rival.className = rcls; }
}

// 右上角本场累计分：四人各一行（相对方位），全 0 时不显示。
// 数据源与结算弹窗同一份 room.matchScores（服务端按座位累加，每局结束更新）。
function renderScoreStrip(g) {
  const el = $('#score-strip');
  if (!el) return;
  const ms = (g && g.matchScores) || [];
  const vals = [0, 1, 2, 3].map((s) => Number(ms[s]) || 0);
  if (!vals.some((v) => v !== 0)) {
    if (el.dataset.sig !== 'hide') { el.dataset.sig = 'hide'; el.style.display = 'none'; }
    return;
  }
  const me = g.mySeat ?? -1;
  // 顺序：我 / 下家(rel1) / 对家(rel2) / 上家(rel3)；参观者退回绝对方位
  const order = me >= 0 ? [me, (me + 1) % 4, (me + 2) % 4, (me + 3) % 4] : [0, 1, 2, 3];
  const rows = order.map((seat) => {
    const name = relSeatName(seat) || ['东', '南', '西', '北'][seat];
    const v = Number(ms[seat]) || 0;
    const cls = v > 0 ? 'plus' : v < 0 ? 'minus' : '';
    const txt = v > 0 ? `+${v}` : String(v);
    return `<div class="ss-row">${esc(name)} <b class="${cls}">${txt}</b></div>`;
  }).join('');
  const html = `<div class="ss-title">本场战绩</div>${rows}`;
  if (el.dataset.sig !== html) { el.dataset.sig = html; el.innerHTML = html; el.style.display = ''; }
}

// ── Phase 1 块2：单一 view-model ─────────────────────────────────
// 纯函数：输入房间投影 room + 交互态 ui，产出牌桌展示所需的全部语义，零 DOM、零副作用。
// 目的：把「规则语义/状态判断」从渲染里抽出来收敛到一处；参观视图用同一函数、只是 room 换成
// {mySeat:-1,myHand:null} 的投影，不再临时篡改全局 roomState（旧反模式）。
// 挂 window.__tableVM 只为验证，不改变数据流。
function buildTableVM(room, ui = {}) {
  if (!room) return null;
  const mySeat = room.mySeat ?? -1;
  const isMyTurn = mySeat >= 0 && room.currentSeat === mySeat;
  const hasLastPlay = !!room.lastPlay;
  const lp = room.lastPlay || null;
  // 待压者：从 history 反推「针对当前 lastPlay 这手牌之后」的 pass。
  // 基准优先用 seq（服务端单调），label 相等仅作老数据兜底——不再把中文文案当主键。
  const history = Array.isArray(room.history) ? room.history : [];
  let passedSeats = [];
  if (lp) {
    let baseSeq = -1;
    for (let i = history.length - 1; i >= 0; i--) {
      const h = history[i];
      if (h.action !== 'play' || h.seat !== lp.seat) continue;
      if (typeof h.seq === 'number') { baseSeq = h.seq; break; }
      if (h.info?.label === lp.info?.label) { baseSeq = i; break; }
    }
    if (baseSeq >= 0) {
      const after = history.filter((h) => h.action === 'pass' && h.seat !== lp.seat &&
        typeof h.seq === 'number' && h.seq > baseSeq);
      passedSeats = [...new Set(after.map((h) => h.seat))];
    } else {
      passedSeats = Object.keys(room.seatPlays || {})
        .filter((s) => Number(s) !== lp.seat && room.seatPlays[s]?.passed).map(Number);
    }
  }
  const seats = room.seats || [];
  const nameOf = (s) => seats.find((x) => x.seat === s)?.name || '玩家';
  let statusText;
  if (room.status === 'finished') statusText = room.passed ? '本场结束' : '本局结束';
  else statusText = isMyTurn ? '轮到你出' : '等待他人';
  return {
    room, mySeat, isMyTurn, hasLastPlay, statusText,
    lastPlay: lp,
    lastPlayView: lp ? {
      seat: lp.seat,
      seatName: shortName(nameOf(lp.seat)),
      typeText: esc(lp.info?.label || '') + (Array.isArray(lp.cards) && lp.cards.length ? ` · ${lp.cards.length}张` : ''),
      passedNames: passedSeats.map((s) => shortName(nameOf(s))),
    } : null,
    buttons: {
      mode: room.status === 'finished' ? 'finished' : 'playing',
      isMyTurn, hasLastPlay,
    },
  };
}

function renderTableBody() {
  const g = roomState;
  // Phase 1 块2：单一 VM 作为牌桌语义源（纯函数产出，供子 render 只读消费）。
  const vm = buildTableVM(g, { selected, passArmed });
  window.__tableVM = vm;
  // 顶栏：只留局数，双方级数交给顶栏下方的级数条
  const tl = g.teamLevels || [];
  const lvText = g.roundNo ? `第${g.roundNo}局` : `打${g.level}`;
  $('#table-level').textContent = lvText;
  // 牌桌顶栏显示本桌对应的贵酱令产品（元/亨/利/贞），仅文字层、不遮牌面
  const skuEl = $('#table-sku');
  if (skuEl) skuEl.textContent = g.themeName ? ' · ' + g.themeName : '';
  renderLevelBar(g);
  renderScoreStrip(g);
  setStatusText(
    g.mySeat >= 0 && g.currentSeat === g.mySeat ? '轮到你出' : '等待他人'
  );

  // 座位：以「我」为基准重新排布
  renderSeats(g);
  renderSelfSeat(g);
  // 四向出牌槽：对家在上方、上家在左、下家在右，全部横排
  renderPlaySlots(g);

  // 桌面上的牌（Phase 1 块2：renderLastPlay 只读 VM）
  renderLastPlay(g.lastPlay, vm?.lastPlayView);
  renderMyHand(g.myHand || []);
  renderCardCounter();  // Phase 2：记牌器随手牌/历史刷新（只读 roomState，不改全局）

  // 进贡阶段优先于其它状态：手牌仍可点选，确认按钮提交进贡/还贡
  const tributeKind = renderTribute(g);
  if (tributeKind) {
    setStatusText(tributeKind === 'tribute' ? '轮到你进贡' : '轮到你还贡');
    setButtons('tribute', { label: tributeKind === 'tribute' ? '确定进贡' : '确定还贡' });
    return;
  }
  if (tributeKind === null && g.phase === 'tribute') {
    setButtons('tribute', { label: '等待进贡' });
    $('#btn-play').disabled = true;
    return;
  }

  if (roomState.status === 'finished') {
    const passed = !!g.passed;
    // 打 A 未过 A：重点提示「本局结束·继续打A」并说明过 A 条件，避免误以为该开下一场
    const atA = String(g.levelBefore ?? g.level) === 'A';
    if (passed) {
      setStatusText('本场结束', { end: true, hint: '已过 A' });
    } else if (atA) {
      setStatusText('本局结束', { end: true, hint: '继续打 A · 需头游且队友非末游过 A' });
    } else {
      setStatusText('本局结束');
    }
    setButtons('finished', {
      label: passed ? '开始下一场 · 从 2 打起' : `开始下一局 · 打${ownerOfNext(g)}${g.nextLevel || g.level}`,
      highlight: passed,
      nextHint: !passed && atA ? '过 A 需头游且队友非末游' : '',
    });
    return;
  }

  const isMyTurn = g.mySeat >= 0 && g.currentSeat === g.mySeat;
  setButtons('playing', { isMyTurn, hasLastPlay: !!g.lastPlay });

  // 非自己回合：清掉倒计时托管显示（服务端托管只在本人回合）
  if (!isMyTurn) stopTurnTimer();
  // 重连恢复：房间状态带了 turnDeadline 但前端还没起计时时，补一次
  if (isMyTurn && g.turnDeadline && !_turnDeadline) {
    const s = g.turnSuggestion || {};
    onTurnTimer({ deadline: g.turnDeadline, action: s.action || 'play', cards: s.cards || [] });
  }

  // 换手或牌面变化后自动收起分析，避免残留上一手建议
  if (!isMyTurn) closeAnalysis();
  else if (_lastAnalyzedHand && _lastAnalyzedHand !== g.myHand?.length) closeAnalysis();
  _lastAnalyzedHand = g.myHand?.length ?? null;

  // 轮次推进：换了一个出牌回合（自己或别人出了牌）就清掉旧选中，
  // 不能把上一轮托管模拟选中的牌留到这一轮（用户明确要求）
  const turnKey = g.roundNo + ':' + g.history?.length;
  if (_lastTurnKey !== turnKey) {
    _lastTurnKey = turnKey;
    _lastPlayable = [];  // Phase 2：换手即丢弃上一手权威牌型/建议，避免预览串手
    _lastSuggestion = [];
    resetPassArm();  // 换手即撤销过牌确认态（与改选、托管一致）
    // 出牌往返结算：轮次真正推进了，说明这次出牌已经被服务端接受并广播回来。
    if (playRttStart) {
      connStat.playRtts.push(Date.now() - playRttStart);
      if (connStat.playRtts.length > 30) connStat.playRtts.shift();
      playRttStart = 0;
    }
    if (selected.size || _badSelection) clearSelection();
    // Phase 2 修复：进入自己的回合即静默拉一次权威 playable，供实时预览使用。
    // 放在换手分支内保证每手只请求一次，避免每次 room 广播都发。
    if (isMyTurn && ws && ws.readyState === 1) {
      _silentAnalysis = true;
      sendWS({ type: 'analysis', roomId: roomState.id });
    }
  }
}

function closeAnalysis() {
  if (_analysisShown) {
    $('#analysis').style.display = 'none';
    _analysisShown = false;
  }
}

// 四向出牌槽：三家出的牌按相对方位摆到桌心四周，横排不竖堆。
// 我自己的出牌由 renderSelfSeat() 放进 #self-play-center（桌心下方）。
function renderPlaySlots(g) {
  const me = g.mySeat ?? -1;
  if (me < 0) {
    for (const id of ['#play-top', '#play-left-slot', '#play-right-slot']) {
      const el = $(id); if (el) { el.dataset.sig = ''; el.innerHTML = ''; el.classList.remove('is-source'); }
    }
    return;
  }
  const relOf = (seat) => (Number(seat) - me + 4) % 4;
  // 左右槽嵌在级数徽章两侧；上家(rel3)在左、下家(rel1)在右
  const slots = { 2: '#play-top', 3: '#play-left-slot', 1: '#play-right-slot' };
  for (const [rel, id] of Object.entries(slots)) {
    const el = $(id);
    if (!el) continue;
    const seat = (g.seats || []).find((s) => relOf(s.seat) === Number(rel))?.seat;
    const p = seat != null ? g.seatPlays?.[seat] : null;
    // 终局摊牌也亮到桌心：用 revealedHands 代替最后的出牌
    const reveal = seat != null ? g.revealedHands?.[seat] : null;
    let html = '';
    if (reveal && reveal.length) {
      html = `<span class="reveal-tag">摊牌</span>` + orderedCards(reveal).map(miniCard).join('');
    } else if (p && p.cards && p.cards.length) {
      html = orderedCards(p.cards).map(miniCard).join('');
    }
    // 过牌统一收敛到桌心本墩汇总，各家面前不再单独显示「不要」
    if (el.dataset.sig !== html) {
      el.dataset.sig = html; el.innerHTML = html;
      // 阶段二B：新牌落下时加微动效 class（只对新出牌、非摊牌/空槽触发，classic 主题无样式）。
      if (isJJ() && html && !html.includes('reveal-tag')) {
        el.classList.remove('fresh'); void el.offsetWidth; el.classList.add('fresh');
        clearTimeout(el._freshT); el._freshT = setTimeout(() => el.classList.remove('fresh'), 320);
      }
    }
    el.classList.toggle('finished', !!p && !!g.finishRank?.[seat] && !!html);
    el.classList.toggle('reveal', !!(reveal && reveal.length));
    // 待压来源槽：当前 lastPlay 是谁出的，就在他面前那个槽加金边角标，
    // 与桌心三行叙事呼应，玩家一眼定位「要压谁的牌」。不用新节点，只加修饰类；
    // 摊牌(finished/reveal) 与空槽不加，避免误导。
    const isSource = seat != null && g.lastPlay && seat === g.lastPlay.seat && !!(p && p.cards && p.cards.length) && !(reveal && reveal.length);
    el.classList.toggle('is-source', !!isSource);
  }
}

// 闪烁根治（2026-12-18）：三家座位改为「骨架建一次 + 局部更新」。
// 旧实现每次出牌因 cardCount 变化而整块 innerHTML 重写，头像节点被销毁重建 → 肉眼可见跳动。
// 现在头像/名牌节点只在座位身份变化时重建；出牌只改 .pcount 文字与 class，DOM 节点不动。
function renderSeats(g) {
  const box = document.querySelector('.seats');
  if (!box || !Array.isArray(g?.seats)) return;   // 轻量 room（如 my_active_room）无 seats，跳过
  const me = g.mySeat;
  const relOf = (seat) => (me >= 0 ? ((seat - me + 4) % 4) : seat);

  // 四方牌桌：上＝对面(2)，左＝上家(3)，右＝下家(1)，下＝我（由 self-seat 渲染）
  // 逆时针出牌：我(下) → 右 → 上 → 左 → 我
  const POS = { 3: 'pos-left', 2: 'pos-top', 1: 'pos-right' };
  const ORDER = [3, 2, 1];

  // 骨架身份签名：三家座位的「谁坐在哪个相对位」+ 我的基准座位。
  // 只在换座/换局时才重建骨架；普通出牌（仅张数/名次/轮次变化）不重建。
  const seated = ORDER.map((rel) => {
    const s = g.seats.find((x) => relOf(x.seat) === rel);
    return s ? `${s.seat}:${s.name || ''}:${!!s.isAI}:${s.avatar || ''}` : '_';
  }).join('|');
  const key = `${me}#${seated}`;
  if (box.dataset.seatKey !== key) {
    box.dataset.seatKey = key;
    box.innerHTML = ORDER.map((rel) =>
      `<div class="seat ${POS[rel]}" data-rel="${rel}">
         <div class="avatar"></div>
         <div class="pname"></div>
         <div class="pcount"></div>
       </div>`).join('');
    // 骨架重建后清空内容签名，强制下面首帧全量填充
    box.querySelectorAll('.seat').forEach((el) => { el.dataset.bodySig = ''; });
  }

  for (const rel of ORDER) {
    const el = box.querySelector(`.seat[data-rel="${rel}"]`);
    if (!el) continue;
    const s = g.seats.find((x) => relOf(x.seat) === rel);
    if (!s) {
      el.className = `seat ${POS[rel]} empty`;
      if (el.dataset.bodySig !== 'empty') { el.dataset.bodySig = 'empty'; el.innerHTML = ''; }
      continue;
    }

    const rawRank = g.finishRank?.[s.seat];
    const rank = rawRank ? Number(rawRank) : 0;
    const avatarHtml = seatAvatarHtml(s, rank);
    const pnameHtml = esc(shortName(s.name || '空位')) + (rel === 2 ? ' 队友' : '');
    const sub = seatCountHtml(g, s, rank);
    const active = g.currentSeat === s.seat;
    const isPartner = rel === 2;
    const offline = !!(s.occupied && !s.isAI && s.connected === false);
    const cls = ['seat', POS[rel], isPartner ? 'partner' : '', rank ? 'done' : '', offline ? 'offline' : '', active ? 'active' : '']
      .filter(Boolean).join(' ');

    // 只更新真正会变的部分；头像/名牌内容没变就不碰节点。
    const av = el.querySelector('.avatar');
    const avSig = avatarHtml;
    if (av.dataset.sig !== avSig) { av.dataset.sig = avSig; av.innerHTML = avatarHtml; }
    const nm = el.querySelector('.pname');
    if (nm && nm.dataset.sig !== pnameHtml) { nm.dataset.sig = pnameHtml; nm.innerHTML = pnameHtml; }
    const pc = el.querySelector('.pcount');
    if (pc && pc.dataset.sig !== sub) { pc.dataset.sig = sub; pc.innerHTML = sub; }
    if (el.className !== cls) el.className = cls;
    el.dataset.seat = s.seat;

    // 房主管理：非对局态且目标是真人（非我）时，座位上挂「请离 / 转让」小按钮。
    const canManage = !!g.hostControls && !s.isAI && s.occupied && Number(s.userId) !== Number(USER && USER.id);
    const ops = canManage
      ? `<div class="seat-ops"><button class="seat-op kick" data-act="kick" data-uid="${s.userId}" title="请离该玩家">请离</button><button class="seat-op transfer" data-act="transfer" data-uid="${s.userId}" title="转让房主">转让</button></div>`
      : '';
    if (el.dataset.opsSig !== ops) { el.dataset.opsSig = ops; let o = el.querySelector('.seat-ops'); if (o) o.remove(); if (ops) el.insertAdjacentHTML('beforeend', ops); }
  }
}

// 座位管理按钮：事件委托（骨架会重建，逐个绑会丢）。
if (!window._seatOpsBound) {
  window._seatOpsBound = true;
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('.seat-op');
    if (!btn || !roomState) return;
    e.stopPropagation();
    const uid = Number(btn.dataset.uid);
    const act = btn.dataset.act;
    if (act === 'kick') {
      const holder = btn.closest('.seat, .seat-pick');
      const name = holder?.querySelector('.pname, .sp-nm')?.textContent?.trim() || '该玩家';
      if (!await uiConfirm(`确定请离「${name}」？对方的座位会空出来。`, { title: '请离玩家' })) return;
      sendWS({ type: 'kick_player', roomId: roomState.id, targetUserId: uid });
    } else if (act === 'transfer') {
      const holder = btn.closest('.seat, .seat-pick');
      const name = holder?.querySelector('.pname, .sp-nm')?.textContent?.trim() || '该玩家';
      if (!await uiConfirm(`确定把房主转让给「${name}」？转让后你将失去房主权限。`, { title: '转让房主' })) return;
      sendWS({ type: 'transfer_host', roomId: roomState.id, targetUserId: uid });
    }
  });
}

// 座位头像内容：真人用账户表情，AI 退回昵称首字；带 AI/离线角标。
// 名次不再用角标盖住头像——下方 rank-tag（头游/二游/三游/末游）已表达名次。
function seatAvatarHtml(s, rank) {
  let inner;
  if (s && s.avatar && !s.isAI) inner = `<span class="av-emoji">${esc(s.avatar)}</span>`;
  else inner = esc(s && s.name ? String(s.name).slice(0, 1) : '?');
  const aiBadge = s.isAI ? '<span class="ai-badge" aria-label="AI">🤖</span>' : '';
  const offline = !!(s.occupied && !s.isAI && s.connected === false);
  const offlineDot = offline ? '<span class="offline-dot" title="离线"></span>' : '';
  return inner + aiBadge + offlineDot;
}

// 座位下方的张数/名次文案（出牌时唯一会变的部分）
function seatCountHtml(g, s, rank) {
  if (rank) return `<span class="rank-tag r${rank}">${RANK_LABEL[rank] || '第' + rank + '名'}</span>`;
  if (s.occupied) {
    const n = s.cardCount;
    const lvl = typeof n === 'number' ? (n <= 5 ? ' danger' : n <= 10 ? ' warn' : '') : '';
    return `剩 <span class="pcount-num${lvl}">${n ?? '-'}</span> 张`;
  }
  return '空位';
}

const RANK_LABEL = { 1: '头游', 2: '二游', 3: '三游', 4: '末游' };

function seatBlock(s, g, rel, pos) {
  const rawRank = g.finishRank?.[s.seat];
  const rank = rawRank ? Number(rawRank) : 0;
  const active = g.currentSeat === s.seat ? ' active' : '';
  const isPartner = rel === 2;
  const done = rank > 0;
  // 3B-B3：真人断线置灰 + 头像角标；AI 不参与在线态。
  const offline = !!(s.occupied && !s.isAI && s.connected === false);
  const cls = ['seat', pos || '', isPartner ? 'partner' : '', done ? 'done' : '', offline ? 'offline' : '']
    .filter(Boolean)
    .join(' ');

  // 名次标识：头游/二游/三游/末游
  let sub;
  if (done) {
    sub = `<span class="rank-tag r${rank}">${RANK_LABEL[rank] || '第' + rank + '名'}</span>`;
  } else if (s.occupied) {
    const n = s.cardCount;
    const lvl = typeof n === 'number' ? (n <= 5 ? ' danger' : n <= 10 ? ' warn' : '') : '';
    sub = `剩 <span class="pcount-num${lvl}">${n ?? '-'}</span> 张`;
  } else {
    sub = '空位';
  }

  // 摊牌已移到桌心四向槽（见 renderPlaySlots），座位下不再重复
  // AI 小图标挪到头像右上角徽标（s.isAI），名牌只留名字，省横向空间。
  const aiBadge = s.isAI ? '<span class="ai-badge" aria-label="AI">🤖</span>' : '';
  const offlineDot = offline ? '<span class="offline-dot" title="离线"></span>' : '';
  return `<div class="${cls}${active}" data-seat="${s.seat}">
    <div class="avatar">${avatarHtml(s)}${aiBadge}${offlineDot}</div>
    <div class="pname">${esc(shortName(s.name || '空位'))}${isPartner ? ' 队友' : ''}</div>
    <div class="pcount">${sub}</div>
  </div>`;
}

// 自己的座位条：牌桌上方只画三家对手，自己固定在最下方
// 座位头像：真人用账户里挑的表情，AI 没有账号就退回昵称首字
function avatarHtml(s) {
  if (s && s.avatar && !s.isAI) return `<span class="av-emoji">${esc(s.avatar)}</span>`;
  return esc(s && s.name ? String(s.name).slice(0, 1) : '?');
}

function renderSelfSeat(g) {
  const box = $('#self-seat');
  if (!box) return;
  const mySeat = g.mySeat ?? -1;
  if (mySeat < 0) {
    box.dataset.sig = '';   // 清空时也清签名，避免下次有座位时因签名相同而不重绘
    box.innerHTML = '';
    const pb = $('#self-play-center');
    if (pb) { pb.dataset.sig = ''; pb.innerHTML = ''; }
    return;
  }
  const me = (g.seats || []).find((x) => x.seat === mySeat) || { seat: mySeat };
  const rawRank = g.finishRank?.[mySeat];
  const rank = rawRank ? Number(rawRank) : 0;
  const isMyTurn = g.currentSeat === mySeat && !rank;
  const count = g.myHand ? g.myHand.length : me.cardCount;

  let status;
  if (rank) {
    // 名次统一由头像右上角小角标表达（与三家 AI 对称）；名字旁不再重复画文字 tag，
    // 否则矮屏下角标+文字两个「头游」同时出现（2026-12-21 真机反馈）。
    status = '';
  } else {
    // 「轮到你出」顶部状态栏已有，这里只留张数；轮到我时靠金色边框提示
    const lvl = typeof count === 'number' ? (count <= 5 ? ' danger' : count <= 10 ? ' warn' : '') : '';
    // 包一层 .self-count 供矮屏单独隐藏（不连累 rank-tag）——头游/末游名次矮屏也必须可见
    status = `<span class="self-count">剩 <span class="pcount-num${lvl}">${count ?? '-'}</span> 张</span>`;
  }
  // 名次角标：头像右上角也放一枚，矮屏隐藏文字条时名次仍可见，与三家 AI 的角标风格对称
  const rankBadge = rank ? `<span class="self-rank-badge r${rank}">${RANK_LABEL[rank] || rank}</span>` : '';

  // 我这一手打出的牌：上移到桌面中央上方（与其他三家「列在自己面前」一致）
  const playBox = $('#self-play-center');
  const mine = g.seatPlays?.[mySeat];
  let playHtml = '';
  if (mine && mine.cards && mine.cards.length) {
    // 自己出完（头游等）也保留最后一手牌展示
    playHtml = orderedCards(mine.cards).map(miniCard).join('');
  }
  // 自己的过牌也收敛到桌心汇总，面前不重复显示
  if (playBox && playBox.dataset.sig !== playHtml) {
    playBox.dataset.sig = playHtml;
    playBox.innerHTML = playHtml;
    // 阶段二B：自己的牌落下时加微动效（仅 jiangjiu）。
    if (isJJ() && playHtml) {
      playBox.classList.remove('fresh'); void playBox.offsetWidth; playBox.classList.add('fresh');
      clearTimeout(playBox._freshT); playBox._freshT = setTimeout(() => playBox.classList.remove('fresh'), 320);
    }
  }
  if (playBox) playBox.classList.toggle('finished', !!rank && !!playHtml);

  // 头像条：留在底部，只显示身份与张数；名次角标挂在头像右上角（矮屏也可见）
  const html = `<div class="self-chip${rank ? ' done' : ''}${isMyTurn ? ' active' : ''}">
    <span class="self-avatar">${me.avatar && !me.isAI ? `<span class="av-emoji">${esc(me.avatar)}</span>` : esc((me.name || '我').slice(0, 1))}${rankBadge}</span>
    <span class="self-name">${esc(shortName(me.name || '我'))}</span>
    <span class="self-status">${status}</span>
  </div>`;
  if (box.dataset.sig === html) return;   // 没变就不动 DOM（治闪烁）
  box.dataset.sig = html;
  box.innerHTML = html;
}

// 出牌展示统一排序：服务端下发的 cards 是玩家点选顺序，直接画出来就是散的。
// 不复用 groupHand——那是为手牌设计的，会把级牌顶到最前（cardSortVal 级牌=800），
// 导致含级牌的顺子被打乱成「J Q 10 9 8」这种既非升也非降的怪序（2026-12-18 实测反馈）。
// 出牌展示按点数统一降序（大牌在左，与手牌方向一致），级牌按自身点数参与，同点数按花色。
function orderedCards(cards) {
  if (!Array.isArray(cards)) return [];
  const val = (c) => {
    if (c.isJoker) return c.isBig ? 1000 : 900;
    return '23456789'.indexOf(c.rank) >= 0 ? +c.rank : ['10', 'J', 'Q', 'K', 'A'].indexOf(c.rank) + 10;
  };
  return [...cards].sort((a, b) => val(b) - val(a) || suitSortVal(a) - suitSortVal(b));
}

function miniCard(c) {
  // 与手牌同一套视觉：精致白牌，大小王用贵州酱酒徽标
  if (c.isJoker) {
    const big = c.isBig ? 'big' : 'small';
    return `<div class="mini joker ${big}"><span class="m-logo"></span><span class="m-jlabel">${c.isBig ? '大王' : '小王'}</span></div>`;
  }
  const red = (c.suit === '♥' || c.suit === '♦') ? ' red' : '';
  const isLevel = String(c.rank) === String(roomState?.level);
  const isWild = isLevel && c.suit === '♥';
  const lv = isLevel ? ` level${isWild ? ' wild' : ''}` : '';
  // mini 牌仅 17px 宽，「百搭」两字在 3px 下不可读：简化为单字「百」+ title，字号提到 5px
  const mark = isLevel
    ? `<span class="m-lvmark" title="${isWild ? '百搭' : '级牌'}">${isWild ? '百' : '级'}</span>`
    : '';
  return `<div class="mini${red}${lv}">${mark}<span class="m-rk${String(c.rank).length > 1 ? ' w2' : ''}">${c.rank}</span><span class="m-suit">${c.suit}</span></div>`;
}

function renderWaiting(occupied) {
  const el = $('#waiting-panel');   // 独立容器，不再塞进牌桌中心 #last-play
  if (!el) return;
  el.style.display = '';
  const seats = roomState.seats || [];
  const mySeat = roomState.mySeat ?? -1;
  const names = ['东', '南', '西', '北'];
  const partnerSeat = mySeat >= 0 ? (mySeat + 2) % 4 : -1;

  // 按牌桌方位摆放：0东=下、1南=右、2西=上、3北=左
  const POS = { 0: 'pos-bottom', 1: 'pos-right', 2: 'pos-top', 3: 'pos-left' };

  const card = (s) => {
    const isMine = s.seat === mySeat;
    const isPartner = s.seat === partnerSeat;
    let cls = 'seat-pick ' + (POS[s.seat] || '');
    let label = names[s.seat];
    if (s.occupied) {
      label += ` ${esc(shortName(s.name || ''))}${s.isAI ? '🤖' : ''}`;
      cls += isMine ? ' mine' : isPartner ? ' partner' : ' taken';
    } else {
      cls += ' empty';
    }
    let sub;
    if (isMine) sub = '你';
    else if (isPartner && mySeat >= 0) sub = '队友';
    else if (s.occupied) sub = '对手';
    else if (s.seat === 0) sub = '先出';
    else sub = '空位';
    // 房主管理：非对局态下，别人占的真人座位挂「请离/转让」（复用 .seat-op 事件委托）。
    const canManage = !!roomState.hostControls && s.occupied && !s.isAI && !isMine;
    const ops = canManage
      ? `<div class="seat-ops"><button class="seat-op kick" data-act="kick" data-uid="${s.userId}">请离</button><button class="seat-op transfer" data-act="transfer" data-uid="${s.userId}">转让</button></div>`
      : '';
    return `<div class="${cls}" data-pick="${s.seat}">
      <div class="sp-nm">${label}</div>
      <div class="sp-sub">${sub}</div>
      ${ops}
    </div>`;
  };

  const seatBtns = seats.map(card).join('');

  el.innerHTML = `<div class="label">房间 ${roomState.id.replace('room_', '')}</div>
    <div class="pick-table">${seatBtns}<div class="pick-mid pos-mid">牌桌</div></div>
    <div class="pick-hint">
      ${mySeat < 0 ? '点一个空位入座' : '在座 ' + occupied + '/4，点空位可换座'}<br>
      对家是队友 · 东位先出 · 点「开始」补齐 AI
    </div>`;

  el.querySelectorAll('[data-pick]').forEach((n) => {
    n.onclick = (ev) => {
      if (ev.target.closest('.seat-op')) return;   // 管理按钮不走换座，也不拦冒泡给委托
      ev.stopPropagation();
      const seat = Number(n.dataset.pick);
      const target = seats[seat];
      if (target?.occupied && seat !== mySeat) return toast('这里有人了');
      if (seat === mySeat) return toast('你已经坐这里');
      const rid = roomState?.id || currentRoomId;
      if (!rid) return toast('房间信息丢失，请重进');
      sendWS({ type: 'join_room', roomId: rid, seat });
      toast('正在换到 ' + names[seat] + ' 位');
    };
  });

  $('#myhand').innerHTML = '';
}

function cardHTML(c, idx, clickable) {
  // 大小王：贵州酱酒徽标做牌面，大王金框 / 小王银框，下方留小字标识
  if (c.isJoker) {
    const big = c.isBig ? 'big' : 'small';
    const label = c.isBig ? '大王' : '小王';
    const a11y = clickable ? ` tabindex="0" role="button" aria-label="${label}"` : '';
    return `<div class="card joker ${big}" data-idx="${idx}" data-card-id="${esc(c.id)}"${a11y}>
      <span class="j-logo"></span>
      <span class="j-label">${label}</span>
    </div>`;
  }
  const isRed = c.suit === '♥' || c.suit === '♦';
  const isLevel = String(c.rank) === String(roomState?.level);
  // 红桃级牌是掼蛋的万能牌（可代除王外任意牌），单独标「百搭」，其余级牌标「级」
  const isWild = isLevel && c.suit === '♥';
  const cls = `card${isRed ? ' red' : ''}${isLevel ? ' level' : ''}${isWild ? ' wild' : ''}`;
  // 精致牌面：中央淡酱酒徽标（整副牌统一品牌主题）+ 露出区一个干净牌角。
  // 只在底部放牌角——叠列露出底部；不重复放顶部，避免杂乱。
  const corner = `<span class="rk${String(c.rank).length > 1 ? ' w2' : ''}">${c.rank}</span><span class="suit">${c.suit}</span>`;
  const mark = isLevel ? `<span class="lvmark">${isWild ? '百搭' : '级'}</span>` : '';
  const a11y = clickable ? ` tabindex="0" role="button" aria-label="${esc(c.rank + c.suit)}${isWild ? '百搭' : isLevel ? '级牌' : ''}"` : '';
  return `<div class="${cls}" data-idx="${idx}" data-card-id="${esc(c.id)}"${a11y}>
    <span class="pip"></span>
    ${mark}
    <span class="corner">${corner}</span>
  </div>`;
}


// 手牌按「牌力档」分组：同档（同点数、级牌、大小王）叠成一列，
// 各列由大到小横排。沿用 §7.11 的视角约定：高牌在左，与出牌优先级一致。
// 组内按固定花色序排列（♠♥♣♦），不再随发牌顺序乱跳；红桃级牌（百搭）排到
// 组内最后 = 视觉最上层，保证「百搭」角标始终露出不被压住。
const SUIT_ORDER = { '♠': 0, '♥': 1, '♣': 2, '♦': 3 };
function suitSortVal(c) {
  if (c.isJoker) return c.isBig ? 5 : 4;   // 大王/小王同档，大王在上
  // 红桃级牌是百搭，置顶（返回最大）
  if (!c.isJoker && c.suit === '♥' && String(c.rank) === String(roomState?.level)) return 9;
  return SUIT_ORDER[c.suit] ?? 0;
}
function groupHand(hand) {
  const sorted = [...hand].sort((a, b) =>
    cardSortVal(b) - cardSortVal(a) || suitSortVal(a) - suitSortVal(b));
  const groups = [];
  for (const c of sorted) {
    const key = cardSortVal(c);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.cards.push(c);
    else groups.push({ key, cards: [c] });
  }
  return groups;
}

function renderMyHand(hand) {
  const el = $('#myhand');
  if (!hand) return (el.innerHTML = '');
  const groups = groupHand(hand);
  const flat = groups.flatMap((g) => g.cards);
  _handOrder = flat.map((c) => c.id);   // DOM 顺序 → card.id，供托管模拟选中
  // 方案A（2026-12-21）：把实际组数写进 CSS 变量，牌宽按「实际组数」反推，
  // 而不是固定按 15 组估。极端情况（13 点数 + 大小王 = 15 组）两端不会被挤出屏外。
  el.style.setProperty('--cols', String(groups.length));

  // 清理已不在手牌里的选中项
  const ids = new Set(flat.map((c) => c.id));
  for (const k of [...selected]) if (!ids.has(k)) selected.delete(k);

  // 手牌没变就不重绘，避免点击状态被 AI 走牌刷掉
  const sig = groups.map((g) => g.key + ':' + g.cards.map((c) => c.id).join('.')).join('|');
  if (el.dataset.sig === sig) {
    el.querySelectorAll('.card').forEach((node, i) => {
      const on = selected.has(flat[i].id);
      node.classList.toggle('selected', on);
      node.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    return;
  }
  el.dataset.sig = sig;

  el.innerHTML = groups
    .map((g) => `<div class="hgroup">${g.cards.map((c) => cardHTML(c, 0, true)).join('')}</div>`)
    .join('');

  // 选牌统一入口：点击与键盘 Enter/Space 共用（2026-12-19 键盘可达性）
  function toggleCard(card, node) {
    if (_badSelection) {
      // 玩家开始改选：只清「非法」标记与重选按钮，保留已选牌，
      // 让玩家能逐张增删（全清会在只点一张时造成“出牌突然合法”的错觉）。
      clearBadSelection();
    }
    // 改选即撤销「确认不出」上膛态，避免下次点不要误过牌（2026-12-19）。
    resetPassArm();
    if (selected.has(card.id)) {
      selected.delete(card.id);
      node.classList.remove('selected');
      node.setAttribute('aria-pressed', 'false');
    } else {
      selected.add(card.id);
      node.classList.add('selected');
      node.setAttribute('aria-pressed', 'true');
    }
    // 手动点牌 = 玩家在线：取消本回合托管（本地立即停 + 服务端同步取消）
    if (_turnDeadline) {
      stopTurnTimer();
      if (roomState) sendWS({ type: 'select_cards', roomId: roomState.id, cards: [...selected] });
    }
  }
  el.querySelectorAll('.card').forEach((node, i) => {
    const card = flat[i];
    node.classList.toggle('selected', selected.has(card.id));
    node.setAttribute('aria-pressed', selected.has(card.id) ? 'true' : 'false');
    node.onclick = (ev) => { ev.stopPropagation(); toggleCard(card, node); };
    node.onkeydown = (ev) => {
      // Enter/Space 选牌，与原生按钮一致；阻止 Space 滚动页面
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault(); ev.stopPropagation();
        toggleCard(card, node);
      }
    };
  });
}

// Phase 2：把一组牌 id 设为当前选中并点亮对应手牌节点（统一入口，三处复用）。
// 用于「可出牌型点选」「提示定位」「托管模拟选中」，避免三份重复实现。
// ids 可能来自服务端 JSON（数字或字符串），统一按字符串比较，但 selected 里存原始 card.id 类型。
function selectCardsByIds(ids) {
  resetPassArm();   // 统一入口改选也撤销上膛态，与手动点牌一致（2026-12-19）
  const want = new Set((Array.isArray(ids) ? ids : []).map(String));
  // 从手牌建「字符串 id → 原始 id」映射，保证 selected 里存的类型与 myHand.card.id 一致
  const byStr = new Map();
  (roomState?.myHand || []).forEach((c) => byStr.set(String(c.id), c.id));
  selected.clear();
  const nodes = document.querySelectorAll('#myhand .card');
  nodes.forEach((node, i) => {
    const raw = node.dataset.cardId ?? _handOrder[i];
    const on = raw != null && want.has(String(raw));
    if (on && byStr.has(String(raw))) selected.add(byStr.get(String(raw)));
    node.classList.toggle('selected', on);
  });
}

function cardSortVal(c) {
  if (c.isJoker) return c.isBig ? 1000 : 900;
  if (c.rank === roomState?.level) return 800;
  return '23456789'.indexOf(c.rank) >= 0 ? +c.rank : ['10','J','Q','K','A'].indexOf(c.rank) + 10;
}

// 桌面中央：只作「需要压什么」的紧凑提示，牌面一律画在各家自己面前。
// Phase 1 块2：只读 VM 的 lastPlayView，不再自己遍历 roomState/history、不再拿中文 label 当主键。
// 保留 lp 参数仅为兼容旧调用点；传 vm 时用 view 分支（参观也可复用，不碰全局）。
function renderLastPlay(lp, vmLastPlayView) {
  const el = $('#last-play');
  if (!el) return;
  if (vmLastPlayView) {
    const v = vmLastPlayView;
    const passLine = v.passedNames.length
      ? `<div class="lp-passed">${esc(v.passedNames.join('、'))} 不要</div>`
      : '';
    const html = `<div class="label"><span class="lp-who" data-lp-seat="${Number(v.seat)}">${esc(v.seatName)}</span>` +
      `<span class="lp-verb">出牌</span></div>` +
      `<div class="lp-type">${v.typeText}</div>` +
      `<div class="lp-hint">等待压牌</div>${passLine}`;
    if (el.dataset.sig !== html) { el.dataset.sig = html; el.innerHTML = html; }
    return;
  }
  if (!lp) {
    if (el.dataset.sig !== 'wait') { el.dataset.sig = 'wait'; el.innerHTML = '<div class="label">等待出牌</div>'; }
    return;
  }
  // 兼容兜底（未传 vm 的老调用）：简化展示，不再做 history 反推
  const seats = roomState?.seats || [];
  const seatName = seats.find((x) => x.seat === lp.seat)?.name || '玩家';
  const lpCount = Array.isArray(lp.cards) ? lp.cards.length : 0;
  const typeText = esc(lp.info?.label || '') + (lpCount ? ` · ${lpCount}张` : '');
  const html = `<div class="label"><span class="lp-who" data-lp-seat="${Number(lp.seat)}">${esc(shortName(seatName))}</span>` +
    `<span class="lp-verb">出牌</span></div>` +
    `<div class="lp-type">${typeText}</div>` +
    `<div class="lp-hint">等待压牌</div>`;
  if (el.dataset.sig !== html) { el.dataset.sig = html; el.innerHTML = html; }
}

$('#btn-start').onclick = () => {
  if (!roomState) return;
  if (actionBusy()) return toast('上一手还在处理中，稍等…', 1500);
  const seq = beginAction('start', { btn: $('#btn-start'), loadingText: '开局中…', retryText: '重试：开始' });
  sendAction({ type: 'start_game', roomId: roomState.id }, seq);
};

$('#btn-play').onclick = () => {
  if (!roomState || !roomState.myHand) return;
  // 进贡阶段：选一张牌提交，不走出牌逻辑
  if (roomState.phase === 'tribute') {
    const t = roomState.tributeTask;
    if (!t || t.from !== roomState.mySeat) return;
    const card = roomState.myHand.find((c) => selected.has(c.id));
    if (!card) return toast('先点一张要交出去的牌');
    sendWS({ type: 'tribute', roomId: roomState.id, cardId: card.id });
    selected.clear();
    return;
  }
  const cards = roomState.myHand.filter((c) => selected.has(c.id));
  if (!cards.length) return toast('先选牌');
  // 连接没就绪时不能静默丢弃：以前 sendWS 直接 return，玩家点了毫无反应，
  // 只看到「按钮没响应」。这里明确告知并阻断，避免连点造成重复提交。
  if (!ws || ws.readyState !== 1) {
    toast('正在重连，稍等一下再出牌…');
    return;
  }
  // Phase 1 块1：在途请求未结算时挡住连点（ack/error/超时/断线四条路径才会清）。
  if (actionBusy()) { toast('上一手还在确认中，稍等…', 1500); return; }
  // 单一上锁入口：分配 seq + 锁按钮 + 15s 兜底定时器，全部收在 beginAction。
  const seq = beginAction('play');
  // 记录出牌往返：从这里开始计时，收到匹配的 action_ack 时结算。
  playRttStart = Date.now();
  sendAction({ type: 'play_cards', roomId: roomState.id, cards }, seq);
  sfxPlay(cards);   // 贵酱令操作音：落牌/炸弹（仅 jiangjiu + 用户已开音效）
  // 不清选择：等服务端回执。成功时 room 广播推进 history，由 renderTableBody 的轮次签名清除；
  // 失败（非法牌型/管不上）时 error 分支保留选中并亮「重选」，不用从头再点。
  closeAnalysis();
};

$('#btn-pass').onclick = () => {
  if (!roomState) return;
  // 领出方不能过（game.js:195 内核铁律）：按钮此时可点但点了只给提示，不发 pass。
  // 以前按钮是 disabled，点了毫无反应、玩家以为卡死；现在明确告知「不出将托管出牌」。
  if (roomState.currentSeat === roomState.mySeat && !roomState.lastPlay) {
    toast('轮到你领出，必须先出牌；不出将按建议自动出牌', 3200);
    return;
  }
  // 连接没就绪时不能静默丢弃：与出牌按钮(2355)同口径。放在二次确认之前，
  // 避免断网时还让玩家「上膛」却发不出（2026-12-19）。
  if (!ws || ws.readyState !== 1) {
    toast('正在重连，稍等一下再过牌…');
    return;
  }
  // 二次确认：仅当已选牌时启用，防止手滑把能压的牌过掉。
  // 第一下只「上膛」并提示，3.5s 内第二下才真过；改选/换手/托管都会撤销（见 resetPassArm 挂载点）。
  if (selected.size > 0 && !passArmed) {
    passArmed = true;
    const b = $('#btn-pass');
    if (b) { b.textContent = '确认不出'; b.classList.add('confirm-arm'); }
    clearTimeout(passArmTimer);
    passArmTimer = setTimeout(resetPassArm, PASS_ARM_MS);
    return;
  }
  // Phase 1 块1：pass 也纳入同一操作队列，与出牌串行，避免 ack 语义混杂/连点。
  if (actionBusy()) { toast('上一手还在确认中，稍等…', 1500); return; }
  const seq = beginAction('pass');
  sendAction({ type: 'pass', roomId: roomState.id }, seq);
  resetPassArm();
  clearSelection();
  closeAnalysis();
};

// D：网络诊断。复用 __museConnStat() 的中文友好字段，toast 展示。
// 2026-12-20 起顶栏不再单列「信号」按钮，入口移入「?」规则面板（账户面板 rules tab），
// 抽成全局函数供两处复用；没有 __museConnStat 时给友好提示而非抛错。
window.__museNetDiag = function netDiag() {
  if (typeof window.__museConnStat !== 'function') {
    toast('网络诊断暂不可用');
    return;
  }
  const s = window.__museConnStat();
  const conn = s.建连耗时_ms.平均;
  const rtt = s.出牌往返_ms.平均;
  toast(
    `网络：重连 ${s.reconnects} 次 · 建连 ${conn == null ? '—' : conn + 'ms'} · 出牌往返 ${rtt == null ? '—' : rtt + 'ms'}`,
    4200
  );
};

// 非法出牌后的「重选」：清空所有已选牌，玩家重新点牌即可，不再反复踩同一个坑
$('#btn-reset').onclick = () => {
  if (!selected.size && !_badSelection) return;
  clearSelection();
  closeAnalysis();
  toast('已清空选择，请重新选牌');
};

let _hintTimer = null;
function unlockHint() {
  clearTimeout(_hintTimer);
  const b = $('#btn-hint');
  if (b) { b.disabled = false; b.textContent = '提示'; }
}
$('#btn-hint').onclick = () => {
  if (!roomState) return;
  if (roomState.currentSeat !== roomState.mySeat) return toast('只能在你自己的回合分析');
  const b = $('#btn-hint');
  if (b?.disabled) return;   // 分析中连点拦截
  // 用户显式点提示：取消可能挂起的静默请求，保证这次一定弹出面板。
  _silentAnalysis = false;
  if (b) { b.disabled = true; b.textContent = '分析中…'; }
  clearTimeout(_hintTimer);
  _hintTimer = setTimeout(unlockHint, 8000);   // 兜底：服务端没回也别永久卡住
  sendWS({ type: 'analysis', roomId: roomState.id });
};

// Phase 2 ④：牌桌顶栏「?」→ 复用账户面板已有的「规则说明」tab，无需新页面。
$('#btn-rules').onclick = () => window.openAccount?.('rules');

$('#btn-analyze-close').onclick = () => {
  $('#analysis').style.display = 'none';
};

$('#btn-leave').onclick = async () => {
  if (roomState) {
    const paused = roomState.status === 'paused';
    const keep = paused || roomState.status === 'playing'
      || (roomState.status === 'finished' && (roomState.roundNo || 0) > 0);
    const msg = paused
      ? '这一场已封盘，退出后进度和座位都保留，回大厅点「恢复牌局」就能接着打。确定退出？'
      : keep
        ? '退出会自动封盘，这一场的进度保留，回大厅点「恢复牌局」就能接着打。确定退出？'
        : '退出后会腾出你的座位；如果房间里没有真人了，房间会被回收。确定退出？';
    if (!await uiConfirm(msg, { title: '退出牌局' })) return;
    sendWS({ type: 'leave_room', roomId: roomState.id });
  }
  roomState = null;
  currentRoomId = null;
  refreshSettingsUI();
  leftRoom = true;   // 已主动离开：别再被房间广播拽回牌桌
  clearRoomMem();
  showView('lobby');
};

// ── 真人回合倒计时托管 ──────────────────────────────────
function onTurnTimer(msg) {
  _turnDeadline = msg.deadline;
  _turnAction = msg.action;
  _turnDuration = Number(msg.duration) > 0 ? Number(msg.duration) : 20000;
  _turnSelectAt = Number(msg.selectAt) > 0 ? Number(msg.selectAt) : 15000;
  _turnCards = Array.isArray(msg.cards) ? msg.cards : [];
  _turnAutoSelected = false;
  clearTimeout(_turnTickTimer);
  renderTurnCountdown();
}

function stopTurnTimer() {
  _turnDeadline = null;
  _turnAction = null;
  _turnCards = [];
  _turnAutoSelected = false;
  clearTimeout(_turnTickTimer);
  resetPassArm();  // 托管取消/自动出牌：撤销过牌确认态
  const bar = $('#turn-countdown');
  if (bar) { bar.classList.remove('on'); delete bar.dataset.built; }
}

function renderTurnCountdown() {
  const bar = $('#turn-countdown');
  if (!bar) return;
  if (!_turnDeadline) { bar.classList.remove('on'); return; }
  const left = Math.max(0, _turnDeadline - Date.now());
  const sec = Math.ceil(left / 1000);

  // 闪烁治理：静态骨架只建一次，每帧只更新数字与进度条宽度
  if (!bar.dataset.built) {
    bar.dataset.built = '1';
    bar.innerHTML = `<span>托管倒计时</span>` +
      `<span class="tc-num"></span>` +
      `<span class="tc-bar"><i></i></span>` +
      `<span class="tc-hint"></span>`;
  }
  // 固定占位：只切 visibility 类，不改 display——高度恒定，整桌不抖
  if (!bar.classList.contains('on')) bar.classList.add('on');
  const num = bar.querySelector('.tc-num');
  const fill = bar.querySelector('.tc-bar > i');
  const hint = bar.querySelector('.tc-hint');
  if (num) { num.textContent = sec + 's'; num.classList.toggle('urgent', sec <= 5); }
  if (fill) fill.style.width = Math.max(0, Math.min(100, (left / _turnDuration) * 100)) + '%';
  if (hint) {
    const t = _turnAction === 'play' ? '建议出牌' : '建议不要';
    if (hint.textContent !== t) hint.textContent = t;
  }

  // 到 selectAt 后：按建议模拟人工选中（只选一次，玩家可反悔改选）
  if (left <= (_turnDuration - _turnSelectAt) && !_turnAutoSelected) {
    _turnAutoSelected = true;
    simulateSelectSuggestion();
  }

  if (left <= 0) { stopTurnTimer(); return; }
  clearTimeout(_turnTickTimer);
  _turnTickTimer = setTimeout(renderTurnCountdown, 250);
}

// 模拟人工选中：清空当前选择，把建议的牌逐张点亮（浮起），和手动点击一致。
// Phase 2：与「提示定位」「可出牌型点选」共用 selectCardsByIds 统一入口。
function simulateSelectSuggestion() {
  if (_turnAction !== 'play' || !_turnCards.length) return;
  selectCardsByIds(_turnCards);
}

function renderAnalysis(d) {
  // 缓存权威数据：预览条、可出牌型点选、提示定位都从这里读，不再各算一份。
  _lastPlayable = Array.isArray(d.playable) ? d.playable : [];
  _lastSuggestion = Array.isArray(d.suggestion) ? d.suggestion : [];
  // 静默模式：只更新缓存供实时预览，不弹面板（用户没点「提示」）。
  if (_silentAnalysis) { _silentAnalysis = false; return; }
  const el = $('#analysis-body');
  const counts = (d.counts || []).map((c, i) => `${['东','南','西','北'][i]}${c}`).join(' · ');
  let html = `剩余牌数：${counts}<br>`;
  if (d.isLead) {
    html += `<span class="tag">你现在是领出方</span>，可以自由出任何牌型。<br>`;
  } else if (d.prevInfo) {
    html += `上家出了【${esc(d.prevInfo.label)}】，你需要更大的同类型牌或炸弹。<br>`;
  }
  if (_lastSuggestion.length) {
    html += `<span class="tag">建议：</span>出 ${_lastSuggestion.map((c) => (c.isJoker ? c.rank + '王' : c.suit + c.rank)).join(' ')}` +
      ` <button class="locate-btn" id="btn-locate-suggestion" type="button">点此定位</button>`;
  } else {
    html += '<span class="tag">建议：</span>这手要不起，建议「不要」';
  }
  // Phase 1 块3：可出牌型由服务端权威枚举下发，前端只读展示，不再自己判 canBeat。
  // Phase 2：升级为可点选——点某个牌型即把该组牌高亮选中，省去逐张找牌。
  if (_lastPlayable.length) {
    const items = _lastPlayable.map((p, i) =>
      `<button class="playable-item" data-pi="${i}" type="button">${esc(p.info?.label || '牌')}${p.info?.size ? `(${p.info.size}张)` : ''}</button>`
    ).join('');
    html += `<br><span class="tag">可出牌型（权威，点击选牌）：</span><div class="playable-list">${items}</div>`;
  }
  el.innerHTML = html;
  // 绑定可出牌型点选
  el.querySelectorAll('.playable-item').forEach((btn) => {
    btn.onclick = () => {
      const p = _lastPlayable[Number(btn.dataset.pi)];
      if (p) { selectCardsByIds(p.cards); toast('已按该牌型选牌，确认后点「出牌」'); }
    };
  });
  const locate = el.querySelector('#btn-locate-suggestion');
  if (locate) locate.onclick = () => {
    if (_lastSuggestion.length) { selectCardsByIds(_lastSuggestion); toast('已定位建议牌，可再手动增删'); }
  };
  $('#analysis').style.display = 'block';
  _analysisShown = true;
}

// ── Phase 2：可折叠记牌器 ────────────────────────────────
// 数据源齐备：整副 108 张（2 副）− 已出牌（roomState.history 中 action==='play'）− 自己手牌。
// 前端内联一副牌常量（rules.js 是 Node ESM 带 import，不能直接在浏览器用）；只做展示，不判规则。
const DECK_RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const CC_RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
function ccRankText(r) { return CC_RANK_LABEL[r] || String(r); }
// rank 归一化：整副牌用数字(11/12/13/14)，真实牌对象用字符串('J'/'Q'/'K'/'A')。
// 减法两侧必须走同一把钥匙，否则 played/hand 减不掉（原 bug：K-♠ 永远匹配不上 13-♠）。
function ccRankNum(rank) {
  const s = String(rank).toUpperCase();
  return ({ J: 11, Q: 12, K: 13, A: 14 })[s] ?? (Number(s) || 0);
}
function cardKey(c) {
  if (c.isJoker) return c.isBig ? 'BJ' : 'SJ';
  return `${ccRankNum(c.rank)}-${c.suit}`;
}
function renderCardCounter() {
  const box = $('#card-counter');
  const body = $('#cc-body');
  if (!box || !body) return;
  if (!roomState || !roomState.myHand || roomState.status === 'waiting') {
    box.style.display = 'none'; return;
  }
  box.style.display = '';
  // 剩余 = 2 副总量 − 已出 − 自己手牌。大/小王各 2 张。
  const remain = new Map();
  const bump = (k, d) => remain.set(k, (remain.get(k) || 0) + d);
  for (const r of DECK_RANKS) for (const s of ['♠','♥','♣','♦']) bump(`${r}-${s}`, 2);
  bump('BJ', 2); bump('SJ', 2);
  const history = Array.isArray(roomState.history) ? roomState.history : [];
  for (const h of history) {
    if (h.action !== 'play' || !Array.isArray(h.cards)) continue;
    for (const c of h.cards) bump(cardKey(c), -1);
  }
  for (const c of roomState.myHand) bump(cardKey(c), -1);

  // 按点数聚合（四个花色合计），显示各点数剩余张数；王单列。
  const byRank = new Map();
  for (const [k, n] of remain) {
    const r = k === 'BJ' ? '大王' : k === 'SJ' ? '小王' : ccRankText(Number(k.split('-')[0]));
    byRank.set(r, (byRank.get(r) || 0) + Math.max(0, n));
  }
  const order = [...DECK_RANKS].reverse().map(ccRankText).concat(['大王', '小王']);
  // 只显示仍有剩余的牌：出完（剩 0）的点数不再占位，记牌器保持精简。
  const html = order.filter((r) => (byRank.get(r) || 0) > 0).map((r) =>
    `<span class="cc-cell"><b>${r}</b><i>${byRank.get(r)}</i></span>`
  ).join('');
  if (body.dataset.sig !== html) { body.dataset.sig = html; body.innerHTML = html; }
}

/* ---------- 复盘 ---------- */
// 播放器状态桥：给 replay-board.js（ESM）与按钮共用；ESM 与旧 script 之间只经 window 互通。
window.__replayBridge = {
  getState: () => ({
    data: replayData,
    step: replayStep,
    playing: replayPlaying,
    speed: replaySpeed,
    actions: replayData?.actions || [],
  }),
  setStep(n) {
    replayStep = Math.max(0, Math.min(n, replayData?.actions.length || 0));
    syncReplay();
  },
  togglePlay() {
    replayPlaying = !replayPlaying;
    if (replayPlaying && replayStep >= (replayData?.actions.length || 0)) replayStep = 0;
    armReplayTimer();
    syncReplay();
  },
  setSpeed(v) {
    replaySpeed = Number(v) || 900;
    if (replayPlaying) armReplayTimer();
  },
};
function armReplayTimer() {
  clearTimeout(replayTimer);
  if (!replayPlaying) return;
  if (replayStep >= (replayData?.actions.length || 0)) {
    replayPlaying = false;
    syncReplay();
    return;
  }
  replayTimer = setTimeout(() => {
    replayStep++;
    armReplayTimer();
    syncReplay();
  }, replaySpeed);
}
function syncReplay() {
  renderReplay();
  window.replayBoardRender?.();
  const b = $('#btn-replay-play');
  if (b) b.textContent = replayPlaying ? '⏸ 暂停' : '▶ 播放';
}

async function openReplay(matchId) {
  try {
    replayData = await api(`/api/matches/${matchId}`);
    replayStep = 0;
    replayPlaying = false;
    clearTimeout(replayTimer);
    showView('replay');
    try {
      // 动态 import 必须带 ?v=，否则 replay-core.js 走 24h 长缓存、改了也不生效。
      // 版本号取 index.html 里 replay-board.js 的 ?v=，保证与静态资源同版本。
      const v = document.querySelector('script[src*="replay-board.js"]')?.src.match(/[?&]v=(\d+)/)?.[1] || '';
      const core = await import(`/replay-core.js${v ? '?v=' + v : ''}`);
      window.__replayBoard = core.buildBoard({
        match: replayData.match,
        players: replayData.players,
        actions: replayData.actions,
      });
      // 逐手多维分析（浏览器纯函数）：加载失败不影响回放本身。
      try {
        const az = await import(`/analyze_turn.js${v ? '?v=' + v : ''}`);
        window.replayBoardSetAnalyzer?.(az.analyzeTurn);
      } catch (e) {
        console.warn('分析器加载失败，复盘继续', e);
      }
      if (window.__replayBoard.error) {
        toast(window.__replayBoard.error);
        replayStep = replayData.actions.length || 0;
      }
      window.replayBoardInit?.(); // 模块脚本已加载时重新挂接棋盘
    } catch (e) {
      toast(`复盘棋盘初始化失败：${e.message}`);
      replayStep = replayData.actions.length || 0;
    }
    syncReplay();
  } catch (e) {
    toast(e.message);
  }
}

function renderReplay() {
  if (!replayData) return;
  const actions = replayData.actions.slice(0, replayStep);
  const el = $('#replay-feed');
  const seatNames = {};
  const finishRankBySeat = {};
  replayData.players.forEach((p) => {
    seatNames[p.seat] = p.display_name;
    finishRankBySeat[p.seat] = p.finish_rank;
  });
  el.innerHTML = actions
    .map((a) => {
      const nm = seatNames[a.seat] || `座${a.seat}`;
      let text = '';
      const payload = JSON.parse(a.payload || '{}');
      if (a.action === 'play') {
        const cards = (payload.cards || []).map((id) => {
          const parts = id.split('_');
          if (parts[0] === 'joker') {
            // 内核 id 为 joker_big_* / joker_small_*（见 rules.js）；兼容早期中文写法
            if (parts[1] === 'big' || parts[1] === '大') return '大王';
            if (parts[1] === 'small' || parts[1] === '小') return '小王';
            return '王';
          }
          return parts[0];
        });
        text = `出牌 ${cards.join(' ')}`;
      } else if (a.action === 'pass') text = '不要';
      else if (a.action === 'finish') {
        const rank = payload.rank ?? finishRankBySeat[a.seat] ?? '?';
        text = `出完 · 第 ${rank} 名`;
      }
      return `<div class="replay-line"><span class="seatname">${esc(nm)}</span>：${text}</div>`;
    })
    .join('');
  $('#replay-progress').textContent = `${replayStep} / ${replayData.actions.length}`;
  el.scrollTop = el.scrollHeight;
}

$('#btn-replay-prev').onclick = () => window.__replayBridge.setStep(replayStep - 1);
$('#btn-replay-next').onclick = () => window.__replayBridge.setStep(replayStep + 1);
$('#btn-replay-play').onclick = () => window.__replayBridge.togglePlay();
$('#sel-replay-speed').onchange = (e) => window.__replayBridge.setSpeed(e.target.value);
$('#btn-back').onclick = () => {
  clearTimeout(replayTimer);
  replayPlaying = false;
  showView('lobby');
};

/* ---------- 启动 ---------- */
(async function init() {
  if (TOKEN) {
    try {
      const d = await api('/api/auth/me');
      USER = d.user;
      enterLobby();
      return;
    } catch {
      // token 失效：连同本地缓存与房间记忆一起清干净，避免每次刷新重复失败、
      // USER 带脏数据串进下一账号。有效 token 的正常路径不受影响。
      TOKEN = '';
      clearRoomMem();          // 先清房间记忆（依赖 USER.id），再置空 USER
      USER = null;
      try { localStorage.removeItem('muse_token'); } catch {}
      try { localStorage.removeItem('muse_user'); } catch {}
    }
  }
  showView('login');
})();

/* ---------- 终局结算 ---------- */
function showResult(room) {
  if (!room) room = roomState;
  if (!room) return;
  const g = room;
  const ranks = g.finishRank || {};
  const res = g.result || {};
  const mySeat = g.mySeat !== undefined && g.mySeat !== null ? Number(g.mySeat) : undefined;

  // 归一化为数字
  const rankOf = {};
  for (const k of Object.keys(ranks)) rankOf[Number(k)] = Number(ranks[k]);
  const firstSeat = res.winnerSeat !== undefined ? Number(res.winnerSeat) : Object.keys(rankOf).find((k) => rankOf[k] === 1);
  const first = firstSeat !== undefined ? Number(firstSeat) : undefined;

  // 阵营：头游 + 其对家
  const isMyTeam = (seat) =>
    first !== undefined && (seat === first || (seat + 2) % 4 === first);
  const iWin = mySeat !== undefined && isMyTeam(mySeat);
  const myRank = mySeat !== undefined ? rankOf[mySeat] : undefined;
  const rankName = { 1: '头游', 2: '二游', 3: '三游', 4: '末游' };

  // 标题：区分「队伍赢」与「个人名次」
  let title, sub;
  if (iWin) {
    title = myRank === 1 ? '🎉 头游！你们赢了' : '🎉 你们赢了';
    sub = myRank === 1 ? `你拿了头游，本局升 ${res.up || 1} 级` : `队友拿了头游，你在 ${rankName[myRank] || ''}，本局升 ${res.up || 1} 级`;
  } else {
    title = '本局失利';
    sub = `对方拿了头游，你在 ${rankName[myRank] || ''}`;
  }

  // 本局积分：优先用服务端下发的 deltas（scoring.js 唯一事实源，零和 +3/+1/−1/−3）；
  // 老服务端没下发时保留本地兜底（同规则），避免版本错配时亮分全 0。
  const deltaOf = {};
  if (g.deltas && typeof g.deltas === 'object') {
    for (const k of Object.keys(g.deltas)) deltaOf[Number(k)] = Number(g.deltas[k]) || 0;
  } else {
    const winnerTeam = new Set([first, (first + 2) % 4].filter((x) => x !== undefined));
    const losers = Object.keys(rankOf).map(Number).filter((s) => !winnerTeam.has(s))
      .sort((a, b) => rankOf[a] - rankOf[b]);
    for (const k of Object.keys(rankOf)) {
      const s = Number(k);
      deltaOf[s] = s === first ? 3 : winnerTeam.has(s) ? 1 : 0;
    }
    if (losers[0] !== undefined) deltaOf[losers[0]] = -1;
    if (losers[1] !== undefined) deltaOf[losers[1]] = -3;
  }

  const rows = [1, 2, 3, 4]
    .map((rk) => {
      const seat = Object.keys(rankOf).find((k) => rankOf[k] === rk);
      if (seat === undefined) return '';
      const sNum = Number(seat);
      const name = shortName(g.seats.find((x) => x.seat === sNum)?.name || '座位' + sNum);
      const isMe = sNum === mySeat;
      const win = isMyTeam(sNum);
      const d = deltaOf[sNum] ?? 0;
      const dTxt = d > 0 ? `+${d}` : `${d}`;
      const dCls = d > 0 ? 'plus' : d < 0 ? 'minus' : '';
      return `<div class="result-row ${win ? 'win' : ''}" data-seat="${sNum}">
        <span class="rk">${rk}</span>
        <span class="rn">${esc(name)}${isMe ? '（你）' : ''}${win ? ' 🏅' : ''}</span>
        <span class="rt">${rankName[rk] || ''}</span>
        <span class="rs ${dCls}">${dTxt}</span>
      </div>`;
    })
    .join('');

  // 队伍级数与下一局
  const tl = g.teamLevels || [];
  const myTeam = mySeat !== undefined ? mySeat % 2 : -1;
  const winTeam = g.lastWinTeam;
  const nextLv = g.nextLevel || '';
  const passed = !!g.passed;

  // 队伍级数：和牌桌上的级数条同一套说法（我方 / 对方）
  const mineLv = myTeam >= 0 ? tl[myTeam] : tl[0];
  const rivalLv = myTeam >= 0 ? tl[1 - myTeam] : tl[1];
  const mineIsWin = myTeam >= 0 ? myTeam === winTeam : winTeam === 0;
  const teamLine =
    tl.length === 2
      ? `<div class="result-teams">
           <span class="${mineIsWin ? 'tw' : ''}">${myTeam >= 0 ? '我方' : '东西'} ${mineLv}</span>
           <span class="${!mineIsWin ? 'tw' : ''}">${myTeam >= 0 ? '对方' : '南北'} ${rivalLv}</span>
         </div>`
      : '';

  // 3C-1b：本局酒令分变动（仅本人可见，服务端下发 myJiuling）
  let jiulingLine = '';
  if (g.myJiuling && typeof g.myJiuling.net === 'number') {
    const jj = isJJ();
    const name = jj ? '🍶 酒令（账户）' : '🎴 积分（账户）';
    const net = g.myJiuling.net;
    const sign = net > 0 ? '+' : '';
    const cls = net > 0 ? 'plus' : net < 0 ? 'minus' : '';
    jiulingLine = `<div class="result-jiuling">${name} <span class="${cls}">${sign}${net}</span> · 余额 ${g.myJiuling.balance}</div>`;
  }

  const mask = document.createElement('div');
  mask.className = 'result-mask';
  // 结算卡重排（2026-12-20）：级数/胜负提到最顶（掼蛋核心），名次分主区，
  // 酒令分单列标注「账户」，本场战绩/连胜折进 details，按钮「复盘左/下一局右」同一行。
  const replayBtnHtml = g.matchId ? '<button class="result-replay ghost-link">复盘本局 ›</button>' : '';
  const nextLabel = passed ? '开始下一场 · 从 2 打起' : `开始下一局 · 打${ownerOfNext(g)}${nextLv}`;
  const extraBlock = `<details class="result-extra">
      <summary>本场战绩 · 连胜</summary>
      <div class="result-total"></div>
      <div class="result-streak"></div>
    </details>`;
  const actionBlock = `<div class="result-actions">
      ${replayBtnHtml}
      <button class="result-next">${nextLabel}</button>
    </div>
    <button class="result-close ghost-link">先看看牌桌</button>`;
  const head = passed
    ? `<h2>🏆 通关！</h2><div class="rsub">${myTeam === winTeam ? '你们' : '对方'}过 A 通关，本场到此结束</div>`
    : `<h2>${title}</h2><div class="rsub">${sub}</div>`;
  mask.innerHTML = `<div class="result-card">
    ${head}
    ${teamLine}
    ${rows}
    ${jiulingLine ? `<div class="result-account">${jiulingLine}</div>` : ''}
    ${extraBlock}
    ${actionBlock}
  </div>`;

  mask.querySelector('.result-close').onclick = () => mask.remove();
  // 第三阶段 3A：结算三分流——「复盘本局」直接复用 openReplay，matchId 当次固定取值
  // （next_game/restart_match 会把 room.matchId 清空并新建记录，不能延后读）。
  const replayBtn = mask.querySelector('.result-replay');
  if (replayBtn) replayBtn.onclick = () => {
    const mid = Number(g.matchId);
    mask.remove();
    if (mid) openReplay(mid);
    else toast('本局暂无复盘记录');
  };
  const nextBtn = mask.querySelector('.result-next');
  if (nextBtn) {
    nextBtn.onclick = () => requestNextGame(nextBtn);
  }
  document.body.appendChild(mask);
  // 阶段二B：头游且己方胜——酱酒主题下播庆祝音 + 结算卡陶坛浮现动效。
  if (iWin && myRank === 1) {
    sfxWin();
    const card = mask.querySelector('.result-card');
    if (card && isJJ()) card.classList.add('jj-win');
  }
  // 累计分：本场累计（房间内）直接展示。
  fillResultTotals(mask, g);
  // 第三阶段 3C-1：连胜战报（本局已由 recordMatch 落库，拉 stats 得当前连胜；失败静默不打断结算）。
  fillResultStreak(mask);
}

// 结算卡片累计分：本场累计 = 这一房（从 2 打到过 A 的一场）里每人累计的积分，
// 服务端 room.matchScores，直接同步展示。
function fillResultTotals(mask, room) {
  const box = mask.querySelector('.result-total');
  if (!box) return;
  const seats = (room && room.seats) || [];
  const ms = (room && room.matchScores) || [];
  // N：按 result-row 的 data-seat 取座位，不再从 .rn 文本反解昵称。
  // 昵称含「（你）」「🏅」或两人重名时，字符串反查都会错位。
  const rowSeats = [...mask.querySelectorAll('.result-row[data-seat]')]
    .map((el) => seats.find((x) => x && x.seat === Number(el.dataset.seat)) || null)
    .filter(Boolean);
  const localLines = rowSeats
    .map((s) => {
      const v = ms[s.seat];
      if (v === undefined || v === null) return '';
      return `${esc(shortName(s.name))}：${v >= 0 ? '+' : ''}${v}`;
    })
    .filter(Boolean);
  let html = '';
  if (localLines.length) {
    html += `<div class="result-total-title">本场战绩（名次分累计）</div><div class="result-total-grid">${localLines
      .map((l) => `<div class="result-total-item">${l}</div>`)
      .join('')}</div>`;
  }
  box.innerHTML = html;
}

// 第三阶段 3C-1：连胜战报。结算浮层异步拉 /api/account/me/stats（本局已落库），
// 展示当前连胜/历史最佳；纯荣誉展示，不发任何货币或积分奖励。失败静默（游客/网络异常不打断结算）。
async function fillResultStreak(mask) {
  const box = mask.querySelector('.result-streak');
  if (!box || !TOKEN) return;
  try {
    const s = await api('/api/account/me/stats');
    const cur = Number(s.currentStreak) || 0;
    const best = Number(s.bestStreak) || 0;
    if (cur < 2 && best < 2) return; // 不足 2 连胜不展示，避免噪声
    const isRecord = cur >= 2 && cur === best;
    const parts = [];
    if (cur >= 2) parts.push(`当前 <b>${cur}</b> 连头游`);
    if (best >= 2) parts.push(`最佳 <b>${best}</b> 连`);
    box.innerHTML = `<div class="streak-badge">🔥 连胜战报 · ${parts.join(' · ')}${isRecord ? ' <em>新纪录！</em>' : ''}</div>`;
  } catch (_) {
    // 静默：结算不受影响
  }
}

/* ---------- 键盘可达性（2026-12-19）----------
   仅在牌桌视图生效；焦点在输入框/可交互控件时不抢键，避免干扰打字与原生按钮。
   Enter=出牌  Space=不要  H=提示  Esc=关闭面板/浮层  ←/→=手牌间移动焦点。 */
function _isTypingTarget(t) {
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
}
document.addEventListener('keydown', (ev) => {
  const table = document.getElementById('view-table');
  if (!table || !table.classList.contains('active')) return;
  const focus = document.activeElement;
  const inHand = focus && focus.classList && focus.classList.contains('card');
  // ←/→ 在手牌间移动焦点
  if ((ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && inHand) {
    const cards = [...document.querySelectorAll('#myhand .card')];
    const i = cards.indexOf(focus);
    const next = cards[i + (ev.key === 'ArrowRight' ? 1 : -1)];
    if (next) { ev.preventDefault(); next.focus(); }
    return;
  }
  if (_isTypingTarget(focus)) return;
  // Esc：关闭分析/结算/账户面板
  if (ev.key === 'Escape') {
    const analysis = document.getElementById('analysis');
    if (analysis) analysis.style.display = 'none';
    document.querySelectorAll('.result-mask').forEach((n) => n.remove());
    window.closeAccount?.();
    return;
  }
  // 焦点在按钮/手牌上时，Enter/Space 交给原生控件，不重复触发动作
  const onControl = focus && (focus.tagName === 'BUTTON' || focus.classList?.contains('card'));
  if (onControl) return;
  if (ev.key === 'Enter') {
    const play = document.getElementById('btn-play');
    if (play && !play.disabled && play.style.display !== 'none') { ev.preventDefault(); play.click(); }
  } else if (ev.key === ' ') {
    const pass = document.getElementById('btn-pass');
    if (pass && !pass.disabled && pass.style.display !== 'none') { ev.preventDefault(); pass.click(); }
  } else if (ev.key === 'h' || ev.key === 'H') {
    const hint = document.getElementById('btn-hint');
    if (hint && !hint.disabled && hint.style.display !== 'none') { ev.preventDefault(); hint.click(); }
  }
});
