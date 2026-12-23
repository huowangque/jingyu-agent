"""Built-in Humanizer (v5.0.2 bilingual AI-tell auditor, prompt directive, and SKILL.md)."""

from __future__ import annotations

import json
import re
from typing import Any

from .registry import ToolContext, ToolDef, always_auto

_FENCE_RE = re.compile(r"```[\s\S]*?```")
_QUOTE_RE = re.compile(r'"[^"\n]{2,}"|「[^」\n]{2,}」|“[^”\n]{2,}”')

_ZH_BUZZWORDS = (
    "值得注意的是",
    "综上所述",
    "总而言之",
    "不可否认",
    "至关重要",
    "赋能",
    "抓手",
    "闭环",
    "多维度",
    "全方位",
    "日新月异",
    "不仅如此",
    "与此同时",
    "具有重要意义",
    "画上圆满句号",
    "里程碑",
    "生态体系",
)
_ZH_WRAPPERS = ("好问题", "非常好的问题", "希望这能帮到你", "如果你还有任何问题", "随时告诉我", "当然可以")
_ZH_UPBEAT = ("未来可期", "值得期待", "必将迎来")

_EN_AI_WORDS = (
    "delve",
    "tapestry",
    "testament",
    "pivotal",
    "vibrant",
    "underscore",
    "foster",
    "intricate",
    "landscape",
    "crucial",
    "showcase",
    "beacon",
    "seamless",
    "game-changer",
    "elevate",
    "embark",
)
_EN_OPENERS = (
    r"\blet['’]?s dive in\b",
    r"\bhere['’]?s the thing\b",
    r"\bhonestly\?",
    r"\bwithout further ado\b",
    r"\bat its core\b",
    r"\bthe real question is\b",
)
_EN_WRAPPERS = (
    r"\bi hope this helps\b",
    r"\bgreat question\b",
    r"\bcertainly!\b",
    r"\blet me know if you\b",
)
_EN_PROMO = (
    r"\bthrilled to unveil\b",
    r"\bnestled in\b",
    r"\bbreathtaking\b",
)
_ZH_CONTRAST_RE = re.compile(r"不仅是.{1,24}?更是|不只是.{1,24}?而是|并非.{1,24}?而是")
_EN_CONTRAST_RE = re.compile(r"\bnot just\b.{1,40}?\bbut\b|\bisn['’]t just\b.{1,40}?\bit['’]s\b|\bmore than just\b", re.I)
_BOLD_COLON_ZH_RE = re.compile(r"^\s*[-*]\s+\*\*[^*]{2,20}[：:]\*\*", re.M)
_BOLD_COLON_EN_RE = re.compile(r"^\s*[-*]\s+\*\*[^*]{2,32}:\*\*", re.M)
_DASH_EN_RE = re.compile(r"—|\s--\s")


def _mask_protected(text: str) -> tuple[str, int]:
    """Replace fenced code blocks and direct quotations with equal-line blanks."""
    count = 0

    def _blank(match: re.Match[str]) -> str:
        nonlocal count
        count += 1
        return "".join("\n" if ch == "\n" else " " for ch in match.group(0))

    masked = _FENCE_RE.sub(_blank, text)
    masked = _QUOTE_RE.sub(_blank, masked)
    return masked, count


def _line_of(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def audit_ai_writing(text: str, lang: str = "auto") -> dict[str, Any]:
    """Audit text for Chinese and English AI-writing tells while protecting code and quotes."""
    raw = str(text or "")
    masked, protected_blocks = _mask_protected(raw)
    issues: list[dict[str, Any]] = []
    score = 0

    def _add(pos: int, name: str, category: str, severity: str, snippet: str, advice: str, weight: int) -> None:
        nonlocal score
        score += weight
        issues.append(
            {
                "line": _line_of(masked, pos),
                "pattern": name,
                "category": category,
                "severity": severity,
                "match": snippet.strip()[:80],
                "advice": advice,
            }
        )

    check_zh = lang in ("auto", "zh")
    check_en = lang in ("auto", "en")

    if check_zh:
        for word in _ZH_BUZZWORDS:
            for m in re.finditer(re.escape(word), masked):
                _add(m.start(), "zh_buzzword", "vocabulary", "medium", m.group(0), "删掉空话套话，改用具体动词或直接陈述事实。", 7)
        for m in _ZH_CONTRAST_RE.finditer(masked):
            _add(m.start(), "zh_negative_parallelism", "structure", "high", m.group(0), "改成直接肯定句，不要用“不仅是……更是……”制造虚假升华。", 12)
        for word in _ZH_WRAPPERS:
            for m in re.finditer(re.escape(word), masked):
                _add(m.start(), "zh_chatbot_wrapper", "wrapper", "high", m.group(0), "删除对话寒暄和捧场语，直接给出正文。", 11)
        for word in _ZH_UPBEAT:
            for m in re.finditer(re.escape(word), masked):
                _add(m.start(), "zh_upbeat_closer", "closer", "medium", m.group(0), "删去空洞展望，在最后一个具体事实处收尾。", 8)
        zh_dash_hits = list(re.finditer(r"——|—", masked))
        if len(zh_dash_hits) >= 3:
            _add(zh_dash_hits[0].start(), "zh_em_dash_overuse", "style", "medium", f"{len(zh_dash_hits)} 处破折号", "改用逗号、句号、冒号或括号拆分长句。", min(18, len(zh_dash_hits) * 4))
        bold_zh = list(_BOLD_COLON_ZH_RE.finditer(masked))
        if len(bold_zh) >= 2:
            for m in bold_zh:
                _add(m.start(), "zh_bold_colon_list", "format", "low", m.group(0), "将机械加粗冒号列表合并为自然段落或普通要点。", 5)

    if check_en:
        for word in _EN_AI_WORDS:
            for m in re.finditer(rf"\b{re.escape(word)}\b", masked, re.I):
                _add(m.start(), "en_ai_word", "vocabulary", "medium", m.group(0), "Replace stock AI vocabulary with a plain, concrete word.", 7)
        for m in _EN_CONTRAST_RE.finditer(masked):
            _add(m.start(), "en_negative_parallelism", "structure", "high", m.group(0), "State the point directly instead of using a not-X-but-Y contrast.", 12)
        for pat in _EN_OPENERS:
            for m in re.finditer(pat, masked, re.I):
                _add(m.start(), "en_staged_opener", "opener", "medium", m.group(0), "Drop the staged hook and open with the concrete point.", 8)
        for pat in _EN_WRAPPERS:
            for m in re.finditer(pat, masked, re.I):
                _add(m.start(), "en_chatbot_wrapper", "wrapper", "high", m.group(0), "Remove chatbot preamble or sign-off.", 11)
        for pat in _EN_PROMO:
            for m in re.finditer(pat, masked, re.I):
                _add(m.start(), "en_promotional_puffery", "tone", "medium", m.group(0), "Cut promotional adjectives and keep only verifiable facts.", 9)
        en_dash_hits = list(_DASH_EN_RE.finditer(masked))
        if len(en_dash_hits) >= 2:
            _add(en_dash_hits[0].start(), "en_em_dash_overuse", "style", "medium", f"{len(en_dash_hits)} em/double dashes", "Replace em dashes with periods, commas, colons, or parentheses.", min(18, len(en_dash_hits) * 5))
        bold_en = list(_BOLD_COLON_EN_RE.finditer(masked))
        if len(bold_en) >= 2:
            for m in bold_en:
                _add(m.start(), "en_bold_colon_list", "format", "low", m.group(0), "Fold mechanical bold-label bullets into normal sentences or plain bullets.", 5)

    capped = min(100, score)
    if capped < 15:
        verdict = "自然"
    elif capped < 35:
        verdict = "轻微 AI 味"
    elif capped < 65:
        verdict = "明显 AI 味"
    else:
        verdict = "高度 AI 味"

    issues.sort(key=lambda x: (x["line"], x["pattern"]))
    checklist = [
        "保留所有直接引语、数字、专有名词、结论强度与因果边界。",
        "删去开头捧场语、结尾客套话与虚假升华。",
        "将高频 AI 词与“不仅……更是……”改写成直白具体的陈述。",
        "减少破折号与机械加粗冒号列表，让句长自然交替。",
    ]
    return {
        "aiScore": capped,
        "verdict": verdict,
        "issueCount": len(issues),
        "protectedBlocks": protected_blocks,
        "issues": issues[:60],
        "rewriteChecklist": checklist,
    }


def humanizer_prompt_directive(style: str = "balanced") -> str:
    tone = {
        "strict": "语气极简、克制、工程化，只给事实、依据和结论。",
        "casual": "语气像熟悉业务的人直接沟通，自然简洁，不端着也不油滑。",
    }.get(style, "语气自然直接，技术问题克制精准，日常沟通流畅接地气。")
    return (
        "表达风格准则（内置 Humanizer / 说人话）：\n"
        f"- {tone}\n"
        "- 先给结论和可执行信息，不写“好问题”“当然可以”“希望这能帮到你”“Let's dive in”等客套前后缀。\n"
        "- 禁用空话套话与 AI 高频词（如：赋能、抓手、闭环、至关重要、值得注意的是、综上所述、不仅……更是……、delve、tapestry、pivotal、seamless）。\n"
        "- 避免滥用破折号（—— / —）和机械的“- **标题：** 内容”三件套列表，尽量用自然长短句。\n"
        "- 严格保护用户原话、引语、数字、代码、事实强度与因果边界，绝不为显得自然而编造细节。\n"
        "- 当用户要求润色、去 AI 味、改写或审校文本时，可调用 humanize_audit 先定位问题再输出最终版本。"
    )


HUMANIZER_SKILL_CONTENT = """---
name: humanizer
description: Remove AI-writing tells in Chinese and English prose while preserving all facts, quotations, numbers, and conclusions.
enabled: true
---
# Humanizer (Bilingual v5.0.2)

## Protection Rules (Highest Priority)
1. Copy direct quotations verbatim, including punctuation and quote marks.
2. Keep every claim, attribution, date, number, ranking, exception, and caveat intact.
3. Preserve the author's conclusion strength and distinction between plan/promise, cause/correlation, attempt/result.
4. Match the author's writing sample or genre register (technical text stays plain; informal text stays casual).

## Workflow
1. Call `humanize_audit` on the user's text to locate AI tells (buzzwords, negative parallelisms, chatbot wrappers, em-dash spam, bold-colon lists, upbeat closers).
2. Draft a natural rewrite using plain, concrete verbs and varied sentence length.
3. Check the draft against the source: verify quotes character by character, verify numbers/logic, and verify no new facts were invented.
4. Output only the clean final rewrite unless the user asked for an audit report.
"""


def build_humanizer_tools() -> list[ToolDef]:
    async def _audit(args: dict[str, Any], ctx: ToolContext) -> str:
        res = audit_ai_writing(str(args.get("text") or ""), lang=str(args.get("lang") or "auto"))
        return json.dumps(res, ensure_ascii=False)

    return [
        ToolDef(
            name="humanize_audit",
            description="Audit Chinese or English text for AI-writing patterns (buzzwords, negative parallelisms, chatbot wrappers, em-dash spam, bold-colon lists) while protecting code blocks and direct quotations.",
            parameters={
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "Prose to audit for AI-writing tells."},
                    "lang": {"type": "string", "description": "auto, zh, or en."},
                },
                "required": ["text"],
            },
            classify_risk=always_auto,
            handler=_audit,
        )
    ]
