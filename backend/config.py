"""Multi-provider LLM configuration and Agent runtime settings."""

from __future__ import annotations

import os
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .store import Store

PROVIDER_PRESETS: list[dict[str, Any]] = [
    {
        "id": "sub_antigravity",
        "name": "Google Antigravity 订阅",
        "kind": "cli_subscription",
        "authMode": "subscription",
        "cliEngine": "antigravity",
        "cliCommand": "agy",
        "subscriptionPlan": "Google Antigravity（Free / AI Pro / Ultra / Workspace）",
        "installCommand": (
            "irm https://antigravity.google/cli/install.ps1 | iex"
            if sys.platform == "win32"
            else "curl -fsSL https://antigravity.google/cli/install.sh | sh"
        ),
        "loginCommand": "agy login",
        "baseUrl": "",
        "models": ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-pro-orchestrator"],
        "defaultModel": "gemini-4-neon",
        "requiresKey": False,
    },
    {
        "id": "sub_claude",
        "name": "Claude Code 订阅",
        "kind": "cli_subscription",
        "authMode": "subscription",
        "cliEngine": "claude",
        "cliCommand": "claude",
        "subscriptionPlan": "Claude Pro / Max 官方订阅",
        "installCommand": "npm install -g @anthropic-ai/claude-code",
        "loginCommand": "claude auth login",
        "baseUrl": "",
        "models": ["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5"],
        "defaultModel": "claude-sonnet-4-6",
        "requiresKey": False,
    },
    {
        "id": "sub_codex",
        "name": "OpenAI Codex 订阅",
        "kind": "cli_subscription",
        "authMode": "subscription",
        "cliEngine": "codex",
        "cliCommand": "codex",
        "subscriptionPlan": "ChatGPT Plus / Pro / Team 官方订阅",
        "installCommand": "npm install -g @openai/codex",
        "loginCommand": "codex login",
        "baseUrl": "",
        "models": ["gpt-5.4", "gpt-5.3-codex", "o3", "o4-mini"],
        "defaultModel": "gpt-5.4",
        "requiresKey": False,
    },
    {
        "id": "sub_gemini",
        "name": "Google Gemini 订阅",
        "kind": "cli_subscription",
        "authMode": "subscription",
        "cliEngine": "gemini",
        "cliCommand": "gemini",
        "subscriptionPlan": "Google AI Pro / Ultra / Google 账号",
        "installCommand": "npm install -g @google/gemini-cli",
        "loginCommand": "gemini",
        "baseUrl": "",
        "models": ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
        "defaultModel": "gemini-2.5-pro",
        "requiresKey": False,
    },
    {
        "id": "sub_opencode",
        "name": "OpenCode 订阅桥接",
        "kind": "cli_subscription",
        "authMode": "subscription",
        "cliEngine": "opencode",
        "cliCommand": "opencode",
        "subscriptionPlan": "多厂商官方订阅统一 CLI",
        "installCommand": "npm install -g opencode-ai",
        "loginCommand": "opencode auth login",
        "baseUrl": "",
        "models": ["anthropic/claude-sonnet-4-6", "openai/gpt-5.4", "google/gemini-2.5-pro"],
        "defaultModel": "anthropic/claude-sonnet-4-6",
        "requiresKey": False,
    },
    {
        "id": "openai",
        "name": "OpenAI",
        "kind": "openai_compat",
        "authMode": "api",
        "baseUrl": "https://api.openai.com/v1",
        "models": ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-5.4", "gpt-5.4-mini"],
        "defaultModel": "gpt-6.2-sol",
        "requiresKey": True,
    },
    {
        "id": "anthropic",
        "name": "Anthropic Claude",
        "kind": "anthropic",
        "authMode": "api",
        "baseUrl": "https://api.anthropic.com",
        "models": ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
        "defaultModel": "claude-sonnet-5-5",
        "requiresKey": True,
    },
    {
        "id": "gemini",
        "name": "Google Gemini",
        "kind": "openai_compat",
        "authMode": "api",
        "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
        "models": [
            "gemini-4-carbon",
            "gemini-4-neon",
            "gemini-4-argon",
            "gemini-helium",
            "gemini-3.8-flash",
            "gemini-3.5-flash-lite",
        ],
        "defaultModel": "gemini-3.8-flash",
        "requiresKey": True,
    },
    {
        "id": "deepseek",
        "name": "DeepSeek",
        "kind": "openai_compat",
        "authMode": "api",
        "baseUrl": "https://api.deepseek.com/v1",
        "models": ["deepseek-flash", "deepseek-v4-pro", "deepseek-chat", "deepseek-reasoner"],
        "defaultModel": "deepseek-flash",
        "requiresKey": True,
    },
    {
        "id": "ollama",
        "name": "Ollama 本地",
        "kind": "ollama",
        "authMode": "api",
        "baseUrl": "http://127.0.0.1:11434/v1",
        "models": ["qwen3:14b", "deepseek-r1:14b", "llama4:scout"],
        "defaultModel": "qwen3:14b",
        "requiresKey": False,
    },
    {
        "id": "custom",
        "name": "自定义兼容接口",
        "kind": "openai_compat",
        "authMode": "api",
        "baseUrl": "",
        "models": [],
        "defaultModel": "",
        "requiresKey": False,
    },
]

PRESET_MAP = {p["id"]: p for p in PROVIDER_PRESETS}


_SUFFIX_M_RE = re.compile(r"(?:^|[-_:/\s])(1|2|4|8|10)m(?:$|[-_:/\s])")
_SUFFIX_K_RE = re.compile(r"(?:^|[-_:/\s])(\d{2,4})k(?:$|[-_:/\s])")


def _parse_explicit_window_suffix(m: str) -> int:
    mm = _SUFFIX_M_RE.search(m)
    if mm:
        return int(mm.group(1)) * 1_000_000
    mk = _SUFFIX_K_RE.search(m)
    if mk:
        val = int(mk.group(1))
        if 16 <= val <= 2048:
            return val * 1_000
    return 0


def _sanitize_context_windows(raw: Any) -> dict[str, int]:
    out: dict[str, int] = {}
    if not isinstance(raw, dict):
        return out
    for k, v in raw.items():
        name = str(k or "").strip()
        if not name:
            continue
        try:
            n = int(v)
        except (TypeError, ValueError):
            continue
        if 4096 <= n <= 32_000_000:
            out[name] = n
    return out


def _lookup_discovered(model: str, discovered: dict[str, int] | None) -> int:
    if not discovered:
        return 0
    raw = (model or "").strip()
    if raw in discovered and discovered[raw] >= 4096:
        return int(discovered[raw])
    low = raw.lower()
    for k, v in discovered.items():
        if str(k).strip().lower() == low and int(v) >= 4096:
            return int(v)
    return 0


def model_context_window(
    model: str,
    provider_kind: str = "",
    override: int = 0,
    discovered: dict[str, int] | None = None,
) -> int:
    """Resolve model context window: override -> live API metadata -> suffix -> 2026 catalog."""
    try:
        ov = int(override or 0)
    except (TypeError, ValueError):
        ov = 0
    if ov >= 4096:
        return ov
    found = _lookup_discovered(model, discovered)
    if found:
        return found
    m = (model or "").strip().lower()
    suffix_val = _parse_explicit_window_suffix(m)
    if suffix_val:
        return suffix_val
    if (provider_kind or "").strip().lower() == "ollama":
        return 32_768
    if any(k in m for k in ("grok-4.1-fast", "grok-4-fast", "grok-4.2", "grok-5", "gemini-1.5-pro")):
        return 2_000_000
    if "gpt-5.4" in m:
        return 1_050_000
    if any(
        k in m
        for k in (
            "gemini-",
            "gpt-6",
            "gpt-4.1",
            "claude-opus-4-6",
            "claude-sonnet-4-6",
            "claude-opus-4.6",
            "claude-sonnet-4.6",
            "claude-4-6",
            "claude-4.6",
            "claude-opus-5",
            "claude-sonnet-5",
            "claude-fable-5",
            "claude-5",
            "deepseek-v4",
            "deepseek-flash",
            "llama4",
            "llama-4",
            "minimax-m1",
        )
    ):
        return 1_000_000
    if any(k in m for k in ("gpt-5", "codex")):
        return 400_000
    if any(k in m for k in ("grok-4", "kimi-k2", "qwen3.5", "qwen-3.5", "qwen3-coder", "qwen3-max", "doubao-seed")):
        return 262_144
    if any(k in m for k in ("glm-5", "glm-4.5", "glm-4.6", "glm-4.7", "minimax")):
        return 204_800
    if any(k in m for k in ("claude-", "o3", "o4")):
        return 200_000
    if any(k in m for k in ("deepseek-", "gpt-4o", "o1", "qwen3", "glm-4", "mistral", "grok-3", "kimi", "moonshot")):
        return 128_000
    return 128_000


@dataclass
class ProviderConfig:
    id: str
    name: str
    kind: str  # "openai_compat" | "anthropic" | "ollama" | "cli_subscription"
    base_url: str
    api_key: str = ""
    models: list[str] = field(default_factory=list)
    default_model: str = ""
    enabled: bool = True
    context_window: int = 0
    model_context_windows: dict[str, int] = field(default_factory=dict)
    cli_engine: str = ""
    cli_command: str = ""

    def is_ready(self) -> bool:
        if not self.enabled:
            return False
        if self.kind == "cli_subscription":
            return bool((self.cli_engine or self.cli_command).strip())
        if not self.base_url.strip():
            return False
        if self.kind == "ollama":
            return True
        if self.id in ("openai", "anthropic", "deepseek", "gemini"):
            return bool(self.api_key.strip())
        return True

    def to_dict(self, include_key: bool = False) -> dict[str, Any]:
        out: dict[str, Any] = {
            "id": self.id,
            "name": self.name,
            "kind": self.kind,
            "baseUrl": self.base_url,
            "models": list(self.models),
            "defaultModel": self.default_model,
            "enabled": self.enabled,
            "hasKey": bool(self.api_key.strip()),
            "keyPreview": _mask_key(self.api_key),
            "ready": self.is_ready(),
            "contextWindow": int(self.context_window or 0),
            "modelContextWindows": dict(self.model_context_windows),
            "cliEngine": self.cli_engine,
            "cliCommand": self.cli_command,
        }
        if include_key:
            out["apiKey"] = self.api_key
        return out

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> ProviderConfig:
        models = raw.get("models") or []
        if isinstance(models, str):
            models = [m.strip() for m in models.split(",") if m.strip()]
        try:
            cw = max(0, int(raw.get("contextWindow", raw.get("context_window", 0)) or 0))
        except (TypeError, ValueError):
            cw = 0
        return cls(
            id=str(raw.get("id", "custom")).strip() or "custom",
            name=str(raw.get("name", "Custom")).strip() or "Custom",
            kind=str(raw.get("kind", "openai_compat")).strip() or "openai_compat",
            base_url=str(raw.get("baseUrl", raw.get("base_url", ""))).strip().rstrip("/"),
            api_key=str(raw.get("apiKey", raw.get("api_key", ""))).strip(),
            models=[str(m).strip() for m in models if str(m).strip()],
            default_model=str(raw.get("defaultModel", raw.get("default_model", ""))).strip(),
            enabled=bool(raw.get("enabled", True)),
            context_window=cw,
            model_context_windows=_sanitize_context_windows(raw.get("modelContextWindows") or raw.get("model_context_windows")),
            cli_engine=str(raw.get("cliEngine", raw.get("cli_engine", ""))).strip().lower(),
            cli_command=str(raw.get("cliCommand", raw.get("cli_command", ""))).strip(),
        )


def _mask_key(key: str) -> str:
    k = key.strip()
    if not k:
        return ""
    if len(k) <= 8:
        return "*" * len(k)
    return f"{k[:4]}…{k[-4:]}"


@dataclass
class AgentConfig:
    workdirs: list[str]
    allow_shell: bool = True
    allow_python: bool = True
    search_provider: str = "ddg"  # "ddg" | "bing" | "tavily" | "brave"
    search_api_key: str = ""
    approval_mode: str = "tiered"

    def to_dict(self, include_secret: bool = False) -> dict[str, Any]:
        out: dict[str, Any] = {
            "workdirs": list(self.workdirs),
            "allowShell": self.allow_shell,
            "allowPython": self.allow_python,
            "searchProvider": self.search_provider,
            "hasSearchKey": bool(self.search_api_key.strip()),
            "approvalMode": self.approval_mode,
        }
        if include_secret:
            out["searchApiKey"] = self.search_api_key
        return out


class ConfigManager:
    """Persists multi-provider credentials and Agent runtime options."""

    PROVIDERS_KEY = "providers_v2"
    AGENT_KEY = "agent_config_v2"
    SEARCH_KEY = "search_api_key_v2"

    def __init__(self, store: Store, project_root: Path) -> None:
        self.store = store
        self.project_root = Path(project_root).resolve()
        self.workspace_dir = (self.store.data_dir / "Workspace").resolve()
        self.workspace_dir.mkdir(parents=True, exist_ok=True)
        self._env_override = self._read_env_provider()

    def _read_env_provider(self) -> ProviderConfig | None:
        # Optional managed environment keys for headless server deployments.
        for env_name, preset_id in (
            ("OPENAI_API_KEY", "openai"),
            ("ANTHROPIC_API_KEY", "anthropic"),
            ("DEEPSEEK_API_KEY", "deepseek"),
            ("GEMINI_API_KEY", "gemini"),
        ):
            val = os.environ.get(env_name, "").strip()
            if val:
                preset = PRESET_MAP[preset_id]
                base = os.environ.get("LLM_BASE_URL", "").strip() or preset["baseUrl"]
                return ProviderConfig(
                    id=preset_id,
                    name=preset["name"],
                    kind=preset["kind"],
                    base_url=base.rstrip("/"),
                    api_key=val,
                    models=list(preset["models"]),
                    default_model=os.environ.get("LLM_MODEL", "").strip() or preset["defaultModel"],
                )
        return None

    def _load_raw_providers(self) -> dict[str, Any]:
        data = self.store.local_get_secret_json(self.PROVIDERS_KEY)
        if isinstance(data, dict) and isinstance(data.get("providers"), list):
            return data
        return {"activeProviderId": "", "activeModel": "", "providers": []}

    def _save_raw_providers(self, data: dict[str, Any]) -> None:
        self.store.local_set_secret_json(self.PROVIDERS_KEY, data)

    def list_providers(self, include_keys: bool = False) -> dict[str, Any]:
        raw = self._load_raw_providers()
        providers = [ProviderConfig.from_dict(p) for p in raw.get("providers", [])]
        active_id = str(raw.get("activeProviderId") or "")
        active_model = str(raw.get("activeModel") or "")
        if self._env_override and not any(p.id == self._env_override.id for p in providers):
            providers.insert(0, self._env_override)
            if not active_id:
                active_id = self._env_override.id
                active_model = self._env_override.default_model
        return {
            "activeProviderId": active_id,
            "activeModel": active_model,
            "providers": [p.to_dict(include_key=include_keys) for p in providers],
            "presets": PROVIDER_PRESETS,
        }

    def get_provider(self, provider_id: str) -> ProviderConfig | None:
        raw = self._load_raw_providers()
        for item in raw.get("providers", []):
            if item.get("id") == provider_id:
                return ProviderConfig.from_dict(item)
        if self._env_override and self._env_override.id == provider_id:
            return self._env_override
        return None

    def upsert_provider(self, payload: dict[str, Any], activate: bool = True) -> dict[str, Any]:
        raw = self._load_raw_providers()
        items = [ProviderConfig.from_dict(p) for p in raw.get("providers", [])]
        pid = str(payload.get("id") or "custom").strip()
        existing = next((p for p in items if p.id == pid), None)
        preset = PRESET_MAP.get(pid)

        new_key = payload.get("apiKey")
        if new_key is None:
            api_key = existing.api_key if existing else ""
        else:
            api_key = str(new_key).strip()
            if api_key == "" and existing and not payload.get("clearKey"):
                api_key = existing.api_key

        models_in = payload.get("models")
        if models_in is None:
            models = list(existing.models) if existing else list(preset["models"] if preset else [])
        elif isinstance(models_in, str):
            models = [m.strip() for m in models_in.split(",") if m.strip()]
        else:
            models = [str(m).strip() for m in models_in if str(m).strip()]

        default_model = str(
            payload.get("defaultModel")
            or (existing.default_model if existing else "")
            or (models[0] if models else "")
            or (preset["defaultModel"] if preset else "")
        ).strip()
        if default_model and default_model not in models:
            models.insert(0, default_model)

        if "contextWindow" in payload:
            try:
                cw = max(0, int(payload.get("contextWindow") or 0))
            except (TypeError, ValueError):
                cw = 0
        else:
            cw = existing.context_window if existing else 0
        merged_cw = dict(existing.model_context_windows) if existing else {}
        if "modelContextWindows" in payload:
            merged_cw.update(_sanitize_context_windows(payload.get("modelContextWindows")))
        cfg = ProviderConfig(
            id=pid,
            name=str(payload.get("name") or (existing.name if existing else "") or (preset["name"] if preset else pid)).strip(),
            kind=str(payload.get("kind") or (existing.kind if existing else "") or (preset["kind"] if preset else "openai_compat")).strip(),
            base_url=str(payload.get("baseUrl") or (existing.base_url if existing else "") or (preset["baseUrl"] if preset else "")).strip().rstrip("/"),
            api_key=api_key,
            models=models,
            default_model=default_model,
            enabled=bool(payload.get("enabled", True)),
            context_window=cw,
            model_context_windows=merged_cw,
            cli_engine=str(payload.get("cliEngine") or (existing.cli_engine if existing else "") or (preset.get("cliEngine", "") if preset else "")).strip().lower(),
            cli_command=str(payload.get("cliCommand") or (existing.cli_command if existing else "") or (preset.get("cliCommand", "") if preset else "")).strip(),
        )
        if existing:
            items = [cfg if p.id == pid else p for p in items]
        else:
            items.append(cfg)
        raw["providers"] = [p.to_dict(include_key=True) for p in items]
        if activate or not raw.get("activeProviderId"):
            raw["activeProviderId"] = cfg.id
            raw["activeModel"] = cfg.default_model
        self._save_raw_providers(raw)
        return self.list_providers()

    def remove_provider(self, provider_id: str) -> dict[str, Any]:
        raw = self._load_raw_providers()
        items = [p for p in raw.get("providers", []) if p.get("id") != provider_id]
        raw["providers"] = items
        if raw.get("activeProviderId") == provider_id:
            if items:
                raw["activeProviderId"] = items[0]["id"]
                raw["activeModel"] = items[0].get("defaultModel", "")
            else:
                raw["activeProviderId"] = ""
                raw["activeModel"] = ""
        self._save_raw_providers(raw)
        return self.list_providers()

    def set_active(self, provider_id: str, model: str = "") -> dict[str, Any]:
        raw = self._load_raw_providers()
        cfg = self.get_provider(provider_id)
        if not cfg:
            raise ValueError("未找到指定的模型服务商")
        raw["activeProviderId"] = cfg.id
        chosen = model.strip() or cfg.default_model or (cfg.models[0] if cfg.models else "")
        raw["activeModel"] = chosen
        self._save_raw_providers(raw)
        return self.list_providers()

    def resolve_llm(
        self,
        *,
        provider_id: str = "",
        model: str = "",
        session_key: str = "",
    ) -> tuple[ProviderConfig | None, str]:
        raw = self._load_raw_providers()
        req_pid = provider_id.strip()
        active_pid = str(raw.get("activeProviderId") or "")
        target_id = req_pid or active_pid
        cfg = self.get_provider(target_id) if target_id else None
        fell_back = False
        if cfg is None or (req_pid and not cfg.is_ready() and not session_key.strip()):
            for item in raw.get("providers", []):
                cand = ProviderConfig.from_dict(item)
                if cand.is_ready():
                    cfg = cand
                    fell_back = bool(req_pid and cand.id != req_pid)
                    break
        if cfg is None and self._env_override:
            cfg = self._env_override
            fell_back = bool(req_pid and cfg.id != req_pid)
        if cfg is None and session_key.strip():
            # Ephemeral key fallback without persisting to disk.
            preset = PRESET_MAP["openai"]
            if session_key.startswith("sk-ant-"):
                preset = PRESET_MAP["anthropic"]
            elif session_key.startswith("sk-"):
                preset = PRESET_MAP["deepseek"] if len(session_key) <= 40 else PRESET_MAP["openai"]
            cfg = ProviderConfig(
                id=preset["id"],
                name=preset["name"],
                kind=preset["kind"],
                base_url=preset["baseUrl"],
                api_key=session_key.strip(),
                models=list(preset["models"]),
                default_model=preset["defaultModel"],
            )
        if cfg is not None and session_key.strip():
            cfg = ProviderConfig(
                id=cfg.id,
                name=cfg.name,
                kind=cfg.kind,
                base_url=cfg.base_url,
                api_key=session_key.strip(),
                models=list(cfg.models),
                default_model=cfg.default_model,
                enabled=True,
                context_window=cfg.context_window,
                model_context_windows=dict(cfg.model_context_windows),
            )
        if cfg is None:
            return None, ""
        chosen_model = "" if fell_back else model.strip()
        if not chosen_model and cfg.id == active_pid:
            chosen_model = str(raw.get("activeModel") or "")
        if not chosen_model:
            chosen_model = cfg.default_model or (cfg.models[0] if cfg.models else "")
        return cfg, chosen_model

    def has_ready_provider(self) -> bool:
        cfg, model = self.resolve_llm()
        return bool(cfg and cfg.is_ready() and model)

    def resolve_context_window_info(self, provider: ProviderConfig | None, model: str) -> tuple[int, str]:
        kind = (
            "ollama"
            if provider is not None and (provider.kind == "ollama" or provider.id == "ollama")
            else (provider.kind if provider is not None else "")
        )
        override = provider.context_window if provider is not None else 0
        discovered = provider.model_context_windows if provider is not None else None
        if override >= 4096:
            return int(override), "override"
        found = _lookup_discovered(model, discovered)
        if found:
            return found, "api"
        return model_context_window(model, kind, 0, None), "catalog"

    def resolve_context_window(self, provider: ProviderConfig | None, model: str) -> int:
        limit, _source = self.resolve_context_window_info(provider, model)
        return limit

    def get_agent_config(self) -> AgentConfig:
        raw = self.store.local_get_json(self.AGENT_KEY) or {}
        default_dirs = [str(self.workspace_dir)]
        if not getattr(sys, "frozen", False) and self.project_root.exists() and str(self.project_root) not in default_dirs:
            default_dirs.append(str(self.project_root))
        workdirs = raw.get("workdirs")
        if not isinstance(workdirs, list) or not workdirs:
            workdirs = default_dirs
        else:
            workdirs = [str(Path(d).expanduser().resolve()) for d in workdirs if str(d).strip()]
        search_provider = str(raw.get("searchProvider", "ddg")).strip().lower()
        if search_provider not in ("ddg", "bing", "tavily", "brave"):
            search_provider = "ddg"
        search_secret = self.store.local_get_secret_json(self.SEARCH_KEY) or {}
        search_key = str(search_secret.get("apiKey", "")) if isinstance(search_secret, dict) else ""
        return AgentConfig(
            workdirs=workdirs,
            allow_shell=bool(raw.get("allowShell", True)),
            allow_python=bool(raw.get("allowPython", True)),
            search_provider=search_provider,
            search_api_key=search_key,
            approval_mode="tiered",
        )

    def update_agent_config(self, payload: dict[str, Any]) -> AgentConfig:
        cur = self.get_agent_config()
        if "workdirs" in payload and isinstance(payload["workdirs"], list):
            dirs: list[str] = []
            for d in payload["workdirs"]:
                s = str(d).strip()
                if not s:
                    continue
                p = Path(s).expanduser().resolve()
                if str(p) not in dirs:
                    dirs.append(str(p))
            if dirs:
                cur.workdirs = dirs
        if "allowShell" in payload:
            cur.allow_shell = bool(payload["allowShell"])
        if "allowPython" in payload:
            cur.allow_python = bool(payload["allowPython"])
        if "searchProvider" in payload:
            sp = str(payload["searchProvider"]).strip().lower()
            if sp in ("ddg", "bing", "tavily", "brave"):
                cur.search_provider = sp
        if "searchApiKey" in payload:
            k = str(payload["searchApiKey"]).strip()
            self.store.local_set_secret_json(self.SEARCH_KEY, {"apiKey": k} if k else None)
            cur.search_api_key = k
        self.store.local_set_json(
            self.AGENT_KEY,
            {
                "workdirs": cur.workdirs,
                "allowShell": cur.allow_shell,
                "allowPython": cur.allow_python,
                "searchProvider": cur.search_provider,
                "approvalMode": "tiered",
            },
        )
        return cur
