"""Interactive local browser manager driven by Playwright using installed Edge/Chrome."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
import secrets
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlsplit, urlunsplit

from ..config import ConfigManager
from ..store import Store
from .registry import RiskAssessment, ToolContext, ToolDef, always_auto

EDGE_CANDIDATES = [
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
]

BLOCKED_HOSTS = frozenset({"169.254.169.254", "metadata.google.internal"})
PANEL_VIEWPORT = {"width": 1152, "height": 720}
PANEL_IDLE_SECONDS = 1200.0


@dataclass
class _PanelTab:
    page: Any
    revision: str = ""
    view: dict[str, Any] | None = None
    controls: dict[int, dict[str, Any]] = field(default_factory=dict)
    history: list[str] = field(default_factory=list)
    history_idx: int = -1
    search_info: dict[str, str] | None = None
    last_find_query: str = ""
    last_find_idx: int = -1
    last_active: float = field(default_factory=time.monotonic)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


def _format_browser_error(exc: Exception) -> str:
    msg = str(exc or "").strip()
    low = msg.lower()
    if "timeout" in low:
        return "网页加载超时，请检查网络或地址是否正确"
    if "err_name_not_resolved" in low:
        return "无法解析该域名，请确认网址是否正确"
    if "err_connection_refused" in low:
        return "目标服务器拒绝连接"
    if "err_connection" in low or "err_network" in low or "err_internet" in low:
        return "网络连接失败，无法打开该网页"
    if "err_blocked" in low or "err_aborted" in low:
        return "网页请求被阻止或已中止"
    return msg.splitlines()[0][:200] if msg else "浏览器操作失败"


def _validate_browser_url(raw_url: str) -> str:
    url = raw_url.strip()
    if not url:
        raise ValueError("URL cannot be empty")
    if "://" not in url:
        url = "https://" + url
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise PermissionError("Only http/https URLs are permitted in the browser tool")
    host = parsed.hostname.lower().rstrip(".")
    if host in BLOCKED_HOSTS:
        raise PermissionError(f"Blocked cloud metadata host: {host}")
    return url


def _find_browser_executable() -> str | None:
    for p in EDGE_CANDIDATES:
        if p.exists():
            return str(p)
    return None


def _safe_filename(name: str, default_ext: str = ".png") -> str:
    clean = re.sub(r"[^A-Za-z0-9._-]", "_", name.strip())[:80]
    if not clean:
        clean = f"capture_{int(time.time() * 1000)}{default_ext}"
    if "." not in clean:
        clean += default_ext
    return clean


class BrowserManager:
    """Lazy persistent Playwright browser context reusing local Edge or Chrome."""

    def __init__(self, store: Store, config_mgr: ConfigManager) -> None:
        self.store = store
        self.config_mgr = config_mgr
        self.profile_dir = self.store.data_dir / "browser_profile"
        self.downloads_dir = self.config_mgr.workspace_dir / "downloads"
        self.screenshots_dir = self.config_mgr.workspace_dir / "screenshots"
        self._lock = asyncio.Lock()
        self._pw: Any = None
        self._context: Any = None
        self._page: Any = None
        self._headless: bool = True
        self._panel_tabs: dict[tuple[str, int], _PanelTab] = {}

    def availability(self) -> dict[str, Any]:
        try:
            import playwright  # noqa: F401

            pw_ok = True
        except ImportError:
            pw_ok = False
        exe = _find_browser_executable()
        active_url = ""
        active_title = ""
        if self._page is not None:
            try:
                if not self._page.is_closed():
                    active_url = self._page.url
            except Exception:
                pass
        return {
            "available": pw_ok,
            "executable": exe or "playwright-default",
            "active": self._context is not None,
            "url": active_url,
            "title": active_title,
            "downloadsDir": str(self.downloads_dir),
            "screenshotsDir": str(self.screenshots_dir),
        }

    async def _ensure_context(self, headless: bool = True) -> Any:
        async with self._lock:
            if self._context is not None and self._headless != headless:
                await self._close_locked()
            if self._context is None:
                from playwright.async_api import async_playwright

                self.profile_dir.mkdir(parents=True, exist_ok=True)
                self.downloads_dir.mkdir(parents=True, exist_ok=True)
                self.screenshots_dir.mkdir(parents=True, exist_ok=True)
                self._pw = await async_playwright().start()
                kwargs: dict[str, Any] = {
                    "headless": headless,
                    "accept_downloads": True,
                    "downloads_path": str(self.downloads_dir),
                    "viewport": {"width": 1280, "height": 860},
                }
                exe = _find_browser_executable()
                if exe:
                    kwargs["executable_path"] = exe
                self._context = await self._pw.chromium.launch_persistent_context(str(self.profile_dir), **kwargs)
                self._headless = headless
            return self._context

    async def _ensure_page(self, headless: bool = True) -> Any:
        ctx = await self._ensure_context(headless=headless)
        async with self._lock:
            if self._page is None or self._page.is_closed():
                pages = ctx.pages
                self._page = pages[0] if pages else await ctx.new_page()
            return self._page

    async def _close_locked(self) -> None:
        self._panel_tabs.clear()
        if self._context is not None:
            try:
                await self._context.close()
            except Exception:
                pass
            self._context = None
            self._page = None
        if self._pw is not None:
            try:
                await self._pw.stop()
            except Exception:
                pass
            self._pw = None

    async def close(self) -> None:
        async with self._lock:
            await self._close_locked()

    async def _snapshot(self, page: Any, max_chars: int = 16000) -> dict[str, Any]:
        title = ""
        try:
            title = await page.title()
        except Exception:
            pass
        text = ""
        try:
            text = await page.evaluate("() => (document.body ? document.body.innerText : '').trim()")
        except Exception:
            pass
        elements: list[dict[str, Any]] = []
        try:
            elements = await page.evaluate(
                """() => {
                    const out = [];
                    const els = document.querySelectorAll('a[href], button, input, textarea, select, [role="button"]');
                    for (const el of els) {
                        if (out.length >= 60) break;
                        const rect = el.getBoundingClientRect();
                        if (rect.width === 0 || rect.height === 0) continue;
                        let sel = el.tagName.toLowerCase();
                        if (el.id) sel = '#' + CSS.escape(el.id);
                        else if (el.getAttribute('name')) sel += '[name="' + el.getAttribute('name') + '"]';
                        else if (el.getAttribute('data-testid')) sel += '[data-testid="' + el.getAttribute('data-testid') + '"]';
                        else if (el.getAttribute('aria-label')) sel += '[aria-label="' + el.getAttribute('aria-label') + '"]';
                        const label = (el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim().slice(0, 80);
                        out.push({ tag: el.tagName.toLowerCase(), role: el.getAttribute('role') || '', text: label, selector: sel });
                    }
                    return out;
                }"""
            )
        except Exception:
            pass
        return {
            "url": page.url,
            "title": title,
            "content": str(text)[:max_chars],
            "truncated": len(str(text)) > max_chars,
            "elements": elements,
        }

    async def open_url(self, raw_url: str, wait_until: str = "domcontentloaded", headless: bool = True) -> dict[str, Any]:
        url = _validate_browser_url(raw_url)
        if wait_until not in ("load", "domcontentloaded", "networkidle"):
            wait_until = "domcontentloaded"
        page = await self._ensure_page(headless=headless)
        await page.goto(url, wait_until=wait_until, timeout=30000)
        return await self._snapshot(page)

    async def read_current(self, max_chars: int = 16000) -> dict[str, Any]:
        if self._page is None or self._page.is_closed():
            raise RuntimeError("No active browser page. Call browser_open first.")
        return await self._snapshot(self._page, max_chars=max(1000, min(40000, max_chars)))

    async def screenshot(self, filename: str | None = None, full_page: bool = False) -> dict[str, Any]:
        if self._page is None or self._page.is_closed():
            raise RuntimeError("No active browser page. Call browser_open first.")
        self.screenshots_dir.mkdir(parents=True, exist_ok=True)
        fname = _safe_filename(filename or "", ".png")
        out_path = (self.screenshots_dir / fname).resolve()
        await self._page.screenshot(path=str(out_path), full_page=bool(full_page))
        return {"ok": True, "path": str(out_path), "url": self._page.url, "bytes": out_path.stat().st_size}

    async def act(
        self,
        action: str,
        *,
        selector: str | None = None,
        text: str | None = None,
        key: str | None = None,
        delta_y: int = 600,
    ) -> dict[str, Any]:
        if self._page is None or self._page.is_closed():
            raise RuntimeError("No active browser page. Call browser_open first.")
        page = self._page
        op = action.strip().lower()
        if op == "click":
            if not selector:
                raise ValueError("selector is required for click")
            await page.locator(selector).first.click(timeout=15000)
            await page.wait_for_timeout(400)
        elif op == "fill":
            if not selector:
                raise ValueError("selector is required for fill")
            await page.locator(selector).first.fill(str(text or ""), timeout=15000)
        elif op == "press":
            if not key:
                raise ValueError("key is required for press")
            if selector:
                await page.locator(selector).first.press(key, timeout=15000)
            else:
                await page.keyboard.press(key)
            await page.wait_for_timeout(300)
        elif op == "scroll":
            await page.mouse.wheel(0, int(delta_y))
            await page.wait_for_timeout(250)
        elif op == "back":
            await page.go_back(wait_until="domcontentloaded", timeout=15000)
        elif op == "forward":
            await page.go_forward(wait_until="domcontentloaded", timeout=15000)
        elif op == "wait":
            await page.wait_for_timeout(min(10000, max(100, int(delta_y or 1000))))
        else:
            raise ValueError(f"Unsupported browser action: {action}")
        return await self._snapshot(page)

    async def download(self, target: str) -> dict[str, Any]:
        if self._page is None or self._page.is_closed():
            raise RuntimeError("No active browser page. Call browser_open first.")
        page = self._page
        self.downloads_dir.mkdir(parents=True, exist_ok=True)
        t = target.strip()
        if not t:
            raise ValueError("target selector or URL is required")
        async with page.expect_download(timeout=30000) as dl_info:
            if t.startswith("http://") or t.startswith("https://"):
                _validate_browser_url(t)
                await page.evaluate(
                    "(u) => { const a = document.createElement('a'); a.href = u; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); }",
                    t,
                )
            else:
                await page.locator(t).first.click(timeout=15000)
        dl = await dl_info.value
        suggested = _safe_filename(dl.suggested_filename or "download.bin", "")
        dest = (self.downloads_dir / suggested).resolve()
        await dl.save_as(str(dest))
        return {"ok": True, "path": str(dest), "filename": dest.name, "bytes": dest.stat().st_size}

    async def _prune_idle_tabs(self) -> None:
        now = time.monotonic()
        stale: list[tuple[str, int]] = []
        for key, tab in list(self._panel_tabs.items()):
            closed = False
            try:
                closed = tab.page.is_closed()
            except Exception:
                closed = True
            if closed or now - tab.last_active > PANEL_IDLE_SECONDS:
                stale.append(key)
        for key in stale:
            tab = self._panel_tabs.pop(key, None)
            if tab is not None:
                try:
                    await tab.page.close()
                except Exception:
                    pass

    def _record_history(self, tab: _PanelTab, url: str) -> None:
        if not url:
            return
        if 0 <= tab.history_idx < len(tab.history) and tab.history[tab.history_idx] == url:
            return
        if tab.history_idx >= 0:
            tab.history = tab.history[: tab.history_idx + 1]
        tab.history.append(url)
        tab.history_idx = len(tab.history) - 1

    async def _capture_panel_page(self, tab: _PanelTab) -> dict[str, Any]:
        page = tab.page
        info = await page.evaluate(
            """() => {
                const vw = window.innerWidth || 1152;
                const vh = window.innerHeight || 720;
                const maxScroll = Math.max(0, document.documentElement.scrollHeight - vh);
                const progress = maxScroll === 0 ? 100 : Math.min(100, Math.max(0, Math.round((window.scrollY / maxScroll) * 100)));
                const text = (document.body ? document.body.innerText : '').trim().slice(0, 24000);
                const controls = [];
                const els = document.querySelectorAll('a[href], button, [role="button"], [role="link"], input[type="submit"], input[type="button"]');
                for (const el of els) {
                    if (controls.length >= 60) break;
                    const rect = el.getBoundingClientRect();
                    if (rect.width < 6 || rect.height < 6) continue;
                    if (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw) continue;
                    const style = window.getComputedStyle(el);
                    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
                    const x = Math.max(0, rect.left);
                    const y = Math.max(0, rect.top);
                    const w = Math.min(vw, rect.right) - x;
                    const h = Math.min(vh, rect.bottom) - y;
                    if (w < 4 || h < 4) continue;
                    const tag = el.tagName.toLowerCase();
                    const href = tag === 'a' ? (el.href || el.getAttribute('href') || '') : '';
                    const label = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
                    if (!label && !href) continue;
                    controls.push({
                        id: controls.length + 1,
                        text: label || href,
                        type: tag === 'a' && href ? 'link' : 'button',
                        url: href,
                        x: Math.round(x * 10) / 10,
                        y: Math.round(y * 10) / 10,
                        w: Math.round(w * 10) / 10,
                        h: Math.round(h * 10) / 10
                    });
                }
                let search = null;
                const forms = document.querySelectorAll('form');
                for (const form of forms) {
                    const input = form.querySelector('input[type="search"], input[name="q" i], input[name*="search" i], input[name="wd" i], input[name*="keyword" i]');
                    if (!input) continue;
                    const r = input.getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    search = { action: form.action || location.href, name: input.name || 'q' };
                    break;
                }
                return { title: document.title || '', text, progress, controls, search };
            }"""
        )
        cur_url = page.url or ""
        cur_host = (urlparse(cur_url).hostname or "").lower().rstrip(".")
        links: list[dict[str, Any]] = []
        external: list[dict[str, Any]] = []
        controls_map: dict[int, dict[str, Any]] = {}
        for ctrl in info.get("controls") or []:
            cid = int(ctrl["id"])
            href = str(ctrl.get("url") or "").strip()
            entry: dict[str, Any] = {
                "id": cid,
                "text": str(ctrl.get("text") or ""),
                "type": "link" if ctrl.get("type") == "link" else "button",
                "x": float(ctrl.get("x") or 0),
                "y": float(ctrl.get("y") or 0),
                "w": float(ctrl.get("w") or 0),
                "h": float(ctrl.get("h") or 0),
            }
            if href:
                entry["url"] = href
            controls_map[cid] = entry
            if entry["type"] == "link" and href.startswith(("http://", "https://")):
                dest_host = (urlparse(href).hostname or "").lower().rstrip(".")
                if dest_host and cur_host and dest_host != cur_host:
                    external.append(entry)
                    continue
            links.append(entry)

        img_bytes = await page.screenshot(type="jpeg", quality=75)
        img_b64 = base64.b64encode(img_bytes).decode("ascii")
        rev = secrets.token_hex(8)
        search_info = info.get("search")
        view: dict[str, Any] = {
            "id": rev,
            "title": str(info.get("title") or ""),
            "url": cur_url,
            "image": img_b64,
            "text": str(info.get("text") or ""),
            "links": links,
            "external": external,
            "progress": int(info.get("progress") or 0),
            "back": tab.history_idx > 0,
            "forward": 0 <= tab.history_idx < len(tab.history) - 1,
        }
        if isinstance(search_info, dict) and search_info.get("action") and search_info.get("name"):
            view["search"] = {"action": str(search_info["action"]), "name": str(search_info["name"])}
            tab.search_info = view["search"]
        else:
            tab.search_info = None
        tab.revision = rev
        tab.controls = controls_map
        tab.view = view
        tab.last_active = time.monotonic()
        return view

    async def handle_panel_command(self, scope: str, cmd: dict[str, Any]) -> dict[str, Any]:
        await self._prune_idle_tabs()
        op = str(cmd.get("op") or "status").strip().lower()
        try:
            slot = int(cmd.get("tab") if cmd.get("tab") is not None else 0)
        except (TypeError, ValueError):
            raise ValueError("无效的标签页编号")
        if slot not in (0, 1, 2):
            raise ValueError("无效的标签页编号")
        key = (scope, slot)

        if op == "status":
            tabs = [
                {
                    "slot": s,
                    "title": (t.view or {}).get("title", ""),
                    "url": (t.view or {}).get("url", ""),
                }
                for (sc, s), t in sorted(self._panel_tabs.items(), key=lambda kv: kv[0][1])
                if sc == scope and t.view is not None
            ]
            existing = self._panel_tabs.get(key)
            return {
                "available": self.availability()["available"],
                "tabs": tabs,
                "view": existing.view if existing else None,
            }

        if op == "prepare":
            if self.availability()["available"]:
                try:
                    await self._ensure_context(headless=True)
                except Exception:
                    pass
            return {"ok": True}

        if op == "close":
            tab = self._panel_tabs.pop(key, None)
            if tab is not None:
                try:
                    await tab.page.close()
                except Exception:
                    pass
            return {"ok": True}

        if op == "open":
            url = _validate_browser_url(str(cmd.get("url") or ""))
            tab = self._panel_tabs.get(key)
            if tab is None or tab.page.is_closed():
                ctx = await self._ensure_context(headless=True)
                page = await ctx.new_page()
                await page.set_viewport_size(PANEL_VIEWPORT)
                tab = _PanelTab(page=page)
                self._panel_tabs[key] = tab
            async with tab.lock:
                try:
                    await tab.page.goto(url, wait_until="domcontentloaded", timeout=25000)
                    await tab.page.wait_for_timeout(200)
                except Exception as exc:
                    raise RuntimeError(_format_browser_error(exc)) from exc
                self._record_history(tab, tab.page.url or url)
                tab.last_find_query = ""
                tab.last_find_idx = -1
                return await self._capture_panel_page(tab)

        tab = self._panel_tabs.get(key)
        if tab is None or tab.page.is_closed():
            raise ValueError("当前标签页未打开网页")

        async with tab.lock:
            page = tab.page
            try:
                if op == "up":
                    await page.evaluate("() => window.scrollBy(0, -560)")
                    await page.wait_for_timeout(120)
                elif op == "down":
                    await page.evaluate("() => window.scrollBy(0, 560)")
                    await page.wait_for_timeout(120)
                elif op == "refresh":
                    await page.reload(wait_until="domcontentloaded", timeout=25000)
                    await page.wait_for_timeout(150)
                elif op == "back":
                    if tab.history_idx > 0:
                        tab.history_idx -= 1
                        try:
                            resp = await page.go_back(wait_until="domcontentloaded", timeout=20000)
                            if resp is None:
                                await page.goto(tab.history[tab.history_idx], wait_until="domcontentloaded", timeout=20000)
                        except Exception:
                            await page.goto(tab.history[tab.history_idx], wait_until="domcontentloaded", timeout=20000)
                        await page.wait_for_timeout(150)
                elif op == "forward":
                    if 0 <= tab.history_idx < len(tab.history) - 1:
                        tab.history_idx += 1
                        try:
                            resp = await page.go_forward(wait_until="domcontentloaded", timeout=20000)
                            if resp is None:
                                await page.goto(tab.history[tab.history_idx], wait_until="domcontentloaded", timeout=20000)
                        except Exception:
                            await page.goto(tab.history[tab.history_idx], wait_until="domcontentloaded", timeout=20000)
                        await page.wait_for_timeout(150)
                elif op == "click":
                    idx = int(cmd.get("index") or 0)
                    ctrl = tab.controls.get(idx)
                    if not ctrl:
                        raise ValueError("该页面元素已变化，请刷新后重试")
                    before_url = page.url
                    before_pages = set(self._context.pages) if self._context is not None else set()
                    cx = ctrl["x"] + ctrl["w"] / 2.0
                    cy = ctrl["y"] + ctrl["h"] / 2.0
                    await page.mouse.click(cx, cy)
                    await page.wait_for_timeout(450)
                    if self._context is not None:
                        extra_pages = [p for p in self._context.pages if p not in before_pages]
                        if extra_pages:
                            popup = extra_pages[0]
                            popup_url = popup.url
                            try:
                                await popup.close()
                            except Exception:
                                pass
                            if popup_url.startswith(("http://", "https://")):
                                _validate_browser_url(popup_url)
                                await page.goto(popup_url, wait_until="domcontentloaded", timeout=25000)
                                await page.wait_for_timeout(150)
                    if page.url == before_url and ctrl.get("type") == "link" and ctrl.get("url"):
                        target = _validate_browser_url(urljoin(before_url, str(ctrl["url"])))
                        await page.goto(target, wait_until="domcontentloaded", timeout=25000)
                        await page.wait_for_timeout(150)
                    if page.url != before_url:
                        self._record_history(tab, page.url)
                elif op == "find":
                    q = str(cmd.get("query") or "").strip()
                    if not q:
                        raise ValueError("请输入查找内容")
                    next_idx = tab.last_find_idx + 1 if q == tab.last_find_query else 0
                    chosen = await page.evaluate(
                        """({ query, idx }) => {
                            const needle = query.toLowerCase();
                            const matches = [];
                            const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
                            let node;
                            while ((node = walker.nextNode())) {
                                const text = (node.nodeValue || '').toLowerCase();
                                if (!text.includes(needle)) continue;
                                const el = node.parentElement;
                                if (!el) continue;
                                const r = el.getBoundingClientRect();
                                if (r.width === 0 || r.height === 0) continue;
                                matches.push(el);
                                if (matches.length >= 200) break;
                            }
                            if (!matches.length) return -1;
                            const pick = idx % matches.length;
                            matches[pick].scrollIntoView({ block: 'center', behavior: 'instant' });
                            return pick;
                        }""",
                        {"query": q, "idx": next_idx},
                    )
                    tab.last_find_query = q
                    tab.last_find_idx = int(chosen)
                    await page.wait_for_timeout(100)
                elif op == "search":
                    q = str(cmd.get("query") or "").strip()
                    if not q:
                        raise ValueError("请输入搜索关键词")
                    if not tab.search_info:
                        raise ValueError("当前页面不支持站内搜索")
                    action_url = _validate_browser_url(urljoin(page.url, tab.search_info["action"]))
                    parts = urlsplit(action_url)
                    qs = dict(parse_qsl(parts.query, keep_blank_values=True))
                    qs[tab.search_info["name"]] = q
                    target = urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(qs), ""))
                    await page.goto(target, wait_until="domcontentloaded", timeout=25000)
                    await page.wait_for_timeout(150)
                    self._record_history(tab, page.url or target)
                else:
                    raise ValueError(f"不支持的浏览器操作：{op}")
            except (ValueError, PermissionError):
                raise
            except Exception as exc:
                raise RuntimeError(_format_browser_error(exc)) from exc
            return await self._capture_panel_page(tab)

    async def capture_panel_frame(self, scope: str, slot: int) -> tuple[str, dict[str, Any]] | None:
        tab = self._panel_tabs.get((scope, slot))
        if tab is None or tab.page.is_closed() or tab.lock.locked():
            return None
        async with tab.lock:
            try:
                img_bytes = await tab.page.screenshot(type="jpeg", quality=70)
            except Exception:
                return None
            digest = hashlib.md5(img_bytes).hexdigest()
            b64 = base64.b64encode(img_bytes).decode("ascii")
            view = tab.view or {}
            frame = {
                "revision": tab.revision,
                "image": b64,
                "title": view.get("title", ""),
                "url": tab.page.url or view.get("url", ""),
                "progress": view.get("progress", 0),
            }
            return digest, frame


def build_browser_tools(mgr: BrowserManager) -> list[ToolDef]:
    async def _open(args: dict[str, Any], ctx: ToolContext) -> str:
        res = await mgr.open_url(
            str(args.get("url") or ""),
            wait_until=str(args.get("wait_until") or "domcontentloaded"),
            headless=bool(args.get("headless", True)),
        )
        return json.dumps(res, ensure_ascii=False)

    async def _read(args: dict[str, Any], ctx: ToolContext) -> str:
        res = await mgr.read_current(int(args.get("max_chars") or 16000))
        return json.dumps(res, ensure_ascii=False)

    async def _shot(args: dict[str, Any], ctx: ToolContext) -> str:
        res = await mgr.screenshot(
            filename=str(args.get("filename") or "") or None,
            full_page=bool(args.get("full_page", False)),
        )
        return json.dumps(res, ensure_ascii=False)

    def _classify_act(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
        op = str(args.get("action") or "").strip().lower()
        if op in ("scroll", "wait", "back", "forward"):
            return RiskAssessment(level="auto")
        sel = str(args.get("selector") or "")
        txt = str(args.get("text") or args.get("key") or "")
        return RiskAssessment(
            level="medium",
            title=f"浏览器交互：{op}",
            summary=f"选择器：{sel or '当前焦点'}" + (f" · 内容：{txt[:120]}" if txt else ""),
        )

    async def _act(args: dict[str, Any], ctx: ToolContext) -> str:
        res = await mgr.act(
            str(args.get("action") or ""),
            selector=str(args.get("selector") or "") or None,
            text=str(args.get("text")) if args.get("text") is not None else None,
            key=str(args.get("key") or "") or None,
            delta_y=int(args.get("delta_y") or 600),
        )
        return json.dumps(res, ensure_ascii=False)

    def _classify_download(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
        target = str(args.get("target") or "").strip()
        return RiskAssessment(
            level="medium",
            title="浏览器下载文件",
            summary=f"目标：{target}\n保存至：{mgr.downloads_dir}",
        )

    async def _download(args: dict[str, Any], ctx: ToolContext) -> str:
        res = await mgr.download(str(args.get("target") or ""))
        return json.dumps(res, ensure_ascii=False)

    return [
        ToolDef(
            name="browser_open",
            description="Open a webpage in the local Playwright Edge/Chrome browser (supports dynamic JS rendering and localhost debugging). Returns text and interactive selectors.",
            parameters={
                "type": "object",
                "properties": {
                    "url": {"type": "string", "description": "HTTP/HTTPS URL (public or localhost)."},
                    "wait_until": {"type": "string", "enum": ["domcontentloaded", "load", "networkidle"]},
                    "headless": {"type": "boolean", "description": "Run headless (default true)."},
                },
                "required": ["url"],
            },
            classify_risk=always_auto,
            handler=_open,
            source="browser",
        ),
        ToolDef(
            name="browser_read",
            description="Read the rendered text and interactive elements from the currently open browser page.",
            parameters={
                "type": "object",
                "properties": {"max_chars": {"type": "integer", "description": "Max text chars (default 16000)."}},
            },
            classify_risk=always_auto,
            handler=_read,
            source="browser",
        ),
        ToolDef(
            name="browser_screenshot",
            description="Capture a screenshot of the active browser page into the authorized workspace screenshots folder.",
            parameters={
                "type": "object",
                "properties": {
                    "filename": {"type": "string", "description": "Optional filename (e.g. page.png)."},
                    "full_page": {"type": "boolean", "description": "Capture full scrollable page."},
                },
            },
            classify_risk=always_auto,
            handler=_shot,
            source="browser",
        ),
        ToolDef(
            name="browser_act",
            description="Interact with the active browser page (scroll/wait/back/forward run automatically; click/fill/press require user approval).",
            parameters={
                "type": "object",
                "properties": {
                    "action": {"type": "string", "enum": ["click", "fill", "press", "scroll", "back", "forward", "wait"]},
                    "selector": {"type": "string", "description": "CSS selector for click/fill/press."},
                    "text": {"type": "string", "description": "Text to input for fill."},
                    "key": {"type": "string", "description": "Keyboard key for press, e.g. Enter."},
                    "delta_y": {"type": "integer", "description": "Scroll pixels or wait ms."},
                },
                "required": ["action"],
            },
            classify_risk=_classify_act,
            handler=_act,
            source="browser",
        ),
        ToolDef(
            name="browser_download",
            description="Trigger a file download via CSS selector or URL and save it into the authorized workspace downloads folder (requires user approval).",
            parameters={
                "type": "object",
                "properties": {"target": {"type": "string", "description": "Download link/button CSS selector or URL."}},
                "required": ["target"],
            },
            classify_risk=_classify_download,
            handler=_download,
            source="browser",
        ),
    ]
