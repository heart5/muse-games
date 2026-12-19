#!/usr/bin/env node
/**
 * 部署后端到端验证（无需浏览器，纯 HTTP 断言）。
 * 用法：node tools/verify_deploy.mjs [baseURL]
 *   baseURL 默认 https://muse.xilong9.com
 * 校验：入口 HTML no-store + 静态资源版本号一致 + 资源 200 且长缓存 + 健康接口 + 与本地磁盘版本一致。
 * 退出码：0 全过，1 有失败项。
 */
const BASE = (process.argv[2] || 'https://muse.xilong9.com').replace(/\/$/, '');
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const ASSETS = ['style.css', 'table.css', 'app.js', 'account-ui.js', 'email-ui.js', 'replay-core.js', 'replay-board.js', 'analyze_turn.js', 'theme.js', 'sfx.js'];
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}

let html = '', version = '';
try {
  const res = await fetch(`${BASE}/`, { redirect: 'manual' });
  html = await res.text();
  check('入口状态 200', res.status === 200, `status=${res.status}`);
  const cc = res.headers.get('cache-control') || '';
  check('HTML 不缓存 (no-store)', /no-store/.test(cc), cc);
  const refs = [...html.matchAll(/(?:src|href)="\/([^"?]+)\?v=([0-9]+)"/g)];
  const versions = [...new Set(refs.map(m => m[2]))];
  version = versions[0] || '';
  // replay-core.js / analyze_turn.js 由 app.js 动态 import，不在 HTML 里带 ?v= 引用，
  // 故 HTML 引用数 = ASSETS - 2
  const DYNAMIC = ['replay-core.js', 'analyze_turn.js'];
  const htmlAssets = ASSETS.filter(a => !DYNAMIC.includes(a));
  check(`HTML 内 ${htmlAssets.length} 处资源版本号一致`, refs.length === htmlAssets.length && versions.length === 1, `${refs.length} refs / ${versions.length} versions / v=${version}`);
  const names = refs.map(m => m[1]).sort().join(',');
  check(`${htmlAssets.length} 个静态资源引用齐全`, names === [...htmlAssets].sort().join(','), names);
} catch (e) {
  check('入口 HTML 可达', false, String(e));
}

// 本地磁盘版本交叉核对
try {
  const local = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const lv = [...new Set([...local.matchAll(/\?v=([0-9]+)/g)].map(m => m[1]))];
  check('线上版本 = 本地磁盘版本', lv.length === 1 && lv[0] === version, `local=${lv[0]} live=${version}`);
} catch (e) {
  check('本地 index.html 可读', false, String(e));
}

for (const a of ASSETS) {
  try {
    const res = await fetch(`${BASE}/${a}?v=${version}`, { redirect: 'manual' });
    const cc = res.headers.get('cache-control') || '';
    check(`资源 ${a} 200`, res.status === 200, `status=${res.status}`);
    check(`资源 ${a} 长缓存`, /max-age=86400/.test(cc), cc);
  } catch (e) {
    check(`资源 ${a} 可达`, false, String(e));
  }
}

let health = null;
try {
  const res = await fetch(`${BASE}/api/health`);
  health = await res.json();
  check('健康接口 ok', res.status === 200 && health.ok === true, JSON.stringify(health));
} catch (e) {
  check('健康接口可达', false, String(e));
}

// 部署 restart 校验：线上进程启动时间必须晚于本地 HEAD 的提交时间。
// 防「只 merge 未 restart」——磁盘代码更新了但进程仍跑旧内存模块（tribute 残留事故）。
// 本地 HEAD 应与生产一致（deploy.sh ff-only pull）；若不一致属部署流程异常，照样报 FAIL。
try {
  const headTime = execFileSync('git', ['log', '-1', '--format=%cI'], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' }).trim();
  const startedAt = health?.startedAt && Date.parse(health.startedAt);
  const commitMs = Date.parse(headTime);
  check('服务已重启（启动晚于代码提交）',
    Number.isFinite(startedAt) && Number.isFinite(commitMs) && startedAt >= commitMs,
    `startedAt=${health?.startedAt || '<缺失>'} headCommit=${headTime}`);
} catch (e) {
  check('服务已重启（启动晚于代码提交）', false, String(e));
}

const failed = results.filter(r => !r.ok).length;
console.log(`\n结果：${results.length - failed}/${results.length} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
