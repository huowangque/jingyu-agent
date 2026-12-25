"""Composable tool registry with parallel read execution and serial approvals."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from langchain_core.tools import StructuredTool

from ..approval import ApprovalHub
from ..config import AgentConfig, ConfigManager
from ..llm import EmitFn, ToolCallItem
from ..store import Store


@dataclass
class RiskAssessment:
    level: str  # "auto" | "medium" | "high"
    title: str = ""
    summary: str = ""
    diff: str | None = None


@dataclass
class ToolContext:
    session_id: str
    scope: str
    store: Store
    config_mgr: ConfigManager
    agent_cfg: AgentConfig
    approvals: ApprovalHub
    emit: EmitFn | None = None
    extra: dict[str, Any] = field(default_factory=dict)
    rollbacks: Any = None


RiskFn = Callable[[dict[str, Any], ToolContext], RiskAssessment]
HandlerFn = Callable[[dict[str, Any], ToolContext], Awaitable[str]]


def _canonicalize(obj: Any) -> Any:
    """Recursively sort dict keys so tool schemas serialize deterministically."""
    if isinstance(obj, dict):
        return {k: _canonicalize(obj[k]) for k in sorted(obj.keys())}
    if isinstance(obj, list):
        return [_canonicalize(v) for v in obj]
    return obj


@dataclass
class ToolDef:
    name: str
    description: str
    parameters: dict[str, Any]
    classify_risk: RiskFn
    handler: HandlerFn
    source: str = "builtin"  # "builtin" | "mcp:<service_id>"

    def to_openai_schema(self) -> dict[str, Any]:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": _canonicalize(self.parameters),
            },
        }

    def to_langchain_tool(self, ctx: ToolContext) -> StructuredTool:
        raw_schema = dict(self.parameters) if isinstance(self.parameters, dict) else {"type": "object", "properties": {}}
        raw_schema.setdefault("type", "object")
        raw_schema.setdefault("properties", {})
        schema = _canonicalize(raw_schema)

        async def _invoke(**kwargs: Any) -> str:
            raw = str(await self.handler(kwargs, ctx))
            # Preserve full JSON payloads carrying screenshot data URLs so callers can extract images before clipping text.
            if '"_image_data_url"' in raw:
                return raw
            return _clip(raw)

        return StructuredTool.from_function(
            coroutine=_invoke,
            name=self.name,
            description=self.description,
            args_schema=schema,
        )


def always_auto(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    return RiskAssessment(level="auto")


def _clip(text: str, limit: int = 24000) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + f"\n... [truncated {len(text) - limit} chars]"


class ToolRegistry:
    """Holds all built-in and enabled MCP tools with no mutual exclusion."""

    def __init__(self) -> None:
        self._tools: dict[str, ToolDef] = {}

    def register(self, tool: ToolDef) -> None:
        self._tools[tool.name] = tool

    def get(self, name: str) -> ToolDef | None:
        return self._tools.get(name)

    def _sorted_tools(self) -> list[ToolDef]:
        return sorted(self._tools.values(), key=lambda t: t.name)

    def schemas(self) -> list[dict[str, Any]]:
        return [t.to_openai_schema() for t in self._sorted_tools()]

    def list_names(self) -> list[str]:
        return [t.name for t in self._sorted_tools()]

    def mcp_names(self) -> list[str]:
        return [t.name for t in self._sorted_tools() if t.source.startswith("mcp:")]

    def to_langchain_tools(self, ctx: ToolContext) -> list[StructuredTool]:
        return [t.to_langchain_tool(ctx) for t in self._sorted_tools()]

    def to_langchain_tool_map(self, ctx: ToolContext) -> dict[str, StructuredTool]:
        return {t.name: t.to_langchain_tool(ctx) for t in self._sorted_tools()}

    async def _run_one(self, call: ToolCallItem, tool: ToolDef, ctx: ToolContext, risk: RiskAssessment) -> dict[str, Any]:
        t0 = time.monotonic()
        args = call.parsed_args()
        trace: dict[str, Any] = {
            "id": call.id,
            "name": call.name,
            "args": args,
            "risk": risk.level,
            "source": tool.source,
            "status": "running",
        }
        if ctx.emit:
            await ctx.emit({"tool_call": dict(trace)})

        if risk.level != "auto":
            trace["status"] = "waiting"
            if ctx.emit:
                await ctx.emit({"tool_call": dict(trace)})
            outcome = await ctx.approvals.request_approval(
                session_id=ctx.session_id,
                tool=call.name,
                risk=risk.level,
                title=risk.title or f"确认执行工具 {call.name}",
                summary=risk.summary or "",
                args=args,
                diff=risk.diff,
                emit=ctx.emit,
            )
            if not outcome.approved:
                reason = outcome.note or "用户拒绝执行此操作"
                msg = f"DENIED: {reason}"
                dur = int((time.monotonic() - t0) * 1000)
                trace.update({"status": "denied", "ok": False, "output": msg, "durationMs": dur})
                if ctx.emit:
                    await ctx.emit({"tool_result": dict(trace)})
                return trace
            trace["status"] = "running"
            if ctx.emit:
                await ctx.emit({"tool_call": dict(trace)})

        try:
            raw_out = await tool.handler(args, ctx)
            output = _clip(str(raw_out))
            dur = int((time.monotonic() - t0) * 1000)
            trace.update({"status": "done", "ok": True, "output": output, "durationMs": dur})
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            output = f"ERROR: {exc}"
            dur = int((time.monotonic() - t0) * 1000)
            trace.update({"status": "error", "ok": False, "output": output, "durationMs": dur})
        if ctx.emit:
            await ctx.emit({"tool_result": dict(trace)})
        return trace

    async def execute_batch(self, calls: list[ToolCallItem], ctx: ToolContext) -> list[dict[str, Any]]:
        results_by_id: dict[str, dict[str, Any]] = {}
        auto_tasks: list[asyncio.Task[dict[str, Any]]] = []
        confirm_queue: list[tuple[ToolCallItem, ToolDef, RiskAssessment]] = []

        for call in calls:
            tool = self._tools.get(call.name)
            if tool is None:
                err_trace = {
                    "id": call.id,
                    "name": call.name,
                    "args": call.parsed_args(),
                    "risk": "auto",
                    "status": "error",
                    "ok": False,
                    "output": f"ERROR: Unknown tool '{call.name}'",
                    "durationMs": 0,
                }
                if ctx.emit:
                    await ctx.emit({"tool_result": err_trace})
                results_by_id[call.id] = err_trace
                continue
            try:
                risk = tool.classify_risk(call.parsed_args(), ctx)
            except Exception as exc:
                err_trace = {
                    "id": call.id,
                    "name": call.name,
                    "args": call.parsed_args(),
                    "risk": "auto",
                    "status": "error",
                    "ok": False,
                    "output": f"ERROR: Invalid tool arguments: {exc}",
                    "durationMs": 0,
                }
                if ctx.emit:
                    await ctx.emit({"tool_result": err_trace})
                results_by_id[call.id] = err_trace
                continue
            if risk.level == "auto":
                auto_tasks.append(asyncio.create_task(self._run_one(call, tool, ctx, risk)))
            else:
                confirm_queue.append((call, tool, risk))

        if auto_tasks:
            done_auto = await asyncio.gather(*auto_tasks)
            for item in done_auto:
                results_by_id[item["id"]] = item

        # Run approval-gated tools serially to avoid overlapping confirmation cards.
        for call, tool, risk in confirm_queue:
            res = await self._run_one(call, tool, ctx, risk)
            results_by_id[res["id"]] = res

        return [results_by_id[c.id] for c in calls]
