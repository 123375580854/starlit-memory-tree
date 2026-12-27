"""Adapter connecting Starlit Memory Tree to linwu-memory-gateway."""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


class GatewayMemoryAdapter:
    """Read memories, tag constellation edges, and emotion snapshots from linwu-memory-gateway."""

    def __init__(self, base_url: str, token: str = "") -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token.strip()
        self._edges_cache: dict[str, list[str]] = {}
        self._why_cache: dict[str, list[dict[str, str]]] = {}

    def _request_json(self, path: str, method: str = "GET") -> dict[str, Any]:
        url = f"{self.base_url}{path}"
        headers = {"Accept": "application/json"}
        if self.token:
            headers["X-Admin-Token"] = self.token
        req = urllib.request.Request(url, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=8.0) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def list_memories(self) -> list[dict[str, Any]]:
        data = self._request_json("/api/tree/snapshot")
        self._edges_cache = data.get("edges") or {}
        self._why_cache = data.get("why") or {}
        return data.get("memories") or []

    def get_memory(self, memory_id: str) -> dict[str, Any] | None:
        encoded = urllib.parse.quote(memory_id, safe="")
        try:
            res = self._request_json(f"/api/tree/echo/{encoded}", method="POST")
            star = res.get("star") or {}
            echo = res.get("echo") or {}
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None
            star = self._request_json(f"/api/tree/star/{encoded}")
            echo = {}
        if not star:
            return None

        raw_lines = []
        for t in star.get("raw_turns") or []:
            tm = f"[{t.get('time', '')}] " if t.get("time") else ""
            raw_lines.append(f"{tm}宝宝：{t.get('user', '')}\n林雾：{t.get('assistant', '')}")

        return {
            "id": star["id"],
            "name": star.get("title") or "一颗记忆",
            "content": star.get("summary") or "",
            "created": (star.get("time") or "")[:10],
            "domain": (star.get("tags") or ["记忆"])[0],
            "importance": star.get("importance", 5),
            "pinned": bool(star.get("pinned", False)),
            "tags": star.get("tags") or [],
            "mood_word": star.get("mood_word") or "",
            "mood_type": star.get("mood_type") or "",
            "mood_note": star.get("mood_note") or "",
            "emotion_snapshot": star.get("emotion_snapshot") or {},
            "echo_emotion": echo.get("emotion") or {},
            "raw_turns_text": "\n\n---\n\n".join(raw_lines),
        }

    def get_edges(self) -> dict[str, Any]:
        if not self._edges_cache:
            self.list_memories()
        return {"edges": self._edges_cache, "why": self._why_cache}


def create_adapter() -> GatewayMemoryAdapter:
    base_url = os.environ.get("LINWU_MEMORY_URL", "http://127.0.0.1:18150")
    token = os.environ.get("LINWU_MEMORY_TOKEN", "")
    return GatewayMemoryAdapter(base_url=base_url, token=token)
