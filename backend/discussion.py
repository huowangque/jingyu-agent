"""LangGraph-backed multi-assistant group discussion runner with SQLite checkpoints."""

from __future__ import annotations

import asyncio
import secrets
from typing import Any, TypedDict

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.graph import END, START, StateGraph

from .agent import AgentRuntime
from .store import SHARED_SPACE, Store, now_ms

MEETING_PROMPT = (
    "你是用户团队中的一位助理，正在参加多成员讨论。"
    "按当前发言者姓名和分工发言，仅代表自己，提出具体观点、补充或基于事实的反例，尽量在 80 到 220 字内。"
    "不加发言人前缀，不使用不存在的工具，没有依据时说明假设。"
)


def _uid(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(12)}"


class DiscussionState(TypedDict):
    group_id: str
    round_id: str
    topic: str
    scope_label: str
    excerpt: str
    people: list[dict[str, Any]]
    depth: int
    total_turns: int
    turn_index: int
    has_model: bool
    prior_lines: list[str]
    posts: list[dict[str, Any]]
    store_version: str


class DiscussionManager:
    """Handles bounded 2-8 member multi-round discussions via LangGraph StateGraph."""

    def __init__(self, store: Store, runtime: AgentRuntime) -> None:
        self.store = store
        self.runtime = runtime
        self._active: dict[str, asyncio.Task[None]] = {}

    def _local_post(self, topic: str, name: str, role: str, phase: str) -> str:
        if phase == "summary":
            return f"【本地提纲】围绕「{topic[:60]}」，建议先明确目标范围、时间节点与核实清单；连接模型服务商后可进行完整多助理讨论。"
        return f"从「{role or '综合视角'}」出发，关于「{topic[:50]}」建议先列出关键约束与待核实假设，再制定行动项。"

    def _resolve_member_llm(self, person: dict[str, Any]) -> tuple[Any, str]:
        prov, model = self.runtime.config_mgr.resolve_llm(
            provider_id=str(person.get("provider") or ""),
            model=str(person.get("model") or ""),
        )
        if prov is None or not prov.is_ready() or not model:
            return None, ""
        return prov, model

    def _build_discussion_graph(self, round_data: dict[str, Any]) -> StateGraph:
        builder = StateGraph(DiscussionState)

        def _commit_round(group_id: str, round_id: str, expected_ver: str, updates: dict[str, Any]) -> str:
            payload = {**round_data, **updates}
            res = self.store.commit(
                [{"scope": group_id, "id": round_id, "kind": "round", "data": payload, "expected": expected_ver}]
            )[0]
            return str(res["version"])

        async def speaker_node(state: DiscussionState) -> dict[str, Any]:
            people = state["people"]
            p = people[state["turn_index"] % len(people)]
            posts = list(state["posts"])
            prior_lines = list(state["prior_lines"])

            if state["has_model"]:
                prompt = (
                    f"群聊类型：{state['scope_label']}\n"
                    f"议题：{state['topic']}\n发言者：{p['name']}（项目：{p['project']}，分工：{p['role']}）\n"
                    f"此前发言：\n" + ("\n".join(prior_lines[-8:]) or "（你是第一位发言）")
                )
                if state["excerpt"]:
                    prompt += f"\n引用片段：\n{state['excerpt'][:4000]}"
                prov, mod = self._resolve_member_llm(p)
                txt = await self.runtime.run_simple_text(
                    MEETING_PROMPT,
                    prompt,
                    provider=prov,
                    model=mod,
                    effort="low",
                )
            else:
                txt = self._local_post(state["topic"], p["name"], p["role"], "opinion")

            txt = txt.strip()[:4000] or "（无发言）"
            posts.append({"member": p["id"], "phase": "opinion", "text": txt, "at": now_ms()})
            prior_lines.append(f"{p['name']}：{txt}")
            next_idx = state["turn_index"] + 1
            next_speaker = people[next_idx % len(people)]["id"] if next_idx < state["total_turns"] else people[0]["id"]
            next_ver = _commit_round(
                state["group_id"],
                state["round_id"],
                state["store_version"],
                {
                    "speaker": next_speaker,
                    "phase": "opinion" if next_idx < state["total_turns"] else "summary",
                    "posts": posts,
                },
            )
            return {
                "posts": posts,
                "prior_lines": prior_lines,
                "turn_index": next_idx,
                "store_version": next_ver,
            }

        async def host_summary_node(state: DiscussionState) -> dict[str, Any]:
            host = state["people"][0]
            posts = list(state["posts"])
            if state["has_model"]:
                sum_prompt = (
                    f"群聊类型：{state['scope_label']}\n"
                    f"议题：{state['topic']}\n主持人：{host['name']}\n"
                    f"全部发言：\n" + "\n".join(state["prior_lines"]) + "\n请汇总共识、分歧与具体行动项。"
                )
                prov, mod = self._resolve_member_llm(host)
                summary = await self.runtime.run_simple_text(
                    MEETING_PROMPT,
                    sum_prompt,
                    provider=prov,
                    model=mod,
                    effort="low",
                )
            else:
                summary = self._local_post(state["topic"], host["name"], host["role"], "summary")

            posts.append({"member": host["id"], "phase": "summary", "text": summary.strip()[:6000], "at": now_ms()})
            next_ver = _commit_round(
                state["group_id"],
                state["round_id"],
                state["store_version"],
                {
                    "speaker": "",
                    "phase": "summary",
                    "posts": posts,
                    "status": "done",
                },
            )
            return {"posts": posts, "store_version": next_ver}

        def route_discussion(state: DiscussionState) -> str:
            if state["turn_index"] < state["total_turns"]:
                return "speaker"
            return "host_summary"

        builder.add_node("speaker", speaker_node)
        builder.add_node("host_summary", host_summary_node)
        builder.add_edge(START, "speaker")
        builder.add_conditional_edges(
            "speaker",
            route_discussion,
            {"speaker": "speaker", "host_summary": "host_summary"},
        )
        builder.add_edge("host_summary", END)
        return builder

    async def handle(self, action: str, req: dict[str, Any]) -> Any:
        group_id = str(req.get("group") or "")
        round_id = str(req.get("round") or "")
        if action in ("stop", "conclude") and round_id:
            task = self._active.get(round_id)
            if task and not task.done():
                task.cancel()
            rec = self.store.get_record(round_id)
            if rec and isinstance(rec.get("data"), dict):
                data = dict(rec["data"])
                data["status"] = "stopped"
                self.store.commit(
                    [{"scope": group_id, "id": round_id, "kind": "round", "data": data, "expected": rec["version"]}]
                )
            return True

        grec = self.store.get_record(group_id)
        if not grec or grec["kind"] != "group" or not isinstance(grec.get("data"), dict):
            raise ValueError("讨论群不存在")
        group = grec["data"]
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
                }
            )

        topic = str(req.get("topic") or "").strip()
        if not topic:
            raise ValueError("请输入讨论议题")
        rid = round_id or _uid("round")
        depth = max(1, min(3, int(group.get("depth") or 1)))
        total_turns = min(10, len(people) * depth)
        limit = total_turns + 1
        has_model = self.runtime.config_mgr.has_ready_provider()
        round_data: dict[str, Any] = {
            "topic": topic[:4000],
            "started": now_ms(),
            "host": people[0]["id"],
            "status": "running",
            "mode": "model" if has_model else "local",
            "people": people,
            "posts": [],
            "speaker": people[0]["id"],
            "phase": "opinion",
            "limit": limit,
        }
        if req.get("cite"):
            round_data["cite"] = str(req["cite"])[:200]
        saved = self.store.commit(
            [{"scope": group_id, "id": rid, "kind": "round", "data": round_data, "expected": ""}]
        )[0]

        async def _run() -> None:
            builder = self._build_discussion_graph(round_data)
            init_state: DiscussionState = {
                "group_id": group_id,
                "round_id": rid,
                "topic": topic[:4000],
                "scope_label": scope_label,
                "excerpt": str(req.get("excerpt") or ""),
                "people": people,
                "depth": depth,
                "total_turns": total_turns,
                "turn_index": 0,
                "has_model": has_model,
                "prior_lines": [],
                "posts": [],
                "store_version": str(saved["version"]),
            }
            cfg: RunnableConfig = {
                "configurable": {"thread_id": f"discussion:{rid}"},
                "recursion_limit": 30,
            }
            try:
                self.runtime.checkpoint_db_path.parent.mkdir(parents=True, exist_ok=True)
                async with AsyncSqliteSaver.from_conn_string(str(self.runtime.checkpoint_db_path)) as checkpointer:
                    await checkpointer.setup()
                    graph = builder.compile(checkpointer=checkpointer)
                    await graph.ainvoke(init_state, config=cfg)
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                try:
                    rec = self.store.get_record(rid)
                    cur = dict(rec["data"]) if rec and isinstance(rec.get("data"), dict) else dict(round_data)
                    cur["status"] = "failed"
                    cur["error"] = str(exc)[:300]
                    ver = rec["version"] if rec else ""
                    self.store.commit(
                        [{"scope": group_id, "id": rid, "kind": "round", "data": cur, "expected": ver}]
                    )
                except Exception:
                    pass
            finally:
                self._active.pop(rid, None)

        self._active[rid] = asyncio.create_task(_run())
        return saved
