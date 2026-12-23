"""Built-in plugin registry for global, per-assistant, and per-session capability mounting."""

from __future__ import annotations

from typing import Any

from .store import Store
from .tools.desktop_runtime import DesktopManager
from .tools.humanizer import humanizer_prompt_directive

DESKTOP_VOICE_PLUGIN_ID = "desktop-voice"
CODEGRAPH_PLUGIN_ID = "codegraph"
HUMANIZER_PLUGIN_ID = "humanizer"
BUILTIN_PLUGIN_IDS = (
    DESKTOP_VOICE_PLUGIN_ID,
    CODEGRAPH_PLUGIN_ID,
    HUMANIZER_PLUGIN_ID,
)

DESKTOP_VOICE_TOOLS = (
    "desktop_observe",
    "desktop",
    "voice_realtime_start",
    "voice_realtime_stop",
)
CODEGRAPH_TOOLS = (
    "codegraph_explore",
    "codegraph_search",
    "codegraph_callers",
    "codegraph_callees",
    "codegraph_impact",
    "codegraph_node",
    "codegraph_status",
    "codegraph_index",
)
HUMANIZER_TOOLS = ("humanize_audit",)
_VOICE_STYLES = ("balanced", "strict", "casual")


class PluginManager:
    """Manages built-in plugins with global, per-assistant, and per-session gating."""

    CONFIG_KEY = "plugins_config_v2"

    def __init__(
        self,
        store: Store,
        desktop: DesktopManager,
        voice_cfg: Any,
        codegraph: Any | None = None,
    ) -> None:
        self.store = store
        self.desktop = desktop
        self.voice_cfg = voice_cfg
        self.codegraph = codegraph
        if self.codegraph is not None and hasattr(self.codegraph, "set_prefer_native_cli"):
            raw = self._raw_cfg().get(CODEGRAPH_PLUGIN_ID)
            prefer = bool(raw.get("preferNativeCli", True)) if isinstance(raw, dict) else True
            self.codegraph.set_prefer_native_cli(prefer)

    def _raw_cfg(self) -> dict[str, Any]:
        data = self.store.local_get_json(self.CONFIG_KEY) or {}
        return data if isinstance(data, dict) else {}

    def _desktop_voice_entry(self) -> dict[str, Any]:
        raw = self._raw_cfg().get(DESKTOP_VOICE_PLUGIN_ID)
        item = raw if isinstance(raw, dict) else {}
        desktop_cfg = self.desktop.get_config()
        vcfg = self.voice_cfg.get_config()
        enabled = bool(item.get("enabled", True)) and bool(desktop_cfg.get("enabled", True))
        return {
            "id": DESKTOP_VOICE_PLUGIN_ID,
            "name": "电脑操作与实时语音",
            "version": "2.0.0",
            "description": "提供本机屏幕观测、UIA 控件识别、键鼠操作与实时语音操控；支持全局、按助理与按会话挂载。",
            "enabled": enabled,
            "allowProactiveVoice": bool(item.get("allowProactiveVoice", True)),
            "allowProactiveDesktop": bool(item.get("allowProactiveDesktop", True)),
            "tools": list(DESKTOP_VOICE_TOOLS),
            "whoHears": str(vcfg.get("whoHears") or ""),
            "voiceMode": str(vcfg.get("mode") or "local"),
            "desktopSupported": bool(self.desktop.status().get("supported", False)),
        }

    def _codegraph_entry(self) -> dict[str, Any]:
        raw = self._raw_cfg().get(CODEGRAPH_PLUGIN_ID)
        item = raw if isinstance(raw, dict) else {}
        native_avail = bool(self.codegraph.cli_available()) if self.codegraph is not None and hasattr(self.codegraph, "cli_available") else False
        return {
            "id": CODEGRAPH_PLUGIN_ID,
            "name": "代码图谱 (CodeGraph)",
            "version": "2.0.0",
            "description": "内置本地 SQLite AST 代码知识图谱，提供符号检索、调用链追踪与变更影响分析，可选原生 codegraph CLI 加速。",
            "enabled": bool(item.get("enabled", True)),
            "preferNativeCli": bool(item.get("preferNativeCli", True)),
            "nativeCliAvailable": native_avail,
            "tools": list(CODEGRAPH_TOOLS),
        }

    def _humanizer_entry(self) -> dict[str, Any]:
        raw = self._raw_cfg().get(HUMANIZER_PLUGIN_ID)
        item = raw if isinstance(raw, dict) else {}
        style = str(item.get("voiceStyle") or "balanced")
        if style not in _VOICE_STYLES:
            style = "balanced"
        return {
            "id": HUMANIZER_PLUGIN_ID,
            "name": "说人话 (Humanizer)",
            "version": "5.0.2",
            "description": "基于 blader/humanizer v5.0.2 与中文表达审计规则，去除 AI 套话、空话与机械格式，保护引语和事实边界。",
            "enabled": bool(item.get("enabled", True)),
            "alwaysApply": bool(item.get("alwaysApply", True)),
            "voiceStyle": style,
            "tools": list(HUMANIZER_TOOLS),
        }

    def get_plugin(self, plugin_id: str) -> dict[str, Any]:
        if plugin_id == DESKTOP_VOICE_PLUGIN_ID:
            return self._desktop_voice_entry()
        if plugin_id == CODEGRAPH_PLUGIN_ID:
            return self._codegraph_entry()
        if plugin_id == HUMANIZER_PLUGIN_ID:
            return self._humanizer_entry()
        raise KeyError(f"Unknown plugin: {plugin_id}")

    def list_plugins(self) -> list[dict[str, Any]]:
        return [
            self._desktop_voice_entry(),
            self._codegraph_entry(),
            self._humanizer_entry(),
        ]

    def update_plugin(self, plugin_id: str, patch: dict[str, Any]) -> dict[str, Any]:
        if plugin_id not in BUILTIN_PLUGIN_IDS:
            raise KeyError(f"Unknown plugin: {plugin_id}")
        raw = self._raw_cfg()
        cur = raw.get(plugin_id)
        if plugin_id == DESKTOP_VOICE_PLUGIN_ID:
            entry = dict(cur) if isinstance(cur, dict) else {
                "enabled": True,
                "allowProactiveVoice": True,
                "allowProactiveDesktop": True,
            }
            if "enabled" in patch:
                flag = bool(patch["enabled"])
                entry["enabled"] = flag
                self.desktop.update_config({"enabled": flag})
            if "allowProactiveVoice" in patch:
                entry["allowProactiveVoice"] = bool(patch["allowProactiveVoice"])
            if "allowProactiveDesktop" in patch:
                entry["allowProactiveDesktop"] = bool(patch["allowProactiveDesktop"])
        elif plugin_id == CODEGRAPH_PLUGIN_ID:
            entry = dict(cur) if isinstance(cur, dict) else {"enabled": True, "preferNativeCli": True}
            if "enabled" in patch:
                entry["enabled"] = bool(patch["enabled"])
            if "preferNativeCli" in patch:
                prefer = bool(patch["preferNativeCli"])
                entry["preferNativeCli"] = prefer
                if self.codegraph is not None and hasattr(self.codegraph, "set_prefer_native_cli"):
                    self.codegraph.set_prefer_native_cli(prefer)
        else:
            entry = dict(cur) if isinstance(cur, dict) else {"enabled": True, "alwaysApply": True, "voiceStyle": "balanced"}
            if "enabled" in patch:
                entry["enabled"] = bool(patch["enabled"])
            if "alwaysApply" in patch:
                entry["alwaysApply"] = bool(patch["alwaysApply"])
            if "voiceStyle" in patch and str(patch["voiceStyle"]) in _VOICE_STYLES:
                entry["voiceStyle"] = str(patch["voiceStyle"])
        raw[plugin_id] = entry
        self.store.local_set_json(self.CONFIG_KEY, raw)
        return self.get_plugin(plugin_id)

    def is_enabled(
        self,
        plugin_id: str,
        *,
        profile: dict[str, Any] | None = None,
        session_plugins: dict[str, Any] | None = None,
    ) -> bool:
        if plugin_id not in BUILTIN_PLUGIN_IDS:
            return False
        if not self.get_plugin(plugin_id)["enabled"]:
            return False
        if isinstance(session_plugins, dict) and plugin_id in session_plugins:
            return bool(session_plugins[plugin_id])
        if (
            isinstance(profile, dict)
            and isinstance(profile.get("plugins"), dict)
            and plugin_id in profile["plugins"]
        ):
            return bool(profile["plugins"][plugin_id])
        return True

    def prompt_index(
        self,
        *,
        profile: dict[str, Any] | None = None,
        session_plugins: dict[str, Any] | None = None,
        include_tool_plugins: bool = True,
    ) -> str:
        sections: list[str] = []
        if include_tool_plugins and self.is_enabled(DESKTOP_VOICE_PLUGIN_ID, profile=profile, session_plugins=session_plugins):
            meta = self._desktop_voice_entry()
            caps: list[str] = []
            if meta["allowProactiveDesktop"]:
                caps.append("需要观察或操作电脑屏幕时，可主动调用 desktop_observe 与 desktop（0..1000 归一化坐标，准确填写 effect，遵循审批策略）")
            caps.append("当用户希望进行实时语音对话、语音操控或边说边做时，可主动调用 voice_realtime_start 唤起实时语音操控栏，或在用户要求结束时调用 voice_realtime_stop")
            sections.append("已挂载内置插件「电脑操作与实时语音 (desktop-voice)」：\n- " + "\n- ".join(caps))
        if include_tool_plugins and self.is_enabled(CODEGRAPH_PLUGIN_ID, profile=profile, session_plugins=session_plugins):
            sections.append(
                "已挂载内置插件「代码图谱 (codegraph)」：\n"
                "- 面对架构理解、调用链追踪、符号定位或改动影响评估时，优先调用 codegraph_explore（单次返回带行号源码、调用关系与影响范围），必要时配合 codegraph_callers / codegraph_callees / codegraph_impact / codegraph_node，避免盲目循环 grep 或通读整文件。"
            )
        if self.is_enabled(HUMANIZER_PLUGIN_ID, profile=profile, session_plugins=session_plugins):
            hmeta = self._humanizer_entry()
            if hmeta["alwaysApply"]:
                sections.append(humanizer_prompt_directive(hmeta["voiceStyle"]))
            elif include_tool_plugins:
                sections.append("已挂载内置插件「说人话 (humanizer)」：当用户要求去 AI 味、润色或改写文本时，调用 humanize_audit 定位问题并输出自然版本。")
        return "\n\n".join(sections)
