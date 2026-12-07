#!/usr/bin/env node
// 部署安全检查：确认生产 JWT secret 有启动校验兜底，不靠「部署时记得配」这种人工纪律。
//
// 用法: node tools/check_deploy_safety.mjs [--json]
// 退出码 0 = 安全；1 = 存在隐患（缺启动校验 / 默认 secret 可绕过）；2 = 文件不可读。
//
// 背景：platform/auth.js 曾长期保留开发默认 secret，生产若忘设 JWT_SECRET 则任何人
// 都能签发任意用户 token。本门禁静态确认 auth.js 有 assertProdSecret() 且
// server.js 在启动时调用它。真正的运行时校验在 assertProdSecret() 内完成。

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const asJson = process.argv.includes('--json');
const results = [];
let fatal = false;

function read(rel) {
  try {
    return readFileSync(join(ROOT, rel), 'utf8');
  } catch (e) {
    fatal = true;
    results.push({ check: rel, ok: false, error: e.message });
    return '';
  }
}

const auth = read('platform/auth.js');
const server = read('platform/server.js');

function check(name, ok, detail) {
  results.push({ check: name, ok, detail });
}

// 1. auth.js 必须导出 assertProdSecret
check('auth.js 导出 assertProdSecret', /export\s+function\s+assertProdSecret\s*\(/.test(auth));

// 2. assertProdSecret 内必须检查 NODE_ENV=production
check('生产环境才触发校验', /NODE_ENV\s*!==\s*['"]production['"]/.test(auth) && /process\.exit\(1\)/.test(auth));

// 3. server.js 必须在入口调用它
check('server.js 启动时调用校验',
  /import[^;]*assertProdSecret[^;]*from\s*['"]\.\/auth\.js['"]/.test(server) &&
  /\bassertProdSecret\s*\(\s*\)/.test(server.replace(/import[^;]+;/g, '')));

// 4. 默认 secret 只能作为 DEV_SECRET 常量存在，不能在生产路径被直接兜底
check('默认 secret 收敛为常量 DEV_SECRET', /const\s+DEV_SECRET\s*=\s*['"]muse-games-dev-secret-change-me['"]/.test(auth));
check('SECRET 由 DEV_SECRET 兜底（dev 用）', /process\.env\.JWT_SECRET\s*\|\|\s*DEV_SECRET/.test(auth));

const bad = results.filter((r) => !r.ok);
if (asJson) {
  process.stdout.write(JSON.stringify({ ok: !fatal && bad.length === 0, results }, null, 2) + '\n');
} else {
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.check}${r.error ? ' — ' + r.error : ''}`);
  }
  console.log(`\n${bad.length === 0 && !fatal ? '全部通过' : `${bad.length} 项失败`}`);
}
process.exit(fatal || bad.length > 0 ? 1 : 0);
