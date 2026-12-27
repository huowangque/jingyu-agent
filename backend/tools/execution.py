"""Controlled shell and Python execution tools with AST-based safety tiering."""

from __future__ import annotations

import ast
import asyncio
import json
import os
import re
import shutil
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any

from .filesystem import resolve_authorized_path
from .registry import RiskAssessment, ToolContext, ToolDef

MAX_OUTPUT_CHARS = 32000

HIGH_RISK_SHELL_RE = re.compile(
    r"(?i)("
    r"\brm\s+-[a-z]*r[a-z]*f|\brm\s+-rf\b|"
    r"\bremove-item\b[^\n]*-recurse|"
    r"\bdel\s+/[sqf]|\brmdir\s+/s|"
    r"\bformat\s+[a-z]:|\bdiskpart\b|\bshutdown\b|\breboot\b|"
    r"\breg\s+delete\b|\bset-executionpolicy\b|"
    r"\binvoke-expression\b|\biex\s*\(|"
    r"\bgit\s+push\s+[^\n]*--force|\bgit\s+reset\s+--hard|\bgit\s+clean\s+-fd|"
    r"\bcurl\b[^\n]*\|\s*(sh|bash|pwsh|powershell)|"
    r"\bmkfs\b|\bdd\s+if="
    r")"
)

SAFE_PYTHON_MODULES = frozenset(
    {
        "math",
        "cmath",
        "statistics",
        "decimal",
        "fractions",
        "random",
        "json",
        "re",
        "datetime",
        "time",
        "calendar",
        "itertools",
        "functools",
        "operator",
        "collections",
        "string",
        "textwrap",
        "difflib",
        "csv",
        "io",
        "hashlib",
        "base64",
        "heapq",
        "bisect",
        "copy",
        "dataclasses",
        "typing",
        "enum",
        "numpy",
        "scipy",
        "pandas",
        "sympy",
    }
)

FORBIDDEN_PYTHON_CALLS = frozenset(
    {"open", "exec", "eval", "compile", "__import__", "input", "breakpoint", "globals", "locals", "vars"}
)

HIGH_RISK_PYTHON_MODULES = frozenset({"subprocess", "ctypes", "shutil", "winreg"})
HIGH_RISK_PYTHON_ATTRS = frozenset({"system", "popen", "remove", "unlink", "rmtree", "rmdir", "chmod", "chown"})


def classify_shell_risk(command: str) -> str:
    if HIGH_RISK_SHELL_RE.search(command or ""):
        return "high"
    return "medium"


def classify_python_risk(code: str) -> str:
    """Classify Python code via AST: pure math/data runs automatically, I/O prompts."""
    if not code or not code.strip():
        return "medium"
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return "medium"

    has_side_effect = False
    has_high_risk = False
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root in HIGH_RISK_PYTHON_MODULES:
                    has_high_risk = True
                elif root not in SAFE_PYTHON_MODULES:
                    has_side_effect = True
        elif isinstance(node, ast.ImportFrom):
            mod = (node.module or "").split(".")[0]
            if mod in HIGH_RISK_PYTHON_MODULES:
                has_high_risk = True
            elif mod not in SAFE_PYTHON_MODULES:
                has_side_effect = True
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_PYTHON_CALLS:
                has_side_effect = True
                if node.func.id in ("exec", "eval", "__import__"):
                    has_high_risk = True
            elif isinstance(node.func, ast.Attribute):
                if node.func.attr in HIGH_RISK_PYTHON_ATTRS:
                    has_high_risk = True
                elif node.func.attr in ("write_text", "write_bytes", "mkdir", "touch", "replace", "rename"):
                    has_side_effect = True
        elif isinstance(node, ast.Attribute) and node.attr.startswith("__") and node.attr.endswith("__"):
            has_side_effect = True

    if has_high_risk:
        return "high"
    if has_side_effect:
        return "medium"
    return "auto"


def _clip_out(data: bytes) -> str:
    txt = data.decode("utf-8", errors="replace")
    if len(txt) <= MAX_OUTPUT_CHARS:
        return txt
    return txt[:MAX_OUTPUT_CHARS] + f"\n... [truncated {len(txt) - MAX_OUTPUT_CHARS} chars]"


def _resolve_cwd(raw_cwd: str | None, ctx: ToolContext) -> str:
    if raw_cwd and str(raw_cwd).strip():
        return str(resolve_authorized_path(str(raw_cwd), ctx.agent_cfg.workdirs))
    return str(Path(ctx.agent_cfg.workdirs[0]).resolve())


def _shell_argv(command: str) -> list[str]:
    if sys.platform == "win32":
        pwsh = shutil.which("pwsh")
        wrapped = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " + command
        if pwsh:
            return [pwsh, "-NoProfile", "-NonInteractive", "-Command", wrapped]
        return ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", wrapped]
    return ["/bin/sh", "-c", command]


def _kill_process_tree_sync(pid: int) -> None:
    if pid <= 0:
        return
    if sys.platform == "win32":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(pid)],
                capture_output=True,
                timeout=5.0,
            )
            return
        except Exception:
            pass
    else:
        try:
            os.killpg(os.getpgid(pid), signal.SIGKILL)
            return
        except Exception:
            pass


async def _terminate_subprocess(proc: asyncio.subprocess.Process) -> None:
    if proc.returncode is not None:
        return
    if proc.pid:
        await asyncio.to_thread(_kill_process_tree_sync, proc.pid)
    if proc.returncode is None:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
    try:
        await asyncio.wait_for(proc.wait(), timeout=5.0)
    except Exception:
        pass


async def _run_subprocess(argv: list[str], cwd: str, timeout: int, env_extra: dict[str, str] | None = None) -> dict[str, Any]:
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    if env_extra:
        env.update(env_extra)
    popen_kwargs: dict[str, Any] = {
        "cwd": cwd,
        "env": env,
        "stdout": asyncio.subprocess.PIPE,
        "stderr": asyncio.subprocess.PIPE,
    }
    if sys.platform != "win32":
        popen_kwargs["start_new_session"] = True
    proc = await asyncio.create_subprocess_exec(*argv, **popen_kwargs)
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        await _terminate_subprocess(proc)
        return {"exitCode": -1, "stdout": "", "stderr": f"Execution timed out after {timeout}s", "timedOut": True}
    except asyncio.CancelledError:
        await _terminate_subprocess(proc)
        raise
    return {
        "exitCode": proc.returncode,
        "stdout": _clip_out(stdout),
        "stderr": _clip_out(stderr),
        "cwd": cwd,
    }


def _classify_shell_tool(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    if not ctx.agent_cfg.allow_shell:
        raise PermissionError("Shell execution is disabled in Agent settings")
    cmd = str(args.get("command") or "").strip()
    if not cmd:
        raise ValueError("command is required")
    level = classify_shell_risk(cmd)
    title = "高危终端命令（请仔细核对）" if level == "high" else "执行终端命令"
    return RiskAssessment(level=level, title=title, summary=cmd)


async def _shell_exec(args: dict[str, Any], ctx: ToolContext) -> str:
    if not ctx.agent_cfg.allow_shell:
        raise PermissionError("Shell execution is disabled in Agent settings")
    cmd = str(args.get("command") or "").strip()
    if not cmd:
        raise ValueError("command is required")
    cwd = _resolve_cwd(args.get("cwd"), ctx)
    timeout = max(5, min(180, int(args.get("timeout") or 60)))
    res = await _run_subprocess(_shell_argv(cmd), cwd, timeout)
    return json.dumps(res, ensure_ascii=False)


def _classify_python_tool(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    if not ctx.agent_cfg.allow_python:
        raise PermissionError("Python execution is disabled in Agent settings")
    code = str(args.get("code") or "")
    if not code.strip():
        raise ValueError("code is required")
    level = classify_python_risk(code)
    if level == "auto":
        return RiskAssessment(level="auto")
    title = "高危 Python 代码（涉及系统或删除操作）" if level == "high" else "执行 Python 脚本（含外部模块或 I/O）"
    return RiskAssessment(level=level, title=title, summary=code[:600])


async def _python_exec(args: dict[str, Any], ctx: ToolContext) -> str:
    if not ctx.agent_cfg.allow_python:
        raise PermissionError("Python execution is disabled in Agent settings")
    code = str(args.get("code") or "")
    if not code.strip():
        raise ValueError("code is required")
    cwd = _resolve_cwd(args.get("cwd"), ctx)
    timeout = max(5, min(180, int(args.get("timeout") or 60)))
    res = await _run_subprocess([sys.executable, "-c", code], cwd, timeout)
    return json.dumps(res, ensure_ascii=False)


def build_execution_tools() -> list[ToolDef]:
    return [
        ToolDef(
            name="shell_exec",
            description="Execute a PowerShell (Windows) or POSIX shell command in an authorized directory (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "Shell command line to run."},
                    "cwd": {"type": "string", "description": "Optional working directory inside authorized dirs."},
                    "timeout": {"type": "integer", "description": "Timeout in seconds (5-180, default 60)."},
                },
                "required": ["command"],
            },
            classify_risk=_classify_shell_tool,
            handler=_shell_exec,
        ),
        ToolDef(
            name="python_exec",
            description="Execute Python code using the local interpreter. Pure math/data computations run automatically; file I/O, network, or OS calls require user approval.",
            parameters={
                "type": "object",
                "properties": {
                    "code": {"type": "string", "description": "Python source code to execute."},
                    "cwd": {"type": "string", "description": "Optional working directory inside authorized dirs."},
                    "timeout": {"type": "integer", "description": "Timeout in seconds (5-180, default 60)."},
                },
                "required": ["code"],
            },
            classify_risk=_classify_python_tool,
            handler=_python_exec,
        ),
    ]
