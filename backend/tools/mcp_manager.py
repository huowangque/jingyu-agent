"""Multi-MCP manager supporting stdio, SSE, and streamable HTTP with no mutual exclusion."""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator

from mcp import ClientSession, StdioServerParameters
from mcp.client.sse import sse_client
from mcp.client.stdio import stdio_client

try:
    from mcp.client.streamable_http import streamablehttp_client
except ImportError:
    from mcp.client.streamable_http import streamable_http_client as streamablehttp_client  # type: ignore[no-redef]

from ..store import Store, make_secret
from .registry import RiskAssessment, ToolContext, ToolDef

READ_HINT_RE = re.compile(r"^(get|list|search|find|read|fetch|query|lookup|check|describe|status|info|count|estimate)_?", re.I)
SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9_-]")


def _sanitize(raw: str) -> str:
    return SAFE_NAME_RE.sub("_", raw)[:48] or "srv"


def _tool_digest(name: str, description: str, schema: dict[str, Any]) -> str:
    raw = json.dumps({"n": name, "d": description, "s": schema}, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:16]


def _is_tool_readonly(tool_obj: Any) -> bool:
    ann = getattr(tool_obj, "annotations", None)
    if ann is not None:
        ro = getattr(ann, "readOnlyHint", None)
        if ro is True:
            return True
        if ro is False:
            return False
    name = str(getattr(tool_obj, "name", ""))
    return bool(READ_HINT_RE.match(name))


def _serialize_tool(tool_obj: Any) -> dict[str, Any]:
    name = str(getattr(tool_obj, "name", ""))
    desc = str(getattr(tool_obj, "description", "") or "")
    schema = getattr(tool_obj, "inputSchema", None) or {"type": "object", "properties": {}}
    if hasattr(schema, "model_dump"):
        schema = schema.model_dump()
    return {
        "name": name,
        "description": desc,
        "inputSchema": schema,
        "read": _is_tool_readonly(tool_obj),
        "digest": _tool_digest(name, desc, schema),
    }


def _extract_result_text(result: Any) -> str:
    parts: list[str] = []
    for block in getattr(result, "content", None) or []:
        btype = getattr(block, "type", "")
        if btype == "text" and hasattr(block, "text"):
            parts.append(str(block.text))
        elif hasattr(block, "model_dump"):
            parts.append(json.dumps(block.model_dump(), ensure_ascii=False))
        else:
            parts.append(str(block))
    if not parts and getattr(result, "structuredContent", None) is not None:
        parts.append(json.dumps(result.structuredContent, ensure_ascii=False))
    text = "\n".join(parts)
    if getattr(result, "isError", False):
        raise RuntimeError(text or "MCP tool returned an error")
    return text or "{}"


class MCPManager:
    """Manages catalog and custom MCP connections and exposes all enabled tools together."""

    STORE_KEY = "mcp_connections_v2"

    def __init__(self, store: Store, project_root: Path) -> None:
        self.store = store
        self.project_root = Path(project_root)
        self._catalog = self._load_catalog()

    def _load_catalog(self) -> dict[str, Any]:
        path = Path(__file__).resolve().parent / "mcp_catalog.json"
        if not path.exists():
            path = self.project_root / "backend" / "tools" / "mcp_catalog.json"
        if not path.exists():
            return {"updatedAt": "", "categories": [], "services": []}
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return {"updatedAt": "", "categories": [], "services": []}

    def _load_records(self) -> dict[str, dict[str, Any]]:
        data = self.store.local_get_secret_json(self.STORE_KEY)
        return data if isinstance(data, dict) else {}

    def _save_records(self, records: dict[str, dict[str, Any]]) -> None:
        self.store.local_set_secret_json(self.STORE_KEY, records)

    def _public_info(self, rec: dict[str, Any]) -> dict[str, Any]:
        tools = rec.get("tools") or []
        return {
            "id": rec["id"],
            "name": rec.get("name", rec["id"]),
            "host": rec.get("url") or rec.get("command") or "",
            "transport": rec.get("transport", "http"),
            "label": rec.get("label", rec.get("transport", "http").upper()),
            "revision": rec.get("revision", ""),
            "active": bool(rec.get("active", True)),
            "count": len(tools),
            "checked": int(rec.get("checked", 0)),
            "autoRead": bool(rec.get("autoRead", True)),
            "chat": bool(rec.get("chat", True)),
            "index": int(rec.get("index", 0)),
            "server": rec.get("server", rec.get("name", "")),
            "protocol": rec.get("protocol", ""),
            "custom": bool(rec.get("custom", False)),
            "aliases": rec.get("aliases") or [],
            "url": rec.get("url", ""),
            "command": rec.get("command", ""),
            "args": rec.get("args") or [],
            "cwd": rec.get("cwd", ""),
        }

    def list_public(self) -> list[dict[str, Any]]:
        recs = self._load_records()
        return [self._public_info(r) for r in recs.values()]

    def registry_snapshot(self) -> dict[str, Any]:
        return {
            "local": [],
            "connections": self.list_public(),
            "adapterError": False,
            "catalog": self._catalog,
        }

    @asynccontextmanager
    async def _open_session(self, rec: dict[str, Any]) -> AsyncIterator[ClientSession]:
        transport = str(rec.get("transport") or "http").lower()
        headers = {str(k): str(v) for k, v in (rec.get("headers") or {}).items() if str(k).strip()}
        if transport == "stdio":
            command = str(rec.get("command") or "").strip()
            if not command:
                raise ValueError("stdio MCP 服务需要提供可执行命令")
            env_merged = os.environ.copy()
            for k, v in (rec.get("env") or {}).items():
                env_merged[str(k)] = str(v)
            params = StdioServerParameters(
                command=command,
                args=[str(x) for x in (rec.get("args") or [])],
                env=env_merged,
                cwd=str(rec.get("cwd") or "").strip() or None,
            )
            async with stdio_client(params) as (read, write):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    yield session
        elif transport == "sse":
            url = str(rec.get("url") or "").strip()
            if not url:
                raise ValueError("SSE MCP 服务需要提供 URL")
            async with sse_client(url, headers=headers or None, timeout=20.0) as (read, write):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    yield session
        else:
            url = str(rec.get("url") or "").strip()
            if not url:
                raise ValueError("HTTP MCP 服务需要提供 URL")
            async with streamablehttp_client(url, headers=headers or None, timeout=20.0) as (read, write, _):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    yield session

    async def connect_and_save(self, payload: dict[str, Any]) -> dict[str, Any]:
        sid = str(payload.get("id") or "").strip()
        if not sid:
            raise ValueError("请填写服务 ID")
        sid = _sanitize(sid)
        recs = self._load_records()
        prev = recs.get(sid) or {}

        transport = str(payload.get("transport") or prev.get("transport") or "http").lower()
        if transport not in ("stdio", "http", "sse"):
            transport = "http"

        raw_args = payload.get("args")
        if isinstance(raw_args, str):
            args_list = [x for x in raw_args.split() if x]
        elif isinstance(raw_args, list):
            args_list = [str(x) for x in raw_args]
        else:
            args_list = list(prev.get("args") or [])

        raw_headers = payload.get("headers")
        if raw_headers is None:
            headers = dict(prev.get("headers") or {})
        elif isinstance(raw_headers, dict):
            headers = {str(k).strip(): str(v) for k, v in raw_headers.items() if str(k).strip()}
        else:
            headers = {}

        raw_env = payload.get("env")
        if raw_env is None:
            env = dict(prev.get("env") or {})
        elif isinstance(raw_env, dict):
            env = {str(k).strip(): str(v) for k, v in raw_env.items() if str(k).strip()}
        else:
            env = {}

        rec: dict[str, Any] = {
            "id": sid,
            "name": str(payload.get("name") or prev.get("name") or sid).strip(),
            "transport": transport,
            "label": str(payload.get("label") or transport.upper()),
            "url": str(payload.get("url") or prev.get("url") or "").strip(),
            "command": str(payload.get("command") or prev.get("command") or "").strip(),
            "args": args_list,
            "cwd": str(payload.get("cwd") or prev.get("cwd") or "").strip(),
            "headers": headers,
            "env": env,
            "active": True,
            "chat": bool(payload.get("chat", prev.get("chat", True))),
            "autoRead": bool(payload.get("autoRead", prev.get("autoRead", True))),
            "custom": bool(payload.get("custom", prev.get("custom", True))),
            "aliases": list(payload.get("aliases") or prev.get("aliases") or []),
            "index": int(payload.get("index", prev.get("index", 0))),
            "revision": make_secret()[:16],
        }

        async with self._open_session(rec) as session:
            listed = await session.list_tools()
            tools = [_serialize_tool(t) for t in (listed.tools or [])]
            rec["tools"] = tools
            rec["checked"] = int(time.time() * 1000)

        recs[sid] = rec
        self._save_records(recs)
        return {"connection": self._public_info(rec), "tools": tools}

    def update_access(self, sid: str, *, chat: bool | None = None, auto_read: bool | None = None, active: bool | None = None) -> dict[str, Any]:
        recs = self._load_records()
        rec = recs.get(sid)
        if not rec:
            raise ValueError("未找到该 MCP 服务")
        if chat is not None:
            rec["chat"] = bool(chat)
        if auto_read is not None:
            rec["autoRead"] = bool(auto_read)
        if active is not None:
            rec["active"] = bool(active)
        rec["revision"] = make_secret()[:16]
        recs[sid] = rec
        self._save_records(recs)
        return self._public_info(rec)

    def remove(self, sid: str) -> None:
        recs = self._load_records()
        recs.pop(sid, None)
        self._save_records(recs)

    def get_tools(self, sid: str) -> list[dict[str, Any]]:
        rec = self._load_records().get(sid)
        return list(rec.get("tools") or []) if rec else []

    async def call_tool(self, sid: str, tool_name: str, arguments: dict[str, Any]) -> str:
        rec = self._load_records().get(sid)
        if not rec or not rec.get("active", True):
            raise RuntimeError(f"MCP service '{sid}' is not active")
        async with self._open_session(rec) as session:
            result = await session.call_tool(tool_name, arguments=arguments or {})
            return _extract_result_text(result)

    def build_registry_tools(self, only_chat: bool = True) -> list[ToolDef]:
        """Return ToolDefs for ALL enabled MCP services so they coexist with built-in tools."""
        out: list[ToolDef] = []
        recs = self._load_records()
        for sid, rec in sorted(recs.items(), key=lambda kv: kv[0].lower()):
            if not rec.get("active", True):
                continue
            if only_chat and not rec.get("chat", True):
                continue
            auto_read = bool(rec.get("autoRead", True))
            service_label = str(rec.get("name") or sid)
            for t in sorted(rec.get("tools") or [], key=lambda item: str(item.get("name") or "").lower()):
                orig_name = str(t.get("name") or "")
                if not orig_name:
                    continue
                fn_name = f"mcp__{_sanitize(sid)}__{_sanitize(orig_name)}"[:64]
                is_ro = bool(t.get("read", False))
                schema = t.get("inputSchema") or {"type": "object", "properties": {}}
                desc = f"[MCP:{service_label}] {t.get('description') or orig_name}"

                def _make_classifier(ro: bool, allow_ro: bool, srv: str, tn: str):
                    def _classify(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
                        if ro and allow_ro:
                            return RiskAssessment(level="auto")
                        return RiskAssessment(
                            level="medium",
                            title=f"调用 MCP 工具：{srv} / {tn}",
                            summary=json.dumps(args, ensure_ascii=False)[:600],
                        )
                    return _classify

                def _make_handler(s_id: str, tn: str):
                    async def _handler(args: dict[str, Any], ctx: ToolContext) -> str:
                        return await self.call_tool(s_id, tn, args)
                    return _handler

                out.append(
                    ToolDef(
                        name=fn_name,
                        description=desc,
                        parameters=schema,
                        classify_risk=_make_classifier(is_ro, auto_read, service_label, orig_name),
                        handler=_make_handler(sid, orig_name),
                        source=f"mcp:{sid}",
                    )
                )
        return out
