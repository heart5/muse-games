/* 主题系统：data-theme 切换 + localStorage 记忆 + change 事件。
 *
 * 设计原则（参考 Balatro DeckSkin / 业界三层 token）：
 *   - 主题只切「视觉 token」，绝不碰任何规则、状态、牌型逻辑；
 *   - 所有主题差异集中在 CSS 的 html[data-theme="..."] 块里；
 *   - 新主题接入只需：①在 VALID 加名字 ②在 CSS 加一套 token 覆盖。
 *
 * 主题：
 *   classic  —— 绿呢赌桌（备选，用户可手动切）
 *   jiangjiu —— 贵州酱酒 · 琥珀褐 + 金（默认，2026-12-20 起）
 */
(function () {
  'use strict';
  var KEY = 'muse_guandan_theme';
  var VALID = ['classic', 'jiangjiu'];
  var DEFAULT = 'jiangjiu';   // 2026-12-20 起默认贵酱主题；老用户 localStorage 偏好照旧尊重
  var root = document.documentElement;

  function normalize(name) {
    return VALID.indexOf(name) >= 0 ? name : DEFAULT;
  }

  function current() {
    var t = root.getAttribute('data-theme');
    return VALID.indexOf(t) >= 0 ? t : DEFAULT;
  }

  // apply：切主题。persist=true 时写 localStorage；始终派发 themechange 事件。
  function apply(name, persist) {
    var t = normalize(name);
    root.setAttribute('data-theme', t);
    if (persist) {
      try { localStorage.setItem(KEY, t); } catch (e) { /* 隐私模式忽略 */ }
    }
    try {
      window.dispatchEvent(new CustomEvent('themechange', { detail: { theme: t } }));
    } catch (e) { /* 老浏览器忽略 */ }
    return t;
  }

  function init() {
    var saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) { /* ignore */ }
    // 不 persist：首屏防闪烁已由 index.html 内联脚本写入，这里只同步确认。
    apply(saved || DEFAULT, false);
  }

  window.Theme = {
    current: current,
    apply: apply,
    available: VALID.slice(),
    init: init
  };
  init();
})();
