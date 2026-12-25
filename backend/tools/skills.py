"""Dynamic SKILL.md loader, CRUD/install manager, and Agent skill tools."""

from __future__ import annotations

import base64
import io
import json
import re
import shutil
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx

from .humanizer import HUMANIZER_SKILL_CONTENT
from .registry import ToolContext, ToolDef, always_auto

SAFE_SKILL_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

DEFAULT_SKILL_CONTENT = """---
name: research-report
description: Conduct structured multi-source research and produce a cited Markdown report.
enabled: true
---
# Structured Research Workflow

1. Clarify the core question and list 2-4 sub-questions to verify.
2. Call `web_search` in parallel across distinct keywords and `fs_search` if local materials exist.
3. Fetch primary sources with `web_fetch` or read local files with `fs_read` before citing claims.
4. Separate verified facts (with inline URLs or file paths) from assumptions or open questions.
5. Deliver a concise conclusion first, followed by evidence, comparison table, and next actions.
"""

BUILTIN_SKILL_TEMPLATES: list[dict[str, str]] = [
    {
        "id": "research-report",
        "name": "多源调研报告",
        "category": "研究分析",
        "description": "多源并行检索、交叉核验原始来源并输出带引用的结构化调研报告。",
        "raw": DEFAULT_SKILL_CONTENT,
    },
    {
        "id": "humanizer",
        "name": "去 AI 味表达 (Humanizer)",
        "category": "写作润色",
        "description": "识别并改写机械套话、空洞修辞与 AI 腔调，输出自然克制、事实严谨的表达。",
        "raw": HUMANIZER_SKILL_CONTENT,
    },
    {
        "id": "code-review",
        "name": "工程代码审查",
        "category": "软件工程",
        "description": "按缺陷严重级别检查边界条件、并发状态、安全风险与可维护性，给出最小可落地修复建议。",
        "raw": """---
name: code-review
description: 工程代码审查：按严重级别排查正确性、边界条件、安全与性能隐患。
enabled: true
---
# Code Review Workflow

1. First read all modified files and inspect callers/callees via `fs_read` or `codegraph_search`.
2. Classify findings strictly by severity:
   - **Critical**: data loss, security vulnerability, crash, silent wrong output.
   - **Major**: race condition, edge-case bug, resource leak, broken contract.
   - **Minor**: clarity, redundant work, missing regression test.
3. Cite exact file path and line numbers for every finding, and propose the minimal concrete fix.
4. Do not invent hypothetical issues without verifying the actual code.
""",
    },
    {
        "id": "paper-polish",
        "name": "SCI 科技论文润色",
        "category": "学术写作",
        "description": "面向控制工程与工科 SCI 论文的严谨表达润色，保持数学符号与实验事实边界不失真。",
        "raw": """---
name: paper-polish
description: 面向工科与控制工程 SCI 稿件的客观科技英语/中文润色，严守证据边界。
enabled: true
---
# Scientific Manuscript Polishing Workflow

1. Preserve every quantitative metric, theorem condition, equation symbol, and citation key verbatim.
2. Eliminate colloquial phrasing, promotional adjectives, and vague claims without evidence.
3. Structure each paragraph around one clear claim followed by mechanism or quantitative support.
4. Present edits as a clear comparison table (Original -> Revised -> Reason) plus a clean drop-in version.
""",
    },
    {
        "id": "data-analysis",
        "name": "科研数据分析与出图",
        "category": "数据处理",
        "description": "基于 Python 对 CSV/Excel 数据执行统计检验、异常检测并输出 600 DPI 出版级图表。",
        "raw": """---
name: data-analysis
description: 使用 Python 执行数据清洗、统计分析并生成 600 DPI 出版级科研图表。
enabled: true
---
# Scientific Data Analysis & Plotting Workflow

1. Inspect schema, missing values, units, and sample sizes before running any aggregation or test.
2. Report central tendency, dispersion, sample size `n`, exact test name, and p-values or confidence intervals.
3. Save all matplotlib/seaborn figures at `dpi=600` with clean typography, labeled units, and colorblind-safe palettes.
4. Verify generated image files exist and summarize key numerical findings concisely.
""",
    },
    {
        "id": "meeting-minutes",
        "name": "会议纪要与行动项",
        "category": "效率协作",
        "description": "从原始会议记录提炼核心结论、争议分歧与带负责人和截止时间的行动项清单。",
        "raw": """---
name: meeting-minutes
description: 将会议转写或讨论记录整理为决策结论、未决风险与可执行行动项清单。
enabled: true
---
# Meeting Minutes & Action Extraction

1. Start with a 3-bullet executive summary of finalized decisions.
2. Extract action items as a structured table: Task | Owner | Due Date | Verification Criterion.
3. List unresolved questions or blocked dependencies separately without guessing missing owners.
4. Keep wording direct and faithful to the source transcript.
""",
    },
]


@dataclass
class SkillInfo:
    id: str
    name: str
    description: str
    enabled: bool
    body: str
    path: str
    readonly: bool = False
    source: str = "user"
    updated_at: int = 0

    def to_public(self, include_body: bool = False) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "enabled": self.enabled,
            "path": self.path,
            "readonly": self.readonly,
            "source": self.source,
            "updatedAt": self.updated_at,
            "charCount": len(self.body),
        }
        if include_body:
            out["body"] = self.body
            out["raw"] = self.raw_markdown()
        return out

    def raw_markdown(self) -> str:
        flag = "true" if self.enabled else "false"
        return f"---\nname: {self.name}\ndescription: {self.description}\nenabled: {flag}\n---\n{self.body.strip()}\n"


def _slugify_skill_id(raw: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9_-]+", "-", str(raw or "").strip()).strip("-_")
    clean = re.sub(r"-{2,}", "-", clean)[:64]
    return clean or "custom-skill"


def _parse_skill_md(text: str, fallback_name: str) -> tuple[str, str, bool, str]:
    name = fallback_name
    desc = ""
    enabled = True
    body = text
    m = re.match(r"^---\s*\r?\n(.*?)\r?\n---\s*\r?\n?(.*)$", text, re.S)
    if m:
        front, body = m.group(1), m.group(2)
        for line in front.splitlines():
            if ":" not in line:
                continue
            k, v = line.split(":", 1)
            k = k.strip().lower()
            v = v.strip().strip('"').strip("'")
            if k == "name" and v:
                name = v
            elif k == "description":
                desc = v
            elif k == "enabled":
                enabled = v.lower() not in ("false", "0", "no", "off")
    return name, desc, enabled, body.strip()


def _normalize_skill_fetch_urls(raw_url: str) -> tuple[list[str], str]:
    """Convert raw, GitHub blob/tree, or repo URLs into candidate SKILL.md URLs and suggested slug."""
    url = raw_url.strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("请输入有效的 http:// 或 https:// 链接")

    host = parsed.netloc.lower()
    parts = [p for p in parsed.path.split("/") if p]
    if host in ("github.com", "www.github.com") and len(parts) >= 2:
        owner, repo = parts[0], parts[1].removesuffix(".git")
        if len(parts) >= 5 and parts[2] == "blob":
            branch = parts[3]
            rel = "/".join(parts[4:])
            slug = parts[-2] if parts[-1].lower() == "skill.md" and len(parts) >= 6 else Path(parts[-1]).stem
            return [f"https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{rel}"], _slugify_skill_id(slug)
        if len(parts) >= 5 and parts[2] == "tree":
            branch = parts[3]
            rel = "/".join(parts[4:]).rstrip("/")
            slug = parts[-1]
            return [f"https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{rel}/SKILL.md"], _slugify_skill_id(slug)
        if len(parts) == 2:
            return [
                f"https://raw.githubusercontent.com/{owner}/{repo}/main/SKILL.md",
                f"https://raw.githubusercontent.com/{owner}/{repo}/master/SKILL.md",
            ], _slugify_skill_id(repo)

    tail = parts[-1] if parts else "remote-skill"
    slug = parts[-2] if tail.lower() == "skill.md" and len(parts) >= 2 else Path(tail).stem
    return [url], _slugify_skill_id(slug)


def _extract_skill_from_zip(raw_bytes: bytes, fallback_name: str) -> tuple[str, str]:
    """Extract the first SKILL.md (or single .md) from an uploaded zip archive safely."""
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        infos = [info for info in zf.infolist() if not info.is_dir() and not info.filename.startswith("__MACOSX/")]
        skill_mds = [i for i in infos if Path(i.filename).name.lower() == "skill.md"]
        target = skill_mds[0] if skill_mds else next((i for i in infos if i.filename.lower().endswith(".md")), None)
        if target is None:
            raise ValueError("压缩包中未找到 SKILL.md 或 Markdown 技能文件")
        if target.file_size > 1_000_000:
            raise ValueError("技能文件体积超过 1 MB 限制")
        text = zf.read(target).decode("utf-8", errors="replace")
        parent = Path(target.filename).parent.name
        suggested = parent if parent and parent != "." else Path(fallback_name).stem
        return _slugify_skill_id(suggested), text


class SkillManager:
    """Scans data and project skill directories for SKILL.md files."""

    def __init__(self, data_dir: Path, project_root: Path) -> None:
        self.user_dir = Path(data_dir) / "skills"
        self.project_dir = Path(project_root) / "skills"
        self.user_dir.mkdir(parents=True, exist_ok=True)
        self._seed_default()

    def _seed_default(self) -> None:
        marker = self.user_dir / ".seeded"
        if marker.exists():
            return
        sample = self.user_dir / "research-report" / "SKILL.md"
        proj_sample = self.project_dir / "research-report" / "SKILL.md"
        if not any(self.user_dir.glob("*/SKILL.md")) and not proj_sample.exists():
            sample.parent.mkdir(parents=True, exist_ok=True)
            sample.write_text(DEFAULT_SKILL_CONTENT, encoding="utf-8")
        hum = self.user_dir / "humanizer" / "SKILL.md"
        proj_hum = self.project_dir / "humanizer" / "SKILL.md"
        if not hum.exists() and not proj_hum.exists():
            hum.parent.mkdir(parents=True, exist_ok=True)
            hum.write_text(HUMANIZER_SKILL_CONTENT, encoding="utf-8")
        try:
            marker.write_text("1", encoding="utf-8")
        except OSError:
            pass

    def list_templates(self) -> list[dict[str, Any]]:
        installed_ids = {s.id.lower() for s in self.list_skills()}
        out: list[dict[str, Any]] = []
        for tpl in BUILTIN_SKILL_TEMPLATES:
            out.append(
                {
                    "id": tpl["id"],
                    "name": tpl["name"],
                    "category": tpl["category"],
                    "description": tpl["description"],
                    "installed": tpl["id"].lower() in installed_ids,
                }
            )
        return out

    def list_skills(self) -> list[SkillInfo]:
        found: dict[str, SkillInfo] = {}
        for root, readonly, src in ((self.project_dir, True, "project"), (self.user_dir, False, "user")):
            if not root.exists():
                continue
            for md in sorted(root.glob("*/SKILL.md")):
                sid = md.parent.name
                try:
                    raw = md.read_text(encoding="utf-8")
                    mtime = int(md.stat().st_mtime * 1000)
                except OSError:
                    continue
                name, desc, enabled, body = _parse_skill_md(raw, sid)
                found[sid] = SkillInfo(
                    id=sid,
                    name=name,
                    description=desc,
                    enabled=enabled,
                    body=body,
                    path=str(md),
                    readonly=readonly,
                    source=src,
                    updated_at=mtime,
                )
        return sorted(found.values(), key=lambda s: s.id.lower())

    def get_skill(self, skill_id_or_name: str) -> SkillInfo | None:
        target = skill_id_or_name.strip().lower()
        for s in self.list_skills():
            if s.id.lower() == target or s.name.lower() == target:
                return s
        return None

    def save_skill(self, skill_id: str, name: str, description: str, body: str, enabled: bool = True) -> SkillInfo:
        sid = skill_id.strip()
        if not SAFE_SKILL_RE.match(sid):
            raise ValueError("技能 ID 仅允许字母、数字、下划线和连字符（1-64 位）")
        flag = "true" if enabled else "false"
        md = self.user_dir / sid / "SKILL.md"
        md.parent.mkdir(parents=True, exist_ok=True)
        content = f"---\nname: {name.strip() or sid}\ndescription: {description.strip()}\nenabled: {flag}\n---\n{body.strip()}\n"
        md.write_text(content, encoding="utf-8")
        mtime = int(md.stat().st_mtime * 1000)
        return SkillInfo(
            id=sid,
            name=name.strip() or sid,
            description=description.strip(),
            enabled=enabled,
            body=body.strip(),
            path=str(md),
            readonly=False,
            source="user",
            updated_at=mtime,
        )

    def toggle_skill(self, skill_id: str, enabled: bool) -> SkillInfo:
        cur = self.get_skill(skill_id)
        if not cur:
            raise FileNotFoundError(f"技能不存在：{skill_id}")
        return self.save_skill(cur.id, cur.name, cur.description, cur.body, enabled=bool(enabled))

    def install_from_template(self, template_id: str) -> SkillInfo:
        tpl = next((t for t in BUILTIN_SKILL_TEMPLATES if t["id"].lower() == template_id.strip().lower()), None)
        if not tpl:
            raise ValueError(f"未找到预设技能模板：{template_id}")
        name, desc, enabled, body = _parse_skill_md(tpl["raw"], tpl["name"])
        return self.save_skill(tpl["id"], name, desc or tpl["description"], body, enabled=enabled)

    def install_from_raw(self, raw_markdown: str, skill_id: str = "", filename: str = "") -> SkillInfo:
        text = str(raw_markdown or "").strip()
        if not text:
            raise ValueError("技能内容不能为空")
        if len(text) > 500_000:
            raise ValueError("技能文件超过 500 KB 限制")
        fallback_name = Path(filename).stem if filename and Path(filename).name.lower() != "skill.md" else "custom-skill"
        name, desc, enabled, body = _parse_skill_md(text, fallback_name)
        sid = skill_id.strip() or _slugify_skill_id(name if name != "custom-skill" else fallback_name)
        if not SAFE_SKILL_RE.match(sid):
            sid = _slugify_skill_id(sid)
        return self.save_skill(sid, name or sid, desc, body, enabled=enabled)

    def install_from_zip_base64(self, zip_base64: str, skill_id: str = "", filename: str = "skill.zip") -> SkillInfo:
        try:
            raw_bytes = base64.b64decode(zip_base64, validate=True)
        except Exception as exc:
            raise ValueError("无效的 ZIP 压缩包数据") from exc
        if len(raw_bytes) > 5 * 1024 * 1024:
            raise ValueError("技能压缩包不能超过 5 MB")
        suggested_id, text = _extract_skill_from_zip(raw_bytes, filename)
        return self.install_from_raw(text, skill_id=skill_id.strip() or suggested_id, filename=filename)

    async def install_from_url(
        self,
        url: str,
        skill_id: str = "",
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> SkillInfo:
        candidates, suggested_id = _normalize_skill_fetch_urls(url)
        last_status = 0
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(12.0, connect=6.0),
            follow_redirects=True,
            transport=transport,
        ) as client:
            for target_url in candidates:
                resp = await client.get(target_url, headers={"User-Agent": "OmniCore-Agent/2.0"})
                last_status = resp.status_code
                if resp.status_code == 200:
                    text = resp.text
                    if not text.strip():
                        raise ValueError("目标链接返回内容为空")
                    return self.install_from_raw(text, skill_id=skill_id.strip() or suggested_id, filename=target_url)
        raise ValueError(f"无法从链接拉取 SKILL.md（HTTP {last_status}），请确认地址可直接访问")

    def delete_skill(self, skill_id: str) -> bool:
        sid = skill_id.strip()
        if not SAFE_SKILL_RE.match(sid):
            raise ValueError("无效的技能 ID")
        skill_dir = (self.user_dir / sid).resolve()
        try:
            skill_dir.relative_to(self.user_dir.resolve())
        except ValueError as exc:
            raise ValueError("无效的技能路径") from exc
        if not skill_dir.exists():
            return False
        shutil.rmtree(skill_dir)
        return True

    def prompt_index(self) -> str:
        active = sorted((s for s in self.list_skills() if s.enabled), key=lambda s: s.id.lower())
        if not active:
            return ""
        lines = ["可用自定义技能（按需调用 skill_read 加载完整流程）："]
        for s in active[:30]:
            lines.append(f"- {s.id}: {s.description or s.name}")
        return "\n".join(lines)


def build_skill_tools(mgr: SkillManager) -> list[ToolDef]:
    async def _skill_list(args: dict[str, Any], ctx: ToolContext) -> str:
        items = [s.to_public(include_body=False) for s in mgr.list_skills() if s.enabled]
        return json.dumps({"count": len(items), "skills": items}, ensure_ascii=False)

    async def _skill_read(args: dict[str, Any], ctx: ToolContext) -> str:
        key = str(args.get("name") or "").strip()
        if not key:
            raise ValueError("name is required")
        skill = mgr.get_skill(key)
        if not skill or not skill.enabled:
            raise FileNotFoundError(f"Skill not found or disabled: {key}")
        return json.dumps(
            {"id": skill.id, "name": skill.name, "description": skill.description, "instructions": skill.body},
            ensure_ascii=False,
        )

    return [
        ToolDef(
            name="skill_list",
            description="List all enabled custom SKILL.md workflows.",
            parameters={"type": "object", "properties": {}},
            classify_risk=always_auto,
            handler=_skill_list,
        ),
        ToolDef(
            name="skill_read",
            description="Load full instructions for a specific enabled SKILL.md by id or name.",
            parameters={
                "type": "object",
                "properties": {"name": {"type": "string", "description": "Skill id or name."}},
                "required": ["name"],
            },
            classify_risk=always_auto,
            handler=_skill_read,
        ),
    ]
