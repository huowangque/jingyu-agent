"""FastAPI application server for OmniCore Agent (desktop & web modes)."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import mimetypes
import os
import re
import subprocess
import sys
import webbrowser
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse

from .agent import AgentRuntime
from .approval import ApprovalHub, FileRollbackManager, PauseHub
from .config import ConfigManager
from .discussion import DiscussionManager
from .extras import ExtrasService
from .jobs import JobManager
from .llm import LLMClient, LLMError
from .notify import send_os_notification
from .plugins import PluginManager
from .store import (
    MEMBER_ID_RE,
    ROOM_ID_RE,
    THREAD_ID_RE,
    VERSION,
    EditError,
    StaleError,
    Store,
    is_member_scope,
    make_secret,
    profile_key,
)
from .tools.browser_tool import BrowserManager
from .tools.codegraph import CodeGraphManager
from .tools.desktop_runtime import DesktopManager
from .tools.filesystem import _read_docx_markdown, _read_text_file, resolve_authorized_path, resolve_authorized_with_root
from .tools.mcp_manager import MCPManager
from .tools.rag import RAGManager
from .tools.skills import SkillManager
from .tools.ssh_manager import SSHManager
from .voice import HostMicRecorder, LiveVoiceSession, VoiceConfigManager, pcm16_to_wav


def _device_key(device_id: str) -> str:
    return hashlib.sha256(device_id.encode("utf-8")).hexdigest()[:24]


PREVIEW_KIND_BY_EXT: dict[str, str] = {
    ".html": "html",
    ".htm": "html",
    ".svg": "svg",
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".gif": "image",
    ".webp": "image",
    ".bmp": "image",
    ".ico": "image",
    ".pdf": "pdf",
    ".mp4": "video",
    ".webm": "video",
    ".mov": "video",
    ".mp3": "audio",
    ".wav": "audio",
    ".ogg": "audio",
    ".m4a": "audio",
    ".md": "markdown",
    ".markdown": "markdown",
    ".csv": "csv",
    ".tsv": "csv",
    ".json": "json",
    ".docx": "docx",
}

BINARY_PREVIEW_KINDS = frozenset({"image", "pdf", "video", "audio"})
BLOCKED_OPEN_EXTS = frozenset(
    {".exe", ".bat", ".cmd", ".ps1", ".vbs", ".msi", ".scr", ".com", ".sh", ".hta", ".reg"}
)
PREVIEW_MIME_OVERRIDES: dict[str, str] = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".svg": "image/svg+xml",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
}
VIEW_COOKIE_NAME = "oc_view_token"
VIEW_ROUTE_PREFIX = "/api/workspace/view/"


def _preview_kind_for(ext: str) -> str:
    return PREVIEW_KIND_BY_EXT.get(ext.lower(), "text")


def create_app(
    *,
    data_dir: Path | str,
    project_root: Path | str,
    mode: str = "server",
    token: str = "",
    no_auth: bool = False,
    on_hide_window: Any = None,
    on_notify: Any = None,
) -> FastAPI:
    project_root = Path(project_root).resolve()
    data_dir = Path(data_dir).resolve()
    dist_dir = project_root / "dist"

    store = Store(data_dir)
    config_mgr = ConfigManager(store, project_root)
    llm = LLMClient()
    approvals = ApprovalHub()
    pauses = PauseHub()
    rollbacks = FileRollbackManager()
    skills = SkillManager(data_dir, project_root)
    mcp = MCPManager(store, project_root)
    ssh = SSHManager(store)
    rag = RAGManager(store, config_mgr)
    browser = BrowserManager(store, config_mgr)
    desktop = DesktopManager(store, project_root)
    voice_cfg = VoiceConfigManager(store, config_mgr)
    host_mic = HostMicRecorder()
    codegraph = CodeGraphManager(data_dir, config_mgr)
    plugins = PluginManager(store, desktop, voice_cfg, codegraph=codegraph)
    runtime = AgentRuntime(
        store=store,
        config_mgr=config_mgr,
        llm=llm,
        approvals=approvals,
        skills=skills,
        mcp=mcp,
        ssh=ssh,
        rag=rag,
        browser=browser,
        desktop=desktop,
        codegraph=codegraph,
        plugins=plugins,
        voice_cfg=voice_cfg,
        pauses=pauses,
        rollbacks=rollbacks,
    )
    jobs = JobManager(store, runtime)
    discussions = DiscussionManager(store, runtime)
    extras = ExtrasService(store, project_root)

    if not no_auth and len(token) < 16:
        token = make_secret()
    preview_token = (
        ""
        if no_auth
        else hmac.new(token.encode("utf-8"), b"omnicore-workspace-preview-v1", hashlib.sha256).hexdigest()[:48]
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> Any:
        jobs.start_scheduler()
        try:
            yield
        finally:
            await jobs.stop_scheduler()
            await browser.close()
            host_mic.close()
            desktop.close()
            ssh.close()
            await runtime.close()
            rag.close()

    app = FastAPI(title="OmniCore Agent", version=VERSION, lifespan=lifespan)
    app.state.store = store
    app.state.config_mgr = config_mgr
    app.state.approvals = approvals
    app.state.pauses = pauses
    app.state.rollbacks = rollbacks
    app.state.runtime = runtime
    app.state.jobs = jobs
    app.state.discussions = discussions
    app.state.send_notification = lambda title, body, silent=False: send_os_notification(
        title,
        body,
        silent=silent,
        icon_path=project_root / "build" / "icon.png",
        on_tray_notify=on_notify,
    )
    app.state.skills = skills
    app.state.mcp = mcp
    app.state.ssh = ssh
    app.state.rag = rag
    app.state.browser = browser
    app.state.desktop = desktop
    app.state.voice_cfg = voice_cfg
    app.state.host_mic = host_mic
    app.state.codegraph = codegraph
    app.state.plugins = plugins
    app.state.token = token
    app.state.preview_token = preview_token
    app.state.no_auth = no_auth
    app.state.update_http_transport = None
    app.state.skill_http_transport = None

    def build_status() -> dict[str, Any]:
        prov, model = config_mgr.resolve_llm()
        ready = bool(prov and prov.is_ready() and model)
        key_state = ("device" if mode == "desktop" else "server") if ready else "none"
        ctx_limit, ctx_source = config_mgr.resolve_context_window_info(prov, model) if (prov and model) else (128_000, "catalog")
        provider_contexts = {
            p["id"]: {
                "kind": p.get("kind") or "openai_compat",
                "contextWindow": int(p.get("contextWindow") or 0),
                "modelContextWindows": dict(p.get("modelContextWindows") or {}),
            }
            for p in config_mgr.list_providers(include_keys=False).get("providers", [])
            if p.get("id")
        }
        return {
            "deviceId": _device_key(store.get_device_id()),
            "mode": mode,
            "version": VERSION,
            "managed": False,
            "key": key_state,
            "hotkey": mode == "desktop",
            "sync": {"busy": False},
            "activeProvider": prov.id if prov else "",
            "activeModel": model if model else "",
            "activeContextLimit": ctx_limit,
            "activeContextSource": ctx_source,
            "providerContexts": provider_contexts,
            "framework": "langgraph",
            "previewToken": preview_token,
            "activeTaskThreads": discussions.list_active_task_threads(),
        }

    def err(status: int, message: str) -> JSONResponse:
        return JSONResponse(status_code=status, content={"error": message})

    def _authorized(request: Request) -> bool:
        if no_auth:
            return True
        want = f"Bearer {token}".encode("utf-8")
        got = request.headers.get("authorization", "").encode("utf-8")
        return hmac.compare_digest(got, want)

    def _authorized_preview(request: Request) -> tuple[bool, bool]:
        """Authorize scoped read-only preview requests via header, derived preview token, or scoped cookie."""
        if no_auth:
            return True, False
        if _authorized(request):
            return True, False
        pt_bytes = preview_token.encode("utf-8")
        tk_bytes = token.encode("utf-8")
        q_tok = request.query_params.get("token", "")
        if q_tok:
            qb = q_tok.encode("utf-8")
            if (preview_token and hmac.compare_digest(qb, pt_bytes)) or hmac.compare_digest(qb, tk_bytes):
                return True, True
        c_tok = request.cookies.get(VIEW_COOKIE_NAME, "")
        if c_tok:
            cb = c_tok.encode("utf-8")
            if (preview_token and hmac.compare_digest(cb, pt_bytes)) or hmac.compare_digest(cb, tk_bytes):
                return True, False
        return False, False

    @app.middleware("http")
    async def security_and_auth(request: Request, call_next: Any) -> Response:
        path = request.url.path
        set_view_cookie = False
        if path.startswith("/api/") and path != "/api/bootstrap":
            if request.headers.get("sec-fetch-site") == "cross-site":
                return err(403, "拒绝跨站请求")
            if path.startswith(VIEW_ROUTE_PREFIX) and request.method in ("GET", "HEAD"):
                ok, set_view_cookie = _authorized_preview(request)
                if not ok:
                    return err(401, "请输入有效的访问令牌登录")
            elif not _authorized(request):
                return err(401, "请输入有效的访问令牌登录")
        response: Response = await call_next(request)
        if set_view_cookie and not no_auth and preview_token:
            response.set_cookie(
                key=VIEW_COOKIE_NAME,
                value=preview_token,
                path="/api/workspace/view",
                httponly=True,
                samesite="strict",
            )
        if path.startswith("/assets/") and request.method in ("GET", "HEAD") and response.status_code == 200:
            response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        else:
            response.headers.setdefault("Cache-Control", "no-store")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response

    @app.get("/api/workspace/view/{workdir_idx:int}/{rel_path:path}")
    async def view_workspace_file(workdir_idx: int, rel_path: str) -> Response:
        workdirs = config_mgr.get_agent_config().workdirs
        if workdir_idx < 0 or workdir_idx >= len(workdirs):
            return err(403, "未授权的工作目录索引")
        root = Path(workdirs[workdir_idx]).expanduser().resolve()
        try:
            target = (root / rel_path).resolve()
            target.relative_to(root)
        except (ValueError, OSError):
            return err(403, "禁止访问工作目录之外的文件")
        if not target.exists() or not target.is_file():
            return err(404, f"文件不存在：{target.name}")
        ext = target.suffix.lower()
        mime = PREVIEW_MIME_OVERRIDES.get(ext) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        headers = {"Content-Disposition": "inline"}
        if ext in (".html", ".htm", ".svg"):
            # Isolate active HTML/SVG previews into an opaque origin even when opened in a new tab.
            headers["Content-Security-Policy"] = (
                "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-pointer-lock"
            )
        return FileResponse(str(target), media_type=mime, headers=headers)

    @app.get("/healthz")
    async def healthz() -> dict[str, Any]:
        return {"ok": True, "version": VERSION, "name": "OmniCore Agent", "framework": "langgraph"}

    @app.get("/api/bootstrap")
    async def bootstrap() -> dict[str, Any]:
        return {"mode": mode, "version": VERSION, "noAuth": no_auth}

    def _parse_semver(raw: str) -> tuple[int, ...]:
        nums = [int(x) for x in re.findall(r"\d+", str(raw or ""))[:4]]
        return tuple(nums) if nums else (0,)

    def _parse_github_repo(remote_url: str) -> str:
        m = re.search(r"github\.com[:/]([^/\s]+/[^/\s]+?)(?:\.git)?$", str(remote_url or "").strip())
        return m.group(1) if m else "huowangque/jingyu-agent"

    def _run_git(args: list[str]) -> str:
        try:
            res = subprocess.run(
                ["git", *args],
                cwd=str(project_root),
                capture_output=True,
                text=True,
                timeout=3.0,
                encoding="utf-8",
                errors="replace",
            )
            return res.stdout.strip() if res.returncode == 0 else ""
        except Exception:
            return ""

    def _git_is_ancestor(ancestor: str, head: str = "HEAD") -> bool:
        if not ancestor:
            return False
        try:
            res = subprocess.run(
                ["git", "merge-base", "--is-ancestor", ancestor, head],
                cwd=str(project_root),
                capture_output=True,
                timeout=3.0,
            )
            return res.returncode == 0
        except Exception:
            return False

    def _collect_git_info() -> tuple[str, str, str, str]:
        return (
            _run_git(["rev-parse", "--abbrev-ref", "HEAD"]) or "main",
            _run_git(["rev-parse", "HEAD"]),
            _run_git(["log", "-1", "--format=%cs"]),
            _run_git(["remote", "get-url", "origin"]),
        )

    @app.get("/api/system/update-check")
    async def system_update_check() -> JSONResponse:
        branch, local_full, local_date, remote_url = await asyncio.to_thread(_collect_git_info)
        local_short = local_full[:7] if local_full else ""
        repo = _parse_github_repo(remote_url)
        repo_web_url = f"https://github.com/{repo}"
        base_info: dict[str, Any] = {
            "currentVersion": VERSION,
            "branch": branch,
            "localCommit": local_short,
            "localDate": local_date,
            "repo": repo,
            "repoUrl": repo_web_url,
            "isGitRepo": bool(local_full),
        }
        headers = {
            "User-Agent": f"OmniCore-Agent/{VERSION}",
            "Accept": "application/vnd.github+json",
        }
        transport = getattr(app.state, "update_http_transport", None)
        try:
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(8.0, connect=5.0),
                follow_redirects=True,
                transport=transport,
            ) as client:
                rel = await client.get(f"https://api.github.com/repos/{repo}/releases/latest", headers=headers)
                if rel.status_code == 200:
                    data = rel.json()
                    tag = str(data.get("tag_name") or "").strip()
                    latest_ver = tag.lstrip("vV") or VERSION
                    has_update = _parse_semver(latest_ver) > _parse_semver(VERSION)
                    body = str(data.get("body") or "").strip()
                    return JSONResponse(
                        {
                            **base_info,
                            "ok": True,
                            "source": "release",
                            "status": "update_available" if has_update else "up_to_date",
                            "hasUpdate": has_update,
                            "latestVersion": latest_ver,
                            "releaseName": str(data.get("name") or tag or latest_ver),
                            "releaseNotes": body[:320],
                            "publishedAt": str(data.get("published_at") or "")[:10],
                            "releaseUrl": str(data.get("html_url") or repo_web_url),
                            "message": f"发现新版本 v{latest_ver}" if has_update else f"当前已是最新版本 (v{VERSION})",
                        }
                    )
                if rel.status_code == 404:
                    cm = await client.get(
                        f"https://api.github.com/repos/{repo}/commits/{quote(branch, safe='')}",
                        headers=headers,
                    )
                    if cm.status_code == 200:
                        cdata = cm.json()
                        remote_sha = str(cdata.get("sha") or "")
                        remote_short = remote_sha[:7]
                        commit_meta = cdata.get("commit") if isinstance(cdata.get("commit"), dict) else {}
                        remote_msg = str(commit_meta.get("message") or "").splitlines()[0][:140]
                        committer = commit_meta.get("committer") if isinstance(commit_meta.get("committer"), dict) else {}
                        remote_date = str(committer.get("date") or "")[:10]
                        html_url = str(cdata.get("html_url") or repo_web_url)
                        if local_full and remote_sha == local_full:
                            st, has_up, msg = "up_to_date", False, "当前已是最新提交"
                        elif local_full and await asyncio.to_thread(_git_is_ancestor, remote_sha, "HEAD"):
                            st, has_up, msg = "ahead", False, "本地包含最新提交（领先远程分支）"
                        elif remote_sha:
                            st, has_up, msg = "update_available", True, f"远程仓库有新提交 ({remote_short})"
                        else:
                            st, has_up, msg = "up_to_date", False, f"当前版本 v{VERSION}"
                        return JSONResponse(
                            {
                                **base_info,
                                "ok": True,
                                "source": "commit",
                                "status": st,
                                "hasUpdate": has_up,
                                "latestVersion": VERSION,
                                "remoteCommit": remote_short,
                                "remoteDate": remote_date,
                                "releaseNotes": remote_msg,
                                "releaseUrl": html_url,
                                "message": msg,
                            }
                        )
                    return JSONResponse(
                        {
                            **base_info,
                            "ok": False,
                            "status": "error",
                            "hasUpdate": False,
                            "error": f"远端检查返回状态 {cm.status_code}，请稍后再试",
                        }
                    )
                if rel.status_code == 403:
                    return JSONResponse(
                        {
                            **base_info,
                            "ok": False,
                            "status": "error",
                            "hasUpdate": False,
                            "error": "GitHub API 访问频次受限，请稍后再试",
                        }
                    )
                return JSONResponse(
                    {
                        **base_info,
                        "ok": False,
                        "status": "error",
                        "hasUpdate": False,
                        "error": f"检查更新失败 (HTTP {rel.status_code})",
                    }
                )
        except Exception as exc:
            return JSONResponse(
                {
                    **base_info,
                    "ok": False,
                    "status": "error",
                    "hasUpdate": False,
                    "error": f"无法连接更新源，请检查网络或代理（{type(exc).__name__}）",
                }
            )

    @app.get("/api/state")
    async def get_state(after: int = 0) -> JSONResponse:
        try:
            delta = store.changes(after)
            return JSONResponse({"status": build_status(), "delta": delta})
        except Exception as exc:
            return err(500, f"读取状态失败：{exc}")

    @app.post("/api/state")
    async def post_state(request: Request) -> JSONResponse:
        try:
            body = await request.json()
            edits = body.get("edits") or []
            done = store.commit(edits)
            return JSONResponse({"items": done})
        except StaleError as exc:
            return err(409, str(exc))
        except EditError as exc:
            return err(400, str(exc))
        except Exception as exc:
            return err(400, f"保存失败：{exc}")

    @app.post("/api/key")
    async def manage_key(request: Request) -> JSONResponse:
        try:
            body = await request.json()
            if body.get("clear"):
                pid = str(body.get("provider") or config_mgr.list_providers().get("activeProviderId") or "openai")
                config_mgr.remove_provider(pid)
                return JSONResponse(build_status())
            pid = str(body.get("provider") or "deepseek").strip() or "deepseek"
            api_key = str(body.get("apiKey") or body.get("key") or "").strip()
            base_url = str(body.get("baseUrl") or "").strip()
            model = str(body.get("model") or body.get("defaultModel") or "").strip()
            kind = str(body.get("kind") or "").strip()
            temp_payload: dict[str, Any] = {"id": pid, "apiKey": api_key}
            if base_url:
                temp_payload["baseUrl"] = base_url
            if model:
                temp_payload["defaultModel"] = model
                temp_payload["models"] = [model]
            if kind:
                temp_payload["kind"] = kind
            if body.get("name"):
                temp_payload["name"] = str(body["name"])

            from .config import PRESET_MAP, ProviderConfig

            preset = PRESET_MAP.get(pid)
            existing = config_mgr.get_provider(pid)
            test_cfg = ProviderConfig(
                id=pid,
                name=str(temp_payload.get("name") or (existing.name if existing else "") or (preset["name"] if preset else pid)),
                kind=str(kind or (existing.kind if existing else "") or (preset["kind"] if preset else "openai_compat")),
                base_url=str(base_url or (existing.base_url if existing else "") or (preset["baseUrl"] if preset else "")).rstrip("/"),
                api_key=api_key or (existing.api_key if existing else ""),
                models=temp_payload.get("models") or (existing.models if existing else list(preset["models"] if preset else [])),
                default_model=model or (existing.default_model if existing else (preset["defaultModel"] if preset else "")),
            )
            if not body.get("skipTest"):
                res = await llm.test_provider(test_cfg, model)
                if not res.get("ok"):
                    return err(400, str(res.get("message") or "验证失败"))
                if res.get("models") and not temp_payload.get("models"):
                    temp_payload["models"] = res["models"]
                if res.get("contextWindows"):
                    temp_payload["modelContextWindows"] = res["contextWindows"]
            if body.get("persist", True):
                config_mgr.upsert_provider(temp_payload, activate=True)
            return JSONResponse(build_status())
        except Exception as exc:
            return err(400, f"配置模型失败：{exc}")

    @app.post("/api/chat")
    async def chat_stream(request: Request) -> StreamingResponse:
        payload = await request.json()
        session_key = (
            request.headers.get("x-llm-key")
            or request.headers.get("x-deepseek-key")
            or ""
        ).strip()
        scope = str(payload.get("scope") or "")
        chat_thread_id = str(payload.get("threadId") or "").strip()
        default_sid = f"{scope or 'default'}::{chat_thread_id}" if chat_thread_id else (scope or "default")
        session_id = str(payload.get("sessionId") or default_sid)
        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        cancelled = False

        async def emit(evt: dict[str, Any]) -> None:
            await queue.put(evt)

        async def runner() -> None:
            try:
                await runtime.run_chat_react(
                    payload,
                    session_id=session_id,
                    session_key=session_key,
                    emit=emit,
                    is_cancelled=lambda: cancelled,
                )
            except asyncio.CancelledError:
                pass
            except LLMError as exc:
                await queue.put({"error": str(exc)})
            except Exception as exc:
                await queue.put({"error": f"执行中断：{exc}"})
            finally:
                await queue.put(None)

        task = asyncio.create_task(runner())

        async def ndjson_gen() -> Any:
            nonlocal cancelled
            try:
                while True:
                    if await request.is_disconnected():
                        cancelled = True
                        task.cancel()
                        break
                    try:
                        evt = await asyncio.wait_for(queue.get(), timeout=0.5)
                    except asyncio.TimeoutError:
                        continue
                    if evt is None:
                        break
                    yield (json.dumps(evt, ensure_ascii=False) + "\n").encode("utf-8")
            finally:
                if not task.done():
                    cancelled = True
                    task.cancel()
                pauses.cancel_session(session_id)

        return StreamingResponse(ndjson_gen(), media_type="application/x-ndjson; charset=utf-8")

    @app.post("/api/agent/pause")
    async def request_pause(request: Request) -> JSONResponse:
        body = await request.json()
        sid = str(body.get("sessionId") or "").strip()
        reason = str(body.get("reason") or "用户主动暂停").strip()
        if not sid:
            return err(400, "缺少 sessionId")
        active = pauses.request_pause(sid, reason)
        return JSONResponse({"ok": True, "active": active})

    @app.post("/api/agent/pause/resume")
    async def resume_pause(request: Request) -> JSONResponse:
        try:
            body = await request.json()
            pid = str(body.get("id") or "").strip()
            decision = str(body.get("decision") or "").strip()
            feedback = str(body.get("feedback") or "")
            ok = pauses.resolve(pid, decision, feedback)
            if not ok:
                return err(404, "暂停请求已过期或已处理")
            return JSONResponse({"ok": True})
        except ValueError as exc:
            return err(400, str(exc))

    @app.post("/api/agent/approval")
    async def submit_approval(request: Request) -> JSONResponse:
        try:
            body = await request.json()
            aid = str(body.get("id") or "")
            decision = str(body.get("decision") or "")
            note = str(body.get("note") or "")
            ok = approvals.resolve(aid, decision, note)
            if not ok:
                return err(404, "审批请求已过期或已处理")
            return JSONResponse({"ok": True})
        except ValueError as exc:
            return err(400, str(exc))

    @app.post("/api/agent/command")
    async def agent_command(request: Request) -> JSONResponse:
        try:
            cmd = await request.json()
            action = str(cmd.get("action") or "")
            scope = str(cmd.get("scope") or "")
            session_key = (
                request.headers.get("x-llm-key")
                or request.headers.get("x-deepseek-key")
                or ""
            ).strip()

            # Multi-provider management
            if action == "providers":
                op = dict(cmd.get("providerOp") or {})
                kind = str(op.get("op") or "list")
                if kind == "list":
                    return JSONResponse(config_mgr.list_providers())
                if kind == "upsert":
                    res = config_mgr.upsert_provider(op.get("provider") or {}, activate=bool(op.get("activate", True)))
                    return JSONResponse(res)
                if kind == "remove":
                    return JSONResponse(config_mgr.remove_provider(str(op.get("id") or "")))
                if kind == "activate":
                    return JSONResponse(config_mgr.set_active(str(op.get("id") or ""), str(op.get("model") or "")))
                if kind == "test":
                    from .config import ProviderConfig

                    raw_p = op.get("provider") or {}
                    existing = config_mgr.get_provider(str(raw_p.get("id") or ""))
                    if existing and not raw_p.get("apiKey"):
                        raw_p = {**raw_p, "apiKey": existing.api_key}
                    cfg = ProviderConfig.from_dict(raw_p)
                    return JSONResponse(await llm.test_provider(cfg, str(op.get("model") or cfg.default_model)))
                if kind == "detect_subscriptions":
                    from .subscription_cli import detect_all_subscriptions, resolve_cli_engine

                    saved = config_mgr.list_providers().get("providers") or []
                    cmd_map: dict[str, str] = {}
                    for item in saved:
                        if item.get("kind") == "cli_subscription" and item.get("cliCommand"):
                            from .config import ProviderConfig

                            eng = resolve_cli_engine(ProviderConfig.from_dict(item))
                            cmd_map[eng] = str(item.get("cliCommand") or "")
                    return JSONResponse({"subscriptions": await detect_all_subscriptions(cmd_map)})
                if kind == "launch_login":
                    from .subscription_cli import launch_official_login, resolve_cli_engine
                    from .config import ProviderConfig

                    raw_id = str(op.get("id") or "")
                    existing = config_mgr.get_provider(raw_id)
                    eng = str(op.get("cliEngine") or "").strip().lower()
                    cmd_override = str(op.get("cliCommand") or (existing.cli_command if existing else "")).strip()
                    if not eng:
                        eng = resolve_cli_engine(
                            existing
                            if existing
                            else ProviderConfig.from_dict({"id": raw_id, "kind": "cli_subscription", "cliCommand": cmd_override})
                        )
                    return JSONResponse(launch_official_login(eng, cmd_override))
                return err(400, "未知的服务商操作")

            # Agent runtime config (workdirs, shell/python toggles, search engine)
            if action == "agent_config":
                op = dict(cmd.get("configOp") or {})
                if op.get("op") == "update":
                    cfg = config_mgr.update_agent_config(op.get("config") or {})
                else:
                    cfg = config_mgr.get_agent_config()
                return JSONResponse(cfg.to_dict(include_secret=False))

            # Custom SKILL.md management
            # Skills CRUD, toggle, templates, and installation
            if action == "skills":
                op = dict(cmd.get("skillOp") or {})
                kind = str(op.get("op") or "list")

                def _skills_payload(extra: dict[str, Any] | None = None) -> JSONResponse:
                    payload = {
                        "skills": [s.to_public(include_body=True) for s in skills.list_skills()],
                        "templates": skills.list_templates(),
                    }
                    if extra:
                        payload.update(extra)
                    return JSONResponse(payload)

                if kind == "list":
                    return _skills_payload()
                if kind == "get":
                    sk = skills.get_skill(str(op.get("id") or ""))
                    if not sk:
                        return err(404, "技能不存在")
                    return JSONResponse(sk.to_public(include_body=True))
                if kind == "save":
                    sk = skills.save_skill(
                        str(op.get("id") or ""),
                        str(op.get("name") or ""),
                        str(op.get("description") or ""),
                        str(op.get("body") or ""),
                        bool(op.get("enabled", True)),
                    )
                    return _skills_payload({"skill": sk.to_public(include_body=True)})
                if kind == "toggle":
                    sk = skills.toggle_skill(str(op.get("id") or ""), bool(op.get("enabled", True)))
                    return _skills_payload({"skill": sk.to_public(include_body=True)})
                if kind == "install":
                    mode_inst = str(op.get("mode") or "template")
                    if mode_inst == "template":
                        sk = skills.install_from_template(str(op.get("templateId") or op.get("id") or ""))
                    elif mode_inst == "raw":
                        sk = skills.install_from_raw(
                            str(op.get("raw") or ""),
                            skill_id=str(op.get("id") or ""),
                            filename=str(op.get("filename") or ""),
                        )
                    elif mode_inst == "zip":
                        sk = skills.install_from_zip_base64(
                            str(op.get("zipBase64") or ""),
                            skill_id=str(op.get("id") or ""),
                            filename=str(op.get("filename") or "skill.zip"),
                        )
                    elif mode_inst == "url":
                        sk = await skills.install_from_url(
                            str(op.get("url") or ""),
                            skill_id=str(op.get("id") or ""),
                            transport=getattr(app.state, "skill_http_transport", None),
                        )
                    else:
                        return err(400, "未知的技能安装方式")
                    return _skills_payload({"skill": sk.to_public(include_body=True)})
                if kind == "delete":
                    removed = skills.delete_skill(str(op.get("id") or ""))
                    return _skills_payload({"ok": True, "removed": removed})
                return err(400, "未知的技能操作")

            # Local hybrid RAG knowledge base management
            if action == "rag":
                op = dict(cmd.get("ragOp") or {})
                kind = str(op.get("op") or "status")
                if kind == "status":
                    return JSONResponse(rag.status())
                if kind == "config":
                    rag.update_config(op.get("config") or {})
                    return JSONResponse(rag.status())
                if kind == "index":
                    res = await rag.index_directory(op.get("directory"))
                    return JSONResponse({"result": res, "status": rag.status()})
                if kind == "search":
                    hits = await rag.search(
                        str(op.get("query") or ""),
                        top_k=int(op.get("topK") or 6),
                        path_filter=str(op.get("pathFilter") or ""),
                    )
                    return JSONResponse({"results": hits})
                if kind == "clear":
                    return JSONResponse(rag.clear_index())
                return err(400, "未知的知识库操作")

            if action == "scheduler":
                return JSONResponse(jobs.scheduler_status())

            if action == "checkpoints":
                explicit_tid = str(cmd.get("threadId") or "").strip()
                chat_tid = str(cmd.get("chatThreadId") or "").strip()
                if explicit_tid:
                    tid = explicit_tid
                elif chat_tid:
                    tid = f"{scope or 'default'}::{chat_tid}"
                else:
                    tid = scope or "default"
                limit = int(cmd.get("limit") or 20)
                history = await runtime.get_checkpoint_history(tid, limit=limit)
                return JSONResponse({"threadId": tid, "framework": "langgraph", "checkpoints": history})

            # SSH server management (DPAPI/AES-GCM encrypted credentials + TOFU known_hosts)
            if action == "ssh":
                op = dict(cmd.get("sshOp") or {})
                kind = str(op.get("op") or "list")
                if kind == "list":
                    return JSONResponse({"hosts": ssh.list_public()})
                if kind == "upsert":
                    hosts = ssh.upsert_host(op.get("host") or {})
                    return JSONResponse({"hosts": hosts})
                if kind == "remove":
                    hosts = ssh.remove_host(str(op.get("id") or ""))
                    return JSONResponse({"hosts": hosts})
                if kind == "toggle":
                    hosts = ssh.toggle_host(str(op.get("id") or ""), bool(op.get("enabled", True)))
                    return JSONResponse({"hosts": hosts})
                if kind == "test":
                    return JSONResponse(await ssh.test_host(op.get("host") or {}))
                if kind == "reset_host_key":
                    removed = ssh.reset_host_key(str(op.get("id") or ""))
                    return JSONResponse({"ok": True, "removed": removed})
                return err(400, "未知的 SSH 操作")

            # MCP connections (catalog + custom stdio/HTTP/SSE, zero mutual exclusion)
            if action == "mcp":
                conn = dict(cmd.get("connection") or {})
                op = str(conn.get("op") or "list")
                if op in ("catalog", "list"):
                    return JSONResponse(mcp.registry_snapshot())
                if op == "connect":
                    result = await mcp.connect_and_save(conn)
                    return JSONResponse(result)
                if op == "tools":
                    return JSONResponse({"tools": mcp.get_tools(str(conn.get("id") or ""))})
                if op == "access":
                    info = mcp.update_access(
                        str(conn.get("id") or ""),
                        chat=conn.get("chat"),
                        auto_read=conn.get("autoRead"),
                        active=conn.get("active"),
                    )
                    return JSONResponse({"connection": info})
                if op == "remove":
                    mcp.remove(str(conn.get("id") or ""))
                    return JSONResponse({"ok": True})
                if op == "call":
                    sid = str(conn.get("id") or "")
                    tname = str(conn.get("tool") or "")
                    targs = conn.get("args") or {}
                    out = await mcp.call_tool(sid, tname, targs)
                    return JSONResponse({"ok": True, "output": out})
                return err(400, "未知的 MCP 操作")

            if action == "browser":
                return JSONResponse(await browser.handle_panel_command(scope, cmd.get("browser") or {}))

            if action == "plugins":
                op = dict(cmd.get("pluginOp") or {})
                kind = str(op.get("op") or "list")
                if kind == "list":
                    return JSONResponse({"plugins": plugins.list_plugins()})
                if kind == "update":
                    pid = str(op.get("id") or "desktop-voice")
                    updated = plugins.update_plugin(pid, op.get("patch") or {})
                    return JSONResponse({"plugin": updated, "plugins": plugins.list_plugins()})
                return err(400, "未知的插件操作")

            if action == "codegraph":
                op = dict(cmd.get("codegraphOp") or {})
                kind = str(op.get("op") or "status")
                root = codegraph.resolve_root(op.get("path"))
                if kind == "status":
                    return JSONResponse(codegraph.status(root))
                if kind == "index":
                    res = await asyncio.to_thread(codegraph.sync_index, root, force=bool(op.get("force", True)))
                    return JSONResponse(res)
                if kind == "explore":
                    report = await asyncio.to_thread(codegraph.explore, root, str(op.get("query") or ""))
                    return JSONResponse({"ok": True, "report": report})
                return err(400, "未知的代码图谱操作")

            if action == "voice":
                import base64

                op = dict(cmd.get("voiceOp") or {})
                kind = str(op.get("op") or "status")
                if kind == "status":
                    return JSONResponse(voice_cfg.get_config())
                if kind == "config":
                    return JSONResponse(voice_cfg.update_config(op.get("config") or {}))
                if kind == "transcribe":
                    wav_b64 = str(op.get("wavBase64") or "")
                    pcm_b64 = str(op.get("pcmBase64") or "")
                    if wav_b64:
                        wav_bytes = base64.b64decode(wav_b64)
                    elif pcm_b64:
                        rate = int(op.get("sampleRate") or 16000)
                        wav_bytes = pcm16_to_wav(base64.b64decode(pcm_b64), rate=rate)
                    else:
                        return err(400, "缺少音频数据")
                    res = await voice_cfg.transcribe_wav(
                        wav_bytes,
                        transport=getattr(app.state, "stt_transport", None),
                        sapi_runner=getattr(app.state, "sapi_runner", None),
                    )
                    return JSONResponse(res)
                if kind == "record_start":
                    rate = int(op.get("sampleRate") or 16000)
                    getattr(app.state, "host_mic", host_mic).start_recording(rate=rate)
                    return JSONResponse({"ok": True, "source": "host_mic", "sampleRate": rate})
                if kind == "record_stop":
                    wav_bytes = getattr(app.state, "host_mic", host_mic).stop_recording()
                    if not wav_bytes:
                        return JSONResponse({"ok": True, "text": "", "engine": "none"})
                    res = await voice_cfg.transcribe_wav(
                        wav_bytes,
                        transport=getattr(app.state, "stt_transport", None),
                        sapi_runner=getattr(app.state, "sapi_runner", None),
                    )
                    return JSONResponse(res)
                return err(400, "未知的语音操作")

            if action == "desktop":
                op = dict(cmd.get("desktopOp") or {})
                kind = str(op.get("op") or "status")
                if kind == "status":
                    return JSONResponse(desktop.status())
                if kind == "config":
                    return JSONResponse(desktop.update_config(op.get("config") or {}))
                if kind in ("observe", "test"):
                    obs = await asyncio.to_thread(
                        desktop.observe,
                        include_controls=op.get("includeControls"),
                        include_image=bool(op.get("includeImage", True)),
                        task_hint=str(op.get("taskHint") or ""),
                    )
                    img_preview = obs.pop("_image_data_url", "")
                    if op.get("returnPreview"):
                        obs["previewDataUrl"] = img_preview
                    elif img_preview:
                        obs["hasImage"] = True
                    return JSONResponse(obs)
                if kind == "command":
                    local_res = await desktop.try_local_command(str(op.get("text") or ""))
                    if local_res is None:
                        return JSONResponse({"handled": False, "message": "未匹配内置直达指令"})
                    return JSONResponse(local_res)
                if kind == "memory_list":
                    return JSONResponse({"entries": desktop.memory.list_entries()})
                if kind == "memory_clear":
                    desktop.memory.clear()
                    return JSONResponse({"ok": True, "entries": []})
                if kind == "numbers_show":
                    return JSONResponse(await asyncio.to_thread(desktop.show_numbers))
                if kind == "numbers_hide":
                    desktop.hide_numbers()
                    return JSONResponse({"ok": True})
                if kind == "cancel":
                    desktop.request_cancel()
                    return JSONResponse({"ok": True})
                return err(400, "未知的桌面操控指令")

            if action == "browser-live":
                panel_raw = cmd.get("panel")

                async def live_stream():
                    if panel_raw is None:
                        return
                    try:
                        slot = int(panel_raw)
                    except (TypeError, ValueError):
                        return
                    last_digest = ""
                    for _ in range(24):
                        if await request.is_disconnected():
                            break
                        captured = await browser.capture_panel_frame(scope, slot)
                        if captured is not None:
                            digest, frame = captured
                            if digest != last_digest:
                                last_digest = digest
                                yield json.dumps(frame, ensure_ascii=False) + "\n"
                        await asyncio.sleep(1.2)

                return StreamingResponse(live_stream(), media_type="application/x-ndjson")

            if action == "thread-live-stream":
                return StreamingResponse(
                    discussions.stream_task_thread(str(cmd.get("threadId") or "")),
                    media_type="application/x-ndjson",
                )

            if cmd.get("discussion"):
                if action == "discussion-stream":
                    disc = dict(cmd["discussion"] or {})
                    return StreamingResponse(
                        discussions.stream_round(
                            str(disc.get("group") or ""),
                            str(disc.get("round") or ""),
                        ),
                        media_type="application/x-ndjson",
                    )
                return JSONResponse(
                    await discussions.handle(
                        action,
                        cmd["discussion"],
                        session_key=request.headers.get("X-LLM-Key", ""),
                    )
                )

            if action == "archive_delete":
                op = dict(cmd.get("archiveOp") or {})
                target = str(op.get("target") or "")
                try:
                    if target == "thread":
                        target_scope = str(op.get("scope") or "")
                        tid = str(op.get("threadId") or "").strip()
                        if not is_member_scope(target_scope) or not THREAD_ID_RE.match(tid):
                            return err(400, "无效的会话标识")
                        rec = store.get_record(tid)
                        if (
                            not rec
                            or rec["kind"] != "thread"
                            or (rec.get("scope") or "") != target_scope
                            or not isinstance(rec.get("data"), dict)
                        ):
                            return err(404, "会话不存在或已删除")
                        if rec["data"].get("status") != "archived":
                            return err(400, "请先归档该会话后再彻底删除")
                        turns = [
                            t
                            for t in store.list_by_kind("turn", scope=target_scope)
                            if str((t.get("data") or {}).get("threadId") or "") == tid
                        ]
                        done = store.tombstone_records([rec, *turns])
                        cp_del = await runtime.delete_thread_checkpoints(
                            f"{target_scope or 'default'}::{tid}",
                            include_children=False,
                        )
                        return JSONResponse(
                            {
                                "ok": True,
                                "items": done,
                                "deletedCount": len(done),
                                "checkpointsDeleted": cp_del,
                            }
                        )
                    if target == "assistant":
                        target_scope = str(op.get("scope") or "").strip()
                        if not target_scope or not MEMBER_ID_RE.match(target_scope):
                            return err(400, "默认主助理不可删除")
                        prof = store.get_record(profile_key(target_scope))
                        if not prof or not isinstance(prof.get("data"), dict):
                            return err(404, "助理不存在或已删除")
                        if not prof["data"].get("archived"):
                            return err(400, "请先归档该助理后再彻底删除")
                        for g in store.list_by_kind("group"):
                            gd = g.get("data") or {}
                            if not gd.get("archived") and target_scope in (gd.get("members") or []):
                                return err(400, "该助理仍在活跃讨论群中，请先移出群聊或归档该群")
                        targets = store.list_by_scope(target_scope)
                        done = store.tombstone_records(targets)
                        purged = jobs.purge_scope(target_scope)
                        cp_del = await runtime.delete_thread_checkpoints(
                            target_scope,
                            include_children=True,
                        )
                        return JSONResponse(
                            {
                                "ok": True,
                                "items": done,
                                "deletedCount": len(done),
                                "jobsDeleted": purged["jobs"],
                                "routinesDeleted": purged["routines"],
                                "checkpointsDeleted": cp_del,
                            }
                        )
                    if target == "group":
                        gid = str(op.get("groupId") or op.get("scope") or "").strip()
                        if not gid or not ROOM_ID_RE.match(gid):
                            return err(400, "无效的群聊标识")
                        grec = store.get_record(gid)
                        if (
                            not grec
                            or grec["kind"] != "group"
                            or (grec.get("scope") or "") != gid
                            or not isinstance(grec.get("data"), dict)
                        ):
                            return err(404, "群聊不存在或已删除")
                        if not grec["data"].get("archived"):
                            return err(400, "请先归档该群聊后再彻底删除")
                        if discussions.has_active_group(gid):
                            return err(409, "该群聊仍有进行中的讨论或任务，请先停止后再彻底删除")
                        targets = store.list_by_scope(gid)
                        done = store.tombstone_records(targets)
                        return JSONResponse(
                            {
                                "ok": True,
                                "items": done,
                                "deletedCount": len(done),
                                "roundsDeleted": sum(1 for r in targets if r.get("kind") == "round"),
                            }
                        )
                    return err(400, "不支持的归档删除目标")
                except StaleError as exc:
                    return err(409, str(exc))

            if action == "workspace_file":
                raw_path = str((cmd.get("fileOp") or {}).get("path") or cmd.get("path") or "").strip()
                target, wd_idx, rel_posix = resolve_authorized_with_root(
                    raw_path, config_mgr.get_agent_config().workdirs
                )
                if not target.exists() or not target.is_file():
                    return err(404, f"文件不存在：{target.name}")
                ext = target.suffix.lower()
                preview_kind = _preview_kind_for(ext)
                preview_url = f"/api/workspace/view/{wd_idx}/{quote(rel_posix, safe='/')}"
                st = target.stat()
                if preview_kind in BINARY_PREVIEW_KINDS:
                    return JSONResponse(
                        {
                            "ok": True,
                            "path": str(target),
                            "name": target.name,
                            "ext": ext,
                            "size": st.st_size,
                            "lines": 0,
                            "modifiedAt": int(st.st_mtime * 1000),
                            "content": "",
                            "truncated": False,
                            "isBinary": True,
                            "previewUrl": preview_url,
                            "previewKind": preview_kind,
                        }
                    )
                if ext == ".docx":
                    text = await asyncio.to_thread(_read_docx_markdown, target)
                else:
                    text = await asyncio.to_thread(_read_text_file, target)
                limit = 300_000
                truncated = len(text) > limit
                return JSONResponse(
                    {
                        "ok": True,
                        "path": str(target),
                        "name": target.name,
                        "ext": ext,
                        "size": st.st_size,
                        "lines": len(text.splitlines()),
                        "modifiedAt": int(st.st_mtime * 1000),
                        "content": text[:limit],
                        "truncated": truncated,
                        "isBinary": False,
                        "previewUrl": preview_url,
                        "previewKind": preview_kind,
                    }
                )

            if action == "open_file":
                raw_path = str((cmd.get("fileOp") or {}).get("path") or cmd.get("path") or "").strip()
                target = resolve_authorized_path(raw_path, config_mgr.get_agent_config().workdirs)
                if not target.exists() or not target.is_file():
                    return err(404, f"文件不存在：{target.name}")
                if target.suffix.lower() in BLOCKED_OPEN_EXTS:
                    return err(403, f"出于安全考虑，禁止直接运行可执行脚本：{target.name}")
                if sys.platform == "win32":
                    os.startfile(str(target))  # type: ignore[attr-defined]
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", str(target)])
                else:
                    subprocess.Popen(["xdg-open", str(target)])
                return JSONResponse({"ok": True})

            if action == "reveal_file":
                raw_path = str((cmd.get("fileOp") or {}).get("path") or cmd.get("path") or "").strip()
                target = resolve_authorized_path(raw_path, config_mgr.get_agent_config().workdirs)
                if sys.platform == "win32":
                    if target.exists():
                        subprocess.Popen(["explorer", "/select,", str(target)])
                    elif target.parent.exists():
                        os.startfile(str(target.parent))  # type: ignore[attr-defined]
                    else:
                        return err(404, f"目录不存在：{target.parent}")
                elif sys.platform == "darwin":
                    subprocess.Popen(["open", "-R", str(target)] if target.exists() else ["open", str(target.parent)])
                else:
                    subprocess.Popen(["xdg-open", str(target.parent)])
                return JSONResponse({"ok": True})

            if action == "rollback_file":
                sid = str((cmd.get("fileOp") or {}).get("snapshotId") or "").strip()
                if not sid:
                    return err(400, "缺少 snapshotId")
                try:
                    return JSONResponse(rollbacks.rollback(sid, config_mgr.get_agent_config().workdirs))
                except FileNotFoundError as exc:
                    return err(404, str(exc))

            if action == "redo_file":
                sid = str((cmd.get("fileOp") or {}).get("snapshotId") or "").strip()
                if not sid:
                    return err(400, "缺少 snapshotId")
                try:
                    return JSONResponse(rollbacks.redo(sid, config_mgr.get_agent_config().workdirs))
                except FileNotFoundError as exc:
                    return err(404, str(exc))

            if action == "usage":
                return JSONResponse(store.usage_report(str(cmd.get("zone") or "UTC")))
            if action == "board":
                return JSONResponse(jobs.board(scope))
            if action == "detail":
                return JSONResponse(jobs.detail(str(cmd.get("id") or ""), scope))
            if action == "start":
                return JSONResponse(await jobs.start_job(cmd.get("work") or {}, scope=scope, session_key=session_key))
            if action == "stop":
                return JSONResponse(jobs.stop_job(str(cmd.get("id") or ""), scope))
            if action == "delete":
                return JSONResponse(jobs.delete_job(str(cmd.get("id") or ""), scope))
            if action == "schedule":
                return JSONResponse(jobs.save_routine(cmd.get("routine") or {}, scope))
            if action == "routine-toggle":
                return JSONResponse(jobs.toggle_routine(str(cmd.get("id") or ""), scope))
            if action == "routine-delete":
                return JSONResponse(jobs.delete_routine(str(cmd.get("id") or ""), scope))
            if action == "routine-run":
                r = store.local_get_json("routine/" + str(cmd.get("id") or ""))
                if not r:
                    return err(404, "定时任务不存在")
                return JSONResponse(await jobs.start_job(r.get("work") or {}, scope=scope, schedule=r["id"], session_key=session_key))
            if action == "retry":
                old = jobs.detail(str(cmd.get("id") or ""), scope)
                return JSONResponse(await jobs.start_job(old.get("work") or {}, scope=scope, session_key=session_key))
            if action in ("undo", "undo-delivery", "answer", "takeover", "resume-browser"):
                return JSONResponse({"ok": True})
            return err(400, f"不支持的任务指令：{action}")
        except PermissionError as exc:
            return err(403, str(exc))
        except Exception as exc:
            return err(400, str(exc))

    @app.post("/api/desktop")
    async def desktop_action(request: Request) -> JSONResponse:
        body = await request.json()
        action = str(body.get("action") or "")
        if action == "open-link":
            url = str(body.get("url") or "")
            if url.startswith("https://") or url.startswith("http://"):
                webbrowser.open(url)
                return JSONResponse({"ok": True})
            return err(400, "无效链接")
        if action == "folder":
            folder = config_mgr.get_agent_config().workdirs[0]
            Path(folder).mkdir(parents=True, exist_ok=True)
            if sys.platform == "win32":
                os.startfile(folder)  # type: ignore[attr-defined]
            elif sys.platform == "darwin":
                subprocess.Popen(["open", folder])
            else:
                subprocess.Popen(["xdg-open", folder])
            return JSONResponse({"ok": True})
        if action == "hide" and on_hide_window is not None:
            on_hide_window()
            return JSONResponse({"ok": True})
        if action == "keys":
            webbrowser.open("https://platform.openai.com/api-keys")
            return JSONResponse({"ok": True})
        if action == "speech":
            if sys.platform != "win32":
                return err(400, "当前系统不支持原生 Win+H 听写")
            try:
                await asyncio.to_thread(desktop.driver.press, "meta+h")
                return JSONResponse({"ok": True, "channel": "win_h"})
            except Exception as exc:
                return err(500, f"无法唤起系统语音输入：{exc}")
        if action == "notify":
            title = str(body.get("title") or "灵核 · OmniCore")
            msg_body = str(body.get("body") if body.get("body") is not None else (body.get("message") or ""))
            silent = bool(body.get("silent", False))
            res = await asyncio.to_thread(
                send_os_notification,
                title,
                msg_body,
                silent=silent,
                icon_path=project_root / "build" / "icon.png",
                on_tray_notify=on_notify,
            )
            if res.get("ok"):
                return JSONResponse(res)
            return err(500, str(res.get("error") or "系统通知发送失败"))
        if action == "test-notification":
            res = await asyncio.to_thread(
                send_os_notification,
                "灵核 · 系统通知测试",
                "通知测试成功。保持灵核运行，任务完成或日程到点时会向你发送系统通知。",
                silent=False,
                icon_path=project_root / "build" / "icon.png",
                on_tray_notify=on_notify,
            )
            if res.get("ok"):
                return JSONResponse(res)
            return err(500, str(res.get("error") or "系统通知发送失败"))
        return JSONResponse({"ok": True})

    @app.post("/api/windows")
    async def windows_ep(request: Request) -> JSONResponse:
        try:
            return JSONResponse(await extras.handle_windows(await request.json()))
        except Exception as exc:
            return err(400, str(exc))

    @app.post("/api/mail")
    async def mail_ep(request: Request) -> JSONResponse:
        try:
            return JSONResponse(await extras.handle_mail(await request.json()))
        except PermissionError as exc:
            return err(403, str(exc))
        except Exception as exc:
            return err(400, str(exc))

    @app.post("/api/group")
    async def group_ep(request: Request) -> JSONResponse:
        try:
            return JSONResponse(await extras.handle_groupbot(await request.json()))
        except Exception as exc:
            return err(400, str(exc))

    @app.post("/api/browser")
    async def browser_ep(request: Request) -> JSONResponse:
        body = await request.json()
        if body.get("action") == "close":
            await browser.close()
        return JSONResponse({**browser.availability(), "tabs": []})

    @app.websocket("/ws/live")
    async def ws_live(websocket: WebSocket) -> None:
        if not no_auth:
            got_tok = str(websocket.query_params.get("token") or "")
            if not hmac.compare_digest(got_tok.encode("utf-8"), token.encode("utf-8")):
                await websocket.close(code=4401)
                return
        await websocket.accept()
        session = LiveVoiceSession(
            websocket=websocket,
            voice_cfg=voice_cfg,
            desktop=desktop,
            runtime=runtime,
            approvals=approvals,
            session_id=f"live-{make_secret()[:16]}",
            stt_transport=getattr(app.state, "stt_transport", None),
            ws_factory=getattr(app.state, "live_ws_factory", None),
            host_mic=getattr(app.state, "host_mic", host_mic),
            sapi_runner=getattr(app.state, "sapi_runner", None),
        )
        try:
            while True:
                packet = await websocket.receive()
                if packet.get("type") == "websocket.disconnect":
                    break
                if packet.get("bytes") is not None:
                    await session.handle_audio(packet["bytes"])
                    continue
                raw_text = packet.get("text")
                if not raw_text:
                    continue
                try:
                    msg = json.loads(raw_text)
                except Exception:
                    await session.emit({"type": "error", "message": "无效的实时指令消息"})
                    continue
                mtype = str(msg.get("type") or "")
                if mtype == "start":
                    await session.handle_start(msg)
                elif mtype == "command":
                    await session.handle_command(str(msg.get("text") or ""), scope=str(msg.get("scope") or ""))
                elif mtype == "stop":
                    await session.handle_stop()
                elif mtype == "approval":
                    aid = str(msg.get("id") or "")
                    decision = str(msg.get("decision") or "reject")
                    note = str(msg.get("note") or "")
                    try:
                        approvals.resolve(aid, decision, note)
                    except Exception as exc:
                        await session.emit({"type": "error", "message": str(exc)})
                elif mtype == "ping":
                    await session.emit({"type": "pong"})
        except WebSocketDisconnect:
            pass
        finally:
            await session.close()

    @app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "DELETE"])
    async def api_not_found(rest: str) -> JSONResponse:
        return err(404, f"接口不存在：/api/{rest}")

    # Static SPA frontend served from dist/
    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str) -> Response:
        if not dist_dir.exists():
            return JSONResponse({"name": "OmniCore Agent", "status": "Frontend dist/ not built yet. Run: npm run build"})
        if full_path:
            target = (dist_dir / full_path).resolve()
            try:
                target.relative_to(dist_dir.resolve())
                if target.is_file():
                    return FileResponse(str(target))
            except ValueError:
                pass
        index = dist_dir / "index.html"
        if index.exists():
            return FileResponse(str(index))
        return err(404, "Frontend index.html missing")

    return app
