"""Tiered approval hub for medium- and high-risk Agent tool executions."""

from __future__ import annotations

import asyncio
import threading
import uuid
from dataclasses import dataclass, field
from typing import Any


@dataclass
class ApprovalOutcome:
    decision: str  # "approve" | "approve_session" | "reject" | "timeout"
    note: str = ""

    @property
    def approved(self) -> bool:
        return self.decision in ("approve", "approve_session")


@dataclass
class PendingApproval:
    id: str
    session_id: str
    tool: str
    risk: str  # "medium" | "high"
    title: str
    summary: str
    args: dict[str, Any]
    diff: str | None = None
    future: asyncio.Future[ApprovalOutcome] = field(repr=False, default=None)  # type: ignore[assignment]
    loop: asyncio.AbstractEventLoop = field(repr=False, default=None)  # type: ignore[assignment]

    def to_public(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "id": self.id,
            "sessionId": self.session_id,
            "tool": self.tool,
            "risk": self.risk,
            "title": self.title,
            "summary": self.summary,
            "args": self.args,
            "allowSession": self.risk == "medium",
        }
        if self.diff:
            payload["diff"] = self.diff
        return payload


class ApprovalHub:
    """Coordinates interactive tool approvals across async ReAct loops and HTTP calls."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._pending: dict[str, PendingApproval] = {}
        self._session_allowed: set[tuple[str, str]] = set()

    def is_session_allowed(self, session_id: str, tool: str, risk: str) -> bool:
        if risk != "medium":
            # High-risk destructive or external actions must always confirm individually.
            return False
        with self._lock:
            return (session_id, tool) in self._session_allowed

    def clear_session(self, session_id: str) -> None:
        with self._lock:
            self._session_allowed = {k for k in self._session_allowed if k[0] != session_id}

    def list_pending(self) -> list[dict[str, Any]]:
        with self._lock:
            return [p.to_public() for p in self._pending.values()]

    async def request_approval(
        self,
        *,
        session_id: str,
        tool: str,
        risk: str,
        title: str,
        summary: str,
        args: dict[str, Any],
        diff: str | None = None,
        emit: Any = None,
        timeout: float = 1800.0,
    ) -> ApprovalOutcome:
        if self.is_session_allowed(session_id, tool, risk):
            return ApprovalOutcome(decision="approve_session", note="session rule")

        loop = asyncio.get_running_loop()
        fut: asyncio.Future[ApprovalOutcome] = loop.create_future()
        approval_id = "apr_" + uuid.uuid4().hex[:16]
        pending = PendingApproval(
            id=approval_id,
            session_id=session_id,
            tool=tool,
            risk=risk,
            title=title,
            summary=summary,
            args=args,
            diff=diff,
            future=fut,
            loop=loop,
        )
        with self._lock:
            self._pending[approval_id] = pending

        if emit is not None:
            await emit({"approval": pending.to_public()})

        try:
            outcome = await asyncio.wait_for(fut, timeout=timeout)
            if outcome.decision == "approve_session" and risk == "medium":
                with self._lock:
                    self._session_allowed.add((session_id, tool))
            return outcome
        except asyncio.TimeoutError:
            return ApprovalOutcome(decision="timeout", note="审批超时，未执行该操作")
        finally:
            with self._lock:
                self._pending.pop(approval_id, None)

    def resolve(self, approval_id: str, decision: str, note: str = "") -> bool:
        if decision not in ("approve", "approve_session", "reject"):
            raise ValueError("无效的审批决策")
        with self._lock:
            pending = self._pending.get(approval_id)
            if pending is None or pending.future.done():
                return False
            if decision == "approve_session" and pending.risk != "medium":
                decision = "approve"
            outcome = ApprovalOutcome(decision=decision, note=note.strip()[:500])

            def _set() -> None:
                if not pending.future.done():
                    pending.future.set_result(outcome)

            pending.loop.call_soon_threadsafe(_set)
            return True


@dataclass
class PauseOutcome:
    decision: str  # "continue" | "abort_save" | "restart" | "abandon" | "timeout"
    feedback: str = ""


@dataclass
class PendingPause:
    id: str
    session_id: str
    kind: str  # "user" | "decision_point" | "milestone" | "step"
    step: int
    title: str
    summary: str
    reason: str
    completed_tools: int = 0
    partial_chars: int = 0
    planned_tools: list[str] = field(default_factory=list)
    future: asyncio.Future[PauseOutcome] = field(repr=False, default=None)  # type: ignore[assignment]
    loop: asyncio.AbstractEventLoop = field(repr=False, default=None)  # type: ignore[assignment]

    def to_public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "sessionId": self.session_id,
            "kind": self.kind,
            "step": self.step,
            "title": self.title,
            "summary": self.summary,
            "reason": self.reason,
            "completedTools": self.completed_tools,
            "partialChars": self.partial_chars,
            "plannedTools": list(self.planned_tools),
        }


class PauseHub:
    """Coordinates user-requested and automatic decision-point pauses per session."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._active_runs: set[str] = set()
        self._pause_requested: dict[str, str] = {}
        self._pending: dict[str, PendingPause] = {}

    def register_run(self, session_id: str) -> None:
        with self._lock:
            self._active_runs.add(session_id)
            self._pause_requested.pop(session_id, None)

    def unregister_run(self, session_id: str) -> None:
        with self._lock:
            self._active_runs.discard(session_id)
            self._pause_requested.pop(session_id, None)

    def is_running(self, session_id: str) -> bool:
        with self._lock:
            return session_id in self._active_runs

    def request_pause(self, session_id: str, reason: str = "用户主动暂停") -> bool:
        with self._lock:
            active = session_id in self._active_runs or any(
                p.session_id == session_id and not p.future.done() for p in self._pending.values()
            )
            if not active:
                return False
            self._pause_requested[session_id] = (reason or "用户主动暂停").strip()[:200]
            return True

    def has_pause_request(self, session_id: str) -> bool:
        with self._lock:
            return session_id in self._pause_requested

    def consume_pause_request(self, session_id: str) -> str | None:
        with self._lock:
            return self._pause_requested.pop(session_id, None)

    def list_pending(self) -> list[dict[str, Any]]:
        with self._lock:
            return [p.to_public() for p in self._pending.values()]

    async def wait_for_resume(
        self,
        *,
        session_id: str,
        kind: str,
        step: int,
        title: str,
        summary: str,
        reason: str,
        completed_tools: int = 0,
        partial_chars: int = 0,
        planned_tools: list[str] | None = None,
        emit: Any = None,
        timeout: float = 3600.0,
    ) -> PauseOutcome:
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[PauseOutcome] = loop.create_future()
        pause_id = "pau_" + uuid.uuid4().hex[:16]
        pending = PendingPause(
            id=pause_id,
            session_id=session_id,
            kind=kind,
            step=step,
            title=title,
            summary=summary,
            reason=reason,
            completed_tools=completed_tools,
            partial_chars=partial_chars,
            planned_tools=list(planned_tools or []),
            future=fut,
            loop=loop,
        )
        with self._lock:
            self._pending[pause_id] = pending

        if emit is not None:
            await emit({"pause": pending.to_public()})

        try:
            return await asyncio.wait_for(fut, timeout=timeout)
        except asyncio.TimeoutError:
            return PauseOutcome(decision="abort_save", feedback="暂停超时，已保存已完成内容")
        finally:
            with self._lock:
                self._pending.pop(pause_id, None)

    def resolve(self, pause_id: str, decision: str, feedback: str = "") -> bool:
        if decision not in ("continue", "abort_save", "restart", "abandon"):
            raise ValueError("无效的暂停决策")
        with self._lock:
            pending = self._pending.get(pause_id)
            if pending is None or pending.future.done():
                return False
            self._pause_requested.pop(pending.session_id, None)
            outcome = PauseOutcome(decision=decision, feedback=feedback.strip()[:2000])

            def _set() -> None:
                if not pending.future.done():
                    pending.future.set_result(outcome)

            pending.loop.call_soon_threadsafe(_set)
            return True

    def cancel_session(self, session_id: str) -> None:
        with self._lock:
            self._pause_requested.pop(session_id, None)
            targets = [p for p in self._pending.values() if p.session_id == session_id and not p.future.done()]
            for pending in targets:
                outcome = PauseOutcome(decision="abort_save", feedback="连接已断开，已保留当前进度")

                def _set(target: PendingPause = pending, res: PauseOutcome = outcome) -> None:
                    if not target.future.done():
                        target.future.set_result(res)

                pending.loop.call_soon_threadsafe(_set)


@dataclass
class FileSnapshot:
    id: str
    session_id: str
    path: str
    existed: bool
    prev_content: str | None
    new_content: str
    tool: str
    rolled_back: bool = False


class FileRollbackManager:
    """Stores bounded reversible file snapshots for fs_write and fs_edit actions."""

    def __init__(self, max_snapshots: int = 120) -> None:
        self._lock = threading.RLock()
        self._max = max_snapshots
        self._items: dict[str, FileSnapshot] = {}

    def record(
        self,
        session_id: str,
        path: str,
        existed: bool,
        prev_content: str | None,
        new_content: str,
        tool: str,
    ) -> str:
        sid = "snap_" + uuid.uuid4().hex[:14]
        snap = FileSnapshot(
            id=sid,
            session_id=session_id,
            path=path,
            existed=existed,
            prev_content=prev_content,
            new_content=new_content,
            tool=tool,
        )
        with self._lock:
            self._items[sid] = snap
            if len(self._items) > self._max:
                oldest = next(iter(self._items))
                self._items.pop(oldest, None)
        return sid

    def rollback(self, snapshot_id: str, workdirs: list[str]) -> dict[str, Any]:
        from pathlib import Path
        from .tools.filesystem import resolve_authorized_path

        with self._lock:
            snap = self._items.get(snapshot_id)
            if snap is None:
                raise FileNotFoundError("未找到对应的文件快照，可能已过期")
            target = resolve_authorized_path(snap.path, workdirs)
            if snap.existed:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(snap.prev_content or "", encoding="utf-8", newline="\n")
            elif target.exists() and target.is_file():
                target.unlink()
            snap.rolled_back = True
            return {
                "ok": True,
                "snapshotId": snap.id,
                "path": str(target),
                "name": Path(str(target)).name,
                "rolledBack": True,
                "existed": snap.existed,
            }

    def redo(self, snapshot_id: str, workdirs: list[str]) -> dict[str, Any]:
        from pathlib import Path
        from .tools.filesystem import resolve_authorized_path

        with self._lock:
            snap = self._items.get(snapshot_id)
            if snap is None:
                raise FileNotFoundError("未找到对应的文件快照，可能已过期")
            target = resolve_authorized_path(snap.path, workdirs)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(snap.new_content, encoding="utf-8", newline="\n")
            snap.rolled_back = False
            return {
                "ok": True,
                "snapshotId": snap.id,
                "path": str(target),
                "name": Path(str(target)).name,
                "rolledBack": False,
                "existed": snap.existed,
            }
