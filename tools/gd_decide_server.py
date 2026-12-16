#!/usr/bin/env python3
"""
guandan-rl 常驻 HTTP 决策服务（生产灰度原型，2026-12-15）。

用途：HCX 上常驻，供 muse-games 的 ws.js 经 HTTP 调用 guandan-rl 做单步出牌决策。
**仍是原型**：未接 systemd，仅用于灰度验证稳定性与并发行为。

接口：
  POST /decide   body: {"level":int, "current":int, "hands":[[ct,...]x4], "last":[ct数组]|null,
                        "history":[{...}]|null, "played":[[ct,...]x4]|null,
                        "lastPlayer":int|null, "passes":int|null, "finished":[int]|null}
                 响应: {"move":[kind,key,[cards]]} 或 {"error":"..."}
  GET  /health   响应: {"ok":true, "model":"guandan-medium.pt"}

history/played 等为可选（阶段2，2026-12-16）：缺省时保持旧语义（history/played 清零、
last_player=current、passes=0、finished 空），老 payload 向后兼容。

last 说明：领出传 null；跟牌传「上一手的 card_type 数组」，服务端用 _core.classify_cards
反推出 (kind,key) 构造 last_move（零手写映射，与 guandan-rl 内部判定完全一致）。

card_type 编码：rank*4+suit, rank 0..12 (0=2,8=10,9=J,10=Q,11=K,12=A), suit 0..3; 52=小王 53=大王。

并发模型：ThreadingHTTPServer 每请求一线程；GameAgent 在 CPU 模式走只读 fastnet(Rust)，
GIL 串行化 Python 部分，Rust 推理视 GIL 释放情况可能并发。灰度并发量低(个位数房间)，
此原型足够；若实测并发异常再改串行队列。启动预热一次 choose。
"""
import json, os, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from guandan import _core
from guandan.agents import GameAgent
from guandan.paths import builtin_models_dir

MODEL = os.path.join(builtin_models_dir(), "guandan-medium.pt")
PORT = int(os.environ.get("GD_DECIDE_PORT", "7101"))

agent = None


def init_agent():
    global agent
    agent = GameAgent(MODEL, device="cpu")
    g = _core.Game(1, 0, False)
    g.set_view([2, 2], 0, 2, [[0, 1, 4, 5], [], [], []], 0, [], False, [0, 0], 1, [], 0)
    agent.choose(g)


def decide(req):
    level = req.get("level", 2)
    current = req.get("current", 0)
    hands = req.get("hands", [[], [], [], []])
    last = req.get("last")  # null(领出) 或 [ct数组](跟牌)
    g = _core.Game(1, 0, False)
    # 跟牌：用 classify_cards 反推上一手的 (kind,key) 构造 last_move；领出传 None
    lm = None
    if last:
        lcards = [int(c) for c in last]
        cls = _core.classify_cards(lcards, int(level))
        if cls:
            lm = tuple(cls[0])  # (kind, key, cards)
    # 阶段2（2026-12-16）：历史上下文可选透传；缺省 None 保持旧的「清零」语义（向后兼容）。
    # history 条目：客户端发 [seat, [cards]]（本平台不掌握 guandan-rl 的 kind/key 枚举），
    # 服务端用 _core.classify_cards 反推 (kind,key) → set_view 的 (player,kind,key,cards)。
    history = req.get("history")
    if history is not None:
        hx = []
        for h in history:
            seat_i, cards_i = int(h[0]), [int(c) for c in h[1]]
            cls = _core.classify_cards(cards_i, int(level))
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
    mv = agent.choose(g)
    kind, key, cards = mv
    return [int(kind), int(key), [int(c) for c in cards]]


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
            self._send(200, {"ok": True, "model": os.path.basename(MODEL)})
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/decide":
            self._send(404, {"error": "not found"})
            return
        try:
            n = int(self.headers.get("Content-Length", 0))
            req = json.loads(self.rfile.read(n) or b"{}")
        except Exception as e:
            self._send(400, {"error": "bad request: %s" % e})
            return
        try:
            mv = decide(req)
            self._send(200, {"id": req.get("id", 0), "move": mv})
        except Exception as e:
            self._send(500, {"id": req.get("id", 0), "error": str(e)})


def main():
    init_agent()
    host = os.getenv("GD_DECIDE_HOST", "127.0.0.1")  # 默认仅本机；多机时设 0.0.0.0 并经 ufw 限源放行
    srv = ThreadingHTTPServer((host, PORT), Handler)
    sys.stderr.write("guandan-decide-ready port=%d\n" % PORT)
    sys.stderr.flush()
    srv.serve_forever()


if __name__ == "__main__":
    main()
