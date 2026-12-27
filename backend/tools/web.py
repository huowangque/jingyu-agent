"""Independent web search and SSRF-safe webpage fetching tools."""

from __future__ import annotations

import asyncio
import ipaddress
import json
import re
import socket
from typing import Any
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from .registry import ToolContext, ToolDef, always_auto

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}

RESERVED_NETS = [
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("192.0.0.0/24"),
    ipaddress.ip_network("198.18.0.0/15"),
    ipaddress.ip_network("240.0.0.0/4"),
]


def is_public_url(raw_url: str) -> str:
    url = raw_url.strip()
    if not url:
        raise ValueError("URL cannot be empty")
    if "://" not in url:
        url = "https://" + url
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Only public http/https URLs are supported")
    host = parsed.hostname.lower().rstrip(".")
    if host in ("localhost",) or host.endswith((".local", ".internal", ".localhost")):
        raise PermissionError("Private or localhost URLs are blocked")
    try:
        ip = ipaddress.ip_address(host)
        if not _is_global_ip(ip):
            raise PermissionError(f"Blocked non-public IP: {ip}")
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, None)
            for info in infos:
                ip = ipaddress.ip_address(info[4][0])
                if not _is_global_ip(ip):
                    raise PermissionError(f"Host '{host}' resolves to non-public IP: {ip}")
        except socket.gaierror:
            pass
    return url


def _is_global_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        return False
    for net in RESERVED_NETS:
        if ip.version == net.version and ip in net:
            return False
    return True


def _clean_ddg_url(href: str) -> str:
    if href.startswith("//"):
        href = "https:" + href
    parsed = urlparse(href)
    if "duckduckgo.com" in (parsed.hostname or "") and parsed.path.startswith("/l/"):
        qs = parse_qs(parsed.query)
        if qs.get("uddg"):
            return unquote(qs["uddg"][0])
    return href


async def _search_tavily(query: str, max_results: int, api_key: str) -> list[dict[str, str]]:
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(
            "https://api.tavily.com/search",
            json={"api_key": api_key, "query": query, "max_results": max_results},
        )
        resp.raise_for_status()
        data = resp.json()
    return [
        {
            "title": str(r.get("title") or ""),
            "url": str(r.get("url") or ""),
            "snippet": str(r.get("content") or "")[:400],
        }
        for r in (data.get("results") or [])[:max_results]
    ]


async def _search_brave(query: str, max_results: int, api_key: str) -> list[dict[str, str]]:
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            "https://api.search.brave.com/res/v1/web/search",
            headers={"X-Subscription-Token": api_key, "Accept": "application/json"},
            params={"q": query, "count": max_results},
        )
        resp.raise_for_status()
        data = resp.json()
    items = ((data.get("web") or {}).get("results")) or []
    return [
        {
            "title": str(r.get("title") or ""),
            "url": str(r.get("url") or ""),
            "snippet": str(r.get("description") or "")[:400],
        }
        for r in items[:max_results]
    ]


async def _search_ddg(query: str, max_results: int) -> list[dict[str, str]]:
    async with httpx.AsyncClient(timeout=18.0, headers=HEADERS, follow_redirects=True) as client:
        resp = await client.post("https://html.duckduckgo.com/html/", data={"q": query})
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text, "lxml")
        results: list[dict[str, str]] = []
        for card in soup.select(".result"):
            a = card.select_one(".result__a")
            if not a or not a.get("href"):
                continue
            snip_el = card.select_one(".result__snippet")
            results.append(
                {
                    "title": a.get_text(" ", strip=True),
                    "url": _clean_ddg_url(str(a["href"])),
                    "snippet": snip_el.get_text(" ", strip=True)[:400] if snip_el else "",
                }
            )
            if len(results) >= max_results:
                break
        return results


async def _search_bing(query: str, max_results: int) -> list[dict[str, str]]:
    async with httpx.AsyncClient(timeout=18.0, headers=HEADERS, follow_redirects=True) as client:
        resp = await client.get("https://www.bing.com/search", params={"q": query, "count": max_results})
        resp.raise_for_status()
        soup = BeautifulSoup(resp.text, "lxml")
        results: list[dict[str, str]] = []
        for item in soup.select("li.b_algo"):
            a = item.select_one("h2 a")
            if not a or not a.get("href"):
                continue
            p = item.select_one(".b_caption p") or item.select_one("p")
            results.append(
                {
                    "title": a.get_text(" ", strip=True),
                    "url": str(a["href"]),
                    "snippet": p.get_text(" ", strip=True)[:400] if p else "",
                }
            )
            if len(results) >= max_results:
                break
        return results


async def _web_search(args: dict[str, Any], ctx: ToolContext) -> str:
    query = str(args.get("query") or "").strip()
    if not query:
        raise ValueError("query is required")
    max_results = max(1, min(12, int(args.get("max_results") or 6)))
    cfg = ctx.agent_cfg
    results: list[dict[str, str]] = []
    engine_used = cfg.search_provider

    if cfg.search_provider == "tavily" and cfg.search_api_key:
        results = await _search_tavily(query, max_results, cfg.search_api_key)
    elif cfg.search_provider == "brave" and cfg.search_api_key:
        results = await _search_brave(query, max_results, cfg.search_api_key)
    elif cfg.search_provider == "bing":
        results = await _search_bing(query, max_results)
    else:
        try:
            results = await _search_ddg(query, max_results)
            engine_used = "ddg"
        except Exception:
            results = []
        if not results:
            results = await _search_bing(query, max_results)
            engine_used = "bing"

    ctx.store.record_usage(search=1)
    return json.dumps({"query": query, "engine": engine_used, "count": len(results), "results": results}, ensure_ascii=False)


def _extract_readable(html: str) -> tuple[str, str]:
    soup = BeautifulSoup(html, "lxml")
    title = soup.title.get_text(" ", strip=True) if soup.title else ""
    for tag in soup(["script", "style", "noscript", "svg", "iframe", "header", "footer", "nav"]):
        tag.decompose()
    root = soup.find("article") or soup.find("main") or soup.body or soup
    text = root.get_text("\n", strip=True)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return title, text


async def _web_fetch(args: dict[str, Any], ctx: ToolContext) -> str:
    raw_url = str(args.get("url") or "").strip()
    url = await asyncio.to_thread(is_public_url, raw_url)
    max_chars = max(1000, min(40000, int(args.get("max_chars") or 16000)))
    max_redirects = 5
    async with httpx.AsyncClient(timeout=20.0, headers=HEADERS, follow_redirects=False) as client:
        current_url = url
        resp: httpx.Response | None = None
        for _ in range(max_redirects + 1):
            resp = await client.get(current_url)
            if resp.status_code in (301, 302, 303, 307, 308):
                loc = resp.headers.get("location", "").strip()
                if not loc:
                    break
                next_url = urljoin(str(resp.url), loc)
                # Validate each redirect target before issuing the next request to prevent SSRF.
                current_url = await asyncio.to_thread(is_public_url, next_url)
                continue
            break
        assert resp is not None
        if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get("location"):
            raise ValueError("Too many redirects while fetching URL")
        resp.raise_for_status()
        ctype = resp.headers.get("content-type", "").lower()
        body = resp.text
    if "html" in ctype or "<html" in body[:500].lower():
        title, text = _extract_readable(body)
    else:
        title = ""
        text = body
    ctx.store.record_usage(fetch=1)
    return json.dumps(
        {
            "url": str(resp.url),
            "title": title,
            "content": text[:max_chars],
            "truncated": len(text) > max_chars,
        },
        ensure_ascii=False,
    )


def build_web_tools() -> list[ToolDef]:
    return [
        ToolDef(
            name="web_search",
            description="Search the public web and return titles, URLs, and snippets. Uses Tavily/Brave if configured, otherwise DuckDuckGo with Bing fallback.",
            parameters={
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Search query."},
                    "max_results": {"type": "integer", "description": "Number of results (1-12, default 6)."},
                },
                "required": ["query"],
            },
            classify_risk=always_auto,
            handler=_web_search,
        ),
        ToolDef(
            name="web_fetch",
            description="Fetch and extract readable text from a public HTTP/HTTPS webpage.",
            parameters={
                "type": "object",
                "properties": {
                    "url": {"type": "string", "description": "Target public http/https URL."},
                    "max_chars": {"type": "integer", "description": "Max characters to return (default 16000)."},
                },
                "required": ["url"],
            },
            classify_risk=always_auto,
            handler=_web_fetch,
        ),
    ]
