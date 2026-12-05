#!/usr/bin/env node
// L0 契约检查：比对受保护模块/共享服务的 SHA-256 与 L0_CONTRACT.json。
//
// 用法: node tools/check_contract.mjs [--json]
// 退出码 0 = 全部一致；1 = 有漂移（文件或 hash 不匹配）；2 = 契约文件不可用。
// 治理口径见 docs/guandan-l0-governance.md。

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const asJson = process.argv.includes('--json');

let contract;
try {
  contract = JSON.parse(readFileSync(join(ROOT, 'games/guandan/L0_CONTRACT.json'), 'utf8'));
} catch (e) {
  console.error(`契约文件不可用：${e.message}`);
  process.exit(2);
}

const rows = [];
for (const [rel, meta] of Object.entries(contract.files || {})) {
  let actual = null;
  try {
    const buf = readFileSync(join(ROOT, rel));
    actual = createHash('sha256').update(buf).digest('hex');
  } catch { /* 文件缺失 */ }
  rows.push({
    file: rel,
    level: meta.level,
    ok: actual === meta.sha256,
    expected: meta.sha256,
    actual,
  });
}

const bad = rows.filter((r) => !r.ok);
if (asJson) {
  console.log(JSON.stringify({ version: contract.version, date: contract.date, ok: !bad.length, files: rows }, null, 2));
} else {
  console.log(`L0 契约检查 | ${contract.version} | ${contract.date}`);
  for (const r of rows) {
    console.log(`  ${r.ok ? 'OK ' : 'BAD'} [${r.level}] ${r.file}${r.ok ? '' : ` 期望 ${r.expected} 实际 ${r.actual || '缺失'}`}`);
  }
  console.log(bad.length ? `\n契约漂移：${bad.length}/${rows.length} 个文件不一致（见 docs/guandan-l0-governance.md）` : `\n契约一致：${rows.length}/${rows.length} 个文件`);
}
process.exit(bad.length ? 1 : 0);
