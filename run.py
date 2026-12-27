"""Dual-mode launcher for OmniCore Agent (Windows WebView2 + tray, and local web server)."""

from __future__ import annotations

import argparse
import multiprocessing
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn

from backend.server import create_app
from backend.store import make_secret


def _resolve_project_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent)).resolve()
    return Path(__file__).resolve().parent


PROJECT_ROOT = _resolve_project_root()
EDGE_PATH = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")


def _ensure_stdio(data_dir: Path) -> None:
    """Redirect missing stdio handles in frozen GUI builds so uvicorn/logging never crash."""
    if sys.stdout is not None and sys.stderr is not None:
        return
    try:
        data_dir.mkdir(parents=True, exist_ok=True)
        log_fp = open(data_dir / "omnicore.log", "a", encoding="utf-8", buffering=1)
    except Exception:
        log_fp = open(os.devnull, "w", encoding="utf-8")
    if sys.stdout is None:
        sys.stdout = log_fp
    if sys.stderr is None:
        sys.stderr = log_fp


def _default_data_dir(mode: str) -> Path:
    if mode == "desktop" and sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "OmniCore"
    return PROJECT_ROOT / "data"


def _pick_free_port(host: str = "127.0.0.1") -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((host, 0))
        return int(s.getsockname()[1])


def _wait_ready(url: str, timeout: float = 15.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url + "/healthz", timeout=1.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.15)


def _load_or_create_token(data_dir: Path) -> str:
    env_tok = os.environ.get("OMNICORE_TOKEN", "").strip()
    if len(env_tok) >= 16:
        return env_tok
    tok_file = data_dir / "access.token"
    if tok_file.exists():
        val = tok_file.read_text(encoding="utf-8").strip()
        if len(val) >= 16:
            return val
    data_dir.mkdir(parents=True, exist_ok=True)
    tok = make_secret()
    tok_file.write_text(tok, encoding="utf-8")
    return tok


def _load_tray_image() -> object:
    from PIL import Image, ImageDraw

    icon_path = PROJECT_ROOT / "build" / "icon.png"
    if icon_path.exists():
        try:
            return Image.open(str(icon_path)).convert("RGBA")
        except Exception:
            pass
    img = Image.new("RGBA", (64, 64), (24, 119, 236, 255))
    draw = ImageDraw.Draw(img)
    draw.ellipse((14, 14, 50, 50), fill=(255, 255, 255, 255))
    draw.ellipse((24, 24, 40, 40), fill=(24, 119, 236, 255))
    return img


def run_desktop(data_dir: Path) -> None:
    port = _pick_free_port("127.0.0.1")
    token = make_secret()
    window_ref: list[object] = []
    tray_ref: list[object] = []
    quitting = {"flag": False}

    def _hide() -> None:
        win = window_ref[0] if window_ref else None
        if win is None:
            return
        if hasattr(win, "hide") and tray_ref:
            win.hide()  # type: ignore[attr-defined]
        elif hasattr(win, "minimize"):
            win.minimize()  # type: ignore[attr-defined]

    def _show() -> None:
        win = window_ref[0] if window_ref else None
        if win is not None and hasattr(win, "show"):
            win.show()  # type: ignore[attr-defined]
            if hasattr(win, "restore"):
                try:
                    win.restore()  # type: ignore[attr-defined]
                except Exception:
                    pass

    def _tray_notify(title: str, body: str) -> bool:
        icon = tray_ref[0] if tray_ref else None
        if icon is None or not hasattr(icon, "notify"):
            return False
        try:
            icon.notify(body[:240], title[:60])  # type: ignore[attr-defined]
            return True
        except Exception:
            return False

    app = create_app(
        data_dir=data_dir,
        project_root=PROJECT_ROOT,
        mode="desktop",
        token=token,
        no_auth=False,
        on_hide_window=_hide,
        on_notify=_tray_notify,
    )
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", log_config=None)
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    base_url = f"http://127.0.0.1:{port}"
    _wait_ready(base_url)
    app_url = f"{base_url}/#desktop={token}"

    def _quit_all() -> None:
        quitting["flag"] = True
        icon = tray_ref[0] if tray_ref else None
        if icon is not None:
            try:
                icon.stop()  # type: ignore[attr-defined]
            except Exception:
                pass
        win = window_ref[0] if window_ref else None
        if win is not None and hasattr(win, "destroy"):
            try:
                win.destroy()  # type: ignore[attr-defined]
            except Exception:
                pass
        server.should_exit = True

    def _start_tray() -> None:
        try:
            import pystray

            menu = pystray.Menu(
                pystray.MenuItem("显示主窗口", lambda _icon, _item: _show(), default=True),
                pystray.MenuItem("浏览器中打开", lambda _icon, _item: webbrowser.open(app_url)),
                pystray.MenuItem("完全退出", lambda _icon, _item: _quit_all()),
            )
            icon = pystray.Icon("OmniCoreAgent", _load_tray_image(), "灵核 · OmniCore Agent", menu)
            tray_ref.append(icon)
            threading.Thread(target=icon.run, daemon=True).start()
        except Exception:
            # Proceed cleanly without tray if pystray or desktop shell is unavailable.
            pass

    try:
        try:
            import webview

            win = webview.create_window(
                "灵核 · OmniCore Agent",
                app_url,
                width=1280,
                height=860,
                min_size=(480, 560),
            )
            window_ref.append(win)
            if sys.platform == "win32":
                _start_tray()

                def _on_closing() -> bool:
                    if quitting["flag"] or not tray_ref:
                        return True
                    _hide()
                    return False

                win.events.closing += _on_closing
            webview.start(gui="edgechromium" if sys.platform == "win32" else None)
        except Exception:
            if sys.platform == "win32" and EDGE_PATH.exists():
                edge_profile = data_dir / "EdgeApp"
                edge_profile.mkdir(parents=True, exist_ok=True)
                proc = subprocess.Popen(
                    [
                        str(EDGE_PATH),
                        f"--app={app_url}",
                        f"--user-data-dir={edge_profile}",
                        "--window-size=1280,860",
                        "--no-first-run",
                    ]
                )
                proc.wait()
            else:
                webbrowser.open(app_url)
                print(f"OmniCore Agent running at {app_url}")
                print("Press Ctrl+C to stop.")
                while thread.is_alive():
                    time.sleep(0.5)
    except KeyboardInterrupt:
        pass
    finally:
        _quit_all()
        thread.join(timeout=5.0)


def run_server(host: str, port: int, data_dir: Path, no_auth: bool) -> None:
    token = "" if no_auth else _load_or_create_token(data_dir)
    app = create_app(
        data_dir=data_dir,
        project_root=PROJECT_ROOT,
        mode="server",
        token=token,
        no_auth=no_auth,
    )
    print(f"OmniCore Agent local server starting at http://{host}:{port}")
    if no_auth:
        print("Authentication: DISABLED (--no-auth)")
    else:
        print(f"Access token file: {data_dir / 'access.token'}")
    uvicorn.run(app, host=host, port=port, log_level="info", log_config=None if getattr(sys, "frozen", False) else uvicorn.config.LOGGING_CONFIG)


def main() -> None:
    multiprocessing.freeze_support()
    parser = argparse.ArgumentParser(description="OmniCore Agent launcher")
    parser.add_argument("--mode", choices=["desktop", "server"], default="desktop" if sys.platform == "win32" else "server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3981)
    parser.add_argument("--data", default="")
    parser.add_argument("--no-auth", action="store_true")
    args = parser.parse_args()

    data_dir = Path(args.data).expanduser().resolve() if args.data else _default_data_dir(args.mode)
    _ensure_stdio(data_dir)
    if args.mode == "desktop":
        run_desktop(data_dir)
    else:
        run_server(args.host, args.port, data_dir, args.no_auth)


if __name__ == "__main__":
    main()
