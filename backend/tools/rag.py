"""Local hybrid RAG knowledge base using SQLite FTS5 (CJK bigrams) and RRF vector search."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import sqlite3
import threading
import time
import zlib
from pathlib import Path
from typing import Any

import httpx
import numpy as np

try:
    from sklearn.feature_extraction.text import HashingVectorizer
except ImportError:
    HashingVectorizer = None  # type: ignore[assignment]

from ..config import ConfigManager
from ..store import Store
from .filesystem import resolve_authorized_path
from .registry import RiskAssessment, ToolContext, ToolDef, always_auto

SKIP_DIRS = frozenset({".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".pytest_cache"})
TEXT_EXTS = frozenset(
    {
        ".md",
        ".txt",
        ".py",
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".json",
        ".yaml",
        ".yml",
        ".toml",
        ".go",
        ".c",
        ".cpp",
        ".h",
        ".java",
        ".rs",
        ".tex",
        ".csv",
        ".tsv",
        ".sql",
        ".sh",
        ".ps1",
    }
)
SUPPORTED_EXTS = TEXT_EXTS | frozenset({".pdf", ".docx"})
MAX_FILE_BYTES = 20 * 1024 * 1024
CHUNK_CHARS = 800
CHUNK_OVERLAP = 120
VECTOR_DIM = 512

_CJK_SEQ_RE = re.compile(r"[\u4e00-\u9fff]+")
_WORD_RE = re.compile(r"[A-Za-z0-9_]{2,}")


def _tokenize_for_fts(text: str) -> str:
    """Produce space-separated English tokens and CJK character bigrams for FTS5."""
    tokens: list[str] = []
    for w in _WORD_RE.findall(text.lower()):
        tokens.append(w)
    for seq in _CJK_SEQ_RE.findall(text):
        if len(seq) == 1:
            tokens.append(seq)
        else:
            for i in range(len(seq) - 1):
                tokens.append(seq[i : i + 2])
    return " ".join(tokens)


def _fts_query(query: str) -> str:
    toks = _tokenize_for_fts(query).split()
    seen: list[str] = []
    for t in toks:
        if t not in seen:
            seen.append(t)
        if len(seen) >= 24:
            break
    if not seen:
        return ""
    return " OR ".join(f'"{t}"' for t in seen)


def _chunk_text_with_lines(lines: list[str], base_line: int = 1) -> list[tuple[int, int, str]]:
    if not lines:
        return []
    chunks: list[tuple[int, int, str]] = []
    buf: list[str] = []
    buf_len = 0
    start_idx = 0
    i = 0
    while i < len(lines):
        ln = lines[i]
        buf.append(ln)
        buf_len += len(ln) + 1
        if buf_len >= CHUNK_CHARS or i == len(lines) - 1:
            content = "\n".join(buf).strip()
            if content:
                chunks.append((base_line + start_idx, base_line + i, content))
            if i == len(lines) - 1:
                break
            # Overlap trailing characters for continuity across chunk boundaries.
            overlap_lines = 0
            overlap_len = 0
            for j in range(len(buf) - 1, -1, -1):
                overlap_len += len(buf[j]) + 1
                overlap_lines += 1
                if overlap_len >= CHUNK_OVERLAP or overlap_lines >= len(buf) - 1:
                    break
            next_start = max(start_idx + 1, i - overlap_lines + 1)
            buf = lines[next_start : i + 1]
            buf_len = sum(len(x) + 1 for x in buf)
            start_idx = next_start
        i += 1
    return chunks


def _extract_file_chunks(path: Path) -> tuple[str, list[tuple[int, int, int, str]]]:
    """Return (doc_type, [(page, start_line, end_line, content), ...])."""
    ext = path.suffix.lower()
    if ext == ".pdf":
        import fitz

        out: list[tuple[int, int, int, str]] = []
        doc = fitz.open(str(path))
        try:
            for p_idx, page in enumerate(doc, 1):
                text = page.get_text("text") or ""
                lines = [ln for ln in text.splitlines() if ln.strip()]
                if not lines:
                    continue
                for s_ln, e_ln, content in _chunk_text_with_lines(lines, base_line=1):
                    out.append((p_idx, s_ln, e_ln, content))
        finally:
            doc.close()
        return "pdf", out

    if ext == ".docx":
        from docx import Document

        doc = Document(str(path))
        lines = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
        return "docx", [(0, s, e, c) for s, e, c in _chunk_text_with_lines(lines, base_line=1)]

    raw = path.read_bytes()
    text = ""
    for enc in ("utf-8-sig", "utf-8", "gb18030", "latin-1"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    lines = text.splitlines()
    doc_type = "md" if ext == ".md" else ("txt" if ext == ".txt" else ext.lstrip("."))
    return doc_type, [(0, s, e, c) for s, e, c in _chunk_text_with_lines(lines, base_line=1)]


def _format_citation(file_path: str, doc_type: str, page: int, start_line: int, end_line: int) -> str:
    name = Path(file_path).name
    if doc_type == "pdf" and page > 0:
        return f"{name}#p.{page}"
    if doc_type == "docx":
        return f"{name}#¶{start_line}-{end_line}"
    if start_line > 0:
        return f"{name}:L{start_line}" if start_line == end_line else f"{name}:L{start_line}-L{end_line}"
    return name


class RAGManager:
    """Incremental SQLite FTS5 + dense vector hybrid search over local folders."""

    CONFIG_KEY = "rag_config_v1"

    def __init__(self, store: Store, config_mgr: ConfigManager) -> None:
        self.store = store
        self.config_mgr = config_mgr
        self.db_path = self.store.data_dir / "rag_index.db"
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False, timeout=15.0)
        self._conn.row_factory = sqlite3.Row
        self._hash_vec = (
            HashingVectorizer(
                analyzer="char_wb",
                ngram_range=(2, 4),
                n_features=VECTOR_DIM,
                norm="l2",
                alternate_sign=False,
                dtype=np.float32,
            )
            if HashingVectorizer is not None
            else None
        )
        self._st_model: Any = None
        self._st_name: str = ""
        self._vec_cache: tuple[np.ndarray, list[str], dict[int, tuple[np.ndarray, np.ndarray]]] | None = None
        self._init_schema()

    def _invalidate_cache(self) -> None:
        self._vec_cache = None

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute("PRAGMA journal_mode=WAL")
            cur.execute("PRAGMA synchronous=NORMAL")
            cur.execute("PRAGMA busy_timeout=15000")
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS rag_files (
                    path TEXT PRIMARY KEY,
                    root TEXT NOT NULL,
                    doc_type TEXT NOT NULL,
                    mtime REAL NOT NULL,
                    size INTEGER NOT NULL,
                    sha256 TEXT NOT NULL,
                    chunk_count INTEGER NOT NULL,
                    indexed_at INTEGER NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS rag_chunks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    file_path TEXT NOT NULL,
                    doc_type TEXT NOT NULL,
                    page INTEGER NOT NULL,
                    start_line INTEGER NOT NULL,
                    end_line INTEGER NOT NULL,
                    content TEXT NOT NULL,
                    vec BLOB NOT NULL
                )
                """
            )
            cur.execute("CREATE INDEX IF NOT EXISTS idx_rag_chunks_file ON rag_chunks(file_path)")
            cur.execute("CREATE VIRTUAL TABLE IF NOT EXISTS rag_fts USING fts5(chunk_id UNINDEXED, file_path, tokens)")
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def get_config(self) -> dict[str, Any]:
        raw = self.store.local_get_json(self.CONFIG_KEY) or {}
        roots = raw.get("roots")
        if not isinstance(roots, list):
            roots = []
        mode = str(raw.get("embedMode") or "local_hash")
        if mode not in ("local_hash", "provider_api", "sentence_transformers"):
            mode = "local_hash"
        return {
            "roots": [str(Path(r).expanduser().resolve()) for r in roots if str(r).strip()],
            "embedMode": mode,
            "embedModel": str(raw.get("embedModel") or ""),
        }

    def update_config(self, payload: dict[str, Any]) -> dict[str, Any]:
        cfg = self.get_config()
        if "roots" in payload and isinstance(payload["roots"], list):
            out: list[str] = []
            for r in payload["roots"]:
                s = str(r).strip()
                if not s:
                    continue
                p = str(Path(s).expanduser().resolve())
                if p not in out:
                    out.append(p)
            cfg["roots"] = out
        if "embedMode" in payload:
            m = str(payload["embedMode"]).strip()
            if m in ("local_hash", "provider_api", "sentence_transformers"):
                cfg["embedMode"] = m
        if "embedModel" in payload:
            cfg["embedModel"] = str(payload["embedModel"] or "").strip()
        self.store.local_set_json(self.CONFIG_KEY, cfg)
        return cfg

    def status(self) -> dict[str, Any]:
        cfg = self.get_config()
        with self._lock:
            files = int(self._conn.execute("SELECT COUNT(*) FROM rag_files").fetchone()[0])
            chunks = int(self._conn.execute("SELECT COUNT(*) FROM rag_chunks").fetchone()[0])
            last_row = self._conn.execute("SELECT MAX(indexed_at) FROM rag_files").fetchone()
            last_at = int(last_row[0]) if last_row and last_row[0] else 0
        return {
            **cfg,
            "fileCount": files,
            "chunkCount": chunks,
            "lastIndexedAt": last_at,
        }

    def clear_index(self) -> dict[str, Any]:
        with self._lock:
            self._conn.execute("DELETE FROM rag_fts")
            self._conn.execute("DELETE FROM rag_chunks")
            self._conn.execute("DELETE FROM rag_files")
            self._conn.commit()
            self._invalidate_cache()
        return self.status()

    def _embed_local_hash(self, texts: list[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, VECTOR_DIM), dtype=np.float32)
        if self._hash_vec is not None:
            return self._hash_vec.transform(texts).toarray().astype(np.float32)
        # Pure-NumPy char_wb (2,4) hashing fallback for compact standalone bundles without scikit-learn.
        mat = np.zeros((len(texts), VECTOR_DIM), dtype=np.float32)
        for row_idx, raw in enumerate(texts):
            row = mat[row_idx]
            for token in raw.lower().split():
                padded = f" {token} "
                n = len(padded)
                for k in (2, 3, 4):
                    for i in range(max(0, n - k + 1)):
                        bucket = zlib.crc32(padded[i : i + k].encode("utf-8")) % VECTOR_DIM
                        row[bucket] += 1.0
            norm = float(np.linalg.norm(row))
            if norm > 0.0:
                row /= norm
        return mat

    def _embed_texts(self, texts: list[str], cfg: dict[str, Any]) -> np.ndarray:
        if not texts:
            return np.zeros((0, VECTOR_DIM), dtype=np.float32)
        mode = cfg.get("embedMode", "local_hash")
        if mode == "sentence_transformers":
            from sentence_transformers import SentenceTransformer

            model_name = cfg.get("embedModel") or "BAAI/bge-small-zh-v1.5"
            if self._st_model is None or self._st_name != model_name:
                self._st_model = SentenceTransformer(model_name)
                self._st_name = model_name
            vecs = self._st_model.encode(texts, normalize_embeddings=True, show_progress_bar=False)
            return np.asarray(vecs, dtype=np.float32)
        if mode == "provider_api":
            prov, _ = self.config_mgr.resolve_llm()
            if prov and prov.kind != "anthropic" and prov.base_url:
                base = prov.base_url.rstrip("/")
                endpoint = base + "/embeddings" if base.endswith("/v1") or base.endswith("/openai") else base + "/v1/embeddings"
                headers = {"Content-Type": "application/json"}
                if prov.api_key:
                    headers["Authorization"] = f"Bearer {prov.api_key}"
                emb_model = cfg.get("embedModel") or "text-embedding-3-small"
                with httpx.Client(timeout=45.0) as client:
                    resp = client.post(endpoint, headers=headers, json={"model": emb_model, "input": texts})
                    resp.raise_for_status()
                    data = resp.json().get("data") or []
                arr = np.asarray([d["embedding"] for d in data], dtype=np.float32)
                norms = np.linalg.norm(arr, axis=1, keepdims=True)
                norms[norms == 0] = 1.0
                return arr / norms
        return self._embed_local_hash(texts)

    def _delete_file_locked(self, file_path: str) -> None:
        self._conn.execute("DELETE FROM rag_fts WHERE file_path=?", (file_path,))
        self._conn.execute("DELETE FROM rag_chunks WHERE file_path=?", (file_path,))
        self._conn.execute("DELETE FROM rag_files WHERE path=?", (file_path,))

    def _index_directory_sync(self, directory: str | None = None) -> dict[str, Any]:
        t0 = time.monotonic()
        cfg = self.get_config()
        if directory and str(directory).strip():
            roots = [str(Path(directory).expanduser().resolve())]
        else:
            roots = list(cfg["roots"])
        if not roots:
            return {"indexedFiles": 0, "skippedFiles": 0, "removedFiles": 0, "totalChunks": 0, "durationMs": 0}

        indexed = 0
        skipped = 0
        removed = 0
        seen_paths: set[str] = set()

        for root_str in roots:
            root = Path(root_str)
            if not root.exists():
                continue
            file_list: list[Path] = []
            if root.is_file():
                if root.suffix.lower() in SUPPORTED_EXTS:
                    file_list.append(root)
            else:
                for cur, dirs, files in os.walk(root):
                    dirs[:] = [d for d in sorted(dirs) if d not in SKIP_DIRS]
                    for fn in sorted(files):
                        fp = Path(cur) / fn
                        if fp.suffix.lower() in SUPPORTED_EXTS:
                            file_list.append(fp)

            for fp in file_list:
                try:
                    st = fp.stat()
                except OSError:
                    continue
                if st.st_size == 0 or st.st_size > MAX_FILE_BYTES:
                    continue
                key = str(fp.resolve())
                seen_paths.add(key)

                with self._lock:
                    row = self._conn.execute("SELECT mtime, size, sha256 FROM rag_files WHERE path=?", (key,)).fetchone()
                if row and float(row["mtime"]) == st.st_mtime and int(row["size"]) == st.st_size:
                    skipped += 1
                    continue
                try:
                    sha = hashlib.sha256(fp.read_bytes()).hexdigest()
                except OSError:
                    continue
                if row and row["sha256"] == sha:
                    with self._lock:
                        self._conn.execute(
                            "UPDATE rag_files SET mtime=?, size=? WHERE path=?",
                            (st.st_mtime, st.st_size, key),
                        )
                        self._conn.commit()
                    skipped += 1
                    continue

                try:
                    doc_type, raw_chunks = _extract_file_chunks(fp)
                except Exception:
                    continue
                if not raw_chunks:
                    with self._lock:
                        self._delete_file_locked(key)
                        self._conn.commit()
                    continue

                texts = [c[3] for c in raw_chunks]
                try:
                    vecs = self._embed_texts(texts, cfg)
                except Exception:
                    vecs = self._embed_local_hash(texts)

                ts = int(time.time() * 1000)
                with self._lock:
                    self._delete_file_locked(key)
                    for idx, (page, s_ln, e_ln, content) in enumerate(raw_chunks):
                        vec_blob = vecs[idx].astype(np.float32).tobytes()
                        cur = self._conn.execute(
                            """
                            INSERT INTO rag_chunks(file_path, doc_type, page, start_line, end_line, content, vec)
                            VALUES(?, ?, ?, ?, ?, ?, ?)
                            """,
                            (key, doc_type, page, s_ln, e_ln, content, vec_blob),
                        )
                        cid = cur.lastrowid
                        tokens = _tokenize_for_fts(content)
                        self._conn.execute(
                            "INSERT INTO rag_fts(chunk_id, file_path, tokens) VALUES(?, ?, ?)",
                            (cid, key, tokens),
                        )
                    self._conn.execute(
                        """
                        INSERT INTO rag_files(path, root, doc_type, mtime, size, sha256, chunk_count, indexed_at)
                        VALUES(?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (key, root_str, doc_type, st.st_mtime, st.st_size, sha, len(raw_chunks), ts),
                    )
                    self._conn.commit()
                indexed += 1

        # Remove stale records belonging to indexed roots that no longer exist on disk.
        root_set = set(roots)
        with self._lock:
            existing = self._conn.execute("SELECT path, root FROM rag_files").fetchall()
            for r in existing:
                if r["root"] in root_set and r["path"] not in seen_paths:
                    self._delete_file_locked(r["path"])
                    removed += 1
            if removed:
                self._conn.commit()
            if indexed or removed:
                self._invalidate_cache()
            total_chunks = int(self._conn.execute("SELECT COUNT(*) FROM rag_chunks").fetchone()[0])

        dur = int((time.monotonic() - t0) * 1000)
        return {
            "indexedFiles": indexed,
            "skippedFiles": skipped,
            "removedFiles": removed,
            "totalChunks": total_chunks,
            "durationMs": dur,
        }

    async def index_directory(self, directory: str | None = None) -> dict[str, Any]:
        return await asyncio.to_thread(self._index_directory_sync, directory)

    def _load_vec_cache_locked(self) -> tuple[np.ndarray, list[str], dict[int, tuple[np.ndarray, np.ndarray]]]:
        """Cache chunk IDs, lowercased paths, and dimension-grouped float32 matrices for BLAS search."""
        if self._vec_cache is not None:
            return self._vec_cache
        rows = self._conn.execute("SELECT id, file_path, vec FROM rag_chunks").fetchall()
        if not rows:
            empty = (np.zeros(0, dtype=np.int64), [], {})
            self._vec_cache = empty
            return empty
        ids_list: list[int] = []
        paths_lower: list[str] = []
        by_dim: dict[int, tuple[list[int], list[np.ndarray]]] = {}
        for idx, r in enumerate(rows):
            ids_list.append(int(r["id"]))
            paths_lower.append(str(r["file_path"]).lower())
            v = np.frombuffer(r["vec"], dtype=np.float32)
            dim = int(v.shape[0])
            bucket = by_dim.get(dim)
            if bucket is None:
                bucket = ([], [])
                by_dim[dim] = bucket
            bucket[0].append(idx)
            bucket[1].append(v)
        grouped: dict[int, tuple[np.ndarray, np.ndarray]] = {
            dim: (np.asarray(idxs, dtype=np.int64), np.vstack(vecs))
            for dim, (idxs, vecs) in by_dim.items()
            if vecs
        }
        cache = (np.asarray(ids_list, dtype=np.int64), paths_lower, grouped)
        self._vec_cache = cache
        return cache

    def _search_sync(self, query: str, top_k: int = 6, path_filter: str = "") -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return []
        top_k = max(1, min(20, int(top_k)))
        cfg = self.get_config()
        pf = path_filter.strip().lower()

        # 1. Sparse FTS5 BM25 ranking
        fts_ranks: dict[int, int] = {}
        fts_q = _fts_query(q)
        with self._lock:
            if fts_q:
                try:
                    rows = self._conn.execute(
                        "SELECT chunk_id, file_path FROM rag_fts WHERE rag_fts MATCH ? ORDER BY bm25(rag_fts) LIMIT 60",
                        (fts_q,),
                    ).fetchall()
                    rank = 0
                    for r in rows:
                        if pf and pf not in str(r["file_path"]).lower():
                            continue
                        fts_ranks[int(r["chunk_id"])] = rank
                        rank += 1
                        if rank >= 30:
                            break
                except sqlite3.OperationalError:
                    pass

            chunk_ids, paths_lower, grouped = self._load_vec_cache_locked()

        if chunk_ids.size == 0:
            return []

        if pf:
            allowed_mask = np.fromiter((pf in p for p in paths_lower), dtype=bool, count=len(paths_lower))
            if not np.any(allowed_mask):
                return []
        else:
            allowed_mask = None

        # 2. Vectorized dense cosine similarity ranking (single BLAS matvec)
        try:
            q_vec = self._embed_texts([q], cfg)[0]
        except Exception:
            q_vec = self._embed_local_hash([q])[0]

        q_dim = int(q_vec.shape[0])
        vec_ranks: dict[int, int] = {}
        if q_dim in grouped:
            row_idxs, mat = grouped[q_dim]
            if allowed_mask is not None:
                sub_mask = allowed_mask[row_idxs]
                row_idxs = row_idxs[sub_mask]
                mat = mat[sub_mask]
            if row_idxs.size > 0:
                scores = mat @ q_vec
                take = min(30, int(scores.shape[0]))
                if take < scores.shape[0]:
                    top_local = np.argpartition(-scores, take - 1)[:take]
                    top_local = top_local[np.argsort(-scores[top_local], kind="stable")]
                else:
                    top_local = np.argsort(-scores, kind="stable")
                for rank, li in enumerate(top_local):
                    vec_ranks[int(chunk_ids[int(row_idxs[int(li)])])] = rank

        # 3. Reciprocal Rank Fusion (k=60)
        k = 60.0
        fused: list[tuple[float, int]] = []
        candidates = set(fts_ranks.keys()) | set(vec_ranks.keys())
        for cid in candidates:
            s = 0.0
            if cid in fts_ranks:
                s += 1.0 / (k + fts_ranks[cid])
            if cid in vec_ranks:
                s += 1.0 / (k + vec_ranks[cid])
            fused.append((s, cid))
        fused.sort(key=lambda x: -x[0])

        top_pairs = fused[:top_k]
        if not top_pairs:
            return []

        # 4. Fetch full text payload only for the final top_k chunks
        wanted_ids = [cid for _, cid in top_pairs]
        placeholders = ",".join("?" for _ in wanted_ids)
        with self._lock:
            detail_rows = self._conn.execute(
                f"SELECT id, file_path, doc_type, page, start_line, end_line, content FROM rag_chunks WHERE id IN ({placeholders})",
                wanted_ids,
            ).fetchall()
        row_map = {int(r["id"]): r for r in detail_rows}

        out: list[dict[str, Any]] = []
        for score, cid in top_pairs:
            r = row_map.get(cid)
            if r is None:
                continue
            cite = _format_citation(r["file_path"], r["doc_type"], int(r["page"]), int(r["start_line"]), int(r["end_line"]))
            out.append(
                {
                    "file": r["file_path"],
                    "citation": cite,
                    "docType": r["doc_type"],
                    "page": int(r["page"]),
                    "startLine": int(r["start_line"]),
                    "endLine": int(r["end_line"]),
                    "score": round(score, 5),
                    "snippet": str(r["content"])[:900],
                }
            )
        return out

    async def search(self, query: str, top_k: int = 6, path_filter: str = "") -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._search_sync, query, top_k, path_filter)

    def prompt_index(self) -> str:
        st = self.status()
        if st["fileCount"] == 0:
            return ""
        roots = ", ".join(sorted({Path(r).name for r in st["roots"] if str(r).strip()})[:5])
        return f"本地知识库 RAG 已启用（目录：{roots}），涉及资料问答时优先调用 rag_search 获取带页码或行号的原文证据，如需统计请调用 rag_status。"


def build_rag_tools(mgr: RAGManager) -> list[ToolDef]:
    async def _rag_search(args: dict[str, Any], ctx: ToolContext) -> str:
        query = str(args.get("query") or "").strip()
        if not query:
            raise ValueError("query is required")
        top_k = max(1, min(20, int(args.get("top_k") or 6)))
        pf = str(args.get("path_filter") or "")
        hits = await mgr.search(query, top_k=top_k, path_filter=pf)
        return json.dumps({"query": query, "count": len(hits), "results": hits}, ensure_ascii=False)

    async def _rag_status(args: dict[str, Any], ctx: ToolContext) -> str:
        return json.dumps(mgr.status(), ensure_ascii=False)

    def _classify_index(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
        raw_dir = str(args.get("directory") or "").strip()
        if raw_dir:
            target = resolve_authorized_path(raw_dir, ctx.agent_cfg.workdirs)
            desc = str(target)
        else:
            roots = mgr.get_config()["roots"]
            desc = ", ".join(roots) if roots else "未配置索引目录"
        return RiskAssessment(level="medium", title="更新本地知识库索引", summary=f"目录：{desc}")

    async def _rag_index(args: dict[str, Any], ctx: ToolContext) -> str:
        raw_dir = str(args.get("directory") or "").strip()
        if raw_dir:
            target = str(resolve_authorized_path(raw_dir, ctx.agent_cfg.workdirs))
            res = await mgr.index_directory(target)
        else:
            res = await mgr.index_directory(None)
        return json.dumps(res, ensure_ascii=False)

    return [
        ToolDef(
            name="rag_search",
            description="Hybrid search (SQLite FTS5 BM25 + vector RRF) across the local RAG knowledge base, returning exact PDF page or code line citations.",
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search question or keywords."},
                    "top_k": {"type": "integer", "description": "Number of chunks to return (1-20, default 6)."},
                    "path_filter": {"type": "string", "description": "Optional filename/path substring filter."},
                },
                "required": ["query"],
            },
            classify_risk=always_auto,
            handler=_rag_search,
            source="rag",
        ),
        ToolDef(
            name="rag_status",
            description="Check indexed RAG knowledge base folders, file count, chunk count, and embedding mode.",
            parameters={"type": "object", "properties": {}},
            classify_risk=always_auto,
            handler=_rag_status,
            source="rag",
        ),
        ToolDef(
            name="rag_index",
            description="Incrementally index a local authorized folder into the RAG knowledge base (requires user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "directory": {"type": "string", "description": "Optional authorized folder path (defaults to configured RAG roots)."},
                },
            },
            classify_risk=_classify_index,
            handler=_rag_index,
            source="rag",
        ),
    ]
