// ── 邮箱登录 / 注册 / 找回密码 ────────────────────────────
let emailMode = 'register';

function emPost(path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  return fetch('/api/email-auth' + path, { method: 'POST', headers, body: JSON.stringify(body) })
    .then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || '请求失败');
      return d;
    });
}

function setEmailMode(mode) {
  emailMode = mode;
  document.querySelectorAll('[data-email-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.emailMode === mode);
  });
  const extra = document.querySelector('#em-extra');
  const codeRow = document.querySelector('#em-code-row');
  const submit = document.querySelector('#em-submit');
  const labels = {
    register: { extra: true, code: true, btn: '注册并登录' },
    login: { extra: false, code: true, btn: '免密登录' },
    reset: { extra: true, code: true, btn: '重置密码' },
  };
  const cfg = labels[mode];
  if (extra) extra.style.display = cfg.extra ? '' : 'none';
  if (codeRow) codeRow.style.display = cfg.code ? '' : 'none';
  if (submit) submit.textContent = cfg.btn;
  const tip = document.querySelector('#em-tip');
  if (tip) tip.textContent = '';
}

document.querySelectorAll('[data-email-mode]').forEach((b) => {
  b.onclick = () => setEmailMode(b.dataset.emailMode);
});

// 主标签：邮箱 tab 单独处理；登录/注册 tab 恢复原状。
// 注意：原 tab 的 onclick 在 app.js 里，不能覆盖它（会丢掉原有行为）。
// 这里用 addEventListener 追加，原有的 onclick 仍会执行。
const emailTab = document.querySelector('[data-tab="email"]');
if (emailTab) {
  emailTab.addEventListener('click', () => {
    const pane = document.querySelector('#email-pane');
    if (pane) pane.style.display = '';
    ['username', 'password', 'nickname'].forEach((id) => {
      const el = document.querySelector('#' + id);
      if (el) el.style.display = 'none';
    });
    const ba = document.querySelector('#btn-auth');
    if (ba) ba.style.display = 'none';
    setEmailMode('register');
  });
}
['login', 'register'].forEach((name) => {
  const t = document.querySelector(`[data-tab="${name}"]`);
  if (!t) return;
  t.addEventListener('click', () => {
    const pane = document.querySelector('#email-pane');
    if (pane) pane.style.display = 'none';
    ['username', 'password'].forEach((id) => {
      const el = document.querySelector('#' + id);
      if (el) el.style.display = '';
    });
    const ba = document.querySelector('#btn-auth');
    if (ba) ba.style.display = '';
    const nick = document.querySelector('#nickname');
    if (nick) nick.style.display = name === 'register' ? '' : 'none';
  });
});

// 发验证码
const emSend = document.querySelector('#em-send');
if (emSend) {
  emSend.onclick = async () => {
    const email = document.querySelector('#em-email').value.trim();
    const purpose = emailMode === 'register' ? 'bind' : emailMode;
    const tip = document.querySelector('#em-tip');
    if (!email) return (tip.textContent = '请填写邮箱');
    emSend.disabled = true;
    emSend.textContent = '发送中…';
    try {
      const d = await emPost('/send-code', { email, purpose });
      tip.style.color = '';
      tip.textContent = d.devMode
        ? `开发模式：验证码 ${d.devCode}（未配置 SMTP，未真发）`
        : '验证码已发送，请查收邮件';
    } catch (e) {
      tip.style.color = '';
      tip.textContent = e.message;
    } finally {
      emSend.disabled = false;
      emSend.textContent = '发验证码';
    }
  };
}

// 提交
const emSubmit = document.querySelector('#em-submit');
if (emSubmit) {
  emSubmit.onclick = async () => {
    const email = document.querySelector('#em-email').value.trim();
    const code = document.querySelector('#em-code').value.trim();
    const tip = document.querySelector('#em-tip');
    tip.style.color = '';
    const body = { email, code };
    if (typeof window.museDeviceInfo === 'function') body.device = window.museDeviceInfo();

    try {
      let d;
      if (emailMode === 'register') {
        body.username = document.querySelector('#em-username').value.trim();
        body.password = document.querySelector('#em-pass').value;
        d = await emPost('/register', body);
      } else if (emailMode === 'login') {
        d = await emPost('/login', body);
      } else {
        body.newPassword = document.querySelector('#em-pass').value;
        d = await emPost('/reset-password', body);
        tip.textContent = '密码已重置，请用新密码登录';
        setTimeout(() => {
          document.querySelectorAll('[data-tab="login"]')[0].click();
        }, 1200);
        return;
      }
      clearRoomMem();          // 先清掉上一账号（含旧格式）的房间记忆
      TOKEN = d.token;
      USER = d.user;
      localStorage.setItem('muse_token', TOKEN);
      localStorage.setItem('muse_user', JSON.stringify(USER));
      // 换账号登录：清掉上个账号的状态，别串到别人的牌桌
      // （与 app.js 在同一全局作用域，直接改它的绑定）
      currentRoomId = null;
      roomState = null;
      leftRoom = false;
      tip.textContent = '登录成功';
      enterLobby();
    } catch (e) {
      tip.textContent = e.message;
    }
  };
}
