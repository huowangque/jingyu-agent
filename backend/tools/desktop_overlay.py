"""Always-on-top, click-through Windows overlay HUD excluded from screen capture."""

from __future__ import annotations

import ctypes
import os
import sys
import threading
import time
from typing import Any

WS_EX_TOPMOST = 0x00000008
WS_EX_TRANSPARENT = 0x00000020
WS_EX_TOOLWINDOW = 0x00000080
WS_EX_NOACTIVATE = 0x08000000
GWL_EXSTYLE = -20
WDA_EXCLUDEFROMCAPTURE = 0x00000011

_TONE_COLORS = {
    "active": ("#22c55e", "#111b15", "#4ade80"),
    "waiting": ("#f59e0b", "#1e170c", "#fbbf24"),
    "voice": ("#38bdf8", "#0d1822", "#7dd3fc"),
}


def _overlay_ui_allowed() -> bool:
    if sys.platform != "win32":
        return False
    if os.environ.get("OMNICORE_DISABLE_OVERLAY") == "1":
        return False
    if "PYTEST_CURRENT_TEST" in os.environ:
        return False
    return True


class DesktopOverlayHUD:
    """Thread-safe lease tracker with an optional native Windows floating indicator pill."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._leases: dict[str, dict[str, Any]] = {}
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._ui_enabled = _overlay_ui_allowed()

    def _ensure_thread(self) -> None:
        if not self._ui_enabled:
            return
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        t = threading.Thread(target=self._run_tk_loop, name="omnicore-desktop-hud", daemon=True)
        self._thread = t
        t.start()

    def set_lease(
        self,
        key: str,
        title: str,
        detail: str = "",
        *,
        tone: str = "active",
        ttl: float = 0.0,
    ) -> None:
        eff_tone = tone if tone in _TONE_COLORS else "active"
        expires_at = (time.monotonic() + float(ttl)) if ttl and ttl > 0 else 0.0
        with self._lock:
            self._leases[str(key)] = {
                "key": str(key),
                "title": str(title).strip()[:64],
                "detail": str(detail).strip()[:120],
                "tone": eff_tone,
                "expiresAt": expires_at,
            }
        self._ensure_thread()

    def clear_lease(self, key: str) -> None:
        with self._lock:
            self._leases.pop(str(key), None)

    def clear_all(self) -> None:
        with self._lock:
            self._leases.clear()

    def current_state(self) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            expired = [k for k, v in self._leases.items() if v["expiresAt"] and now >= v["expiresAt"]]
            for k in expired:
                self._leases.pop(k, None)
            # Desktop actions take priority over background voice listening.
            chosen = self._leases.get("desktop") or self._leases.get("voice")
            if chosen is None and self._leases:
                chosen = next(iter(self._leases.values()))
            if chosen is None:
                return {"visible": False, "key": "", "title": "", "detail": "", "tone": "active"}
            return {
                "visible": True,
                "key": chosen["key"],
                "title": chosen["title"],
                "detail": chosen["detail"],
                "tone": chosen["tone"],
            }

    def close(self) -> None:
        self.clear_all()
        self._stop_event.set()
        t = self._thread
        self._thread = None
        if t is not None and t.is_alive() and t is not threading.current_thread():
            t.join(timeout=1.0)

    def _run_tk_loop(self) -> None:
        try:
            import tkinter as tk
        except Exception:
            self._ui_enabled = False
            return

        root = None
        try:
            root = tk.Tk()
            root.withdraw()
            root.overrideredirect(True)
            root.attributes("-topmost", True)
            root.attributes("-alpha", 0.94)
            root.configure(bg="#111b15")

            frame = tk.Frame(root, bg="#111b15", highlightthickness=1, highlightbackground="#22c55e", padx=14, pady=7)
            frame.pack(fill="both", expand=True)

            top_row = tk.Frame(frame, bg="#111b15")
            top_row.pack(anchor="center")

            dot = tk.Canvas(top_row, width=10, height=10, bg="#111b15", highlightthickness=0, bd=0)
            dot.pack(side="left", padx=(0, 8))
            dot_oval = dot.create_oval(1, 1, 9, 9, fill="#4ade80", outline="")

            title_lbl = tk.Label(
                top_row,
                text="",
                fg="#f8fafc",
                bg="#111b15",
                font=("Microsoft YaHei UI", 10, "bold"),
            )
            title_lbl.pack(side="left")

            detail_lbl = tk.Label(
                top_row,
                text="",
                fg="#cbd5e1",
                bg="#111b15",
                font=("Microsoft YaHei UI", 9),
            )
            detail_lbl.pack(side="left", padx=(10, 0))

            hint_lbl = tk.Label(
                frame,
                text="移动鼠标或按任意键可随时接管",
                fg="#94a3b8",
                bg="#111b15",
                font=("Microsoft YaHei UI", 8),
            )
            hint_lbl.pack(anchor="center", pady=(2, 0))

            root.update_idletasks()
            hwnd = int(root.winfo_id())
            user32 = ctypes.windll.user32
            parent = user32.GetParent(hwnd) or hwnd
            try:
                ex_style = int(user32.GetWindowLongW(parent, GWL_EXSTYLE))
                new_style = ex_style | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT
                user32.SetWindowLongW(parent, GWL_EXSTYLE, new_style)
                # Exclude the HUD window from screen capture so models never see it.
                user32.SetWindowDisplayAffinity(parent, WDA_EXCLUDEFROMCAPTURE)
            except Exception:
                pass

            pulse_on = True
            visible = False
            last_sig: tuple[str, str, str] | None = None

            def _tick() -> None:
                nonlocal pulse_on, visible, last_sig
                if self._stop_event.is_set():
                    try:
                        root.destroy()
                    except Exception:
                        pass
                    return
                st = self.current_state()
                if not st["visible"]:
                    if visible:
                        root.withdraw()
                        visible = False
                        last_sig = None
                else:
                    border, bg, dot_hi = _TONE_COLORS.get(st["tone"], _TONE_COLORS["active"])
                    pulse_on = not pulse_on
                    dot_color = dot_hi if pulse_on else border
                    sig = (st["tone"], st["title"], st["detail"])
                    if sig != last_sig:
                        last_sig = sig
                        root.configure(bg=bg)
                        frame.configure(bg=bg, highlightbackground=border)
                        top_row.configure(bg=bg)
                        dot.configure(bg=bg)
                        title_lbl.configure(text=st["title"], bg=bg)
                        detail_text = st["detail"]
                        detail_lbl.configure(text=detail_text, bg=bg)
                        if detail_text:
                            detail_lbl.pack(side="left", padx=(10, 0))
                        else:
                            detail_lbl.pack_forget()
                        hint_lbl.configure(bg=bg)
                        root.update_idletasks()
                        win_w = max(240, root.winfo_reqwidth())
                        win_h = root.winfo_reqheight()
                        screen_w = int(root.winfo_screenwidth())
                        x = max(0, (screen_w - win_w) // 2)
                        root.geometry(f"{win_w}x{win_h}+{x}+14")
                    dot.itemconfig(dot_oval, fill=dot_color)
                    if not visible:
                        root.deiconify()
                        root.attributes("-topmost", True)
                        visible = True
                root.after(220, _tick)

            root.after(50, _tick)
            root.mainloop()
        except Exception:
            if root is not None:
                try:
                    root.destroy()
                except Exception:
                    pass
