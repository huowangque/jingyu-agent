"""SQLite-backed record store, change journal, usage meter, and credential vault."""

from __future__ import annotations

import base64
import ctypes
import ctypes.wintypes
import json
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

VERSION = "2.0.0"
PROTOCOL = 2
MAX_RECORD = 2 << 20
MAX_BATCH = 1500
MAX_TRANSFER_BYTES = 8 << 20
SHARED_SPACE = "shared"

VALID_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,90}$")
MEMBER_ID_RE = re.compile(r"^a_[a-f0-9]{24}$")
ROOM_ID_RE = re.compile(r"^group_[a-f0-9]{24}$")
ROUND_ID_RE = re.compile(r"^round_[a-f0-9]{24}$")
PROJECT_ID_RE = re.compile(r"^project_[a-f0-9]{24}$")
THREAD_ID_RE = re.compile(r"^thread_[a-f0-9]{24}$")
ALLOWED_KINDS = frozenset(
    {
        "profile",
        "turn",
        "chat",
        "history",
        "task",
        "memory",
        "favorite",
        "document",
        "common",
        "group",
        "round",
        "project",
        "thread",
    }
)


class StaleError(Exception):
    """Raised on optimistic concurrency conflict (HTTP 409)."""


class EditError(Exception):
    """Raised on invalid record format or scope mismatch (HTTP 400)."""


def make_secret() -> str:
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")


def now_ms() -> int:
    return int(time.time() * 1000)


def is_member_scope(scope: str) -> bool:
    return scope == "" or bool(MEMBER_ID_RE.match(scope))


def profile_key(scope: str) -> str:
    return "profile" if scope == "" else f"profile_{scope}"


def valid_scope(item: dict[str, Any]) -> bool:
    kind = item["kind"]
    scope = item.get("scope") or ""
    rec_id = item["id"]
    data = item.get("data")
    if kind == "group":
        return bool(ROOM_ID_RE.match(rec_id)) and scope == rec_id
    if kind == "round":
        return bool(ROOM_ID_RE.match(scope)) and bool(ROUND_ID_RE.match(rec_id))
    if kind == "project":
        return scope == SHARED_SPACE and bool(PROJECT_ID_RE.match(rec_id))
    if kind == "thread":
        return is_member_scope(scope) and bool(THREAD_ID_RE.match(rec_id))
    if kind == "common":
        return scope == SHARED_SPACE and rec_id == "common"
    if kind == "profile":
        return is_member_scope(scope) and rec_id == profile_key(scope)
    if kind in ("chat", "history"):
        return scope == ""
    if kind in ("memory", "task", "document"):
        return is_member_scope(scope) or scope == SHARED_SPACE
    return is_member_scope(scope) and not rec_id.startswith("profile_") and rec_id not in ("profile", "common")


def valid_item(item: dict[str, Any]) -> bool:
    rec_id = item.get("id")
    kind = item.get("kind")
    if not isinstance(rec_id, str) or not VALID_ID_RE.match(rec_id):
        return False
    if kind not in ALLOWED_KINDS:
        return False
    scope = item.get("scope")
    if scope is None:
        item["scope"] = ""
    elif not isinstance(scope, str):
        return False
    if not valid_scope(item):
        return False
    data = item.get("data")
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(raw) > MAX_RECORD:
        return False
    if data is None:
        return True
    if not isinstance(data, dict):
        return False
    if kind == "turn":
        msgs = data.get("messages")
        if not rec_id.startswith("turn_") or not isinstance(msgs, list) or not (1 <= len(msgs) <= 2):
            return False
    elif kind in ("chat", "history"):
        if not isinstance(data.get("messages"), list):
            return False
    elif kind in ("task", "favorite", "memory", "document"):
        text = data.get("text")
        if not isinstance(text, str) or not text:
            return False
    elif kind == "project":
        name = data.get("name")
        if not isinstance(name, str) or not name.strip():
            return False
    elif kind == "thread":
        title = data.get("title")
        if not isinstance(title, str) or not title.strip():
            return False
    return True


def _item_payload(row: sqlite3.Row) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row["id"],
        "kind": row["kind"],
        "data": json.loads(row["data"]),
        "at": row["at"],
        "version": row["version"],
    }
    if row["scope"]:
        out["scope"] = row["scope"]
    return out


def _empty_usage() -> dict[str, Any]:
    return {
        "chat": 0,
        "agent": 0,
        "search": 0,
        "fetch": 0,
        "builtin": 0,
        "measured": 0,
        "input": 0,
        "output": 0,
        "reasoning": 0,
        "cached": 0,
        "flash": 0,
        "pro": 0,
        "byModel": {},
    }


def _add_usage(dst: dict[str, Any], delta: dict[str, Any]) -> dict[str, Any]:
    out = dict(dst)
    for k in (
        "chat",
        "agent",
        "search",
        "fetch",
        "builtin",
        "measured",
        "input",
        "output",
        "reasoning",
        "cached",
        "flash",
        "pro",
    ):
        out[k] = int(out.get(k, 0)) + int(delta.get(k, 0))
    by_model: dict[str, int] = dict(out.get("byModel") or {})
    for m, count in (delta.get("byModel") or {}).items():
        by_model[str(m)] = int(by_model.get(str(m), 0)) + int(count)
    out["byModel"] = by_model
    return out


class _DataBlob(ctypes.Structure):
    _fields_ = [("cbData", ctypes.wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi_call(data: bytes, protect: bool) -> bytes:
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    buf = ctypes.create_string_buffer(data, len(data))
    blob_in = _DataBlob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    blob_out = _DataBlob()
    if protect:
        ok = crypt32.CryptProtectData(ctypes.byref(blob_in), None, None, None, None, 0x1, ctypes.byref(blob_out))
    else:
        ok = crypt32.CryptUnprotectData(ctypes.byref(blob_in), None, None, None, None, 0x1, ctypes.byref(blob_out))
    if not ok:
        raise OSError("DPAPI operation failed")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


class Vault:
    """Credential wrapper using Windows DPAPI with AES-GCM file fallback."""

    AAD = b"omnicore-vault-v1"

    def __init__(self, data_dir: Path, force_file: bool = False) -> None:
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self._use_dpapi = sys.platform == "win32" and not force_file
        self._wrap_path = self.data_dir / "secret.wrap"
        self._aead: AESGCM | None = None

    def _get_aead(self) -> AESGCM:
        if self._aead is not None:
            return self._aead
        if self._wrap_path.exists():
            key = self._wrap_path.read_bytes()
        else:
            key = os.urandom(32)
            fd = os.open(str(self._wrap_path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(key)
                f.flush()
                os.fsync(f.fileno())
        if len(key) != 32:
            raise ValueError("Corrupted vault wrap key")
        self._aead = AESGCM(key)
        return self._aead

    def seal(self, data: bytes) -> bytes:
        if self._use_dpapi:
            try:
                return b"DP:" + _dpapi_call(data, protect=True)
            except Exception:
                pass
        nonce = os.urandom(12)
        return b"AG:" + nonce + self._get_aead().encrypt(nonce, data, self.AAD)

    def open(self, blob: bytes) -> bytes:
        if blob.startswith(b"DP:"):
            if sys.platform != "win32":
                raise ValueError("DPAPI secret cannot be opened outside Windows")
            return _dpapi_call(blob[3:], protect=False)
        if blob.startswith(b"AG:"):
            raw = blob[3:]
            return self._get_aead().decrypt(raw[:12], raw[12:], self.AAD)
        # Backward compatibility for unprefixed DPAPI payloads.
        if self._use_dpapi:
            return _dpapi_call(blob, protect=False)
        raise ValueError("Unknown vault blob format")


class Store:
    """Thread-safe SQLite store matching the frontend incremental sync contract."""

    def __init__(self, data_dir: Path | str, force_file_vault: bool = False) -> None:
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "omnicore.db"
        self.vault = Vault(self.data_dir, force_file=force_file_vault)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False, timeout=10.0)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA synchronous=NORMAL")
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS records (
                    id TEXT PRIMARY KEY,
                    scope TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    data TEXT NOT NULL,
                    at INTEGER NOT NULL,
                    version TEXT NOT NULL,
                    seq INTEGER NOT NULL UNIQUE
                )
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_records_seq ON records(seq)")
            cur.execute("CREATE INDEX IF NOT EXISTS idx_records_kind_scope ON records(kind, scope)")
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS local_kv (
                    key TEXT PRIMARY KEY,
                    value BLOB NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    scope TEXT NOT NULL,
                    updated INTEGER NOT NULL,
                    data TEXT NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS usage_buckets (
                    bucket TEXT PRIMARY KEY,
                    data TEXT NOT NULL
                )
                """
            )
            cur.execute("INSERT OR IGNORE INTO meta(key, value) VALUES('seq', '0')")
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _next_seq(self, cur: sqlite3.Cursor) -> int:
        row = cur.execute("SELECT value FROM meta WHERE key='seq'").fetchone()
        nxt = int(row["value"]) + 1 if row else 1
        cur.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('seq', ?)", (str(nxt),))
        return nxt

    def _current_seq(self, cur: sqlite3.Cursor) -> int:
        row = cur.execute("SELECT value FROM meta WHERE key='seq'").fetchone()
        return int(row["value"]) if row else 0

    def local_get(self, key: str) -> bytes | None:
        with self._lock:
            row = self._conn.execute("SELECT value FROM local_kv WHERE key=?", (key,)).fetchone()
            return bytes(row["value"]) if row else None

    def local_set(self, key: str, value: bytes | None) -> None:
        with self._lock:
            if value is None or len(value) == 0:
                self._conn.execute("DELETE FROM local_kv WHERE key=?", (key,))
            else:
                self._conn.execute(
                    "INSERT OR REPLACE INTO local_kv(key, value) VALUES(?, ?)",
                    (key, value),
                )
            self._conn.commit()

    def local_list_prefix(self, prefix: str) -> list[tuple[str, bytes]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT key, value FROM local_kv WHERE key LIKE ? ORDER BY key",
                (prefix + "%",),
            ).fetchall()
            return [(r["key"], bytes(r["value"])) for r in rows]

    def local_get_json(self, key: str, default: Any = None) -> Any:
        raw = self.local_get(key)
        if not raw:
            return default
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return default

    def local_set_json(self, key: str, obj: Any) -> None:
        if obj is None:
            self.local_set(key, None)
        else:
            self.local_set(key, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def local_get_secret_json(self, key: str, default: Any = None) -> Any:
        raw = self.local_get(key)
        if not raw:
            return default
        try:
            clear = self.vault.open(raw)
            return json.loads(clear.decode("utf-8"))
        except Exception:
            return default

    def local_set_secret_json(self, key: str, obj: Any) -> None:
        if obj is None:
            self.local_set(key, None)
        else:
            blob = self.vault.seal(json.dumps(obj, ensure_ascii=False).encode("utf-8"))
            self.local_set(key, blob)

    def get_record(self, rec_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM records WHERE id=?", (rec_id,)).fetchone()
            return _item_payload(row) if row else None

    def list_by_kind(self, kind: str, scope: str | None = None, include_deleted: bool = False) -> list[dict[str, Any]]:
        with self._lock:
            if scope is None:
                rows = self._conn.execute(
                    "SELECT * FROM records WHERE kind=? ORDER BY at DESC",
                    (kind,),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM records WHERE kind=? AND scope=? ORDER BY at DESC",
                    (kind, scope),
                ).fetchall()
            items = [_item_payload(r) for r in rows]
            if not include_deleted:
                items = [it for it in items if it["data"] is not None]
            return items

    def list_by_scope(self, scope: str, include_deleted: bool = False) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM records WHERE scope=? ORDER BY at DESC",
                (scope,),
            ).fetchall()
            items = [_item_payload(r) for r in rows]
            if not include_deleted:
                items = [it for it in items if it["data"] is not None]
            return items

    def tombstone_records(self, records: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not records:
            return []
        edits = [
            {
                "id": r["id"],
                "kind": r["kind"],
                "scope": r.get("scope") or "",
                "data": None,
                "expected": r["version"],
            }
            for r in records
        ]
        committed: list[dict[str, Any]] = []
        for idx in range(0, len(edits), MAX_BATCH):
            committed.extend(self.commit(edits[idx : idx + MAX_BATCH]))
        return committed

    def commit(self, edits: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if not edits or len(edits) > MAX_BATCH:
            raise EditError("记录批次大小无效")
        done: list[dict[str, Any]] = []
        with self._lock:
            cur = self._conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                for raw_edit in edits:
                    rec_id = raw_edit.get("id", "")
                    kind = raw_edit.get("kind", "")
                    scope = raw_edit.get("scope") or ""
                    expected = raw_edit.get("expected") or ""
                    data = raw_edit.get("data")
                    old = cur.execute("SELECT * FROM records WHERE id=?", (rec_id,)).fetchone()
                    old_ver = old["version"] if old else ""
                    if old_ver != expected:
                        raise StaleError("记录已在另一处修改，请刷新后重试")
                    if old and (old["kind"] != kind or old["scope"] != scope):
                        raise EditError("记录类型或作用域不可更改")
                    old_at = int(old["at"]) if old else 0
                    item: dict[str, Any] = {
                        "scope": scope,
                        "id": rec_id,
                        "kind": kind,
                        "data": data,
                        "at": max(now_ms(), old_at + 1),
                        "version": make_secret(),
                    }
                    if not valid_item(item):
                        raise EditError("记录格式不正确")
                    seq = self._next_seq(cur)
                    encoded = json.dumps(item["data"], ensure_ascii=False, separators=(",", ":"))
                    cur.execute(
                        """
                        INSERT INTO records(id, scope, kind, data, at, version, seq)
                        VALUES(?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            scope=excluded.scope,
                            kind=excluded.kind,
                            data=excluded.data,
                            at=excluded.at,
                            version=excluded.version,
                            seq=excluded.seq
                        """,
                        (item["id"], item["scope"], item["kind"], encoded, item["at"], item["version"], seq),
                    )
                    out = dict(item)
                    if not out["scope"]:
                        out.pop("scope", None)
                    done.append(out)
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
        return done

    def changes(self, after: int = 0) -> dict[str, Any]:
        after = max(0, int(after))
        with self._lock:
            cur = self._conn.cursor()
            head = self._current_seq(cur)
            reset = False
            if after > head:
                after = 0
                reset = True
            rows = cur.execute(
                "SELECT * FROM records WHERE seq > ? ORDER BY seq ASC LIMIT ?",
                (after, MAX_BATCH + 1),
            ).fetchall()
            items: list[dict[str, Any]] = []
            cursor = after
            size = 0
            more = False
            for r in rows:
                encoded_len = len(r["data"].encode("utf-8")) + 512
                if len(items) >= MAX_BATCH or (items and size + encoded_len > MAX_TRANSFER_BYTES):
                    more = True
                    break
                items.append(_item_payload(r))
                cursor = int(r["seq"])
                size += encoded_len
            res: dict[str, Any] = {"cursor": cursor, "items": items}
            if more:
                res["more"] = True
            if reset:
                res["reset"] = True
            return res

    def merge(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        if len(items) > MAX_BATCH:
            raise EditError("同步批次过大")
        losing: list[dict[str, Any]] = []
        if not items:
            return losing
        limit_ts = now_ms() + 24 * 3600 * 1000
        with self._lock:
            cur = self._conn.cursor()
            try:
                cur.execute("BEGIN IMMEDIATE")
                for raw in items:
                    item = dict(raw)
                    ver = item.get("version", "")
                    at = item.get("at", 0)
                    if (
                        not valid_item(item)
                        or not isinstance(ver, str)
                        or not VALID_ID_RE.match(ver)
                        or len(ver) < 16
                        or not isinstance(at, int)
                        or at < 1
                        or at > limit_ts
                    ):
                        raise EditError("同步数据无效")
                    old = cur.execute("SELECT * FROM records WHERE id=?", (item["id"],)).fetchone()
                    if old and old["version"] == ver:
                        continue
                    if old and (old["kind"] != item["kind"] or old["scope"] != item["scope"]):
                        raise EditError("同步记录类型冲突")
                    if old and (at < int(old["at"]) or (at == int(old["at"]) and ver < old["version"])):
                        losing.append(_item_payload(old))
                        continue
                    seq = self._next_seq(cur)
                    encoded = json.dumps(item["data"], ensure_ascii=False, separators=(",", ":"))
                    cur.execute(
                        """
                        INSERT INTO records(id, scope, kind, data, at, version, seq)
                        VALUES(?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            scope=excluded.scope,
                            kind=excluded.kind,
                            data=excluded.data,
                            at=excluded.at,
                            version=excluded.version,
                            seq=excluded.seq
                        """,
                        (item["id"], item["scope"], item["kind"], encoded, at, ver, seq),
                    )
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise
        return losing

    def save_job(self, job: dict[str, Any]) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT OR REPLACE INTO jobs(id, scope, updated, data) VALUES(?, ?, ?, ?)",
                (job["id"], job.get("scope", ""), int(job.get("updated", now_ms())), json.dumps(job, ensure_ascii=False)),
            )
            self._conn.commit()

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT data FROM jobs WHERE id=?", (job_id,)).fetchone()
            return json.loads(row["data"]) if row else None

    def delete_job(self, job_id: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM jobs WHERE id=?", (job_id,))
            self._conn.commit()

    def delete_jobs_by_scope(self, scope: str) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM jobs WHERE scope=?", (scope,))
            self._conn.commit()
            return int(cur.rowcount or 0)

    def list_jobs(self, scope: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            if scope is None:
                rows = self._conn.execute("SELECT data FROM jobs ORDER BY updated DESC LIMIT 200").fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT data FROM jobs WHERE scope=? ORDER BY updated DESC LIMIT 200",
                    (scope,),
                ).fetchall()
            return [json.loads(r["data"]) for r in rows]

    def record_usage(
        self,
        *,
        model: str = "",
        input_tokens: int = 0,
        output_tokens: int = 0,
        reasoning_tokens: int = 0,
        cached_tokens: int = 0,
        chat: int = 0,
        agent: int = 0,
        search: int = 0,
        fetch: int = 0,
        builtin: int = 0,
    ) -> None:
        inp = max(0, int(input_tokens))
        out = max(0, int(output_tokens))
        measured = 1 if (inp + out) > 0 else 0
        delta = _empty_usage()
        delta.update(
            {
                "chat": int(chat),
                "agent": int(agent),
                "search": int(search),
                "fetch": int(fetch),
                "builtin": int(builtin),
                "measured": measured,
                "input": inp,
                "output": out,
                "reasoning": min(out, max(0, int(reasoning_tokens))),
                "cached": min(inp, max(0, int(cached_tokens))),
            }
        )
        if measured and model:
            total = inp + out
            delta["byModel"] = {model: total}
            lower = model.lower()
            if "pro" in lower or "reasoner" in lower or "opus" in lower or "o3" in lower:
                delta["pro"] = total
            else:
                delta["flash"] = total

        now = datetime.now(timezone.utc)
        minute = (now.minute // 15) * 15
        bucket_dt = now.replace(minute=minute, second=0, microsecond=0)
        time_key = "meter/time/" + bucket_dt.strftime("%Y%m%d%H%M")
        cutoff_key = "meter/time/" + (bucket_dt - timedelta(days=35)).strftime("%Y%m%d%H%M")

        with self._lock:
            for key in ("meter/total", time_key):
                row = self._conn.execute("SELECT data FROM usage_buckets WHERE bucket=?", (key,)).fetchone()
                cur_val = json.loads(row["data"]) if row else _empty_usage()
                merged = _add_usage(cur_val, delta)
                self._conn.execute(
                    "INSERT OR REPLACE INTO usage_buckets(bucket, data) VALUES(?, ?)",
                    (key, json.dumps(merged, ensure_ascii=False)),
                )
            self._conn.execute(
                "DELETE FROM usage_buckets WHERE bucket LIKE 'meter/time/%' AND bucket < ?",
                (cutoff_key,),
            )
            self._conn.commit()

    def usage_report(self, zone: str = "UTC") -> dict[str, Any]:
        try:
            tz = ZoneInfo(zone or "UTC")
        except Exception:
            tz = timezone.utc
        now_local = datetime.now(tz)
        today = now_local.date().isoformat()
        start_day = (now_local.date() - timedelta(days=30)).isoformat()
        days: dict[str, dict[str, Any]] = {}
        with self._lock:
            life_row = self._conn.execute(
                "SELECT data FROM usage_buckets WHERE bucket='meter/total'"
            ).fetchone()
            lifetime = json.loads(life_row["data"]) if life_row else _empty_usage()
            rows = self._conn.execute(
                "SELECT bucket, data FROM usage_buckets WHERE bucket LIKE 'meter/time/%'"
            ).fetchall()
            for r in rows:
                stamp = r["bucket"].removeprefix("meter/time/")
                try:
                    dt_utc = datetime.strptime(stamp, "%Y%m%d%H%M").replace(tzinfo=timezone.utc)
                except ValueError:
                    continue
                day = dt_utc.astimezone(tz).date().isoformat()
                if start_day <= day <= today:
                    days[day] = _add_usage(days.get(day, _empty_usage()), json.loads(r["data"]))
        return {"days": days, "lifetime": lifetime, "today": today}

    def get_device_id(self) -> str:
        raw = self.local_get("identity")
        if raw:
            return raw.decode("utf-8")
        ident = make_secret()
        self.local_set("identity", ident.encode("utf-8"))
        return ident

    def get_identity(self, scope: str = "") -> dict[str, Any]:
        rec = self.get_record(profile_key(scope))
        base = {
            "name": "Omni",
            "role": "综合 Agent",
            "avatar": "whale",
            "model": "",
            "provider": "",
            "effort": "high",
            "soul": "你是 Omni，可靠、直接、严谨的多模型自主 Agent。先给结论，能用工具验证的事必须调用工具实测。",
            "memory": True,
            "agent": True,
            "archived": False,
        }
        if rec and isinstance(rec.get("data"), dict):
            base.update(rec["data"])
        elif scope != "":
            raise EditError("助理不存在")
        if not base.get("name"):
            base["name"] = "Omni"
        return base

    def get_common(self) -> dict[str, Any]:
        rec = self.get_record("common")
        if rec and isinstance(rec.get("data"), dict):
            return rec["data"]
        return {
            "name": "OmniCore 团队",
            "soul": "先核实事实，表达清楚。主动推进可独立完成的工作；涉及写入、命令执行或对外发送时遵守分级审批。",
            "enabled": True,
        }

    def list_member_scopes(self) -> list[str]:
        scopes = [""]
        for rec in self.list_by_kind("profile"):
            sc = rec.get("scope") or ""
            if sc and MEMBER_ID_RE.match(sc) and not rec["data"].get("archived"):
                scopes.append(sc)
        return scopes
