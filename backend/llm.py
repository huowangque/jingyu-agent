"""LangChain-backed multi-provider chat model factory and streaming adapter."""

from __future__ import annotations

import asyncio
import json
import re
import uuid
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

import anthropic
import httpx
import openai
from langchain_anthropic import ChatAnthropic

try:
    import httpx2  # type: ignore[import-not-found]
except ImportError:
    httpx2 = None  # type: ignore[assignment]
from langchain_anthropic.chat_models import _create_usage_metadata
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.outputs import ChatGenerationChunk
from langchain_openai import ChatOpenAI
from pydantic import PrivateAttr

from .config import ProviderConfig

EmitFn = Callable[[dict[str, Any]], Awaitable[None]]

_REASONING_MODELS = (
    "gpt-6",
    "gpt-5",
    "o1",
    "o3",
    "o4",
    "reasoner",
    "v4-pro",
    "r1",
    "gemini-4",
    "carbon",
    "neon",
    "argon",
)


@dataclass
class ToolCallItem:
    id: str
    name: str
    arguments: str  # JSON string

    def parsed_args(self) -> dict[str, Any]:
        if not self.arguments or not self.arguments.strip():
            return {}
        try:
            obj = json.loads(self.arguments)
            return obj if isinstance(obj, dict) else {"value": obj}
        except json.JSONDecodeError:
            return {"_raw": self.arguments}


@dataclass
class LLMResult:
    text: str = ""
    thinking: str = ""
    tool_calls: list[ToolCallItem] = field(default_factory=list)
    finish_reason: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    cached_tokens: int = 0
    model: str = ""


class LLMError(Exception):
    """Normalized provider API error with Chinese user-facing message."""

    def __init__(self, message: str, status: int = 0) -> None:
        super().__init__(message)
        self.status = status


def _format_http_error(status: int, body: str, provider_name: str) -> str:
    detail = ""
    try:
        data = json.loads(body)
        err = data.get("error")
        if isinstance(err, dict):
            detail = str(err.get("message") or "")
        elif isinstance(err, str):
            detail = err
        elif isinstance(data.get("message"), str):
            detail = data["message"]
    except Exception:
        detail = body.strip()[:200]
    suffix = f"：{detail[:200]}" if detail else ""
    if status in (401, 403):
        return f"{provider_name} API Key 无效或无权访问{suffix}"
    if status == 402:
        return f"{provider_name} 账户余额不足{suffix}"
    if status == 429:
        return f"{provider_name} 请求过于频繁或触发限流{suffix}"
    if status in (400, 422):
        return f"{provider_name} 未接受请求参数{suffix}"
    if status >= 500:
        return f"{provider_name} 服务暂时不可用 ({status}){suffix}"
    return f"{provider_name} 请求失败 ({status}){suffix}"


def _effort_max_tokens(effort: str) -> int:
    return {"none": 4096, "low": 8192, "high": 16384, "max": 32768}.get(effort, 8192)


def _openai_endpoint(base_url: str) -> str:
    b = base_url.rstrip("/")
    if b.endswith("/chat/completions"):
        return b
    if b.endswith("/v1") or b.endswith("/openai"):
        return b + "/chat/completions"
    return b + "/v1/chat/completions"


def normalize_openai_base_url(base_url: str) -> str:
    """Normalize an OpenAI-compatible base URL for the OpenAI SDK."""
    b = base_url.rstrip("/")
    if b.endswith("/chat/completions"):
        b = b[: -len("/chat/completions")].rstrip("/")
    if b.endswith("/v1") or b.endswith("/openai") or b.endswith("/v1beta/openai"):
        return b
    return b + "/v1"


def normalize_anthropic_base_url(base_url: str) -> str:
    """Normalize an Anthropic base URL (SDK appends /v1/messages)."""
    b = base_url.rstrip("/")
    if b.endswith("/v1/messages"):
        b = b[: -len("/v1/messages")].rstrip("/")
    if b.endswith("/v1"):
        b = b[: -len("/v1")].rstrip("/")
    return b


def _openai_models_endpoint(base_url: str) -> str:
    b = base_url.rstrip("/")
    if b.endswith("/chat/completions"):
        b = b[: -len("/chat/completions")]
    if b.endswith("/v1") or b.endswith("/openai"):
        return b + "/models"
    return b + "/v1/models"


def _anthropic_models_endpoint(base_url: str) -> str:
    b = base_url.rstrip("/")
    if b.endswith("/v1/messages"):
        b = b[: -len("/v1/messages")]
    if b.endswith("/v1"):
        return b + "/models"
    return b + "/v1/models"


def _anthropic_endpoint(base_url: str) -> str:
    b = base_url.rstrip("/")
    if b.endswith("/v1/messages"):
        return b
    if b.endswith("/v1"):
        return b + "/messages"
    return b + "/v1/messages"


def _sort_models_newest_first(items: list[dict[str, Any]]) -> list[str]:
    pairs: list[tuple[int, str]] = []
    for x in items:
        if not isinstance(x, dict) or not x.get("id"):
            continue
        mid = str(x["id"]).strip()
        if not mid:
            continue
        created = x.get("created") or x.get("created_at") or 0
        try:
            score = int(created)
        except (TypeError, ValueError):
            score = 0
        pairs.append((score, mid))
    if any(s > 0 for s, _ in pairs):
        pairs.sort(key=lambda t: (-t[0], t[1]))
    seen: set[str] = set()
    out: list[str] = []
    for _, mid in pairs:
        if mid not in seen:
            seen.add(mid)
            out.append(mid)
    return out[:120]


_CTX_MIN = 4096
_CTX_MAX = 32_000_000
_NUM_CTX_RE = re.compile(r"\bnum_ctx\s+(\d+)")


def _valid_ctx(val: Any) -> int:
    try:
        n = int(val)
    except (TypeError, ValueError):
        return 0
    return n if _CTX_MIN <= n <= _CTX_MAX else 0


def _extract_model_context_windows(items: list[dict[str, Any]]) -> dict[str, int]:
    """Extract per-model context window sizes from /models API payloads."""
    out: dict[str, int] = {}
    for x in items:
        if not isinstance(x, dict) or not x.get("id"):
            continue
        mid = str(x["id"]).strip()
        if not mid:
            continue
        candidates = (
            x.get("context_length"),
            x.get("context_window"),
            x.get("max_context_length"),
            x.get("max_model_len"),
            x.get("max_input_tokens"),
            x.get("input_token_limit"),
            x.get("inputTokenLimit"),
            (x.get("top_provider") or {}).get("context_length") if isinstance(x.get("top_provider"), dict) else None,
            (x.get("limits") or {}).get("context") if isinstance(x.get("limits"), dict) else None,
        )
        for cand in candidates:
            n = _valid_ctx(cand)
            if n:
                out[mid] = n
                break
    return out


async def _fetch_ollama_context_windows(
    client: httpx.AsyncClient,
    base_url: str,
    models: list[str],
) -> dict[str, int]:
    """Query Ollama /api/show for effective num_ctx or model_info context_length."""
    origin = base_url.rstrip("/")
    for suffix in ("/v1/models", "/v1"):
        if origin.endswith(suffix):
            origin = origin[: -len(suffix)].rstrip("/")
    out: dict[str, int] = {}
    for mid in models[:6]:
        if not mid:
            continue
        try:
            resp = await client.post(f"{origin}/api/show", json={"name": mid}, timeout=4.0)
            if resp.status_code != 200:
                continue
            body = resp.json()
            params = str(body.get("parameters") or "")
            m = _NUM_CTX_RE.search(params)
            if m:
                n = _valid_ctx(m.group(1))
                if n:
                    out[mid] = n
                    continue
            info = body.get("model_info") or {}
            if isinstance(info, dict):
                for k, v in info.items():
                    if str(k).endswith(".context_length"):
                        n = _valid_ctx(v)
                        if n:
                            out[mid] = n
                            break
        except Exception:
            continue
    return out


class _CacheAwareChatAnthropic(ChatAnthropic):
    """ChatAnthropic subclass preserving message_start input/cache usage across classic SSE streams."""

    _start_usage_meta: dict[str, Any] | None = PrivateAttr(default=None)

    def _make_message_chunk_from_anthropic_event(
        self,
        event: anthropic.types.RawMessageStreamEvent,
        *,
        stream_usage: bool = True,
        coerce_content_to_string: bool,
        block_start_event: anthropic.types.RawMessageStreamEvent | None = None,
    ) -> tuple[AIMessageChunk | None, anthropic.types.RawMessageStreamEvent | None]:
        msg, next_block_start = super()._make_message_chunk_from_anthropic_event(
            event,
            stream_usage=stream_usage,
            coerce_content_to_string=coerce_content_to_string,
            block_start_event=block_start_event,
        )
        if stream_usage and event.type == "message_start":
            start_usage = getattr(getattr(event, "message", None), "usage", None)
            if start_usage is not None:
                self._start_usage_meta = dict(_create_usage_metadata(start_usage))
        elif stream_usage and event.type == "message_delta" and msg is not None and self._start_usage_meta:
            start_m = self._start_usage_meta
            self._start_usage_meta = None
            um = dict(msg.usage_metadata or {})
            delta_in = int(um.get("input_tokens") or 0)
            delta_out = int(um.get("output_tokens") or 0)
            start_in = int(start_m.get("input_tokens") or 0)
            start_out = int(start_m.get("output_tokens") or 0)
            ind = dict(um.get("input_token_details") or {})
            for k, v in (start_m.get("input_token_details") or {}).items():
                if not ind.get(k) and v:
                    ind[k] = v
            # Backfill input_tokens without shrinking if message_delta omits cached tokens.
            merged_in = max(delta_in, start_in)
            merged_out = max(delta_out, start_out)
            um["input_tokens"] = merged_in
            um["output_tokens"] = merged_out
            um["total_tokens"] = merged_in + merged_out
            if ind:
                um["input_token_details"] = ind
            msg.usage_metadata = um  # type: ignore[assignment]
        return msg, next_block_start


class _ReasoningChatOpenAI(ChatOpenAI):
    """ChatOpenAI subclass preserving OpenAI-compatible reasoning_content deltas."""

    def _convert_chunk_to_generation_chunk(
        self,
        chunk: dict[str, Any],
        default_chunk_class: type,
        base_generation_info: dict[str, Any] | None,
    ) -> ChatGenerationChunk | None:
        gen = super()._convert_chunk_to_generation_chunk(chunk, default_chunk_class, base_generation_info)
        if gen is None:
            return None
        choices = chunk.get("choices") or chunk.get("chunk", {}).get("choices") or []
        if choices:
            delta = choices[0].get("delta") or {}
            reasoning = delta.get("reasoning_content") or delta.get("reasoning")
            if not (isinstance(reasoning, str) and reasoning):
                details = delta.get("reasoning_details")
                if isinstance(details, list):
                    parts: list[str] = []
                    for item in details:
                        if isinstance(item, dict):
                            txt = item.get("text") or item.get("summary")
                            if isinstance(txt, str) and txt:
                                parts.append(txt)
                    if parts:
                        reasoning = "".join(parts)
            if isinstance(reasoning, str) and reasoning:
                gen.message.additional_kwargs["reasoning_content"] = reasoning
        usage = chunk.get("usage") or chunk.get("chunk", {}).get("usage") or {}
        if isinstance(usage, dict) and hasattr(gen.message, "usage_metadata"):
            raw_in = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
            raw_out = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
            cached = int(
                usage.get("prompt_cache_hit_tokens")
                or usage.get("cache_read_input_tokens")
                or (usage.get("prompt_tokens_details") or {}).get("cached_tokens")
                or 0
            )
            reason = int((usage.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0)
            if raw_in > 0 or raw_out > 0 or cached > 0 or reason > 0:
                um = dict(gen.message.usage_metadata or {})
                if not um.get("input_tokens") and raw_in > 0:
                    um["input_tokens"] = raw_in
                if not um.get("output_tokens") and raw_out > 0:
                    um["output_tokens"] = raw_out
                um["total_tokens"] = int(um.get("input_tokens") or 0) + int(um.get("output_tokens") or 0)
                if cached > 0:
                    ind = dict(um.get("input_token_details") or {})
                    if not ind.get("cache_read"):
                        ind["cache_read"] = cached
                    um["input_token_details"] = ind
                if reason > 0:
                    outd = dict(um.get("output_token_details") or {})
                    if not outd.get("reasoning"):
                        outd["reasoning"] = reason
                    um["output_token_details"] = outd
                gen.message.usage_metadata = um
        return gen

    def _get_request_payload(
        self,
        input_: Any,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        payload = super()._get_request_payload(input_, stop=stop, **kwargs)
        wire_msgs = payload.get("messages")
        if isinstance(wire_msgs, list):
            lc_msgs = self._convert_input(input_).to_messages()
            if len(lc_msgs) == len(wire_msgs):
                for lc_m, wire_m in zip(lc_msgs, wire_msgs):
                    if isinstance(lc_m, AIMessage) and isinstance(wire_m, dict) and wire_m.get("role") == "assistant":
                        rc = (lc_m.additional_kwargs or {}).get("reasoning_content")
                        if isinstance(rc, str) and rc:
                            wire_m["reasoning_content"] = rc
        return payload


if httpx2 is not None:

    class _HttpxToHttpx2Transport(httpx2.AsyncBaseTransport):
        """Bridge an httpx async transport (used by unit test mocks) to httpx2 for Anthropic SDK v2."""

        def __init__(self, inner: httpx.AsyncBaseTransport) -> None:
            self._cli = httpx.AsyncClient(transport=inner, follow_redirects=True)

        async def handle_async_request(self, request: Any) -> Any:
            h_req = httpx.Request(
                method=request.method,
                url=str(request.url),
                headers=dict(request.headers),
                content=await request.aread(),
            )
            h_resp = await self._cli.send(h_req)
            return httpx2.Response(
                status_code=h_resp.status_code,
                headers=list(h_resp.headers.raw),
                content=h_resp.content,
            )

        async def aclose(self) -> None:
            await self._cli.aclose()


def extract_chunk_deltas(chunk: AIMessageChunk) -> tuple[str, str]:
    """Extract (text_delta, thinking_delta) from OpenAI-compat or Anthropic stream chunks."""
    text_parts: list[str] = []
    thinking_parts: list[str] = []

    ak = chunk.additional_kwargs or {}
    reasoning = ak.get("reasoning_content") or ak.get("reasoning")
    if isinstance(reasoning, str) and reasoning:
        thinking_parts.append(reasoning)

    content = chunk.content
    if isinstance(content, str):
        if content:
            text_parts.append(content)
    elif isinstance(content, list):
        for block in content:
            if isinstance(block, str):
                if block:
                    text_parts.append(block)
            elif isinstance(block, dict):
                btype = block.get("type")
                if btype == "thinking":
                    th = block.get("thinking")
                    if isinstance(th, str) and th:
                        thinking_parts.append(th)
                elif btype == "reasoning":
                    txt = block.get("text") or block.get("reasoning")
                    if isinstance(txt, str) and txt:
                        thinking_parts.append(txt)
                    else:
                        summary = block.get("summary")
                        if isinstance(summary, list):
                            for entry in summary:
                                if isinstance(entry, dict):
                                    stxt = entry.get("text")
                                    if isinstance(stxt, str) and stxt:
                                        thinking_parts.append(stxt)
                elif btype == "text":
                    txt = block.get("text")
                    if isinstance(txt, str) and txt:
                        text_parts.append(txt)

    return "".join(text_parts), "".join(thinking_parts)


def _supports_openai_prompt_cache_key(provider: ProviderConfig) -> bool:
    if provider.kind not in ("openai", "openai_compat"):
        return False
    return provider.id.strip().lower() == "openai" or "api.openai.com" in provider.base_url.lower()


def extract_usage_counts(msg: BaseMessage | None) -> tuple[int, int, int, int]:
    """Extract (input_tokens, output_tokens, reasoning_tokens, cached_tokens) from a LangChain message."""
    if msg is None:
        return 0, 0, 0, 0
    in_tok = 0
    out_tok = 0
    reason_tok = 0
    cache_tok = 0

    meta = getattr(msg, "usage_metadata", None)
    if isinstance(meta, dict):
        in_tok = int(meta.get("input_tokens") or 0)
        out_tok = int(meta.get("output_tokens") or 0)
        in_det = meta.get("input_token_details") or {}
        if isinstance(in_det, dict):
            cache_tok = int(
                in_det.get("cache_read")
                or in_det.get("priority_cache_read")
                or in_det.get("flex_cache_read")
                or 0
            )
        out_det = meta.get("output_token_details") or {}
        if isinstance(out_det, dict):
            reason_tok = int(
                out_det.get("reasoning")
                or out_det.get("priority_reasoning")
                or out_det.get("flex_reasoning")
                or 0
            )

    rmeta = getattr(msg, "response_metadata", None) or {}
    usage = rmeta.get("token_usage") or rmeta.get("usage") or {}
    if isinstance(usage, dict) and (in_tok == 0 and out_tok == 0 or cache_tok == 0 or reason_tok == 0):
        if in_tok == 0 and out_tok == 0:
            raw_prompt = usage.get("prompt_tokens")
            if raw_prompt is not None:
                in_tok = int(raw_prompt or 0)
            else:
                # Mirror LangChain Anthropic total input_tokens by including cached tokens.
                in_tok = (
                    int(usage.get("input_tokens") or 0)
                    + int(usage.get("cache_read_input_tokens") or 0)
                    + int(usage.get("cache_creation_input_tokens") or 0)
                )
            out_tok = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
        if cache_tok == 0:
            cache_tok = int(
                usage.get("prompt_cache_hit_tokens")
                or usage.get("cache_read_input_tokens")
                or (usage.get("prompt_tokens_details") or {}).get("cached_tokens")
                or 0
            )
        if reason_tok == 0:
            reason_tok = int((usage.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0)

    return in_tok, out_tok, reason_tok, cache_tok


def merge_stream_usage(
    current: tuple[int, int, int, int],
    chunk: BaseMessage,
) -> tuple[int, int, int, int]:
    """Keep the latest positive usage counts without summing cumulative stream chunks."""
    cur_in, cur_out, cur_reason, cur_cache = current
    c_in, c_out, c_reason, c_cache = extract_usage_counts(chunk)
    return (
        c_in if c_in > 0 else cur_in,
        c_out if c_out > 0 else cur_out,
        c_reason if c_reason > 0 else cur_reason,
        c_cache if c_cache > 0 else cur_cache,
    )


def normalize_llm_exception(exc: Exception, provider_name: str) -> LLMError:
    """Convert OpenAI, Anthropic, or HTTPX exceptions into localized LLMError instances."""
    if isinstance(exc, LLMError):
        return exc
    if isinstance(exc, (openai.APIStatusError, anthropic.APIStatusError)):
        raw = ""
        try:
            raw = exc.response.text
        except Exception:
            raw = str(exc)
        return LLMError(_format_http_error(exc.status_code, raw, provider_name), exc.status_code)
    conn_err_types: tuple[type[BaseException], ...] = (
        httpx.HTTPError,
        openai.APIConnectionError,
        anthropic.APIConnectionError,
    ) + ((httpx2.HTTPError,) if httpx2 is not None else ())
    if isinstance(exc, conn_err_types):
        return LLMError(f"连接 {provider_name} 失败：{exc}")
    return LLMError(f"调用 {provider_name} 失败：{exc}")


def is_retryable_param_error(exc: Exception) -> bool:
    """Return True if a provider rejected optional request parameters with HTTP 400 or 422."""
    return isinstance(exc, (openai.APIStatusError, anthropic.APIStatusError)) and exc.status_code in (400, 422)


def dict_messages_to_lc(raw_messages: list[dict[str, Any]]) -> list[BaseMessage]:
    """Convert OpenAI-style dict messages to LangChain BaseMessage objects."""
    out: list[BaseMessage] = []
    for m in raw_messages:
        role = m.get("role", "user")
        content = m.get("content")
        if role == "system":
            out.append(SystemMessage(content=str(content or "")))
        elif role == "tool":
            out.append(
                ToolMessage(
                    content=content if isinstance(content, str) else json.dumps(content, ensure_ascii=False),
                    tool_call_id=str(m.get("tool_call_id") or ""),
                    name=str(m.get("name") or "") or None,
                )
            )
        elif role == "assistant":
            lc_calls: list[dict[str, Any]] = []
            for tc in m.get("tool_calls") or []:
                fn = tc.get("function") or {}
                raw_args = fn.get("arguments") or "{}"
                try:
                    parsed = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
                except Exception:
                    parsed = {}
                if not isinstance(parsed, dict):
                    parsed = {"value": parsed}
                lc_calls.append(
                    {
                        "id": str(tc.get("id") or f"call_{uuid.uuid4().hex[:12]}"),
                        "name": str(fn.get("name") or ""),
                        "args": parsed,
                    }
                )
            out.append(AIMessage(content=str(content or ""), tool_calls=lc_calls))
        else:
            out.append(HumanMessage(content=content if isinstance(content, (str, list)) else str(content or "")))
    return out


class LLMClient:
    """Factory and streaming wrapper backed by LangChain ChatOpenAI and ChatAnthropic."""

    def __init__(self, timeout: float = 180.0, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self.timeout = timeout
        self.transport = transport
        self._shared_http: httpx.AsyncClient | None = None
        self._shared_http_loop: int = 0
        self._shared_http2: Any = None
        self._shared_http2_loop: int = 0

    @staticmethod
    def _current_loop_id() -> int:
        try:
            return id(asyncio.get_running_loop())
        except RuntimeError:
            return 0

    def _make_client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            timeout=httpx.Timeout(self.timeout, connect=20.0),
            limits=httpx.Limits(max_keepalive_connections=20, max_connections=50),
            follow_redirects=True,
            transport=self.transport,
        )

    def _get_pooled_http(self) -> tuple[httpx.AsyncClient, httpx.AsyncClient | None]:
        """Return (client, owned_to_close). Pooled clients reuse TCP/TLS keep-alive across ReAct steps."""
        if self.transport is not None:
            cli = self._make_client()
            return cli, cli
        lid = self._current_loop_id()
        if self._shared_http is not None and not self._shared_http.is_closed and self._shared_http_loop == lid and lid != 0:
            return self._shared_http, None
        cli = self._make_client()
        if lid != 0:
            self._shared_http = cli
            self._shared_http_loop = lid
            return cli, None
        return cli, cli

    def _get_pooled_http2(self) -> tuple[Any, Any | None]:
        """Return a pooled httpx2 client when available, falling back cleanly to httpx."""
        if httpx2 is None:
            return self._get_pooled_http()
        if self.transport is not None:
            cli2 = httpx2.AsyncClient(
                transport=_HttpxToHttpx2Transport(self.transport),
                timeout=httpx2.Timeout(self.timeout, connect=20.0),
            )
            return cli2, cli2
        lid = self._current_loop_id()
        if self._shared_http2 is not None and not self._shared_http2.is_closed and self._shared_http2_loop == lid and lid != 0:
            return self._shared_http2, None
        cli2 = httpx2.AsyncClient(
            timeout=httpx2.Timeout(self.timeout, connect=20.0),
            limits=httpx2.Limits(max_keepalive_connections=16, max_connections=40),
        )
        if lid != 0:
            self._shared_http2 = cli2
            self._shared_http2_loop = lid
            return cli2, None
        return cli2, cli2

    async def aclose(self) -> None:
        """Close pooled HTTP clients cleanly during server shutdown."""
        if self._shared_http is not None:
            cli = self._shared_http
            self._shared_http = None
            self._shared_http_loop = 0
            if not cli.is_closed:
                try:
                    await cli.aclose()
                except Exception:
                    pass
        if self._shared_http2 is not None:
            cli2 = self._shared_http2
            self._shared_http2 = None
            self._shared_http2_loop = 0
            if not cli2.is_closed:
                try:
                    await cli2.aclose()
                except Exception:
                    pass

    def build_chat_model(
        self,
        provider: ProviderConfig,
        model: str,
        *,
        effort: str = "high",
        include_optional: bool = True,
        stream_usage: bool = True,
        context_limit: int = 0,
        prompt_cache_key: str = "",
    ) -> tuple[BaseChatModel, Any | None]:
        """Build a LangChain chat model instance and return any caller-owned HTTP client to close."""
        max_tokens = min(16384, _effort_max_tokens(effort))
        if context_limit >= 4096:
            max_tokens = min(max_tokens, max(1024, context_limit // 4))
        if provider.kind == "anthropic":
            base_url = normalize_anthropic_base_url(provider.base_url)
            llm = _CacheAwareChatAnthropic(
                model=model,
                api_key=provider.api_key or "missing",
                anthropic_api_url=base_url,
                max_tokens=max_tokens,
                max_retries=0,
                default_request_timeout=self.timeout,
                streaming=True,
                stream_usage=True,
            )
            cli2, owned2 = self._get_pooled_http2()
            llm.__dict__["_async_client"] = anthropic.AsyncAnthropic(
                api_key=provider.api_key or "missing",
                base_url=base_url,
                max_retries=0,
                timeout=self.timeout,
                http_client=cli2,
            )
            return llm, owned2

        async_client, owned_http = self._get_pooled_http()
        kwargs: dict[str, Any] = {
            "model": model,
            "api_key": provider.api_key or "ollama",
            "base_url": normalize_openai_base_url(provider.base_url),
            "max_retries": 0,
            "streaming": True,
            "stream_usage": stream_usage,
            "http_async_client": async_client,
            "timeout": self.timeout,
        }
        if include_optional:
            kwargs["max_tokens"] = max_tokens
            if effort in ("low", "high", "max") and any(k in model.lower() for k in _REASONING_MODELS):
                kwargs["reasoning_effort"] = "high" if effort == "max" else effort
            if prompt_cache_key and _supports_openai_prompt_cache_key(provider):
                kwargs["extra_body"] = {"prompt_cache_key": prompt_cache_key}
        return _ReasoningChatOpenAI(**kwargs), owned_http

    async def stream_chat(
        self,
        provider: ProviderConfig,
        model: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        effort: str = "high",
        emit: EmitFn | None = None,
        tool_choice: str | None = None,
    ) -> LLMResult:
        if provider.kind == "cli_subscription":
            from .subscription_cli import run_subscription_turn

            sys_parts = [str(m.get("content") or "") for m in messages if m.get("role") == "system"]
            conv_msgs = [m for m in messages if m.get("role") in ("user", "assistant")]
            try:
                out = await run_subscription_turn(
                    provider,
                    model,
                    conv_msgs,
                    system_prompt="\n\n".join(p for p in sys_parts if p.strip()),
                    exec_mode="ask",
                    allow_tools=False,
                    emit=emit,
                )
            except Exception as exc:
                raise LLMError(str(exc)) from exc
            return LLMResult(
                text=str(out.get("final_text") or ""),
                thinking=str(out.get("thinking") or ""),
                input_tokens=int(out.get("input_tokens") or 0),
                output_tokens=int(out.get("output_tokens") or 0),
                cached_tokens=int(out.get("cached_tokens") or 0),
                model=model,
            )

        lc_messages = dict_messages_to_lc(messages)
        for attempt in range(2):
            include_optional = attempt == 0
            chat_model, owned_client = self.build_chat_model(
                provider,
                model,
                effort=effort,
                include_optional=include_optional,
            )
            runnable: Any = chat_model
            if tools:
                if tool_choice:
                    runnable = chat_model.bind_tools(tools, tool_choice=tool_choice)
                else:
                    runnable = chat_model.bind_tools(tools)

            result = LLMResult(model=model)
            agg: AIMessageChunk | None = None
            stream_usage_counts = (0, 0, 0, 0)
            try:
                async for chunk in runnable.astream(lc_messages):
                    if not isinstance(chunk, AIMessageChunk):
                        continue
                    stream_usage_counts = merge_stream_usage(stream_usage_counts, chunk)
                    agg = chunk if agg is None else agg + chunk
                    txt, th = extract_chunk_deltas(chunk)
                    if th:
                        result.thinking += th
                        if emit:
                            await emit({"thinking": th})
                    if txt:
                        result.text += txt
                        if emit:
                            await emit({"text": txt})
            except Exception as exc:
                if attempt == 0 and provider.kind != "anthropic" and is_retryable_param_error(exc):
                    continue
                raise normalize_llm_exception(exc, provider.name) from exc
            finally:
                if owned_client is not None:
                    await owned_client.aclose()

            if agg is not None:
                in_tok, out_tok, reason_tok, cache_tok = stream_usage_counts
                if in_tok == 0 and out_tok == 0:
                    in_tok, out_tok, reason_tok, cache_tok = extract_usage_counts(agg)
                result.input_tokens = in_tok
                result.output_tokens = out_tok
                result.reasoning_tokens = reason_tok
                result.cached_tokens = cache_tok
                rmeta = agg.response_metadata or {}
                sr = rmeta.get("finish_reason") or rmeta.get("stop_reason") or ""
                if sr:
                    result.finish_reason = "tool_calls" if sr == "tool_use" else str(sr)
                for tc in agg.tool_calls or []:
                    if not tc.get("name"):
                        continue
                    result.tool_calls.append(
                        ToolCallItem(
                            id=str(tc.get("id") or f"call_{uuid.uuid4().hex[:12]}"),
                            name=str(tc["name"]),
                            arguments=json.dumps(tc.get("args") or {}, ensure_ascii=False),
                        )
                    )
            return result

        raise LLMError(f"{provider.name} 请求失败")

    async def test_provider(self, provider: ProviderConfig, model: str = "") -> dict[str, Any]:
        if provider.kind == "cli_subscription":
            from .subscription_cli import inspect_subscription, resolve_cli_engine

            info = await inspect_subscription(resolve_cli_engine(provider), provider.cli_command)
            return {
                "ok": bool(info.get("ok")),
                "models": provider.models,
                "contextWindows": {},
                "subscription": info,
                "message": str(info.get("message") or ""),
            }
        if not provider.base_url:
            return {"ok": False, "models": [], "message": "请填写 Base URL"}
        if provider.kind != "ollama" and provider.id in ("openai", "anthropic", "deepseek", "gemini") and not provider.api_key:
            return {"ok": False, "models": [], "message": "请填写 API Key"}

        if provider.kind == "anthropic":
            anth_headers = {
                "x-api-key": provider.api_key,
                "anthropic-version": "2023-06-01",
            }
            target_model = model or provider.default_model or (provider.models[0] if provider.models else "claude-sonnet-5-5")
            try:
                async with self._make_client() as client:
                    # Prefer GET /v1/models to discover the latest live Claude model IDs.
                    list_resp = await client.get(
                        _anthropic_models_endpoint(provider.base_url),
                        headers=anth_headers,
                        params={"limit": 100},
                    )
                    if list_resp.status_code == 200:
                        data = list_resp.json()
                        raw_items = data.get("data") or []
                        models = _sort_models_newest_first(raw_items)
                        cw_map = _extract_model_context_windows(raw_items)
                        return {
                            "ok": True,
                            "models": models if models else provider.models,
                            "contextWindows": cw_map,
                            "message": f"已连接 {provider.name}" + (f"（发现 {len(models)} 个模型）" if models else ""),
                        }
                    if list_resp.status_code in (404, 405):
                        resp = await client.post(
                            _anthropic_endpoint(provider.base_url),
                            headers={**anth_headers, "Content-Type": "application/json"},
                            json={
                                "model": target_model,
                                "max_tokens": 1,
                                "messages": [{"role": "user", "content": "hi"}],
                            },
                        )
                        if resp.status_code == 200:
                            return {"ok": True, "models": provider.models, "contextWindows": {}, "message": f"已连接 {provider.name}"}
                        return {"ok": False, "models": [], "contextWindows": {}, "message": _format_http_error(resp.status_code, resp.text, provider.name)}
                    return {"ok": False, "models": [], "contextWindows": {}, "message": _format_http_error(list_resp.status_code, list_resp.text, provider.name)}
            except httpx.HTTPError as exc:
                return {"ok": False, "models": [], "message": f"连接失败：{exc}"}

        headers: dict[str, str] = {}
        if provider.api_key:
            headers["Authorization"] = f"Bearer {provider.api_key}"
        try:
            async with self._make_client() as client:
                resp = await client.get(_openai_models_endpoint(provider.base_url), headers=headers)
                if resp.status_code == 200:
                    data = resp.json()
                    raw_items = data.get("data") or []
                    models = _sort_models_newest_first(raw_items)
                    cw_map = _extract_model_context_windows(raw_items)
                    if provider.kind == "ollama":
                        probe_models = models or provider.models
                        cw_map.update(await _fetch_ollama_context_windows(client, provider.base_url, probe_models))
                    return {
                        "ok": True,
                        "models": models if models else provider.models,
                        "contextWindows": cw_map,
                        "message": f"已连接 {provider.name}" + (f"（发现 {len(models)} 个模型）" if models else ""),
                    }
                # Fallback to a tiny completion probe if /models is unsupported.
                target_model = model or provider.default_model or (provider.models[0] if provider.models else "")
                if resp.status_code in (404, 405) and target_model:
                    probe = await client.post(
                        _openai_endpoint(provider.base_url),
                        headers={**headers, "Content-Type": "application/json"},
                        json={
                            "model": target_model,
                            "max_tokens": 1,
                            "messages": [{"role": "user", "content": "hi"}],
                        },
                    )
                    if probe.status_code == 200:
                        return {"ok": True, "models": provider.models, "contextWindows": {}, "message": f"已连接 {provider.name}"}
                    return {"ok": False, "models": [], "contextWindows": {}, "message": _format_http_error(probe.status_code, probe.text, provider.name)}
                return {"ok": False, "models": [], "contextWindows": {}, "message": _format_http_error(resp.status_code, resp.text, provider.name)}
        except httpx.HTTPError as exc:
            return {"ok": False, "models": [], "message": f"连接失败：{exc}"}
