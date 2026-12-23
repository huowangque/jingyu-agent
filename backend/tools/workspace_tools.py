"""Workspace tools for agenda tasks, memories, and archived documents."""

from __future__ import annotations

import json
import secrets
import time
from typing import Any

from ..store import SHARED_SPACE
from .registry import RiskAssessment, ToolContext, ToolDef, always_auto


def _uid(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(12)}"


async def _agenda_list(args: dict[str, Any], ctx: ToolContext) -> str:
    q = str(args.get("query") or "").strip().lower()
    items = ctx.store.list_by_kind("task", scope=ctx.scope) + ctx.store.list_by_kind("task", scope=SHARED_SPACE)
    out = []
    for it in items:
        d = it["data"]
        if q and q not in str(d.get("text", "")).lower() and q not in str(d.get("note", "")).lower():
            continue
        out.append(
            {
                "id": it["id"],
                "scope": it.get("scope") or "personal",
                "text": d.get("text", ""),
                "date": d.get("date", ""),
                "time": d.get("time", ""),
                "done": bool(d.get("done")),
                "important": bool(d.get("important")),
            }
        )
    return json.dumps({"count": len(out), "tasks": out[:100]}, ensure_ascii=False)


def _classify_agenda_write(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    op = str(args.get("op") or "add")
    text = str(args.get("text") or args.get("id") or "")
    when = " ".join(x for x in (str(args.get("date") or ""), str(args.get("time") or "")) if x)
    labels = {"add": "新增待办", "complete": "完成待办", "reschedule": "修改待办时间"}
    return RiskAssessment(
        level="medium",
        title=labels.get(op, "修改待办"),
        summary=f"{text}" + (f"（{when}）" if when else ""),
    )


async def _agenda_write(args: dict[str, Any], ctx: ToolContext) -> str:
    op = str(args.get("op") or "add")
    if op == "add":
        text = str(args.get("text") or "").strip()
        if not text:
            raise ValueError("text is required for add")
        scope = SHARED_SPACE if args.get("shared") else ctx.scope
        rec = {
            "scope": scope,
            "id": _uid("task"),
            "kind": "task",
            "data": {
                "text": text[:1000],
                "date": str(args.get("date") or "")[:10],
                "time": str(args.get("time") or "")[:5],
                "done": False,
                "important": bool(args.get("important", False)),
                "note": str(args.get("note") or "")[:2000],
            },
            "expected": "",
        }
        saved = ctx.store.commit([rec])[0]
        return json.dumps({"ok": True, "op": "add", "task": saved}, ensure_ascii=False)

    task_id = str(args.get("id") or "").strip()
    old = ctx.store.get_record(task_id)
    if not old or old["kind"] != "task" or old["data"] is None:
        raise FileNotFoundError(f"Task not found: {task_id}")
    data = dict(old["data"])
    if op == "complete":
        data["done"] = True
    elif op == "reschedule":
        if "date" in args:
            data["date"] = str(args.get("date") or "")[:10]
        if "time" in args:
            data["time"] = str(args.get("time") or "")[:5]
    else:
        raise ValueError(f"Unknown agenda op: {op}")
    saved = ctx.store.commit(
        [{"scope": old.get("scope", ""), "id": task_id, "kind": "task", "data": data, "expected": old["version"]}]
    )[0]
    return json.dumps({"ok": True, "op": op, "task": saved}, ensure_ascii=False)


async def _memory_search(args: dict[str, Any], ctx: ToolContext) -> str:
    q = str(args.get("query") or "").strip().lower()
    items = ctx.store.list_by_kind("memory", scope=ctx.scope) + ctx.store.list_by_kind("memory", scope=SHARED_SPACE)
    out = []
    for it in items:
        d = it["data"]
        if not d.get("active", True):
            continue
        if q and q not in str(d.get("text", "")).lower():
            continue
        out.append(
            {
                "id": it["id"],
                "scope": it.get("scope") or "personal",
                "category": d.get("category", "其他"),
                "text": d.get("text", ""),
            }
        )
    return json.dumps({"count": len(out), "memories": out[:60]}, ensure_ascii=False)


def _classify_memory_write(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    text = str(args.get("text") or "").strip()
    cat = str(args.get("category") or "个人偏好")
    where = "团队共享记忆" if args.get("shared") else "个人记忆"
    return RiskAssessment(level="medium", title=f"写入{where}（{cat}）", summary=text)


async def _memory_write(args: dict[str, Any], ctx: ToolContext) -> str:
    text = str(args.get("text") or "").strip()
    if not text:
        raise ValueError("text is required")
    cat = str(args.get("category") or "个人偏好")
    if cat not in ("个人偏好", "关于我", "灵感", "灵魂", "其他"):
        cat = "个人偏好"
    scope = SHARED_SPACE if args.get("shared") else ctx.scope
    saved = ctx.store.commit(
        [
            {
                "scope": scope,
                "id": _uid("memory"),
                "kind": "memory",
                "data": {"text": text[:4000], "category": cat, "active": True},
                "expected": "",
            }
        ]
    )[0]
    return json.dumps({"ok": True, "memory": saved}, ensure_ascii=False)


SHARED_LIBRARY = "__shared__"


def _current_project_id(ctx: ToolContext) -> str:
    try:
        return str(ctx.store.get_identity(ctx.scope).get("projectId") or "")
    except Exception:
        return ""


def _doc_project_id(rec: dict[str, Any], store: Any) -> str:
    data = rec.get("data") or {}
    if "projectId" in data and data["projectId"] is not None:
        return str(data["projectId"])
    sc = str(rec.get("scope") or "")
    if sc == SHARED_SPACE:
        return SHARED_LIBRARY
    try:
        return str(store.get_identity(sc).get("projectId") or "")
    except Exception:
        return ""


async def _doc_list(args: dict[str, Any], ctx: ToolContext) -> str:
    q = str(args.get("query") or "").strip().lower()
    my_pid = _current_project_id(ctx)
    items = ctx.store.list_by_kind("document")
    out = []
    for it in items:
        d = it["data"]
        if not d.get("active", True):
            continue
        doc_pid = _doc_project_id(it, ctx.store)
        if doc_pid not in (my_pid, SHARED_LIBRARY):
            continue
        if q and q not in str(d.get("name", "")).lower() and q not in str(d.get("text", "")).lower():
            continue
        out.append(
            {
                "id": it["id"],
                "scope": it.get("scope") or "personal",
                "projectId": doc_pid,
                "name": d.get("name", ""),
                "chars": len(str(d.get("text", ""))),
            }
        )
    return json.dumps({"count": len(out), "documents": out[:80]}, ensure_ascii=False)


async def _doc_read(args: dict[str, Any], ctx: ToolContext) -> str:
    doc_id = str(args.get("id") or "").strip()
    rec = ctx.store.get_record(doc_id)
    if not rec or rec["kind"] != "document" or rec["data"] is None:
        raise FileNotFoundError(f"Document not found: {doc_id}")
    my_pid = _current_project_id(ctx)
    doc_pid = _doc_project_id(rec, ctx.store)
    if doc_pid not in (my_pid, SHARED_LIBRARY):
        raise PermissionError("Document belongs to another project")
    text = str(rec["data"].get("text", ""))
    offset = max(0, int(args.get("offset") or 0))
    chunk = text[offset : offset + 12000]
    return json.dumps(
        {
            "id": doc_id,
            "projectId": doc_pid,
            "name": rec["data"].get("name", ""),
            "offset": offset,
            "totalChars": len(text),
            "content": chunk,
        },
        ensure_ascii=False,
    )


def _classify_doc_save(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    name = str(args.get("name") or "未命名文档")
    text = str(args.get("text") or "")
    where = "跨项目共享资料库" if args.get("shared") else "当前项目资料库"
    return RiskAssessment(level="medium", title=f"归档至{where}：{name}", summary=f"长度 {len(text)} 字符")


async def _doc_save(args: dict[str, Any], ctx: ToolContext) -> str:
    name = str(args.get("name") or "").strip()
    text = str(args.get("text") or "").strip()
    if not name or not text:
        raise ValueError("name and text are required")
    is_shared = bool(args.get("shared"))
    scope = SHARED_SPACE if is_shared else ctx.scope
    data: dict[str, Any] = {"name": name[:200], "text": text[:200000], "active": True, "generated": True}
    if not is_shared:
        data["projectId"] = _current_project_id(ctx)
    saved = ctx.store.commit(
        [
            {
                "scope": scope,
                "id": _uid("doc"),
                "kind": "document",
                "data": data,
                "expected": "",
            }
        ]
    )[0]
    out_pid = SHARED_LIBRARY if is_shared else data["projectId"]
    return json.dumps({"ok": True, "document": {"id": saved["id"], "name": name, "projectId": out_pid}}, ensure_ascii=False)


def _now_ms() -> int:
    return int(time.time() * 1000)


def _thread_turn_stats(store: Any, scope: str) -> dict[str, dict[str, Any]]:
    stats: dict[str, dict[str, Any]] = {}
    for row in store.list_by_kind("turn", scope=scope):
        data = row.get("data") or {}
        tid = str(data.get("threadId") or "")
        entry = stats.setdefault(tid, {"count": 0, "updated": 0, "preview": ""})
        entry["count"] += 1
        at = int(row.get("at") or 0)
        if at >= entry["updated"]:
            entry["updated"] = at
            msgs = data.get("messages") or []
            if msgs:
                txt = str(msgs[-1].get("text") or msgs[0].get("text") or "").strip().replace("\n", " ")
                entry["preview"] = txt[:120]
    return stats


async def _thread_list(args: dict[str, Any], ctx: ToolContext) -> str:
    target_scope = ctx.scope if args.get("scope_id") is None else str(args.get("scope_id") or "")
    stats = _thread_turn_stats(ctx.store, target_scope)
    main_stat = stats.get("", {"count": 0, "updated": 0, "preview": ""})
    threads: list[dict[str, Any]] = [
        {
            "id": "",
            "title": "助理会话",
            "summary": main_stat["preview"],
            "origin": "user",
            "reason": "",
            "status": "active",
            "turnCount": main_stat["count"],
            "updated": main_stat["updated"],
        }
    ]
    for row in ctx.store.list_by_kind("thread", scope=target_scope):
        d = row.get("data") or {}
        if d.get("status") == "archived":
            continue
        st = stats.get(row["id"], {"count": 0, "updated": 0, "preview": ""})
        threads.append(
            {
                "id": row["id"],
                "title": str(d.get("title") or ""),
                "summary": str(d.get("summary") or st["preview"])[:240],
                "origin": str(d.get("origin") or "user"),
                "reason": str(d.get("reason") or "")[:200],
                "status": str(d.get("status") or "active"),
                "turnCount": st["count"],
                "updated": max(int(d.get("updated") or 0), st["updated"]),
            }
        )
    threads.sort(key=lambda x: (0 if x["id"] == "" else 1, -x["updated"]))
    return json.dumps({"scope": target_scope, "count": len(threads), "threads": threads}, ensure_ascii=False)


async def _thread_create(args: dict[str, Any], ctx: ToolContext) -> str:
    title = str(args.get("title") or "").strip()[:80]
    if not title:
        raise ValueError("title is required")
    summary = str(args.get("summary") or "").strip()[:400]
    reason = str(args.get("reason") or "").strip()[:300]
    opening = str(args.get("opening_message") or "").strip()[:4000]
    ts = _now_ms()
    tid = _uid("thread")
    edits: list[dict[str, Any]] = [
        {
            "scope": ctx.scope,
            "id": tid,
            "kind": "thread",
            "data": {
                "title": title,
                "summary": summary or (opening[:120] if opening else ""),
                "status": "active",
                "origin": "assistant",
                "createdBy": ctx.scope,
                "reason": reason,
                "created": ts,
                "updated": ts,
            },
            "expected": "",
        }
    ]
    if opening:
        msg_id = _uid("msg")
        edits.append(
            {
                "scope": ctx.scope,
                "id": f"turn_{msg_id}",
                "kind": "turn",
                "data": {
                    "threadId": tid,
                    "messages": [
                        {
                            "id": msg_id,
                            "role": "assistant",
                            "text": opening,
                            "at": ts,
                            "origin": "model",
                            "opening": True,
                        }
                    ],
                },
                "expected": "",
            }
        )
    saved_rows = ctx.store.commit(edits)
    owner_name = str(ctx.store.get_identity(ctx.scope).get("name") or "Omni")
    eff_summary = summary or (opening[:120] if opening else "")
    if ctx.emit is not None:
        await ctx.emit(
            {
                "threadCreated": {
                    "id": tid,
                    "title": title,
                    "summary": eff_summary,
                    "reason": reason,
                    "scope": ctx.scope,
                    "ownerName": owner_name,
                    "records": saved_rows,
                }
            }
        )
    return json.dumps(
        {
            "ok": True,
            "threadId": tid,
            "title": title,
            "summary": eff_summary,
            "reason": reason,
            "scope": ctx.scope,
            "ownerName": owner_name,
        },
        ensure_ascii=False,
    )


def _classify_thread_read(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    target_scope = ctx.scope if args.get("scope_id") is None else str(args.get("scope_id") or "")
    tid = str(args.get("thread_id") or "")
    if target_scope == ctx.scope:
        return RiskAssessment(level="auto", title="跨对话读取", summary=tid or "助理会话")
    ident = ctx.store.get_identity(target_scope)
    who = ident.get("name") or target_scope or "默认助理"
    return RiskAssessment(
        level="medium",
        title="跨助理读取对话",
        summary=f"只读读取「{who}」的对话 {tid or '助理会话'}",
    )


async def _thread_read(args: dict[str, Any], ctx: ToolContext) -> str:
    target_scope = ctx.scope if args.get("scope_id") is None else str(args.get("scope_id") or "")
    tid = str(args.get("thread_id") or "").strip()
    limit = max(1, min(60, int(args.get("limit") or 20)))
    turns = [
        r
        for r in ctx.store.list_by_kind("turn", scope=target_scope)
        if str((r.get("data") or {}).get("threadId") or "") == tid
    ]
    turns.sort(key=lambda r: int(r.get("at") or 0))
    messages: list[dict[str, Any]] = []
    for row in turns:
        for m in (row.get("data") or {}).get("messages") or []:
            role = m.get("role")
            text = str(m.get("text") or "").strip()
            if role in ("user", "assistant") and text:
                messages.append({"role": role, "text": text[:2000], "at": m.get("at")})
    title = "助理会话"
    if tid:
        trec = ctx.store.get_record(tid)
        if trec and isinstance(trec.get("data"), dict):
            title = str(trec["data"].get("title") or tid)
    return json.dumps(
        {
            "scope": target_scope,
            "threadId": tid,
            "title": title,
            "count": len(messages),
            "messages": messages[-limit:],
        },
        ensure_ascii=False,
    )


def build_workspace_tools() -> list[ToolDef]:
    return [
        ToolDef(
            name="agenda_list",
            description="List personal and shared agenda tasks/reminders.",
            parameters={
                "type": "object",
                "properties": {"query": {"type": "string", "description": "Optional keyword filter."}},
            },
            classify_risk=always_auto,
            handler=_agenda_list,
        ),
        ToolDef(
            name="agenda_write",
            description="Add, complete, or reschedule a task in the agenda (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "op": {"type": "string", "enum": ["add", "complete", "reschedule"]},
                    "id": {"type": "string", "description": "Task ID for complete/reschedule."},
                    "text": {"type": "string", "description": "Task title for add."},
                    "date": {"type": "string", "description": "YYYY-MM-DD date."},
                    "time": {"type": "string", "description": "HH:mm time."},
                    "important": {"type": "boolean"},
                    "note": {"type": "string"},
                    "shared": {"type": "boolean"},
                },
                "required": ["op"],
            },
            classify_risk=_classify_agenda_write,
            handler=_agenda_write,
        ),
        ToolDef(
            name="memory_search",
            description="Search active personal and shared memories/preferences.",
            parameters={
                "type": "object",
                "properties": {"query": {"type": "string", "description": "Optional keyword filter."}},
            },
            classify_risk=always_auto,
            handler=_memory_search,
        ),
        ToolDef(
            name="memory_write",
            description="Save a long-term memory or preference (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "Memory text to save."},
                    "category": {"type": "string", "enum": ["个人偏好", "关于我", "灵感", "灵魂", "其他"]},
                    "shared": {"type": "boolean"},
                },
                "required": ["text"],
            },
            classify_risk=_classify_memory_write,
            handler=_memory_write,
        ),
        ToolDef(
            name="doc_list",
            description="List documents archived in the personal and shared workspace library.",
            parameters={
                "type": "object",
                "properties": {"query": {"type": "string", "description": "Optional keyword filter."}},
            },
            classify_risk=always_auto,
            handler=_doc_list,
        ),
        ToolDef(
            name="doc_read",
            description="Read content from an archived library document by id.",
            parameters={
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "Document ID returned by doc_list."},
                    "offset": {"type": "integer", "description": "Character offset (default 0)."},
                },
                "required": ["id"],
            },
            classify_risk=always_auto,
            handler=_doc_read,
        ),
        ToolDef(
            name="doc_save",
            description="Save a generated report or note to the workspace document library (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Document title."},
                    "text": {"type": "string", "description": "Markdown/plain text content."},
                    "shared": {"type": "boolean"},
                },
                "required": ["name", "text"],
            },
            classify_risk=_classify_doc_save,
            handler=_doc_save,
        ),
        ToolDef(
            name="thread_list",
            description="List summaries of conversation threads for this assistant (or another assistant by scope_id) without loading raw messages.",
            parameters={
                "type": "object",
                "properties": {
                    "scope_id": {
                        "type": "string",
                        "description": "Optional target assistant scope ID (omit for current assistant; empty string for default assistant).",
                    }
                },
            },
            classify_risk=always_auto,
            handler=_thread_list,
        ),
        ToolDef(
            name="thread_create",
            description="Proactively open a new isolated conversation thread for this assistant when the user starts a distinct sub-task or parallel topic.",
            parameters={
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "Short topic title for the new thread."},
                    "summary": {"type": "string", "description": "Concise summary of the thread purpose."},
                    "reason": {"type": "string", "description": "Why the assistant opened this thread."},
                    "opening_message": {
                        "type": "string",
                        "description": "Optional opening assistant message saved in the new thread.",
                    },
                },
                "required": ["title"],
            },
            classify_risk=always_auto,
            handler=_thread_create,
        ),
        ToolDef(
            name="thread_read",
            description="Explicitly read messages from another isolated thread (auto for current assistant; requires approval for another assistant).",
            parameters={
                "type": "object",
                "properties": {
                    "thread_id": {
                        "type": "string",
                        "description": "Thread ID from thread_list (empty string means main thread).",
                    },
                    "scope_id": {
                        "type": "string",
                        "description": "Optional target assistant scope ID.",
                    },
                    "limit": {"type": "integer", "description": "Maximum recent messages to return (1-60)."},
                },
                "required": ["thread_id"],
            },
            classify_risk=_classify_thread_read,
            handler=_thread_read,
        ),
    ]
