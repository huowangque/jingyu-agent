"""Windows native desktop driver, warm UIA control reader, DesktopManager, and LangGraph tool defs.

Adapted from OpenSky (MIT): app/native.js, app/input-guard.js, app/windows-apps.js,
and app/controls/windows.js.
"""

from __future__ import annotations

import asyncio
import base64
import ctypes
import ctypes.wintypes as wintypes
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageGrab

from ..store import Store
from .desktop_overlay import DesktopOverlayHUD
from .desktop_control import (
    ActionMemory,
    DESKTOP_ACTIONS,
    DESKTOP_EFFECTS,
    DESKTOP_FOLDERS,
    DESKTOP_PROGRAMS,
    LocalCommandMatcher,
    MAX_DESKTOP_STEPS,
    TaskLedger,
    assess_batch_risk,
    build_control_map,
    describe_step,
    format_control_hints,
    hit_control,
    is_memory_command,
    is_stop_command,
    sample_drag_path,
    validate_app_name,
    validate_desktop_steps,
    validate_document_filename,
)
from .registry import RiskAssessment, ToolContext, ToolDef, always_auto

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_VIRTUALDESK = 0x4000
MOUSEEVENTF_ABSOLUTE = 0x8000
KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

_EXTENDED_VKS = frozenset({33, 34, 35, 36, 37, 38, 39, 40, 45, 46})
_MODIFIER_VKS = frozenset({16, 17, 18, 91, 92, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5})
_LATCHED_EXCLUDE_VKS = frozenset({0x15, 0xB3})

VK_MAP: dict[str, int] = {
    "enter": 13, "tab": 9, "space": 32, "escape": 27, "backspace": 8, "delete": 46, "insert": 45,
    "left": 37, "up": 38, "right": 39, "down": 40, "home": 36, "end": 35, "pageup": 33, "pagedown": 34,
    "primary": 17, "ctrl": 17, "shift": 16, "alt": 18, "meta": 91,
    "-": 189, "=": 187, ",": 188, ".": 190, "/": 191, "[": 219, "]": 221,
}
for _i in range(1, 13):
    VK_MAP[f"f{_i}"] = 111 + _i
for _c in "abcdefghijklmnopqrstuvwxyz":
    VK_MAP[_c] = ord(_c.upper())
for _d in "0123456789":
    VK_MAP[_d] = ord(_d)

START_APP_ALIASES: dict[str, list[str]] = {
    "wechat": ["WeChat", "Weixin", "微信"],
    "weixin": ["Weixin", "微信"],
    "wecom": ["WeCom", "WXWork", "企业微信"],
    "doubao": ["Doubao", "豆包"],
    "paint": ["Paint", "画图"],
    "cmd": ["Command Prompt", "命令提示符", "cmd.exe"],
    "command prompt": ["Command Prompt", "命令提示符", "cmd.exe"],
    "task manager": ["Task Manager", "任务管理器"],
    "control panel": ["Control Panel", "控制面板"],
    "media player": ["Media Player", "媒体播放器"],
    "clock": ["Clock", "时钟"],
    "photos": ["Photos", "照片"],
    "snipping tool": ["Snipping Tool", "截图工具"],
    "sticky notes": ["Sticky Notes", "便笺"],
}

_IGNORED_START_RE = re.compile(r"^(?:uninstall\b|卸载|deactivate\b|remove\b)", re.IGNORECASE)
_IGNORED_APPID_RE = re.compile(r"(?:^(?:https?:|mailto:)|\.(?:url|txt|html?|chm|pdf|msi|md)$)", re.IGNORECASE)

ULONG_PTR = ctypes.c_uint64 if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_uint32


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("u", _INPUT_UNION)]


_UIA_WORKER_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
$wpf = [IO.Path]::Combine([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory(), 'WPF')
$references = foreach ($lib in 'WindowsBase', 'UIAutomationTypes', 'UIAutomationClient') {
  $file = [IO.Path]::Combine($wpf, $lib + '.dll')
  [void][Reflection.Assembly]::LoadFrom($file)
  $file
}
Import-Module -Name ([IO.Path]::Combine($PSHOME, 'Modules', 'Microsoft.PowerShell.Utility', 'Microsoft.PowerShell.Utility.psd1'))
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows;
using System.Windows.Automation;

public sealed class ControlInfo {
  public string id, role, name;
  public double x, y, width, height;
  public bool? state;
}

public sealed class ActiveWindow {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, int flags);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Pixel point);
  struct Pixel { public int x, y; }

  public string window;
  public List<ControlInfo> controls = new List<ControlInfo>();
  public bool truncated;
  readonly IntPtr handle;
  readonly int owner, self;
  readonly AutomationElement root;
  readonly CacheRequest cache = new CacheRequest();
  readonly TreeWalker walker = TreeWalker.ControlViewWalker;
  readonly Stopwatch timer = Stopwatch.StartNew();
  int remaining = 512;

  static string Identity(AutomationElement element, string prefix) {
    int[] id = element.GetRuntimeId();
    if (id == null || id.Length == 0) throw new InvalidOperationException();
    using (var sha = SHA256.Create()) {
      var bytes = Encoding.UTF8.GetBytes(prefix + ":" + String.Join(".", id));
      return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }
  }

  public ActiveWindow(int self) {
    this.self = self;
    if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero)
      throw new InvalidOperationException();
    handle = GetForegroundWindow();
    GetWindowThreadProcessId(handle, out owner);
    if (handle == IntPtr.Zero || owner <= 0 || owner == self || !IsWindowVisible(handle) || !IsWindowEnabled(handle) || IsIconic(handle))
      throw new InvalidOperationException();
    root = AutomationElement.FromHandle(handle);
    if (root.Current.IsPassword || root.Current.IsOffscreen)
      throw new InvalidOperationException();
    using (var app = Process.GetProcessById(owner))
      window = Identity(root, owner + ":" + app.StartTime.Ticks + ":" + handle);
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.ProcessIdProperty);
    cache.Add(AutomationElement.IsPasswordProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    cache.Add(AutomationElement.IsEnabledProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
    cache.Add(AutomationElement.IsTogglePatternAvailableProperty);
  }

  bool Allowed(AutomationElement element) {
    var info = element.Cached;
    var type = info.ControlType;
    return info.ProcessId > 0 && info.ProcessId != self && info.IsEnabled && !info.IsPassword && !info.IsOffscreen &&
      type != ControlType.Edit && type != ControlType.ComboBox && type != ControlType.Spinner &&
      type != ControlType.Window;
  }

  static string Role(ControlType type) {
    if (type == ControlType.Button) return "button";
    if (type == ControlType.Hyperlink) return "link";
    if (type == ControlType.CheckBox) return "checkbox";
    if (type == ControlType.TabItem) return "tab";
    if (type == ControlType.RadioButton) return "radio";
    if (type == ControlType.MenuItem) return "menuitem";
    return null;
  }

  AutomationElement Hit(int x, int y, AutomationElement expected) {
    var hwnd = WindowFromPoint(new Pixel { x = x, y = y });
    if (hwnd == IntPtr.Zero || GetAncestor(hwnd, 2) != handle) return null;
    var element = AutomationElement.FromPoint(new Point(x, y));
    for (int i = 0; i < 4 && element != null; i++) {
      if (Automation.Compare(element, expected)) return element;
      var type = element.Current.ControlType;
      if (type != ControlType.Text && type != ControlType.Image) return element;
      element = walker.GetParent(element);
    }
    return null;
  }

  ControlInfo Read(AutomationElement element) {
    var info = element.Cached;
    string role = Role(info.ControlType);
    var box = info.BoundingRectangle;
    if (role == null || box.IsEmpty || box.Width < 1 || box.Height < 1) return null;
    int x = checked((int)Math.Floor(box.X + box.Width / 2));
    int y = checked((int)Math.Floor(box.Y + box.Height / 2));
    var hit = Hit(x, y, element);
    if (hit == null || !Automation.Compare(element, hit)) return null;
    if (role == "button" && (bool)element.GetCachedPropertyValue(AutomationElement.IsTogglePatternAvailableProperty))
      role = "switch";
    string name = element.Current.Name;
    if (String.IsNullOrWhiteSpace(name) || name.Length > 96) return null;
    return new ControlInfo {
      id = Identity(element, info.ProcessId.ToString()), role = role, name = name,
      x = box.X, y = box.Y, width = box.Width, height = box.Height
    };
  }

  bool Done(bool named) {
    if (remaining <= 0 || timer.ElapsedMilliseconds >= (named ? 1400 : 700) || (!named && controls.Count >= 96))
      truncated = true;
    return truncated;
  }

  public void Walk(bool named) { Visit(root, 0, named); }

  void Visit(AutomationElement parent, int depth, bool named) {
    if (Done(named) || (!named && depth >= 32)) return;
    var node = walker.GetFirstChild(parent, cache);
    if (depth >= 32 && node != null) { truncated = true; return; }
    while (node != null && !Done(named)) {
      remaining--;
      if (Allowed(node)) {
        var row = Read(node);
        if (row != null) controls.Add(row);
        Visit(node, depth + 1, named);
      }
      if (Done(named)) return;
      node = walker.GetNextSibling(node, cache);
    }
  }
}
'@
$writer.WriteLine('{"ready":true}')
while ($true) {
  $line = [Console]::ReadLine()
  if ($null -eq $line) { break }
  $req = ConvertFrom-Json -InputObject $line
  $reply = @{ id = $req.id; view = $null }
  try {
    $view = [ActiveWindow]::new([int]$req.self)
    $view.Walk([bool]$req.named)
    $reply.view = $view
  } catch {}
  $writer.WriteLine((ConvertTo-Json -InputObject $reply -Depth 4 -Compress))
}
"""


def _fold_app_name(value: str) -> str:
    s = re.sub(r"\.exe$", "", str(value or "").strip().lower())
    return re.sub(r"[^\w\u4e00-\u9fff]+", " ", s).strip()


class TakeoverMonitor:
    """Tracks foreground window and physical user input to detect manual takeover."""

    def __init__(self, driver: "WindowsDesktopDriver") -> None:
        self.driver = driver
        self._latched: set[int] = set()
        self._start_hwnd = 0
        self._initial_buttons: set[int] = set()
        self._initial_keys: set[int] = set()

    def begin(self) -> None:
        self._latched.clear()
        for vk in _LATCHED_EXCLUDE_VKS:
            if self.driver.async_key_down(vk):
                self._latched.add(vk)
        self._start_hwnd = self.driver.foreground_hwnd()
        self._initial_buttons = {b for b in (1, 2, 4) if self.driver.async_key_down(b)}
        self._initial_keys = self._pressed_keys()

    def _pressed_keys(self) -> set[int]:
        down: set[int] = set()
        for vk in range(8, 223):
            if 0xC3 <= vk <= 0xDA or vk in _MODIFIER_VKS:
                continue
            if vk in self._latched:
                if self.driver.async_key_down(vk):
                    continue
                self._latched.discard(vk)
            if self.driver.async_key_down(vk):
                down.add(vk)
        return down

    def check(self, *, check_window: bool = False) -> None:
        cur_buttons = {b for b in (1, 2, 4) if self.driver.async_key_down(b)}
        if cur_buttons - self._initial_buttons:
            raise RuntimeError("Paused · You took control")
        self._initial_buttons &= cur_buttons
        cur_keys = self._pressed_keys()
        if cur_keys - self._initial_keys:
            raise RuntimeError("Paused · You took control")
        self._initial_keys &= cur_keys
        if check_window and self._start_hwnd:
            now_hwnd = self.driver.foreground_hwnd()
            if now_hwnd and now_hwnd != self._start_hwnd:
                raise RuntimeError("target changed [window-changed]")


class WindowsDesktopDriver:
    """Win32 ctypes driver for screen capture, SendInput, Start-menu launch, and file open."""

    def __init__(self) -> None:
        self._is_win = sys.platform == "win32"
        self._start_apps_cache: list[dict[str, str]] | None = None
        if self._is_win:
            self._user32 = ctypes.windll.user32
            self._kernel32 = ctypes.windll.kernel32
            try:
                self._user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
            except Exception:
                pass
            self._user32.SendInput.argtypes = (wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
            self._user32.SendInput.restype = wintypes.UINT
            self._user32.GetForegroundWindow.restype = wintypes.HWND
            self._user32.GetAsyncKeyState.argtypes = (ctypes.c_int,)
            self._user32.GetAsyncKeyState.restype = ctypes.c_short
            self._user32.SetCursorPos.argtypes = (ctypes.c_int, ctypes.c_int)
            self._user32.SetCursorPos.restype = wintypes.BOOL
            self._user32.GetWindowThreadProcessId.argtypes = (wintypes.HWND, ctypes.POINTER(wintypes.DWORD))
            self._user32.GetWindowThreadProcessId.restype = wintypes.DWORD

    def primary_bounds(self) -> tuple[int, int, int, int]:
        if not self._is_win:
            return (0, 0, 1920, 1080)
        return (0, 0, int(self._user32.GetSystemMetrics(0)), int(self._user32.GetSystemMetrics(1)))

    def virtual_bounds(self) -> tuple[int, int, int, int]:
        if not self._is_win:
            return (0, 0, 1920, 1080)
        return (
            int(self._user32.GetSystemMetrics(76)),
            int(self._user32.GetSystemMetrics(77)),
            int(self._user32.GetSystemMetrics(78)),
            int(self._user32.GetSystemMetrics(79)),
        )

    def _to_primary_px(self, x: float, y: float) -> tuple[int, int]:
        bx, by, bw, bh = self.primary_bounds()
        return int(round(bx + (float(x) * bw) / 1000.0)), int(round(by + (float(y) * bh) / 1000.0))

    def _send_inputs(self, items: list[INPUT]) -> None:
        if not self._is_win:
            raise RuntimeError("Windows desktop input is unavailable on this platform")
        arr_type = INPUT * len(items)
        arr = arr_type(*items)
        sent = int(self._user32.SendInput(len(items), arr, ctypes.sizeof(INPUT)))
        if sent != len(items):
            raise RuntimeError("Windows blocked input to this window.")

    def _make_abs_mouse(self, px: int, py: int, flags: int) -> INPUT:
        vx, vy, vw, vh = self.virtual_bounds()
        vw = max(1, vw)
        vh = max(1, vh)
        nx = int(round(((px - vx) * 65535.0) / vw))
        ny = int(round(((py - vy) * 65535.0) / vh))
        inp = INPUT()
        inp.type = INPUT_MOUSE
        inp.u.mi = MOUSEINPUT(dx=nx, dy=ny, mouseData=0, dwFlags=flags | MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, time=0, dwExtraInfo=0)
        return inp

    def _make_mouse_btn(self, flags: int) -> INPUT:
        inp = INPUT()
        inp.type = INPUT_MOUSE
        inp.u.mi = MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=flags, time=0, dwExtraInfo=0)
        return inp

    def _make_key(self, code: int, down: bool, *, is_unicode: bool = False) -> INPUT:
        inp = INPUT()
        inp.type = INPUT_KEYBOARD
        if is_unicode:
            flags = KEYEVENTF_UNICODE | (0 if down else KEYEVENTF_KEYUP)
            inp.u.ki = KEYBDINPUT(wVk=0, wScan=code, dwFlags=flags, time=0, dwExtraInfo=0)
        else:
            flags = (KEYEVENTF_EXTENDEDKEY if code in _EXTENDED_VKS else 0) | (0 if down else KEYEVENTF_KEYUP)
            inp.u.ki = KEYBDINPUT(wVk=code, wScan=0, dwFlags=flags, time=0, dwExtraInfo=0)
        return inp

    def async_key_down(self, vk: int) -> bool:
        if not self._is_win:
            return False
        return bool(self._user32.GetAsyncKeyState(int(vk)) < 0)

    def foreground_hwnd(self) -> int:
        if not self._is_win:
            return 0
        return int(self._user32.GetForegroundWindow() or 0)

    def foreground_app(self) -> dict[str, Any]:
        hwnd = self.foreground_hwnd()
        if not self._is_win or not hwnd:
            return {"hwnd": 0, "pid": 0, "appId": ""}
        pid = wintypes.DWORD(0)
        self._user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(pid))
        app_id = ""
        if pid.value:
            handle = self._kernel32.OpenProcess(0x1000, False, pid.value)
            if handle:
                try:
                    buf_len = wintypes.DWORD(512)
                    buf = ctypes.create_unicode_buffer(512)
                    if self._kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(buf_len)):
                        app_id = Path(buf.value).name
                finally:
                    self._kernel32.CloseHandle(handle)
        return {"hwnd": hwnd, "pid": int(pid.value), "appId": app_id}

    def capture_screen(
        self,
        *,
        max_side: int = 1440,
        quality: int = 72,
        region: tuple[float, float, float, float] | None = None,
    ) -> dict[str, Any]:
        """Capture primary screen (or region in 0..1000 coords) in memory without writing to disk."""
        img = ImageGrab.grab(all_screens=False)
        width, height = img.size
        if region is not None:
            rx, ry, rw, rh = region
            left = max(0, min(width - 1, int(round(rx * width / 1000.0))))
            top = max(0, min(height - 1, int(round(ry * height / 1000.0))))
            right = max(left + 1, min(width, int(round((rx + rw) * width / 1000.0))))
            bottom = max(top + 1, min(height, int(round((ry + rh) * height / 1000.0))))
            img = img.crop((left, top, right, bottom))
        if img.mode != "RGB":
            img = img.convert("RGB")
        longest = max(img.size)
        if longest > max_side:
            scale = max_side / float(longest)
            img = img.resize((max(1, int(round(img.width * scale))), max(1, int(round(img.height * scale)))), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality)
        raw = buf.getvalue()
        b64 = base64.b64encode(raw).decode("ascii")
        return {
            "width": width,
            "height": height,
            "imageWidth": img.width,
            "imageHeight": img.height,
            "digest": hashlib.sha256(raw).hexdigest()[:16],
            "dataUrl": f"data:image/jpeg;base64,{b64}",
            "pilImage": img,
        }

    def copy_region_to_clipboard(self, x: float, y: float, w: float, h: float) -> None:
        if not self._is_win:
            raise RuntimeError("Clipboard image copy is only supported on Windows")
        shot = self.capture_screen(max_side=4096, quality=95, region=(x, y, w, h))
        bmp_buf = io.BytesIO()
        shot["pilImage"].save(bmp_buf, format="BMP")
        # Strip the 14-byte BITMAPFILEHEADER for CF_DIB clipboard placement.
        dib = bmp_buf.getvalue()[14:]
        kernel32 = self._kernel32
        user32 = self._user32
        kernel32.GlobalAlloc.argtypes = (wintypes.UINT, ctypes.c_size_t)
        kernel32.GlobalAlloc.restype = ctypes.c_void_p
        kernel32.GlobalLock.argtypes = (ctypes.c_void_p,)
        kernel32.GlobalLock.restype = ctypes.c_void_p
        kernel32.GlobalUnlock.argtypes = (ctypes.c_void_p,)
        user32.SetClipboardData.argtypes = (wintypes.UINT, ctypes.c_void_p)
        user32.SetClipboardData.restype = ctypes.c_void_p
        if not user32.OpenClipboard(None):
            raise RuntimeError("Could not open clipboard")
        try:
            user32.EmptyClipboard()
            hmem = kernel32.GlobalAlloc(0x0042, len(dib))
            if not hmem:
                raise RuntimeError("Clipboard allocation failed")
            ptr = kernel32.GlobalLock(hmem)
            if not ptr:
                raise RuntimeError("Clipboard lock failed")
            try:
                ctypes.memmove(ptr, dib, len(dib))
            finally:
                kernel32.GlobalUnlock(hmem)
            user32.SetClipboardData(8, hmem)  # CF_DIB
        finally:
            user32.CloseClipboard()

    def move(self, x: float, y: float) -> None:
        px, py = self._to_primary_px(x, y)
        if not self._is_win or not self._user32.SetCursorPos(px, py):
            raise RuntimeError("Windows could not move the pointer.")

    def click(self, x: float | None = None, y: float | None = None, button: str = "left", count: int = 1) -> None:
        down_flag = MOUSEEVENTF_RIGHTDOWN if button == "right" else MOUSEEVENTF_LEFTDOWN
        up_flag = MOUSEEVENTF_RIGHTUP if button == "right" else MOUSEEVENTF_LEFTUP
        for i in range(max(1, count)):
            if i > 0:
                time.sleep(0.045)
            if i == 0 and x is not None and y is not None:
                px, py = self._to_primary_px(x, y)
                self._send_inputs([self._make_abs_mouse(px, py, 0), self._make_mouse_btn(down_flag)])
            else:
                self._send_inputs([self._make_mouse_btn(down_flag)])
            try:
                time.sleep(0.035)
            finally:
                self._send_inputs([self._make_mouse_btn(up_flag)])

    def drag(
        self,
        x: float,
        y: float,
        x2: float,
        y2: float,
        *,
        points: list[dict[str, float]] | None = None,
        curve: bool = False,
        seconds: float = 0.35,
        monitor: TakeoverMonitor | None = None,
    ) -> None:
        path = sample_drag_path(x, y, x2, y2, points=points, curve=curve, segments=24)
        sx, sy = self._to_primary_px(*path[0])
        self._send_inputs([self._make_abs_mouse(sx, sy, 0), self._make_mouse_btn(MOUSEEVENTF_LEFTDOWN)])
        step_sleep = max(0.008, float(seconds) / max(1, len(path) - 1))
        try:
            for pt in path[1:]:
                if monitor is not None:
                    monitor.check()
                px, py = self._to_primary_px(*pt)
                self._send_inputs([self._make_abs_mouse(px, py, 0)])
                time.sleep(step_sleep)
        finally:
            self._send_inputs([self._make_mouse_btn(MOUSEEVENTF_LEFTUP)])

    def scroll(self, dy: int, x: float | None = None, y: float | None = None) -> None:
        if x is not None and y is not None:
            self.move(x, y)
        if not self._is_win:
            raise RuntimeError("Windows scroll is unavailable on this platform")
        self._user32.mouse_event(MOUSEEVENTF_WHEEL, 0, 0, ctypes.c_uint32(-int(dy) & 0xFFFFFFFF).value, 0)

    def press(self, chord: str) -> None:
        parts = chord.lower().split("+")
        codes = []
        for p in parts:
            if p not in VK_MAP:
                raise ValueError(f"Unsupported key: {p}")
            codes.append(VK_MAP[p])
        held: list[int] = []
        try:
            for code in codes:
                self._send_inputs([self._make_key(code, True)])
                held.insert(0, code)
                time.sleep(0.012)
        finally:
            for code in held:
                try:
                    self._send_inputs([self._make_key(code, False)])
                except Exception:
                    pass

    def type_text(self, text: str, monitor: TakeoverMonitor | None = None) -> None:
        for ch in text:
            if monitor is not None:
                monitor.check(check_window=True)
            utf16 = ch.encode("utf-16-le")
            units = [int.from_bytes(utf16[i : i + 2], "little") for i in range(0, len(utf16), 2)]
            for u in units:
                self._send_inputs([self._make_key(u, True, is_unicode=True), self._make_key(u, False, is_unicode=True)])
            time.sleep(0.012)

    def _list_start_apps(self) -> list[dict[str, str]]:
        if self._start_apps_cache is not None:
            return self._start_apps_cache
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        script = "[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress"
        proc = subprocess.run(
            ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True,
            timeout=15.0,
            creationflags=flags,
            check=False,
        )
        raw = proc.stdout.decode("utf-8", errors="replace").lstrip("\ufeff").strip()
        if not raw:
            return []
        parsed = json.loads(raw)
        items = parsed if isinstance(parsed, list) else [parsed]
        out: list[dict[str, str]] = []
        for entry in items:
            if not isinstance(entry, dict):
                continue
            name = str(entry.get("Name") or "").strip()
            aid = str(entry.get("AppID") or "").strip()
            if name and aid and not _IGNORED_START_RE.search(name) and not _IGNORED_APPID_RE.search(aid):
                out.append({"Name": name, "AppID": aid})
        self._start_apps_cache = out
        return out

    def open_app(self, name: str) -> str:
        if not self._is_win:
            raise RuntimeError("Windows app launching is unavailable on this platform")
        if name in DESKTOP_FOLDERS:
            folder_map = {
                "desktop": Path.home() / "Desktop",
                "downloads": Path.home() / "Downloads",
                "documents": Path.home() / "Documents",
                "pictures": Path.home() / "Pictures",
                "videos": Path.home() / "Videos",
            }
            target = folder_map[name]
            target.mkdir(parents=True, exist_ok=True)
            os.startfile(str(target))  # type: ignore[attr-defined]
            return f"已打开文件夹：{name}"
        if name in DESKTOP_PROGRAMS and DESKTOP_PROGRAMS[name][1]:
            cmd = DESKTOP_PROGRAMS[name][1]
            if cmd.endswith(".exe"):
                subprocess.Popen([cmd], shell=False, close_fds=True)
            else:
                os.startfile(cmd)  # type: ignore[attr-defined]
            return f"已打开应用：{name}"
        validate_app_name(name)
        key = _fold_app_name(name)
        terms = [_fold_app_name(t) for t in START_APP_ALIASES.get(key, [name]) if _fold_app_name(t)]
        apps = self._list_start_apps()
        exact = next((a for a in apps if _fold_app_name(a["Name"]) in terms), None)
        if exact is None:
            partial_map: dict[str, dict[str, str]] = {}
            for a in apps:
                hay = _fold_app_name(a["Name"] + " " + a["AppID"])
                if any(t in hay for t in terms):
                    partial_map[a["AppID"]] = a
            if len(partial_map) == 1:
                exact = next(iter(partial_map.values()))
            elif len(partial_map) > 1:
                prefixed = [
                    a for a in partial_map.values()
                    if any(_fold_app_name(a["Name"]).startswith(t) for t in terms)
                ]
                candidates = prefixed if prefixed else list(partial_map.values())
                candidates.sort(key=lambda a: (len(_fold_app_name(a["Name"])), a["Name"]))
                exact = candidates[0]
            else:
                raise ValueError(f'No installed Start-menu app matches "{name}".')
        explorer = Path(os.environ.get("SystemRoot") or r"C:\Windows") / "explorer.exe"
        subprocess.Popen([str(explorer), f"shell:AppsFolder\\{exact['AppID']}"], shell=False, close_fds=True)
        return f"已打开应用：{exact['Name']}"

    def open_file(self, filename: str) -> str:
        clean = validate_document_filename(filename)
        roots = [Path.home() / "Desktop", Path.home() / "Documents", Path.home() / "Downloads"]
        matches: list[Path] = []
        for root in roots:
            cand = (root / clean)
            if cand.is_file():
                resolved = cand.resolve()
                try:
                    resolved.relative_to(root.resolve())
                    matches.append(resolved)
                except ValueError:
                    pass
        if not matches:
            raise FileNotFoundError(f'No file named "{clean}" found in Desktop/Documents/Downloads.')
        if len(matches) > 1:
            raise ValueError(f'Multiple files named "{clean}" found; please keep a single match.')
        os.startfile(str(matches[0]))  # type: ignore[attr-defined]
        return f"已打开文件：{matches[0].name}"


class WindowsUIAReader:
    """Warm background PowerShell UIA worker reading visible controls without text/password values."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[bytes] | None = None
        self._req_id = 0
        self._closed = False

    def _ensure_started(self) -> subprocess.Popen[bytes] | None:
        if sys.platform != "win32" or self._closed:
            return None
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(
            ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Mta", "-Command", _UIA_WORKER_SCRIPT],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
        )
        assert proc.stdout is not None
        # Wait for the worker's compilation handshake line once.
        ready_box: list[bytes] = []

        def _read_ready() -> None:
            try:
                ready_box.append(proc.stdout.readline())  # type: ignore[union-attr]
            except Exception:
                pass

        t = threading.Thread(target=_read_ready, daemon=True)
        t.start()
        t.join(timeout=8.0)
        if not ready_box or b"ready" not in ready_box[0]:
            try:
                proc.kill()
            except Exception:
                pass
            return None
        self._proc = proc
        return proc

    def snapshot(self, *, named: bool = False, timeout: float = 2.5) -> dict[str, Any] | None:
        with self._lock:
            proc = self._ensure_started()
            if proc is None or proc.stdin is None or proc.stdout is None:
                return None
            self._req_id += 1
            rid = self._req_id
            payload = (json.dumps({"id": rid, "self": os.getpid(), "named": bool(named)}) + "\n").encode("utf-8")
            try:
                proc.stdin.write(payload)
                proc.stdin.flush()
            except Exception:
                self.close()
                return None

            line_box: list[bytes] = []

            def _read_line() -> None:
                try:
                    line_box.append(proc.stdout.readline())  # type: ignore[union-attr]
                except Exception:
                    pass

            t = threading.Thread(target=_read_line, daemon=True)
            t.start()
            t.join(timeout=timeout)
            if not line_box or not line_box[0]:
                self.close()
                return None
            try:
                parsed = json.loads(line_box[0].decode("utf-8", errors="replace").strip())
                view = parsed.get("view")
                return view if isinstance(view, dict) else None
            except Exception:
                return None

    def close(self) -> None:
        self._closed = True
        proc = self._proc
        self._proc = None
        if proc is not None and proc.poll() is None:
            try:
                proc.kill()
            except Exception:
                pass


class DesktopManager:
    """Coordinates desktop observation, single-executor lock, approvals, ledger, and action memory."""

    CONFIG_KEY = "desktop_config_v2"
    DEFAULT_CONFIG = {
        "enabled": True,
        "reviewMode": "matters",
        "shareControls": True,
        "maxImageSide": 1440,
    }

    def __init__(self, store: Store, project_root: Path, *, driver: Any = None, uia: Any = None) -> None:
        self.store = store
        self.project_root = Path(project_root)
        self.driver = driver if driver is not None else WindowsDesktopDriver()
        self.uia = uia if uia is not None else WindowsUIAReader()
        self.memory = ActionMemory(self.store.data_dir / "action-memory.json")
        self.local = LocalCommandMatcher()
        self.ledger = TaskLedger("Desktop control session")
        self._exec_lock = asyncio.Lock()
        self._numbers_targets: list[dict[str, Any]] = []
        self._numbers_expires: float = 0.0
        self._last_controls: list[dict[str, Any]] = []
        self._last_app: dict[str, Any] = {"hwnd": 0, "pid": 0, "appId": ""}
        self._cancel_flag = False
        self.overlay = DesktopOverlayHUD()

    def get_config(self) -> dict[str, Any]:
        raw = self.store.local_get_json(self.CONFIG_KEY) or {}
        cfg = dict(self.DEFAULT_CONFIG)
        if isinstance(raw, dict):
            if "enabled" in raw:
                cfg["enabled"] = bool(raw["enabled"])
            if raw.get("reviewMode") in ("matters", "all", "never"):
                cfg["reviewMode"] = raw["reviewMode"]
            if "shareControls" in raw:
                cfg["shareControls"] = bool(raw["shareControls"])
            if isinstance(raw.get("maxImageSide"), int):
                cfg["maxImageSide"] = max(720, min(1920, raw["maxImageSide"]))
        return cfg

    def update_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        cfg = self.get_config()
        if "enabled" in patch:
            cfg["enabled"] = bool(patch["enabled"])
        if patch.get("reviewMode") in ("matters", "all", "never"):
            cfg["reviewMode"] = patch["reviewMode"]
        if "shareControls" in patch:
            cfg["shareControls"] = bool(patch["shareControls"])
        if patch.get("maxImageSide") is not None:
            try:
                cfg["maxImageSide"] = max(720, min(1920, int(patch["maxImageSide"])))
            except (TypeError, ValueError):
                pass
        self.store.local_set_json(self.CONFIG_KEY, cfg)
        return cfg

    def status(self) -> dict[str, Any]:
        return {
            **self.get_config(),
            "platform": sys.platform,
            "supported": sys.platform == "win32",
            "memoryCount": len(self.memory.list_entries()),
            "numbersActive": bool(self._numbers_targets and time.monotonic() < self._numbers_expires),
            "overlay": self.overlay.current_state(),
        }

    def request_cancel(self) -> None:
        self._cancel_flag = True
        self.overlay.clear_lease("desktop")

    def clear_cancel(self) -> None:
        self._cancel_flag = False

    def hide_numbers(self) -> None:
        self._numbers_targets = []
        self._numbers_expires = 0.0

    def observe(
        self,
        *,
        include_controls: bool | None = None,
        include_image: bool = True,
        task_hint: str = "",
    ) -> dict[str, Any]:
        cfg = self.get_config()
        fg = self.driver.foreground_app()
        self._last_app = fg
        out: dict[str, Any] = {
            "foregroundApp": fg.get("appId") or "",
            "platform": sys.platform,
        }
        if include_image:
            self.overlay.set_lease("desktop", "灵核正在操控电脑", "正在观察屏幕画面…", tone="active", ttl=12.0)
            shot = self.driver.capture_screen(max_side=cfg["maxImageSide"])
            out["screen"] = {
                "width": shot["width"],
                "height": shot["height"],
                "imageWidth": shot["imageWidth"],
                "imageHeight": shot["imageHeight"],
                "digest": shot["digest"],
            }
            out["_image_data_url"] = shot["dataUrl"]

        use_controls = cfg["shareControls"] if include_controls is None else include_controls
        if use_controls:
            raw_snap = self.uia.snapshot(named=False)
            controls = build_control_map(raw_snap, self.driver.primary_bounds())
            self._last_controls = controls
            out["controls"] = [
                {"role": c["role"], "name": c["name"], "x": c["x"], "y": c["y"]}
                for c in controls[:96]
            ]
            out["controlCount"] = len(controls)
            out["controlHint"] = format_control_hints(controls)
        mem_hint = self.memory.hint(fg.get("appId") or "", task_hint)
        if mem_hint:
            out["memoryHint"] = mem_hint
        return out

    def show_numbers(self) -> dict[str, Any]:
        raw_snap = self.uia.snapshot(named=False)
        controls = build_control_map(raw_snap, self.driver.primary_bounds())[:48]
        self._numbers_targets = controls
        self._numbers_expires = time.monotonic() + 20.0
        return {
            "count": len(controls),
            "controls": [
                {"index": i + 1, "role": c["role"], "name": c["name"], "x": c["x"], "y": c["y"]}
                for i, c in enumerate(controls)
            ],
        }

    def resolve_control_names(self, steps: list[dict[str, Any]]) -> dict[int, str]:
        lookup: dict[int, str] = {}
        for idx, s in enumerate(steps):
            if s.get("action") in ("click", "double_click", "drag") and s.get("x") is not None and s.get("y") is not None:
                hit = hit_control(self._last_controls, float(s["x"]), float(s["y"]))
                if hit:
                    lookup[idx] = hit["name"]
        return lookup

    def assess_risk(self, steps: Any) -> RiskAssessment:
        cfg = self.get_config()
        if not cfg["enabled"]:
            return RiskAssessment(level="auto", title="桌面操控已禁用", summary="")
        validated = validate_desktop_steps(steps)
        fg = self.driver.foreground_app()
        lookup = self.resolve_control_names(validated)
        return assess_batch_risk(
            validated,
            review_mode=cfg["reviewMode"],
            app_id=fg.get("appId") or "",
            control_lookup=lookup,
        )

    async def execute_steps(
        self,
        steps: list[dict[str, Any]],
        *,
        task_hint: str = "",
        capture_after: bool = True,
    ) -> dict[str, Any]:
        cfg = self.get_config()
        if not cfg["enabled"]:
            raise PermissionError("桌面操控功能已在「设置 → 语音与操控」中关闭")
        validated = validate_desktop_steps(steps)

        # RUN-3: enforce single active desktop controller.
        async with self._exec_lock:
            self._cancel_flag = False
            if self.ledger.is_repeat(validated) and not self.ledger.may_repeat(validated):
                obs = await asyncio.to_thread(self.observe, include_image=capture_after, task_hint=task_hint)
                return {
                    "ok": False,
                    "blocked": "repeat",
                    "message": "已阻止重复执行相同的非导航操作，请先观察最新屏幕再调整方案。",
                    **obs,
                }

            fg_before = self.driver.foreground_app()
            app_id = fg_before.get("appId") or ""
            notes: list[str] = []
            monitor = TakeoverMonitor(self.driver)
            monitor.begin()

            def _run_sync() -> list[str]:
                local_notes: list[str] = []
                for step in validated:
                    if self._cancel_flag:
                        raise RuntimeError("Paused · Cancelled by user")
                    action = step["action"]
                    self.overlay.set_lease(
                        "desktop",
                        "灵核正在操控电脑",
                        f"正在执行：{describe_step(step)}",
                        tone="active",
                        ttl=12.0,
                    )
                    if action == "wait":
                        time.sleep(0.4)
                        local_notes.append("waited 400ms")
                    elif action == "open":
                        local_notes.append(self.driver.open_app(step["text"]))
                    elif action == "open_file":
                        local_notes.append(self.driver.open_file(step["text"]))
                    elif action == "move":
                        monitor.check()
                        self.driver.move(step["x"], step["y"])
                        local_notes.append(f"moved to ({round(step['x'])},{round(step['y'])})")
                    elif action in ("click", "double_click", "right_click"):
                        monitor.check()
                        btn = "right" if action == "right_click" else "left"
                        cnt = 2 if action == "double_click" else 1
                        self.driver.click(step.get("x"), step.get("y"), button=btn, count=cnt)
                        local_notes.append(describe_step(step))
                    elif action == "drag":
                        monitor.check()
                        self.driver.drag(
                            step["x"],
                            step["y"],
                            step["x2"],
                            step["y2"],
                            points=step.get("points"),
                            curve=bool(step.get("curve")),
                            seconds=float(step.get("seconds") or 0.35),
                            monitor=monitor,
                        )
                        local_notes.append(describe_step(step))
                    elif action == "scroll":
                        monitor.check()
                        self.driver.scroll(int(step["dy"]), step.get("x"), step.get("y"))
                        self.local.completed(step)
                        local_notes.append(f"scrolled {step['dy']}")
                    elif action == "press":
                        monitor.check()
                        self.driver.press(step["text"])
                        local_notes.append(f"pressed {step['text']}")
                    elif action == "type":
                        monitor.check(check_window=True)
                        self.driver.type_text(step["text"], monitor=monitor)
                        local_notes.append(f"typed {len(step['text'])} chars")
                    elif action == "copy_region":
                        self.driver.copy_region_to_clipboard(step["x"], step["y"], step["w"], step["h"])
                        local_notes.append("copied region to clipboard")
                    elif action == "numbers_show":
                        res = self.show_numbers()
                        local_notes.append(f"indexed {res['count']} controls")
                    elif action == "numbers_click":
                        if not self._numbers_targets or time.monotonic() >= self._numbers_expires:
                            self.hide_numbers()
                            raise ValueError("编号已过期，请重新执行「显示编号」。")
                        idx = int(step["index"])
                        if idx > len(self._numbers_targets):
                            raise ValueError(f"没有编号 #{idx}。")
                        target = self._numbers_targets[idx - 1]
                        self.hide_numbers()
                        self.driver.click(target["x"], target["y"], button="left", count=1)
                        local_notes.append(f"clicked #{idx} ({target['name']})")
                return local_notes

            try:
                notes = await asyncio.to_thread(_run_sync)
                summary = "; ".join(notes)
                self.ledger.ran(validated, summary)
                if app_id:
                    self.memory.record_effective(app_id, task_hint, validated)
                obs = (
                    await asyncio.to_thread(self.observe, include_image=capture_after, task_hint=task_hint)
                    if capture_after
                    else {}
                )
                return {"ok": True, "summary": summary, **obs}
            except Exception as exc:
                msg = str(exc)
                self.overlay.clear_lease("desktop")
                self.ledger.interrupted(validated, msg)
                if app_id:
                    self.memory.record_avoid(app_id, task_hint, validated, msg)
                obs = (
                    await asyncio.to_thread(self.observe, include_image=capture_after, task_hint=task_hint)
                    if capture_after
                    else {}
                )
                return {"ok": False, "error": msg, **obs}

    async def try_local_command(self, text: str) -> dict[str, Any] | None:
        """Execute an exact built-in local command immediately with zero LLM calls (RUN-1)."""
        if is_stop_command(text):
            self.request_cancel()
            return {"handled": True, "kind": "stop", "message": "已请求停止桌面操作。"}
        mem_cmd = is_memory_command(text)
        if mem_cmd == "clear":
            self.memory.clear()
            return {"handled": True, "kind": "memory", "message": "已清空操作记忆。"}
        if mem_cmd == "list":
            entries = self.memory.list_entries()
            msg = "暂无操作记忆。" if not entries else "操作记忆：" + "；".join(
                f"{e['name']}（有效 {e['effective']} / 避坑 {e['avoid']}）" for e in entries
            )
            return {"handled": True, "kind": "memory", "message": msg, "entries": entries}

        step = self.local.match(text)
        if step is None:
            return None
        if step["action"] == "numbers_show":
            res = await asyncio.to_thread(self.show_numbers)
            return {
                "handled": True,
                "kind": "numbers",
                "message": f"已标注 {res['count']} 个可交互控件（20 秒内有效），说出或输入「点击编号 N」。",
                **res,
            }
        if step["action"] == "numbers_hide":
            self.hide_numbers()
            return {"handled": True, "kind": "numbers", "message": "已隐藏编号。"}

        result = await self.execute_steps([step], task_hint=text, capture_after=False)
        msg = result.get("summary") if result.get("ok") else result.get("error") or result.get("message") or "执行失败"
        return {"handled": True, "kind": "local", "ok": bool(result.get("ok")), "message": msg, "step": step}

    def close(self) -> None:
        self.overlay.close()
        if hasattr(self.uia, "close"):
            self.uia.close()


DESKTOP_TOOL_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["steps"],
    "properties": {
        "steps": {
            "type": "array",
            "minItems": 1,
            "maxItems": MAX_DESKTOP_STEPS,
            "items": {
                "type": "object",
                "required": ["action", "effect"],
                "properties": {
                    "action": {"type": "string", "enum": list(DESKTOP_ACTIONS)},
                    "x": {"type": "number", "minimum": 0, "maximum": 1000},
                    "y": {"type": "number", "minimum": 0, "maximum": 1000},
                    "x2": {"type": "number", "minimum": 0, "maximum": 1000},
                    "y2": {"type": "number", "minimum": 0, "maximum": 1000},
                    "points": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 64,
                        "items": {
                            "type": "object",
                            "required": ["x", "y"],
                            "properties": {
                                "x": {"type": "number", "minimum": 0, "maximum": 1000},
                                "y": {"type": "number", "minimum": 0, "maximum": 1000},
                            },
                        },
                    },
                    "curve": {"type": "boolean"},
                    "w": {"type": "number", "minimum": 0, "maximum": 1000},
                    "h": {"type": "number", "minimum": 0, "maximum": 1000},
                    "text": {"type": "string"},
                    "dy": {"type": "integer", "minimum": -3000, "maximum": 3000},
                    "seconds": {"type": "number", "minimum": 0.1, "maximum": 5.0},
                    "index": {"type": "integer", "minimum": 1, "maximum": 48},
                    "effect": {
                        "type": "string",
                        "enum": list(DESKTOP_EFFECTS),
                        "description": "What this step causes: none, pay, delete, run, send, move, or agree.",
                    },
                },
            },
        }
    },
}


def build_desktop_tools(mgr: DesktopManager) -> list[ToolDef]:
    async def _observe_handler(args: dict[str, Any], ctx: ToolContext) -> str:
        res = await asyncio.to_thread(
            mgr.observe,
            include_controls=args.get("include_controls"),
            include_image=bool(args.get("include_image", True)),
            task_hint=str(args.get("task_hint") or ""),
        )
        return json.dumps(res, ensure_ascii=False)

    def _classify_desktop(args: dict[str, Any], ctx: ToolContext) -> RiskAssessment:
        return mgr.assess_risk(args.get("steps"))

    async def _desktop_handler(args: dict[str, Any], ctx: ToolContext) -> str:
        res = await mgr.execute_steps(args.get("steps") or [], capture_after=True)
        return json.dumps(res, ensure_ascii=False)

    return [
        ToolDef(
            name="desktop_observe",
            description="Capture the current primary screen screenshot (0..1000 coords) and visible UIA button list without acting.",
            parameters={
                "type": "object",
                "properties": {
                    "include_image": {"type": "boolean", "description": "Include screenshot frame (default true)."},
                    "include_controls": {"type": "boolean", "description": "Include UIA control hints."},
                    "task_hint": {"type": "string", "description": "Optional goal text for local action memory lookup."},
                },
            },
            classify_risk=always_auto,
            handler=_observe_handler,
        ),
        ToolDef(
            name="desktop",
            description="Execute 1–8 ordered desktop actions (0..1000 coords): open, open_file, move, click, double_click, right_click, drag (with optional Catmull-Rom curve/points), scroll, press, type, wait, copy_region, numbers_show, numbers_click.",
            parameters=DESKTOP_TOOL_SCHEMA,
            classify_risk=_classify_desktop,
            handler=_desktop_handler,
        ),
    ]
