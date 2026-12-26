#!/usr/bin/env python3
"""
guandan-rl 常驻 HTTP 决策服务（生产灰度原型，2026-12-15；2026-12-25 P0 恢复版）。

用途：HCX 上常驻，供 muse-games 的 ws.js 经 HTTP 调用 guandan-rl 做单步出牌决策。

2026-12-25 恢复 12-18 崩溃丢失的两项生产能力的重建版（依据 ops system-changelog.md
12-18 11:41 / 12:56 条目与 reports/v3-bomb-finish-pass-plan-1218.md 规格）：
  - GD_FINISH_GUARD（默认开）：调 agent.choose 前检查 g.legal_moves()，存在
    「出牌张数 == 当前玩家手牌总数」的一手走完动作时直接返回；护栏：上一手是队友
    且队友剩 ≤ GD_FINISH_GUARD_PARTNER_N（默认 2）张时跳过兜底，交还 RL 判断。
  - 只读 /dump 端点：返回解析后的 history/played/last_move、encoded state、
    legal_moves、Q 值（仅调 agent.evaluate，不改决策路径）。
  - /health 增 guard / dump / endgame_block / model_sha256 / server_version 观测字段。
  - GD_ENDGAME_BLOCK 不重建上线（12-18 镜像 A/B 49.25%/49.51% 判负，维持关闭）。
  - ENDGAME_FAST 不启用（12-18 实测 5.2~7.0s > v3.js 6s 超时）。

接口：
  POST /decide   body: {"level":int, "current":int, "hands":[[ct,...]x4], "last":[ct数组]|null,
                        "history":[{...}]|null, "played":[[ct,...]x4]|null,
                        "lastPlayer":int|null, "passes":int|null, "finished":[int]|null}
                 响应: {"move":[kind,key,[cards]], "guard":bool} 或 {"error":"..."}
  POST /dump     body 同上，响应: {"state":..., "history":..., "played":..., "last_move":...,
                 "legal_moves":..., "q":...}
  GET  /health   响应: {"ok":true, "model":..., "guard":..., "dump":true,
                 "endgame_block":false, "model_sha256":..., "server_version":...}

last 说明：领出传 null；跟牌传「上一手的 card_type 数组」，服务端用 _core.classify_cards
反推出 (kind,key) 构造 last_move（零手写映射，与 guandan-rl 内部判定完全一致）。

card_type 编码：rank*4+suit, rank 0..12 (0=2,8=10,9=J,10=Q,11=K,12=A), suit 0..3; 52=小王 53=大王。
"""
import hashlib
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from guandan import _core
from guandan.agents import GameAgent
from guandan.paths import builtin_models_dir

MODEL = os.path.join(builtin_models_dir(), "guandan-medium.pt")
PORT = int(os.environ.get("GD_DECIDE_PORT", "7101"))
FINISH_GUARD = os.environ.get("GD_FINISH_GUARD", "1") != "0"
FINISH_GUARD_PARTNER_N = int(os.environ.get("GD_FINISH_GUARD_PARTNER_N", "2"))
SERVER_VERSION = "20261225-p0restore-1"

with open(MODEL, "rb") as _f:
    MODEL_SHA256 = hashlib.sha256(_f.read()).hexdigest()

agent = None


def init_agent():
    global agent
    agent = GameAgent(MODEL, device="cpu")
    g = _core.Game(1, 0, False)
    g.set_view([2, 2], 0, 2, [[0, 1, 4, 5], [], [], []], 0, [], False, [0, 0], 1, [], 0)
    agent.choose(g)


def build_game(req):
    """把 HTTP payload 解析构造为 _core.Game（/decide 与 /dump 共用，零决策路径分叉）。"""
    level = int(req.get("level", 2))
    current = int(req.get("current", 0))
    hands = req.get("hands", [[], [], [], []])
    last = req.get("last")  # null(领出) 或 [ct数组](跟牌)
    g = _core.Game(1, 0, False)
    lm = None
    if last:
        lcards = [int(c) for c in last]
        cls = _core.classify_cards(lcards, level)
        if cls:
            lm = tuple(cls[0])  # (kind, key, cards)
    history = req.get("history")
    if history is not None:
        hx = []
        for h in history:
            seat_i, cards_i = int(h[0]), [int(c) for c in h[1]]
            cls = _core.classify_cards(cards_i, level)
            if not cls:
                continue
            k, ky, cc = cls[0]
            hx.append((seat_i, int(k), int(ky), [int(c) for c in cc]))
        history = hx
    played = req.get("played")
    if played is not None:
        played = [[int(c) for c in p] for p in played]
    last_player = req.get("lastPlayer")
    passes = req.get("passes")
    finished = req.get("finished")
    if finished is not None:
        finished = [int(s) for s in finished]
    g.set_view([level, level], 0, level, hands, current,
               [], False, [0, 0], 1, [], 0, lm,
               history=history, played=played, last_player=last_player,
               passes=passes, finished=finished)
    return g, lm, history, played


def _finish_guard_move(g, current):
    """一手能走完硬兜底；返回 (kind,key,cards) 或 None。

    护栏：上一手是队友出的（last_player == partner）且队友剩 ≤ N 张时跳过兜底，
    交还 RL 判断，避免抢队友已到嘴边的头游。
    """
    if not FINISH_GUARD:
        return None
    hand_counts = g.hand_counts()
    total = hand_counts[current]
    if total <= 0:
        return None
    partner = (current + 2) % 4
    if g.last_player == partner and hand_counts[partner] <= FINISH_GUARD_PARTNER_N:
        return None
    for mv in g.legal_moves():
        kind, key, cards = mv
        if kind != 0 and len(cards) == total:
            return (int(kind), int(key), [int(c) for c in cards])
    return None


def decide(req):
    g, _lm, _history, _played = build_game(req)
    current = g.current
    guarded = _finish_guard_move(g, current)
    if guarded is not None:
        return guarded, True
    mv = agent.choose(g)
    kind, key, cards = mv
    return [int(kind), int(key), [int(c) for c in cards]], False


def dump(req):
    g, lm, history, played = build_game(req)
    ev = agent.evaluate(g)
    state = g.encode()
    return {
        "level": g.level,
        "current": g.current,
        "last_player": g.last_player,
        "hand_counts": list(g.hand_counts()),
        "last_move": [[int(lm[0]), int(lm[1]), [int(c) for c in lm[2]]]] if lm else None,
        "history": history,
        "played": played,
        "state": [list(x) for x in state[:2]],
        "legal_moves": [[int(k), int(ky), [int(c) for c in cc]] for (k, ky, cc) in g.legal_moves()],
        "q": [[[int(k), int(ky), [int(c) for c in cc]], float(q)] for ((k, ky, cc), q) in ev],
    }


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self._send(200, {
                "ok": True,
                "model": os.path.basename(MODEL),
                "model_sha256": MODEL_SHA256,
                "guard": FINISH_GUARD,
                "dump": True,
                "endgame_block": False,
                "server_version": SERVER_VERSION,
            })
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path not in ("/decide", "/dump"):
            self._send(404, {"error": "not found"})
            return
        try:
            n = int(self.headers.get("Content-Length", 0))
            req = json.loads(self.rfile.read(n) or b"{}")
        except Exception as e:
            self._send(400, {"error": "bad request: %s" % e})
            return
        try:
            if self.path == "/dump":
                self._send(200, {"id": req.get("id", 0), "dump": dump(req)})
            else:
                mv, guarded = decide(req)
                self._send(200, {"id": req.get("id", 0), "move": mv, "guard": guarded})
        except Exception as e:
            self._send(500, {"id": req.get("id", 0), "error": str(e)})


def main():
    init_agent()
    host = os.getenv("GD_DECIDE_HOST", "127.0.0.1")
    srv = ThreadingHTTPServer((host, PORT), Handler)
    sys.stderr.write("guandan-decide-ready port=%d guard=%s dump=true\n" % (PORT, FINISH_GUARD))
    sys.stderr.flush()
    srv.serve_forever()


if __name__ == "__main__":
    main()
