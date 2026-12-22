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

  function showLogin(msg) {
    $('#ad-login').style.display = 'flex';
    $('#ad-main').style.display = 'none';
    if (msg) $('#ad-login-msg').textContent = msg;
  }
  function showMain() {
    $('#ad-login').style.display = 'none';
    $('#ad-main').style.display = 'block';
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
    $('#ad-who').textContent = (me.owner ? '主人' : '管理员') + ' · uid ' + me.uid;
    showMain();
    loadPlayers();
    loadAnnouncement();
  }

  function tag(label, cls) {
    return label ? '<span class="ad-tag ' + (cls || '') + '">' + esc(label) + '</span>' : '';
  }

  async function loadPlayers() {
    var q = $('#ad-search').value.trim();
    try {
      var d = await api('/players?q=' + encodeURIComponent(q));
      var box = $('#ad-players');
      if (!d.players.length) { box.innerHTML = '<div class="ad-empty">没有玩家</div>'; return; }
      box.innerHTML = d.players.map(function (p) {
        var tags = tag(p.owner ? '主人' : '', 'owner') + tag(p.role === 'admin' && !p.owner ? '管理员' : '', 'admin') + tag(p.banned ? '已封禁' : '', 'banned') + (p.is_guest ? tag('游客') : '');
        var ops = '';
        if (!p.owner) {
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
          '<div class="ad-row-meta">打' + esc(r.level) + ' · 第' + esc(r.roundNo) + '局 · ' + r.humans + '真人/' + r.occupied + '座 · 房主 uid ' + esc(r.hostId) + '</div></div></div>';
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
          '<div class="ad-row-meta">' + esc(a.admin_name || ('uid ' + a.admin_id)) + ' → ' + esc(a.target_name || (a.target_id ? 'uid ' + a.target_id : '—')) + ' · ' + new Date(a.ts).toLocaleString() + '</div></div></div>';
      }).join('');
    } catch (e) { $('#ad-audit').innerHTML = '<div class="ad-empty">' + esc(e.message) + '</div>'; }
  }

  // 事件绑定
  $('#ad-login-btn').addEventListener('click', login);
  $('#ad-pass').addEventListener('keydown', function (e) { if (e.key === 'Enter') login(); });
  $('#ad-logout').addEventListener('click', logout);
  $('#ad-search-btn').addEventListener('click', loadPlayers);
  $('#ad-search').addEventListener('keydown', function (e) { if (e.key === 'Enter') loadPlayers(); });
  $('#ad-rooms-refresh').addEventListener('click', loadRooms);
  $('#ad-audit-refresh').addEventListener('click', loadAudit);
  $('#ad-announce-save').addEventListener('click', saveAnnouncement);

  document.querySelectorAll('.ad-tab').forEach(function (t) {
    t.addEventListener('click', function () {
      document.querySelectorAll('.ad-tab').forEach(function (x) { x.classList.remove('active'); });
      document.querySelectorAll('.ad-panel').forEach(function (x) { x.classList.remove('active'); });
      t.classList.add('active');
      $('#ad-panel-' + t.dataset.panel).classList.add('active');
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
    else return;
    if (!confirm('确定执行「' + btn.textContent + '」？')) return;
    try { await api(path, { method: 'POST', body: body }); loadPlayers(); }
    catch (err) { alert(err.message); }
  });

  // 启动：已有 token 直接尝试恢复会话
  if (token) bootstrap(); else showLogin();
})();
