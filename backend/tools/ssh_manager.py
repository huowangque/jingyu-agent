"""SSH server manager and composable remote execution/SFTP tools using Paramiko."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import re
import shlex
import stat
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator

import paramiko

from ..store import Store
from .filesystem import resolve_authorized_path
from .registry import RiskAssessment, ToolContext, ToolDef, always_auto

SAFE_HOST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,48}$")
MAX_REMOTE_OUTPUT_CHARS = 32000
MAX_REMOTE_READ_BYTES = 2 * 1024 * 1024

HIGH_RISK_SSH_RE = re.compile(
    r"(?i)("
    r"\brm\s+-[a-z]*r[a-z]*f|\brm\s+-rf\b|"
    r"\bmkfs(\.[a-z0-9]+)?\b|\bdd\s+if=|"
    r"\bshutdown\b|\breboot\b|\bpoweroff\b|\bhalt\b|"
    r"\bchmod\s+(-R\s+)?777\s+/|"
    r"\bchown\s+-R\s+[^\s]+\s+/(\s|$)|"
    r"\biptables\s+-F\b|\bufw\s+disable\b|"
    r"\bsystemctl\s+(stop|disable|mask)\s+(ssh|sshd)\b|"
    r"\bcurl\b[^\n]*\|\s*(sh|bash)\b|"
    r"\bwget\b[^\n]*\|\s*(sh|bash)\b|"
    r"\bgit\s+push\s+[^\n]*--force|\bgit\s+reset\s+--hard|"
    r">\s*/dev/sd[a-z]"
    r")"
)


def classify_ssh_exec_risk(command: str) -> str:
    if HIGH_RISK_SSH_RE.search(command or ""):
        return "high"
    return "medium"


def _fingerprint_str(key: paramiko.PKey) -> str:
    digest = hashlib.sha256(key.asbytes()).digest()
    b64 = base64.b64encode(digest).rstrip(b"=").decode("ascii")
    return f"SHA256:{b64}"


def _clip_bytes(data: bytes, limit: int = MAX_REMOTE_OUTPUT_CHARS) -> str:
    txt = data.decode("utf-8", errors="replace")
    if len(txt) <= limit:
        return txt
    return txt[:limit] + f"\n... [truncated {len(txt) - limit} chars]"


def _load_pkey(key_path: str = "", private_key: str = "", passphrase: str = "") -> paramiko.PKey:
    """Load an SSH private key compatible with Paramiko 5.x (no DSSKey)."""
    pw = passphrase if passphrase else None
    key_classes = (paramiko.Ed25519Key, paramiko.ECDSAKey, paramiko.RSAKey)
    raw = private_key.strip()
    if raw:
        last_err: Exception | None = None
        for cls in key_classes:
            try:
                return cls.from_private_key(io.StringIO(raw), password=pw)
            except Exception as exc:
                last_err = exc
        raise ValueError(f"无法解析内联私钥：{last_err}")

    path_str = key_path.strip()
    if not path_str:
        raise ValueError("请提供私钥文件路径或内联私钥内容")
    path = Path(path_str).expanduser()
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"私钥文件不存在：{path}")
    last_err = None
    for cls in key_classes:
        try:
            return cls.from_private_key_file(str(path), password=pw)
        except Exception as exc:
            last_err = exc
    raise ValueError(f"无法解析私钥文件 {path}：{last_err}")


class _TOFUPolicy(paramiko.MissingHostKeyPolicy):
    """Trust-On-First-Use host key policy persisted inside app data directory."""

    def __init__(self, known_hosts_path: Path) -> None:
        self.known_hosts_path = known_hosts_path

    def missing_host_key(self, client: paramiko.SSHClient, hostname: str, key: paramiko.PKey) -> None:
        fp = _fingerprint_str(key)
        client.get_host_keys().add(hostname, key.get_name(), key)
        self.known_hosts_path.parent.mkdir(parents=True, exist_ok=True)
        client.get_host_keys().save(str(self.known_hosts_path))
        setattr(client, "_omnicore_tofu_added", fp)


@dataclass
class SSHHost:
    id: str
    name: str
    host: str
    port: int = 22
    username: str = "root"
    auth_type: str = "key"  # "key" | "password"
    key_path: str = ""
    private_key: str = ""
    passphrase: str = ""
    password: str = ""
    default_dir: str = ""
    notes: str = ""
    enabled: bool = True

    def to_public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "host": self.host,
            "port": self.port,
            "username": self.username,
            "authType": self.auth_type,
            "keyPath": self.key_path,
            "hasPassword": bool(self.password),
            "hasPrivateKey": bool(self.private_key),
            "hasPassphrase": bool(self.passphrase),
            "defaultDir": self.default_dir,
            "notes": self.notes,
            "enabled": self.enabled,
        }

    def to_secret_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "host": self.host,
            "port": self.port,
            "username": self.username,
            "authType": self.auth_type,
            "keyPath": self.key_path,
            "privateKey": self.private_key,
            "passphrase": self.passphrase,
            "password": self.password,
            "defaultDir": self.default_dir,
            "notes": self.notes,
            "enabled": self.enabled,
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> SSHHost:
        port_raw = raw.get("port", 22)
        try:
            port = max(1, min(65535, int(port_raw)))
        except (TypeError, ValueError):
            port = 22
        auth_type = str(raw.get("authType") or raw.get("auth_type") or "key").strip().lower()
        if auth_type not in ("key", "password"):
            auth_type = "key"
        return cls(
            id=str(raw.get("id") or "").strip(),
            name=str(raw.get("name") or raw.get("host") or "").strip(),
            host=str(raw.get("host") or "").strip(),
            port=port,
            username=str(raw.get("username") or "root").strip(),
            auth_type=auth_type,
            key_path=str(raw.get("keyPath") or raw.get("key_path") or "").strip(),
            private_key=str(raw.get("privateKey") or raw.get("private_key") or ""),
            passphrase=str(raw.get("passphrase") or ""),
            password=str(raw.get("password") or ""),
            default_dir=str(raw.get("defaultDir") or raw.get("default_dir") or "").strip(),
            notes=str(raw.get("notes") or "").strip(),
            enabled=bool(raw.get("enabled", True)),
        )


def _host_key_entry_name(host: str, port: int) -> str:
    return host if port == 22 else f"[{host}]:{port}"


class SSHManager:
    """Stores encrypted SSH host profiles and runs Paramiko commands/SFTP safely."""

    STORE_KEY = "ssh_hosts_v1"
    POOL_TTL_SECONDS = 120.0

    def __init__(self, store: Store) -> None:
        self.store = store
        self.known_hosts_path = self.store.data_dir / "ssh_known_hosts"
        self._pool_lock = threading.RLock()
        self._pool: dict[str, tuple[str, paramiko.SSHClient, float]] = {}

    def _host_sig(self, h: SSHHost) -> str:
        raw = json.dumps(h.to_secret_dict(), sort_keys=True, ensure_ascii=False).encode("utf-8")
        return hashlib.sha256(raw).hexdigest()[:16]

    def _evict_host(self, host_id: str) -> None:
        with self._pool_lock:
            entry = self._pool.pop(host_id, None)
        if entry is not None:
            try:
                entry[1].close()
            except Exception:
                pass

    def close(self) -> None:
        """Close all pooled SSH connections cleanly."""
        with self._pool_lock:
            entries = list(self._pool.values())
            self._pool.clear()
        for _sig, cli, _ts in entries:
            try:
                cli.close()
            except Exception:
                pass

    @contextmanager
    def _lease_client(self, h: SSHHost, timeout: float = 15.0) -> Iterator[paramiko.SSHClient]:
        sig = self._host_sig(h)
        now = time.monotonic()
        client: paramiko.SSHClient | None = None
        with self._pool_lock:
            entry = self._pool.pop(h.id, None)
        if entry is not None:
            e_sig, e_cli, e_ts = entry
            get_tr = getattr(e_cli, "get_transport", None)
            tr = get_tr() if callable(get_tr) else None
            if e_sig == sig and (now - e_ts) < self.POOL_TTL_SECONDS and tr is not None and tr.is_active():
                client = e_cli
            else:
                try:
                    e_cli.close()
                except Exception:
                    pass
        if client is None:
            client, _ = self._connect_sync(h, timeout=timeout)
        broken = False
        try:
            yield client
        except Exception:
            broken = True
            raise
        finally:
            get_tr = getattr(client, "get_transport", None)
            tr = get_tr() if callable(get_tr) else None
            if not broken and tr is not None and tr.is_active():
                replaced: paramiko.SSHClient | None = None
                with self._pool_lock:
                    prev = self._pool.get(h.id)
                    if prev is not None and prev[1] is not client:
                        replaced = prev[1]
                    self._pool[h.id] = (sig, client, time.monotonic())
                if replaced is not None:
                    try:
                        replaced.close()
                    except Exception:
                        pass
            else:
                try:
                    client.close()
                except Exception:
                    pass

    def _load_all(self) -> dict[str, SSHHost]:
        raw = self.store.local_get_secret_json(self.STORE_KEY)
        if not isinstance(raw, dict):
            return {}
        out: dict[str, SSHHost] = {}
        for k, v in raw.items():
            if isinstance(v, dict):
                h = SSHHost.from_dict({**v, "id": k})
                out[h.id] = h
        return out

    def _save_all(self, hosts: dict[str, SSHHost]) -> None:
        self.store.local_set_secret_json(self.STORE_KEY, {k: v.to_secret_dict() for k, v in hosts.items()})

    def list_public(self) -> list[dict[str, Any]]:
        return [h.to_public() for h in sorted(self._load_all().values(), key=lambda x: x.id.lower())]

    def list_enabled(self) -> list[SSHHost]:
        return [h for h in sorted(self._load_all().values(), key=lambda x: x.id.lower()) if h.enabled]

    def get_host(self, host_id: str) -> SSHHost | None:
        return self._load_all().get(host_id.strip())

    def upsert_host(self, payload: dict[str, Any]) -> list[dict[str, Any]]:
        hid = str(payload.get("id") or "").strip()
        if not SAFE_HOST_ID_RE.match(hid):
            raise ValueError("服务器 ID 仅允许字母、数字、下划线和连字符（1-48 位）")
        host_addr = str(payload.get("host") or "").strip()
        if not host_addr:
            raise ValueError("请填写服务器地址（IP 或域名）")
        username = str(payload.get("username") or "").strip()
        if not username:
            raise ValueError("请填写 SSH 用户名")

        hosts = self._load_all()
        prev = hosts.get(hid)

        merged: dict[str, Any] = prev.to_secret_dict() if prev else {}
        merged.update(
            {
                "id": hid,
                "name": str(payload.get("name") or (prev.name if prev else host_addr)).strip(),
                "host": host_addr,
                "port": payload.get("port", prev.port if prev else 22),
                "username": username,
                "authType": payload.get("authType", prev.auth_type if prev else "key"),
                "keyPath": payload.get("keyPath", prev.key_path if prev else ""),
                "defaultDir": payload.get("defaultDir", prev.default_dir if prev else ""),
                "notes": payload.get("notes", prev.notes if prev else ""),
                "enabled": payload.get("enabled", prev.enabled if prev else True),
            }
        )

        # Keep existing secrets if client leaves secret fields blank during edit.
        for field in ("password", "privateKey", "passphrase"):
            if payload.get(f"clear{field[0].upper()}{field[1:]}"):
                merged[field] = ""
            elif field in payload and str(payload[field] or "") != "":
                merged[field] = str(payload[field])
            elif prev:
                merged[field] = getattr(prev, re.sub(r"([A-Z])", r"_\1", field).lower())
            else:
                merged[field] = ""

        hosts[hid] = SSHHost.from_dict(merged)
        self._save_all(hosts)
        self._evict_host(hid)
        return self.list_public()

    def remove_host(self, host_id: str) -> list[dict[str, Any]]:
        hid = host_id.strip()
        hosts = self._load_all()
        hosts.pop(hid, None)
        self._save_all(hosts)
        self._evict_host(hid)
        return self.list_public()

    def toggle_host(self, host_id: str, enabled: bool) -> list[dict[str, Any]]:
        hid = host_id.strip()
        hosts = self._load_all()
        h = hosts.get(hid)
        if not h:
            raise ValueError("未找到指定的 SSH 服务器")
        h.enabled = bool(enabled)
        self._save_all(hosts)
        self._evict_host(hid)
        return self.list_public()

    def reset_host_key(self, host_id: str) -> bool:
        h = self.get_host(host_id)
        if not h:
            raise ValueError("未找到指定的 SSH 服务器")
        self._evict_host(h.id)
        if not self.known_hosts_path.exists():
            return False
        hk = paramiko.HostKeys()
        hk.load(str(self.known_hosts_path))
        entry = _host_key_entry_name(h.host, h.port)
        removed = False
        for key in (entry, h.host):
            if key in hk:
                del hk[key]
                removed = True
        if removed:
            hk.save(str(self.known_hosts_path))
        return removed

    def _connect_sync(self, h: SSHHost, timeout: float = 15.0) -> tuple[paramiko.SSHClient, str]:
        client = paramiko.SSHClient()
        sys_kh = Path.home() / ".ssh" / "known_hosts"
        if sys_kh.exists():
            try:
                client.load_host_keys(str(sys_kh))
            except Exception:
                pass
        if self.known_hosts_path.exists():
            try:
                client.load_host_keys(str(self.known_hosts_path))
            except Exception:
                pass
        client.set_missing_host_key_policy(_TOFUPolicy(self.known_hosts_path))

        kwargs: dict[str, Any] = {
            "hostname": h.host,
            "port": h.port,
            "username": h.username,
            "timeout": timeout,
            "banner_timeout": timeout,
            "auth_timeout": timeout,
            "allow_agent": False,
            "look_for_keys": False,
        }
        if h.auth_type == "password":
            if not h.password:
                raise ValueError(f"服务器 '{h.id}' 未配置密码")
            kwargs["password"] = h.password
        else:
            if h.private_key.strip() or h.key_path.strip():
                kwargs["pkey"] = _load_pkey(h.key_path, h.private_key, h.passphrase)
            else:
                # Fallback to standard OpenSSH agent or default ~/.ssh keys when no explicit key is set.
                kwargs["allow_agent"] = True
                kwargs["look_for_keys"] = True

        try:
            client.connect(**kwargs)
        except paramiko.BadHostKeyException as exc:
            raise PermissionError(
                f"主机 '{h.host}:{h.port}' 指纹已变更，已拒绝连接以防中间人攻击。若确为重装系统，请在「设置 → SSH 服务器」重置指纹。({exc})"
            ) from exc

        transport = client.get_transport()
        rkey = transport.get_remote_server_key() if transport else None
        fp = _fingerprint_str(rkey) if rkey else ""
        return client, fp

    def _test_sync(self, h: SSHHost) -> dict[str, Any]:
        t0 = time.monotonic()
        client, fp = self._connect_sync(h, timeout=15.0)
        try:
            _, stdout, stderr = client.exec_command("uname -srm && hostname", timeout=10.0)
            out = stdout.read().decode("utf-8", errors="replace").strip()
            err = stderr.read().decode("utf-8", errors="replace").strip()
            latency = int((time.monotonic() - t0) * 1000)
            return {
                "ok": True,
                "latencyMs": latency,
                "system": out or err,
                "fingerprint": fp,
                "message": f"连接成功（{latency} ms）",
            }
        finally:
            client.close()

    async def test_host(self, payload: dict[str, Any]) -> dict[str, Any]:
        hid = str(payload.get("id") or "").strip()
        prev = self.get_host(hid) if hid else None
        merged = prev.to_secret_dict() if prev else {}
        for k, v in payload.items():
            if k in ("password", "privateKey", "passphrase") and str(v or "") == "" and prev:
                continue
            merged[k] = v
        h = SSHHost.from_dict(merged)
        if not h.host or not h.username:
            return {"ok": False, "message": "请填写服务器地址和用户名"}
        try:
            return await asyncio.to_thread(self._test_sync, h)
        except Exception as exc:
            return {"ok": False, "message": f"连接失败：{exc}"}

    def _require_enabled(self, host_id: str) -> SSHHost:
        h = self.get_host(host_id)
        if not h:
            raise ValueError(f"SSH 服务器 '{host_id}' 不存在")
        if not h.enabled:
            raise PermissionError(f"SSH 服务器 '{host_id}' 已被停用")
        return h

    def _exec_sync(self, h: SSHHost, command: str, cwd: str | None, timeout: int) -> dict[str, Any]:
        with self._lease_client(h, timeout=15.0) as client:
            target_dir = (cwd or "").strip() or h.default_dir.strip()
            full_cmd = f"cd {shlex.quote(target_dir)} && {command}" if target_dir else command
            get_tr = getattr(client, "get_transport", None)
            transport = get_tr() if callable(get_tr) else None
            if transport is None:
                _, stdout, stderr = client.exec_command(full_cmd, timeout=float(timeout))
                out = _clip_bytes(stdout.read())
                err = _clip_bytes(stderr.read())
                code = stdout.channel.recv_exit_status()
                return {"host": h.id, "exitCode": code, "stdout": out, "stderr": err, "cwd": target_dir}
            if not transport.is_active():
                raise ConnectionError("SSH transport is not active")
            channel = transport.open_session(timeout=15.0)
            try:
                channel.exec_command(full_cmd)
                deadline = time.monotonic() + float(timeout)
                out_chunks = bytearray()
                err_chunks = bytearray()
                max_buf = MAX_REMOTE_OUTPUT_CHARS * 4 + 4096
                timed_out = False
                # Concurrently drain stdout and stderr to prevent SSH channel buffer deadlocks.
                while True:
                    progressed = False
                    while channel.recv_ready():
                        data = channel.recv(16384)
                        if not data:
                            break
                        if len(out_chunks) < max_buf:
                            out_chunks.extend(data)
                        progressed = True
                    while channel.recv_stderr_ready():
                        data = channel.recv_stderr(16384)
                        if not data:
                            break
                        if len(err_chunks) < max_buf:
                            err_chunks.extend(data)
                        progressed = True
                    if channel.exit_status_ready() and not channel.recv_ready() and not channel.recv_stderr_ready():
                        break
                    if time.monotonic() >= deadline:
                        timed_out = True
                        break
                    if not progressed:
                        time.sleep(0.02)
                if timed_out:
                    channel.close()
                    return {
                        "host": h.id,
                        "exitCode": -1,
                        "stdout": _clip_bytes(bytes(out_chunks)),
                        "stderr": (_clip_bytes(bytes(err_chunks)) + f"\nExecution timed out after {timeout}s").strip(),
                        "cwd": target_dir,
                        "timedOut": True,
                    }
                code = channel.recv_exit_status()
                return {
                    "host": h.id,
                    "exitCode": code,
                    "stdout": _clip_bytes(bytes(out_chunks)),
                    "stderr": _clip_bytes(bytes(err_chunks)),
                    "cwd": target_dir,
                }
            finally:
                channel.close()

    def _list_dir_sync(self, h: SSHHost, remote_path: str) -> dict[str, Any]:
        with self._lease_client(h, timeout=15.0) as client:
            sftp = client.open_sftp()
            try:
                path = (remote_path or "").strip() or h.default_dir.strip() or "."
                attrs = sftp.listdir_attr(path)
                entries = []
                for a in sorted(attrs, key=lambda x: (not stat.S_ISDIR(x.st_mode or 0), x.filename.lower())):
                    is_dir = stat.S_ISDIR(a.st_mode or 0)
                    entries.append(
                        {
                            "name": a.filename,
                            "type": "dir" if is_dir else "file",
                            "size": int(a.st_size or 0),
                            "mode": oct((a.st_mode or 0) & 0o777),
                        }
                    )
                    if len(entries) >= 300:
                        break
                return {"host": h.id, "path": path, "count": len(entries), "entries": entries}
            finally:
                sftp.close()

    def _read_file_sync(self, h: SSHHost, remote_path: str, start_line: int, end_line: int) -> dict[str, Any]:
        with self._lease_client(h, timeout=15.0) as client:
            sftp = client.open_sftp()
            try:
                with sftp.open(remote_path, "rb") as rf:
                    raw = rf.read(MAX_REMOTE_READ_BYTES)
                text = raw.decode("utf-8", errors="replace")
                lines = text.splitlines()
                s = max(1, start_line)
                e = max(s, min(len(lines), end_line)) if lines else 0
                sliced = lines[s - 1 : e] if lines else []
                numbered = "\n".join(f"{s + i}: {ln}" for i, ln in enumerate(sliced))
                return {
                    "host": h.id,
                    "path": remote_path,
                    "totalLines": len(lines),
                    "startLine": s,
                    "endLine": e,
                    "content": numbered,
                }
            finally:
                sftp.close()

    def _write_file_sync(self, h: SSHHost, remote_path: str, content: str) -> dict[str, Any]:
        with self._lease_client(h, timeout=15.0) as client:
            sftp = client.open_sftp()
            try:
                data = content.encode("utf-8")
                with sftp.open(remote_path, "wb") as wf:
                    wf.write(data)
                return {"ok": True, "host": h.id, "path": remote_path, "bytes": len(data)}
            finally:
                sftp.close()

    def _transfer_sync(self, h: SSHHost, direction: str, local_path: Path, remote_path: str) -> dict[str, Any]:
        with self._lease_client(h, timeout=15.0) as client:
            sftp = client.open_sftp()
            try:
                if direction == "upload":
                    if not local_path.exists() or not local_path.is_file():
                        raise FileNotFoundError(f"本地文件不存在：{local_path}")
                    sftp.put(str(local_path), remote_path)
                    size = local_path.stat().st_size
                elif direction == "download":
                    local_path.parent.mkdir(parents=True, exist_ok=True)
                    sftp.get(remote_path, str(local_path))
                    size = local_path.stat().st_size
                else:
                    raise ValueError(f"Unsupported transfer direction: {direction}")
                return {
                    "ok": True,
                    "host": h.id,
                    "direction": direction,
                    "localPath": str(local_path),
                    "remotePath": remote_path,
                    "bytes": size,
                }
            finally:
                sftp.close()

    def prompt_index(self) -> str:
        active = self.list_enabled()
        if not active:
            return ""
        lines = ["已配置的 SSH 远程服务器（绝不含凭据，需要远程操作时调用 ssh_* 工具）："]
        for h in active:
            extra = []
            if h.default_dir:
                extra.append(f"默认目录 {h.default_dir}")
            if h.notes:
                extra.append(h.notes)
            suffix = f"（{'，'.join(extra)}）" if extra else ""
            lines.append(f"- {h.id}: {h.name} — {h.username}@{h.host}:{h.port}{suffix}")
        return "\n".join(lines)


def build_ssh_tools(mgr: SSHManager) -> list[ToolDef]:
    async def _ssh_list_hosts(args: dict[str, Any], ctx: ToolContext) -> str:
        items = [h.to_public() for h in mgr.list_enabled()]
        return json.dumps({"count": len(items), "hosts": items}, ensure_ascii=False)

    def _classify_exec(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
        hid = str(args.get("host_id") or "").strip()
        cmd = str(args.get("command") or "").strip()
        if not hid or not cmd:
            raise ValueError("host_id and command are required")
        h = mgr._require_enabled(hid)
        level = classify_ssh_exec_risk(cmd)
        title = f"高危 SSH 命令 [{h.name}]" if level == "high" else f"远程执行 SSH 命令 [{h.name}]"
        return RiskAssessment(level=level, title=title, summary=f"{h.username}@{h.host}:{h.port}\n$ {cmd}")

    async def _ssh_exec(args: dict[str, Any], ctx: ToolContext) -> str:
        h = mgr._require_enabled(str(args.get("host_id") or "").strip())
        cmd = str(args.get("command") or "").strip()
        timeout = max(5, min(180, int(args.get("timeout") or 60)))
        cwd = str(args.get("cwd") or "").strip() or None
        res = await asyncio.to_thread(mgr._exec_sync, h, cmd, cwd, timeout)
        return json.dumps(res, ensure_ascii=False)

    async def _ssh_list_dir(args: dict[str, Any], ctx: ToolContext) -> str:
        h = mgr._require_enabled(str(args.get("host_id") or "").strip())
        path = str(args.get("path") or "").strip()
        res = await asyncio.to_thread(mgr._list_dir_sync, h, path)
        return json.dumps(res, ensure_ascii=False)

    async def _ssh_read_file(args: dict[str, Any], ctx: ToolContext) -> str:
        h = mgr._require_enabled(str(args.get("host_id") or "").strip())
        path = str(args.get("path") or "").strip()
        if not path:
            raise ValueError("path is required")
        start = max(1, int(args.get("start_line") or 1))
        end = int(args.get("end_line") or (start + 299))
        res = await asyncio.to_thread(mgr._read_file_sync, h, path, start, end)
        return json.dumps(res, ensure_ascii=False)

    def _classify_write(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
        h = mgr._require_enabled(str(args.get("host_id") or "").strip())
        path = str(args.get("path") or "").strip()
        content = str(args.get("content") or "")
        if not path:
            raise ValueError("path is required")
        return RiskAssessment(
            level="medium",
            title=f"写入远程文件 [{h.name}]",
            summary=f"{h.username}@{h.host}:{h.port} -> {path}（{len(content)} 字符）",
        )

    async def _ssh_write_file(args: dict[str, Any], ctx: ToolContext) -> str:
        h = mgr._require_enabled(str(args.get("host_id") or "").strip())
        path = str(args.get("path") or "").strip()
        content = str(args.get("content") or "")
        res = await asyncio.to_thread(mgr._write_file_sync, h, path, content)
        return json.dumps(res, ensure_ascii=False)

    def _classify_transfer(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
        h = mgr._require_enabled(str(args.get("host_id") or "").strip())
        direction = str(args.get("direction") or "").strip().lower()
        if direction not in ("upload", "download"):
            raise ValueError("direction must be 'upload' or 'download'")
        local_p = resolve_authorized_path(str(args.get("local_path") or ""), ctx.agent_cfg.workdirs)
        remote_p = str(args.get("remote_path") or "").strip()
        if not remote_p:
            raise ValueError("remote_path is required")
        label = "上传文件至远程" if direction == "upload" else "从远程下载文件"
        return RiskAssessment(
            level="medium",
            title=f"{label} [{h.name}]",
            summary=f"本地：{local_p}\n远程：{h.username}@{h.host}:{remote_p}",
        )

    async def _ssh_transfer(args: dict[str, Any], ctx: ToolContext) -> str:
        h = mgr._require_enabled(str(args.get("host_id") or "").strip())
        direction = str(args.get("direction") or "").strip().lower()
        local_p = resolve_authorized_path(str(args.get("local_path") or ""), ctx.agent_cfg.workdirs)
        remote_p = str(args.get("remote_path") or "").strip()
        res = await asyncio.to_thread(mgr._transfer_sync, h, direction, local_p, remote_p)
        return json.dumps(res, ensure_ascii=False)

    return [
        ToolDef(
            name="ssh_list_hosts",
            description="List all enabled SSH server profiles (never exposes credentials).",
            parameters={"type": "object", "properties": {}},
            classify_risk=always_auto,
            handler=_ssh_list_hosts,
            source="ssh",
        ),
        ToolDef(
            name="ssh_exec",
            description="Execute a shell command on a configured remote SSH server (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "host_id": {"type": "string", "description": "SSH host profile ID."},
                    "command": {"type": "string", "description": "Shell command to run remotely."},
                    "cwd": {"type": "string", "description": "Optional remote working directory."},
                    "timeout": {"type": "integer", "description": "Timeout in seconds (5-180, default 60)."},
                },
                "required": ["host_id", "command"],
            },
            classify_risk=_classify_exec,
            handler=_ssh_exec,
            source="ssh",
        ),
        ToolDef(
            name="ssh_list_dir",
            description="List entries in a remote directory over SFTP.",
            parameters={
                "type": "object",
                "properties": {
                    "host_id": {"type": "string", "description": "SSH host profile ID."},
                    "path": {"type": "string", "description": "Remote directory path (defaults to host defaultDir or '.')."},
                },
                "required": ["host_id"],
            },
            classify_risk=always_auto,
            handler=_ssh_list_dir,
            source="ssh",
        ),
        ToolDef(
            name="ssh_read_file",
            description="Read a remote UTF-8 text/log/config file over SFTP with optional line range.",
            parameters={
                "type": "object",
                "properties": {
                    "host_id": {"type": "string", "description": "SSH host profile ID."},
                    "path": {"type": "string", "description": "Remote file path."},
                    "start_line": {"type": "integer", "description": "1-based start line (default 1)."},
                    "end_line": {"type": "integer", "description": "1-based end line (default start_line + 299)."},
                },
                "required": ["host_id", "path"],
            },
            classify_risk=always_auto,
            handler=_ssh_read_file,
            source="ssh",
        ),
        ToolDef(
            name="ssh_write_file",
            description="Write UTF-8 text content to a remote file over SFTP (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "host_id": {"type": "string", "description": "SSH host profile ID."},
                    "path": {"type": "string", "description": "Remote file path."},
                    "content": {"type": "string", "description": "File content to write."},
                },
                "required": ["host_id", "path", "content"],
            },
            classify_risk=_classify_write,
            handler=_ssh_write_file,
            source="ssh",
        ),
        ToolDef(
            name="ssh_transfer",
            description="Upload or download a file via SFTP between an authorized local directory and a remote SSH host (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "host_id": {"type": "string", "description": "SSH host profile ID."},
                    "direction": {"type": "string", "enum": ["upload", "download"]},
                    "local_path": {"type": "string", "description": "Local path inside authorized directories."},
                    "remote_path": {"type": "string", "description": "Remote file path."},
                },
                "required": ["host_id", "direction", "local_path", "remote_path"],
            },
            classify_risk=_classify_transfer,
            handler=_ssh_transfer,
            source="ssh",
        ),
    ]
