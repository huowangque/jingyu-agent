"""Official vendor CLI subscription runner (BYOS: Claude Code, Codex, Gemini CLI, OpenCode)."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable

from .config import ProviderConfig

EmitFn = Callable[[dict[str, Any]], Awaitable[None]]

SUBSCRIPTION_SPECS: dict[str, dict[str, Any]] = {
    "antigravity": {
        "name": "Google Antigravity 订阅",
        "plan": "Google Antigravity（Free / AI Pro / Ultra / Workspace）",
        "default_cmd": "agy",
        "install_cmd": (
            "irm https://antigravity.google/cli/install.ps1 | iex"
            if sys.platform == "win32"
            else "curl -fsSL https://antigravity.google/cli/install.sh | sh"
        ),
        "login_cmd": "agy login",
        "login_args": ["login"],
        "strip_env": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
    },
    "claude": {
        "name": "Claude Code 订阅",
        "plan": "Claude Pro / Max 官方订阅",
        "default_cmd": "claude",
        "install_cmd": "npm install -g @anthropic-ai/claude-code",
        "login_cmd": "claude auth login",
        "login_args": ["auth", "login"],
        "strip_env": ("ANTHROPIC_API_KEY",),
    },
    "codex": {
        "name": "OpenAI Codex 订阅",
        "plan": "ChatGPT Plus / Pro / Team 官方订阅",
        "default_cmd": "codex",
        "install_cmd": "npm install -g @openai/codex",
        "login_cmd": "codex login",
        "login_args": ["login"],
        "strip_env": ("OPENAI_API_KEY",),
    },
    "gemini": {
        "name": "Google Gemini 订阅",
        "plan": "Google AI Pro / Ultra / Google 账号订阅",
        "default_cmd": "gemini",
        "install_cmd": "npm install -g @google/gemini-cli",
        "login_cmd": "gemini",
        "login_args": [],
        "strip_env": ("GEMINI_API_KEY", "GOOGLE_API_KEY"),
    },
    "opencode": {
        "name": "OpenCode 订阅桥接",
        "plan": "多厂商官方订阅统一 CLI",
        "default_cmd": "opencode",
        "install_cmd": "npm install -g opencode-ai",
        "login_cmd": "opencode auth login",
        "login_args": ["auth", "login"],
        "strip_env": (),
    },
}


def resolve_cli_engine(provider: ProviderConfig) -> str:
    eng = (provider.cli_engine or "").strip().lower()
    if eng in SUBSCRIPTION_SPECS:
        return eng
    pid = (provider.id or "").strip().lower()
    if pid.startswith("sub_"):
        cand = pid[4:]
        if cand in SUBSCRIPTION_SPECS:
            return cand
    cmd = Path(provider.cli_command or "").stem.lower()
    if cmd == "agy":
        return "antigravity"
    if cmd in SUBSCRIPTION_SPECS:
        return cmd
    return "claude"


def resolve_cli_binary(engine: str, cli_command: str = "") -> str | None:
    spec = SUBSCRIPTION_SPECS.get(engine) or SUBSCRIPTION_SPECS["claude"]
    raw = (cli_command or "").strip() or str(spec["default_cmd"])
    p = Path(raw)
    if p.is_file():
        return str(p.resolve())
    found = shutil.which(raw)
    if found:
        return found
    if engine == "antigravity" and raw.lower() in ("agy", "agy.exe"):
        candidates: list[Path] = []
        if sys.platform == "win32":
            local_app = os.environ.get("LOCALAPPDATA", "")
            if local_app:
                candidates.append(Path(local_app) / "agy" / "bin" / "agy.exe")
        else:
            candidates.append(Path.home() / ".local" / "bin" / "agy")
        for cand in candidates:
            if cand.is_file():
                return str(cand.resolve())
    return None


def wrap_exec_argv(binary: str, args: list[str]) -> list[str]:
    """Wrap Windows .cmd/.bat shims via cmd.exe without shell-string injection."""
    if sys.platform == "win32" and binary.lower().endswith((".cmd", ".bat")):
        return ["cmd.exe", "/d", "/c", binary, *args]
    return [binary, *args]


def child_subscription_env(engine: str) -> dict[str, str]:
    """Strip conflicting API keys so official CLIs bill the user's OAuth subscription."""
    env = dict(os.environ)
    spec = SUBSCRIPTION_SPECS.get(engine) or {}
    for k in spec.get("strip_env") or ():
        env.pop(k, None)
    env["NO_COLOR"] = "1"
    env["TERM"] = "dumb"
    env["PYTHONIOENCODING"] = "utf-8"
    return env


async def _kill_proc_tree(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    if sys.platform == "win32":
        try:
            killer = await asyncio.create_subprocess_exec(
                "taskkill",
                "/F",
                "/T",
                "/PID",
                str(proc.pid),
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
            )
            await asyncio.wait_for(killer.wait(), timeout=5.0)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    else:
        try:
            import signal

            os.killpg(proc.pid, signal.SIGKILL)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    try:
        await asyncio.wait_for(proc.wait(), timeout=3.0)
    except Exception:
        pass


async def _run_probe(binary: str, args: list[str], env: dict[str, str], timeout: float = 6.0) -> tuple[int, str, str]:
    argv = wrap_exec_argv(binary, args)
    kwargs: dict[str, Any] = {
        "stdin": asyncio.subprocess.DEVNULL,
        "stdout": asyncio.subprocess.PIPE,
        "stderr": asyncio.subprocess.PIPE,
        "env": env,
    }
    if sys.platform != "win32":
        kwargs["start_new_session"] = True
    try:
        proc = await asyncio.create_subprocess_exec(*argv, **kwargs)
    except OSError as exc:
        return -1, "", str(exc)
    try:
        out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        return (
            int(proc.returncode or 0),
            out_b.decode("utf-8", errors="replace").strip(),
            err_b.decode("utf-8", errors="replace").strip(),
        )
    except asyncio.TimeoutError:
        await _kill_proc_tree(proc)
        return -2, "", "timeout"


def _has_nonempty_json(path: Path) -> bool:
    if not path.is_file():
        return False
    try:
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        return bool(data)
    except Exception:
        return path.stat().st_size > 2


async def inspect_subscription(engine: str, cli_command: str = "") -> dict[str, Any]:
    """Detect CLI installation, version, and official subscription login state."""
    eng = engine if engine in SUBSCRIPTION_SPECS else "claude"
    spec = SUBSCRIPTION_SPECS[eng]
    binary = resolve_cli_binary(eng, cli_command)
    base: dict[str, Any] = {
        "engine": eng,
        "name": spec["name"],
        "plan": spec["plan"],
        "command": (cli_command or "").strip() or spec["default_cmd"],
        "installCommand": spec["install_cmd"],
        "loginCommand": spec["login_cmd"],
        "installed": bool(binary),
        "binaryPath": binary or "",
        "version": "",
        "loggedIn": False,
        "account": "",
        "status": "not_installed",
        "ok": False,
        "message": f"未检测到 {spec['default_cmd']} CLI，请先执行：{spec['install_cmd']}",
    }
    if not binary:
        return base

    env = child_subscription_env(eng)
    v_rc, v_out, v_err = await _run_probe(binary, ["--version"], env, timeout=5.0)
    ver = (v_out or v_err).splitlines()[0].strip()[:80] if (v_out or v_err) else ""
    base["version"] = ver

    if eng == "antigravity":
        rc, out, err = await _run_probe(binary, ["login", "--status"], env, timeout=6.0)
        text = (out + "\n" + err).strip()
        low = text.lower()
        logged = rc == 0 and ("not logged" not in low) and ("not signed" not in low)
        account = ""
        if logged and out:
            try:
                parsed = json.loads(out)
                if isinstance(parsed, dict):
                    account = str(parsed.get("email") or parsed.get("account") or parsed.get("plan") or "")
            except Exception:
                account = out.splitlines()[0].strip()[:80]
        base["loggedIn"] = logged
        base["account"] = account
        if logged:
            base["ok"] = True
            base["status"] = "ready"
            base["message"] = "Google Antigravity 官方订阅已就绪" + (f"（{account}）" if account else "")
        else:
            base["status"] = "needs_login"
            base["message"] = "已安装 Antigravity CLI (agy)，但尚未登录 Google 账号，请点击「打开官方登录终端」执行 agy login"
        return base

    if eng == "claude":
        rc, out, err = await _run_probe(binary, ["auth", "status"], env, timeout=6.0)
        logged = False
        account = ""
        if out:
            try:
                parsed = json.loads(out)
                if isinstance(parsed, dict):
                    logged = bool(parsed.get("loggedIn") or parsed.get("authenticated"))
                    account = str(
                        parsed.get("email")
                        or parsed.get("subscriptionType")
                        or parsed.get("authMethod")
                        or ""
                    )
            except Exception:
                logged = rc == 0 and ("logged in" in out.lower() or "authenticated" in out.lower())
        elif rc == 0:
            logged = True
        base["loggedIn"] = logged
        base["account"] = account
        if logged:
            base["ok"] = True
            base["status"] = "ready"
            base["message"] = f"Claude Code 官方订阅已就绪" + (f"（{account}）" if account else "")
        else:
            base["status"] = "needs_login"
            base["message"] = "已安装 Claude Code CLI，但尚未登录官方订阅，请点击「打开官方登录终端」完成登录"
        return base

    if eng == "codex":
        rc, out, err = await _run_probe(binary, ["login", "status"], env, timeout=6.0)
        text = (out + "\n" + err).strip()
        low = text.lower()
        logged = rc == 0 and ("not logged" not in low) and ("logged in" in low or bool(out))
        base["loggedIn"] = logged
        base["account"] = out.splitlines()[0][:80] if (logged and out) else ""
        if logged:
            base["ok"] = True
            base["status"] = "ready"
            base["message"] = f"OpenAI Codex 官方订阅已就绪" + (f"（{base['account']}）" if base["account"] else "")
        else:
            base["status"] = "needs_login"
            base["message"] = "已安装 Codex CLI，但尚未登录 ChatGPT 官方订阅，请点击「打开官方登录终端」完成登录"
        return base

    if eng == "gemini":
        home = Path.home()
        cred_files = [
            home / ".gemini" / "oauth_creds.json",
            home / ".gemini" / "google_accounts.json",
        ]
        logged = any(_has_nonempty_json(f) for f in cred_files)
        base["loggedIn"] = logged
        if logged:
            base["ok"] = True
            base["status"] = "ready"
            base["message"] = "Google Gemini CLI 官方订阅已就绪"
        else:
            base["status"] = "needs_login"
            base["message"] = "已安装 Gemini CLI，请点击「打开官方登录终端」使用 Google 账号完成登录"
        return base

    # opencode or generic CLI bridge
    home = Path.home()
    auth_candidates = [
        home / ".local" / "share" / "opencode" / "auth.json",
        home / ".config" / "opencode" / "auth.json",
    ]
    logged = any(_has_nonempty_json(f) for f in auth_candidates)
    base["loggedIn"] = logged
    base["ok"] = True if (logged or v_rc == 0) else False
    base["status"] = "ready" if logged else ("installed" if v_rc == 0 else "needs_login")
    base["message"] = (
        "OpenCode 订阅桥接已就绪"
        if logged
        else ("已检测到 OpenCode CLI，可使用其已绑定的订阅登录态" if v_rc == 0 else "请先完成 OpenCode 登录")
    )
    return base


async def detect_all_subscriptions(configured: dict[str, str] | None = None) -> dict[str, dict[str, Any]]:
    cmds = configured or {}
    engines = list(SUBSCRIPTION_SPECS.keys())
    results = await asyncio.gather(
        *(inspect_subscription(eng, cmds.get(eng, "")) for eng in engines),
        return_exceptions=False,
    )
    return {eng: res for eng, res in zip(engines, results)}


def launch_official_login(engine: str, cli_command: str = "") -> dict[str, Any]:
    """Open an interactive local terminal running only the vendor's official login CLI."""
    eng = engine if engine in SUBSCRIPTION_SPECS else "claude"
    spec = SUBSCRIPTION_SPECS[eng]
    binary = resolve_cli_binary(eng, cli_command)
    if not binary:
        return {
            "ok": False,
            "message": f"未在本机找到 {spec['default_cmd']}，请先在终端执行安装：{spec['install_cmd']}",
            "installCommand": spec["install_cmd"],
            "loginCommand": spec["login_cmd"],
        }
    login_args: list[str] = list(spec.get("login_args") or [])
    env = child_subscription_env(eng)
    try:
        if sys.platform == "win32":
            # Launch a visible console window so the user can complete official OAuth in browser.
            quoted = subprocess.list2cmdline([binary, *login_args])
            subprocess.Popen(
                ["cmd.exe", "/c", "start", f"OmniCore {spec['name']} 登录", "cmd.exe", "/k", quoted],
                env=env,
                close_fds=True,
            )
        elif sys.platform == "darwin":
            quoted = " ".join([f'"{binary}"', *login_args])
            subprocess.Popen(
                ["osascript", "-e", f'tell application "Terminal" to do script "{quoted}"'],
                env=env,
            )
        else:
            for term in ("x-terminal-emulator", "gnome-terminal", "konsole", "xterm"):
                if shutil.which(term):
                    flag = "--" if term == "gnome-terminal" else "-e"
                    subprocess.Popen([term, flag, binary, *login_args], env=env)
                    break
            else:
                return {
                    "ok": False,
                    "message": f"未检测到图形终端，请在终端手动运行：{spec['login_cmd']}",
                    "loginCommand": spec["login_cmd"],
                }
        return {
            "ok": True,
            "message": f"已打开官方登录终端（{spec['login_cmd']}），完成浏览器授权后点击「重新检测」即可启用。",
            "loginCommand": spec["login_cmd"],
        }
    except Exception as exc:
        return {
            "ok": False,
            "message": f"启动登录终端失败：{exc}，请手动在终端运行 {spec['login_cmd']}",
            "loginCommand": spec["login_cmd"],
        }


def build_cli_invocation(
    engine: str,
    binary: str,
    model: str,
    *,
    exec_mode: str = "auto",
    allow_tools: bool = True,
) -> list[str]:
    """Construct headless streaming CLI arguments for each supported vendor harness."""
    eng = engine if engine in SUBSCRIPTION_SPECS else "claude"
    if eng == "antigravity":
        args = ["-p", "--output-format", "stream-json"]
        if model:
            args.extend(["--model", model])
        if not allow_tools or exec_mode == "plan":
            args.extend(["--mode", "plan"])
        elif exec_mode == "yolo":
            args.extend(["--mode", "auto"])
        else:
            args.extend(["--mode", "accept-edits"])
        return wrap_exec_argv(binary, args)

    if eng == "claude":
        args = [
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
        ]
        if model:
            args.extend(["--model", model])
        if not allow_tools:
            args.extend(["--tools", ""])
        elif exec_mode == "plan":
            args.extend(["--permission-mode", "plan"])
        elif exec_mode == "yolo":
            args.append("--dangerously-skip-permissions")
        else:
            args.extend(["--permission-mode", "acceptEdits"])
        return wrap_exec_argv(binary, args)

    if eng == "codex":
        args = ["exec", "--json", "--skip-git-repo-check"]
        if model:
            args.extend(["-m", model])
        if not allow_tools or exec_mode == "plan":
            args.extend(["-s", "read-only"])
        elif exec_mode == "yolo":
            args.append("--dangerously-bypass-approvals-and-sandbox")
        else:
            args.append("--full-auto")
        args.append("-")
        return wrap_exec_argv(binary, args)

    if eng == "gemini":
        args = ["--output-format", "stream-json"]
        if model:
            args.extend(["-m", model])
        if not allow_tools or exec_mode == "plan":
            args.extend(["--approval-mode", "plan"])
        elif exec_mode == "yolo":
            args.extend(["--approval-mode", "yolo"])
        else:
            args.extend(["--approval-mode", "auto_edit"])
        return wrap_exec_argv(binary, args)

    # opencode
    args = ["run", "--format", "json"]
    if model:
        args.extend(["-m", model])
    return wrap_exec_argv(binary, args)


def format_portable_prompt(
    messages: list[dict[str, Any]],
    *,
    system_prompt: str = "",
    volatile_context: str = "",
) -> str:
    """Render full cross-model conversation history into a lossless stdin prompt."""
    sections: list[str] = []
    if system_prompt.strip():
        sections.append(f"<system_instructions>\n{system_prompt.strip()}\n</system_instructions>")

    if len(messages) > 1:
        hist_lines: list[str] = []
        for m in messages[:-1]:
            role = "User" if m.get("role") == "user" else "Assistant"
            body = str(m.get("content") or "").strip()
            if body:
                hist_lines.append(f"[{role}]\n{body}")
        if hist_lines:
            sections.append(
                "<conversation_history>\n"
                + "\n\n---\n\n".join(hist_lines)
                + "\n</conversation_history>"
            )

    last_user = str(messages[-1].get("content") or "").strip() if messages else ""
    if volatile_context.strip():
        sections.append(f"<turn_context>\n{volatile_context.strip()}\n</turn_context>")
    if last_user:
        sections.append(f"<current_user_request>\n{last_user}\n</current_user_request>")
    return "\n\n".join(sections)


def _normalize_tool_name(raw_name: str) -> str:
    n = (raw_name or "tool").strip()
    low = n.lower()
    mapping = {
        "bash": "shell_exec",
        "command_execution": "shell_exec",
        "run_command": "shell_exec",
        "run_shell_command": "shell_exec",
        "read": "fs_read",
        "read_file": "fs_read",
        "edit": "fs_edit",
        "edit_file": "fs_edit",
        "replace": "fs_edit",
        "write": "fs_write",
        "write_file": "fs_write",
        "file_change": "fs_edit",
        "grep": "fs_search",
        "grep_search": "fs_search",
        "glob": "fs_list",
        "find_by_name": "fs_list",
        "list_dir": "fs_list",
        "websearch": "web_search",
        "search_web": "web_search",
        "webfetch": "web_fetch",
    }
    return mapping.get(low, n)


def parse_cli_event(
    engine: str,
    raw_line: str,
    *,
    seen_stream_text: bool = False,
) -> list[dict[str, Any]]:
    """Parse one NDJSON line from Claude Code, Codex, Gemini CLI, or OpenCode."""
    line = raw_line.strip()
    if not line:
        return []
    try:
        obj = json.loads(line)
    except Exception:
        return []
    if not isinstance(obj, dict):
        return []

    eng = engine if engine in SUBSCRIPTION_SPECS else "claude"
    events: list[dict[str, Any]] = []
    etype = str(obj.get("type") or "")

    if eng == "antigravity":
        agy_ev = str(obj.get("event") or etype).lower()
        if agy_ev == "step_update":
            su = obj.get("step_update") if isinstance(obj.get("step_update"), dict) else obj
            step_type = str(su.get("step_type") or "").lower()
            state = str(su.get("state") or "").upper()
            step_idx = su.get("step_index")
            if su.get("thinking_delta"):
                events.append({"type": "thinking", "thinking": str(su["thinking_delta"])})
            if su.get("text_delta"):
                if step_type in ("thinking", "reasoning", "thought"):
                    events.append({"type": "thinking", "thinking": str(su["text_delta"])})
                else:
                    events.append({"type": "text", "text": str(su["text_delta"])})
            ti = su.get("tool_info") if isinstance(su.get("tool_info"), dict) else None
            if step_type == "tool" or ti is not None:
                info = ti or {}
                tid = f"agy_step_{step_idx}" if step_idx is not None else f"agy_{uuid.uuid4().hex[:10]}"
                tname = _normalize_tool_name(str(info.get("name") or su.get("tool_name") or "tool"))
                targs = info.get("parameters") if isinstance(info.get("parameters"), dict) else {}
                err_blk = info.get("error")
                finished = state in ("DONE", "COMPLETED", "ERROR", "FAILED") or (info.get("output") is not None) or bool(err_blk)
                if finished:
                    is_err = bool(err_blk) or state in ("ERROR", "FAILED")
                    if isinstance(err_blk, dict):
                        out_txt = str(err_blk.get("message") or err_blk.get("type") or "")
                    elif err_blk:
                        out_txt = str(err_blk)
                    else:
                        raw_out = info.get("output")
                        out_txt = raw_out if isinstance(raw_out, str) else json.dumps(raw_out, ensure_ascii=False)
                    events.append(
                        {
                            "type": "tool_result",
                            "trace": {
                                "id": tid,
                                "name": tname,
                                "args": targs,
                                "status": "error" if is_err else "done",
                                "ok": not is_err,
                                "output": out_txt[:12000],
                            },
                        }
                    )
                else:
                    events.append(
                        {
                            "type": "tool_call",
                            "trace": {
                                "id": tid,
                                "name": tname,
                                "args": targs,
                                "risk": "auto",
                                "source": "subscription:antigravity",
                                "status": "running",
                            },
                        }
                    )
        elif agy_ev == "result":
            res = obj.get("result") if isinstance(obj.get("result"), dict) else obj
            status = str(res.get("status") or "").upper()
            if status == "ERROR":
                events.append({"type": "error", "message": str(res.get("error") or res.get("response") or "Google Antigravity 执行失败")})
            elif res.get("response") and not seen_stream_text:
                events.append({"type": "text", "text": str(res["response"])})
            usage = res.get("usage") if isinstance(res.get("usage"), dict) else {}
            if usage:
                events.append(
                    {
                        "type": "usage",
                        "input_tokens": int(usage.get("input_tokens") or 0),
                        "output_tokens": int(usage.get("output_tokens") or 0),
                        "reasoning_tokens": int(usage.get("thinking_tokens") or 0),
                        "cached_tokens": int(usage.get("cache_read_tokens") or 0),
                    }
                )
        elif agy_ev == "error":
            events.append({"type": "error", "message": str(obj.get("message") or obj.get("error") or "Google Antigravity 执行失败")})
        return events

    if eng == "claude":
        if etype == "stream_event":
            ev = obj.get("event") if isinstance(obj.get("event"), dict) else {}
            sub = str(ev.get("type") or "")
            if sub == "content_block_delta":
                delta = ev.get("delta") if isinstance(ev.get("delta"), dict) else {}
                dtype = str(delta.get("type") or "")
                if dtype == "text_delta" and delta.get("text"):
                    events.append({"type": "text", "text": str(delta["text"])})
                elif dtype == "thinking_delta" and delta.get("thinking"):
                    events.append({"type": "thinking", "thinking": str(delta["thinking"])})
        elif etype == "assistant":
            msg = obj.get("message") if isinstance(obj.get("message"), dict) else {}
            content = msg.get("content")
            if isinstance(content, list):
                for blk in content:
                    if not isinstance(blk, dict):
                        continue
                    btype = str(blk.get("type") or "")
                    if btype == "text" and blk.get("text") and not seen_stream_text:
                        events.append({"type": "text", "text": str(blk["text"])})
                    elif btype == "thinking" and blk.get("thinking") and not seen_stream_text:
                        events.append({"type": "thinking", "thinking": str(blk["thinking"])})
                    elif btype == "tool_use":
                        tid = str(blk.get("id") or f"cli_{uuid.uuid4().hex[:10]}")
                        tname = _normalize_tool_name(str(blk.get("name") or "tool"))
                        targs = blk.get("input") if isinstance(blk.get("input"), dict) else {}
                        events.append(
                            {
                                "type": "tool_call",
                                "trace": {
                                    "id": tid,
                                    "name": tname,
                                    "args": targs,
                                    "risk": "auto",
                                    "source": "subscription:claude",
                                    "status": "running",
                                },
                            }
                        )
        elif etype == "user":
            msg = obj.get("message") if isinstance(obj.get("message"), dict) else {}
            content = msg.get("content")
            if isinstance(content, list):
                for blk in content:
                    if not isinstance(blk, dict) or blk.get("type") != "tool_result":
                        continue
                    tid = str(blk.get("tool_use_id") or "")
                    is_err = bool(blk.get("is_error"))
                    raw_c = blk.get("content")
                    if isinstance(raw_c, list):
                        out_txt = "\n".join(
                            str(p.get("text") or "") for p in raw_c if isinstance(p, dict) and p.get("text")
                        )
                    else:
                        out_txt = str(raw_c or "")
                    events.append(
                        {
                            "type": "tool_result",
                            "trace": {
                                "id": tid,
                                "status": "error" if is_err else "done",
                                "ok": not is_err,
                                "output": out_txt[:12000],
                            },
                        }
                    )
        elif etype == "result":
            if obj.get("is_error"):
                events.append({"type": "error", "message": str(obj.get("result") or "Claude Code 执行失败")})
            elif obj.get("result") and not seen_stream_text:
                events.append({"type": "text", "text": str(obj["result"])})
            usage = obj.get("usage") if isinstance(obj.get("usage"), dict) else {}
            if usage:
                events.append(
                    {
                        "type": "usage",
                        "input_tokens": int(usage.get("input_tokens") or 0),
                        "output_tokens": int(usage.get("output_tokens") or 0),
                        "cached_tokens": int(usage.get("cache_read_input_tokens") or 0),
                    }
                )
        return events

    if eng == "codex":
        if etype in ("item.started", "item.updated", "item.completed"):
            item = obj.get("item") if isinstance(obj.get("item"), dict) else {}
            itype = str(item.get("type") or "")
            iid = str(item.get("id") or f"cdx_{uuid.uuid4().hex[:10]}")
            if itype == "agent_message" and etype == "item.completed":
                txt = str(item.get("text") or "")
                if txt:
                    events.append({"type": "text", "text": txt})
            elif itype == "reasoning" and etype == "item.completed":
                th = str(item.get("text") or "")
                if th:
                    events.append({"type": "thinking", "thinking": th})
            elif itype in ("command_execution", "file_change", "mcp_tool_call"):
                tname = _normalize_tool_name(itype)
                args: dict[str, Any] = {}
                if itype == "command_execution" and item.get("command"):
                    args["command"] = str(item["command"])
                elif itype == "file_change" and item.get("changes"):
                    args["changes"] = item["changes"]
                elif itype == "mcp_tool_call":
                    tname = str(item.get("tool") or item.get("name") or "mcp_tool")
                    if isinstance(item.get("arguments"), dict):
                        args = item["arguments"]
                if etype == "item.started":
                    events.append(
                        {
                            "type": "tool_call",
                            "trace": {
                                "id": iid,
                                "name": tname,
                                "args": args,
                                "risk": "auto",
                                "source": "subscription:codex",
                                "status": "running",
                            },
                        }
                    )
                elif etype == "item.completed":
                    exit_code = item.get("exit_code")
                    ok = (exit_code in (None, 0)) and str(item.get("status") or "") != "failed"
                    out_txt = str(
                        item.get("aggregated_output")
                        or item.get("output")
                        or json.dumps(item.get("changes"), ensure_ascii=False)
                        if item.get("changes")
                        else ""
                    )
                    events.append(
                        {
                            "type": "tool_result",
                            "trace": {
                                "id": iid,
                                "name": tname,
                                "args": args,
                                "status": "done" if ok else "error",
                                "ok": ok,
                                "output": out_txt[:12000],
                            },
                        }
                    )
        elif etype == "turn.completed":
            usage = obj.get("usage") if isinstance(obj.get("usage"), dict) else {}
            if usage:
                events.append(
                    {
                        "type": "usage",
                        "input_tokens": int(usage.get("input_tokens") or 0),
                        "output_tokens": int(usage.get("output_tokens") or 0),
                        "cached_tokens": int(usage.get("cached_input_tokens") or 0),
                    }
                )
        elif etype in ("turn.failed", "error"):
            err = obj.get("error")
            msg = err.get("message") if isinstance(err, dict) else (obj.get("message") or str(err or "Codex 执行失败"))
            events.append({"type": "error", "message": str(msg)})
        return events

    if eng == "gemini":
        if etype == "message":
            if obj.get("role") == "assistant" and obj.get("content"):
                events.append({"type": "text", "text": str(obj["content"])})
        elif etype == "tool_use":
            tid = str(obj.get("tool_id") or obj.get("id") or f"gem_{uuid.uuid4().hex[:10]}")
            tname = _normalize_tool_name(str(obj.get("tool_name") or obj.get("name") or "tool"))
            targs = obj.get("parameters") if isinstance(obj.get("parameters"), dict) else {}
            events.append(
                {
                    "type": "tool_call",
                    "trace": {
                        "id": tid,
                        "name": tname,
                        "args": targs,
                        "risk": "auto",
                        "source": "subscription:gemini",
                        "status": "running",
                    },
                }
            )
        elif etype == "tool_result":
            tid = str(obj.get("tool_id") or obj.get("id") or "")
            ok = str(obj.get("status") or "success").lower() != "error"
            events.append(
                {
                    "type": "tool_result",
                    "trace": {
                        "id": tid,
                        "status": "done" if ok else "error",
                        "ok": ok,
                        "output": str(obj.get("output") or "")[:12000],
                    },
                }
            )
        elif etype == "result":
            stats = obj.get("stats") if isinstance(obj.get("stats"), dict) else {}
            if stats:
                events.append(
                    {
                        "type": "usage",
                        "input_tokens": int(stats.get("input_tokens") or stats.get("total_tokens") or 0),
                        "output_tokens": int(stats.get("output_tokens") or 0),
                        "cached_tokens": int(stats.get("cached") or 0),
                    }
                )
        elif etype == "error":
            events.append({"type": "error", "message": str(obj.get("message") or "Gemini CLI 执行失败")})
        return events

    # opencode / generic json events
    if etype == "text":
        part = obj.get("part") if isinstance(obj.get("part"), dict) else {}
        txt = str(part.get("text") or obj.get("text") or "")
        if txt:
            events.append({"type": "text", "text": txt})
    elif etype == "tool_use":
        part = obj.get("part") if isinstance(obj.get("part"), dict) else obj
        tid = str(part.get("callID") or part.get("id") or f"oc_{uuid.uuid4().hex[:10]}")
        tname = _normalize_tool_name(str(part.get("tool") or part.get("name") or "tool"))
        state = part.get("state") if isinstance(part.get("state"), dict) else {}
        targs = state.get("input") if isinstance(state.get("input"), dict) else {}
        out_txt = str(state.get("output") or "")
        events.append(
            {
                "type": "tool_call",
                "trace": {
                    "id": tid,
                    "name": tname,
                    "args": targs,
                    "risk": "auto",
                    "source": "subscription:opencode",
                    "status": "done" if out_txt else "running",
                    "ok": True if out_txt else None,
                    "output": out_txt[:12000] if out_txt else None,
                },
            }
        )
    elif etype == "error":
        events.append({"type": "error", "message": str(obj.get("message") or obj.get("error") or "CLI 执行失败")})
    return events


async def run_subscription_turn(
    provider: ProviderConfig,
    model: str,
    messages: list[dict[str, Any]],
    *,
    system_prompt: str = "",
    volatile_context: str = "",
    cwd: str = "",
    exec_mode: str = "auto",
    allow_tools: bool = True,
    emit: EmitFn | None = None,
    is_cancelled: Callable[[], bool] | None = None,
) -> dict[str, Any]:
    """Execute one streaming turn through an authenticated official subscription CLI."""
    engine = resolve_cli_engine(provider)
    spec = SUBSCRIPTION_SPECS[engine]
    binary = resolve_cli_binary(engine, provider.cli_command)
    if not binary:
        raise RuntimeError(
            f"未检测到 {spec['name']} CLI（{provider.cli_command or spec['default_cmd']}），请先安装：{spec['install_cmd']}"
        )

    argv = build_cli_invocation(
        engine,
        binary,
        model,
        exec_mode=exec_mode,
        allow_tools=allow_tools,
    )
    prompt_text = format_portable_prompt(
        messages,
        system_prompt=system_prompt,
        volatile_context=volatile_context,
    )
    env = child_subscription_env(engine)
    workdir = cwd if (cwd and Path(cwd).is_dir()) else str(Path.cwd())
    kwargs: dict[str, Any] = {
        "stdin": asyncio.subprocess.PIPE,
        "stdout": asyncio.subprocess.PIPE,
        "stderr": asyncio.subprocess.PIPE,
        "cwd": workdir,
        "env": env,
        "limit": 4 * 1024 * 1024,
    }
    if sys.platform != "win32":
        kwargs["start_new_session"] = True

    proc = await asyncio.create_subprocess_exec(*argv, **kwargs)
    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None

    try:
        proc.stdin.write(prompt_text.encode("utf-8"))
        await proc.stdin.drain()
        proc.stdin.close()
    except Exception:
        pass

    stderr_chunks: list[str] = []

    async def _drain_stderr() -> None:
        assert proc.stderr is not None
        while True:
            chunk = await proc.stderr.read(4096)
            if not chunk:
                break
            stderr_chunks.append(chunk.decode("utf-8", errors="replace"))

    stderr_task = asyncio.create_task(_drain_stderr())

    text_parts: list[str] = []
    thinking_parts: list[str] = []
    traces: list[dict[str, Any]] = []
    trace_by_id: dict[str, dict[str, Any]] = {}
    in_tok = 0
    out_tok = 0
    reason_tok = 0
    cache_tok = 0
    step_no = 1
    cli_error = ""
    plain_fallback: list[str] = []

    try:
        while True:
            if is_cancelled and is_cancelled():
                await _kill_proc_tree(proc)
                raise asyncio.CancelledError()
            try:
                raw = await asyncio.wait_for(proc.stdout.readline(), timeout=0.4)
            except asyncio.TimeoutError:
                if proc.returncode is not None:
                    break
                continue
            if not raw:
                break
            line = raw.decode("utf-8", errors="replace")
            parsed_events = parse_cli_event(
                engine,
                line,
                seen_stream_text=bool(text_parts),
            )
            if not parsed_events:
                stripped = line.strip()
                if stripped and not stripped.startswith("{"):
                    plain_fallback.append(line)
                continue
            for ev in parsed_events:
                et = ev["type"]
                if et == "text":
                    txt = str(ev["text"])
                    text_parts.append(txt)
                    if emit:
                        await emit({"text": txt})
                elif et == "thinking":
                    th = str(ev["thinking"])
                    thinking_parts.append(th)
                    if emit:
                        await emit({"thinking": th, "step": step_no})
                elif et == "tool_call":
                    tr = dict(ev["trace"])
                    tr.setdefault("step", step_no)
                    trace_by_id[tr["id"]] = tr
                    traces.append(tr)
                    if emit:
                        await emit({"tool_call": tr})
                elif et == "tool_result":
                    upd = dict(ev["trace"])
                    tid = str(upd.get("id") or "")
                    existing = trace_by_id.get(tid)
                    if existing is not None:
                        existing.update({k: v for k, v in upd.items() if v is not None and v != ""})
                        tr_out = existing
                    else:
                        upd.setdefault("name", "tool")
                        upd.setdefault("step", step_no)
                        traces.append(upd)
                        tr_out = upd
                    step_no += 1
                    if emit:
                        await emit({"tool_result": tr_out})
                elif et == "usage":
                    in_tok = max(in_tok, int(ev.get("input_tokens") or 0))
                    out_tok = max(out_tok, int(ev.get("output_tokens") or 0))
                    reason_tok = max(reason_tok, int(ev.get("reasoning_tokens") or 0))
                    cache_tok = max(cache_tok, int(ev.get("cached_tokens") or 0))
                elif et == "error":
                    cli_error = str(ev.get("message") or "官方订阅 CLI 执行失败")

        rc = await proc.wait()
        await stderr_task
    except asyncio.CancelledError:
        await _kill_proc_tree(proc)
        stderr_task.cancel()
        raise
    except Exception:
        await _kill_proc_tree(proc)
        stderr_task.cancel()
        raise

    final_text = "".join(text_parts).strip()
    if not final_text and plain_fallback and rc == 0:
        final_text = "".join(plain_fallback).strip()
        if final_text and emit:
            await emit({"text": final_text})

    if cli_error:
        raise RuntimeError(f"{provider.name}：{cli_error}")
    if rc != 0 and not final_text:
        err_msg = "".join(stderr_chunks).strip()
        low = err_msg.lower()
        if any(k in low for k in ("login", "auth", "unauthorized", "not logged in", "sign in")):
            raise RuntimeError(
                f"{provider.name} 未登录或登录已过期，请前往「设置 → 连接模型 → 官方订阅」执行 `{spec['login_cmd']}` 重新登录。"
            )
        raise RuntimeError(f"{provider.name} CLI 执行失败（exit {rc}）：{(err_msg or '未知错误')[:400]}")

    return {
        "final_text": final_text,
        "thinking": "".join(thinking_parts),
        "traces": traces,
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "reasoning_tokens": reason_tok,
        "cached_tokens": cache_tok,
    }
