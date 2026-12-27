"""Authorized local filesystem tools with unified diff previews."""

from __future__ import annotations

import asyncio
import difflib
import fnmatch
import json
import os
import re
from pathlib import Path
from typing import Any

from .registry import RiskAssessment, ToolContext, ToolDef, always_auto

SKIP_DIRS = frozenset({".git", "node_modules", "__pycache__", ".venv", "venv", "dist", ".pytest_cache"})


def resolve_authorized_with_root(raw_path: str, workdirs: list[str]) -> tuple[Path, int, str]:
    if not raw_path or not str(raw_path).strip():
        raise ValueError("Path cannot be empty")
    candidate = Path(str(raw_path).strip()).expanduser()
    if not candidate.is_absolute():
        if not workdirs:
            raise PermissionError("No authorized workspace directories configured")
        candidate = Path(workdirs[0]) / candidate
    resolved = candidate.resolve()
    for idx, wd in enumerate(workdirs):
        base = Path(wd).expanduser().resolve()
        try:
            rel = resolved.relative_to(base).as_posix()
            return resolved, idx, rel
        except ValueError:
            continue
    allowed = ", ".join(workdirs)
    raise PermissionError(f"Path '{resolved}' is outside authorized directories: {allowed}")


def resolve_authorized_path(raw_path: str, workdirs: list[str]) -> Path:
    resolved, _idx, _rel = resolve_authorized_with_root(raw_path, workdirs)
    return resolved


def _read_docx_markdown(path: Path) -> str:
    from docx import Document
    from docx.oxml.table import CT_Tbl
    from docx.oxml.text.paragraph import CT_P
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc = Document(str(path))
    blocks: list[str] = []
    try:
        for child in doc.element.body.iterchildren():
            if isinstance(child, CT_P):
                p = Paragraph(child, doc)
                text = p.text.strip()
                if not text:
                    continue
                style_name = (p.style.name if p.style else "") or ""
                if style_name.startswith("Heading"):
                    digits = "".join(ch for ch in style_name if ch.isdigit())
                    level = max(1, min(4, int(digits))) if digits else 2
                    blocks.append(f"{'#' * level} {text}")
                elif style_name.lower().startswith("title"):
                    blocks.append(f"# {text}")
                elif "list" in style_name.lower():
                    blocks.append(f"- {text}")
                else:
                    blocks.append(text)
            elif isinstance(child, CT_Tbl):
                tbl = Table(child, doc)
                rows_md: list[str] = []
                for row in tbl.rows:
                    cells = [c.text.replace("\n", " ").replace("|", "\\|").strip() for c in row.cells]
                    rows_md.append("| " + " | ".join(cells) + " |")
                if rows_md:
                    col_count = len(tbl.rows[0].cells)
                    sep = "| " + " | ".join(["---"] * col_count) + " |"
                    blocks.append("\n".join([rows_md[0], sep, *rows_md[1:]]))
    except Exception:
        return "\n\n".join(p.text for p in doc.paragraphs if p.text.strip())
    return "\n\n".join(blocks)


def _read_text_file(path: Path) -> str:
    ext = path.suffix.lower()
    if ext == ".pdf":
        import fitz

        doc = fitz.open(str(path))
        try:
            parts = [f"--- Page {i + 1} ---\n{page.get_text()}" for i, page in enumerate(doc)]
            return "\n".join(parts)
        finally:
            doc.close()
    if ext == ".docx":
        return _read_docx_markdown(path)
    data = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030", "latin-1"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


def _diff_stats(diff_text: str) -> tuple[int, int]:
    added = 0
    removed = 0
    for line in diff_text.splitlines():
        if line.startswith("+") and not line.startswith("+++"):
            added += 1
        elif line.startswith("-") and not line.startswith("---"):
            removed += 1
    return added, removed


def _clip_tool_diff(diff_text: str, limit: int = 4000) -> str:
    if len(diff_text) > limit:
        return diff_text[:limit] + "\n... [diff truncated]"
    return diff_text


def _unified_diff(old: str, new: str, path_str: str) -> str:
    lines = list(
        difflib.unified_diff(
            old.splitlines(keepends=True),
            new.splitlines(keepends=True),
            fromfile=f"a/{path_str}",
            tofile=f"b/{path_str}",
            n=3,
        )
    )
    diff = "".join(lines)
    if len(diff) > 12000:
        return diff[:12000] + "\n... [diff truncated]"
    return diff


def _fs_list_sync(args: dict[str, Any], workdirs: list[str]) -> str:
    raw = str(args.get("path") or workdirs[0])
    target = resolve_authorized_path(raw, workdirs)
    if not target.exists():
        raise FileNotFoundError(f"Directory not found: {target}")
    if not target.is_dir():
        st = target.stat()
        return json.dumps({"path": str(target), "type": "file", "size": st.st_size}, ensure_ascii=False)
    max_depth = max(1, min(6, int(args.get("depth") or 2)))
    pattern = str(args.get("glob") or "").strip()
    entries: list[dict[str, Any]] = []
    limit = 300

    def walk(cur: Path, depth: int) -> None:
        if len(entries) >= limit:
            return
        try:
            children = sorted(cur.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except PermissionError:
            return
        for child in children:
            if len(entries) >= limit:
                return
            if child.is_dir() and child.name in SKIP_DIRS:
                continue
            rel = str(child.relative_to(target)).replace("\\", "/")
            if not pattern or fnmatch.fnmatch(child.name, pattern) or fnmatch.fnmatch(rel, pattern):
                item: dict[str, Any] = {"path": rel, "type": "dir" if child.is_dir() else "file"}
                if child.is_file():
                    try:
                        item["size"] = child.stat().st_size
                    except OSError:
                        pass
                entries.append(item)
            if child.is_dir() and depth < max_depth:
                walk(child, depth + 1)

    walk(target, 1)
    return json.dumps({"root": str(target), "count": len(entries), "entries": entries}, ensure_ascii=False)


async def _fs_list(args: dict[str, Any], ctx: ToolContext) -> str:
    return await asyncio.to_thread(_fs_list_sync, args, ctx.agent_cfg.workdirs)


def _fs_read_sync(args: dict[str, Any], workdirs: list[str]) -> str:
    target = resolve_authorized_path(str(args.get("path") or ""), workdirs)
    if not target.exists() or not target.is_file():
        raise FileNotFoundError(f"File not found: {target}")
    content = _read_text_file(target)
    lines = content.splitlines()
    start = max(1, int(args.get("start_line") or 1))
    end = int(args.get("end_line") or min(len(lines), start + 399))
    end = max(start, min(len(lines), end)) if lines else 0
    slice_lines = lines[start - 1 : end] if lines else []
    numbered = "\n".join(f"{start + i}: {ln}" for i, ln in enumerate(slice_lines))
    return json.dumps(
        {
            "path": str(target),
            "totalLines": len(lines),
            "startLine": start,
            "endLine": end,
            "content": numbered,
        },
        ensure_ascii=False,
    )


async def _fs_read(args: dict[str, Any], ctx: ToolContext) -> str:
    return await asyncio.to_thread(_fs_read_sync, args, ctx.agent_cfg.workdirs)


def _fs_search_sync(args: dict[str, Any], workdirs: list[str]) -> str:
    query = str(args.get("query") or "")
    if not query:
        raise ValueError("query is required")
    raw = str(args.get("path") or workdirs[0])
    target = resolve_authorized_path(raw, workdirs)
    if not target.exists():
        raise FileNotFoundError(f"Path not found: {target}")
    is_regex = bool(args.get("regex", False))
    glob_pat = str(args.get("glob") or "").strip()
    compiled = re.compile(query, re.IGNORECASE) if is_regex else None
    hits: list[dict[str, Any]] = []
    limit = 80

    def scan_file(fp: Path) -> None:
        if len(hits) >= limit:
            return
        try:
            if fp.stat().st_size > 2_000_000:
                return
            text = fp.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return
        rel = str(fp.relative_to(target) if target.is_dir() else fp.name).replace("\\", "/")
        for idx, line in enumerate(text.splitlines(), 1):
            if (compiled.search(line) if compiled else query.lower() in line.lower()):
                hits.append({"file": rel, "line": idx, "text": line[:240]})
                if len(hits) >= limit:
                    return

    if target.is_file():
        scan_file(target)
    else:
        for root, dirs, files in os.walk(target):
            dirs[:] = [d for d in sorted(dirs) if d not in SKIP_DIRS]
            for fn in sorted(files):
                if glob_pat and not fnmatch.fnmatch(fn, glob_pat):
                    continue
                scan_file(Path(root) / fn)
                if len(hits) >= limit:
                    break
            if len(hits) >= limit:
                break
    return json.dumps({"root": str(target), "query": query, "count": len(hits), "hits": hits}, ensure_ascii=False)


async def _fs_search(args: dict[str, Any], ctx: ToolContext) -> str:
    return await asyncio.to_thread(_fs_search_sync, args, ctx.agent_cfg.workdirs)


def _classify_write(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    target = resolve_authorized_path(str(args.get("path") or ""), ctx.agent_cfg.workdirs)
    content = str(args.get("content") or "")
    existed = target.exists() and target.is_file()
    old_text = ""
    if existed:
        try:
            old_text = target.read_text(encoding="utf-8", errors="replace")
        except OSError:
            old_text = ""
    diff = _unified_diff(old_text, content, target.name) if existed else _unified_diff("", content, target.name)
    action = "覆盖写入文件" if existed else "创建新文件"
    return RiskAssessment(
        level="medium",
        title=f"{action}：{target.name}",
        summary=f"目标路径：{target}（{len(content)} 字符）",
        diff=diff,
    )


def _fs_write_sync(args: dict[str, Any], ctx: ToolContext) -> str:
    target = resolve_authorized_path(str(args.get("path") or ""), ctx.agent_cfg.workdirs)
    content = str(args.get("content") or "")
    existed = target.exists() and target.is_file()
    old_text = ""
    if existed:
        try:
            old_text = target.read_text(encoding="utf-8", errors="replace")
        except OSError:
            old_text = ""
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8", newline="\n")
    diff = _unified_diff(old_text, content, target.name)
    added, removed = _diff_stats(diff)
    out_obj: dict[str, Any] = {
        "ok": True,
        "path": str(target),
        "bytes": len(content.encode("utf-8")),
        "created": not existed,
        "lines": len(content.splitlines()),
        "added": added,
        "removed": removed,
        "diff": _clip_tool_diff(diff),
    }
    if ctx.rollbacks is not None:
        out_obj["snapshotId"] = ctx.rollbacks.record(
            ctx.session_id,
            str(target),
            existed,
            old_text if existed else None,
            content,
            "fs_write",
        )
    return json.dumps(out_obj, ensure_ascii=False)


async def _fs_write(args: dict[str, Any], ctx: ToolContext) -> str:
    return await asyncio.to_thread(_fs_write_sync, args, ctx)


def _classify_edit(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
    target = resolve_authorized_path(str(args.get("path") or ""), ctx.agent_cfg.workdirs)
    if not target.exists() or not target.is_file():
        raise FileNotFoundError(f"File not found: {target}")
    old_text = target.read_text(encoding="utf-8", errors="replace")
    needle = str(args.get("target") or "")
    replacement = str(args.get("replacement") or "")
    if not needle:
        raise ValueError("target text cannot be empty")
    if needle not in old_text:
        raise ValueError(f"target text not found in {target}")
    new_text = old_text.replace(needle, replacement)
    diff = _unified_diff(old_text, new_text, target.name)
    count = old_text.count(needle)
    return RiskAssessment(
        level="medium",
        title=f"编辑文件：{target.name}",
        summary=f"目标路径：{target}（替换 {count} 处）",
        diff=diff,
    )


def _fs_edit_sync(args: dict[str, Any], ctx: ToolContext) -> str:
    target = resolve_authorized_path(str(args.get("path") or ""), ctx.agent_cfg.workdirs)
    if not target.exists() or not target.is_file():
        raise FileNotFoundError(f"File not found: {target}")
    old_text = target.read_text(encoding="utf-8", errors="replace")
    needle = str(args.get("target") or "")
    replacement = str(args.get("replacement") or "")
    if not needle or needle not in old_text:
        raise ValueError(f"target text not found in {target}")
    count = old_text.count(needle)
    new_text = old_text.replace(needle, replacement)
    target.write_text(new_text, encoding="utf-8", newline="\n")
    diff = _unified_diff(old_text, new_text, target.name)
    added, removed = _diff_stats(diff)
    out_obj: dict[str, Any] = {
        "ok": True,
        "path": str(target),
        "replacements": count,
        "added": added,
        "removed": removed,
        "diff": _clip_tool_diff(diff),
    }
    if ctx.rollbacks is not None:
        out_obj["snapshotId"] = ctx.rollbacks.record(
            ctx.session_id,
            str(target),
            True,
            old_text,
            new_text,
            "fs_edit",
        )
    return json.dumps(out_obj, ensure_ascii=False)


async def _fs_edit(args: dict[str, Any], ctx: ToolContext) -> str:
    return await asyncio.to_thread(_fs_edit_sync, args, ctx)


def build_filesystem_tools() -> list[ToolDef]:
    return [
        ToolDef(
            name="fs_list",
            description="List files and subdirectories inside an authorized directory.",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Directory path (relative to default workspace or absolute within authorized dirs)."},
                    "depth": {"type": "integer", "description": "Traversal depth 1-6 (default 2)."},
                    "glob": {"type": "string", "description": "Optional filename glob filter, e.g. *.py"},
                },
            },
            classify_risk=always_auto,
            handler=_fs_list,
        ),
        ToolDef(
            name="fs_read",
            description="Read a text, Markdown, code, PDF, or DOCX file inside an authorized directory with optional line range.",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "File path to read."},
                    "start_line": {"type": "integer", "description": "1-based start line (default 1)."},
                    "end_line": {"type": "integer", "description": "1-based inclusive end line (default start_line + 399)."},
                },
                "required": ["path"],
            },
            classify_risk=always_auto,
            handler=_fs_read,
        ),
        ToolDef(
            name="fs_search",
            description="Search for text or regex pattern across files in an authorized directory.",
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Substring or regex to search."},
                    "path": {"type": "string", "description": "Directory or file path (defaults to primary workspace)."},
                    "glob": {"type": "string", "description": "Optional filename glob filter."},
                    "regex": {"type": "boolean", "description": "Treat query as regular expression."},
                },
                "required": ["query"],
            },
            classify_risk=always_auto,
            handler=_fs_search,
        ),
        ToolDef(
            name="fs_write",
            description="Create or overwrite a UTF-8 file in an authorized directory (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Target file path."},
                    "content": {"type": "string", "description": "Complete file contents."},
                },
                "required": ["path", "content"],
            },
            classify_risk=_classify_write,
            handler=_fs_write,
        ),
        ToolDef(
            name="fs_edit",
            description="Replace exact target text in an existing file inside an authorized directory (requires user approval with diff preview).",
            parameters={
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Existing file path."},
                    "target": {"type": "string", "description": "Exact text to replace."},
                    "replacement": {"type": "string", "description": "Replacement text."},
                },
                "required": ["path", "target", "replacement"],
            },
            classify_risk=_classify_edit,
            handler=_fs_edit,
        ),
    ]
