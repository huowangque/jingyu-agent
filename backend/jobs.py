"""Background task queue and asyncio routine scheduler backed by the shared LangGraph runtime."""

from __future__ import annotations

import asyncio
import json
import secrets
from datetime import datetime, timedelta
from typing import Any

from .agent import AgentRuntime
from .extras import public_mail_accounts
from .store import Store, make_secret, now_ms, profile_key


def _job_summary(j: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": j["id"],
        "scope": j.get("scope", ""),
        "mode": j.get("mode", "custom"),
        "goal": j.get("goal", ""),
        "status": j.get("status", "queued"),
        "info": j.get("info", ""),
        "activity": j.get("activity"),
        "started": j.get("started", 0),
        "updated": j.get("updated", 0),
        "finished": j.get("finished", 0),
        "unread": bool(j.get("unread", False)),
        "handoff": bool(j.get("handoff", False)),
        "error": j.get("error", ""),
        "schedule": j.get("schedule", ""),
    }


def _next_occurrence(routine: dict[str, Any], base_ms: int | None = None) -> int:
    ref_ms = base_ms or now_ms()
    dt = datetime.fromtimestamp(ref_ms / 1000.0)
    cadence = str(routine.get("cadence") or "daily").strip().lower()

    if cadence == "interval":
        mins = max(5, min(1440, int(routine.get("intervalMinutes") or 60)))
        return int((dt + timedelta(minutes=mins)).timestamp() * 1000)

    hhmm = str(routine.get("time") or "09:00")
    try:
        h, m = [int(x) for x in hhmm.split(":", 1)]
    except Exception:
        h, m = 9, 0
    candidate = dt.replace(hour=h, minute=m, second=0, microsecond=0)

    if cadence == "weekly":
        target_wd = int(routine.get("weekday", 0)) % 7
        days_ahead = (target_wd - candidate.weekday()) % 7
        candidate += timedelta(days=days_ahead)
        if candidate <= dt:
            candidate += timedelta(days=7)
        return int(candidate.timestamp() * 1000)

    if candidate <= dt:
        candidate += timedelta(days=1)
    if cadence == "weekdays":
        while candidate.weekday() >= 5:
            candidate += timedelta(days=1)
    return int(candidate.timestamp() * 1000)


class JobManager:
    """Runs background Agent tasks and an asyncio scheduler for local routines."""

    def __init__(self, store: Store, runtime: AgentRuntime, poll_seconds: float = 15.0) -> None:
        self.store = store
        self.runtime = runtime
        self.poll_seconds = poll_seconds
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._purged_jobs: set[str] = set()
        self._running_routines: set[str] = set()
        self._scheduler_task: asyncio.Task[None] | None = None

    def start_scheduler(self) -> None:
        if self._scheduler_task is None or self._scheduler_task.done():
            self._scheduler_task = asyncio.create_task(self._scheduler_loop())

    async def stop_scheduler(self) -> None:
        if self._scheduler_task and not self._scheduler_task.done():
            self._scheduler_task.cancel()
            try:
                await self._scheduler_task
            except asyncio.CancelledError:
                pass
        self._scheduler_task = None

    def scheduler_status(self) -> dict[str, Any]:
        next_due = 0
        for _k, val in self.store.local_list_prefix("routine/"):
            try:
                r = json.loads(val.decode("utf-8"))
                nxt = int(r.get("next") or 0)
                if r.get("enabled") and nxt > 0 and (next_due == 0 or nxt < next_due):
                    next_due = nxt
            except Exception:
                continue
        return {
            "running": bool(self._scheduler_task and not self._scheduler_task.done()),
            "activeRoutines": len(self._running_routines),
            "nextDueAt": next_due,
        }

    async def _scheduler_loop(self) -> None:
        while True:
            try:
                await self.tick_routines()
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
            await asyncio.sleep(self.poll_seconds)

    async def tick_routines(self, current_ms: int | None = None) -> list[str]:
        """Fire due routines once (skipping missed backlog cycles after sleep)."""
        now = current_ms if current_ms is not None else now_ms()
        triggered: list[str] = []
        for key, val in self.store.local_list_prefix("routine/"):
            try:
                r = json.loads(val.decode("utf-8"))
            except Exception:
                continue
            rid = str(r.get("id") or key.removeprefix("routine/"))
            nxt = int(r.get("next") or 0)
            if not r.get("enabled") or nxt <= 0 or nxt > now:
                continue
            if rid in self._running_routines:
                continue

            scope = str((r.get("work") or {}).get("scope") or "")
            if scope:
                prof = self.store.get_record(profile_key(scope))
                if not prof or not isinstance(prof.get("data"), dict) or prof["data"].get("archived"):
                    continue

            cadence = str(r.get("cadence") or "daily").lower()
            r["last"] = now
            if cadence == "once":
                r["enabled"] = False
                r["next"] = 0
            else:
                r["next"] = _next_occurrence(r, base_ms=now)
            self.store.local_set_json(key, r)

            self._running_routines.add(rid)
            await self.start_job(r.get("work") or {}, scope=scope, schedule=rid)
            triggered.append(rid)
        return triggered

    def board(self, scope: str = "") -> dict[str, Any]:
        jobs = [_job_summary(j) for j in self.store.list_jobs(scope=scope)]
        routines = []
        for _k, val in self.store.local_list_prefix("routine/"):
            try:
                r = json.loads(val.decode("utf-8"))
                if (r.get("work") or {}).get("scope", "") == scope:
                    routines.append(r)
            except Exception:
                continue
        return {
            "connections": self.runtime.mcp.list_public(),
            "accounts": public_mail_accounts(self.store),
            "jobs": jobs,
            "routines": routines,
            "folder": bool(self.runtime.config_mgr.get_agent_config().workdirs),
            "key": self.runtime.config_mgr.has_ready_provider(),
            "scheduler": self.scheduler_status(),
        }

    def detail(self, job_id: str, scope: str = "") -> dict[str, Any]:
        j = self.store.get_job(job_id)
        if not j:
            raise ValueError("任务不存在")
        if j.get("scope", "") != scope:
            raise PermissionError("该任务属于另一位助理")
        if j.get("unread") and j.get("status") != "running":
            j["unread"] = False
            self.store.save_job(j)
        return j

    async def start_job(
        self,
        work: dict[str, Any],
        scope: str = "",
        schedule: str = "",
        session_key: str = "",
    ) -> dict[str, Any]:
        jid = "job_" + secrets.token_hex(12)
        ts = now_ms()
        goal = str(work.get("goal") or "").strip() or "执行后台任务"
        job: dict[str, Any] = {
            "id": jid,
            "scope": scope,
            "mode": str(work.get("mode") or "custom"),
            "goal": goal,
            "status": "queued",
            "info": "已加入后台队列",
            "started": ts,
            "updated": ts,
            "finished": 0,
            "unread": False,
            "handoff": False,
            "error": "",
            "schedule": schedule,
            "work": {**work, "scope": scope, "goal": goal},
            "plan": [],
            "events": [],
            "outputs": [],
            "sources": [],
            "result": "",
            "rounds": 0,
            "driver": "model",
        }
        self.store.save_job(job)

        async def _worker() -> None:
            job["status"] = "running"
            job["info"] = "正在执行"
            job["updated"] = now_ms()
            self.store.save_job(job)

            async def _emit(evt: dict[str, Any]) -> None:
                if "tool_call" in evt:
                    tc = evt["tool_call"]
                    job["info"] = f"正在调用 {tc.get('name', 'tool')}"
                    job["updated"] = now_ms()
                    self.store.save_job(job)
                elif "tool_result" in evt:
                    tr = evt["tool_result"]
                    job["events"].append(
                        {
                            "tool": tr.get("name", ""),
                            "title": f"{tr.get('name', '')} ({tr.get('status', '')})",
                            "detail": str(tr.get("output") or "")[:600],
                            "at": now_ms(),
                            "bad": not tr.get("ok", True),
                        }
                    )
                    job["rounds"] = len(job["events"])
                    job["updated"] = now_ms()
                    self.store.save_job(job)

            try:
                files = work.get("files") or []
                res = await self.runtime.run_chat_react(
                    {
                        "scope": scope,
                        "messages": [{"role": "user", "text": goal}],
                        "files": files,
                        "agent": True,
                        "effort": work.get("effort") or "high",
                        "model": work.get("model") or "",
                        "provider": work.get("provider") or "",
                    },
                    session_id=jid,
                    session_key=session_key,
                    emit=_emit,
                )
                job["result"] = res["text"]
                job["status"] = "done"
                job["info"] = "已完成"
                job["unread"] = True
            except asyncio.CancelledError:
                job["status"] = "stopped"
                job["info"] = "已停止"
            except Exception as exc:
                job["status"] = "failed"
                job["error"] = str(exc)
                job["info"] = "执行失败"
                job["unread"] = True
            finally:
                job["finished"] = now_ms()
                job["updated"] = now_ms()
                if jid in self._purged_jobs:
                    self._purged_jobs.discard(jid)
                else:
                    self.store.save_job(job)
                self._tasks.pop(jid, None)
                if schedule:
                    self._running_routines.discard(schedule)

        self._tasks[jid] = asyncio.create_task(_worker())
        return job

    def stop_job(self, job_id: str, scope: str = "") -> bool:
        job = self.detail(job_id, scope)
        task = self._tasks.get(job_id)
        if task and not task.done():
            task.cancel()
            return True
        if job.get("status") in ("queued", "waiting"):
            job["status"] = "stopped"
            job["info"] = "已停止"
            job["updated"] = now_ms()
            self.store.save_job(job)
            return True
        return False

    def delete_job(self, job_id: str, scope: str = "") -> bool:
        self.detail(job_id, scope)
        task = self._tasks.get(job_id)
        if task and not task.done():
            task.cancel()
        self.store.delete_job(job_id)
        return True

    def save_routine(self, routine: dict[str, Any], scope: str = "") -> dict[str, Any]:
        rid = str(routine.get("id") or "").strip() or ("routine_" + make_secret()[:16])
        r = dict(routine)
        r["id"] = rid
        r["work"] = {**(r.get("work") or {}), "scope": scope}
        r["enabled"] = bool(r.get("enabled", True))
        if not int(r.get("next") or 0):
            r["next"] = _next_occurrence(r)
        self.store.local_set_json("routine/" + rid, r)
        return r

    def toggle_routine(self, rid: str, scope: str = "") -> dict[str, Any]:
        r = self.store.local_get_json("routine/" + rid)
        if not r or (r.get("work") or {}).get("scope", "") != scope:
            raise ValueError("定时任务不存在")
        r["enabled"] = not bool(r.get("enabled", True))
        if r["enabled"]:
            r["next"] = _next_occurrence(r)
        self.store.local_set_json("routine/" + rid, r)
        return r

    def delete_routine(self, rid: str, scope: str = "") -> bool:
        r = self.store.local_get_json("routine/" + rid)
        if not r or (r.get("work") or {}).get("scope", "") != scope:
            return False
        self.store.local_set("routine/" + rid, None)
        return True

    def purge_scope(self, scope: str) -> dict[str, int]:
        """Cancel and delete all jobs and routines owned by a permanently deleted assistant scope."""
        for j in self.store.list_jobs(scope=scope):
            jid = str(j.get("id") or "")
            task = self._tasks.pop(jid, None)
            if task and not task.done():
                self._purged_jobs.add(jid)
                task.cancel()
        jobs_deleted = self.store.delete_jobs_by_scope(scope)
        routines_deleted = 0
        for key, val in self.store.local_list_prefix("routine/"):
            try:
                r = json.loads(val.decode("utf-8"))
            except Exception:
                continue
            if (r.get("work") or {}).get("scope", "") == scope:
                self.store.local_set(key, None)
                routines_deleted += 1
        return {"jobs": jobs_deleted, "routines": routines_deleted}
