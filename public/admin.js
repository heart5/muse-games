// 管理后台前端：登录 → 调 /api/admin/*，仅管理员可用。
// 身份服务端判定，前端只根据 /me 返回决定是否显示"增减管理员"按钮。
(function () {
  'use strict';
  var TOKEN_KEY = 'muse_token';
  var token = localStorage.getItem(TOKEN_KEY) || '';
  var me = null;

  var $ = function (s) { return document.querySelector(s); };
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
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
  function toast(msg) {
    var el = $('#ad-toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2400);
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
    loadOverview();
    loadPlayers();
    loadAnnouncement();
  }

  function tag(label, cls) {
    return label ? '<span class="ad-tag ' + (cls || '') + '">' + esc(label) + '</span>' : '';
  }

  // ── 概览：关键指标 + 近 30 天纯 CSS 柱状趋势 ──────────────────
  async function loadOverview() {
    try {
      var d = await api('/stats');
      var t = d.totals, td = d.today, w = d.d7;
      $('#ad-metrics').innerHTML = [
        ['累计玩家', t.users, ''], ['今日新增', td.newUsers, 'good'],
        ['7日新增', w.newUsers, ''], ['今日活跃账号', td.activeUsers, 'good'],
        ['今日活跃设备', td.activeDevices, ''], ['累计设备', t.devices, ''],
        ['测试号', t.testUsers, 'warn'], ['累计登录', t.logins, ''],
      ].map(function (m) {
        return '<div class="ad-metric"><div class="ad-metric-v">' + m[1] + '</div><div class="ad-metric-l">' + esc(m[0]) + '</div></div>';
      }).join('');
      var max = 1;
      d.byDay.forEach(function (x) { max = Math.max(max, x.newUsers, x.activeUsers, x.activeDevices); });
      $('#ad-chart').innerHTML = d.byDay.length ? d.byDay.map(function (x) {
        var h1 = Math.round(x.newUsers / max * 100), h2 = Math.round(x.activeUsers / max * 100), h3 = Math.round(x.activeDevices / max * 100);
        return '<div class="ad-bar-col" title="' + esc(x.day) + ' 新增' + x.newUsers + ' 活号' + x.activeUsers + ' 活设备' + x.activeDevices + '">' +
          '<div class="ad-bars"><i class="b1" style="height:' + h1 + '%"></i><i class="b2" style="height:' + h2 + '%"></i><i class="b3" style="height:' + h3 + '%"></i></div>' +
          '<span>' + esc(x.day.slice(5)) + '</span></div>';
      }).join('') : '<div class="ad-empty">暂无数据</div>';
    } catch (e) { $('#ad-metrics').innerHTML = '<div class="ad-empty">' + esc(e.message) + '</div>'; }
  }

  var loginOffset = 0;
  async function loadLogins(reset) {
    if (reset) loginOffset = 0;
    var q = $('#ad-login-q').value.trim();
    var all = $('#ad-login-all').checked ? '1' : '0';
    try {
      var d = await api('/logins?q=' + encodeURIComponent(q) + '&all=' + all + '&limit=50&offset=' + loginOffset);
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
          '<div class="ad-row-meta">' + new Date(l.ts).toLocaleString() + ' · ' + esc(l.browser || '未知浏览器') +
          (l.os ? ' · ' + esc(l.os) : '') + (l.device ? ' · ' + esc(l.device) : '') +
          ' · IP ' + esc(l.ip || '—') + '</div>' +
          (extra ? '<div class="ad-row-meta">' + extra + '</div>' : '') + '</div></div>';
      }).join('');
      box.innerHTML = reset ? (rows || '<div class="ad-empty">暂无登录记录</div>')
        : ($('#ad-logins').innerHTML + rows);
      loginOffset += d.logins.length;
      $('#ad-login-more').style.display = loginOffset < d.total ? '' : 'none';
    } catch (e) { $('#ad-logins').innerHTML = '<div class="ad-empty">' + esc(e.message) + '</div>'; }
  }

  async function loadDevices() {
    var q = $('#ad-device-q').value.trim();
    try {
      var d = await api('/devices?q=' + encodeURIComponent(q));
      var box = $('#ad-devices');
      box.innerHTML = d.devices.length ? d.devices.map(function (v) {
        return '<div class="ad-row" title="设备ID：' + esc(v.did || '无') + '"><div class="ad-row-main"><div class="ad-row-name">' +
          esc(v.nickname || v.username || ('uid ' + v.uid)) + '</div>' +
          '<div class="ad-row-meta">' + esc(v.browser || '未知浏览器') + ' ' + esc(v.os || '') +
          ' · 首见 ' + new Date(v.first_seen).toLocaleString() + ' · 末见 ' + new Date(v.last_seen).toLocaleString() +
          ' · IP ' + esc(v.ip || '—') + '</div></div></div>';
      }).join('') : '<div class="ad-empty">暂无设备映射</div>';
    } catch (e) { $('#ad-devices').innerHTML = '<div class="ad-empty">' + esc(e.message) + '</div>'; }
  }

  async function loadPlayers() {
    var q = $('#ad-search').value.trim();
    try {
      var d = await api('/players?q=' + encodeURIComponent(q));
      var showTest = $('#ad-show-test').checked;
      var box = $('#ad-players');
      var list = d.players.filter(function (p) { return showTest || !p.is_test; });
      if (!list.length) { box.innerHTML = '<div class="ad-empty">没有玩家</div>'; return; }
      box.innerHTML = list.map(function (p) {
        var tags = tag(p.owner ? '主人' : '', 'owner') + tag(p.role === 'admin' && !p.owner ? '管理员' : '', 'admin') + tag(p.banned ? '已封禁' : '', 'banned') + tag(p.is_test ? '测试' : '', 'test') + (p.is_guest ? tag('游客') : '');
        var ops = '';
        if (!p.owner) {
          if (me.owner) ops += '<button class="ghost" data-act="' + (p.is_test ? 'unmark' : 'mark') + '" data-uid="' + p.id + '">' + (p.is_test ? '取消测试' : '标测试') + '</button>';

          ops += '<button class="ghost ' + (p.banned ? '' : 'danger') + '" data-act="' + (p.banned ? 'unban' : 'ban') + '" data-uid="' + p.id + '">' + (p.banned ? '解封' : '封禁') + '</button>';
          if (me.owner) ops += '<button class="ghost" data-act="' + (p.role === 'admin' ? 'revoke' : 'grant') + '" data-uid="' + p.id + '">' + (p.role === 'admin' ? '撤管理员' : '设管理员') + '</button>';
        }
        return '<div class="ad-row"><div class="ad-row-main"><div class="ad-row-name">' + esc(p.nickname) + ' ' + tags + '</div>' +
          '<div class="ad-row-meta">uid ' + p.id + ' · ' + esc(p.username) + (p.last_login ? ' · 最近登录 ' + esc(p.last_login) : '') + '</div></div>' +
          '<div class="ad-ops">' + ops + '</div></div>';
      }).join('');
    } catch (e) { $('#ad-players').innerHTML = '<div class="ad-empty">' + esc(e.message) + '</div>'; }
  }

  async function loadRooms() {
    try {
      var d = await api('/rooms');
      var box = $('#ad-rooms');
      if (!d.rooms.length) { box.innerHTML = '<div class="ad-empty">当前没有活跃房间</div>'; return; }
      box.innerHTML = d.rooms.map(function (r) {
        var st = { waiting: '等人', playing: '对局中', finished: '局间', paused: '已封盘' }[r.status] || r.status;
        return '<div class="ad-row"><div class="ad-row-main"><div class="ad-row-name">' + esc(r.id) + ' · ' + esc(st) + '</div>' +
          '<div class="ad-row-meta">打' + esc(r.level) + ' · 第' + esc(r.roundNo) + '局 · ' + r.humans + '真人/' + r.occupied + '座 · 房主 ' + esc(r.hostName || 'AI/系统') + '</div></div></div>';
      }).join('');
    } catch (e) { $('#ad-rooms').innerHTML = '<div class="ad-empty">' + esc(e.message) + '</div>'; }
  }

  async function loadAnnouncement() {
    try {
      var r = await fetch('/api/announcement');
      var d = await r.json();
      $('#ad-announce-text').value = d.content || '';
    } catch (e) {}
  }

  async function saveAnnouncement() {
    var content = $('#ad-announce-text').value.trim();
    $('#ad-announce-msg').textContent = '';
    try {
      await api('/announcement', { method: 'PUT', body: { content: content } });
      $('#ad-announce-msg').style.color = 'var(--gold)';
      $('#ad-announce-msg').textContent = '已保存';
    } catch (e) { $('#ad-announce-msg').style.color = '#ff9a7a'; $('#ad-announce-msg').textContent = e.message; }
  }

  async function loadAudit() {
    try {
      var d = await api('/audit');
      var box = $('#ad-audit');
      if (!d.audit.length) { box.innerHTML = '<div class="ad-empty">暂无操作记录</div>'; return; }
      box.innerHTML = d.audit.map(function (a) {
        return '<div class="ad-row"><div class="ad-row-main"><div class="ad-row-name">' + esc(a.action) + '</div>' +
          '<div class="ad-row-meta">' + esc(a.admin_name || '管理员') + ' → ' + esc(a.target_name || (a.target_id ? '用户#' + a.target_id : '—')) + ' · ' + new Date(a.ts).toLocaleString() + '</div></div></div>';
      }).join('');
    } catch (e) { $('#ad-audit').innerHTML = '<div class="ad-empty">' + esc(e.message) + '</div>'; }
  }

  // 事件绑定
  $('#ad-login-btn').addEventListener('click', login);
  $('#ad-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') login(); });
  $('#ad-logout').addEventListener('click', logout);
  $('#ad-search-btn').addEventListener('click', loadPlayers);
  $('#ad-search').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadPlayers(); });
  $('#ad-show-test').addEventListener('change', loadPlayers);
  $('#ad-login-search').addEventListener('click', function () { loadLogins(true); });
  $('#ad-login-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadLogins(true); });
  $('#ad-login-all').addEventListener('change', function () { loadLogins(true); });
  $('#ad-login-more').addEventListener('click', function () { loadLogins(false); });
  $('#ad-device-search').addEventListener('click', loadDevices);
  $('#ad-device-q').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadDevices(); });
  $('#ad-rooms-refresh').addEventListener('click', loadRooms);
  $('#ad-audit-refresh').addEventListener('click', loadAudit);
  $('#ad-announce-save').addEventListener('click', saveAnnouncement);

  document.querySelectorAll('.ad-tab').forEach(function (t) {
    t.addEventListener('click', function () {
      document.querySelectorAll('.ad-tab').forEach(function (x) { x.classList.remove('active'); });
      document.querySelectorAll('.ad-panel').forEach(function (x) { x.classList.remove('active'); });
      t.classList.add('active');
      $('#ad-panel-' + t.dataset.panel).classList.add('active');
      if (t.dataset.panel === 'overview') loadOverview();
      if (t.dataset.panel === 'logins') loadLogins(true);
      if (t.dataset.panel === 'devices') loadDevices();
      if (t.dataset.panel === 'rooms') loadRooms();
      if (t.dataset.panel === 'audit') loadAudit();
    });
  });

  $('#ad-players').addEventListener('click', async function (e) {
    var btn = e.target.closest('button[data-act]');
    if (!btn) return;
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
    try { await api(path, { method: 'POST', body: body }); toast('已' + actName); loadPlayers(); }
    catch (err) { toast(err.message); }
  });

  // 启动：已有 token 直接尝试恢复会话
  if (token) bootstrap(); else showLogin();
})();
