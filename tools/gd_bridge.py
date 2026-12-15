#!/usr/bin/env python3
"""guandan-rl 决策桥（最小原型，2026-12-15）：stdin JSON 行 → set_view 还原局面 → GameAgent.choose → 出牌。

用途：验证「你的 JS 平台 → guandan-rl → 返回出牌」链路。**非生产实现**，仅原型。
运行环境：需在装有 guandan-rl 的机器（本仓库的 Termux aarch64 已装好）上执行。

协议（每行一个 JSON）：
  请求: {"id": n, "level": 2, "current": 0, "hands": [[ct,...]x4], "last": [kind,key]|null}
  响应: {"id": n, "move": [kind, key, cards]} | {"id": n, "error": "..."}
card_type: rank*4+suit, rank 0..12 (0=2,8=10,9=J,10=Q,11=K,12=A), suit 0..3; 52=小王 53=大王。

已知限制（原型）：
- 只支持「领出」场景（set_view 把 last_move 置 None）；跟牌/压牌需额外传 last_move 并恢复。
- 忽略进贡/还贡（tribute 传空）。
- 延迟 ~121ms/次（瓶颈在 choose() 网络前向，见 reports/guandan-rl-adapter-prototype-1215.md）。
"""
import sys, json, os
from guandan import _core
from guandan.agents import GameAgent
from guandan.paths import builtin_models_dir

MODEL = os.path.join(builtin_models_dir(), "guandan-medium.pt")

def main():
    agent = GameAgent(MODEL, device="cpu")
    sys.stderr.write("bridge-ready\n")
    sys.stderr.flush()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as e:
            sys.stdout.write(json.dumps({"error": "bad json: %s" % e}) + "\n")
            sys.stdout.flush()
            continue
        rid = req.get("id", 0)
        try:
            mv = decide(agent, req)
            sys.stdout.write(json.dumps({"id": rid, "move": mv}) + "\n")
        except Exception as e:
            sys.stdout.write(json.dumps({"id": rid, "error": str(e)}) + "\n")
        sys.stdout.flush()

def decide(agent, req):
    level = req.get("level", 2)
    current = req.get("current", 0)
    hands = req.get("hands", [[], [], [], []])
    g = _core.Game(1, 0, False)
    g.set_view([level, level], 0, level, hands, current,
               [], False, [0, 0], 1, [], 0)
    mv = agent.choose(g)
    kind, key, cards = mv
    return [int(kind), int(key), [int(c) for c in cards]]

if __name__ == "__main__":
    main()
