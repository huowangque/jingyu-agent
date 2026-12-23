"""Cross-platform native OS notification helper with Windows WinRT primary delivery."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable
from xml.sax.saxutils import escape

DEFAULT_WINDOWS_APP_ID = r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe"
_XML_ENTITIES = {'"': "&quot;", "'": "&apos;"}

_WINRT_TOAST_SCRIPT = """
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$doc = [Windows.Data.Xml.Dom.XmlDocument]::new()
$doc.LoadXml([string]$payload.xml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($doc)
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier([string]$payload.appId)
$notifier.Show($toast)
""".strip()

_WINFORMS_BALLOON_SCRIPT = """
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$ni = New-Object System.Windows.Forms.NotifyIcon
try {
    $ni.Icon = [System.Drawing.SystemIcons]::Information
    $ni.Visible = $true
    $ni.BalloonTipTitle = [string]$payload.title
    $ni.BalloonTipText = [string]$payload.body
    $ni.ShowBalloonTip(5000)
    Start-Sleep -Milliseconds 1200
} finally {
    $ni.Dispose()
}
""".strip()


def _clean_text(title: str, body: str) -> tuple[str, str]:
    clean_title = (title or "").strip().replace("\x00", "")[:120] or "灵核 · OmniCore"
    clean_body = (body or "").strip().replace("\x00", "")[:300]
    return clean_title, clean_body


def build_windows_toast_xml(
    title: str,
    body: str,
    *,
    silent: bool = False,
    icon_path: Path | None = None,
) -> str:
    """Build an escaped ToastGeneric XML payload for Windows WinRT notifications."""
    clean_title, clean_body = _clean_text(title, body)
    esc_title = escape(clean_title, _XML_ENTITIES)
    esc_body = escape(clean_body, _XML_ENTITIES)
    image_xml = ""
    if icon_path is not None and icon_path.exists():
        # Encode file URI to keep spaces and non-ASCII directory names valid in XML.
        image_xml = f'<image placement="appLogoOverride" src="{escape(icon_path.resolve().as_uri(), _XML_ENTITIES)}"/>'
    body_xml = f"<text>{esc_body}</text>" if esc_body else ""
    audio_xml = '<audio silent="true"/>' if silent else ""
    return (
        '<toast><visual><binding template="ToastGeneric">'
        f"{image_xml}<text>{esc_title}</text>{body_xml}"
        f"</binding></visual>{audio_xml}</toast>"
    )


def _run_ps_json(script: str, payload: dict[str, Any], timeout: float = 8.0) -> tuple[bool, str]:
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    raw_in = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    try:
        proc = subprocess.run(
            ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
            input=raw_in,
            capture_output=True,
            timeout=timeout,
            creationflags=flags,
            check=False,
        )
    except Exception as exc:
        return False, str(exc)
    if proc.returncode == 0:
        return True, ""
    stderr = proc.stderr.decode("utf-8", errors="replace").strip()
    stdout = proc.stdout.decode("utf-8", errors="replace").strip()
    return False, stderr or stdout or f"PowerShell exited with code {proc.returncode}"


def send_os_notification(
    title: str,
    body: str,
    *,
    silent: bool = False,
    icon_path: Path | None = None,
    on_tray_notify: Callable[[str, str], bool] | None = None,
) -> dict[str, Any]:
    """Send a native desktop notification using the best available OS channel."""
    clean_title, clean_body = _clean_text(title, body)
    errors: list[str] = []

    if sys.platform == "win32":
        xml = build_windows_toast_xml(clean_title, clean_body, silent=silent, icon_path=icon_path)
        ok, detail = _run_ps_json(
            _WINRT_TOAST_SCRIPT,
            {"appId": DEFAULT_WINDOWS_APP_ID, "xml": xml},
            timeout=8.0,
        )
        if ok:
            return {"ok": True, "channel": "winrt"}
        errors.append(f"winrt: {detail}")

        if on_tray_notify is not None:
            try:
                if on_tray_notify(clean_title, clean_body):
                    return {"ok": True, "channel": "tray"}
            except Exception as exc:
                errors.append(f"tray: {exc}")

        ok, detail = _run_ps_json(
            _WINFORMS_BALLOON_SCRIPT,
            {"title": clean_title[:63], "body": clean_body[:255]},
            timeout=8.0,
        )
        if ok:
            return {"ok": True, "channel": "balloon"}
        errors.append(f"balloon: {detail}")
        return {"ok": False, "error": "; ".join(errors)}

    if sys.platform == "darwin":
        esc_title = clean_title.replace("\\", "\\\\").replace('"', '\\"')
        esc_body = clean_body.replace("\\", "\\\\").replace('"', '\\"')
        sound_part = "" if silent else ' sound name "Glass"'
        try:
            proc = subprocess.run(
                ["osascript", "-e", f'display notification "{esc_body}" with title "{esc_title}"{sound_part}'],
                capture_output=True,
                timeout=8.0,
                check=False,
            )
            if proc.returncode == 0:
                return {"ok": True, "channel": "osascript"}
            err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
            return {"ok": False, "error": err_msg or f"osascript exited with code {proc.returncode}"}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    try:
        cmd = ["notify-send"]
        if icon_path is not None and icon_path.exists():
            cmd.extend(["-i", str(icon_path.resolve())])
        cmd.extend([clean_title, clean_body])
        proc = subprocess.run(cmd, capture_output=True, timeout=8.0, check=False)
        if proc.returncode == 0:
            return {"ok": True, "channel": "notify-send"}
        err_msg = proc.stderr.decode("utf-8", errors="replace").strip()
        return {"ok": False, "error": err_msg or f"notify-send exited with code {proc.returncode}"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
