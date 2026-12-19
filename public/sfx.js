/* 贵酱令 · 操作音效（Web Audio 合成，零音频文件）
 * 设计红线（对齐品牌红线）：
 *  - 只做「出牌/炸弹/头游」三类操作音，不做社交表情音（Phase 3C 表情口径未定，不碰）。
 *  - 默认关闭；仅在 jiangjiu 主题下可用；用户手势首次点击后才解锁 AudioContext（浏览器自动播放限制）。
 *  - 静音偏好存 localStorage['muse_guandan_sfx']，键与主题键隔离。
 *  - 纯视觉/规则零影响：classic 主题下所有函数立即返回，不创建 AudioContext。
 */
(function (global) {
  'use strict';
  var KEY = 'muse_guandan_sfx';
  var ctx = null;
  var unlocked = false;

  function isJJ() {
    return document.documentElement && document.documentElement.dataset.theme === 'jiangjiu';
  }
  function enabled() {
    try { return localStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }
  function setEnabled(v) {
    try { localStorage.setItem(KEY, v ? '1' : '0'); } catch (e) { /* 隐私模式忽略 */ }
    if (v) unlock();
  }
  function unlock() {
    if (!isJJ() || !enabled() || unlocked) return;
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      if (!ctx) ctx = new AC();
      if (ctx.state === 'suspended') ctx.resume();
      unlocked = true;
    } catch (e) { /* 不支持音频时静默降级 */ }
  }

  // 单个短音：type 决定波形，freq 起始频率，dur 时长，gain 音量，slide 滑音目标频率。
  // 时序修复：不再要求 ctx.state==='running'（此前 resume 异步未完成时首声直接丢弃）。
  // ctx 存在即安排发声；若 suspended 则先 resume，在 resume 完成后再 start，避免第一手丢声。
  function emit(type, freq, dur, gain, slide, delay) {
    var t0 = ctx.currentTime + (delay || 0);
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(1, slide), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.02);
  }
  function tone(type, freq, dur, gain, slide, delay) {
    if (!isJJ() || !enabled()) return;
    if (!ctx) unlock();
    if (!ctx) return;
    if (ctx.state === 'running') {
      emit(type, freq, dur, gain, slide, delay);
    } else if (ctx.state === 'suspended' && ctx.resume) {
      // resume 完成后再发声（正常路径下 unlock 已在用户手势里调过，这里兜底首声）
      try { ctx.resume().then(() => emit(type, freq, dur, gain, slide, delay)).catch(() => {}); } catch (e) {}
    }
  }

  // 落牌：短促木鱼/叩击感（三角波下滑）
  function play() {
    tone('triangle', 520, 0.09, 0.22, 300, 0);
  }
  // 炸弹：低频轰鸣 + 高频爆点（双音叠加）
  function bomb() {
    tone('sawtooth', 160, 0.28, 0.26, 55, 0);
    tone('square', 880, 0.12, 0.12, 220, 0.02);
  }
  // 大牌型（钢板/三连对）：比落牌重、比炸弹轻的双音叩击
  function big() {
    tone('triangle', 380, 0.14, 0.24, 180, 0);
    tone('triangle', 300, 0.16, 0.20, 150, 0.07);
  }
  // 头游：三音上行小号角（庆祝但克制）
  function win() {
    tone('sine', 523, 0.16, 0.16, 523, 0);
    tone('sine', 659, 0.16, 0.16, 659, 0.14);
    tone('sine', 784, 0.30, 0.18, 784, 0.28);
  }

  global.JJSfx = {
    unlock: unlock,
    enabled: enabled,
    setEnabled: setEnabled,
    play: play,
    big: big,
    bomb: bomb,
    win: win
  };
})(window);
