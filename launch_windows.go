//go:build windows

package main

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unsafe"

	webview "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
	"golang.org/x/sys/windows"

	"xiaojing/internal/assistant"
)

const title = "鲸屿"
const runtimeURL = "https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/#download"

type dpapi struct{}

func protect(data []byte, seal bool) ([]byte, error) {
	if len(data) == 0 {
		return nil, errors.New("empty input")
	}
	in := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
	var out windows.DataBlob
	var err error
	if seal {
		err = windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	} else {
		err = windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	}
	runtime.KeepAlive(data)
	if err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
}
func (dpapi) Seal(data []byte) ([]byte, error) { return protect(data, true) }
func (dpapi) Open(data []byte) ([]byte, error) { return protect(data, false) }

func wide(s string) *uint16 {
	v, _ := windows.UTF16PtrFromString(strings.ReplaceAll(s, "\x00", ""))
	return v
}
func alert(msg string) { _, _ = windows.MessageBox(0, wide(msg), wide(title), 0x10) }
func openResource(path string) error {
	return windows.ShellExecute(0, wide("open"), wide(path), nil, nil, 1)
}

func launch() {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	// Use the bundled WebView2 loader if it is not in Windows' system directory.
	// Do not load DLLs from the directory where a download happened to land.
	if err := windows.SetDefaultDllDirectories(windows.LOAD_LIBRARY_SEARCH_SYSTEM32); err != nil {
		alert("请使用 Windows 10 或更高版本。")
		return
	}
	mutex, err := windows.CreateMutex(nil, false, wide("Local\\XiaoJingAssistant.v1"))
	if mutex != 0 {
		defer windows.CloseHandle(mutex)
	}
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		hwnd, _, _ := user.NewProc("FindWindowW").Call(uintptr(unsafe.Pointer(wide("webview"))), uintptr(unsafe.Pointer(wide(title))))
		if hwnd != 0 {
			restore(hwnd)
		} else {
			alert("鲸屿已在运行，请从系统托盘打开窗口。")
		}
		return
	}
	dir := os.Getenv("LOCALAPPDATA")
	if dir == "" {
		dir, err = os.UserConfigDir()
		if err != nil {
			alert("无法访问本机应用数据目录。")
			return
		}
	}
	dir = filepath.Join(dir, "XiaoJing")
	store, err := assistant.Open(dir)
	if err != nil {
		alert("无法打开本地记录。请检查目录权限，或确认鲸屿是否已经在运行。\n" + dir)
		return
	}
	defer store.Close()
	if version, err := webviewloader.GetInstalledVersion(); err != nil || version == "" {
		ans, _ := windows.MessageBox(0, wide("鲸屿需要 Microsoft Edge WebView2 运行时。是否打开微软官方下载页面？安装常青版运行时后重新打开鲸屿即可。"), wide(title), 0x24)
		if ans == 6 {
			_ = openResource(runtimeURL)
		}
		return
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		alert("无法启动本机服务，请检查本机网络设置。")
		return
	}
	defer listener.Close()
	sw, _, _ := user.NewProc("GetSystemMetrics").Call(0)
	sh, _, _ := user.NewProc("GetSystemMetrics").Call(1)
	dpi := uintptr(96)
	if proc := user.NewProc("GetDpiForSystem"); proc.Find() == nil {
		dpi, _, _ = proc.Call()
	}
	width := min(sw*93/100, 1320*dpi/96)
	height := min(sh*90/100, 900*dpi/96)
	view := webview.NewWithOptions(webview.WebViewOptions{
		AutoFocus: true, DataPath: filepath.Join(dir, "WebView2"),
		WindowOptions: webview.WindowOptions{Center: true, IconId: 1, Title: title, Width: uint(width), Height: uint(height)},
	})
	if view == nil {
		alert("未能启动 WebView2，请在系统设置中修复运行时。")
		return
	}
	defer view.Destroy()
	view.SetSize(420, 530, webview.HintMin)
	shell := newShell(view, dir)
	defer shell.cleanup()
	tok := assistant.Secret()
	host := listener.Addr().String()
	filesDir := filepath.Join(dir, "Workspace")
	_ = os.MkdirAll(filesDir, 0700)
	api, err := assistant.New(store, assets(), assistant.Options{Mode: "desktop", OpenHTTPS: openResource, Windows: runAccessibility, Token: tok, Host: host, Vault: dpapi{}, Hotkey: shell.hotkey, FilesRoot: filesDir, OpenFolder: openResource, Notify: func(title, msg string) { view.Dispatch(func() { shell.notify(title, msg) }) }, DesktopAction: shell.action})
	if err != nil {
		alert("无法读取应用配置。")
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	defer api.Browsers.Close()
	stopAgent := api.Agent.Start(ctx)
	defer stopAgent()
	server := newHTTPServer(api)
	go func() {
		if err := server.Serve(listener); err != nil && err != http.ErrServerClosed {
			alert("本机服务意外停止，请重新启动鲸屿。")
		}
	}()
	exited := make(chan struct{})
	go func() { defer close(exited); api.Link.Run(ctx) }()
	go assistant.WatchReminders(ctx, store, func(msg string) { view.Dispatch(func() { shell.notify("日程提醒", msg) }) })
	// The bearer is confined to this launch and this local origin. Nothing is
	// included in the URL sent over HTTP, and navigating away never injects it.
	view.Navigate("http://" + host + "/#desktop=" + tok)
	view.Run()
	cancel()
	_ = server.Close()
	select {
	case <-exited:
	case <-time.After(2 * time.Second):
	}
}
