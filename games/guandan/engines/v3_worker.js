// v3 引擎的 worker 线程：负责常驻 HTTP 客户端，把「同步 decide」桥接成「异步 HTTP 调用」。
//
// 为什么需要这个 worker：引擎接口 decide() 是同步函数（v1/v2 契约），
// 但 guandan-rl 决策走 HTTP（异步）。Node 主线程不能阻塞等 HTTP 回调，
// 于是用 worker 线程发 HTTP，主线程用 Atomics.wait 同步阻塞等结果。
//
// 协议：主线程 postMessage { sab, offset, url, port, payload }，worker 发 HTTP 后
// 把「结果长度」写进 sab[offset]（字节数），结果字节写进 sab[offset+4..]，
// 然后 Atomics.notify。主线程 Atomics.wait 唤醒后读回。
// 结果用 MessageChannel 不行（不能同步取回），必须 SharedArrayBuffer 传回字节。
import { parentPort } from 'node:worker_threads';
import http from 'node:http';

const REQ_TIMEOUT_MS = 5000;

function httpPost(url, port, host, payload) {
  return new Promise((resolve) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request({
      host: host || '127.0.0.1',
      port,
      path: url,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': body.length,
      },
      timeout: REQ_TIMEOUT_MS,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.write(body);
    req.end();
  });
}

parentPort.on('message', async (msg) => {
  const { sab, offset, url, port, host, payload } = msg;
  const view = new Int32Array(sab);
  let result = null;
  try {
    result = await httpPost(url, port, host, payload);
  } catch {
    result = null;
  }
  // 写入：offset 处存「结果字节长度」（-1 表示失败），offset+4 起存结果字节
  if (!result) {
    view[offset] = -1;
  } else {
    const bytes = new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
    // 结果可能超过缓冲，截断保护（决策响应很小，正常不会超）
    const maxBytes = view.length - (offset + 4);
    const n = Math.min(bytes.length, maxBytes);
    new Uint8Array(sab, (offset + 4) * 4, n).set(bytes.subarray(0, n));
    view[offset] = n;
  }
  Atomics.notify(view, offset);
});
