"""LangGraph-backed multi-assistant group discussion runner with task assignment and live streaming."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
import sys
import time
from typing import Any, AsyncIterator, Callable, TypedDict

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.graph import END, START, StateGraph

from .agent import AgentRuntime
from .plugins import HUMANIZER_PLUGIN_ID
from .prompts import MEETING_SYSTEM_PROMPT
from .store import SHARED_SPACE, THREAD_ID_RE, Store, now_ms
from .tools.humanizer import humanizer_prompt_directive

MEETING_PROMPT = MEETING_SYSTEM_PROMPT
MAX_GROUP_DEPTH = 99
DEFAULT_GROUP_DEPTH = 6
VALID_WORKFLOWS = ("discuss", "plan_tasks", "auto_execute")
ACTIVE_TASK_STAGES = ("planning", "executing", "reporting")
_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)
_MOD_CONCLUDE_RE = re.compile(r"^\s*ACTION\s*[:：]\s*CONCLUDE\b", re.IGNORECASE)
_MOD_FOCUS_RE = re.compile(r"^\s*FOCUS\s*[:：]\s*(.+?)\s*$", re.IGNORECASE)
_GENERIC_ROLES = frozenset({"", "个人助理", "综合助理", "综合 agent", "通用助理"})
_SEAT_LENSES = (
    "核心方案构想与主架构（提出具体机制、核心公式/结构与收敛方向）",
    "批判性审查与反例验证（专找隐含假设、数值/逻辑反例与可证伪实验判据）",
    "工程落地与边界约束（关注实现复杂度、系统集成兼容性、退化边界与取舍）",
)


def _member_lens(person: dict[str, Any], seat_idx: int) -> str:
    role = str(person.get("role") or "").strip()
    if role.lower() in _GENERIC_ROLES:
        return _SEAT_LENSES[seat_idx % len(_SEAT_LENSES)]
    return role


def _group_cache_key(provider_id: str, model: str, group_id: str, member_id: str) -> str:
    raw = f"{provider_id}:{model}:{group_id}:{member_id}".encode("utf-8")
    return "oc-grp-" + hashlib.sha256(raw).hexdigest()[:24]


def _build_round_static_header(state: dict[str, Any]) -> str:
    parts = [f"群聊类型：{state['scope_label']}"]
    if state.get("workflow") in ("plan_tasks", "auto_execute"):
        parts.append(
            "协作机制：讨论结束后系统会自动汇总并拆解可执行任务，由成员立即并行调用工具执行并回群汇报；"
            "当前阶段请专注讨论原议题本身的核心思路与具体方案，不要讨论排期、建表字段、分工细则或谁在几点交稿。"
        )
    if state.get("history_text"):
        parts.append(f"近期群聊记录：\n{state['history_text']}")
    if state.get("excerpt"):
        parts.append(f"引用片段：\n{str(state['excerpt'])[:4000]}")
    parts.append(f"本轮原始议题：{state['topic']}")
    return "\n\n".join(parts)


def _build_discussion_messages(
    static_header: str,
    posts: list[dict[str, Any]],
    people: list[dict[str, Any]],
    member_id: str,
    turn_cue: str,
) -> list[dict[str, str]]:
    name_map = {str(p["id"]): str(p["name"]) for p in people}
    kept_posts = posts[-24:] if len(posts) > 30 else posts
    # Keep index 0 strictly immutable for KV-cache prefix reuse across turns.
    msgs: list[dict[str, str]] = [{"role": "user", "content": static_header}]
    for post in kept_posts:
        if not isinstance(post, dict):
            continue
        txt = str(post.get("text") or "").strip()
        if not txt:
            continue
        pid = _resolve_member_id(post.get("member"), "")
        if pid == member_id:
            if len(msgs) >= 2 and msgs[-1]["role"] == "assistant":
                msgs[-1]["content"] += "\n\n" + txt
            else:
                msgs.append({"role": "assistant", "content": txt})
        else:
            who = name_map.get(pid, "成员")
            phase = post.get("phase")
            tag = "（总结）" if phase == "summary" else ("（汇报）" if phase == "report" else "")
            line = f"[{who}{tag}]：{txt}"
            if len(msgs) >= 2 and msgs[-1]["role"] == "user":
                msgs[-1]["content"] += "\n\n" + line
            else:
                msgs.append({"role": "user", "content": line})
    msgs.append({"role": "user", "content": turn_cue})
    return msgs


def _resolve_member_id(raw: Any, fallback: str) -> str:
    return fallback if raw is None else str(raw)


def _parse_moderator_output(raw: str) -> tuple[bool, str]:
    conclude = False
    focus = ""
    for line in str(raw or "").splitlines():
        if _MOD_CONCLUDE_RE.match(line):
            conclude = True
        elif not focus:
            m = _MOD_FOCUS_RE.match(line)
            if m:
                focus = m.group(1).strip()[:240]
    return conclude, focus


def _uid(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(12)}"


def _append_thinking_step(
    steps: list[dict[str, Any]],
    chunk: str,
    step: int | None,
) -> tuple[list[dict[str, Any]], str, int]:
    prev = [dict(s) for s in steps]
    target_step = int(step) if isinstance(step, int) and step >= 1 else (int(prev[-1]["step"]) if prev else 1)
    for item in prev:
        if item.get("step") == target_step:
            item["text"] = str(item.get("text") or "") + chunk
            break
    else:
        prev.append({"step": target_step, "text": chunk})
        prev.sort(key=lambda s: int(s.get("step") or 1))
    if len(prev) == 1:
        combined = str(prev[0].get("text") or "")
    else:
        combined = "\n\n".join(
            f"[第 {s['step']} 轮思考]\n{str(s.get('text') or '').rstrip()}"
            for s in prev
        )
    return prev, combined, target_step


def _upsert_trace(traces: list[dict[str, Any]], item: dict[str, Any]) -> list[dict[str, Any]]:
    tid = str(item.get("id") or "")
    out = [dict(t) for t in traces]
    for idx, existing in enumerate(out):
        if tid and existing.get("id") == tid:
            merged = dict(existing)
            merged.update(item)
            out[idx] = merged
            return out
    out.append(dict(item))
    return out


def _compact_msg_for_store(msg: dict[str, Any]) -> dict[str, Any]:
    out = dict(msg)
    out["text"] = str(out.get("text") or "")[:120000]
    thinking_steps = out.get("thinkingSteps")
    if isinstance(thinking_steps, list) and thinking_steps:
        out["thinkingSteps"] = [
            {"step": int(s.get("step") or 1), "text": str(s.get("text") or "")[:40000]}
            for s in thinking_steps
        ]
    else:
        out.pop("thinkingSteps", None)
    if out.get("thinking"):
        out["thinking"] = str(out["thinking"])[:60000]
    raw_traces = out.get("traces")
    if isinstance(raw_traces, list):
        compacted_traces: list[dict[str, Any]] = []
        for tr in raw_traces:
            tc = dict(tr)
            if isinstance(tc.get("output"), str) and len(tc["output"]) > 10000:
                tc["output"] = tc["output"][:10000] + "\n... [truncated]"
            compacted_traces.append(tc)
        out["traces"] = compacted_traces
    if len(json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > 1_500_000:
        traces = list(out.get("traces") or [])
        for tc in traces:
            if isinstance(tc.get("output"), str) and len(tc["output"]) > 200:
                tc["output"] = tc["output"][:200] + " ... [truncated]"
            if len(json.dumps({**out, "traces": traces}, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) <= 1_400_000:
                break
        out["traces"] = traces
    return out


def _round_is_active(data: dict[str, Any] | None) -> bool:
    if not isinstance(data, dict):
        return False
    return data.get("status") == "running" or data.get("taskStage") in ACTIVE_TASK_STAGES


def _extract_json_array(raw: str) -> list[dict[str, Any]]:
    text = str(raw or "").strip()
    if not text:
        return []
    candidates: list[str] = [text]
    for m in _JSON_FENCE_RE.finditer(text):
        inner = m.group(1).strip()
        if inner:
            candidates.insert(0, inner)
    start = text.find("[")
    end = text.rfind("]")
    if 0 <= start < end:
        candidates.append(text[start : end + 1])
    for cand in candidates:
        try:
            parsed = json.loads(cand)
        except Exception:
            continue
        if isinstance(parsed, list):
            return [item for item in parsed if isinstance(item, dict)]
        if isinstance(parsed, dict) and isinstance(parsed.get("tasks"), list):
            return [item for item in parsed["tasks"] if isinstance(item, dict)]
    return []


class DiscussionState(TypedDict):
    group_id: str
    round_id: str
    topic: str
    scope_label: str
    excerpt: str
    host_id: str
    common_soul: str
    group_guide: str
    history_text: str
    workflow: str
    people: list[dict[str, Any]]
    depth: int
    total_turns: int
    turn_index: int
    has_model: bool
    prior_lines: list[str]
    posts: list[dict[str, Any]]
    store_version: str
    focus_directive: str
    moderator_conclude: bool


class DiscussionManager:
    """Handles multi-round discussions, task breakdown, parallel execution, and progress reports."""

    def __init__(self, store: Store, runtime: AgentRuntime) -> None:
        self.store = store
        self.runtime = runtime
        self._active: dict[str, asyncio.Task[None]] = {}
        self._conclude_requested: set[str] = set()
        self._live_drafts: dict[str, dict[str, Any]] = {}
        self._subscribers: dict[str, set[asyncio.Queue[dict[str, Any]]]] = {}
        self._round_locks: dict[str, asyncio.Lock] = {}
        self._report_locks: dict[str, asyncio.Lock] = {}
        self._turn_locks: dict[str, asyncio.Lock] = {}
        self._task_runs: dict[str, dict[str, asyncio.Task[None]]] = {}
        self._round_exec_tasks: dict[str, asyncio.Task[None]] = {}
        self._live_task_threads: dict[str, dict[str, Any]] = {}
        self._thread_subscribers: dict[str, set[asyncio.Queue[dict[str, Any]]]] = {}

    def _round_lock(self, round_id: str) -> asyncio.Lock:
        lock = self._round_locks.get(round_id)
        if lock is None:
            lock = asyncio.Lock()
            self._round_locks[round_id] = lock
        return lock

    def _report_lock(self, round_id: str) -> asyncio.Lock:
        lock = self._report_locks.get(round_id)
        if lock is None:
            lock = asyncio.Lock()
            self._report_locks[round_id] = lock
        return lock

    def _turn_lock(self, turn_id: str) -> asyncio.Lock:
        lock = self._turn_locks.get(turn_id)
        if lock is None:
            lock = asyncio.Lock()
            self._turn_locks[turn_id] = lock
        return lock

    def _publish_thread(self, thread_id: str, event: dict[str, Any]) -> None:
        subs = self._thread_subscribers.get(thread_id)
        if not subs:
            return
        for q in list(subs):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass

    def has_active_group(self, group_id: str) -> bool:
        for st in self._live_task_threads.values():
            if st.get("groupId") == group_id:
                return True
        active_rids = {
            rid for rid, task in self._active.items() if not task.done()
        } | {
            rid for rid, task in self._round_exec_tasks.items() if not task.done()
        }
        for rid in active_rids:
            rec = self.store.get_record(rid)
            if rec and (rec.get("scope") or "") == group_id:
                return True
        return False

    def list_active_task_threads(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for st in self._live_task_threads.values():
            out.append(
                {
                    "threadId": st["threadId"],
                    "scope": st["scope"],
                    "groupId": st["groupId"],
                    "roundId": st["roundId"],
                    "taskId": st["taskId"],
                    "taskTitle": st["taskTitle"],
                    "groupName": st["groupName"],
                    "status": st["status"],
                }
            )
        return out

    def _collect_round_thread_records(self, round_data: dict[str, Any] | None) -> list[dict[str, Any]]:
        if not isinstance(round_data, dict):
            return []
        collected: list[dict[str, Any]] = []
        seen: set[str] = set()
        for t in round_data.get("tasks") or []:
            if not isinstance(t, dict):
                continue
            for key in ("threadId", "turnId"):
                rid = str(t.get(key) or "")
                if not rid or rid in seen:
                    continue
                rec = self.store.get_record(rid)
                if rec and rec.get("data") is not None:
                    seen.add(rid)
                    collected.append(rec)
        return collected

    async def _mutate_round(
        self,
        group_id: str,
        round_id: str,
        updater: Callable[[dict[str, Any]], None],
    ) -> dict[str, Any]:
        async with self._round_lock(round_id):
            rec = self.store.get_record(round_id)
            if not rec or rec.get("kind") != "round" or rec.get("scope") != group_id or not isinstance(rec.get("data"), dict):
                raise ValueError("讨论记录不存在")
            data = dict(rec["data"])
            updater(data)
            return self.store.commit(
                [{"scope": group_id, "id": round_id, "kind": "round", "data": data, "expected": rec["version"]}]
            )[0]

    def _publish(self, round_id: str, event: dict[str, Any]) -> None:
        subs = self._subscribers.get(round_id)
        if not subs:
            return
        for q in list(subs):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass

    def _local_post(self, topic: str, name: str, role: str, phase: str) -> str:
        if phase == "summary":
            return f"【本地提纲】围绕「{topic[:60]}」，建议先明确目标范围、时间节点与核实清单；连接模型服务商后可进行完整多助理讨论。"
        if phase == "report":
            return f"【本地汇报】「{name}」已收到分配的任务，但当前未连接模型服务商，暂未执行工具操作。"
        return f"从「{role or '综合视角'}」出发，关于「{topic[:50]}」建议先列出关键约束与待核实假设，再制定行动项。"

    def _resolve_member_llm(self, person: dict[str, Any]) -> tuple[Any, str]:
        prov, model = self.runtime.config_mgr.resolve_llm(
            provider_id=str(person.get("provider") or ""),
            model=str(person.get("model") or ""),
        )
        if prov is None or not prov.is_ready() or not model:
            return None, ""
        return prov, model

    def _load_group_context(self, group_id: str) -> tuple[dict[str, Any], str, str, str, list[dict[str, Any]]]:
        grec = self.store.get_record(group_id)
        if not grec or grec["kind"] != "group" or not isinstance(grec.get("data"), dict):
            raise ValueError("讨论群不存在")
        group = grec["data"]
        if group.get("archived"):
            raise ValueError("该讨论群已归档，请先恢复后再发起讨论")
        members = list(group.get("members") or [])
        if len(members) < 2:
            raise ValueError("讨论群至少需要 2 位成员")

        project_map: dict[str, str] = {"": "默认项目"}
        for proj in self.store.list_by_kind("project", scope=SHARED_SPACE):
            pdata = proj.get("data") or {}
            if isinstance(pdata, dict) and pdata.get("name"):
                project_map[proj["id"]] = str(pdata["name"])

        group_kind = str(group.get("kind") or "collective")
        group_project_id = str(group.get("projectId") or "")
        group_project_name = project_map.get(group_project_id, "默认项目")
        scope_label = (
            f"项目内群聊 · 项目：{group_project_name}"
            if group_kind == "project"
            else "集体群聊 · 跨项目协同"
        )

        common = self.store.get_common()
        common_soul = str(common.get("soul") or "").strip() if common.get("enabled", True) else ""
        group_guide = str(group.get("guide") or "").strip()

        people: list[dict[str, Any]] = []
        for mid in members:
            ident = self.store.get_identity(mid)
            pid = str(ident.get("projectId") or "")
            people.append(
                {
                    "id": mid,
                    "name": ident.get("name", "Omni"),
                    "avatar": ident.get("avatar", "whale"),
                    "role": ident.get("role", ""),
                    "project": project_map.get(pid, "默认项目"),
                    "provider": str(ident.get("provider") or ""),
                    "model": str(ident.get("model") or ""),
                    "effort": str(ident.get("effort") or "high"),
                    "soul": str(ident.get("soul") or ""),
                    "profile": ident,
                }
            )
        return group, scope_label, common_soul, group_guide, people

    def _build_member_system_prompt(
        self,
        person: dict[str, Any],
        common_soul: str,
        group_guide: str,
        *,
        seat_idx: int = 0,
        is_summary: bool = False,
        is_report: bool = False,
    ) -> str:
        sections: list[str] = [MEETING_PROMPT]
        plugins = getattr(self.runtime, "plugins", None)
        if plugins is None:
            sections.append(humanizer_prompt_directive("balanced"))
        elif plugins.is_enabled(HUMANIZER_PLUGIN_ID, profile=person.get("profile")):
            meta = plugins.get_plugin(HUMANIZER_PLUGIN_ID)
            style = str(meta.get("voiceStyle") or "balanced")
            sections.append(humanizer_prompt_directive(style))
        if common_soul:
            sections.append(f"团队共享规则：\n{common_soul[:1200]}")
        if group_guide:
            sections.append(f"本群定位与目标：\n{group_guide[:800]}")
        lens = _member_lens(person, seat_idx)
        if lens:
            sections.append(f"你的本群分析视角：{lens}")
        soul = str(person.get("soul") or "").strip()
        if soul:
            sections.append(f"你的个人身份与说话风格：\n{soul[:1200]}")
        if is_report:
            sections.append(
                "你刚刚在后台完成了自己分配到的任务，现在回到群里向队友汇报进展。"
                "直接讲清做了什么、产出了哪些文件或文档路径/ID（若有）、拿到什么关键指标或结论、还有哪些未验证边界或需要队友接手的地方。"
                "不编造未执行的结果，不套用会议客套话，控制在 80 到 280 字内。"
            )
        # Keep is_summary system prompt byte-identical to speaker turns so host summary hits the warm KV cache.
        _ = is_summary
        return "\n\n".join(sections)

    def _load_recent_history(
        self,
        group_id: str,
        exclude_round_id: str,
        *,
        max_posts: int = 18,
        max_chars: int = 12000,
    ) -> str:
        rounds = [
            r
            for r in self.store.list_by_kind("round", scope=group_id)
            if r.get("id") != exclude_round_id and isinstance(r.get("data"), dict)
        ]
        rounds.sort(key=lambda r: int((r.get("data") or {}).get("started") or 0))
        entries: list[str] = []
        for r in rounds[-4:]:
            data = r["data"]
            topic = str(data.get("topic") or "").strip()
            if topic:
                entries.append(f"用户：{topic[:400]}")
            name_map = {
                str(m.get("id") or ""): str(m.get("name") or "成员")
                for m in (data.get("people") or [])
                if isinstance(m, dict)
            }
            for post in data.get("posts") or []:
                if not isinstance(post, dict):
                    continue
                txt = str(post.get("text") or "").strip()
                if not txt:
                    continue
                who = name_map.get(_resolve_member_id(post.get("member"), ""), "成员")
                phase = post.get("phase")
                tag = "（总结）" if phase == "summary" else ("（汇报）" if phase == "report" else "")
                entries.append(f"{who}{tag}：{txt[:1200]}")
        kept: list[str] = []
        total = 0
        for line in reversed(entries[-max_posts:]):
            if kept and total + len(line) + 1 > max_chars:
                break
            kept.append(line)
            total += len(line) + 1
        kept.reverse()
        return "\n".join(kept)

    def _find_reusable_group_thread(
        self,
        group_id: str,
        member_id: str,
        preferred_tid: str,
        claimed: set[str],
    ) -> dict[str, Any] | None:
        if (
            preferred_tid
            and THREAD_ID_RE.match(preferred_tid)
            and preferred_tid not in claimed
            and preferred_tid not in self._live_task_threads
        ):
            rec = self.store.get_record(preferred_tid)
            if (
                rec
                and rec.get("kind") == "thread"
                and (rec.get("scope") or "") == member_id
                and isinstance(rec.get("data"), dict)
                and rec["data"].get("status") != "archived"
            ):
                return rec
        candidates: list[tuple[int, dict[str, Any]]] = []
        for rec in self.store.list_by_kind("thread", scope=member_id):
            rid = str(rec.get("id") or "")
            data = rec.get("data")
            if (
                not rid
                or rid in claimed
                or rid in self._live_task_threads
                or not isinstance(data, dict)
                or data.get("status") == "archived"
                or str(data.get("groupId") or "") != group_id
            ):
                continue
            candidates.append((int(data.get("updated") or rec.get("at") or 0), rec))
        if not candidates:
            return None
        candidates.sort(key=lambda item: item[0], reverse=True)
        return candidates[0][1]

    def _load_thread_prior_messages(
        self,
        scope: str,
        thread_id: str,
        exclude_turn_id: str,
        *,
        max_turns: int = 8,
        max_chars: int = 24000,
    ) -> list[dict[str, str]]:
        turns = [
            r
            for r in self.store.list_by_kind("turn", scope=scope)
            if r.get("id") != exclude_turn_id
            and isinstance(r.get("data"), dict)
            and str(r["data"].get("threadId") or "") == thread_id
        ]
        turns.sort(key=lambda r: int(r.get("at") or 0))
        chosen: list[list[dict[str, str]]] = []
        total_chars = 0
        for rec in reversed(turns):
            if len(chosen) >= max_turns:
                break
            pair: list[dict[str, str]] = []
            pair_chars = 0
            for m in rec["data"].get("messages") or []:
                if not isinstance(m, dict):
                    continue
                role = str(m.get("role") or "")
                if role not in ("user", "assistant"):
                    continue
                txt = str(m.get("text") or "").strip()
                if not txt:
                    continue
                clipped = txt[:6000]
                pair.append({"role": role, "text": clipped})
                pair_chars += len(clipped)
            if not pair:
                continue
            if chosen and total_chars + pair_chars > max_chars:
                break
            chosen.append(pair)
            total_chars += pair_chars
        chosen.reverse()
        return [msg for pair in chosen for msg in pair]

    async def _reconcile_orphaned_round(
        self,
        group_id: str,
        round_id: str,
        rec: dict[str, Any],
    ) -> dict[str, Any]:
        if round_id in self._active or round_id in self._round_exec_tasks:
            return rec
        data = rec.get("data") or {}
        if data.get("status") != "running" and data.get("taskStage") not in ACTIVE_TASK_STAGES:
            return rec

        def _reconcile(cur: dict[str, Any]) -> None:
            if cur.get("status") == "running":
                cur["status"] = "stopped"
                cur["speaker"] = ""
            if cur.get("taskStage") in ACTIVE_TASK_STAGES:
                tasks = list(cur.get("tasks") or [])
                for t in tasks:
                    if isinstance(t, dict) and t.get("status") in ("queued", "running", "waiting"):
                        t["status"] = "stopped"
                        t["progress"] = "已中断"
                        t["finished"] = now_ms()
                        t.pop("pendingApproval", None)
                cur["tasks"] = tasks
                cur["taskStage"] = "done"
                cur["speaker"] = ""

        try:
            return await self._mutate_round(group_id, round_id, _reconcile)
        except Exception:
            return rec

    async def _stream_or_local(
        self,
        *,
        group_id: str = "",
        rid: str,
        member: dict[str, Any],
        phase: str,
        turn_no: int,
        limit: int,
        has_model: bool,
        sys_prompt: str,
        user_prompt: str = "",
        messages: list[dict[str, str]] | None = None,
        topic: str,
    ) -> str:
        self._live_drafts[rid] = {
            "member": member["id"],
            "name": member["name"],
            "avatar": member["avatar"],
            "phase": phase,
            "text": "",
            "turn": turn_no,
            "limit": limit,
        }
        self._publish(
            rid,
            {
                "type": "speaker_start",
                "member": member["id"],
                "name": member["name"],
                "avatar": member["avatar"],
                "phase": phase,
                "turn": turn_no,
                "limit": limit,
            },
        )
        if not has_model:
            txt = self._local_post(topic, member["name"], member["role"], phase)
            draft = self._live_drafts.get(rid)
            if draft is not None:
                draft["text"] = txt
            self._publish(rid, {"type": "delta", "member": member["id"], "phase": phase, "text": txt})
            return txt

        prov, mod = self._resolve_member_llm(member)
        cache_key = _group_cache_key(prov.id, mod, group_id, member["id"]) if (prov and mod and group_id) else ""

        def _on_delta(delta: str) -> None:
            draft = self._live_drafts.get(rid)
            if draft is not None:
                draft["text"] += delta
            self._publish(rid, {"type": "delta", "member": member["id"], "phase": phase, "text": delta})

        return await self.runtime.run_simple_text_stream(
            sys_prompt,
            user_prompt,
            messages=messages,
            provider=prov,
            model=mod,
            effort="low",
            prompt_cache_key=cache_key,
            on_delta=_on_delta,
        )

    def _build_discussion_graph(self, round_data: dict[str, Any]) -> StateGraph:
        builder = StateGraph(DiscussionState)

        async def speaker_node(state: DiscussionState) -> dict[str, Any]:
            rid = state["round_id"]
            people = state["people"]
            seat_idx = state["turn_index"] % len(people)
            p = people[seat_idx]
            posts = list(state["posts"])
            prior_lines = list(state["prior_lines"])
            round_num = state["turn_index"] // len(people) + 1

            if round_num == 1:
                turn_hint = "第 1 轮（破题与核心方案）：直接针对原议题提出 1 个具体、有实质内容的核心思路/机制/切入方案，不要空谈流程、建表或反问等待前提。"
            elif round_num == 2:
                turn_hint = "第 2 轮（实质交锋与批判）：直接对前面同事的具体方案做实质点评，指出原理隐患或提出改进/替代机制，不谈表格或分工扯皮。"
            elif round_num == 3:
                turn_hint = "第 3 轮（收敛与关键设计）：围绕最有潜力的 1–2 个方案补齐核心机制、公式/结构或最小可验证实验设计，明确关键风险与解法。"
            else:
                turn_hint = (
                    f"第 {round_num} 轮（深化难点与定型）：仅围绕原议题尚未解决的实质难点继续深挖或收敛定型；"
                    "严禁讨论建表字段、审批签字、分工扯皮或虚拟时间表。"
                )

            cue_parts = [
                f"当前发言：{p['name']}（视角：{_member_lens(p, seat_idx)}）",
                f"发言节奏：{turn_hint}",
                f"【原议题（务必紧扣，严禁跑偏到流程/表格/分工扯皮/虚拟时间表）】：{state['topic']}",
            ]
            if state["focus_directive"]:
                cue_parts.append(f"【主持人纠偏与本轮焦点】：{state['focus_directive']}")

            static_header = _build_round_static_header(state)
            msgs = _build_discussion_messages(static_header, posts, people, p["id"], "\n".join(cue_parts))

            sys_prompt = self._build_member_system_prompt(
                p,
                state["common_soul"],
                state["group_guide"],
                seat_idx=seat_idx,
                is_summary=False,
            )
            txt = await self._stream_or_local(
                group_id=state["group_id"],
                rid=rid,
                member=p,
                phase="opinion",
                turn_no=len(posts) + 1,
                limit=round_data["limit"],
                has_model=state["has_model"],
                sys_prompt=sys_prompt,
                messages=msgs,
                topic=state["topic"],
            )
            self._live_drafts.pop(rid, None)

            txt = txt.strip()[:4000] or "（无发言）"
            posts.append({"member": p["id"], "phase": "opinion", "text": txt, "at": now_ms()})
            prior_lines.append(f"{p['name']}：{txt}")
            next_idx = state["turn_index"] + 1
            going_summary = rid in self._conclude_requested or (
                state["total_turns"] > 0 and next_idx >= state["total_turns"]
            )
            host_member = next((m for m in people if m["id"] == state["host_id"]), people[0])
            next_speaker = host_member["id"] if going_summary else people[next_idx % len(people)]["id"]

            def _upd(data: dict[str, Any]) -> None:
                data["speaker"] = next_speaker
                data["phase"] = "summary" if going_summary else "opinion"
                data["posts"] = posts

            saved = await self._mutate_round(state["group_id"], rid, _upd)
            self._publish(rid, {"type": "post_done", "record": saved})
            return {
                "posts": posts,
                "prior_lines": prior_lines,
                "turn_index": next_idx,
                "store_version": str(saved["version"]),
            }

        async def moderator_node(state: DiscussionState) -> dict[str, Any]:
            rid = state["round_id"]
            people = state["people"]
            round_num = state["turn_index"] // max(1, len(people))
            is_unlimited = state["total_turns"] == 0
            host = next((m for m in people if m["id"] == state["host_id"]), people[0])
            prov, mod = self._resolve_member_llm(host)
            recent_posts = "\n".join(state["prior_lines"][-len(people) * 2 :])
            mod_sys = (
                "你是群聊主持人兼防跑偏审校。\n"
                "检查三件事：\n"
                "1. 讨论是否偏离原始议题（例如陷入建表列名、模板字段、签字复核、原因码、虚构排期、提前争抢分工或互相甩锅）？若已跑偏，必须在 FOCUS 中犀利纠偏，把所有人拉回核心技术或创作问题本身。\n"
                "2. 讨论是否开始在细枝末节、措辞命名或已定结论上原地打转、边际收益骤降？若是，在 FOCUS 中点明停止重复并推进收敛。\n"
                "3. 若当前为自由连聊模式且已完成至少 3 轮，判断核心方案、主要反例与可证伪验证判据是否已经足够对齐；若已达成实质共识或开始空转，立即输出 ACTION: CONCLUDE。\n"
                "严格只输出两行：\n"
                "ACTION: CONTINUE 或 CONCLUDE\n"
                "FOCUS: <一句话指出下一轮核心实质焦点或纠偏指令>"
            )
            mod_user = (
                f"原始议题：{state['topic']}\n"
                f"已完成轮数：{round_num}\n"
                f"模式：{'自由连聊（可自主决定 CONCLUDE）' if is_unlimited else '固定轮数（保持 CONTINUE，仅给出纠偏 FOCUS）'}\n"
                f"近期发言：\n{recent_posts}"
            )
            raw = ""
            mod_cache_key = _group_cache_key(prov.id, mod, state["group_id"], "moderator") if (prov and mod) else ""
            try:
                raw = await self.runtime.run_simple_text(
                    mod_sys,
                    mod_user,
                    provider=prov,
                    model=mod,
                    effort="low",
                    prompt_cache_key=mod_cache_key,
                )
            except Exception:
                raw = ""
            conclude, focus = _parse_moderator_output(raw)
            should_conclude = bool(conclude and is_unlimited and round_num >= 3)
            if should_conclude:
                def _to_summary(data: dict[str, Any]) -> None:
                    data["phase"] = "summary"
                    data["speaker"] = host["id"]

                saved = await self._mutate_round(state["group_id"], rid, _to_summary)
                self._publish(rid, {"type": "task_update", "record": saved})
                return {"moderator_conclude": True, "focus_directive": focus or state["focus_directive"]}
            return {"moderator_conclude": False, "focus_directive": focus or state["focus_directive"]}

        async def host_summary_node(state: DiscussionState) -> dict[str, Any]:
            rid = state["round_id"]
            people = state["people"]
            host_seat = next((i for i, m in enumerate(people) if m["id"] == state["host_id"]), 0)
            host = people[host_seat]
            posts = list(state["posts"])
            summary_cue = (
                f"主持人：{host['name']}\n"
                f"本轮主要发言已如上（共 {len(posts)} 条）。\n"
                "请紧扣原始议题做自然精炼的收尾汇总，按三部分收口：\n"
                "1. 已定稿的核心方案与共识；\n"
                "2. 尚未对齐的关键分歧与判别标准（明确标出哪些是设计假设、哪些是已验证结论）；\n"
                "3. 下一步最值得立刻执行的实质行动。\n"
                "丢弃无意义的建表、流程扯皮或虚拟排期内容。"
            )
            static_header = _build_round_static_header(state)
            msgs = _build_discussion_messages(static_header, posts, people, host["id"], summary_cue)
            sys_prompt = self._build_member_system_prompt(
                host,
                state["common_soul"],
                state["group_guide"],
                seat_idx=host_seat,
                is_summary=False,
            )
            summary = await self._stream_or_local(
                group_id=state["group_id"],
                rid=rid,
                member=host,
                phase="summary",
                turn_no=len(posts) + 1,
                limit=round_data["limit"],
                has_model=state["has_model"],
                sys_prompt=sys_prompt,
                messages=msgs,
                topic=state["topic"],
            )
            self._live_drafts.pop(rid, None)
            self._conclude_requested.discard(rid)

            posts.append({"member": host["id"], "phase": "summary", "text": summary.strip()[:6000] or "（无总结）", "at": now_ms()})
            continues_to_tasks = state["workflow"] in ("plan_tasks", "auto_execute")

            def _upd(data: dict[str, Any]) -> None:
                data["speaker"] = ""
                data["phase"] = "summary"
                data["posts"] = posts
                data["status"] = "done"
                if continues_to_tasks:
                    data["taskStage"] = "planning"

            saved = await self._mutate_round(state["group_id"], rid, _upd)
            if continues_to_tasks:
                self._publish(rid, {"type": "post_done", "record": saved})
                self._publish(rid, {"type": "task_update", "record": saved})
            else:
                self._publish(rid, {"type": "done", "record": saved})
            return {"posts": posts, "store_version": str(saved["version"])}

        def route_after_speaker(state: DiscussionState) -> str:
            if state["round_id"] in self._conclude_requested:
                return "host_summary"
            if state["total_turns"] > 0 and state["turn_index"] >= state["total_turns"]:
                return "host_summary"
            n = len(state["people"])
            if state["has_model"] and n > 0 and state["turn_index"] > 0 and state["turn_index"] % n == 0:
                completed_rounds = state["turn_index"] // n
                if state["total_turns"] == 0 and completed_rounds >= 2:
                    return "moderator"
                if state["total_turns"] > 0 and state["depth"] >= 6 and completed_rounds >= 2 and completed_rounds % 2 == 0:
                    return "moderator"
            return "speaker"

        def route_after_moderator(state: DiscussionState) -> str:
            if state["round_id"] in self._conclude_requested or state["moderator_conclude"]:
                return "host_summary"
            return "speaker"

        builder.add_node("speaker", speaker_node)
        builder.add_node("moderator", moderator_node)
        builder.add_node("host_summary", host_summary_node)
        builder.add_edge(START, "speaker")
        builder.add_conditional_edges(
            "speaker",
            route_after_speaker,
            {"speaker": "speaker", "moderator": "moderator", "host_summary": "host_summary"},
        )
        builder.add_conditional_edges(
            "moderator",
            route_after_moderator,
            {"speaker": "speaker", "host_summary": "host_summary"},
        )
        builder.add_edge("host_summary", END)
        return builder

    def _fallback_planned_tasks(self, topic: str, people: list[dict[str, Any]]) -> list[dict[str, Any]]:
        tasks: list[dict[str, Any]] = []
        for p in people:
            role_txt = p.get("role") or "综合视角"
            tasks.append(
                {
                    "id": _uid("gtask"),
                    "member": p["id"],
                    "title": f"{p['name']}：{role_txt[:18]}核查"[:36],
                    "goal": f"围绕「{topic[:120]}」，从「{role_txt}」角度核实关键细节、给出可落地产出与风险提醒。",
                    "status": "planned",
                    "progress": "待开始",
                    "tracesCount": 0,
                }
            )
        return tasks

    async def _plan_tasks_for_round(self, group_id: str, round_id: str) -> dict[str, Any]:
        _group, scope_label, common_soul, group_guide, people = self._load_group_context(group_id)

        def _mark_planning(data: dict[str, Any]) -> None:
            data["taskStage"] = "planning"

        planning_rec = await self._mutate_round(group_id, round_id, _mark_planning)
        self._publish(round_id, {"type": "task_update", "record": planning_rec})

        rdata = planning_rec["data"]
        topic = str(rdata.get("topic") or "")
        posts = list(rdata.get("posts") or [])
        name_map = {p["id"]: p["name"] for p in people}
        by_id = {p["id"]: p for p in people}
        by_name = {p["name"].strip().lower(): p for p in people}

        has_model = self.runtime.config_mgr.has_ready_provider()
        planned: list[dict[str, Any]] = []
        if has_model:
            member_lines = [
                f"- id={p['id'] or 'main'} | 姓名={p['name']} | 分工={p['role'] or '综合'} | 项目={p['project']}"
                for p in people
            ]
            transcript = "\n".join(
                f"{name_map.get(_resolve_member_id(post.get('member'), ''), '成员')}：{str(post.get('text') or '')[:500]}"
                for post in posts[-16:]
                if isinstance(post, dict)
            )
            planner_sys = (
                "你是多助理协作的任务拆解主持人。请根据群聊结论，把工作拆成互不重叠、可立即独立执行的子任务。\n"
                "只拆解真正推进原需求的可执行任务（如调研、写代码、跑验证、设计具体算法/方案或撰写正文），严禁拆出制作空白模板表、等明天汇总或签字复核之类的空转流程任务。\n"
                "只输出严格 JSON 数组，不要附加任何解释或 Markdown 废话。\n"
                '格式：[{"member":"成员id或姓名","title":"简短标题(<=36字)","goal":"具体任务目标、步骤与预期产出"}]'
            )
            if common_soul:
                planner_sys += f"\n团队规则：{common_soul[:600]}"
            if group_guide:
                planner_sys += f"\n群聊定位：{group_guide[:400]}"
            planner_user = (
                f"群聊类型：{scope_label}\n"
                f"用户需求：{topic}\n"
                f"可选成员：\n" + "\n".join(member_lines) + "\n"
                f"讨论内容：\n{transcript}\n"
                f"请分配 1 到 {len(people)} 个具体任务，每位成员最多 1 个。"
            )
            raw_host = rdata.get("host")
            host = (by_id.get(str(raw_host)) if raw_host is not None else None) or people[0]
            prov, mod = self._resolve_member_llm(host)
            try:
                raw_json = await self.runtime.run_simple_text(
                    planner_sys,
                    planner_user,
                    provider=prov,
                    model=mod,
                    effort="low",
                )
            except Exception:
                raw_json = ""
            parsed_items = _extract_json_array(raw_json)
            used_members: set[str] = set()
            for item in parsed_items:
                raw_val = item.get("member") if "member" in item else item.get("assignee")
                if raw_val is None:
                    continue
                raw_member = str(raw_val).strip()
                if raw_member.lower() == "main" and "" in by_id:
                    target = by_id[""]
                else:
                    target = by_id.get(raw_member) or by_name.get(raw_member.lower())
                if target is None or target["id"] in used_members:
                    continue
                title = str(item.get("title") or "").strip()[:80]
                goal = str(item.get("goal") or "").strip()[:1200]
                if not title or not goal:
                    continue
                used_members.add(target["id"])
                planned.append(
                    {
                        "id": _uid("gtask"),
                        "member": target["id"],
                        "title": title,
                        "goal": goal,
                        "status": "planned",
                        "progress": "待开始",
                        "tracesCount": 0,
                    }
                )
                if len(planned) >= len(people):
                    break

        if not planned:
            planned = self._fallback_planned_tasks(topic, people)

        def _save_planned(data: dict[str, Any]) -> None:
            data["tasks"] = planned
            data["taskStage"] = "planned"

        saved = await self._mutate_round(group_id, round_id, _save_planned)
        self._publish(round_id, {"type": "task_update", "record": saved})
        return saved

    async def _launch_round_tasks(
        self,
        group_id: str,
        round_id: str,
        *,
        edited_tasks: list[dict[str, Any]] | None = None,
        session_key: str = "",
    ) -> dict[str, Any]:
        existing_orch = self._round_exec_tasks.get(round_id)
        if existing_orch and not existing_orch.done():
            raise ValueError("当前轮次的任务正在执行中，请先等待或停止。")

        group, scope_label, common_soul, group_guide, people = self._load_group_context(group_id)
        group_name = str(group.get("name") or "群聊")
        by_id = {p["id"]: p for p in people}
        runnable_ids: list[str] = []

        def _prepare(data: dict[str, Any]) -> None:
            current_tasks = list(data.get("tasks") or [])
            if isinstance(edited_tasks, list):
                existing_done = {
                    str(t.get("id") or ""): t
                    for t in current_tasks
                    if isinstance(t, dict) and t.get("status") == "done"
                }
                existing_by_id = {
                    str(t.get("id") or ""): t
                    for t in current_tasks
                    if isinstance(t, dict) and t.get("id")
                }
                normalized: list[dict[str, Any]] = []
                for raw in edited_tasks[:50]:
                    if not isinstance(raw, dict):
                        continue
                    tid = str(raw.get("id") or "").strip() or _uid("gtask")
                    if tid in existing_done:
                        normalized.append(existing_done[tid])
                        continue
                    raw_mid = raw.get("member")
                    mid = people[0]["id"] if raw_mid is None else str(raw_mid)
                    if mid not in by_id:
                        mid = people[0]["id"]
                    title = str(raw.get("title") or "").strip()[:80]
                    goal = str(raw.get("goal") or "").strip()[:1200]
                    if not title or not goal:
                        continue
                    prev = existing_by_id.get(tid) or {}
                    item: dict[str, Any] = {
                        "id": tid,
                        "member": mid,
                        "title": title,
                        "goal": goal,
                        "status": "planned",
                        "progress": "待开始",
                        "tracesCount": 0,
                    }
                    if prev.get("threadId") and prev.get("member") == mid:
                        item["threadId"] = str(prev["threadId"])
                    normalized.append(item)
                current_tasks = normalized

            if not current_tasks:
                raise ValueError("请先拆解或添加至少一项任务")

            for t in current_tasks:
                if t.get("status") in ("planned", "failed", "stopped"):
                    t["status"] = "queued"
                    t["progress"] = "等待启动"
                    t.pop("error", None)
                    t.pop("pendingApproval", None)
                    runnable_ids.append(str(t["id"]))

            data["tasks"] = current_tasks
            if runnable_ids:
                data["taskStage"] = "executing"

        saved = await self._mutate_round(group_id, round_id, _prepare)
        if not runnable_ids:
            self._publish(round_id, {"type": "task_update", "record": saved})
            return saved

        has_model = self.runtime.config_mgr.has_ready_provider()
        round_snapshot = saved["data"]
        topic = str(round_snapshot.get("topic") or "")
        host_id = _resolve_member_id(round_snapshot.get("host"), people[0]["id"])
        runnable_set = set(runnable_ids)

        # Reuse one active persistent thread per (group, member) so tasks share conversation context across rounds.
        thread_meta_by_task: dict[str, dict[str, Any]] = {}
        created_thread_records: list[dict[str, Any]] = []
        claimed_threads: set[str] = set()
        for task_entry in round_snapshot.get("tasks") or []:
            if not isinstance(task_entry, dict) or str(task_entry.get("id") or "") not in runnable_set:
                continue
            tid = str(task_entry["id"])
            member_id = _resolve_member_id(task_entry.get("member"), people[0]["id"])
            member = by_id.get(member_id, people[0])
            task_title = str(task_entry.get("title") or "群聊任务").strip()
            task_goal = str(task_entry.get("goal") or "").strip()
            ts = now_ms()

            existing_tid = str(task_entry.get("threadId") or "").strip()
            existing_thread = self._find_reusable_group_thread(
                group_id, member["id"], existing_tid, claimed_threads
            )
            default_title = f"群协作 · {group_name}"[:80]
            if existing_thread is not None:
                thread_id = str(existing_thread["id"])
                t_data = dict(existing_thread["data"])
                cur_title = str(t_data.get("title") or "").strip()
                keep_title = cur_title if (cur_title and not cur_title.startswith(("群任务 · ", "群协作 · "))) else default_title
                t_data.update(
                    {
                        "title": keep_title,
                        "summary": f"{task_title}：{task_goal}"[:400],
                        "updated": ts,
                        "groupId": group_id,
                        "roundId": round_id,
                        "taskId": tid,
                    }
                )
                thread_edit = {
                    "scope": member["id"],
                    "id": thread_id,
                    "kind": "thread",
                    "data": t_data,
                    "expected": existing_thread["version"],
                }
            else:
                thread_id = _uid("thread")
                thread_edit = {
                    "scope": member["id"],
                    "id": thread_id,
                    "kind": "thread",
                    "data": {
                        "title": default_title,
                        "summary": f"{task_title}：{task_goal}"[:400],
                        "status": "active",
                        "origin": "assistant",
                        "createdBy": member["id"],
                        "reason": f"来自群聊「{group_name}」的任务协作"[:300],
                        "groupId": group_id,
                        "roundId": round_id,
                        "taskId": tid,
                        "created": ts,
                        "updated": ts,
                    },
                    "expected": "",
                }
            claimed_threads.add(thread_id)

            q_msg_id = _uid("msg")
            a_msg_id = _uid("msg")
            turn_id = f"turn_{q_msg_id}"
            display_prompt = (
                f"【群聊分工任务】{task_title}\n\n"
                f"目标：{task_goal}\n"
                f"所属群聊：{group_name}（{scope_label}）\n"
                f"原始议题：{topic[:600]}"
            )
            _prov, resolved_model = self._resolve_member_llm(member)
            model_label = resolved_model or str(member.get("model") or "")
            assistant_msg: dict[str, Any] = {
                "id": a_msg_id,
                "role": "assistant",
                "text": "",
                "at": ts + 1,
                "origin": "model",
                "model": model_label,
                "thinking": "",
                "traces": [],
            }
            turn_edit = {
                "scope": member["id"],
                "id": turn_id,
                "kind": "turn",
                "data": {
                    "threadId": thread_id,
                    "messages": [
                        {
                            "id": q_msg_id,
                            "role": "user",
                            "text": display_prompt,
                            "at": ts,
                            "cited": f"群聊「{group_name}」任务分工"[:180],
                        },
                        dict(assistant_msg),
                    ],
                },
                "expected": "",
            }
            committed_pair = self.store.commit([thread_edit, turn_edit])
            created_thread_records.extend(committed_pair)
            thread_meta_by_task[tid] = {
                "threadId": thread_id,
                "turnId": turn_id,
                "questionId": q_msg_id,
                "questionMsg": turn_edit["data"]["messages"][0],
                "assistantMsg": assistant_msg,
            }

        def _attach_threads(data: dict[str, Any]) -> None:
            for t in data.get("tasks") or []:
                if isinstance(t, dict):
                    meta = thread_meta_by_task.get(str(t.get("id") or ""))
                    if meta:
                        t["threadId"] = meta["threadId"]
                        t["turnId"] = meta["turnId"]
                        t["questionId"] = meta["questionId"]

        saved = await self._mutate_round(group_id, round_id, _attach_threads)
        self._publish(round_id, {"type": "task_update", "record": saved, "threadRecords": created_thread_records})

        round_snapshot = saved["data"]
        all_tasks_snap = [dict(t) for t in (round_snapshot.get("tasks") or []) if isinstance(t, dict)]
        teammate_overview = "\n".join(
            f"- {by_id.get(str(t.get('member') or ''), people[0])['name']}：{t.get('title')}"
            for t in all_tasks_snap
        )
        discussion_digest = "\n".join(
            f"{by_id.get(str(p.get('member') or ''), people[0])['name']}：{str(p.get('text') or '')[:320]}"
            for p in (round_snapshot.get("posts") or [])[-10:]
            if isinstance(p, dict) and p.get("phase") != "report"
        )

        async def _patch_task(tid: str, fn: Callable[[dict[str, Any]], None]) -> dict[str, Any]:
            def _upd(data: dict[str, Any]) -> None:
                tasks = list(data.get("tasks") or [])
                for t in tasks:
                    if isinstance(t, dict) and t.get("id") == tid:
                        fn(t)
                        break
                data["tasks"] = tasks

            rec = await self._mutate_round(group_id, round_id, _upd)
            self._publish(round_id, {"type": "task_update", "record": rec})
            return rec

        async def _exec_one(task_item: dict[str, Any]) -> bool:
            tid = str(task_item["id"])
            member_id = _resolve_member_id(task_item.get("member"), people[0]["id"])
            member = by_id.get(member_id, people[0])
            task_title = str(task_item.get("title") or "群聊任务").strip()
            task_goal = str(task_item.get("goal") or "").strip()
            tmeta = thread_meta_by_task[tid]
            thread_id = str(tmeta["threadId"])
            turn_id = str(tmeta["turnId"])
            question_id = str(tmeta["questionId"])
            question_msg = dict(tmeta["questionMsg"])
            assistant_msg: dict[str, Any] = dict(tmeta["assistantMsg"])
            thinking_steps: list[dict[str, Any]] = []
            traces: list[dict[str, Any]] = []
            active_thinking_step: int | None = None
            last_persist_at = 0.0
            traces_count = 0
            exec_outcome = "done"
            exec_result = ""
            exec_error = ""

            live_state: dict[str, Any] = {
                "scope": member["id"],
                "threadId": thread_id,
                "groupId": group_id,
                "roundId": round_id,
                "taskId": tid,
                "turnId": turn_id,
                "taskTitle": task_title,
                "groupName": group_name,
                "questionId": question_id,
                "msg": dict(assistant_msg),
                "activeThinkingStep": None,
                "status": "running",
                "pendingApproval": None,
            }
            self._live_task_threads[thread_id] = live_state

            def _sync_live(status: str | None = None, pending_apr: Any = ...) -> None:
                assistant_msg["thinkingSteps"] = list(thinking_steps)
                assistant_msg["traces"] = list(traces)
                live_state["msg"] = json.loads(json.dumps(assistant_msg, ensure_ascii=False))
                live_state["activeThinkingStep"] = active_thinking_step
                if status is not None:
                    live_state["status"] = status
                if pending_apr is not ...:
                    live_state["pendingApproval"] = json.loads(json.dumps(pending_apr, ensure_ascii=False)) if pending_apr else None

            async def _persist_turn(force: bool = False) -> dict[str, Any] | None:
                nonlocal last_persist_at
                now_mono = time.monotonic()
                if not force and (now_mono - last_persist_at) < 0.6:
                    return None
                async with self._turn_lock(turn_id):
                    cur_turn = self.store.get_record(turn_id)
                    if not cur_turn or cur_turn.get("data") is None:
                        return None
                    assistant_msg["thinkingSteps"] = list(thinking_steps)
                    assistant_msg["traces"] = list(traces)
                    stored_assistant = _compact_msg_for_store(assistant_msg)
                    saved_turn = self.store.commit(
                        [
                            {
                                "scope": member["id"],
                                "id": turn_id,
                                "kind": "turn",
                                "data": {
                                    "threadId": thread_id,
                                    "messages": [question_msg, stored_assistant],
                                },
                                "expected": cur_turn["version"],
                            }
                        ]
                    )[0]
                    last_persist_at = time.monotonic()
                    return saved_turn

            def _mark_start(t: dict[str, Any]) -> None:
                t["status"] = "running"
                t["started"] = now_ms()
                t["progress"] = "开始执行…"
                t["tracesCount"] = 0
                t["threadId"] = thread_id
                t["turnId"] = turn_id
                t.pop("pendingApproval", None)

            await _patch_task(tid, _mark_start)

            exec_prompt = (
                f"你正在执行群聊协作中分配给你的任务（{scope_label}）。\n"
                f"原始需求：{topic}\n"
                f"全员分工：\n{teammate_overview}\n"
                f"讨论要点：\n{discussion_digest}\n\n"
                f"你的任务标题：{task_title}\n"
                f"你的具体目标：{task_goal}\n\n"
                "请专注完成属于你的部分（不要重复做队友的任务），必要时使用工具核实结果。"
                "执行过程不设工具调用步数限制，请按需要持续调用工具彻底完成并验证你的任务后再给出真实、精炼、有证据的结果总结。"
            )

            async def _emit(evt: dict[str, Any]) -> None:
                nonlocal traces_count, thinking_steps, traces, active_thinking_step
                if isinstance(evt.get("thinking"), str) and evt["thinking"]:
                    raw_step = evt.get("step")
                    step_arg = int(raw_step) if isinstance(raw_step, int) else None
                    thinking_steps, combined, resolved_step = _append_thinking_step(
                        thinking_steps, evt["thinking"], step_arg
                    )
                    assistant_msg["thinking"] = combined
                    active_thinking_step = resolved_step
                    _sync_live()
                    self._publish_thread(
                        thread_id,
                        {"type": "thinking", "text": evt["thinking"], "step": resolved_step},
                    )
                    await _persist_turn(force=False)
                elif isinstance(evt.get("text"), str) and evt["text"]:
                    assistant_msg["text"] = str(assistant_msg.get("text") or "") + evt["text"]
                    active_thinking_step = None
                    _sync_live()
                    self._publish_thread(thread_id, {"type": "text", "text": evt["text"]})
                    await _persist_turn(force=False)
                elif "tool_call" in evt and isinstance(evt["tool_call"], dict):
                    tc = evt["tool_call"]
                    tname = str(tc.get("name") or "tool")
                    tc_status = str(tc.get("status") or "running")
                    traces = _upsert_trace(traces, tc)
                    active_thinking_step = None
                    if tc_status == "waiting":
                        _sync_live(status="waiting")
                    else:
                        _sync_live(status="running", pending_apr=None)
                    self._publish_thread(thread_id, {"type": "tool_call", "trace": dict(tc)})

                    def _on_call(t: dict[str, Any]) -> None:
                        if tc_status != "waiting":
                            if t.get("status") == "waiting":
                                t["status"] = "running"
                            t["progress"] = f"正在调用 {tname}"
                            t.pop("pendingApproval", None)

                    await _patch_task(tid, _on_call)
                    await _persist_turn(force=True)
                elif "tool_result" in evt and isinstance(evt["tool_result"], dict):
                    tr = evt["tool_result"]
                    traces_count += 1
                    tname = str(tr.get("name") or "tool")
                    cnt = traces_count
                    traces = _upsert_trace(traces, tr)
                    cur_apr = live_state.get("pendingApproval")
                    clear_apr = isinstance(cur_apr, dict) and cur_apr.get("tool") == tname
                    _sync_live(
                        status="running" if clear_apr else None,
                        pending_apr=None if clear_apr else ...,
                    )
                    self._publish_thread(thread_id, {"type": "tool_result", "trace": dict(tr)})

                    def _on_res(t: dict[str, Any]) -> None:
                        t["status"] = "running"
                        t["tracesCount"] = cnt
                        t["progress"] = f"已完成 {tname}（已调用 {cnt} 次工具）"
                        t.pop("pendingApproval", None)

                    await _patch_task(tid, _on_res)
                    await _persist_turn(force=True)
                elif "approval" in evt and isinstance(evt["approval"], dict):
                    apr = evt["approval"]
                    _sync_live(status="waiting", pending_apr=apr)
                    self._publish_thread(thread_id, {"type": "approval", "approval": dict(apr)})

                    def _on_apr(t: dict[str, Any]) -> None:
                        t["status"] = "waiting"
                        t["progress"] = f"等待确认：{apr.get('title') or apr.get('tool') or '操作'}"
                        t["pendingApproval"] = {
                            "id": str(apr.get("id") or ""),
                            "tool": str(apr.get("tool") or ""),
                            "risk": str(apr.get("risk") or "medium"),
                            "title": str(apr.get("title") or ""),
                            "summary": str(apr.get("summary") or "")[:400],
                            "allowSession": bool(apr.get("allowSession", False)),
                        }

                    await _patch_task(tid, _on_apr)
                    await _persist_turn(force=True)

            raw_exec = str((member.get("profile") or {}).get("execMode") or "auto").strip().lower()
            member_exec_mode = raw_exec if raw_exec in ("auto", "plan", "yolo") else "auto"

            async def _finalize_thread(final_status: str) -> None:
                nonlocal active_thinking_step
                active_thinking_step = None
                if final_status == "stopped":
                    assistant_msg["stopped"] = True
                elif final_status == "failed" and exec_error:
                    assistant_msg["error"] = exec_error
                if exec_result and not str(assistant_msg.get("text") or "").strip():
                    assistant_msg["text"] = exec_result
                final_records: list[dict[str, Any]] = []
                saved_turn = await _persist_turn(force=True)
                if saved_turn is not None:
                    final_records.append(saved_turn)
                cur_th = self.store.get_record(thread_id)
                if cur_th and isinstance(cur_th.get("data"), dict):
                    t_data = dict(cur_th["data"])
                    t_data["updated"] = now_ms()
                    summary_src = str(exec_result or exec_error or task_goal).replace("\n", " ").strip()
                    if summary_src:
                        t_data["summary"] = summary_src[:300]
                    saved_th = self.store.commit(
                        [
                            {
                                "scope": member["id"],
                                "id": thread_id,
                                "kind": "thread",
                                "data": t_data,
                                "expected": cur_th["version"],
                            }
                        ]
                    )[0]
                    final_records.append(saved_th)
                self._live_task_threads.pop(thread_id, None)
                self._publish_thread(
                    thread_id,
                    {"type": "done", "status": final_status, "records": final_records},
                )

            try:
                if has_model:
                    prior_thread_msgs = self._load_thread_prior_messages(
                        member["id"], thread_id, turn_id
                    )
                    res = await self.runtime.run_chat_react(
                        {
                            "scope": member["id"],
                            "threadId": thread_id,
                            "messages": [*prior_thread_msgs, {"role": "user", "text": exec_prompt}],
                            "agent": True,
                            "executionMode": member_exec_mode,
                            "effort": member.get("effort") or "high",
                            "model": member.get("model") or "",
                            "provider": member.get("provider") or "",
                            "shared": common_soul,
                            "soul": member.get("soul") or "",
                        },
                        session_id=f"{member['id'] or 'default'}::{thread_id}",
                        session_key=session_key,
                        emit=_emit,
                    )
                    exec_result = str(res.get("text") or "").strip()[:16000]
                else:
                    exec_result = f"当前未连接模型服务商，「{member['name']}」已保留任务「{task_title}」待连接后执行。"
                    assistant_msg["text"] = exec_result

                await _finalize_thread("done")

                def _mark_done(t: dict[str, Any]) -> None:
                    t["status"] = "done"
                    t["result"] = exec_result
                    t["finished"] = now_ms()
                    t["tracesCount"] = traces_count
                    t["progress"] = "执行完成，正在回群汇报"
                    t.pop("pendingApproval", None)

                await _patch_task(tid, _mark_done)
            except asyncio.CancelledError:
                try:
                    await _finalize_thread("stopped")
                except Exception:
                    self._live_task_threads.pop(thread_id, None)
                    self._publish_thread(thread_id, {"type": "done", "status": "stopped", "records": []})

                def _mark_stopped(t: dict[str, Any]) -> None:
                    t["status"] = "stopped"
                    t["finished"] = now_ms()
                    t["progress"] = "已停止"
                    t.pop("pendingApproval", None)

                try:
                    await _patch_task(tid, _mark_stopped)
                except Exception:
                    pass
                return False
            except Exception as exc:
                exec_outcome = "failed"
                exec_error = str(exc)[:600]
                try:
                    await _finalize_thread("failed")
                except Exception:
                    self._live_task_threads.pop(thread_id, None)
                    self._publish_thread(thread_id, {"type": "done", "status": "failed", "records": []})

                def _mark_failed(t: dict[str, Any]) -> None:
                    t["status"] = "failed"
                    t["error"] = exec_error
                    t["finished"] = now_ms()
                    t["progress"] = "执行失败，正在汇报原因"
                    t.pop("pendingApproval", None)

                await _patch_task(tid, _mark_failed)

            async with self._report_lock(round_id):
                member_seat = next((i for i, m in enumerate(people) if m["id"] == member["id"]), 0)
                sys_prompt = self._build_member_system_prompt(
                    member,
                    common_soul,
                    group_guide,
                    seat_idx=member_seat,
                    is_report=True,
                )
                status_word = "已完成" if exec_outcome == "done" else f"执行失败（原因：{exec_error}）"
                report_user = (
                    f"群聊类型：{scope_label}\n"
                    f"原始需求：{topic}\n"
                    f"你的分工任务：{task_title}\n"
                    f"执行状态：{status_word}\n"
                    f"已调用工具次数：{traces_count}\n"
                    f"执行结果原文：\n{(exec_result or exec_error)[:3500]}\n\n"
                    "请回到群里用自然、直接的同事口吻汇报进展。"
                )
                cur_rec = self.store.get_record(round_id)
                cur_posts = list((cur_rec or {}).get("data", {}).get("posts") or [])
                report_txt = await self._stream_or_local(
                    group_id=group_id,
                    rid=round_id,
                    member=member,
                    phase="report",
                    turn_no=len(cur_posts) + 1,
                    limit=len(cur_posts) + 1,
                    has_model=has_model,
                    sys_prompt=sys_prompt,
                    user_prompt=report_user,
                    topic=topic,
                )
                self._live_drafts.pop(round_id, None)
                report_clean = report_txt.strip()[:4000] or ("（已完成，无补充汇报）" if exec_outcome == "done" else f"任务执行失败：{exec_error}")

                def _append_report(data: dict[str, Any]) -> None:
                    posts = list(data.get("posts") or [])
                    posts.append(
                        {
                            "member": member["id"],
                            "phase": "report",
                            "taskId": tid,
                            "text": report_clean,
                            "at": now_ms(),
                        }
                    )
                    data["posts"] = posts
                    tasks = list(data.get("tasks") or [])
                    for t in tasks:
                        if isinstance(t, dict) and t.get("id") == tid:
                            t["progress"] = "已完成并汇报" if exec_outcome == "done" else "失败已汇报"
                            break
                    data["tasks"] = tasks

                rep_saved = await self._mutate_round(group_id, round_id, _append_report)
                self._publish(round_id, {"type": "post_done", "record": rep_saved})
                return True

        async def _orchestrate() -> None:
            task_map = self._task_runs.setdefault(round_id, {})
            run_items = [t for t in all_tasks_snap if str(t.get("id")) in set(runnable_ids)]
            workers: list[asyncio.Task[bool]] = []
            for item in run_items:
                wt = asyncio.create_task(_exec_one(item))
                task_map[str(item["id"])] = wt
                workers.append(wt)
            try:
                results = await asyncio.gather(*workers, return_exceptions=True)
                any_reported = any(r is True for r in results)
                if any_reported:
                    async with self._report_lock(round_id):
                        host = by_id.get(host_id) or people[0]

                        def _mark_reporting(data: dict[str, Any]) -> None:
                            data["taskStage"] = "reporting"
                            data["speaker"] = host["id"]
                            data["phase"] = "summary"

                        rep_rec = await self._mutate_round(group_id, round_id, _mark_reporting)
                        self._publish(round_id, {"type": "task_update", "record": rep_rec})

                        report_by_task: dict[str, str] = {}
                        for p in rep_rec["data"].get("posts") or []:
                            if isinstance(p, dict) and p.get("phase") == "report" and p.get("taskId"):
                                report_by_task[str(p["taskId"])] = str(p.get("text") or "").strip()

                        task_lines = []
                        for t in rep_rec["data"].get("tasks") or []:
                            if not isinstance(t, dict):
                                continue
                            tid_key = str(t.get("id") or "")
                            who = by_id.get(_resolve_member_id(t.get("member"), ""), people[0])["name"]
                            rep_body = report_by_task.get(tid_key) or str(t.get("result") or t.get("error") or t.get("progress") or "")
                            task_lines.append(
                                f"- {who}｜{t.get('title')}｜状态={t.get('status')}｜汇报/结论={rep_body[:1200]}"
                            )
                        sum_prompt = (
                            f"原始需求：{topic}\n"
                            "各成员执行与汇报结果：\n" + "\n".join(task_lines) + "\n\n"
                            "请作为主持人做一次全员进度总汇：简洁说明谁完成了什么、关键产出有哪些（含文件路径/文档ID若有）、还有哪些未验证边界或下一步建议；不要遗漏成员汇报中的具体卡点。"
                        )
                        host_seat = next((i for i, m in enumerate(people) if m["id"] == host["id"]), 0)
                        sys_prompt = self._build_member_system_prompt(
                            host,
                            common_soul,
                            group_guide,
                            seat_idx=host_seat,
                            is_summary=False,
                        )
                        cur_posts = list(rep_rec["data"].get("posts") or [])
                        round_header = _build_round_static_header(
                            {
                                "scope_label": scope_label,
                                "workflow": str(rep_rec["data"].get("workflow") or ""),
                                "history_text": "",
                                "excerpt": "",
                                "topic": topic,
                            }
                        )
                        sum_msgs = _build_discussion_messages(
                            round_header, cur_posts, people, host["id"], sum_prompt
                        )
                        summary_txt = await self._stream_or_local(
                            group_id=group_id,
                            rid=round_id,
                            member=host,
                            phase="summary",
                            turn_no=len(cur_posts) + 1,
                            limit=len(cur_posts) + 1,
                            has_model=has_model,
                            sys_prompt=sys_prompt,
                            messages=sum_msgs,
                            topic=topic,
                        )
                        self._live_drafts.pop(round_id, None)

                        def _finish(data: dict[str, Any]) -> None:
                            posts = list(data.get("posts") or [])
                            posts.append(
                                {
                                    "member": host["id"],
                                    "phase": "summary",
                                    "text": summary_txt.strip()[:6000] or "（任务已全部汇总）",
                                    "at": now_ms(),
                                }
                            )
                            data["posts"] = posts
                            data["speaker"] = ""
                            data["phase"] = "summary"
                            data["taskStage"] = "done"

                        done_rec = await self._mutate_round(group_id, round_id, _finish)
                        self._publish(
                            round_id,
                            {
                                "type": "done",
                                "record": done_rec,
                                "threadRecords": self._collect_round_thread_records(done_rec.get("data")),
                            },
                        )
                else:
                    def _finish_empty(data: dict[str, Any]) -> None:
                        data["speaker"] = ""
                        data["taskStage"] = "done"

                    done_rec = await self._mutate_round(group_id, round_id, _finish_empty)
                    self._publish(
                        round_id,
                        {
                            "type": "done",
                            "record": done_rec,
                            "threadRecords": self._collect_round_thread_records(done_rec.get("data")),
                        },
                    )
            except asyncio.CancelledError:
                pass
            finally:
                self._task_runs.pop(round_id, None)
                self._round_exec_tasks.pop(round_id, None)
                self._live_drafts.pop(round_id, None)

        self._round_exec_tasks[round_id] = asyncio.create_task(_orchestrate())
        return saved

    async def stream_task_thread(self, thread_id: str) -> AsyncIterator[str]:
        clean_tid = str(thread_id or "").strip()
        if not clean_tid or not THREAD_ID_RE.match(clean_tid):
            yield json.dumps({"type": "error", "error": "无效的会话标识"}, ensure_ascii=False) + "\n"
            return

        def _load_thread_records() -> list[dict[str, Any]]:
            th = self.store.get_record(clean_tid)
            if not th or th.get("kind") != "thread" or th.get("data") is None:
                return []
            scope = str(th.get("scope") or "")
            turns = [
                r
                for r in self.store.list_by_kind("turn", scope=scope)
                if isinstance(r.get("data"), dict) and str(r["data"].get("threadId") or "") == clean_tid
            ]
            turns.sort(key=lambda r: int(r.get("at") or 0))
            return [th, *turns[-40:]]

        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=4096)
        self._thread_subscribers.setdefault(clean_tid, set()).add(q)
        try:
            live = self._live_task_threads.get(clean_tid)
            records = _load_thread_records()
            if not records and live is None:
                yield json.dumps({"type": "error", "error": "会话记录不存在"}, ensure_ascii=False) + "\n"
                return
            state_snap = json.loads(json.dumps(live, ensure_ascii=False)) if live is not None else None
            yield json.dumps(
                {"type": "snapshot", "active": live is not None, "state": state_snap, "records": records},
                ensure_ascii=False,
            ) + "\n"
            if live is None:
                return
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    if clean_tid not in self._live_task_threads:
                        yield json.dumps(
                            {"type": "done", "status": "done", "records": _load_thread_records()},
                            ensure_ascii=False,
                        ) + "\n"
                        return
                    yield json.dumps({"type": "ping"}, ensure_ascii=False) + "\n"
                    continue
                yield json.dumps(ev, ensure_ascii=False) + "\n"
                if ev.get("type") == "done":
                    return
        finally:
            subs = self._thread_subscribers.get(clean_tid)
            if subs is not None:
                subs.discard(q)
                if not subs:
                    self._thread_subscribers.pop(clean_tid, None)

    async def stream_round(self, group_id: str, round_id: str) -> AsyncIterator[str]:
        rec = self.store.get_record(round_id)
        if not rec or rec.get("kind") != "round" or rec.get("scope") != group_id:
            yield json.dumps({"type": "error", "error": "讨论记录不存在"}, ensure_ascii=False) + "\n"
            return
        rec = await self._reconcile_orphaned_round(group_id, round_id, rec)
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=2048)
        self._subscribers.setdefault(round_id, set()).add(q)
        try:
            yield json.dumps(
                {
                    "type": "snapshot",
                    "record": rec,
                    "draft": self._live_drafts.get(round_id),
                    "threadRecords": self._collect_round_thread_records(rec.get("data")),
                },
                ensure_ascii=False,
            ) + "\n"
            if not _round_is_active(rec.get("data")):
                return
            while True:
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    cur = self.store.get_record(round_id)
                    if not cur or not _round_is_active(cur.get("data")):
                        if cur:
                            yield json.dumps({"type": "done", "record": cur}, ensure_ascii=False) + "\n"
                        return
                    yield json.dumps({"type": "ping"}, ensure_ascii=False) + "\n"
                    continue
                yield json.dumps(ev, ensure_ascii=False) + "\n"
                if ev.get("type") == "done":
                    ev_rec = ev.get("record") or {}
                    if not _round_is_active(ev_rec.get("data")):
                        return
        finally:
            subs = self._subscribers.get(round_id)
            if subs is not None:
                subs.discard(q)
                if not subs:
                    self._subscribers.pop(round_id, None)

    async def handle(self, action: str, req: dict[str, Any], *, session_key: str = "") -> Any:
        group_id = str(req.get("group") or "")
        round_id = str(req.get("round") or "")
        norm_action = str(action or "").strip().lower()

        if norm_action in ("status", "discussion-status"):
            if not round_id:
                raise ValueError("缺少讨论记录 ID")
            rec = self.store.get_record(round_id)
            if not rec or rec.get("kind") != "round" or rec.get("scope") != group_id:
                raise ValueError("讨论记录不存在")
            return await self._reconcile_orphaned_round(group_id, round_id, rec)

        if norm_action in ("stop", "discussion-stop") and round_id:
            self._conclude_requested.discard(round_id)
            self._live_drafts.pop(round_id, None)
            task = self._active.get(round_id)
            if task and not task.done():
                task.cancel()
            rec = self.store.get_record(round_id)
            if rec and isinstance(rec.get("data"), dict) and rec["data"].get("status") == "running":
                def _stop(data: dict[str, Any]) -> None:
                    data["status"] = "stopped"
                    data["speaker"] = ""

                saved = await self._mutate_round(group_id, round_id, _stop)
                self._publish(round_id, {"type": "done", "record": saved})
            return True

        if norm_action in ("conclude", "discussion-conclude") and round_id:
            task = self._active.get(round_id)
            if task and not task.done():
                self._conclude_requested.add(round_id)
            return True

        if norm_action in ("plan-tasks", "discussion-plan-tasks"):
            if not round_id:
                raise ValueError("缺少讨论记录 ID")
            return await self._plan_tasks_for_round(group_id, round_id)

        if norm_action in ("run-tasks", "discussion-run-tasks"):
            if not round_id:
                raise ValueError("缺少讨论记录 ID")
            raw_tasks = req.get("tasks") if isinstance(req.get("tasks"), list) else None
            return await self._launch_round_tasks(
                group_id,
                round_id,
                edited_tasks=raw_tasks,
                session_key=session_key,
            )

        if norm_action in ("stop-tasks", "discussion-stop-tasks"):
            if not round_id:
                raise ValueError("缺少讨论记录 ID")
            target_tid = str(req.get("taskId") or "").strip()
            tmap = self._task_runs.get(round_id) or {}
            if target_tid:
                wt = tmap.get(target_tid)
                if wt and not wt.done():
                    wt.cancel()
            else:
                for wt in list(tmap.values()):
                    if wt and not wt.done():
                        wt.cancel()
                orch = self._round_exec_tasks.get(round_id)
                if orch and not orch.done():
                    orch.cancel()

            def _mark_stopped(data: dict[str, Any]) -> None:
                tasks = list(data.get("tasks") or [])
                for t in tasks:
                    if not isinstance(t, dict):
                        continue
                    if target_tid and t.get("id") != target_tid:
                        continue
                    if t.get("status") in ("queued", "running", "waiting"):
                        t["status"] = "stopped"
                        t["progress"] = "已停止"
                        t["finished"] = now_ms()
                        t.pop("pendingApproval", None)
                data["tasks"] = tasks
                still_busy = any(
                    isinstance(t, dict) and t.get("status") in ("queued", "running", "waiting")
                    for t in tasks
                )
                if not still_busy:
                    data["taskStage"] = "done"
                    data["speaker"] = ""

            saved = await self._mutate_round(group_id, round_id, _mark_stopped)
            self._publish(
                round_id,
                {"type": "done" if not _round_is_active(saved.get("data")) else "task_update", "record": saved},
            )
            return saved

        group, scope_label, common_soul, group_guide, people = self._load_group_context(group_id)
        topic = str(req.get("topic") or "").strip()
        if not topic:
            raise ValueError("请输入消息内容")

        host_id = people[0]["id"]
        first_id = str(req.get("first") or "").strip()
        if first_id:
            chosen = next((m for m in people if m["id"] == first_id), None)
            if chosen is not None:
                people = [chosen] + [m for m in people if m["id"] != first_id]

        raw_wf = str(req.get("workflow") or group.get("workflow") or "discuss").strip()
        workflow = raw_wf if raw_wf in VALID_WORKFLOWS else "discuss"

        rid = round_id or _uid("round")
        raw_depth = req.get("depth") if req.get("depth") is not None else group.get("depth")
        if raw_depth is None or raw_depth == "":
            depth = DEFAULT_GROUP_DEPTH
        else:
            depth = max(0, min(MAX_GROUP_DEPTH, int(raw_depth)))
        total_turns = 0 if depth == 0 else len(people) * depth
        limit = 0 if total_turns == 0 else total_turns + 1
        has_model = self.runtime.config_mgr.has_ready_provider()
        stored_people = [
            {"id": m["id"], "name": m["name"], "avatar": m["avatar"], "role": m["role"]}
            for m in people
        ]
        round_data: dict[str, Any] = {
            "topic": topic[:4000],
            "started": now_ms(),
            "host": host_id,
            "status": "running",
            "mode": "model" if has_model else "local",
            "people": stored_people,
            "posts": [],
            "speaker": people[0]["id"],
            "phase": "opinion",
            "limit": limit,
        }
        if workflow != "discuss":
            round_data["workflow"] = workflow
        if req.get("cite"):
            round_data["cite"] = str(req["cite"])[:200]
        saved = self.store.commit(
            [{"scope": group_id, "id": rid, "kind": "round", "data": round_data, "expected": ""}]
        )[0]
        history_text = self._load_recent_history(group_id, rid)

        async def _run() -> None:
            builder = self._build_discussion_graph(round_data)
            init_state: DiscussionState = {
                "group_id": group_id,
                "round_id": rid,
                "topic": topic[:4000],
                "scope_label": scope_label,
                "excerpt": str(req.get("excerpt") or ""),
                "host_id": host_id,
                "common_soul": common_soul,
                "group_guide": group_guide,
                "history_text": history_text,
                "workflow": workflow,
                "people": people,
                "depth": depth,
                "total_turns": total_turns,
                "turn_index": 0,
                "has_model": has_model,
                "prior_lines": [],
                "posts": [],
                "store_version": str(saved["version"]),
                "focus_directive": "",
                "moderator_conclude": False,
            }
            cfg: RunnableConfig = {
                "configurable": {"thread_id": f"discussion:{rid}"},
                "recursion_limit": sys.maxsize,
            }
            try:
                self.runtime.checkpoint_db_path.parent.mkdir(parents=True, exist_ok=True)
                async with AsyncSqliteSaver.from_conn_string(str(self.runtime.checkpoint_db_path)) as checkpointer:
                    await checkpointer.setup()
                    graph = builder.compile(checkpointer=checkpointer)
                    await graph.ainvoke(init_state, config=cfg)

                cur_after = self.store.get_record(rid)
                if cur_after and (cur_after.get("data") or {}).get("status") == "done":
                    if workflow == "plan_tasks":
                        planned_rec = await self._plan_tasks_for_round(group_id, rid)
                        self._publish(rid, {"type": "done", "record": planned_rec})
                    elif workflow == "auto_execute":
                        await self._plan_tasks_for_round(group_id, rid)
                        await self._launch_round_tasks(group_id, rid, session_key=session_key)
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                self._live_drafts.pop(rid, None)
                self._conclude_requested.discard(rid)
                try:
                    def _fail(data: dict[str, Any]) -> None:
                        data["status"] = "failed"
                        data["speaker"] = ""
                        data["error"] = str(exc)[:300]
                        if data.get("taskStage") in ACTIVE_TASK_STAGES:
                            data["taskStage"] = "done"

                    failed_rec = await self._mutate_round(group_id, rid, _fail)
                    self._publish(rid, {"type": "done", "record": failed_rec})
                except Exception:
                    pass
            finally:
                self._active.pop(rid, None)
                self._live_drafts.pop(rid, None)
                self._conclude_requested.discard(rid)

        self._active[rid] = asyncio.create_task(_run())
        return saved
