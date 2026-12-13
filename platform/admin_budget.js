// P1-B：本机在线预算管理钩子（仅 127.0.0.1）。
// 由 server.js 在 GD_MCTS_ADMIN=1 时显式挂载；未设置时本模块不加载、零路径变化。
// 不写文件、不改 env、不对外网暴露；仅调整进程内的 MCTS 时间预算覆盖值。
import express from 'express';
import { getBudgetOverrideMs, setBudgetOverrideMs } from '../games/guandan/engines/shared/mcts.js';

const MIN_MS = 1;
const MAX_MS = 60000;

export function createBudgetAdminApp() {
  const app = express();
  app.use(express.json({ limit: '4kb' }));

  function current() {
    const overrideMs = getBudgetOverrideMs();
    let effectiveMs = overrideMs;
    if (effectiveMs === null) {
      const raw = process.env.GD_MCTS_TIME_BUDGET;
      if (!raw) effectiveMs = null;                    // Infinity（固定世界数）
      else if (raw === '1') effectiveMs = 'opts';      // 旧兜底行为
      else {
        const ms = Number(raw);
        effectiveMs = Number.isFinite(ms) && ms > 0 ? ms : null;
      }
    }
    return { env: process.env.GD_MCTS_TIME_BUDGET ?? null, overrideMs, effectiveMs };
  }

  app.get('/budget', (_req, res) => res.json(current()));

  app.post('/budget', (req, res) => {
    const body = req.body || {};
    // null / "null" / "reset" 都表示清除覆盖，回到 env 基线
    if (body.ms === null || body.ms === 'null' || body.ms === 'reset') {
      setBudgetOverrideMs(null);
      return res.json(current());
    }
    const ms = Number(body.ms);
    if (!Number.isFinite(ms) || ms < MIN_MS || ms > MAX_MS) {
      return res.status(400).json({ error: `ms 必须是 ${MIN_MS}..${MAX_MS} 的正数` });
    }
    setBudgetOverrideMs(ms);
    res.json(current());
  });

  return app;
}
