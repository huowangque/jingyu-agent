"""Dynamic SKILL.md loader, CRUD manager, and Agent skill tools."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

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


@dataclass
class SkillInfo:
    id: str
    name: str
    description: str
    enabled: bool
    body: str
    path: str
    readonly: bool = False

    def to_public(self, include_body: bool = False) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "enabled": self.enabled,
            "path": self.path,
            "readonly": self.readonly,
        }
        if include_body:
            out["body"] = self.body
            out["raw"] = self.raw_markdown()
        return out

    def raw_markdown(self) -> str:
        flag = "true" if self.enabled else "false"
        return f"---\nname: {self.name}\ndescription: {self.description}\nenabled: {flag}\n---\n{self.body.strip()}\n"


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


class SkillManager:
    """Scans data and project skill directories for SKILL.md files."""

    def __init__(self, data_dir: Path, project_root: Path) -> None:
        self.user_dir = Path(data_dir) / "skills"
        self.project_dir = Path(project_root) / "skills"
        self.user_dir.mkdir(parents=True, exist_ok=True)
        self._seed_default()

    def _seed_default(self) -> None:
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

    def list_skills(self) -> list[SkillInfo]:
        found: dict[str, SkillInfo] = {}
        for root, readonly in ((self.project_dir, True), (self.user_dir, False)):
            if not root.exists():
                continue
            for md in sorted(root.glob("*/SKILL.md")):
                sid = md.parent.name
                try:
                    raw = md.read_text(encoding="utf-8")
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
        return SkillInfo(
            id=sid,
            name=name.strip() or sid,
            description=description.strip(),
            enabled=enabled,
            body=body.strip(),
            path=str(md),
            readonly=False,
        )

    def delete_skill(self, skill_id: str) -> bool:
        sid = skill_id.strip()
        if not SAFE_SKILL_RE.match(sid):
            raise ValueError("无效的技能 ID")
        md = self.user_dir / sid / "SKILL.md"
        if not md.exists():
            return False
        md.unlink()
        try:
            md.parent.rmdir()
        except OSError:
            pass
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
