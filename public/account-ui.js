// ── 账户面板 ─────────────────────────────────────────────
const AVATARS_FALLBACK = ['🀄','🎴','♠️','♥️','♣️','♦️','🐯','🦊','🐼','🦁','🐲','🦅','🌰','🍀','⭐','🔥'];
let _acctAvatars = AVATARS_FALLBACK;

function apiFetch(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const tk = localStorage.getItem('muse_token');
  if (tk) headers.Authorization = 'Bearer ' + tk;
  return fetch('/api/account' + path, { ...opts, headers }).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || '请求失败');
    return data;
  });
}

// 数据库时间统一存 UTC（sqlite 的 datetime('now') 是 UTC，且不带时区标记），
// 直接显示会比北京时间慢 8 小时。这里按 UTC 解析后转成用户本地时区。
function fmtDeviceTime(s) {
  if (!s) return '';
  const t = Date.parse(String(s).replace(' ', 'T') + 'Z'); // 补 Z 才能按 UTC 解析
  if (!Number.isFinite(t)) return String(s);
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  const abs = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  // 近期再加一句相对时间，比一串数字好用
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

function avatarOf(v) {
  const i = Number(v);
  return _acctAvatars[Number.isInteger(i) && i >= 0 && i < _acctAvatars.length ? i : 0];
}

window.openAccount = function openAccount() {
  $('#account-mask').style.display = '';
  renderAccount();
};

function closeAccount() {
  $('#account-mask').style.display = 'none';
}

async function renderAccount() {
  const body = $('#account-body');
  body.innerHTML = '<div class="acct-loading">加载中…</div>';
  try {
    const [{ user, avatars }, stats, sess] = await Promise.all([
      apiFetch('/me'),
      apiFetch('/me/stats'),
      apiFetch('/me/sessions'),
    ]);
    if (avatars?.length) _acctAvatars = avatars;

    body.innerHTML = `
      <nav class="acct-tabs">
        <button class="acct-tab on" data-acct-tab="profile">资料</button>
        <button class="acct-tab" data-acct-tab="settings">设置</button>
        <button class="acct-tab" data-acct-tab="security">安全</button>
      </nav>

      <div class="acct-pane on" data-acct-pane="profile">
      <div class="acct-profile">
        <div class="acct-avatar">${avatarOf(user.avatar)}</div>
        <div class="acct-id">
          <div class="acct-nick">${esc(user.nickname)}</div>
          <div class="acct-uname">@${esc(user.username)}</div>
        </div>
        <button id="acct-to-settings" class="ghost small">编辑</button>
      </div>

      <section class="acct-sec">
        <h4>账号</h4>
        <div class="acct-readonly">
          <div><span>昵称</span><b>${esc(user.nickname)}</b></div>
          <div><span>用户名</span><b>@${esc(user.username)}</b></div>
          <div><span>邮箱</span><b>${user.email ? esc(user.email) : '未绑定'}</b></div>
        </div>
      </section>

      <section class="acct-sec">
        <h4>我的战绩</h4>
        <div class="acct-stats">
          <div><b>${stats.total}</b><span>总场次</span></div>
          <div><b>${stats.wins}</b><span>头游</span></div>
          <div><b>${stats.winRate}%</b><span>头游率</span></div>
          <div><b>${stats.top2Rate}%</b><span>前二率</span></div>
        </div>
        <div class="acct-ranks">
          头游 ${stats.ranks[1]} · 二游 ${stats.ranks[2]} · 三游 ${stats.ranks[3]} · 末游 ${stats.ranks[4]}
        </div>
      </section>
      </div>

      <div class="acct-pane" data-acct-pane="settings">
      <section class="acct-sec">
        <h4>昵称与头像</h4>
        <div class="acct-row">
          <input id="acct-nick-input" class="acct-input" maxlength="16" value="${esc(user.nickname)}" />
          <button id="acct-nick-save" class="ghost small">改名</button>
        </div>
        <div class="acct-avatars" id="acct-avatars">
          ${_acctAvatars.map((a, i) => `<button class="acct-av${String(i) === String(user.avatar) ? ' on' : ''}" data-av="${i}">${a}</button>`).join('')}
        </div>
      </section>

      <section class="acct-sec">
        <h4>游戏设置</h4>
        <div class="acct-hint">自动选手档次（对手 AI 强度）</div>
        <div class="acct-tiers" id="acct-tiers"></div>
        <div class="acct-hint" id="acct-tier-desc"></div>
      </section>

      <section class="acct-sec">
        <h4>邮箱</h4>
        <div class="acct-hint">${user.email ? '已绑定：' + esc(user.email) : '绑定后可用邮箱免密登录、找回密码'}</div>
        <div class="acct-row">
          <input id="acct-email" class="acct-input" type="email" placeholder="${user.email ? esc(user.email) : '邮箱地址'}" />
          <button id="acct-email-send" class="ghost small">发验证码</button>
        </div>
        <div class="acct-row">
          <input id="acct-email-code" class="acct-input" placeholder="6 位验证码" />
          <button id="acct-email-bind" class="ghost small">绑定</button>
        </div>
        <div id="acct-email-tip" class="acct-hint"></div>
      </section>
      </div>

      <div class="acct-pane" data-acct-pane="security">
      <section class="acct-sec">
        <h4>改密码</h4>
        <input id="acct-old-pw" class="acct-input" type="password" placeholder="原密码" />
        <input id="acct-new-pw" class="acct-input" type="password" placeholder="新密码（至少 6 位）" />
        <button id="acct-pw-save" class="ghost small">保存新密码</button>
        <div class="acct-hint">改完密码后，其他设备会自动退出登录。</div>
      </section>

      <section class="acct-sec">
        <h4>登录设备（${sess.sessions.length}）</h4>
        <div class="acct-sessions">
          ${sess.sessions.map((s) => `
            <div class="acct-sess">
              <div>
                <div class="acct-sess-name">${esc(s.device)}${s.current ? ' <em>当前</em>' : ''}</div>
                <div class="acct-sess-meta">${esc(fmtDeviceTime(s.lastSeen))}${s.ip ? ' · ' + esc(s.ip) : ''}</div>
              </div>
              ${s.current ? '' : `<button class="ghost small acct-kick" data-sid="${esc(s.id)}">下线</button>`}
            </div>`).join('')}
        </div>
      </section>

      <section class="acct-sec acct-danger">
        <h4>注销账号</h4>
        <div class="acct-hint">注销后无法恢复。战绩记录会保留但不再关联到你。</div>
        <input id="acct-del-pw" class="acct-input" type="password" placeholder="密码" />
        <input id="acct-del-name" class="acct-input" placeholder="输入用户名 ${esc(user.username)} 以确认" />
        <button id="acct-del" class="danger small">永久注销</button>
      </section>
      </div>
    `;
    bindAcctTabs(body);
    renderAcctTiers();
    bindAccount(user);
  } catch (e) {
    body.innerHTML = `<div class="acct-loading">加载失败：${esc(e.message)}</div>`;
  }
}

// 账户菜单分页：资料 / 设置 / 安全
function bindAcctTabs(root) {
  const tabs = root.querySelectorAll('.acct-tab');
  // 资料页右上角「编辑」→ 跳到设置页
  const edit = root.querySelector('#acct-to-settings');
  if (edit) {
    edit.onclick = () => {
      const t = root.querySelector('.acct-tab[data-acct-tab="settings"]');
      if (t) t.click();
    };
  }
  const panes = root.querySelectorAll('.acct-pane');
  tabs.forEach((t) => {
    t.onclick = () => {
      const want = t.dataset.acctTab;
      tabs.forEach((x) => x.classList.toggle('on', x === t));
      panes.forEach((p) => p.classList.toggle('on', p.dataset.acctPane === want));
      root.scrollTop = 0;   // 切页回到顶部（root 就是可滚动的 sheet-body）
    };
  });
}

// 游戏设置里的 AI 档次选择：读写 lib/app.js 里的全局 aiTier（localStorage 持久化）
function renderAcctTiers() {
  const box = document.getElementById('acct-tiers');
  if (!box || !window.MuseTiers) return;
  const { list, get, set } = window.MuseTiers;
  const cur = get();
  box.innerHTML = list.map(
    (t) => `<button class="acct-tier${t.id === cur.id ? ' on' : ''}" data-tier="${t.id}">${esc(t.name)}</button>`
  ).join('');
  const desc = document.getElementById('acct-tier-desc');
  if (desc) desc.textContent = `${cur.name} · ${cur.desc}`;
  box.querySelectorAll('.acct-tier').forEach((b) => {
    b.onclick = () => {
      set(Number(b.dataset.tier));
      renderAcctTiers();
    };
  });
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function bindAccount(user) {
  // 改昵称
  $('#acct-nick-save').onclick = async () => {
    const v = $('#acct-nick-input').value.trim();
    try {
      const d = await apiFetch('/me/nickname', { method: 'PATCH', body: JSON.stringify({ nickname: v }) });
      USER = { ...USER, ...d.user };
      localStorage.setItem('muse_user', JSON.stringify(USER));
      $('#user-name').textContent = USER.nickname || USER.username;
      toast('昵称已更新');
      renderAccount();
    } catch (e) { toast(e.message); }
  };

  // 换头像
  document.querySelectorAll('.acct-av').forEach((b) => {
    b.onclick = async () => {
      try {
        const d = await apiFetch('/me/avatar', { method: 'PATCH', body: JSON.stringify({ avatar: b.dataset.av }) });
        USER = { ...USER, ...d.user };
        localStorage.setItem('muse_user', JSON.stringify(USER));
        document.querySelectorAll('.acct-av').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        // 资料页是只读名片，换头像后要同步那边显示
        const card = document.querySelector('.acct-pane[data-acct-pane="profile"] .acct-avatar');
        if (card) card.textContent = avatarOf(d.user.avatar);
        toast('头像已更换');
      } catch (e) { toast(e.message); }
    };
  });

  // 绑定邮箱
  const emTip = $('#acct-email-tip');
  $('#acct-email-send').onclick = async () => {
    const email = $('#acct-email').value.trim();
    if (!email) return toast('请填写邮箱');
    try {
      const d = await fetch('/api/email-auth/send-code', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, purpose: 'bind' }),
      }).then((r) => r.json());
      if (!d.ok) throw new Error(d.error);
      emTip.textContent = d.devMode ? `开发模式：验证码 ${d.devCode}` : '验证码已发送，请查收邮件';
    } catch (e) { emTip.textContent = e.message; }
  };
  $('#acct-email-bind').onclick = async () => {
    const email = $('#acct-email').value.trim();
    const code = $('#acct-email-code').value.trim();
    try {
      const d = await apiFetch('/me/email', { method: 'POST', body: JSON.stringify({ email, code }) });
      USER = { ...USER, ...d.user };
      localStorage.setItem('muse_user', JSON.stringify(USER));
      toast('邮箱已绑定');
      renderAccount();
    } catch (e) { emTip.textContent = e.message; }
  };

  // 改密码
  $('#acct-pw-save').onclick = async () => {
    const oldPassword = $('#acct-old-pw').value;
    const newPassword = $('#acct-new-pw').value;
    if (!oldPassword || !newPassword) return toast('请填写原密码和新密码');
    try {
      await apiFetch('/me/password', { method: 'PATCH', body: JSON.stringify({ oldPassword, newPassword }) });
      toast('密码已修改，其他设备已下线');
      $('#acct-old-pw').value = '';
      $('#acct-new-pw').value = '';
      renderAccount();
    } catch (e) { toast(e.message); }
  };

  // 踢设备
  document.querySelectorAll('.acct-kick').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('让这台设备下线？')) return;
      try {
        await apiFetch('/me/sessions/' + encodeURIComponent(b.dataset.sid), { method: 'DELETE' });
        toast('已下线');
        renderAccount();
      } catch (e) { toast(e.message); }
    };
  });

  // 注销
  $('#acct-del').onclick = async () => {
    const password = $('#acct-del-pw').value;
    const confirm = $('#acct-del-name').value.trim();
    if (!password || !confirm) return toast('请填写密码并输入用户名');
    if (!globalThis.confirm('这一步不可撤销，确定永久注销账号？')) return;
    try {
      await apiFetch('/me', { method: 'DELETE', body: JSON.stringify({ password, confirm }) });
      localStorage.removeItem('muse_token');
      localStorage.removeItem('muse_user');
      alert('账号已注销');
      location.reload();
    } catch (e) { toast(e.message); }
  };
}

// 绑定改为事件委托：挂在 document 上，不依赖元素在脚本执行时是否存在。
// 这样无论 script 放在 DOM 前/后、无论是否命中浏览器缓存，都不会因为
// 元素为 null 而抛错中断（这正是之前手机端点「账户」没反应的根因）。
function bindAccountEvents() {
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#btn-account')) { openAccount(); return; }
    if (t.closest('#btn-account-close')) { closeAccount(); return; }
    if (t.id === 'account-mask') { closeAccount(); return; }
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindAccountEvents);
} else {
  bindAccountEvents();
}
