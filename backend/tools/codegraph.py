"""Built-in SQLite AST/structural code knowledge graph with optional native CLI acceleration."""

from __future__ import annotations

import ast
import fnmatch
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
from collections import deque
from pathlib import Path
from typing import Any

from ..config import ConfigManager
from .registry import ToolContext, ToolDef, always_auto

IGNORED_DIRS = frozenset(
    {
        ".git",
        "node_modules",
        "dist",
        "build",
        "__pycache__",
        ".venv",
        "venv",
        ".next",
        "target",
        ".codegraph",
        ".pytest_cache",
        ".mypy_cache",
        "coverage",
    }
)
MAX_FILE_BYTES = 512 * 1024

LANG_MAP: dict[str, str] = {
    ".py": "python",
    ".ts": "typescript",
    ".tsx": "tsx",
    ".js": "javascript",
    ".jsx": "jsx",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".go": "go",
    ".rs": "rust",
    ".java": "java",
    ".c": "c",
    ".h": "c",
    ".cpp": "cpp",
    ".hpp": "cpp",
    ".cc": "cpp",
    ".cs": "csharp",
}

_KEYWORDS = frozenset(
    {
        "if",
        "else",
        "for",
        "while",
        "switch",
        "case",
        "catch",
        "return",
        "new",
        "typeof",
        "await",
        "async",
        "function",
        "class",
        "import",
        "export",
        "super",
        "this",
        "self",
        "print",
        "len",
        "str",
        "int",
        "float",
        "bool",
        "dict",
        "list",
        "set",
        "tuple",
        "range",
        "isinstance",
        "getattr",
        "setattr",
        "hasattr",
        "console",
        "require",
    }
)

_TOKEN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*|[\u4e00-\u9fff]{2,}")
_CAMEL_RE = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")
_CALL_RE = re.compile(r"(?<![A-Za-z0-9_$])(?:\.([A-Za-z_$][A-Za-z0-9_$]*)|([A-Za-z_$][A-Za-z0-9_$]*))\s*\(")
_JSX_RE = re.compile(r"<([A-Z][A-Za-z0-9_]*)\b")
_JS_IMPORT_RE = re.compile(r"""(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)""")
_GENERIC_IMPORT_RE = re.compile(r"""^\s*(?:import|use|#include)\s+["<']?([A-Za-z0-9_./:\\-]+)""", re.M)

_JS_DECL_RE = re.compile(
    r"^\s*(?P<exp>export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?"
    r"(?:(?P<kind>function|class|interface|type|enum)\s+(?P<name>[A-Za-z_$][A-Za-z0-9_$]*)"
    r"|(?:const|let|var)\s+(?P<vname>[A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:<[^>]*>\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>)"
)
_JS_METHOD_RE = re.compile(
    r"^\s*(?:public|private|protected|static|readonly|async|override|\s)*"
    r"(?P<name>[A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^{]+)?\{"
)
_GO_DECL_RE = re.compile(
    r"^\s*(?:func\s+(?:\([^)]*\)\s*)?(?P<fn>[A-Za-z_][A-Za-z0-9_]*)\s*\(|type\s+(?P<ty>[A-Za-z_][A-Za-z0-9_]*)\s+(?P<tk>struct|interface)\b)"
)
_RUST_DECL_RE = re.compile(
    r"^\s*(?P<pub>pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?P<kind>fn|struct|enum|trait)\s+(?P<name>[A-Za-z_][A-Za-z0-9_]*)"
)
_JAVA_CS_DECL_RE = re.compile(
    r"^\s*(?P<pub>public\s+)?(?:(?:private|protected|internal|static|final|abstract|virtual|override|async|sealed)\s+)*"
    r"(?:(?P<kind>class|interface|enum|record|struct)\s+(?P<name>[A-Za-z_][A-Za-z0-9_]*)|"
    r"[A-Za-z0-9_<>,\[\]?]+\s+(?P<mname>[A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:throws\s+[^{]+)?\{)"
)


def _strip_comments_keep_lines(text: str) -> str:
    """Replace line and block comments with spaces while preserving line numbers."""
    def _blank_block(match: re.Match[str]) -> str:
        return "".join("\n" if ch == "\n" else " " for ch in match.group(0))

    cleaned = re.sub(r"/\*[\s\S]*?\*/", _blank_block, text)
    cleaned = re.sub(r"//[^\n]*", "", cleaned)
    return cleaned


def _find_brace_end(lines: list[str], start_idx: int) -> int:
    depth = 0
    started = False
    for idx in range(start_idx, len(lines)):
        line = lines[idx]
        opens = line.count("{")
        closes = line.count("}")
        if opens:
            started = True
        depth += opens - closes
        if started and depth <= 0:
            return idx + 1
    return min(len(lines), start_idx + 1)


def _split_query_tokens(query: str) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in _TOKEN_RE.findall(query):
        low = raw.lower()
        if low not in seen:
            seen.add(low)
            out.append(low)
        if "_" in raw:
            for part in raw.split("_"):
                p = part.lower()
                if len(p) >= 2 and p not in seen:
                    seen.add(p)
                    out.append(p)
        camel = _CAMEL_RE.split(raw)
        if len(camel) > 1:
            for part in camel:
                p = part.lower()
                if len(p) >= 2 and p not in seen:
                    seen.add(p)
                    out.append(p)
    return out


def _extract_python(
    rel_path: str,
    text: str,
) -> tuple[list[tuple[Any, ...]], list[tuple[Any, ...]]]:
    symbols: list[tuple[Any, ...]] = []
    edges: list[tuple[Any, ...]] = []
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return symbols, edges

    file_id = f"{rel_path}::<module>"
    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                edges.append((file_id, rel_path, alias.name.split(".")[-1], "imports", int(node.lineno)))
        elif isinstance(node, ast.ImportFrom) and node.module:
            edges.append((file_id, rel_path, node.module.split(".")[-1], "imports", int(node.lineno)))

    def _walk_calls(node: ast.AST, src_id: str) -> None:
        for sub in ast.walk(node):
            if isinstance(sub, ast.Call):
                fn = sub.func
                if isinstance(fn, ast.Name) and fn.id not in _KEYWORDS:
                    edges.append((src_id, rel_path, fn.id, "calls", int(getattr(sub, "lineno", 1))))
                elif isinstance(fn, ast.Attribute) and fn.attr not in _KEYWORDS:
                    edges.append((src_id, rel_path, fn.attr, "calls", int(getattr(sub, "lineno", 1))))

    def _visit_fn(node: ast.FunctionDef | ast.AsyncFunctionDef, prefix: str = "") -> None:
        qual = f"{prefix}.{node.name}" if prefix else node.name
        kind = "method" if prefix else "function"
        sym_id = f"{rel_path}::{qual}"
        args = [a.arg for a in node.args.args[:6]]
        sig = f"{'async ' if isinstance(node, ast.AsyncFunctionDef) else ''}def {node.name}({', '.join(args)})"
        doc = (ast.get_docstring(node) or "").splitlines()[0][:180] if ast.get_docstring(node) else ""
        exported = 0 if node.name.startswith("_") else 1
        end_line = int(getattr(node, "end_lineno", None) or node.lineno)
        symbols.append((sym_id, node.name, qual, kind, rel_path, int(node.lineno), end_line, sig[:240], doc, exported))
        _walk_calls(node, sym_id)

    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            sym_id = f"{rel_path}::{node.name}"
            bases = [ast.unparse(b) for b in node.bases[:4]] if hasattr(ast, "unparse") else []
            sig = f"class {node.name}({', '.join(bases)})" if bases else f"class {node.name}"
            doc = (ast.get_docstring(node) or "").splitlines()[0][:180] if ast.get_docstring(node) else ""
            exported = 0 if node.name.startswith("_") else 1
            end_line = int(getattr(node, "end_lineno", None) or node.lineno)
            symbols.append((sym_id, node.name, node.name, "class", rel_path, int(node.lineno), end_line, sig[:240], doc, exported))
            for base in bases:
                base_name = base.split(".")[-1].split("[")[0].strip()
                if base_name:
                    edges.append((sym_id, rel_path, base_name, "extends", int(node.lineno)))
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    _visit_fn(item, node.name)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            _visit_fn(node)
    return symbols, edges


def _extract_brace_lang(
    rel_path: str,
    text: str,
    lang: str,
) -> tuple[list[tuple[Any, ...]], list[tuple[Any, ...]]]:
    symbols: list[tuple[Any, ...]] = []
    edges: list[tuple[Any, ...]] = []
    cleaned = _strip_comments_keep_lines(text)
    lines = cleaned.splitlines()
    file_id = f"{rel_path}::<module>"
    is_js = lang in ("typescript", "tsx", "javascript", "jsx")

    if is_js:
        for m in _JS_IMPORT_RE.finditer(cleaned):
            target = (m.group(1) or m.group(2) or "").strip()
            if target:
                ln = cleaned[: m.start()].count("\n") + 1
                edges.append((file_id, rel_path, target.split("/")[-1].rsplit(".", 1)[0], "imports", ln))
    else:
        for m in _GENERIC_IMPORT_RE.finditer(cleaned):
            target = m.group(1).strip()
            if target:
                ln = cleaned[: m.start()].count("\n") + 1
                edges.append((file_id, rel_path, target.split("/")[-1].rsplit(".", 1)[0], "imports", ln))

    current_class = ""
    class_end = 0
    for idx, line in enumerate(lines):
        lineno = idx + 1
        if current_class and lineno > class_end:
            current_class = ""

        if is_js:
            m = _JS_DECL_RE.match(line)
            if m:
                exported = 1 if m.group("exp") else 0
                if m.group("name"):
                    kind = m.group("kind")
                    name = m.group("name")
                    end_line = _find_brace_end(lines, idx) if kind != "type" else lineno
                    sym_id = f"{rel_path}::{name}"
                    symbols.append((sym_id, name, name, kind, rel_path, lineno, end_line, line.strip()[:240], "", exported))
                    if kind == "class":
                        current_class = name
                        class_end = end_line
                elif m.group("vname"):
                    name = m.group("vname")
                    end_line = _find_brace_end(lines, idx) if "{" in line else lineno
                    sym_id = f"{rel_path}::{name}"
                    symbols.append((sym_id, name, name, "function", rel_path, lineno, end_line, line.strip()[:240], "", exported))
                continue
            if current_class:
                mm = _JS_METHOD_RE.match(line)
                if mm and mm.group("name") not in _KEYWORDS:
                    name = mm.group("name")
                    qual = f"{current_class}.{name}"
                    end_line = _find_brace_end(lines, idx)
                    symbols.append((f"{rel_path}::{qual}", name, qual, "method", rel_path, lineno, end_line, line.strip()[:240], "", 1))
        elif lang == "go":
            m = _GO_DECL_RE.match(line)
            if m:
                name = m.group("fn") or m.group("ty")
                kind = "function" if m.group("fn") else m.group("tk")
                end_line = _find_brace_end(lines, idx)
                exported = 1 if name[0].isupper() else 0
                symbols.append((f"{rel_path}::{name}", name, name, kind, rel_path, lineno, end_line, line.strip()[:240], "", exported))
        elif lang == "rust":
            m = _RUST_DECL_RE.match(line)
            if m:
                name = m.group("name")
                kind = "function" if m.group("kind") == "fn" else m.group("kind")
                end_line = _find_brace_end(lines, idx)
                symbols.append((f"{rel_path}::{name}", name, name, kind, rel_path, lineno, end_line, line.strip()[:240], "", 1 if m.group("pub") else 0))
        else:
            m = _JAVA_CS_DECL_RE.match(line)
            if m:
                name = m.group("name") or m.group("mname")
                if name and name not in _KEYWORDS:
                    kind = m.group("kind") or "function"
                    end_line = _find_brace_end(lines, idx)
                    symbols.append((f"{rel_path}::{name}", name, name, kind, rel_path, lineno, end_line, line.strip()[:240], "", 1 if m.group("pub") else 0))

    # Map each line to the innermost enclosing symbol for call/JSX edge attribution.
    sym_ranges = sorted(symbols, key=lambda s: (s[5], -(s[6] - s[5])))
    for idx, line in enumerate(lines):
        lineno = idx + 1
        enclosing = file_id
        enclosing_name = ""
        for sym in sym_ranges:
            if sym[5] <= lineno <= sym[6]:
                enclosing = sym[0]
                enclosing_name = sym[1]
        for cm in _CALL_RE.finditer(line):
            callee = cm.group(1) or cm.group(2) or ""
            if not callee or callee in _KEYWORDS or callee == enclosing_name:
                continue
            edges.append((enclosing, rel_path, callee, "calls", lineno))
        if lang in ("tsx", "jsx"):
            for jm in _JSX_RE.finditer(line):
                comp = jm.group(1)
                if comp and comp != enclosing_name:
                    edges.append((enclosing, rel_path, comp, "calls", lineno))
    return symbols, edges


def _read_lines(path: Path) -> list[str]:
    try:
        return path.read_text(encoding="utf-8", errors="ignore").splitlines()
    except OSError:
        return []


def _format_source_slice(path: Path, start_line: int, end_line: int, max_lines: int = 80) -> str:
    lines = _read_lines(path)
    if not lines:
        return ""
    s = max(1, start_line)
    e = min(len(lines), max(s, end_line), s + max_lines - 1)
    out = [f"{i}\t{lines[i - 1]}" for i in range(s, e + 1)]
    if end_line > e:
        out.append(f"... ({end_line - e} more lines)")
    return "\n".join(out)


class CodeGraphManager:
    """Persistent incremental code graph backed by SQLite with optional native CLI acceleration."""

    def __init__(self, data_dir: Path, config_mgr: ConfigManager) -> None:
        self.db_dir = Path(data_dir) / "codegraph"
        self.db_dir.mkdir(parents=True, exist_ok=True)
        self.config_mgr = config_mgr
        self._lock = threading.RLock()
        self._prefer_native_cli = True

    def set_prefer_native_cli(self, flag: bool) -> None:
        self._prefer_native_cli = bool(flag)

    def cli_available(self) -> bool:
        return bool(shutil.which("codegraph"))

    def resolve_root(self, project_path: str | None = None) -> Path:
        workdirs = [Path(w).resolve() for w in self.config_mgr.get_agent_config().workdirs if w]
        if not workdirs:
            raise PermissionError("No authorized workspace directories configured")
        if not project_path or not str(project_path).strip():
            return workdirs[0]
        candidate = Path(str(project_path).strip())
        if not candidate.is_absolute():
            candidate = workdirs[0] / candidate
        resolved = candidate.resolve()
        for base in workdirs:
            try:
                resolved.relative_to(base)
                return resolved
            except ValueError:
                continue
        raise PermissionError(f"Path outside authorized workdirs: {resolved}")

    def _db_path(self, root: Path) -> Path:
        digest = hashlib.sha1(str(root.resolve()).encode("utf-8")).hexdigest()[:12]
        return self.db_dir / f"{digest}.db"

    def _connect(self, root: Path) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self._db_path(root)), timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, mtime REAL NOT NULL, size INTEGER NOT NULL, lang TEXT NOT NULL, lines INTEGER NOT NULL)")
        conn.execute("CREATE TABLE IF NOT EXISTS symbols (id TEXT PRIMARY KEY, name TEXT NOT NULL, qualname TEXT NOT NULL, kind TEXT NOT NULL, file TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, signature TEXT NOT NULL, doc TEXT NOT NULL, exported INTEGER NOT NULL)")
        conn.execute("CREATE TABLE IF NOT EXISTS edges (src_id TEXT NOT NULL, src_file TEXT NOT NULL, dst_name TEXT NOT NULL, kind TEXT NOT NULL, line INTEGER NOT NULL)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_sym_name ON symbols(name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_sym_file ON symbols(file)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_edge_dst ON edges(dst_name)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_edge_src ON edges(src_id)")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_edge_file ON edges(src_file)")
        return conn

    def _iter_source_files(self, root: Path) -> dict[str, tuple[Path, str, float, int]]:
        found: dict[str, tuple[Path, str, float, int]] = {}
        if not root.exists():
            return found
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS and not d.startswith(".codegraph")]
            base = Path(dirpath)
            for fname in filenames:
                fp = base / fname
                lang = LANG_MAP.get(fp.suffix.lower())
                if not lang:
                    continue
                try:
                    st = fp.stat()
                except OSError:
                    continue
                if st.st_size > MAX_FILE_BYTES:
                    continue
                rel = fp.relative_to(root).as_posix()
                found[rel] = (fp, lang, float(st.st_mtime), int(st.st_size))
        return found

    def sync_index(self, root: Path, force: bool = False) -> dict[str, Any]:
        with self._lock:
            disk = self._iter_source_files(root)
            conn = self._connect(root)
            try:
                if force:
                    conn.execute("DELETE FROM files")
                    conn.execute("DELETE FROM symbols")
                    conn.execute("DELETE FROM edges")
                existing = {
                    r["path"]: (float(r["mtime"]), int(r["size"]))
                    for r in conn.execute("SELECT path, mtime, size FROM files").fetchall()
                }
                removed = [p for p in existing if p not in disk]
                for rel in removed:
                    conn.execute("DELETE FROM files WHERE path=?", (rel,))
                    conn.execute("DELETE FROM symbols WHERE file=?", (rel,))
                    conn.execute("DELETE FROM edges WHERE src_file=?", (rel,))

                updated = 0
                for rel, (fp, lang, mtime, size) in disk.items():
                    prev = existing.get(rel)
                    if not force and prev and abs(prev[0] - mtime) < 1e-4 and prev[1] == size:
                        continue
                    try:
                        text = fp.read_text(encoding="utf-8", errors="ignore")
                    except OSError:
                        continue
                    syms, edges = _extract_python(rel, text) if lang == "python" else _extract_brace_lang(rel, text, lang)
                    conn.execute("DELETE FROM symbols WHERE file=?", (rel,))
                    conn.execute("DELETE FROM edges WHERE src_file=?", (rel,))
                    conn.execute(
                        "INSERT OR REPLACE INTO files(path, mtime, size, lang, lines) VALUES(?, ?, ?, ?, ?)",
                        (rel, mtime, size, lang, text.count("\n") + 1),
                    )
                    if syms:
                        conn.executemany("INSERT OR REPLACE INTO symbols VALUES(?,?,?,?,?,?,?,?,?,?)", syms)
                    if edges:
                        conn.executemany("INSERT INTO edges VALUES(?,?,?,?,?)", edges)
                    updated += 1
                conn.commit()
                st = self._status_locked(root, conn, disk)
                st["indexed"] = updated
                st["removed"] = len(removed)
                return st
            finally:
                conn.close()

    def _ensure_synced(self, root: Path) -> sqlite3.Connection:
        conn = self._connect(root)
        count = int(conn.execute("SELECT COUNT(*) FROM files").fetchone()[0])
        if count == 0:
            conn.close()
            self.sync_index(root, force=False)
            return self._connect(root)
        return conn

    def _status_locked(
        self,
        root: Path,
        conn: sqlite3.Connection,
        disk: dict[str, tuple[Path, str, float, int]] | None = None,
    ) -> dict[str, Any]:
        files_rows = conn.execute("SELECT path, mtime, size, lang FROM files").fetchall()
        langs: dict[str, int] = {}
        existing: dict[str, tuple[float, int]] = {}
        for r in files_rows:
            langs[r["lang"]] = langs.get(r["lang"], 0) + 1
            existing[r["path"]] = (float(r["mtime"]), int(r["size"]))
        disk_map = self._iter_source_files(root) if disk is None else disk
        stale = sum(1 for rel in set(existing) | set(disk_map) if (rel not in existing) or (rel not in disk_map) or abs(existing[rel][0] - disk_map[rel][2]) >= 1e-4 or existing[rel][1] != disk_map[rel][3])
        return {
            "root": str(root),
            "dbPath": str(self._db_path(root)),
            "files": len(files_rows),
            "symbols": int(conn.execute("SELECT COUNT(*) FROM symbols").fetchone()[0]),
            "edges": int(conn.execute("SELECT COUNT(*) FROM edges").fetchone()[0]),
            "languages": langs,
            "staleFiles": stale,
            "nativeCliAvailable": self.cli_available(),
            "nativeIndexPresent": (root / ".codegraph").exists(),
        }

    def status(self, root: Path) -> dict[str, Any]:
        with self._lock:
            conn = self._connect(root)
            try:
                return self._status_locked(root, conn)
            finally:
                conn.close()

    def search(self, root: Path, query: str, kind: str = "", file_glob: str = "", limit: int = 25) -> list[dict[str, Any]]:
        tokens = _split_query_tokens(query)
        with self._lock:
            conn = self._ensure_synced(root)
            try:
                rows = conn.execute(
                    "SELECT * FROM symbols WHERE (? = '' OR kind = ?)",
                    (kind.strip().lower(), kind.strip().lower()),
                ).fetchall()
            finally:
                conn.close()
        scored: list[tuple[int, dict[str, Any]]] = []
        q_low = query.strip().lower()
        for r in rows:
            rel = str(r["file"])
            if file_glob and not fnmatch.fnmatch(rel, file_glob):
                continue
            name_low = str(r["name"]).lower()
            qual_low = str(r["qualname"]).lower()
            hay = f"{qual_low} {rel.lower()} {str(r['signature']).lower()} {str(r['doc']).lower()}"
            score = 0
            if q_low and name_low == q_low:
                score += 120
            elif q_low and q_low in name_low:
                score += 70
            elif q_low and q_low in qual_low:
                score += 50
            for tok in tokens:
                if tok == name_low:
                    score += 50
                elif tok in name_low:
                    score += 24
                elif tok in rel.lower():
                    score += 12
                elif tok in hay:
                    score += 6
            if tokens and score == 0:
                continue
            if r["exported"]:
                score += 3
            scored.append(
                (
                    score,
                    {
                        "id": r["id"],
                        "name": r["name"],
                        "qualname": r["qualname"],
                        "kind": r["kind"],
                        "file": rel,
                        "startLine": int(r["start_line"]),
                        "endLine": int(r["end_line"]),
                        "signature": r["signature"],
                        "doc": r["doc"],
                    },
                )
            )
        scored.sort(key=lambda pair: (-pair[0], pair[1]["file"], pair[1]["startLine"]))
        return [item for _, item in scored[: max(1, min(100, limit))]]

    def _callers_for_name(self, root: Path, conn: sqlite3.Connection, target_name: str, limit: int = 30) -> list[dict[str, Any]]:
        rows = conn.execute(
            """
            SELECT e.src_id, e.src_file, e.kind, e.line, s.name AS src_name, s.qualname AS src_qual
            FROM edges e
            LEFT JOIN symbols s ON s.id = e.src_id
            WHERE e.dst_name = ? AND e.kind IN ('calls', 'extends', 'imports')
            ORDER BY e.src_file, e.line
            LIMIT ?
            """,
            (target_name, max(1, min(100, limit))),
        ).fetchall()
        out: list[dict[str, Any]] = []
        line_cache: dict[str, list[str]] = {}
        for r in rows:
            rel = str(r["src_file"])
            if rel not in line_cache:
                line_cache[rel] = _read_lines(root / rel)
            lines = line_cache[rel]
            ln = int(r["line"])
            snippet = lines[ln - 1].strip()[:180] if 1 <= ln <= len(lines) else ""
            out.append(
                {
                    "callerId": r["src_id"],
                    "caller": r["src_qual"] or r["src_name"] or f"{rel}:<module>",
                    "file": rel,
                    "line": ln,
                    "edgeKind": r["kind"],
                    "text": snippet,
                }
            )
        return out

    def get_callers(self, root: Path, symbol: str, limit: int = 30) -> dict[str, Any]:
        clean = symbol.strip().split(".")[-1].split("::")[-1]
        with self._lock:
            conn = self._ensure_synced(root)
            try:
                callers = self._callers_for_name(root, conn, clean, limit=limit)
            finally:
                conn.close()
        return {"symbol": symbol, "count": len(callers), "callers": callers}

    def get_callees(self, root: Path, symbol: str, limit: int = 30) -> dict[str, Any]:
        matches = self.search(root, symbol, limit=5)
        if not matches:
            return {"symbol": symbol, "count": 0, "callees": []}
        src_ids = [m["id"] for m in matches if m["name"].lower() == symbol.strip().split(".")[-1].lower()] or [matches[0]["id"]]
        with self._lock:
            conn = self._connect(root)
            try:
                placeholders = ",".join("?" for _ in src_ids)
                rows = conn.execute(
                    f"SELECT DISTINCT dst_name, kind, line, src_file FROM edges WHERE src_id IN ({placeholders}) ORDER BY line LIMIT ?",
                    (*src_ids, max(1, min(100, limit))),
                ).fetchall()
            finally:
                conn.close()
        callees = [{"name": r["dst_name"], "kind": r["kind"], "file": r["src_file"], "line": int(r["line"])} for r in rows]
        return {"symbol": matches[0]["qualname"], "count": len(callees), "callees": callees}

    def impact(self, root: Path, target: str, depth: int = 2) -> dict[str, Any]:
        max_depth = max(1, min(4, int(depth or 2)))
        seed_name = target.strip().split(".")[-1].split("::")[-1]
        visited_names: set[str] = {seed_name}
        impacted_files: set[str] = set()
        impacted_symbols: list[dict[str, Any]] = []
        queue: deque[tuple[str, int]] = deque([(seed_name, 0)])
        with self._lock:
            conn = self._ensure_synced(root)
            try:
                while queue:
                    cur_name, d = queue.popleft()
                    if d >= max_depth:
                        continue
                    for c in self._callers_for_name(root, conn, cur_name, limit=40):
                        impacted_files.add(c["file"])
                        caller_simple = str(c["caller"]).split(".")[-1].split("::")[-1]
                        impacted_symbols.append({**c, "depth": d + 1})
                        if caller_simple and caller_simple != "<module>" and caller_simple not in visited_names:
                            visited_names.add(caller_simple)
                            queue.append((caller_simple, d + 1))
            finally:
                conn.close()
        files_sorted = sorted(impacted_files)
        tests = [f for f in files_sorted if "test" in f.lower() or "spec" in f.lower()]
        return {
            "target": target,
            "depth": max_depth,
            "impactedFiles": files_sorted,
            "affectedTests": tests,
            "hops": impacted_symbols[:80],
        }

    def node_detail(self, root: Path, target: str, max_lines: int = 160) -> dict[str, Any]:
        clean = target.strip().replace("\\", "/")
        fp = (root / clean).resolve()
        try:
            fp.relative_to(root.resolve())
            if fp.is_file():
                rel = fp.relative_to(root.resolve()).as_posix()
                with self._lock:
                    conn = self._ensure_synced(root)
                    try:
                        syms = [dict(r) for r in conn.execute("SELECT name, qualname, kind, start_line, end_line, signature FROM symbols WHERE file=? ORDER BY start_line", (rel,)).fetchall()]
                    finally:
                        conn.close()
                return {
                    "type": "file",
                    "file": rel,
                    "symbols": syms,
                    "source": _format_source_slice(fp, 1, max_lines, max_lines=max_lines),
                }
        except ValueError:
            pass
        matches = self.search(root, clean, limit=5)
        if not matches:
            return {"found": False, "target": target}
        sym = matches[0]
        callers = self.get_callers(root, sym["name"], limit=20)["callers"]
        callees = self.get_callees(root, sym["name"], limit=20)["callees"]
        return {
            "found": True,
            "type": "symbol",
            "symbol": sym,
            "source": _format_source_slice(root / sym["file"], sym["startLine"], sym["endLine"], max_lines=max_lines),
            "callers": callers,
            "callees": callees,
        }

    def _try_native_explore(self, root: Path, query: str) -> str | None:
        if not (self._prefer_native_cli and self.cli_available() and (root / ".codegraph").exists()):
            return None
        kwargs: dict[str, Any] = {
            "capture_output": True,
            "text": True,
            "encoding": "utf-8",
            "errors": "ignore",
            "timeout": 8,
            "cwd": str(root),
        }
        if sys.platform == "win32":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        try:
            proc = subprocess.run(["codegraph", "explore", query], **kwargs)
            if proc.returncode == 0 and proc.stdout.strip():
                return proc.stdout.strip()[:22000]
        except Exception:
            return None
        return None

    def explore(self, root: Path, query: str, max_nodes: int = 8, max_source_lines: int = 260) -> str:
        native = self._try_native_explore(root, query)
        if native:
            return f"<!-- backend: codegraph-cli -->\n{native}"

        matches = self.search(root, query, limit=max_nodes)
        if not matches:
            st = self.status(root)
            return f"No matching symbols found for '{query}' (indexed files: {st['files']}, symbols: {st['symbols']})."

        parts = [f"## CodeGraph Explore: `{query}`"]
        used_lines = 0
        grouped: dict[str, list[dict[str, Any]]] = {}
        for m in matches:
            grouped.setdefault(m["file"], []).append(m)

        parts.append("\n### Matched Symbols & Source")
        for rel, items in grouped.items():
            parts.append(f"\n#### `{rel}`")
            for sym in items:
                remaining = max(12, max_source_lines - used_lines)
                if used_lines >= max_source_lines:
                    parts.append(f"- `{sym['qualname']}` ({sym['kind']}, L{sym['startLine']}-{sym['endLine']}): `{sym['signature']}`")
                    continue
                span = min(remaining, 60)
                src = _format_source_slice(root / rel, sym["startLine"], sym["endLine"], max_lines=span)
                used_lines += src.count("\n") + 1
                parts.append(f"**{sym['qualname']}** ({sym['kind']}, L{sym['startLine']}-{sym['endLine']})\n```\n{src}\n```")

        primary = matches[0]
        callers = self.get_callers(root, primary["name"], limit=12)["callers"]
        callees = self.get_callees(root, primary["name"], limit=12)["callees"]
        if callers or callees:
            parts.append(f"\n### Relationships (`{primary['qualname']}`)")
            if callers:
                parts.append("Callers / References:")
                for c in callers[:10]:
                    parts.append(f"- `{c['caller']}` ({c['file']}:{c['line']}): `{c['text']}`")
            if callees:
                parts.append("Callees:")
                parts.append("- " + ", ".join(f"`{c['name']}`" for c in callees[:12]))

        imp = self.impact(root, primary["name"], depth=2)
        if imp["impactedFiles"]:
            parts.append(f"\n### Blast Radius ({len(imp['impactedFiles'])} files, depth 2)")
            parts.append("- Files: " + ", ".join(f"`{f}`" for f in imp["impactedFiles"][:15]))
            if imp["affectedTests"]:
                parts.append("- Tests: " + ", ".join(f"`{f}`" for f in imp["affectedTests"][:8]))
        return "\n".join(parts)


def build_codegraph_tools(mgr: CodeGraphManager) -> list[ToolDef]:
    async def _explore(args: dict[str, Any], ctx: ToolContext) -> str:
        root = mgr.resolve_root(args.get("project_path"))
        return mgr.explore(root, str(args.get("query") or ""), max_nodes=int(args.get("max_nodes") or 8))

    async def _search(args: dict[str, Any], ctx: ToolContext) -> str:
        root = mgr.resolve_root(args.get("project_path"))
        items = mgr.search(
            root,
            str(args.get("query") or ""),
            kind=str(args.get("kind") or ""),
            file_glob=str(args.get("file_glob") or ""),
            limit=int(args.get("limit") or 25),
        )
        return json.dumps({"count": len(items), "symbols": items}, ensure_ascii=False)

    async def _callers(args: dict[str, Any], ctx: ToolContext) -> str:
        root = mgr.resolve_root(args.get("project_path"))
        return json.dumps(mgr.get_callers(root, str(args.get("symbol") or ""), limit=int(args.get("limit") or 30)), ensure_ascii=False)

    async def _callees(args: dict[str, Any], ctx: ToolContext) -> str:
        root = mgr.resolve_root(args.get("project_path"))
        return json.dumps(mgr.get_callees(root, str(args.get("symbol") or ""), limit=int(args.get("limit") or 30)), ensure_ascii=False)

    async def _impact(args: dict[str, Any], ctx: ToolContext) -> str:
        root = mgr.resolve_root(args.get("project_path"))
        return json.dumps(mgr.impact(root, str(args.get("target") or ""), depth=int(args.get("depth") or 2)), ensure_ascii=False)

    async def _node(args: dict[str, Any], ctx: ToolContext) -> str:
        root = mgr.resolve_root(args.get("project_path"))
        return json.dumps(mgr.node_detail(root, str(args.get("target") or "")), ensure_ascii=False)

    async def _status(args: dict[str, Any], ctx: ToolContext) -> str:
        root = mgr.resolve_root(args.get("project_path"))
        return json.dumps(mgr.status(root), ensure_ascii=False)

    async def _index(args: dict[str, Any], ctx: ToolContext) -> str:
        root = mgr.resolve_root(args.get("project_path"))
        return json.dumps(mgr.sync_index(root, force=bool(args.get("force", False))), ensure_ascii=False)

    opt_path = {"type": "string", "description": "Optional project directory inside authorized workdirs."}
    return [
        ToolDef(
            name="codegraph_explore",
            description="PRIMARY structural code intelligence tool. Returns ranked symbols with verbatim line-numbered source, callers/callees, and blast-radius summary in one call. Prefer this over grep/read loops for architecture, call flow, or symbol lookup.",
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Natural language question or symbol/file names."},
                    "project_path": opt_path,
                    "max_nodes": {"type": "integer", "description": "Maximum matched symbols (default 8)."},
                },
                "required": ["query"],
            },
            classify_risk=always_auto,
            handler=_explore,
        ),
        ToolDef(
            name="codegraph_search",
            description="Search indexed code symbols by name, path, signature, or docstring.",
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "kind": {"type": "string", "description": "Optional filter: function, method, class, interface, type."},
                    "file_glob": {"type": "string"},
                    "limit": {"type": "integer"},
                    "project_path": opt_path,
                },
                "required": ["query"],
            },
            classify_risk=always_auto,
            handler=_search,
        ),
        ToolDef(
            name="codegraph_callers",
            description="List callers, references, imports, or subclasses of a symbol with exact line numbers.",
            parameters={"type": "object", "properties": {"symbol": {"type": "string"}, "limit": {"type": "integer"}, "project_path": opt_path}, "required": ["symbol"]},
            classify_risk=always_auto,
            handler=_callers,
        ),
        ToolDef(
            name="codegraph_callees",
            description="List symbols called by a given function, method, or class.",
            parameters={"type": "object", "properties": {"symbol": {"type": "string"}, "limit": {"type": "integer"}, "project_path": opt_path}, "required": ["symbol"]},
            classify_risk=always_auto,
            handler=_callees,
        ),
        ToolDef(
            name="codegraph_impact",
            description="Compute multi-hop blast radius (impacted files, symbols, and tests) before modifying a symbol.",
            parameters={"type": "object", "properties": {"target": {"type": "string"}, "depth": {"type": "integer"}, "project_path": opt_path}, "required": ["target"]},
            classify_risk=always_auto,
            handler=_impact,
        ),
        ToolDef(
            name="codegraph_node",
            description="Return line-numbered source, signature, callers, and callees for one symbol or file.",
            parameters={"type": "object", "properties": {"target": {"type": "string"}, "project_path": opt_path}, "required": ["target"]},
            classify_risk=always_auto,
            handler=_node,
        ),
        ToolDef(
            name="codegraph_status",
            description="Return CodeGraph index statistics, stale file count, and native CLI status.",
            parameters={"type": "object", "properties": {"project_path": opt_path}},
            classify_risk=always_auto,
            handler=_status,
        ),
        ToolDef(
            name="codegraph_index",
            description="Incrementally sync or force rebuild the SQLite AST code graph for a project.",
            parameters={"type": "object", "properties": {"force": {"type": "boolean"}, "project_path": opt_path}},
            classify_risk=always_auto,
            handler=_index,
        ),
    ]
