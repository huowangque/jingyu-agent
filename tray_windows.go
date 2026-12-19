//go:build windows

package main

import (
	"errors"
	"path/filepath"
	"strings"
	"unicode/utf16"
	"unsafe"

	webview "github.com/jchv/go-webview2"
	"golang.org/x/sys/windows"
)

var (
	user       = windows.NewLazySystemDLL("user32.dll")
	controls   = windows.NewLazySystemDLL("comctl32.dll")
	trayProc   = windows.NewLazySystemDLL("shell32.dll").NewProc("Shell_NotifyIconW")
	showWindow = user.NewProc("ShowWindow")
	foreground = user.NewProc("SetForegroundWindow")
)

const (
	trayEvent = 0x8000 + 83
	hotkeyID  = 924
	wmClose   = 0x10
	wmHotkey  = 0x312
)

type notifyIcon struct {
	Size             uint32
	Window           uintptr
	ID, Flags, Event uint32
	Icon             uintptr
	Tip              [128]uint16
	State, StateMask uint32
	Info             [256]uint16
	Timeout          uint32
	Title            [64]uint16
	InfoFlags        uint32
	Guid             windows.GUID
	Balloon          uintptr
}
type desktopShell struct {
	view                               webview.WebView
	hwnd                               uintptr
	dir                                string
	icon                               notifyIcon
	cb                                 uintptr
	recreated                          uintptr
	hotkey, tray, quitting, hiddenOnce bool
}

func copyText(dst []uint16, text string) {
	clear(dst)
	chars := utf16.Encode([]rune(strings.ReplaceAll(text, "\x00", "")))
	count := min(len(dst)-1, len(chars))
	if count > 0 && chars[count-1] >= 0xd800 && chars[count-1] <= 0xdbff {
		count--
	}
	copy(dst, chars[:count])
}
func restore(hwnd uintptr) {
	iconic, _, _ := user.NewProc("IsIconic").Call(hwnd)
	if iconic != 0 {
		showWindow.Call(hwnd, 9)
	} else {
		showWindow.Call(hwnd, 5)
	}
	foreground.Call(hwnd)
}
func newShell(v webview.WebView, dir string) *desktopShell {
	s := &desktopShell{view: v, hwnd: uintptr(v.Window()), dir: dir}
	s.cb = windows.NewCallback(s.callback)
	ok, _, _ := controls.NewProc("SetWindowSubclass").Call(s.hwnd, s.cb, 1, 0)
	if ok == 0 {
		return s
	}
	s.recreated, _, _ = user.NewProc("RegisterWindowMessageW").Call(uintptr(unsafe.Pointer(wide("TaskbarCreated"))))
	ok, _, _ = user.NewProc("RegisterHotKey").Call(s.hwnd, hotkeyID, 0x4000|0x2|0x4, 0x20)
	s.hotkey = ok != 0
	s.icon.Size = uint32(unsafe.Sizeof(s.icon))
	s.icon.Window = s.hwnd
	s.icon.ID = 1
	s.icon.Event = trayEvent
	var instance windows.Handle
	_ = windows.GetModuleHandleEx(0, nil, &instance)
	s.icon.Icon, _, _ = user.NewProc("LoadIconW").Call(uintptr(instance), 1)
	if s.icon.Icon == 0 {
		s.icon.Icon, _, _ = user.NewProc("LoadIconW").Call(0, 32512)
	}
	copyText(s.icon.Tip[:], title)
	s.addIcon()
	return s
}
func (s *desktopShell) addIcon() {
	s.icon.Flags = 1 | 2 | 4
	ok, _, _ := trayProc.Call(0, uintptr(unsafe.Pointer(&s.icon)))
	s.tray = ok != 0
}
func (s *desktopShell) notify(header, text string) {
	if !s.tray {
		return
	}
	n := s.icon
	n.Flags = 0x10
	n.InfoFlags = 1
	copyText(n.Title[:], header)
	copyText(n.Info[:], text)
	trayProc.Call(1, uintptr(unsafe.Pointer(&n)))
}
func (s *desktopShell) hide() {
	if !s.tray {
		showWindow.Call(s.hwnd, 6)
		return
	}
	showWindow.Call(s.hwnd, 0)
	if !s.hiddenOnce {
		s.notify("鲸屿会继续提醒你", "点击托盘图标可以重新打开窗口，右键选择「退出鲸屿」可完全关闭。")
		s.hiddenOnce = true
	}
}
func (s *desktopShell) action(cmd string) error {
	switch cmd {
	case "keys":
		return openResource("https://platform.deepseek.com/api_keys")
	case "folder":
		return openResource(filepath.Join(s.dir, "Workspace"))
	case "hide":
		s.view.Dispatch(s.hide)
	case "test-notification":
		s.view.Dispatch(func() {
			s.notify("鲸屿的提醒", "通知测试成功。保持鲸屿运行，到时间我会提醒你。")
		})
	case "speech":
		// Invoke Windows' built-in voice typing only on explicit microphone clicks.
		s.view.Dispatch(func() {
			active, _, _ := user.NewProc("GetForegroundWindow").Call()
			if active != s.hwnd {
				return
			}
			key := user.NewProc("keybd_event")
			key.Call(0x5b, 0, 0, 0)
			key.Call('H', 0, 0, 0)
			key.Call('H', 0, 2, 0)
			key.Call(0x5b, 0, 2, 0)
		})
	default:
		return errors.New("unsupported desktop action")
	}
	return nil
}
func (s *desktopShell) menu() {
	menu, _, _ := user.NewProc("CreatePopupMenu").Call()
	if menu == 0 {
		return
	}
	defer user.NewProc("DestroyMenu").Call(menu)
	add := user.NewProc("AppendMenuW")
	add.Call(menu, 0, 1, uintptr(unsafe.Pointer(wide("打开鲸屿"))))
	add.Call(menu, 0, 2, uintptr(unsafe.Pointer(wide("回到对话"))))
	add.Call(menu, 0, 3, uintptr(unsafe.Pointer(wide("我的日程"))))
	add.Call(menu, 0x800, 0, 0)
	add.Call(menu, 0, 4, uintptr(unsafe.Pointer(wide("退出鲸屿"))))
	var p struct{ X, Y int32 }
	user.NewProc("GetCursorPos").Call(uintptr(unsafe.Pointer(&p)))
	foreground.Call(s.hwnd)
	cmd, _, _ := user.NewProc("TrackPopupMenu").Call(menu, 0x100|0x2, uintptr(p.X), uintptr(p.Y), 0, s.hwnd, 0)
	switch cmd {
	case 1:
		restore(s.hwnd)
	case 2:
		restore(s.hwnd)
		s.view.Eval("window.dispatchEvent(new Event('xiaojing:focus'))")
	case 3:
		restore(s.hwnd)
		s.view.Eval("window.dispatchEvent(new Event('xiaojing:tasks'))")
	case 4:
		s.quitting = true
		s.view.Destroy()
	}
}
func (s *desktopShell) callback(hwnd, msg, wp, lp, id, ref uintptr) uintptr {
	switch msg {
	case 0x0018: // WM_SHOWWINDOW: WebView2 can remain visible to the DOM when hidden to tray.
		if wp == 0 {
			s.view.Eval("window.xiaojingHidden=true;window.dispatchEvent(new Event('xiaojing:visibility'))")
		} else {
			s.view.Eval("window.xiaojingHidden=false;window.dispatchEvent(new Event('xiaojing:visibility'))")
		}
	case wmClose:
		if !s.quitting && s.tray {
			s.hide()
			return 0
		}
		s.cleanup()
	case wmHotkey:
		if wp == hotkeyID {
			restore(hwnd)
			s.view.Eval("window.dispatchEvent(new Event('xiaojing:focus'))")
			return 0
		}
	case trayEvent:
		switch lp & 0xffff {
		case 0x202, 0x203:
			restore(hwnd)
		case 0x405:
			restore(hwnd)
			s.view.Eval("window.dispatchEvent(new Event('xiaojing:tasks'))")
		case 0x205:
			s.menu()
		}
		return 0
	default:
		if s.recreated != 0 && msg == s.recreated {
			s.addIcon()
		}
	}
	r, _, _ := controls.NewProc("DefSubclassProc").Call(hwnd, msg, wp, lp)
	return r
}
func (s *desktopShell) cleanup() {
	if s.hotkey {
		user.NewProc("UnregisterHotKey").Call(s.hwnd, hotkeyID)
		s.hotkey = false
	}
	if s.tray {
		trayProc.Call(2, uintptr(unsafe.Pointer(&s.icon)))
		s.tray = false
	}
	if s.cb != 0 {
		controls.NewProc("RemoveWindowSubclass").Call(s.hwnd, s.cb, 1)
		s.cb = 0
	}
}
