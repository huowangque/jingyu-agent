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
        timeout: float = 300.0,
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
