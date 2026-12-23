"""Secondary integrations: Windows UIA bridge, mail, group webhooks, and lightweight browser stub."""

from __future__ import annotations

import asyncio
import email
import html
import imaplib
import json
import re
import smtplib
import sys
import time
from email.header import decode_header
from email.message import Message
from email.mime.text import MIMEText
from email.utils import parseaddr, parsedate_to_datetime
from pathlib import Path
from typing import Any

import httpx

from .store import Store, make_secret

MAIL_PROVIDERS = {
    "qq.com": ("imap.qq.com", "smtp.qq.com"),
    "foxmail.com": ("imap.qq.com", "smtp.qq.com"),
    "163.com": ("imap.163.com", "smtp.163.com"),
    "126.com": ("imap.126.com", "smtp.126.com"),
    "yeah.net": ("imap.yeah.net", "smtp.yeah.net"),
}

MAIL_PROVIDER_NAMES = {
    "qq.com": "QQ 邮箱",
    "foxmail.com": "Foxmail",
    "163.com": "网易 163",
    "126.com": "网易 126",
    "yeah.net": "yeah.net",
}

MAX_MAIL_BODY_CHARS = 40_000


def public_mail_accounts(store: Store) -> list[dict[str, Any]]:
    """Return frontend-safe mail account descriptors without secrets."""
    raw = store.local_get_secret_json("mail_accounts_v2")
    accs = raw if isinstance(raw, dict) else {}
    out: list[dict[str, Any]] = []
    for k, v in accs.items():
        if not isinstance(v, dict) or not v.get("address"):
            continue
        label = str(v.get("label") or "")
        provider = str(v.get("provider") or MAIL_PROVIDER_NAMES.get(label, label))
        out.append(
            {
                "id": k,
                "address": str(v["address"]),
                "provider": provider,
                "canSend": bool(v.get("canSend", v.get("send", False))),
            }
        )
    return out


BOT_HOSTS = {
    "wecom": "qyapi.weixin.qq.com",
    "feishu": "open.feishu.cn",
    "dingtalk": "oapi.dingtalk.com",
}


class ExtrasService:
    """Provides optional mail, webhook bot, Windows window automation, and browser info."""

    def __init__(self, store: Store, project_root: Path) -> None:
        self.store = store
        self.project_root = Path(project_root)
        self._bot_pending: dict[str, Any] = {}
        self._mail_pending: dict[str, dict[str, Any]] = {}

    async def handle_windows(self, payload: dict[str, Any]) -> dict[str, Any]:
        if sys.platform != "win32":
            raise RuntimeError("Windows 窗口辅助功能仅在 Windows 上可用")
        ps1 = self.project_root / "build" / "desktop.ps1"
        if not ps1.exists():
            raise RuntimeError("缺少 build/desktop.ps1 脚本")
        script = ps1.read_text(encoding="utf-8")
        proc = await asyncio.create_subprocess_exec(
            "powershell.exe",
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-Command",
            script,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        raw_in = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        stdout, _ = await asyncio.wait_for(proc.communicate(raw_in), timeout=25.0)
        text = stdout.decode("utf-8", errors="replace").lstrip("\ufeff").strip()
        if not text:
            raise RuntimeError("无法连接 Windows 辅助功能")
        data = json.loads(text)
        if data.get("error"):
            raise RuntimeError(str(data["error"]))
        return data

    def _load_mail_accounts(self) -> dict[str, dict[str, Any]]:
        data = self.store.local_get_secret_json("mail_accounts_v2")
        return data if isinstance(data, dict) else {}

    def _save_mail_accounts(self, accs: dict[str, dict[str, Any]]) -> None:
        self.store.local_set_secret_json("mail_accounts_v2", accs)

    def _decode_mime(self, value: str) -> str:
        parts = decode_header(value or "")
        out = []
        for raw, enc in parts:
            if isinstance(raw, bytes):
                out.append(raw.decode(enc or "utf-8", errors="replace"))
            else:
                out.append(str(raw))
        return "".join(out)

    def _parse_mail_date_ms(self, date_hdr: str) -> int:
        if not date_hdr:
            return int(time.time() * 1000)
        try:
            return int(parsedate_to_datetime(date_hdr).timestamp() * 1000)
        except Exception:
            return int(time.time() * 1000)

    def _extract_mail_body(self, msg: Message) -> tuple[str, bool]:
        plain_parts: list[str] = []
        html_parts: list[str] = []
        for part in msg.walk():
            if part.is_multipart():
                continue
            disp = str(part.get("Content-Disposition") or "").lower()
            if "attachment" in disp:
                continue
            ctype = part.get_content_type()
            if ctype not in ("text/plain", "text/html"):
                continue
            raw = part.get_payload(decode=True)
            if not isinstance(raw, bytes):
                continue
            charset = part.get_content_charset() or "utf-8"
            decoded = raw.decode(charset, errors="replace")
            if ctype == "text/plain":
                plain_parts.append(decoded)
            else:
                html_parts.append(decoded)
        if plain_parts:
            text = "\n\n".join(p.strip() for p in plain_parts if p.strip())
        elif html_parts:
            joined = "\n\n".join(html_parts)
            joined = re.sub(r"(?is)<(script|style).*?>.*?</\1>", "", joined)
            joined = re.sub(r"(?i)<br\s*/?>|</p>|</div>", "\n", joined)
            joined = re.sub(r"<[^>]+>", "", joined)
            text = html.unescape(joined).strip()
        else:
            text = ""
        clipped = len(text) > MAX_MAIL_BODY_CHARS
        return (text[:MAX_MAIL_BODY_CHARS] if clipped else text, clipped)

    def _first_imap_tuple(self, rows: Any) -> tuple[bytes, bytes]:
        if not isinstance(rows, list):
            return b"", b""
        for entry in rows:
            if isinstance(entry, tuple) and len(entry) >= 2 and isinstance(entry[1], bytes):
                meta = entry[0] if isinstance(entry[0], bytes) else b""
                return meta, entry[1]
        return b"", b""

    def _mail_letter(self, aid: str, uid: int, validity: int, meta: bytes, raw: bytes, with_body: bool) -> dict[str, Any]:
        parsed = email.message_from_bytes(raw)
        raw_name, raw_addr = parseaddr(self._decode_mime(parsed.get("From", "")))
        item: dict[str, Any] = {
            "account": aid,
            "uid": uid,
            "validity": validity,
            "at": self._parse_mail_date_ms(parsed.get("Date", "")),
            "name": raw_name.strip(),
            "from": raw_addr.strip() or raw_name.strip(),
            "subject": self._decode_mime(parsed.get("Subject", "")).strip() or "(无主题)",
            "seen": b"\\Seen" in meta,
        }
        if with_body:
            text, clipped = self._extract_mail_body(parsed)
            item["text"] = text
            if clipped:
                item["clipped"] = True
        return item

    async def handle_mail(self, payload: dict[str, Any]) -> Any:
        action = str(payload.get("action") or "accounts")
        accs = self._load_mail_accounts()
        if action == "accounts":
            return public_mail_accounts(self.store)
        if action == "connect":
            addr = str(payload.get("address") or "").strip().lower()
            code = str(payload.get("code") or "").strip()
            domain = addr.split("@")[-1] if "@" in addr else ""
            if domain not in MAIL_PROVIDERS or not code:
                raise ValueError("目前预设支持 QQ/Foxmail/163/126/yeah.net 邮箱及客户端授权码")
            imap_host, smtp_host = MAIL_PROVIDERS[domain]

            def _check() -> None:
                with imaplib.IMAP4_SSL(imap_host, 993, timeout=12) as m:
                    m.login(addr, code)
                    m.logout()

            await asyncio.to_thread(_check)
            existing = next((k for k, v in accs.items() if str(v.get("address") or "").lower() == addr), "")
            aid = existing or ("mail_" + make_secret()[:12])
            can_send = bool(payload.get("canSend", payload.get("send", False)))
            accs[aid] = {
                "address": addr,
                "label": domain,
                "provider": MAIL_PROVIDER_NAMES[domain],
                "imap": imap_host,
                "smtp": smtp_host,
                "code": code,
                "canSend": can_send,
                "send": can_send,
            }
            self._save_mail_accounts(accs)
            return public_mail_accounts(self.store)
        if action == "disconnect":
            aid = str(payload.get("account") or payload.get("id") or "")
            accs.pop(aid, None)
            self._mail_pending = {t: r for t, r in self._mail_pending.items() if r["draft"]["account"] != aid}
            self._save_mail_accounts(accs)
            return public_mail_accounts(self.store)
        if action == "inbox":
            aid = str(payload.get("account") or payload.get("id") or "")
            acc = accs.get(aid)
            if not acc:
                raise ValueError("邮箱账号不存在")
            query = payload.get("query") if isinstance(payload.get("query"), dict) else {}
            uid_req = query.get("uid")
            unread = bool(query.get("unread"))
            keyword = str(query.get("keyword") or "").strip().lower()
            limit = min(max(int(query.get("limit") or 35), 1), 100)

            def _fetch() -> list[dict[str, Any]]:
                items: list[dict[str, Any]] = []
                with imaplib.IMAP4_SSL(acc["imap"], 993, timeout=15) as m:
                    m.login(acc["address"], acc["code"])
                    m.select("INBOX", readonly=True)
                    _, val_rows = m.response("UIDVALIDITY")
                    try:
                        validity = int(val_rows[0]) if val_rows and val_rows[0] else 1
                    except Exception:
                        validity = 1
                    if uid_req is not None:
                        uid_int = int(uid_req)
                        _, msg_data = m.uid("fetch", str(uid_int), "(FLAGS BODY.PEEK[])")
                        meta, raw = self._first_imap_tuple(msg_data)
                        if raw:
                            items.append(self._mail_letter(aid, uid_int, validity, meta, raw, with_body=True))
                    else:
                        criteria = "UNSEEN" if unread else "ALL"
                        _, data = m.uid("search", None, criteria)
                        ids = (data[0] or b"").split()[-limit:]
                        for num in reversed(ids):
                            _, msg_data = m.uid("fetch", num, "(FLAGS BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])")
                            meta, raw = self._first_imap_tuple(msg_data)
                            if not raw:
                                continue
                            letter = self._mail_letter(aid, int(num), validity, meta, raw, with_body=False)
                            if keyword:
                                haystack = f"{letter['subject']} {letter['name']} {letter['from']}".lower()
                                if keyword not in haystack:
                                    continue
                            items.append(letter)
                    m.logout()
                return items

            return await asyncio.to_thread(_fetch)
        if action == "preview":
            draft = payload.get("draft") if isinstance(payload.get("draft"), dict) else {}
            aid = str(draft.get("account") or "")
            acc = accs.get(aid)
            if not acc or not bool(acc.get("canSend", acc.get("send", False))):
                raise PermissionError("该邮箱未开启发信权限")
            to_addr = str(draft.get("to") or "").strip()
            subject = str(draft.get("subject") or "").strip()
            body = str(draft.get("body") or "")
            if not to_addr or "@" not in to_addr or "\r" in to_addr or "\n" in to_addr:
                raise ValueError("收件人邮箱地址无效")
            if not subject or "\r" in subject or "\n" in subject:
                raise ValueError("邮件主题无效")
            if not body.strip() or len(body) > MAX_MAIL_BODY_CHARS:
                raise ValueError("邮件正文不能为空且不得超过 40,000 字")
            clean_draft = {"account": aid, "to": to_addr, "subject": subject, "body": body}
            ticket = make_secret()[:16]
            expires = int(time.time() * 1000) + 300_000
            review = {"ticket": ticket, "draft": clean_draft, "from": acc["address"], "expires": expires}
            self._mail_pending[ticket] = review
            return review
        if action == "send":
            ticket = str(payload.get("ticket") or "")
            review = self._mail_pending.pop(ticket, None)
            if not review or review["expires"] < int(time.time() * 1000):
                raise ValueError("确认票据已过期，请重新核对发信")
            draft = review["draft"]
            acc = accs.get(draft["account"])
            if not acc or not bool(acc.get("canSend", acc.get("send", False))):
                raise PermissionError("该邮箱未开启发信权限")

            def _send() -> None:
                msg = MIMEText(draft["body"], "plain", "utf-8")
                msg["From"] = acc["address"]
                msg["To"] = draft["to"]
                msg["Subject"] = draft["subject"]
                with smtplib.SMTP_SSL(acc["smtp"], 465, timeout=15) as s:
                    s.login(acc["address"], acc["code"])
                    s.send_message(msg)

            await asyncio.to_thread(_send)
            return {"sent": True}
        raise ValueError("不支持的邮件操作")

    async def handle_groupbot(self, payload: dict[str, Any]) -> Any:
        action = str(payload.get("action") or "status")
        saved = self.store.local_get_secret_json("group_bots_v2") or {}
        if action == "status":
            return {
                "providers": {
                    k: {"configured": k in saved, "name": (saved.get(k) or {}).get("name", "")}
                    for k in BOT_HOSTS
                }
            }
        provider = str(payload.get("provider") or "")
        if provider not in BOT_HOSTS:
            raise ValueError("不支持的群机器人类型")
        if action == "save":
            cfg = payload.get("config") or {}
            endpoint = str(cfg.get("endpoint") or "").strip()
            if not endpoint.startswith("https://" + BOT_HOSTS[provider]):
                raise ValueError("Webhook 地址域名与平台不匹配")
            saved[provider] = {
                "name": str(cfg.get("name") or provider),
                "endpoint": endpoint,
                "secret": str(cfg.get("secret") or ""),
            }
            self.store.local_set_secret_json("group_bots_v2", saved)
            return {"ok": True}
        if action == "preview":
            text = str(payload.get("text") or "").strip()
            if not text:
                raise ValueError("消息内容不能为空")
            ticket = make_secret()[:16]
            review = {
                "provider": provider,
                "name": (saved.get(provider) or {}).get("name", provider),
                "text": text[:2000],
                "expires": int(time.time() * 1000) + 120_000,
                "ticket": ticket,
            }
            self._bot_pending[ticket] = review
            return review
        if action == "send":
            ticket = str(payload.get("ticket") or "")
            review = self._bot_pending.pop(ticket, None)
            if not review or review["expires"] < int(time.time() * 1000):
                raise ValueError("确认票据已过期，请重新预览")
            cfg = saved.get(review["provider"])
            if not cfg:
                raise ValueError("未配置该机器人")
            body = (
                {"msg_type": "text", "content": {"text": review["text"]}}
                if review["provider"] == "feishu"
                else {"msgtype": "text", "text": {"content": review["text"]}}
            )
            async with httpx.AsyncClient(timeout=14.0) as client:
                r = await client.post(cfg["endpoint"], json=body)
                r.raise_for_status()
            return {"ok": True}
        raise ValueError("不支持的群机器人操作")

    async def handle_browser(self, payload: dict[str, Any]) -> dict[str, Any]:
        # Interactive headless browser is optional in Python mode; web_fetch works without it.
        return {
            "available": False,
            "tabs": [],
            "message": "当前 Python 引擎使用内置 web_search / web_fetch 工具直接检索与读取网页，可在对话中直接让 Omni 访问公开链接。",
        }
