"""Standalone development server for the memory tree. No private service required."""

from __future__ import annotations

import hmac
import json
import mimetypes
import os
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from memory_adapter import grouped_memories, load_adapter, normalize_memory


ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
STATE = ROOT / ".runtime"
ADAPTER = load_adapter()
ACCESS_TOKEN = os.environ.get("TREE_ACCESS_TOKEN", "").strip()
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("model/gltf-binary", ".glb")

LOCK_HTML = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>星河记忆树 · 解锁</title>
<style>
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;color:#f7eefa;
font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;
background:radial-gradient(circle at 25% 20%,rgba(164,95,152,.35),transparent 48%),
radial-gradient(circle at 78% 75%,rgba(116,104,194,.28),transparent 52%),#090512}
.box{width:min(360px,92vw);padding:24px 22px;border-radius:24px;border:1px solid rgba(244,195,229,.22);
background:rgba(22,11,34,.82);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);
box-shadow:0 18px 46px rgba(0,0,0,.45)}
.k{font-size:11px;letter-spacing:.14em;color:#d6a7cb;text-transform:uppercase}
h1{margin:6px 0 14px;font-size:20px;font-weight:600}
input{width:100%;padding:10px 12px;border-radius:12px;border:1px solid rgba(241,194,229,.25);
background:rgba(255,255,255,.07);color:#fff;font-size:14px;outline:none}
input:focus{border-color:#e99bc8}
button{width:100%;margin-top:12px;padding:10px;border:0;border-radius:999px;
background:linear-gradient(135deg,#de87b4,#9c7fd1);color:#fff;font-weight:600;font-size:14px;cursor:pointer}
.err{margin-top:10px;font-size:12px;color:#ff9db4;display:none}
</style>
</head>
<body>
<form class="box" method="POST" action="/_unlock">
  <div class="k">STARLIT MEMORY TREE</div>
  <h1>星河记忆树</h1>
  <input name="token" type="password" placeholder="输入管理口令解锁" autofocus required/>
  <button type="submit">进入星河</button>
  <div class="err" id="err">口令不对，再试一次</div>
</form>
<script>if(location.search.includes('err=1'))document.getElementById('err').style.display='block';</script>
</body>
</html>"""


def records():
    result = [normalize_memory(item) for item in ADAPTER.list_memories()]
    ids = [item["id"] for item in result]
    if len(ids) != len(set(ids)):
        raise ValueError("memory IDs must be unique")
    return result


class TreeHandler(BaseHTTPRequestHandler):
    def _is_authed(self) -> bool:
        if not ACCESS_TOKEN:
            return True
        auth = (self.headers.get("Authorization") or "").strip()
        if auth.lower().startswith("bearer ") and hmac.compare_digest(auth[7:].strip(), ACCESS_TOKEN):
            return True
        raw_cookie = self.headers.get("Cookie") or ""
        if raw_cookie:
            c = SimpleCookie()
            try:
                c.load(raw_cookie)
                if "tree_auth" in c and hmac.compare_digest(c["tree_auth"].value, ACCESS_TOKEN):
                    return True
            except Exception:
                pass
        return False

    def _html(self, html: str, status: int = 200):
        payload = html.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _json(self, value, status=200):
        payload = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _file(self, path: Path):
        if not path.is_file():
            return self.send_error(404)
        payload = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _state(self):
        path = STATE / "branch-prune.json"
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return {"cuts": [], "thin": 0}

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/health":
            return self._json({"ok": True})
        if not self._is_authed():
            if path in ("/", "/starmap"):
                return self._html(LOCK_HTML, 200)
            return self._json({"error": "unauthorized"}, 401)
        try:
            if path in ("/", "/starmap"):
                return self._file(ROOT / "templates" / "starmap_pick.html")
            if path == "/api/starmap":
                return self._json(grouped_memories(records()))
            if path.startswith("/api/starmap/star/"):
                memory_id = unquote(path[len("/api/starmap/star/"):])
                if not memory_id or len(memory_id) > 256 or any(ord(ch) < 32 for ch in memory_id):
                    return self._json({"error": "invalid memory ID"}, 400)
                raw = ADAPTER.get_memory(memory_id)
                record = normalize_memory(raw) if raw else None
                if not record or record["id"] != memory_id:
                    return self._json({"error": "not found"}, 404)
                return self._json(
                    {
                        "content": record["content"],
                        "mood_word": raw.get("mood_word") or "",
                        "mood_type": raw.get("mood_type") or "",
                        "mood_note": raw.get("mood_note") or "",
                        "emotion_snapshot": raw.get("emotion_snapshot") or {},
                        "echo_emotion": raw.get("echo_emotion") or {},
                        "raw_turns_text": raw.get("raw_turns_text") or "",
                    }
                )
            if path == "/api/worldtree/edges":
                raw_edges = ADAPTER.get_edges()
                if isinstance(raw_edges, dict) and "edges" in raw_edges:
                    return self._json({"edges": raw_edges.get("edges") or {}, "why": raw_edges.get("why") or {}})
                return self._json({"edges": raw_edges, "why": {}})
            if path == "/api/starmap/branch-prune":
                return self._json(self._state())
            if path == "/api/starmap/lifecycle":
                memories = {r["id"]: {"stage": r["stage"]} for r in records()}
                return self._json({"demo": False, "memories": memories})
            if path == "/api/starmap/events":
                self.send_response(204)
                self.end_headers()
                return
            if path == "/api/models":
                return self._json({"models": [], "default": None})
            if path == "/api/stickers":
                return self._json({})
            if path == "/api/starmap/client-log":
                return self._json({"lines": []})
            if path.startswith("/static/"):
                target = (STATIC / unquote(path[len("/static/"):])).resolve()
                if not target.is_relative_to(STATIC.resolve()):
                    return self.send_error(403)
                return self._file(target)
            return self.send_error(404)
        except Exception as exc:
            self.log_error("request failed: %s", exc)
            return self._json({"error": "memory source unavailable"}, 500)

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == "/_unlock":
            size = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(size, 4096)).decode("utf-8", "ignore")
            tok = (parse_qs(raw).get("token") or [""])[0].strip()
            if ACCESS_TOKEN and hmac.compare_digest(tok, ACCESS_TOKEN):
                self.send_response(302)
                self.send_header("Set-Cookie", f"tree_auth={ACCESS_TOKEN}; Path=/; Max-Age=2592000; SameSite=Lax; HttpOnly")
                self.send_header("Location", "/starmap")
                self.end_headers()
            else:
                self.send_response(302)
                self.send_header("Location", "/starmap?err=1")
                self.end_headers()
            return
        if not self._is_authed():
            return self._json({"error": "unauthorized"}, 401)
        if path in ("/api/starmap/lifecycle/sync", "/api/starmap/anim-done", "/api/starmap/client-log"):
            return self._json({"ok": True})
        if path == "/api/starmap/branch-prune":
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if size < 0 or size > 128_000:
                    return self._json({"error": "request too large"}, 413)
                body = json.loads(self.rfile.read(size))
                cuts = body.get("cuts", [])
                if not isinstance(cuts, list):
                    return self._json({"error": "cuts must be a list"}, 400)
                cuts = [str(c) for c in cuts[:4000] if isinstance(c, str) and len(c) <= 32]
                thin = max(0.0, min(0.85, float(body.get("thin", 0))))
                value = {"cuts": cuts, "thin": thin}
                STATE.mkdir(exist_ok=True)
                (STATE / "branch-prune.json").write_text(json.dumps(value), encoding="utf-8")
                return self._json({"ok": True, **value})
            except (ValueError, TypeError):
                return self._json({"error": "invalid JSON"}, 400)
        return self._json({"error": "this standalone tree does not include chat or uploads"}, 404)


if __name__ == "__main__":
    host = os.environ.get("TREE_HOST", "127.0.0.1")
    port = int(os.environ.get("TREE_PORT", "8765"))
    print(f"Memory tree: http://{host}:{port}/starmap", flush=True)
    ThreadingHTTPServer((host, port), TreeHandler).serve_forever()
