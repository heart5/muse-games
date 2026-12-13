// P1-B：在线预算管理钩子单测（纯内存 + 本机临时端口，不碰 DB）。
import { test } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { createBudgetAdminApp } from './admin_budget.js';
import { getBudgetOverrideMs, setBudgetOverrideMs } from '../games/guandan/engines/shared/mcts.js';

function request(server, method, path, body) {
  const { port } = server.address();
  const data = body === undefined ? null : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path,
      headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {} }, (res) => {
      let buf = '';
      res.on('data', (d) => { buf += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: buf ? JSON.parse(buf) : null }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('覆盖值默认 null，非法值被忽略', () => {
  setBudgetOverrideMs(null);
  assert.equal(getBudgetOverrideMs(), null);
  assert.equal(setBudgetOverrideMs(0), null);
  assert.equal(setBudgetOverrideMs(-5), null);
  assert.equal(setBudgetOverrideMs(NaN), null);
  assert.equal(getBudgetOverrideMs(), null);
});

test('GET /budget 返回 env 基线与 null 覆盖', async () => {
  const server = http.createServer(createBudgetAdminApp());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const r = await request(server, 'GET', '/budget');
    assert.equal(r.status, 200);
    assert.equal(r.body.overrideMs, null);
  } finally { server.close(); }
});

test('POST /budget 合法值即时生效，reset 回到基线', async () => {
  const server = http.createServer(createBudgetAdminApp());
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    let r = await request(server, 'POST', '/budget', { ms: 800 });
    assert.equal(r.status, 200);
    assert.equal(r.body.overrideMs, 800);
    assert.equal(r.body.effectiveMs, 800);
    assert.equal(getBudgetOverrideMs(), 800);

    r = await request(server, 'POST', '/budget', { ms: 70000 });
    assert.equal(r.status, 400);
    assert.equal(getBudgetOverrideMs(), 800);   // 非法请求不改现状

    r = await request(server, 'POST', '/budget', { ms: 'reset' });
    assert.equal(r.status, 200);
    assert.equal(r.body.overrideMs, null);
    assert.equal(getBudgetOverrideMs(), null);
  } finally { server.close(); setBudgetOverrideMs(null); }
});
