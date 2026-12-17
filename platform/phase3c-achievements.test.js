// 第三阶段 3C-1：成就轨 + 连胜战报的纯函数回归测试。
// 连胜既有口径「头游 finish_rank=1 为胜，非头游清零」；成就为荣誉展示、零货币奖励。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3c-ach-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');

const { computeStreak, computeAchievements } = await import('./account.js');

const rows = (...ranks) => ranks.map((r) => ({ finish_rank: r }));

test('computeStreak：全头游时当前=最佳=场数', () => {
  // rows 为倒序（最新在前）
  const s = computeStreak(rows(1, 1, 1, 1));
  assert.equal(s.currentStreak, 4);
  assert.equal(s.bestStreak, 4);
});

test('computeStreak：非头游清零，当前=末尾连续段，最佳取历史峰值', () => {
  // 时间正序：1,1,1,2,1,1 → 倒序为 1,1,2,1,1,1
  const s = computeStreak(rows(1, 1, 2, 1, 1, 1));
  assert.equal(s.currentStreak, 2, '末尾 2 连');
  assert.equal(s.bestStreak, 3, '历史最佳为前段 3 连');
});

test('computeStreak：末场失利则当前连胜为 0，最佳仍保留', () => {
  // 正序：1,1,1,4 → 倒序 4,1,1,1
  const s = computeStreak(rows(4, 1, 1, 1));
  assert.equal(s.currentStreak, 0);
  assert.equal(s.bestStreak, 3);
});

test('computeStreak：空数组归零', () => {
  assert.deepEqual(computeStreak([]), { currentStreak: 0, bestStreak: 0 });
});

test('computeAchievements：阈值达成/未达成、进度封顶、解锁计数', () => {
  const list = computeAchievements({
    rankCounts: { 1: 10, 2: 5, 3: 2, 4: 3 },
    streak: { currentStreak: 3, bestStreak: 5 },
    winRate: 50,
    top2Rate: 75,
    total: 20,
  });
  const byId = Object.fromEntries(list.map((a) => [a.id, a]));
  assert.equal(byId.first_win.unlocked, true);
  assert.equal(byId.win_10.unlocked, true);
  assert.equal(byId.win_50.unlocked, false, '头游 10 < 50 未解锁');
  assert.equal(byId.win_50.progress, 10, '进度为当前值');
  assert.equal(byId.streak_3.unlocked, true, '最佳 5 连 ≥ 3');
  assert.equal(byId.streak_10.unlocked, false, '最佳 5 < 10');
  assert.equal(byId.top2_60.unlocked, true, '前二率 75% 且场次≥10');
  assert.equal(byId.first_win.progress, 1, '进度封顶到 target');
  assert.ok(byId.first_win.progress <= byId.first_win.target);
  assert.equal(list.filter((a) => a.unlocked).length > 0, true);
});

test('computeAchievements：前二率成就在不足 10 场时不解锁', () => {
  const list = computeAchievements({
    rankCounts: { 1: 2, 2: 0, 3: 0, 4: 0 },
    streak: { currentStreak: 2, bestStreak: 2 },
    winRate: 100,
    top2Rate: 100,
    total: 2,
  });
  const top2 = list.find((a) => a.id === 'top2_60');
  assert.equal(top2.progress, 0, '不足 10 场进度记 0');
  assert.equal(top2.unlocked, false);
  assert.equal(list.find((a) => a.id === 'streak_3').unlocked, false);
});
