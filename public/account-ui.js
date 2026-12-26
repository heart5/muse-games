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

// 房间状态变化时刷新设置面板（面板开着时退房/开局，只读态需要跟着变）
window.refreshAcctSettings = function refreshAcctSettings() {
  const mask = document.getElementById('account-mask');
  if (!mask || mask.style.display === 'none') return;  // 面板没开就不用管
  try {
    renderAcctTiers();
    renderAcctEngines();
    renderAcctStyles();
    applyEngineAxesVisibility();
  } catch (e) { /* 面板刷新失败不影响主流程 */ }
};

window.openAccount = function openAccount(tab) {
  $('#account-mask').style.display = '';
  // 面板打开：锁背景滚动 + 焦点移入面板 + Esc 关闭（2026-12-19 可达性）
  document.body.style.overflow = 'hidden';
  renderAccount(tab);
  const closeBtn = $('#btn-account-close');
  if (closeBtn) closeBtn.focus();
};

function closeAccount() {
  $('#account-mask').style.display = 'none';
  document.body.style.overflow = '';
}

// Esc 关闭账户面板（与 app.js 的全局 Esc 处理互不冲突：这里只在面板显示时生效）
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  const mask = $('#account-mask');
  if (mask && mask.style.display !== 'none') closeAccount();
});
window.closeAccount = closeAccount;

async function renderAccount(initTab) {
  const body = $('#account-body');
  body.innerHTML = '<div class="acct-loading">加载中…</div>';
  try {
    const [{ user, avatars }, stats, sess, ach, eco] = await Promise.all([
      apiFetch('/me'),
      apiFetch('/me/stats'),
      apiFetch('/me/sessions'),
      // 第三阶段 3C-1：成就轨（失败兜底 null，不阻断账户面板其余部分）
      apiFetch('/me/achievements').catch(() => null),
      // 3C-1b：酒令分经济（失败兜底 null，不阻断面板）
      apiFetch('/me/economy').catch(() => null),
    ]);
    const isJJ = document.documentElement.dataset.theme === 'jiangjiu';
    const ecoName = isJJ ? '酒令' : '积分';
    const ecoIcon = isJJ ? '🍶' : '🎴';
    if (avatars?.length) _acctAvatars = avatars;
    // 游客态识别：/api/account/me 的 publicUser 已带 is_guest（2026-12-10 修复；
    // 此前刷新页面后 /api/auth/me 覆盖全局 USER 会丢字段，靠 localStorage 兜底；
    // 双源都在后，localStorage USER 仍作为兜底保留）
    const isGuest = Number(
      user.is_guest ?? (typeof USER !== 'undefined' ? USER?.is_guest : null) ?? 0
    ) === 1;

    body.innerHTML = `
      ${isGuest ? `
      <button id="btn-claim-tip" class="claim-tip" title="转正保留战绩与房间">⚡ 试玩中 · 转正保留战绩与房间</button>
      ` : ''}
      <nav class="acct-tabs">
        <button class="acct-tab on" data-acct-tab="profile">资料</button>
        <button class="acct-tab" data-acct-tab="settings">设置</button>
        <button class="acct-tab" data-acct-tab="security">安全</button>
        <button class="acct-tab" data-acct-tab="rules">规则说明</button>
      </nav>

      <div class="acct-pane on" data-acct-pane="profile">
      ${isGuest ? `
      <section class="acct-sec acct-claim">
        <h4>转正 · 保存你的游客账号</h4>
        <div class="acct-hint">现在是游客账号，换个设备就找不回来了。设置昵称和密码即可转正，战绩与房间记忆都会保留。</div>
        <input id="acct-claim-nick" class="acct-input" maxlength="16" placeholder="昵称（1-16 字）" value="${esc(user.nickname)}" />
        <input id="acct-claim-uname" class="acct-input" maxlength="20" placeholder="用户名（可选，3-20 字，留空沿用）" />
        <input id="acct-claim-pw" class="acct-input" type="password" placeholder="密码（至少 6 位）" />
        <button id="acct-claim-save" class="primary" style="font-size:16px;padding:12px;margin-top:6px">转正并保存</button>
        <div id="acct-claim-tip" class="acct-hint">绑定邮箱可在下方「设置 → 邮箱」完成</div>
      </section>` : ''}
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

      ${eco ? `
      <section class="acct-sec acct-eco">
        <h4>${ecoIcon} ${ecoName}余额 <span class="eco-bal">${eco.jiuling}</span></h4>
        <div class="acct-hint">${eco.todayClaimed ? '今日登录分已领' : `今日首次登录 +${eco.dailyLogin} ${ecoName}`} · 每局押 ${eco.stake}，头游回本 +${eco.payback[1]}、二游 +${eco.payback[2]}</div>
      </section>` : ''}

      ${ach && ach.achievements ? `
      <section class="acct-sec">
        <h4>成就轨 <span class="ach-count">${ach.unlockedCount}/${ach.achievements.length}</span></h4>
        <div class="acct-hint">连胜：当前 ${ach.currentStreak} · 最佳 ${ach.bestStreak}（只认头游，纯荣誉展示）</div>
        <div class="ach-list">
          ${ach.achievements.map((a) => {
            const pct = a.target ? Math.min(100, Math.round((a.progress / a.target) * 100)) : 0;
            return `<div class="ach-item${a.unlocked ? ' done' : ''}">
              <div class="ach-head"><span class="ach-name">${a.unlocked ? '🏅' : '▫️'} ${esc(a.name)}</span><span class="ach-prog">${a.progress}/${a.target}</span></div>
              <div class="ach-bar"><i style="width:${pct}%"></i></div>
              <div class="ach-desc">${esc(a.desc)}</div>
            </div>`;
          }).join('')}
        </div>
      </section>` : ''}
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
        <div class="acct-hint">界面主题（仅影响外观，不影响玩法）</div>
        <div class="acct-tiers" id="acct-themes">
          <button class="acct-tier" data-theme-set="classic">绿呢 classic</button>
          <button class="acct-tier" data-theme-set="jiangjiu">贵酱 jiangjiu</button>
        </div>
        <div class="acct-hint" id="acct-theme-desc"></div>
        <div class="acct-hint" style="margin-top:10px">自动选手档次（对手 AI 强度）</div>
        <div class="acct-tiers" id="acct-tiers"></div>
        <div class="acct-hint" id="acct-tier-desc"></div>
        <div class="acct-locked-hint" id="acct-tier-lock" style="display:none"></div>
        <div class="acct-hint" style="margin-top:10px">AI 引擎（决定用哪套算法，档次决定强度）</div>
        <div class="acct-tiers" id="acct-engines"></div>
        <div class="acct-hint" id="acct-engine-desc"></div>
        <div class="acct-locked-hint" id="acct-engine-lock" style="display:none"></div>
        <div class="acct-hint" style="margin-top:10px">AI 风格（对手命名风格，强度由档次决定）</div>
        <div class="acct-tiers" id="acct-styles"></div>
        <div class="acct-hint" id="acct-style-desc"></div>
        <div class="acct-locked-hint" id="acct-style-lock" style="display:none"></div>
        <label class="acct-check" style="margin-top:10px">
          <input type="checkbox" id="acct-style-timeout" />
          <span>托管时按房间风格出牌（只影响 20 秒未操作时替你出的那一手，不影响建议）</span>
        </label>
        <div class="acct-hint" id="acct-style-timeout-desc"></div>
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

      <section class="acct-sec">
        <h4>退出登录</h4>
        <div class="acct-hint">退出后需重新登录；游客战绩与房间不会保留，建议先转正。</div>
        <button id="acct-logout" class="ghost small">退出登录</button>
      </section>

      <section class="acct-sec acct-danger">
        <h4>注销账号</h4>
        <div class="acct-hint">注销后无法恢复。战绩记录会保留但不再关联到你。</div>
        <input id="acct-del-pw" class="acct-input" type="password" placeholder="密码" />
        <input id="acct-del-name" class="acct-input" placeholder="输入用户名 ${esc(user.username)} 以确认" />
        <button id="acct-del" class="danger small">永久注销</button>
      </section>
      </div>

      <div class="acct-pane" data-acct-pane="rules">
      <div class="rule-quick">
        <div class="rule-quick-title">一桌好酒 · 三十秒上手</div>
        <details class="rule-fold" open>
          <summary>🍶 怎么玩</summary>
          <div class="rule-fold-body">
            <p>四人两桌，对家同饮；从二打到幺，先出完牌的一家夺头筹。</p>
            <p>头游与其对家同队，队友可让牌。赢一局升一级，先过 A 收官。</p>
            <p>末游向头游贡最大牌（红桃级牌除外）；手握双大王可抗贡。</p>
          </div>
        </details>
        <details class="rule-fold">
          <summary>🃏 牌型大小</summary>
          <div class="rule-fold-body">
            <div class="rule-chain"><span>单张</span><i>‹</i><span>对子</span><i>‹</i><span>三张</span><i>‹</i><span>三带二</span></div>
            <div class="rule-chain"><span>顺子·五连</span><i>‹</i><span>三连对</span><i>‹</i><span>钢板</span></div>
            <div class="rule-chain"><span>四炸</span><i>‹</i><span>五炸</span><i>‹</i><span>同花顺</span><i>‹</i><span>六炸以上</span><i>‹</i><span>四王</span></div>
            <p>打几几就是级牌，仅次大王；红桃级牌是「逢人配」，可代任意非王牌。</p>
          </div>
        </details>
        <details class="rule-fold">
          <summary>🎴 积分说明</summary>
          <div class="rule-fold-body">
            <p>每局按名次结「本局名次分」，四人零和：</p>
            <div class="acct-rule-line">头游 <b>+3</b> · 二游（头游队友）<b>+1</b></div>
            <div class="acct-rule-line">三游（输队靠前）<b>−1</b> · 末游 <b>−3</b></div>
            <p>名次分只算升级，不作消费。酒令分是账户余额（登录送、押注赢输），在「资料」页查看。</p>
          </div>
        </details>
      </div>
      <section class="acct-sec rule-net">
        <button id="acct-netdiag" class="ghost-link small" type="button">网络诊断 ›</button>
      </section>
      </div>
    `;
    bindAcctTabs(body);
    if (initTab) body.querySelector(`.acct-tab[data-acct-tab="${initTab}"]`)?.click();
    renderAcctTiers();
    renderAcctEngines();
    renderAcctStyles();
    applyEngineAxesVisibility();
    bindAccount(user);
    // 大厅「试玩中」提示条点击进来：渲染完自动滚动/聚焦到转正卡片
    if (window._acctFocusClaim) {
      window._acctFocusClaim = false;
      const claim = body.querySelector('.acct-claim');
      if (claim) claim.scrollIntoView({ block: 'center' });
    }
  } catch (e) {
    body.innerHTML = `<div class="acct-loading">加载失败：${esc(e.message)}</div>`;
  }
}

// 账户菜单分页：资料 / 设置 / 安全 / 规则说明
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

// 游戏设置权限：
//   房主 + playing → 档位/引擎可改（即时生效），风格只读；
//   房主 + waiting/finished/paused → 三项可改（作用于将来新建房间）；
//   非房主 → 全部只读，显示当前房间实际值。
function acctSettingsMode() {
  const rs = (typeof roomState !== 'undefined') ? roomState : null;
  // 不在任何房间：全部可编辑，只影响自己的本地偏好（下次新建房间生效）
  if (!rs) return { mode: 'future', reason: '未在房间中：修改将作用于你新建的房间' };
  const uid = Number(JSON.parse(localStorage.getItem('muse_user') || 'null')?.id);
  // 在房间但不是房主：只读，显示当前房间实际值
  if (rs.hostId == null || Number(rs.hostId) !== uid) {
    return { mode: 'readonly', reason: '非房主：设置由房主控制，此处显示当前房间实际值' };
  }
  if (rs.status === 'playing') return { mode: 'live', reason: '对局中：档位/引擎/托管风格即时生效，风格本身不可改' };
  return { mode: 'future', reason: '当前无对局：修改将作用于你新建的房间' };
}

// 当前显示值：对局中（含非房主）显示房间实际值；否则显示自己的本地偏好
function acctSettingValues(mode) {
  const rs = (typeof roomState !== 'undefined') ? roomState : null;
  const inRoom = rs && rs.status === 'playing';
  // 防御：MuseStyles 由 app.js 定义，若加载顺序异常也不能让整个面板崩掉。
  // L1-3c：兜底不再硬编码 'aggressive'，走 app.js 的服务端默认风格取值链
  // （localStorage['aiStyleServerDefault'] → BOOT_DEFAULT_STYLE）；
  // 连 MuseStyles 都还没定义时，退回它暴露的 window.MuseStyleDefault（同一条链的下游）。
  const localStyle = window.MuseStyles
    ? window.MuseStyles.get().id
    : (localStorage.getItem('aiStyle') || localStorage.getItem('aiStyleServerDefault')
        || window.MuseStyleDefault || null);
  return {
    tier: inRoom ? (rs.aiTier ?? window.MuseTiers.get().id) : window.MuseTiers.get().id,
    engine: inRoom ? (rs.aiEngine || window.MuseEngines.get().id) : window.MuseEngines.get().id,
    // 房间实际风格（rs.aiStyle 服务端已保证合法）→ 仍无值时用服务端默认
    style: inRoom
      ? (rs.aiStyle || rs.defaultStyle || localStyle)
      : (localStyle || rs.defaultStyle),
  };
}

function acctLockHint(id, text, mode) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? '' : 'none';
}

// 引擎是否消费「强度档位/风格」两轴（2026-12-18 诚实化）：v3 潜渊走 RL 主路径不消费，
// 隐藏这两组无效选项；v2 保留。用 app.js 暴露的 window.MuseEngineAxesActive（单一真源），
// 未就绪时默认显示（保守，避免 JS 加载顺序异常把选项藏掉）。
function applyEngineAxesVisibility() {
  const active = typeof window.MuseEngineAxesActive === 'function'
    ? window.MuseEngineAxesActive() : true;
  const hide = !active;
  // 档位块：hint + 选择器 + desc + lock
  ['acct-tiers', 'acct-tier-desc', 'acct-tier-lock'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = hide ? 'none' : '';
  });
  // 档位标题 hint（「自动选手档次」那条无 id，用同 sec 内第一个 acct-hint 定位）
  const tierSec = document.getElementById('acct-tiers')?.closest('.acct-sec');
  if (tierSec) {
    const firstHint = tierSec.querySelector('.acct-hint');
    if (firstHint && firstHint.id !== 'acct-engine-desc') firstHint.style.display = hide ? 'none' : '';
  }
  // 风格块：标题 hint + 选择器 + desc + lock（托管开关保留：它对 v3 仍生效）
  ['acct-styles', 'acct-style-desc', 'acct-style-lock'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = hide ? 'none' : '';
  });
  const styleBox = document.getElementById('acct-styles');
  if (styleBox) {
    const styleHint = styleBox.previousElementSibling;
    if (styleHint && styleHint.classList.contains('acct-hint')) styleHint.style.display = hide ? 'none' : '';
  }
}

// 档次：房主 playing/future 可改；非房主只读
function renderAcctTiers() {
  const box = document.getElementById('acct-tiers');
  if (!box || !window.MuseTiers) return;
  const { list, set } = window.MuseTiers;
  const { mode, reason } = acctSettingsMode();
  const locked = mode === 'readonly';
  const vals = acctSettingValues(mode);
  box.innerHTML = list.map(
    (t) => `<button class="acct-tier${t.id === vals.tier ? ' on' : ''}${locked ? ' locked' : ''}" data-tier="${t.id}">${esc(t.name)}</button>`
  ).join('');
  const desc = document.getElementById('acct-tier-desc');
  if (desc) desc.textContent = `${list.find((t) => t.id === vals.tier)?.name || vals.tier} · ${list.find((t) => t.id === vals.tier)?.desc || ''}`;
  acctLockHint('acct-tier-lock', locked ? reason : '', mode);
  if (locked) return;
  box.querySelectorAll('.acct-tier').forEach((b) => {
    b.onclick = () => { set(Number(b.dataset.tier)); renderAcctTiers(); };
  });
}

// 引擎：房主 playing/future 可改；非房主只读
function renderAcctEngines() {
  const box = document.getElementById('acct-engines');
  if (!box || !window.MuseEngines) return;
  const { list, set } = window.MuseEngines;
  const { mode, reason } = acctSettingsMode();
  const locked = mode === 'readonly';
  const vals = acctSettingValues(mode);
  box.innerHTML = list.map(
    (e) => `<button class="acct-tier${e.id === vals.engine ? ' on' : ''}${locked ? ' locked' : ''}" data-engine="${e.id}">${esc(e.name)}</button>`
  ).join('');
  const desc = document.getElementById('acct-engine-desc');
  if (desc) desc.textContent = `${list.find((e) => e.id === vals.engine)?.name || vals.engine} · ${list.find((e) => e.id === vals.engine)?.desc || ''}`;
  acctLockHint('acct-engine-lock', locked ? reason : '', mode);
  if (locked) return;
  box.querySelectorAll('.acct-tier').forEach((b) => {
    b.onclick = () => {
      set(b.dataset.engine);
      renderAcctEngines();
      window.renderCreateConfigHint?.();  // 大厅摘要跟随引擎变化
      applyEngineAxesVisibility();      // 切到 v3 隐藏档位/风格，切回 v2 恢复
    };
  });
}

// 风格：仅房主且无对局（future）可改；对局中（含房主）与非房主只读
function renderAcctStyles() {
  const box = document.getElementById('acct-styles');
  if (!box || !window.MuseStyles) return;
  const { list, set } = window.MuseStyles;
  const { mode, reason } = acctSettingsMode();
  const locked = mode !== 'future';
  const vals = acctSettingValues(mode);
  box.innerHTML = list.map(
    (x) => `<button class="acct-tier${x.id === vals.style ? ' on' : ''}${locked ? ' locked' : ''}" data-style="${x.id}">${esc(x.name)}</button>`
  ).join('');
  const desc = document.getElementById('acct-style-desc');
  if (desc) desc.textContent = `${list.find((x) => x.id === vals.style)?.name || vals.style} · ${list.find((x) => x.id === vals.style)?.desc || ''}`;
  acctLockHint('acct-style-lock', locked
    ? (mode === 'live' ? '对局中风格不可改（已分配到座位）' : reason)
    : '', mode);
  if (locked) { renderAcctStyleTimeout(); return; }
  box.querySelectorAll('.acct-tier').forEach((b) => {
    b.onclick = () => { set(b.dataset.style); renderAcctStyles(); };
  });
  renderAcctStyleTimeout();
}

// L1-3（C）：托管风格开关。房主在 live/future 均可改（对局中立即生效）；
// 非房主只读，显示当前房间真实值。未开对局时显示房间值（none）或本地偏好。
function renderAcctStyleTimeout() {
  const box = document.getElementById('acct-style-timeout');
  if (!box) return;
  const rs = (typeof roomState !== 'undefined') ? roomState : null;
  const { mode } = acctSettingsMode();
  const locked = mode === 'readonly';
  const on = rs ? !!rs.aiStyleOnTimeout : (localStorage.getItem('aiStyleOnTimeout') === '1');
  box.checked = on;
  box.disabled = locked;
  const desc = document.getElementById('acct-style-timeout-desc');
  if (desc) {
    desc.textContent = locked
      ? (on ? '房主已开启：托管那一手按房间风格出牌' : '房主未开启：托管与你看到的建议一致')
      : (on ? '已开启：你 20 秒未操作时，服务端按房间风格替你出牌' : '未开启（默认）：托管出你看到的建议那一手');
  }
  box.onchange = () => {
    if (locked) return;
    localStorage.setItem('aiStyleOnTimeout', box.checked ? '1' : '0');
    if (typeof syncAISettings === 'function') syncAISettings();
    renderAcctStyleTimeout();
  };
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 主题按钮选中态：跟随当前主题同步高亮
function paintThemeButtons(t) {
  document.querySelectorAll('[data-theme-set]').forEach((b) => {
    b.classList.toggle('on', b.dataset.themeSet === t);
  });
  const desc = document.getElementById('acct-theme-desc');
  if (desc) desc.textContent = t === 'jiangjiu' ? '当前：贵酱（琥珀褐 · 金）' : '当前：绿呢（经典赌桌）';
}

function bindAccount(user) {
  // 网络诊断（2026-12-20 从顶栏「信号」移入此规则面板）
  const diagBtn = $('#acct-netdiag');
  if (diagBtn) diagBtn.onclick = () => window.__museNetDiag?.();

  // 主题切换：局部偏好，与账号/房间无关，任何身份都能改
  document.querySelectorAll('[data-theme-set]').forEach((b) => {
    b.onclick = () => {
      if (!window.Theme) return;
      const t = window.Theme.apply(b.dataset.themeSet, true);
      paintThemeButtons(t);
      toast(t === 'jiangjiu' ? '已切到「贵酱」主题' : '已切到「绿呢」主题');
    };
  });
  paintThemeButtons(window.Theme ? window.Theme.current() : 'classic');

  // 游客转正：POST /api/auth/claim → 覆盖 localStorage 的新 token → 刷新面板
  const claimBtn = $('#acct-claim-save');
  if (claimBtn) {
    claimBtn.onclick = async () => {
      const tip = $('#acct-claim-tip');
      const nickname = $('#acct-claim-nick').value.trim();
      const username = $('#acct-claim-uname').value.trim();
      const password = $('#acct-claim-pw').value;
      if (!nickname || !password) { tip.textContent = '请填写昵称和密码'; return; }
      claimBtn.disabled = true;
      try {
        const body = { nickname, password };
        if (typeof window.museDeviceInfo === 'function') body.device = window.museDeviceInfo();
        if (username) body.username = username;
        const d = await fetch('/api/auth/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + localStorage.getItem('muse_token'),
          },
          body: JSON.stringify(body),
        }).then(async (r) => {
          const data = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(data.error || '转正失败');
          return data;
        });
        // 用户名可能变了：旧 JWT 会陈旧，必须用新 token 覆盖
        if (d.token) {
          localStorage.setItem('muse_token', d.token);
          if (typeof TOKEN !== 'undefined') TOKEN = d.token;
        }
        USER = { ...USER, ...d.user };
        localStorage.setItem('muse_user', JSON.stringify(USER));
        const nameEl = $('#user-name');
        if (nameEl) nameEl.textContent = USER.nickname || USER.username;
        // 转正成功后重渲染面板：isGuest 变 false，顶部游客提示条自动消失。
        toast('已转正，账号已保存');
        renderAccount();
        if (typeof connectWS === 'function') {
          try { if (ws) ws.close(); } catch {}
          if (typeof TOKEN !== 'undefined' && TOKEN) connectWS();  // 旧 token 的 WS 需换新
        }
      } catch (e) {
        tip.textContent = e.message;
      } finally {
        claimBtn.disabled = false;
      }
    };
  }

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
      if (!await globalThis.uiConfirm('让这台设备下线？', { title: '设备下线' })) return;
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
    if (!await globalThis.uiConfirm('这一步不可撤销，确定永久注销账号？', { title: '注销账号', okText: '永久注销' })) return;
    try {
      await apiFetch('/me', { method: 'DELETE', body: JSON.stringify({ password, confirm }) });
      localStorage.removeItem('muse_token');
      localStorage.removeItem('muse_user');
      toast('账号已注销');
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
    // 账户面板内的「退出登录」：复用 app.js 的 museLogout()，面板重渲染后仍有效。
    if (t.closest('#acct-logout')) {
      closeAccount();
      if (typeof window.museLogout === 'function') window.museLogout();
      return;
    }
    // 账户面板顶部的游客转正提示条：沿用 _acctFocusClaim 约定，
    // openAccount() 重渲染后会自动滚动/聚焦到转正卡片（资料页）。
    if (t.closest('#btn-claim-tip')) {
      window._acctFocusClaim = true;
      if (typeof window.openAccount === 'function') window.openAccount();
      return;
    }
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindAccountEvents);
} else {
  bindAccountEvents();
}
