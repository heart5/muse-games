// Muse Games 前端
const API = '';
let TOKEN = localStorage.getItem('muse_token') || '';
let USER = JSON.parse(localStorage.getItem('muse_user') || 'null');
let ws = null;
let currentRoomId = null;
let roomState = null;
let leftRoom = false;   // 主动点过「退出」后为 true，防止房间广播把视图拽回去
let selected = new Set();
let _tributeCdTimer = null;
let _shownAntiKey = null;
let authMode = 'login';
let replayData = null;
let replayStep = 0;
let _lastAnalyzedHand = null;
let _analysisShown = false;

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

function showView(id) {
  $$('.view').forEach((v) => v.classList.remove('active'));
  $(`#view-${id}`).classList.add('active');
}

function toast(msg, ms = 2000) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), ms);
}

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
    $('#nickname').style.display = authMode === 'register' ? 'block' : 'none';
    $('#btn-auth').textContent = authMode === 'login' ? '登录' : '注册';
    $('#auth-error').textContent = '';
  };
});

$('#btn-auth').onclick = async () => {
  const username = $('#username').value.trim();
  const password = $('#password').value;
  const nickname = $('#nickname').value.trim();
  if (!username || !password) return ($('#auth-error').textContent = '请填写用户名和密码');
  $('#btn-auth').disabled = true;
  try {
    const data = await api(`/api/auth/${authMode}`, {
      method: 'POST',
      body: JSON.stringify({ username, password, nickname }),
    });
    TOKEN = data.token;
    USER = data.user;
    localStorage.setItem('muse_token', TOKEN);
    localStorage.setItem('muse_user', JSON.stringify(USER));
    enterLobby();
  } catch (e) {
    $('#auth-error').textContent = e.message;
  } finally {
    $('#btn-auth').disabled = false;
  }
};

$('#btn-logout').onclick = () => {
  TOKEN = '';
  USER = null;
  localStorage.removeItem('muse_token');
  localStorage.removeItem('muse_user');
  if (ws) ws.close();
  showView('login');
};

/* ---------- 大厅 ---------- */
function enterLobby() {
  renderTierPicker();
  showView('lobby');
  $('#user-name').textContent = USER.nickname || USER.username;
  connectWS();
  loadRankings();
  loadMyMatches();
}

function connectWS() {
  if (!TOKEN) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws?token=${encodeURIComponent(TOKEN)}`;
  ws = new WebSocket(url);

  ws.onopen = () => {
    // 刷新/断线重连后，先尝试回到原来的房间；服务端允许对局中原座位直接恢复
    const saved = currentRoomId || (() => {
      try { return sessionStorage.getItem('muse_room'); } catch { return null; }
    })();
    if (saved) {
      currentRoomId = saved;
      leftRoom = false;
      sendWS({ type: 'join_room', roomId: saved });
    }
    sendWS({ type: 'list_rooms' });
  };

  ws.onmessage = (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    handleWS(msg);
  };

  ws.onclose = () => {
    setTimeout(() => {
      if (TOKEN) connectWS();
    }, 2500);
  };

  ws.onerror = () => {};
}

function sendWS(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

setInterval(() => {
  if (ws && ws.readyState === 1) sendWS({ type: 'ping' });
}, 30000);

function handleWS(msg) {
  // 任何携带 room 状态的消息都刷新牌桌（但已主动离开时不再接管视图）
  if (msg.room && !leftRoom) {
    roomState = msg.room;
    renderTable();
    // 抗贡没有 tribute_step/done 消息（开局直接跳过），靠 room 状态补一次动画
    const log = msg.room.tribute || [];
    const anti = log.find((x) => x.type === 'anti_tribute');
    if (anti && _shownAntiKey !== msg.room.id + ':' + msg.room.roundNo) {
      _shownAntiKey = msg.room.id + ':' + msg.room.roundNo;
      showTributeFx(log);
    }
  }
  switch (msg.type) {
    case 'hello':
      break;
    case 'rooms':
      renderRooms(msg.rooms);
      break;
    case 'room_created':
      currentRoomId = msg.roomId;
      leftRoom = false;
      // 记住当前房间：页面刷新后靠它自动重连回牌桌
      try { sessionStorage.setItem('muse_room', currentRoomId); } catch {}
      break;
    case 'tribute_step':
    case 'tribute_done':
      showTributeFx(msg.room && msg.room.tribute);
      break;
    case 'game_started':
      document.querySelectorAll('.result-mask').forEach((n) => n.remove());
      _nextPending = null;
      toast('牌局开始');
      break;
    case 'game_finished':
      showResult(msg.room);
      break;
    case 'analysis':
      renderAnalysis(msg.data);
      break;
    case 'room_dissolved':
      if (roomState && roomState.id === msg.roomId) {
        roomState = null;
        currentRoomId = null;
        try { sessionStorage.removeItem('muse_room'); } catch {}
        showView('lobby');
        toast('房间已解散', 2600);
        sendWS({ type: 'list_rooms' });
      }
      break;
    case 'info':
      toast(msg.message, 3000);
      break;
    case 'error':
      toast(msg.message, 2800);
      if (_nextPending?.btn?.isConnected) {
        _nextPending.btn.disabled = false;
        _nextPending.btn.textContent = '重试：开始下一局';
      }
      _nextPending = null;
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

// 供账户菜单里的「游戏设置」读写（account-ui.js 调用）
window.MuseTiers = {
  list: AI_TIERS,
  get: () => AI_TIERS.find((t) => t.id === aiTier) || AI_TIERS[3],
  set: (id) => {
    const n = Math.max(1, Math.min(5, Number(id) || 4));
    aiTier = n;
    localStorage.setItem('aiTier', String(n));
    if (typeof renderTierPicker === 'function') renderTierPicker();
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
    };
  });
}

$('#btn-create').onclick = () => {
  sendWS({ type: 'create_room', level: '2', aiTier });
};

$('#btn-dissolve').onclick = () => {
  if (!currentRoomId) return;
  if (!confirm('解散后房间消失、本场进度不保留。确定解散？')) return;
  sendWS({ type: 'dissolve_room', roomId: currentRoomId });
};

$('#btn-suspend').onclick = () => {
  if (!currentRoomId) return;
  const between = roomState && roomState.status === 'finished';
  const msg = between
    ? '封盘后本场进度会保存（打几、第几局都在），随时回来接着打。确定封盘？'
    : '封盘后本局暂停，AI 也会停下，随时可以恢复继续。确定封盘？';
  if (!confirm(msg)) return;
  sendWS({ type: 'suspend_room', roomId: currentRoomId });
};

$('#btn-resume').onclick = () => {
  if (!currentRoomId) return;
  sendWS({ type: 'resume_room', roomId: currentRoomId });
};

$('#btn-refresh').onclick = () => {
  sendWS({ type: 'list_rooms' });
  loadRankings();
};

// 结束态：牌桌上的「下一局」按钮（关掉战果面板后仍可继续）
$('#btn-next').onclick = () => {
  const rid = roomState?.id || currentRoomId;
  if (!rid) return toast('房间信息丢失，请重进');
  const passed = !!roomState?.passed;
  const btn = $('#btn-next');
  btn.disabled = true;
  btn.textContent = '正在发牌…';
  sendWS({ type: passed ? 'restart_match' : 'next_game', roomId: rid });
  setTimeout(() => {
    if (btn.isConnected && btn.disabled) {
      btn.disabled = false;
      btn.textContent = passed ? '重试：再来一场' : '重试：开始下一局';
    }
  }, 5000);
};

function renderRooms(rooms) {
  const el = $('#room-list');
  if (!rooms.length) {
    el.innerHTML = '<div class="empty">还没有房间，点上面「创建房间」开一桌</div>';
    return;
  }
  // 我参与的房间排前面，并标注身份 / 提供回到牌桌入口
  const sorted = [...rooms].sort((a, b) => (b.mine ? 1 : 0) - (a.mine ? 1 : 0));
  const seatName = ['东', '南', '西', '北'];
  el.innerHTML = sorted
    .map(
      (r) => {
        const statusText = r.paused ? '已封盘' : r.status === 'playing' ? '进行中'
          : r.status === 'finished' ? '一局结束 · 等下一局' : '等待中';
        const mineTag = r.mine
          ? `<span class="room-mine">我参与 · ${seatName[r.mySeat] || ''}${r.mySeat === 0 ? '(房主)' : ''}</span>`
          : '';
        // 按钮状态：能进的才可点，进不去的直接说明原因，不再让人白点一次
        let btnText, btnAttr = '';
        if (r.canResume) btnText = '恢复牌局';
        else if (r.mine) btnText = '回到牌桌';
        else if (r.paused) { btnText = '已封盘'; btnAttr = ' disabled'; }
        else if (r.status === 'playing') { btnText = '对局中'; btnAttr = ' disabled'; }
        else if (r.status === 'finished') { btnText = '等下一局'; btnAttr = ' disabled'; }
        else if (r.full) { btnText = '已满'; btnAttr = ' disabled'; }
        else btnText = '加入';
        // 满员时在标题旁给个提示，和按钮状态对应
        const fullTag = r.full && !r.mine ? '<span class="room-full">满</span>' : '';
        return `
    <div class="room-item${r.mine ? ' mine' : ''}">
      <div class="info">
        <div class="title">房间 ${r.id.replace('room_', '')} · 打 ${r.level} ${mineTag}${fullTag}</div>
        <div class="meta">${statusText} · 在座 ${r.players}/4 人（真人 ${r.humans}）</div>
      </div>
      <button data-join="${r.id}"${r.canResume ? ' data-resume="1"' : ''}${btnAttr}>${btnText}</button>
    </div>`;
      }
    )
    .join('');
  el.querySelectorAll('[data-join]:not([disabled])').forEach((b) => {
    b.onclick = () => {
      currentRoomId = b.dataset.join;
      leftRoom = false;
      try { sessionStorage.setItem('muse_room', currentRoomId); } catch {}
      sendWS({ type: 'join_room', roomId: currentRoomId });
      // 「恢复牌局」一步到位：进房后接着解封，不用进去再点一次
      if (b.dataset.resume === '1') sendWS({ type: 'resume_room', roomId: currentRoomId });
    };
  });
}

function loadRankings() {
  api('/api/rankings?game=guandan')
    .then((d) => {
      const el = $('#rank-list');
      if (!d.rankings.length) return (el.innerHTML = '<div class="empty">还没有战绩</div>');
      el.innerHTML = d.rankings
        .map(
          (r, i) => `
        <div class="rank-item">
          <span class="idx ${i === 0 ? 'top1' : ''}">${i + 1}</span>
          <span class="nm">${r.nickname}</span>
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
  };
});

function loadMyMatches() {
  api('/api/matches')
    .then((d) => {
      const el = $('#match-list');
      if (!d.matches.length) return (el.innerHTML = '<div class="empty">还没有对局记录</div>');
      el.innerHTML = d.matches
        .map((m) => {
          const rank = m.finish_rank;
          const res = rank === 1 ? '头游' : rank === 2 ? '二游' : rank === 3 ? '三游' : '末游';
          return `<div class="match-item" data-mid="${m.id}">
            <div class="grow">
              <div>第 ${m.id} 局 · ${res}</div>
              <div class="sub">${(m.started_at || '').slice(0, 16)}</div>
            </div>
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

/* ---------- 牌桌 ---------- */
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
  const seatName = ['东', '南', '西', '北'];
  const mine = g.mySeat === t.from;
  bar.style.display = '';
  // 倒计时（服务端给绝对 deadline，避免重连后错乱）
  let cd = '';
  if (mine && g.tributeDeadline) {
    const sec = Math.max(0, Math.ceil((g.tributeDeadline - Date.now()) / 1000));
    cd = `<span class="tb-cd">${sec}s</span>`;
    clearTimeout(_tributeCdTimer);
    _tributeCdTimer = setTimeout(() => renderTable(), 1000);  // 每秒重绘刷新数字
  }
  if (mine) {
    const give = t.kind === 'tribute';
    bar.innerHTML = `<span class="tb-tag">${give ? '进贡' : '还贡'}</span>` +
      `<span>给<b>${seatName[t.to]}</b>家一张${give ? '牌（红桃级牌除外）' : '不大于 10 的牌（不含级牌与王）'}</span>` + cd;
  } else {
    bar.innerHTML = `<span class="tb-tag wait">等待</span>` +
      `<span>${seatName[t.from]}家正在${t.kind === 'tribute' ? '进贡' : '还贡'}给${seatName[t.to]}家…</span>`;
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

  // 每次进入任何模式都先复位文本，避免进贡阶段改过的「确定还贡」残留到出牌阶段
  play.textContent = '出牌';
  if (next) next.textContent = '下一局';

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
      next.textContent = opts.label || '开始下一局';
    }
  } else {
    // 对局中：出牌/不要/提示始终显示
    start.style.display = 'none';
    play.style.display = '';
    pass.style.display = '';
    hint.style.display = '';
    if (next) next.style.display = 'none';
    play.disabled = !opts.isMyTurn;
    pass.disabled = !(opts.isMyTurn && opts.hasLastPlay);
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
  const seatName = ['东', '南', '西', '北'];
  const anti = log.find((x) => x.type === 'anti_tribute');
  if (anti) {
    box.innerHTML = `<div class="fx-card">抗贡成功！<small>头游先出</small></div>`;
  } else {
    const last = log.slice(-2).map((x) => {
      const c = x.card ? `${x.card.rank}${x.card.suit}` : '';
      if (x.type === 'tribute') return `${seatName[x.from]} → ${seatName[x.to]} 进贡 ${c}`;
      return `${seatName[x.to]} 还贡 ${c}`;
    }).join('<br>');
    box.innerHTML = `<div class="fx-card">${last}</div>`;
  }
  box.classList.remove('show');
  void box.offsetWidth;  // 触发重排以重启动画
  box.classList.add('show');
  clearTimeout(_tributeFxTimer);
  _tributeFxTimer = setTimeout(() => { box.classList.remove('show'); }, 2600);
}

function renderTable() {
  if (!roomState) return;
  showView('table');

  // 解散按钮：仅房主可见，且对局中不显示（要先封盘）。
  // 必须放在各个 return 分支之前，否则等待/封盘状态下永远执行不到。
  const dbx = $('#btn-dissolve');
  if (dbx) {
    const isHost = Number(roomState.hostId) === Number(USER && USER.id);
    dbx.style.display = isHost && roomState.status !== 'playing' ? '' : 'none';
  }

  if (roomState.status === 'waiting') {
    $('#table-status').textContent = '等待开始';
    $('#table-wrap')?.classList.add('waiting-mode');
    const occupied = roomState.seats.filter((s) => s.occupied).length;
    renderWaiting(occupied);
    setButtons('waiting');
    return;
  }
  $('#table-wrap')?.classList.remove('waiting-mode');

  // ── 封盘：保留牌桌画面，盖一层遮罩，只留「恢复牌局」
  const mask = $('#paused-mask');
  if (roomState.status === 'paused') {
    $('#table-status').textContent = '已封盘';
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
    $('#table-status').textContent = '已封盘';   // 必须在渲染之后，否则被覆盖
    setButtons('paused');
    return;
  }
  if (mask) mask.style.display = 'none';
  const sb2 = $('#btn-suspend');
  // 局中和局间都能封盘：局间封盘保住的是整场进度（打几、第几局、下局进贡）
  if (sb2) {
    sb2.style.display =
      roomState.status === 'playing' || roomState.status === 'finished' ? '' : 'none';
    sb2.textContent = roomState.status === 'finished' ? '封盘收工' : '封盘';
  }

  renderTableBody();
}

// 牌桌主体（封盘时也照常画，只是盖遮罩）
// 下一局打的级数属于哪一方：赢了的那一队升级，下一局就打它家的级
function ownerOfNext(g) {
  const myTeam = g && g.mySeat >= 0 ? Number(g.mySeat) % 2 : -1;
  if (myTeam < 0) return '';
  return Number(g.lastWinTeam) === myTeam ? '我方' : '对方';
}

// 双方级数条：以「我」为基准，左我方、右对方；本局打的那一级金色高亮
function renderLevelBar(g) {
  const bar = $('#level-bar');
  if (!bar) return;
  const tl = (g && g.teamLevels) || [];
  if (tl.length !== 2) { bar.style.display = 'none'; return; }
  bar.style.display = '';

  const myTeam = g.mySeat >= 0 ? Number(g.mySeat) % 2 : -1;
  // 旁观者看不到「我方」，退回东西 / 南北的说法
  const mineName = myTeam >= 0 ? '我方' : '东西';
  const rivalName = myTeam >= 0 ? '对方' : '南北';
  const mineLv = myTeam >= 0 ? tl[myTeam] : tl[0];
  const rivalLv = myTeam >= 0 ? tl[1 - myTeam] : tl[1];
  const cur = String(g.level ?? '');
  const mark = (lv) => (String(lv) === cur ? ' act' : '');

  bar.innerHTML =
    `<span class="lv-side${mark(mineLv)}"><i>${mineName}</i><b>${mineLv}</b></span>` +
    `<span class="lv-sep"></span>` +
    `<span class="lv-side${mark(rivalLv)}"><b>${rivalLv}</b><i>${rivalName}</i></span>`;
}

function renderTableBody() {
  const g = roomState;
  // 顶栏：只留局数，双方级数交给顶栏下方的级数条
  const tl = g.teamLevels || [];
  const lvText = g.roundNo ? `第${g.roundNo}局` : `打${g.level}`;
  $('#table-level').textContent = lvText;
  renderLevelBar(g);
  $('#table-status').textContent =
    g.mySeat >= 0 && g.currentSeat === g.mySeat ? '轮到你出' : '等待他人';

  // 座位：以「我」为基准重新排布
  renderSeats(g);
  renderSelfSeat(g);

  // 桌面上的牌
  renderLastPlay(g.lastPlay);
  renderMyHand(g.myHand || []);

  // 进贡阶段优先于其它状态：手牌仍可点选，确认按钮提交进贡/还贡
  const tributeKind = renderTribute(g);
  if (tributeKind) {
    $('#table-status').textContent = tributeKind === 'tribute' ? '轮到你进贡' : '轮到你还贡';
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
    $('#table-status').textContent = passed ? '已通关' : '本局结束';
    setButtons('finished', {
      label: passed ? '再来一场（重新从 2 打起）' : `开始下一局 · 打${ownerOfNext(g)}${g.nextLevel || g.level}`,
    });
    return;
  }

  const isMyTurn = g.mySeat >= 0 && g.currentSeat === g.mySeat;
  setButtons('playing', { isMyTurn, hasLastPlay: !!g.lastPlay });

  // 换手或牌面变化后自动收起分析，避免残留上一手建议
  if (!isMyTurn) closeAnalysis();
  else if (_lastAnalyzedHand && _lastAnalyzedHand !== g.myHand?.length) closeAnalysis();
  _lastAnalyzedHand = g.myHand?.length ?? null;
}

function closeAnalysis() {
  if (_analysisShown) {
    $('#analysis').style.display = 'none';
    _analysisShown = false;
  }
}

function renderSeats(g) {
  const box = document.querySelector('.seats');
  if (!box) return;
  const me = g.mySeat;
  const relOf = (seat) => (me >= 0 ? ((seat - me + 4) % 4) : seat);

  // 四方牌桌：上＝对面(2)，左＝上家(3)，右＝下家(1)，下＝我（由 self-seat 渲染）
  // 逆时针出牌：我(下) → 右 → 上 → 左 → 我
  const POS = { 2: 'pos-top', 3: 'pos-left', 1: 'pos-right' };
  let html = '';
  for (const rel of [3, 2, 1]) {
    const s = g.seats.find((x) => relOf(x.seat) === rel);
    const pos = POS[rel];
    if (!s) { html += `<div class="seat ${pos} empty"></div>`; continue; }
    html += seatBlock(s, g, rel, pos);
  }
  box.innerHTML = html;
}

const RANK_LABEL = { 1: '头游', 2: '二游', 3: '三游', 4: '末游' };

function seatBlock(s, g, rel, pos) {
  const rawRank = g.finishRank?.[s.seat];
  const rank = rawRank ? Number(rawRank) : 0;
  const active = g.currentSeat === s.seat ? ' active' : '';
  const isPartner = rel === 2;
  const done = rank > 0;
  const cls = ['seat', pos || '', isPartner ? 'partner' : '', done ? 'done' : '']
    .filter(Boolean)
    .join(' ');

  // 名次标识：头游/二游/三游/末游
  let sub;
  if (done) {
    sub = `<span class="rank-tag r${rank}">${RANK_LABEL[rank] || '第' + rank + '名'}</span>`;
  } else if (s.occupied) {
    sub = `剩 ${s.cardCount ?? '-'} 张`;
  } else {
    sub = '空位';
  }

  // 自己的出牌不在这里重复（手牌区已体现），只显示对手
  const played = s.seat === (g.mySeat ?? -1) ? null : g.seatPlays?.[s.seat];

  // 本局结束后：摊牌，把这家剩下的牌亮在自己面前
  const reveal = g.revealedHands?.[s.seat];
  let playHtml = '<div class="seat-play"></div>';
  if (reveal && reveal.length) {
    playHtml = `<div class="seat-play reveal">${reveal.map(miniCard).join('')}</div>`;
  } else if (played && played.cards && played.cards.length) {
    // 出完牌（头游等）的最后一手也要留着显示，直到本圈走完 seatPlays 被清空
    // 加「最后一手」角标，方便确认加载的是新版本
    playHtml = `<div class="seat-play${done ? ' finished' : ''}">${done ? '<span class="last-tag">最后一手</span>' : ''}${played.cards.map(miniCard).join('')}</div>`;
  } else if (!done && played && played.passed) {
    playHtml = '<div class="seat-play"><span class="tag">不要</span></div>';
  }

  return `<div class="${cls}${active}" data-seat="${s.seat}">
    <div class="avatar">${avatarHtml(s)}${done ? `<span class="rank-badge">${rank}</span>` : ''}</div>
    <div class="pname">${s.name || '空位'}${s.isAI ? ' 🤖' : ''}${isPartner ? ' 队友' : ''}</div>
    <div class="pcount">${sub}</div>
    ${playHtml}
  </div>`;
}

// 自己的座位条：牌桌上方只画三家对手，自己固定在最下方
// 座位头像：真人用账户里挑的表情，AI 没有账号就退回昵称首字
function avatarHtml(s) {
  if (s && s.avatar && !s.isAI) return `<span class="av-emoji">${s.avatar}</span>`;
  return (s && s.name ? String(s.name).slice(0, 1) : '?');
}

function renderSelfSeat(g) {
  const box = $('#self-seat');
  if (!box) return;
  const mySeat = g.mySeat ?? -1;
  if (mySeat < 0) {
    box.innerHTML = '';
    return;
  }
  const me = (g.seats || []).find((x) => x.seat === mySeat) || { seat: mySeat };
  const rawRank = g.finishRank?.[mySeat];
  const rank = rawRank ? Number(rawRank) : 0;
  const isMyTurn = g.currentSeat === mySeat && !rank;
  const count = g.myHand ? g.myHand.length : me.cardCount;

  let status;
  if (rank) {
    status = `<span class="rank-tag r${rank}">${RANK_LABEL[rank] || '第' + rank + '名'}</span>`;
  } else {
    // 「轮到你出」顶部状态栏已有，这里只留张数；轮到我时靠金色边框提示
    status = `剩 ${count ?? '-'} 张`;
  }

  // 我这一手打出的牌，同样列在自己面前
  const mine = g.seatPlays?.[mySeat];
  let playHtml = '';
  if (mine && mine.cards && mine.cards.length) {
    // 自己出完（头游等）也保留最后一手牌展示
    playHtml = `<div class="self-play${rank ? ' finished' : ''}">${mine.cards.map(miniCard).join('')}</div>`;
  } else if (!rank && mine && mine.passed) {
    playHtml = '<div class="self-play"><span class="tag">不要</span></div>';
  }

  box.innerHTML = `<div class="self-chip${rank ? ' done' : ''}${isMyTurn ? ' active' : ''}">
    <span class="self-avatar">${me.avatar && !me.isAI ? `<span class="av-emoji">${me.avatar}</span>` : (me.name || '我').slice(0, 1)}</span>
    <span class="self-name">${me.name || '我'}</span>
    <span class="self-status">${status}</span>
  </div>${playHtml}`;
}

function miniCard(c) {
  if (c.isJoker) return `<div class="mini ${c.isBig ? 'red' : ''}">${c.rank}<span>王</span></div>`;
  const red = (c.suit === '♥' || c.suit === '♦') ? ' red' : '';
  return `<div class="mini${red}">${c.rank}<span>${c.suit}</span></div>`;
}

function renderWaiting(occupied) {
  const el = $('#last-play');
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
      label += ` ${s.name || ''}${s.isAI ? '🤖' : ''}`;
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
    return `<div class="${cls}" data-pick="${s.seat}">
      <div class="sp-nm">${label}</div>
      <div class="sp-sub">${sub}</div>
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
  const isRed = c.suit === '♥' || c.suit === '♦';
  if (c.isJoker) {
    return `<div class="card joker ${c.isBig ? 'red' : ''}" data-idx="${idx}">${c.rank}<br>王</div>`;
  }
  return `<div class="card ${isRed ? 'red' : ''}" data-idx="${idx}">
    <div>${c.rank}</div><div class="suit">${c.suit}</div>
  </div>`;
}


function renderMyHand(hand) {
  const el = $('#myhand');
  if (!hand) return (el.innerHTML = '');
  const sorted = [...hand].sort((a, b) => cardSortVal(b) - cardSortVal(a));

  // 清理已不在手牌里的选中项
  const ids = new Set(sorted.map((c) => c.id));
  for (const k of [...selected]) if (!ids.has(k)) selected.delete(k);

  // 手牌没变就不重绘，避免点击状态被 AI 走牌刷掉
  const sig = sorted.map((c) => c.id).join(',');
  if (el.dataset.sig === sig) {
    // 只同步高亮
    el.querySelectorAll('.card').forEach((node, i) => {
      node.classList.toggle('selected', selected.has(sorted[i].id));
    });
    return;
  }
  el.dataset.sig = sig;

  el.innerHTML = sorted.map((c, i) => cardHTML(c, i, true)).join('');
  el.querySelectorAll('.card').forEach((node, i) => {
    const card = sorted[i];
    node.classList.toggle('selected', selected.has(card.id));
    node.onclick = () => {
      if (selected.has(card.id)) {
        selected.delete(card.id);
        node.classList.remove('selected');
      } else {
        selected.add(card.id);
        node.classList.add('selected');
      }
    };
  });
}

function cardSortVal(c) {
  if (c.isJoker) return c.isBig ? 1000 : 900;
  if (c.rank === roomState?.level) return 800;
  return '23456789'.indexOf(c.rank) >= 0 ? +c.rank : ['10','J','Q','K','A'].indexOf(c.rank) + 10;
}

// 桌面中央：只作「需要压什么」的紧凑提示，牌面一律画在各家自己面前
function renderLastPlay(lp) {
  const el = $('#last-play');
  if (!el) return;
  if (!lp) {
    el.innerHTML = '<div class="label">等待出牌</div>';
    return;
  }
  const seatName = roomState?.seats?.find((s) => s.seat === lp.seat)?.name || '上家';
  el.innerHTML = `<div class="label">待压 · ${seatName}：${lp.info?.label || ''}</div>`;
}

$('#btn-start').onclick = () => {
  if (!roomState) return;
  sendWS({ type: 'start_game', roomId: roomState.id });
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
  sendWS({ type: 'play_cards', roomId: roomState.id, cards });
  selected.clear();
  closeAnalysis();
};

$('#btn-pass').onclick = () => {
  if (!roomState) return;
  sendWS({ type: 'pass', roomId: roomState.id });
  selected.clear();
  closeAnalysis();
};

$('#btn-hint').onclick = () => {
  if (!roomState) return;
  if (roomState.currentSeat !== roomState.mySeat) return toast('只能在你自己的回合分析');
  sendWS({ type: 'analysis', roomId: roomState.id });
};

$('#btn-analyze-close').onclick = () => {
  $('#analysis').style.display = 'none';
};

$('#btn-leave').onclick = () => {
  if (roomState) {
    const paused = roomState.status === 'paused';
    const keep = paused || roomState.status === 'playing'
      || (roomState.status === 'finished' && (roomState.roundNo || 0) > 0);
    const msg = paused
      ? '这一场已封盘，退出后进度和座位都保留，回大厅点「恢复牌局」就能接着打。确定退出？'
      : keep
        ? '退出会自动封盘，这一场的进度保留，回大厅点「恢复牌局」就能接着打。确定退出？'
        : '退出后会腾出你的座位；如果房间里没有真人了，房间会被回收。确定退出？';
    if (!confirm(msg)) return;
    sendWS({ type: 'leave_room', roomId: roomState.id });
  }
  roomState = null;
  currentRoomId = null;
  leftRoom = true;   // 已主动离开：别再被房间广播拽回牌桌
  try { sessionStorage.removeItem('muse_room'); } catch {}
  showView('lobby');
};

function renderAnalysis(d) {
  const el = $('#analysis-body');
  const counts = d.counts.map((c, i) => `${['东','南','西','北'][i]}${c}`).join(' · ');
  let html = `剩余牌数：${counts}<br>`;
  if (d.isLead) {
    html += `<span class="tag">你现在是领出方</span>，可以自由出任何牌型。<br>`;
  } else if (d.prevInfo) {
    html += `上家出了【${d.prevInfo.label}】，你需要更大的同类型牌或炸弹。<br>`;
  }
  if (d.suggestion && d.suggestion.length) {
    html += `<span class="tag">建议：</span>出 ${d.suggestion.map((c) => (c.isJoker ? c.rank + '王' : c.suit + c.rank)).join(' ')}`;
  } else {
    html += '<span class="tag">建议：</span>这手要不起，建议「不要」';
  }
  el.innerHTML = html;
  $('#analysis').style.display = 'block';
  _analysisShown = true;
}

/* ---------- 复盘 ---------- */
async function openReplay(matchId) {
  try {
    replayData = await api(`/api/matches/${matchId}`);
    replayStep = replayData.actions.length;
    showView('replay');
    renderReplay();
  } catch (e) {
    toast(e.message);
  }
}

function renderReplay() {
  if (!replayData) return;
  const actions = replayData.actions.slice(0, replayStep);
  const el = $('#replay-feed');
  const seatNames = {};
  replayData.players.forEach((p) => (seatNames[p.seat] = p.display_name));
  el.innerHTML = actions
    .map((a) => {
      const nm = seatNames[a.seat] || `座${a.seat}`;
      let text = '';
      const payload = JSON.parse(a.payload || '{}');
      if (a.action === 'play') text = `出牌 ${(payload.cards || []).map((id) => id.split('_')[0]).join(' ')}`;
      else if (a.action === 'pass') text = '不要';
      else if (a.action === 'finish') text = `出完 · 第 ${payload.rank ?? ''} 名`;
      return `<div class="replay-line"><span class="seatname">${nm}</span>：${text}</div>`;
    })
    .join('');
  $('#replay-progress').textContent = `${replayStep} / ${replayData.actions.length}`;
  el.scrollTop = el.scrollHeight;
}

$('#btn-replay-prev').onclick = () => {
  if (replayStep > 0) replayStep--;
  renderReplay();
};
$('#btn-replay-next').onclick = () => {
  if (replayData && replayStep < replayData.actions.length) replayStep++;
  renderReplay();
};
$('#btn-back').onclick = () => showView('lobby');

/* ---------- 启动 ---------- */
(async function init() {
  if (TOKEN) {
    try {
      const d = await api('/api/auth/me');
      USER = d.user;
      enterLobby();
      return;
    } catch {
      TOKEN = '';
    }
  }
  showView('login');
})();

/* ---------- 终局结算 ---------- */
let _nextPending = null;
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

  const rows = [1, 2, 3, 4]
    .map((rk) => {
      const seat = Object.keys(rankOf).find((k) => rankOf[k] === rk);
      if (seat === undefined) return '';
      const sNum = Number(seat);
      const name = g.seats.find((x) => x.seat === sNum)?.name || '座位' + sNum;
      const isMe = sNum === mySeat;
      const win = isMyTeam(sNum);
      return `<div class="result-row ${win ? 'win' : ''}">
        <span class="rk">${rk}</span>
        <span class="rn">${name}${isMe ? '（你）' : ''}${win ? ' 🏅' : ''}</span>
        <span class="rt">${rankName[rk] || ''}</span>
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

  const mask = document.createElement('div');
  mask.className = 'result-mask';
  if (passed) {
    mask.innerHTML = `<div class="result-card">
      <h2>🏆 通关！</h2>
      <div class="rsub">${myTeam === winTeam ? '你们' : '对方'}过 A 通关，本场到此结束</div>
      ${rows}
      ${teamLine}
      <button class="result-next">再来一场（重新从 2 打起）</button>
      <button class="result-close ghost-link">先看看牌桌</button>
    </div>`;
  } else {
    mask.innerHTML = `<div class="result-card">
      <h2>${title}</h2>
      <div class="rsub">${sub}</div>
      ${rows}
      ${teamLine}
      <button class="result-next">开始下一局 · 打${ownerOfNext(g)}${nextLv}</button>
      <button class="result-close ghost-link">先看看牌桌</button>
    </div>`;
  }

  mask.querySelector('.result-close').onclick = () => mask.remove();
  const nextBtn = mask.querySelector('.result-next');
  if (nextBtn) {
    const retryText = passed ? '重试：再来一场' : '重试：开始下一局';
    nextBtn.onclick = () => {
      const rid = roomState?.id || currentRoomId;
      if (!rid) return toast('房间信息丢失，请重进');
      nextBtn.disabled = true;
      nextBtn.textContent = '正在发牌…';
      _nextPending = { btn: nextBtn };
      sendWS({ type: passed ? 'restart_match' : 'next_game', roomId: rid });
      setTimeout(() => {
        if (nextBtn.isConnected && nextBtn.disabled) {
          nextBtn.disabled = false;
          nextBtn.textContent = retryText;
        }
      }, 5000);
    };
  }
  document.body.appendChild(mask);
}
