// 管理后台前端：登录 → 调 /api/admin/*，仅管理员可用。
// 身份服务端判定，前端只根据 /me 返回决定是否显示"增减管理员"按钮。
(function () {
  'use strict';
  var TOKEN_KEY = 'muse_token';
  var token = localStorage.getItem(TOKEN_KEY) || '';
  var me = null;
  var PAGE = 50;

  var $ = function (s) { return document.querySelector(s); };
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function qs(o) {
    return Object.keys(o).filter(function (k) { return o[k] !== '' && o[k] != null; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&');
  }
  function clip(s, n) { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; }
  function stext(v) {
    if (v == null) return '';
    if (typeof v === 'object') { try { return JSON.stringify(v); } catch (e) { return String(v); } }
    return String(v);
  }
  // 时间统一：服务端 epoch ms 用 Date；ISO 用 Date；SQLite 'YYYY-MM-DD HH:MM:SS' 按 UTC 解析。
  // 返回已 esc 的字符串，渲染时不要再包 esc。
  var SQLITE_TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;
  function fmtTime(v) {
    if (v == null || v === '') return '—';
    var d = null;
    if (typeof v === 'number') d = new Date(v);
    else if (typeof v === 'string') {
      var s = v.trim();
      if (/^\d{10,13}$/.test(s)) d = new Date(Number(s) * (s.length === 10 ? 1000 : 1));
      else if (SQLITE_TS.test(s)) d = new Date(s.replace(' ', 'T') + 'Z');
      else d = new Date(s);
    }
    if (!d || isNaN(d.getTime())) return esc(v);
    return esc(d.toLocaleString());
  }
  function fmtDuration(sec) {
    if (sec == null || sec === '' || !isFinite(Number(sec))) return '—';
    var s = Math.round(Number(sec)), m = Math.floor(s / 60);
    return m + '分' + (s % 60) + '秒';
  }
  function fmtPct(v) {
    if (v == null || v === '' || !isFinite(Number(v))) return '—';
    var n = Number(v);
    if (n >= 0 && n <= 1) n *= 100;
    return n.toFixed(1) + '%';
  }
  function pctOf(a, b) {
    a = Number(a) || 0; b = Number(b) || 0;
    return b > 0 && a <= b ? (100 * a / b).toFixed(1) + '%' : '—';
  }

  // 动作中文名：覆盖 spec §3 全部事件与 admin_audit 动作；未知 action 原样显示。
  var ACTIVITY_ACTIONS = {
    user_register: '注册账号', guest_create: '创建游客', guest_claim: '认领游客',
    login_failed: '登录失败', login_banned: '封禁登录', nickname_change: '修改昵称',
    avatar_change: '更换头像', password_change: '修改密码', email_bind: '绑定邮箱',
    email_code_send: '发送邮箱验证码', email_code_verify_failed: '邮箱验证码错误',
    password_reset: '重置密码', session_kick: '踢下线', account_delete: '注销账号',
    room_create: '创建房间', room_join: '加入房间', room_leave: '离开房间',
    room_dissolve: '解散房间', room_kick: '踢出房间', room_transfer_host: '转让房主',
    room_suspend: '封盘', room_resume: '解封盘', room_settings_change: '修改房间设置',
    match_start: '对局开始', match_finish: '对局结束', session_pass: '过A',
    jiuling_settle: '酒令分结算', orphan_match_cleanup: '清理孤儿对局',
    room_sweep: '房间巡检', app_launch: '启动应用'
  };
  var AUDIT_ACTIONS = {
    mark_test: '标记测试号', unmark_test: '取消测试号', ban: '封禁账号', unban: '解封账号',
    grant_admin: '设为管理员', revoke_admin: '撤销管理员', set_announcement: '更新公告',
    kick_user: '踢下线', delete_room: '解散房间', announcement_set: '更新公告'
  };
  var ACTION_NAMES = Object.assign({}, ACTIVITY_ACTIONS, AUDIT_ACTIONS);
  var CATEGORY_NAMES = { account: '账号', room: '房间', match: '对局', system: '系统' };
  var TARGET_NAMES = { user: '用户', room: '房间', match: '对局', session: '会话', system: '系统' };
  var DETAIL_KEYS = {
    before: '变更前', after: '变更后', reason: '原因', seat: '座位', ip: 'IP',
    roomId: '房间', level: '等级', nickname: '昵称', avatar: '头像', status: '状态',
    content: '内容', count: '数量', duration: '时长', winner: '头游', score: '酒令分'
  };
  // 前端二次过滤敏感键（与后端 safeDetail 同口径），绝不展示明文凭据/邮箱/手牌。
  var SENSITIVE = /pass|pwd|code|token|secret|email|card|hand|tribute|cookie/i;

  function actionName(a) { return ACTION_NAMES[a] || a || '—'; }
  function parseDetail(raw) {
    if (raw == null || raw === '') return null;
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(String(raw)); } catch (e) { return String(raw); }
  }
  function cleanDetail(v, depth) {
    if (v == null) return null;
    if (depth > 3) return clip(stext(v), 100);
    if (Array.isArray(v)) return v.slice(0, 8).map(function (x) { return cleanDetail(x, depth + 1); });
    if (typeof v === 'object') {
      var o = {};
      Object.keys(v).forEach(function (k) {
        if (SENSITIVE.test(k)) return;
        o[k] = cleanDetail(v[k], depth + 1);
      });
      return o;
    }
    return typeof v === 'string' ? clip(v, 120) : v;
  }
  function detailHtml(raw) {
    var d = parseDetail(raw);
    if (d == null || d === '') return '';
    if (typeof d !== 'object' || Array.isArray(d)) {
      return '<div class="ad-detail">' + esc(clip(String(d), 180)) + '</div>';
    }
    d = cleanDetail(d, 0);
    var parts = [];
    Object.keys(d).forEach(function (k) {
      var v = d[k];
      if (v == null || v === '') return;
      parts.push('<span class="ad-detail-kv"><b>' + esc(DETAIL_KEYS[k] || k) + '</b>' +
        esc(clip(stext(v), 100)) + '</span>');
    });
    return parts.length ? '<div class="ad-detail">' + parts.join('') + '</div>' : '';
  }
  function fillActionSelect(selId, actions, defaults) {
    var sel = $(selId);
    if (!sel) return;
    var cur = sel.value, all = {};
    (defaults || []).forEach(function (k) { all[k] = ACTION_NAMES[k] || k; });
    (actions || []).forEach(function (a) { if (a) all[a] = ACTION_NAMES[a] || a; });
    var html = '<option value="">全部动作</option>' + Object.keys(all).sort().map(function (k) {
      return '<option value="' + esc(k) + '">' + esc(all[k]) + ' · ' + esc(k) + '</option>';
    }).join('');
    if (cur && !all[cur]) html += '<option value="' + esc(cur) + '">' + esc(cur) + '</option>';
    sel.innerHTML = html;
    sel.value = cur || '';
  }
  function rangeFrom(selId) {
    var el = $(selId);
    if (!el) return '';
    if (el.value === 'today') { var d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
    if (el.value === 'd7') return Date.now() - 7 * 86400000;
    return '';
  }
  function markUpdated(id) {
    var el = $(id);
    if (el) el.textContent = '最后更新 ' + new Date().toLocaleTimeString();
  }
  var inLoadMore = false;
  function failList(boxSel, e) {
    var msg = (e && e.message) || '网络错误';
    if (!inLoadMore) toast('加载失败：' + msg, true);
    var box = $(boxSel);
    // 失败保留原列表，不清空；仅当列表为空时显示错误态
    if (box && !box.querySelector('.ad-row')) {
      box.innerHTML = '<div class="ad-empty err">加载失败：' + esc(msg) + '</div>';
    }
  }
  function loadingIfEmpty(boxSel) {
    var box = $(boxSel);
    if (box && !box.querySelector('.ad-row')) box.innerHTML = '<div class="ad-empty">加载中…</div>';
  }
  // 统一分页「加载更多」：loading / 失败 toast（保留原列表）/ 空态由各列表自行渲染
  function loadMore(btnId, callback) {
    var btn = $(btnId);
    if (!btn || btn.disabled) return;
    var label = btn.dataset.label || btn.textContent;
    btn.dataset.label = label;
    btn.disabled = true;
    btn.textContent = '加载中…';
    Promise.resolve().then(function () {
      inLoadMore = true;
      return callback();
    }).catch(function (e) {
      toast('加载失败：' + ((e && e.message) || '网络错误'), true);
    }).then(function () {
      inLoadMore = false;
      btn.disabled = false;
      btn.textContent = label;
    });
  }

  async function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({}, opts.headers || {}, { Authorization: 'Bearer ' + token });
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    var r = await fetch('/api/admin' + path, opts);
    var data = {};
    try { data = await r.json(); } catch (e) {}
    if (r.status === 401 || r.status === 403) { logout(); throw new Error(data.error || '无权限'); }
    if (!r.ok) throw new Error(data.error || '请求失败');
    return data;
  }

  // 古风确认弹窗：替代浏览器原生 confirm（白底英文按钮跟贵酱主题不搭）。
  // 点遮罩 / Esc = 取消，确定键金色实心。同主站牌桌uiConfirm同一套视觉。
  function uiConfirm(msg, opts) {
    opts = opts || {};
    var mask = $('#ad-modal-mask'), titleEl = $('#ad-modal-title'), msgEl = $('#ad-modal-msg');
    var cancelBtn = $('#ad-modal-cancel'), okBtn = $('#ad-modal-ok');
    titleEl.textContent = opts.title || '请确认';
    msgEl.textContent = msg;
    cancelBtn.textContent = opts.cancelText || '取消';
    okBtn.textContent = opts.okText || '确定';
    mask.style.display = '';
    return new Promise(function (resolve) {
      var done = false;
      function close(val) {
        if (done) return;
        done = true;
        mask.style.display = 'none';
        cancelBtn.onclick = okBtn.onclick = mask.onclick = null;
        document.removeEventListener('keydown', onKey);
        resolve(val);
      }
      function onKey(e) { if (e.key === 'Escape') close(false); }
      cancelBtn.onclick = function () { close(false); };
      okBtn.onclick = function () { close(true); };
      mask.onclick = function (e) { if (e.target === mask) close(false); };
      document.addEventListener('keydown', onKey);
      okBtn.focus();
    });
  }

  var toastTimer = null;
  function toast(msg, err) {
    var el = $('#ad-toast');
    el.textContent = msg;
    el.classList.toggle('err', !!err);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, err ? 3200 : 2400);
  }

  function showLogin(msg) {
    $('#ad-login').style.display = 'flex';
    $('#ad-main').style.display = 'none';
    if (msg) $('#ad-login-msg').textContent = msg;
  }
  function showMain() {
    $('#ad-login').style.display = 'none';
    $('#ad-main').style.display = 'flex';
  }
  function logout() {
    token = ''; me = null;
    localStorage.removeItem(TOKEN_KEY);
    showLogin('');
  }

  async function login() {
    var u = $('#ad-user').value.trim();
    var p = $('#ad-pass').value;
    $('#ad-login-msg').textContent = '';
    if (!u || !p) { $('#ad-login-msg').textContent = '请输入用户名和密码'; return; }
    try {
      var r = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: p })
      });
      var d = await r.json();
      if (!r.ok) { $('#ad-login-msg').textContent = d.error || '登录失败'; return; }
      token = d.token;
      localStorage.setItem(TOKEN_KEY, token);
      await bootstrap();
    } catch (e) {
      $('#ad-login-msg').textContent = '网络错误';
    }
  }

  async function bootstrap() {
    try {
      me = await api('/me');
    } catch (e) { showLogin(e.message); return; }
    if (!me.admin) { showLogin('该账号不是管理员'); return; }
    $('#ad-who').textContent = (me.owner ? '主人' : '管理员') + ' · ' + (me.nickname || ('uid ' + me.uid));
    $('#ad-who').title = 'uid ' + me.uid;
    showMain();
    loadOverview(true);
    loadPlayers(true);
    loadAnnouncement();
  }

  function tag(label, cls) {
    return label ? '<span class="ad-tag ' + (cls || '') + '">' + esc(label) + '</span>' : '';
  }
  function card(label, val, cls, sub) {
    return '<div class="ad-metric ' + (cls ? esc(cls) : '') + '"><div class="ad-metric-v">' + esc(val ?? '—') + '</div>' +
      '<div class="ad-metric-l">' + esc(label) + '</div>' +
      (sub ? '<div class="ad-metric-sub">' + esc(sub) + '</div>' : '') + '</div>';
  }

  // ── 概览：指标卡 + 30 天柱状趋势 + 对局概览 + 核心漏斗 ──────────
  async function loadOverview(silent) {
    if (!silent) loadingIfEmpty('#ad-metrics');
    try {
      var d = await api('/stats');
      var t = d.totals || {}, td = d.today || {}, w = d.d7 || {}, d30 = d.d30 || {};
      $('#ad-metrics').innerHTML = [
        ['累计玩家', t.users, '', t.logins != null ? '累计登录 ' + t.logins : ''],
        ['今日新增', td.newUsers, 'good', '设备 ' + (td.newDevices ?? '—')],
        ['7日新增', w.newUsers, '', '设备 ' + (w.newDevices ?? '—')],
        ['30日新增', d30.newUsers, 'good', '设备 ' + (d30.newDevices ?? '—')],
        ['今日活跃账号', td.activeUsers, '', ''],
        ['7日活跃账号', w.activeUsers, '', ''],
        ['30日活跃账号', d30.activeUsers, 'good', ''],
        ['今日活跃设备', td.activeDevices, '', ''],
        ['7日活跃设备', w.activeDevices, '', ''],
        ['30日活跃设备', d30.activeDevices, '', ''],
        ['累计设备', t.devices, '', ''],
        ['累计登录', t.logins, '', ''],
        ['测试号', t.testUsers, 'warn', '']
      ].map(function (m) { return card(m[0], m[1], m[2], m[3]); }).join('');

      var byDay = d.byDay || [], max = 1;
      byDay.forEach(function (x) { max = Math.max(max, x.newUsers, x.activeUsers, x.activeDevices); });
      $('#ad-chart').innerHTML = byDay.length ? byDay.map(function (x) {
        var h1 = Math.round(x.newUsers / max * 100), h2 = Math.round(x.activeUsers / max * 100), h3 = Math.round(x.activeDevices / max * 100);
        return '<div class="ad-bar-col" title="' + esc(x.day) + ' 新增' + esc(x.newUsers) + ' 活号' + esc(x.activeUsers) + ' 活设备' + esc(x.activeDevices) + '">' +
          '<div class="ad-bar-nums"><b class="b1">' + esc(x.newUsers) + '</b><b class="b2">' + esc(x.activeUsers) + '</b><b class="b3">' + esc(x.activeDevices) + '</b></div>' +
          '<div class="ad-bars"><i class="b1" style="height:' + h1 + '%"></i><i class="b2" style="height:' + h2 + '%"></i><i class="b3" style="height:' + h3 + '%"></i></div>' +
          '<span>' + esc(String(x.day).slice(5)) + '</span></div>';
      }).join('') : '<div class="ad-empty">暂无数据</div>';

      var m = d.matches || {};
      var matchCards = [
        ['总对局', m.total ?? '—', '', ''],
        ['今日对局', m.today ?? '—', 'good', '完成 ' + (m.completedToday ?? '—')],
        ['7日对局', m.d7 ?? '—', '', '完成 ' + (m.completedD7 ?? '—')],
        ['平均时长', fmtDuration(m.avgDurationSec), '', ''],
        ['完成率', fmtPct(m.completionRate), '', ''],
        ['场均真人', m.humanShare != null ? Number(m.humanShare).toFixed(2).replace(/\.00$/, '') : '—', '', ''],
        ['过A场次', m.passedSessions ?? '—', 'good', ''],
        ['酒令分(发/耗)', (m.jiulingGranted ?? '—') + ' / ' + (m.jiulingSpent ?? '—'), '', '发放 / 消耗']
      ];
      if (m.jiulingBalance != null) matchCards.push(['酒令分余额', m.jiulingBalance, '', '']);
      $('#ad-match-metrics').innerHTML = matchCards.map(function (c) {
        return card(c[0], c[1], c[2], c[3]);
      }).join('');

      var f = d.funnel || {}, coverage = f.coverageOk !== false;
      var steps = [
        ['启动', f.launch, '启动去重 uid'],
        ['注册/试玩', f.users, '累计用户'],
        ['首局开始', f.firstStart, '至少一局已开始'],
        ['首局完成', f.firstDone, '至少一局已完成'],
        ['首胜', f.firstWin, '至少一次头游'],
        ['D1 回访', f.d1, '距注册 ≥1 自然日']
      ];
      var base = Math.max(Number(f.launch) || 0, Number(f.users) || 0, 1), prev = 0;
      var funnelHtml = steps.map(function (s, i) {
        var v = Number(s[1]) || 0;
        var pct = coverage ? (f.launch ? pctOf(v, f.launch) : '—') : (i === 0 ? '—' : pctOf(v, prev));
        prev = v;
        var width = Math.max(2, Math.round(v / base * 100));
        return '<div class="ad-funnel-step" title="' + esc(s[2]) + '">' +
          '<span class="ad-funnel-label">' + esc(s[0]) + '</span>' +
          '<span class="ad-funnel-track"><i style="width:' + width + '%"></i></span>' +
          '<span class="ad-funnel-num">' + esc(v) + ' <small>' + esc(coverage ? '占启动 ' : '占上一步 ') + esc(pct) + '</small></span>' +
          '</div>';
      }).join('');
      if (!coverage) funnelHtml += '<p class="ad-note warn">⚠ 埋点覆盖不足：启动去重数低于累计用户，口径失真，比例仅供参考。</p>';
      $('#ad-funnel').innerHTML = funnelHtml;
      markUpdated('#ad-overview-updated');
    } catch (e) { failList('#ad-metrics', e); }
  }

  // ── 登录记录 ────────────────────────────────────────────────
  var loginOffset = 0;
  async function loadLogins(reset) {
    if (reset) loginOffset = 0;
    var q = $('#ad-login-q').value.trim();
    var all = $('#ad-login-all').checked ? '1' : '0';
    loadingIfEmpty('#ad-logins');
    try {
      var d = await api('/logins?' + qs({ q: q, all: all, limit: PAGE, offset: loginOffset }));
      var box = $('#ad-logins');
      function bits(l) {
        var out = [];
        if (l.device) out.push('机型 ' + l.device);
        if (l.screen) out.push('屏幕 ' + l.screen + (l.dpr ? ' @' + l.dpr + 'x' : ''));
        if (l.lang) out.push('语言 ' + l.lang);
        if (l.tz) out.push('时区 ' + l.tz);
        if (l.platform) out.push('平台 ' + l.platform);
        if (l.touch != null) out.push('触摸 ' + l.touch);
        if (l.cores != null) out.push('核心 ' + l.cores);
        if (l.memory != null) out.push('内存 ' + l.memory + 'G');
        if (l.cookie_enabled != null) out.push('Cookie ' + (l.cookie_enabled ? '开' : '关'));
        if (l.referrer) out.push('来源页 ' + l.referrer);
        if (l.wechat) out.push('微信内置');
        if (l.channel && l.channel !== 'organic') out.push('渠道 ' + l.channel);
        if (l.geo) out.push('归属 ' + l.geo);
        return out.join(' · ');
      }
      var rows = d.logins.map(function (l) {
        var extra = bits(l);
        return '<div class="ad-row" title="设备ID：' + esc(l.did || '无') + '"><div class="ad-row-main"><div class="ad-row-name">' +
          esc(l.nickname || l.username || ('#' + l.uid)) + ' <span class="ad-tag">' + esc(l.source) + '</span>' +
          (l.is_test ? ' <span class="ad-tag banned">测试</span>' : '') +
          (l.wechat ? ' <span class="ad-tag">微信</span>' : '') + '</div>' +
          '<div class="ad-row-meta">' + fmtTime(l.ts) + ' · ' + esc(l.browser || '未知浏览器') +
          (l.os ? ' · ' + esc(l.os) : '') + (l.device ? ' · ' + esc(l.device) : '') +
          ' · IP ' + esc(l.ip || '—') + '</div>' +
          (extra ? '<div class="ad-row-meta">' + esc(extra) + '</div>' : '') + '</div></div>';
      }).join('');
      box.innerHTML = reset ? (rows || '<div class="ad-empty">暂无登录记录</div>') : (box.innerHTML + rows);
      if (reset && !d.logins.length) box.innerHTML = '<div class="ad-empty">暂无登录记录</div>';
      loginOffset += d.logins.length;
      $('#ad-logins-count').textContent = '已显示 ' + (box.querySelectorAll('.ad-row').length) + ' / 共 ' + (d.total ?? loginOffset) + ' 条';
      $('#ad-login-more').style.display = loginOffset < (d.total ?? loginOffset) ? '' : 'none';
    } catch (e) { failList('#ad-logins', e); }
  }

  // ── 设备映射 ────────────────────────────────────────────────
  var deviceOffset = 0;
  async function loadDevices(reset) {
    if (reset) deviceOffset = 0;
    var q = $('#ad-device-q').value.trim();
    loadingIfEmpty('#ad-devices');
    try {
      var d = await api('/devices?' + qs({ q: q, limit: PAGE, offset: deviceOffset }));
      var box = $('#ad-devices');
      var rows = (d.devices || []).map(function (v) {
        var multi = Number(v.account_count) > 1;
        return '<div class="ad-row" title="设备ID：' + esc(v.did || '无') + '"><div class="ad-row-main"><div class="ad-row-name">' +
          esc(v.nickname || v.username || ('uid ' + v.uid)) +
          (multi ? ' ' + tag('多号同设备 ' + v.account_count, 'multi') : '') +
          (v.geo ? ' ' + tag(v.geo, 'geo') : '') + '</div>' +
          '<div class="ad-row-meta">' + esc(v.browser || '未知浏览器') + ' ' + esc(v.os || '') +
          ' · 首见 ' + fmtTime(v.first_seen) + ' · 末见 ' + fmtTime(v.last_seen) +
          ' · IP ' + esc(v.ip || '—') + '</div></div></div>';
      }).join('');
      box.innerHTML = reset ? (rows || '<div class="ad-empty">暂无设备映射</div>') : (box.innerHTML + rows);
      if (reset && !(d.devices || []).length) box.innerHTML = '<div class="ad-empty">暂无设备映射</div>';
      deviceOffset += (d.devices || []).length;
      $('#ad-devices-count').textContent = '已显示 ' + (box.querySelectorAll('.ad-row').length) + ' / 共 ' + (d.total ?? deviceOffset) + ' 条';
      $('#ad-device-more').style.display = deviceOffset < (d.total ?? deviceOffset) ? '' : 'none';
    } catch (e) { failList('#ad-devices', e); }
  }

  // ── 玩家列表（分页 + 点击展开详情） ────────────────────────────
  var AVATARS = ['🦊', '🐼', '🐯', '🐰', '🐻', '🦁', '🐸', '🐨', '🐵', '🦉'];
  function avatarOf(v) {
    if (v == null || v === '') return '🀄';
    var s = String(v);
    return /^\d+$/.test(s) ? AVATARS[Number(s) % AVATARS.length] : s;
  }
  function playerDetailHtml(p) {
    var kv = [
      ['uid', p.id], ['用户名', p.username], ['注册时间', fmtTime(p.created_at)],
      ['最近登录', fmtTime(p.last_login)], ['最后活跃', fmtTime(p.last_seen_ts)],
      ['来源', p.first_source], ['头像', avatarOf(p.avatar)], ['酒令分', p.jiuling],
      ['脱敏邮箱', p.email_masked]
    ];
    return '<div class="ad-row-detail">' + kv.map(function (x) {
      return '<span><b>' + esc(x[0]) + '</b>' + (x[0] === '注册时间' || x[0] === '最近登录' || x[0] === '最后活跃' ? x[1] : esc(x[1] ?? '—')) + '</span>';
    }).join('') + '</div>';
  }
  var playerOffset = 0, playerTotal = null, playerCache = {};
  async function loadPlayers(reset) {
    if (reset) { playerOffset = 0; playerCache = {}; }
    var q = $('#ad-search').value.trim();
    loadingIfEmpty('#ad-players');
    try {
      var d = await api('/players?' + qs({ q: q, limit: PAGE, offset: playerOffset }));
      var showTest = $('#ad-show-test').checked;
      var box = $('#ad-players');
      var list = (d.players || []).filter(function (p) { return showTest || !p.is_test; });
      playerTotal = d.total ?? playerOffset + (d.players || []).length;
      var rows = list.map(function (p) {
        playerCache[String(p.id)] = p;
        var tags = tag(p.owner ? '主人' : '', 'owner') + tag(p.role === 'admin' && !p.owner ? '管理员' : '', 'admin') +
          tag(p.banned ? '已封禁' : '', 'banned') + tag(p.is_test ? '测试' : '', 'test') + (p.is_guest ? tag('游客') : '');
        var ops = '';
        if (!p.owner) {
          if (me.owner) ops += '<button class="ghost" data-act="' + (p.is_test ? 'unmark' : 'mark') + '" data-uid="' + p.id + '">' + (p.is_test ? '取消测试' : '标测试') + '</button>';
          ops += '<button class="ghost ' + (p.banned ? '' : 'danger') + '" data-act="' + (p.banned ? 'unban' : 'ban') + '" data-uid="' + p.id + '">' + (p.banned ? '解封' : '封禁') + '</button>';
          if (me.owner) ops += '<button class="ghost" data-act="' + (p.role === 'admin' ? 'revoke' : 'grant') + '" data-uid="' + p.id + '">' + (p.role === 'admin' ? '撤管理员' : '设管理员') + '</button>';
        }
        return '<div class="ad-row ad-clickable" data-uid="' + esc(p.id) + '"><div class="ad-row-main"><div class="ad-row-name">' +
          '<span class="ad-avatar">' + esc(avatarOf(p.avatar)) + '</span>' + esc(p.nickname || p.username || ('uid ' + p.id)) + ' ' + tags + '</div>' +
          '<div class="ad-row-meta">uid ' + esc(p.id) + ' · ' + esc(p.username || '') + ' · 注册 ' + fmtTime(p.created_at) +
          (p.email_masked ? ' · ' + esc(p.email_masked) : '') + '</div>' +
          '<div class="ad-row-meta">登录 ' + esc(p.login_count ?? '—') + ' · 对局 ' + esc(p.match_count ?? '—') +
          ' · 头游 ' + esc(p.win_count ?? '—') + ' · 酒令分 ' + esc(p.jiuling ?? '—') +
          (p.first_source ? ' · 来源 ' + esc(p.first_source) : '') + '</div></div>' +
          '<div class="ad-ops">' + ops + '</div></div>';
      }).join('');
      box.innerHTML = reset ? (rows || '<div class="ad-empty">没有玩家</div>') : (box.innerHTML + rows);
      if (reset && !list.length) box.innerHTML = '<div class="ad-empty">没有玩家</div>';
      playerOffset += (d.players || []).length;
      $('#ad-players-count').textContent = '已显示 ' + (box.querySelectorAll('.ad-row').length) + ' / 共 ' + playerTotal + ' 位玩家';
      $('#ad-players-more').style.display = playerOffset < playerTotal ? '' : 'none';
      markUpdated('#ad-players-updated');
    } catch (e) { failList('#ad-players', e); }
  }

  // ── 房间总览 ────────────────────────────────────────────────
  async function loadRooms(silent) {
    if (!silent) loadingIfEmpty('#ad-rooms');
    try {
      var d = await api('/rooms');
      var box = $('#ad-rooms');
      var rooms = d.rooms || [];
      box.innerHTML = rooms.length ? rooms.map(function (r) {
        var st = { waiting: '等人', playing: '对局中', finished: '局间', paused: '已封盘' }[r.status] || r.status;
        var tags = tag(r.themeName, 'theme') + tag(r.aiTier, 'tier') + tag(r.aiEngine, 'engine') +
          (r.pausedBy ? tag('封盘人 ' + stext(r.pausedBy), 'banned') : '');
        var meta2 = ['创建 ' + fmtTime(r.createdAt), '最近活跃 ' + fmtTime(r.lastActiveAt)];
        if (r.pausedAt) meta2.push('封盘 ' + fmtTime(r.pausedAt));
        return '<div class="ad-row"><div class="ad-row-main"><div class="ad-row-name">' + esc(r.id) + ' · ' + esc(st) + ' ' + tags + '</div>' +
          '<div class="ad-row-meta">打' + esc(r.level) + ' · 第' + esc(r.roundNo) + '局 · ' + esc(r.humans) + '真人/' + esc(r.occupied) +
          '座 · 房主 ' + esc(r.hostName || 'AI/系统') + '</div>' +
          '<div class="ad-row-meta">' + meta2.join(' · ') + '</div></div></div>';
      }).join('') : '<div class="ad-empty">当前没有活跃房间</div>';
      $('#ad-rooms-count').textContent = '活跃房间 ' + rooms.length + ' 个';
      markUpdated('#ad-rooms-updated');
    } catch (e) { failList('#ad-rooms', e); }
  }

  async function loadAnnouncement() {
    try {
      var r = await fetch('/api/announcement');
      var d = await r.json();
      $('#ad-announce-text').value = d.content || '';
    } catch (e) { toast('公告加载失败', true); }
  }

  async function saveAnnouncement() {
    var content = $('#ad-announce-text').value.trim();
    $('#ad-announce-msg').textContent = '';
    try {
      await api('/announcement', { method: 'PUT', body: { content: content } });
      $('#ad-announce-msg').style.color = 'var(--gold)';
      $('#ad-announce-msg').textContent = '已保存';
      toast('公告已保存');
    } catch (e) { $('#ad-announce-msg').style.color = '#ff9a7a'; $('#ad-announce-msg').textContent = e.message; toast(e.message, true); }
  }

  // ── 动态（activity_log 统一时间线） ────────────────────────────
  var activityOffset = 0;
  async function loadActivity(reset) {
    if (reset) activityOffset = 0;
    var p = qs({
      q: $('#ad-act-q').value.trim(), action: $('#ad-act-action').value,
      category: $('#ad-act-category').value, from: rangeFrom('#ad-act-range'),
      limit: PAGE, offset: activityOffset
    });
    loadingIfEmpty('#ad-activities');
    try {
      var d = await api('/activity?' + p);
      if (reset) fillActionSelect('#ad-act-action', d.actions, Object.keys(ACTIVITY_ACTIONS));
      var box = $('#ad-activities');
      var list = d.activities || [];
      var rows = list.map(function (a) {
        var catCls = /^[a-z]+$/.test(String(a.category || '')) ? 'cat-' + a.category : '';
        var who = a.actor_name || (
          (a.actor_type === 'admin' ? '管理员' : a.actor_type === 'system' ? '系统' : a.actor_type === 'anon' ? '匿名' : '玩家') +
          (a.actor_id ? '#' + a.actor_id : ''));
        var target = a.target_id ? (TARGET_NAMES[a.target_type] || a.target_type || '对象') + '#' + a.target_id : '';
        var dims = [];
        if (a.ip) dims.push('IP ' + a.ip);
        if (a.did) dims.push('设备 ' + clip(a.did, 14));
        return '<div class="ad-row"><div class="ad-row-main"><div class="ad-row-name">' +
          esc(actionName(a.action)) + ' ' + tag(CATEGORY_NAMES[a.category] || a.category || '', catCls) +
          ' <span class="ad-actor">' + esc(who) + '</span>' + (target ? ' → ' + esc(target) : '') + '</div>' +
          '<div class="ad-row-meta">' + fmtTime(a.ts) + (dims.length ? ' · ' + esc(dims.join(' · ')) : '') + '</div>' +
          detailHtml(a.detail) + '</div></div>';
      }).join('');
      box.innerHTML = reset ? (rows || '<div class="ad-empty">暂无动态</div>') : (box.innerHTML + rows);
      if (reset && !list.length) box.innerHTML = '<div class="ad-empty">暂无动态</div>';
      activityOffset += list.length;
      $('#ad-act-count').textContent = '已显示 ' + (box.querySelectorAll('.ad-row').length) + ' / 共 ' + (d.total ?? activityOffset) + ' 条动态';
      $('#ad-activity-more').style.display = activityOffset < (d.total ?? activityOffset) ? '' : 'none';
      markUpdated('#ad-act-updated');
    } catch (e) { failList('#ad-activities', e); }
  }

  // ── 审计日志（admin_audit） ───────────────────────────────────
  var auditOffset = 0;
  async function loadAudit(reset) {
    if (reset) auditOffset = 0;
    var p = qs({
      q: $('#ad-audit-q').value.trim(), action: $('#ad-audit-action').value,
      from: rangeFrom('#ad-audit-range'), limit: PAGE, offset: auditOffset
    });
    loadingIfEmpty('#ad-audit');
    try {
      var d = await api('/audit?' + p);
      if (reset) fillActionSelect('#ad-audit-action', d.actions, Object.keys(AUDIT_ACTIONS));
      var box = $('#ad-audit');
      var list = d.audit || [];
      var rows = list.map(function (a) {
        var who = a.admin_name || (a.admin_id ? '管理员#' + a.admin_id : '管理员');
        var target = a.target_name || (a.target_id ? '用户#' + a.target_id : '');
        return '<div class="ad-row"><div class="ad-row-main"><div class="ad-row-name">' +
          esc(actionName(a.action)) + ' <span class="ad-actor">' + esc(who) + '</span>' +
          (target ? ' → ' + esc(target) : '') + '</div>' +
          '<div class="ad-row-meta">' + fmtTime(a.ts) + (a.ip ? ' · IP ' + esc(a.ip) : '') + '</div>' +
          detailHtml(a.detail) + '</div></div>';
      }).join('');
      box.innerHTML = reset ? (rows || '<div class="ad-empty">暂无操作记录</div>') : (box.innerHTML + rows);
      if (reset && !list.length) box.innerHTML = '<div class="ad-empty">暂无操作记录</div>';
      auditOffset += list.length;
      $('#ad-audit-count').textContent = '已显示 ' + (box.querySelectorAll('.ad-row').length) + ' / 共 ' + (d.total ?? auditOffset) + ' 条';
      $('#ad-audit-more').style.display = auditOffset < (d.total ?? auditOffset) ? '' : 'none';
      markUpdated('#ad-audit-updated');
    } catch (e) { failList('#ad-audit', e); }
  }

  // ── 事件绑定 ────────────────────────────────────────────────
  $('#ad-login-btn').addEventListener('click', login);
  $('#ad-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') login(); });
  $('#ad-logout').addEventListener('click', logout);
  $('#ad-search-btn').addEventListener('click', function () { loadPlayers(true); });
  $('#ad-search').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadPlayers(true); });
  $('#ad-show-test').addEventListener('change', function () { loadPlayers(true); });
  $('#ad-players-more').addEventListener('click', function () { loadMore('#ad-players-more', function () { return loadPlayers(false); }); });
  $('#ad-login-search').addEventListener('click', function () { loadLogins(true); });
  $('#ad-login-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadLogins(true); });
  $('#ad-login-all').addEventListener('change', function () { loadLogins(true); });
  $('#ad-login-more').addEventListener('click', function () { loadMore('#ad-login-more', function () { return loadLogins(false); }); });
  $('#ad-device-search').addEventListener('click', function () { loadDevices(true); });
  $('#ad-device-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadDevices(true); });
  $('#ad-device-more').addEventListener('click', function () { loadMore('#ad-device-more', function () { return loadDevices(false); }); });
  $('#ad-overview-refresh').addEventListener('click', function () { loadOverview(true); });
  $('#ad-rooms-refresh').addEventListener('click', function () { loadRooms(true); });
  $('#ad-act-refresh').addEventListener('click', function () { loadActivity(true); });
  $('#ad-activity-more').addEventListener('click', function () { loadMore('#ad-activity-more', function () { return loadActivity(false); }); });
  ['#ad-act-category', '#ad-act-action', '#ad-act-range'].forEach(function (s) {
    $(s).addEventListener('change', function () { loadActivity(true); });
  });
  $('#ad-act-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadActivity(true); });
  $('#ad-audit-refresh').addEventListener('click', function () { loadAudit(true); });
  $('#ad-audit-more').addEventListener('click', function () { loadMore('#ad-audit-more', function () { return loadAudit(false); }); });
  ['#ad-audit-action', '#ad-audit-range'].forEach(function (s) {
    $(s).addEventListener('change', function () { loadAudit(true); });
  });
  $('#ad-audit-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadAudit(true); });
  $('#ad-announce-save').addEventListener('click', saveAnnouncement);
  $('#ad-maint-refresh').addEventListener('click', loadMaint);

  document.querySelectorAll('.ad-tab').forEach(function (t) {
    t.addEventListener('click', function () {
      document.querySelectorAll('.ad-tab').forEach(function (x) { x.classList.remove('active'); });
      document.querySelectorAll('.ad-panel').forEach(function (x) { x.classList.remove('active'); });
      t.classList.add('active');
      var panel = $('#ad-panel-' + t.dataset.panel);
      panel.classList.add('active');
      var p = t.dataset.panel;
      if (p === 'overview') loadOverview(true);
      else if (p === 'players') loadPlayers(true);
      else if (p === 'logins') loadLogins(true);
      else if (p === 'devices') loadDevices(true);
      else if (p === 'rooms') loadRooms(true);
      else if (p === 'activity') loadActivity(true);
      else if (p === 'audit') loadAudit(true);
      else if (p === 'maint') loadMaint();
    });
  });

  $('#ad-players').addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) {
      var row = e.target.closest('.ad-row[data-uid]');
      if (row) {
        var detail = row.querySelector('.ad-row-detail');
        if (detail) detail.remove();
        else {
          var p = playerCache[row.dataset.uid];
          if (p) row.insertAdjacentHTML('beforeend', playerDetailHtml(p));
        }
      }
      return;
    }
    var act = btn.dataset.act, uid = Number(btn.dataset.uid);
    var path = '', body = { userId: uid };
    if (act === 'ban') path = '/ban';
    else if (act === 'unban') path = '/unban';
    else if (act === 'grant') path = '/grant-admin';
    else if (act === 'revoke') path = '/revoke-admin';
    else if (act === 'mark' || act === 'unmark') path = '/mark-test';
    else return;
    if (act === 'mark' || act === 'unmark') body.isTest = act === 'mark';
    var actName = btn.textContent;
    if (!await uiConfirm('确定执行「' + actName + '」？', { title: actName })) return;
    try { await api(path, { method: 'POST', body: body }); toast('已' + actName); loadPlayers(true); }
    catch (err) { toast(err.message, true); }
  });

  // 维护日志只读视图：同源代理拉取 Joplin 公开笔记正文，随后台主题渲染（仅管理员可用）
  async function loadMaint() {
    var box = $('#ad-maint-body');
    if (!box) return;
    box.textContent = '加载中…';
    try {
      var data = await api('/maintenance-log');
      box.textContent = data.html || '暂无内容';
      $('#ad-maint-updated').textContent = '更新于 ' + new Date().toLocaleTimeString();
    } catch (e) {
      box.innerHTML = '<p>维护日志加载失败，请点上方「在 Joplin 打开 ↗」查看完整维护日志。</p>';
      toast('维护日志加载失败：' + (e.message || '网络错误'), true);
    }
  }

  // 30s 自动刷新：仅当前 tab 且勾选自动刷新、页面可见时触发
  var AUTO = {
    overview: function () { loadOverview(true); },
    rooms: function () { loadRooms(true); },
    activity: function () { loadActivity(true); },
    audit: function () { loadAudit(true); },
    players: function () { loadPlayers(true); }
  };
  setInterval(function () {
    if (document.hidden || !me) return;
    var active = document.querySelector('.ad-tab.active');
    if (!active) return;
    var panel = active.dataset.panel, chk = $('#ad-' + panel + '-auto');
    if (chk && chk.checked && AUTO[panel]) AUTO[panel]();
  }, 30000);

  // 启动：已有 token 直接尝试恢复会话
  if (token) bootstrap(); else showLogin();
})();
