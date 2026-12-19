//go:build windows

package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
	"xiaojing/internal/assistant"
)

//go:embed build/desktop.ps1
var desktopReader string

// The script is fixed at build time. All values, even window titles and
// message contents, travel as JSON on stdin, never as executable arguments.
func runAccessibility(ctx context.Context, command assistant.LocalAction) (assistant.AppView, error) {
	var result struct {
		assistant.AppView
		Error string `json:"error"`
	}
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return result.AppView, errors.New("找不到 Windows 系统目录")
	}
	exe := filepath.Join(dir, "WindowsPowerShell", "v1.0", "powershell.exe")
	input, err := json.Marshal(command)
	if err != nil {
		return result.AppView, err
	}
	proc := exec.CommandContext(ctx, exe, "-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command", desktopReader)
	proc.Dir = dir
	proc.Stdin = bytes.NewReader(input)
	proc.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	output, err := proc.Output()
	if ctx.Err() != nil {
		return result.AppView, errors.New("本机窗口响应超时。请检查应用是否正在运行，不要重复发送")
	}
	if err != nil || len(output) > 1<<20 || json.Unmarshal(bytes.TrimPrefix(output, []byte("\xef\xbb\xbf")), &result) != nil {
		return assistant.AppView{}, errors.New("无法连接 Windows 辅助功能，请检查系统策略，或改用粘贴文字")
	}
	if result.Error != "" {
		return assistant.AppView{}, errors.New(result.Error)
	}
	for i := range result.Controls {
		label := &result.Controls[i].Label
		*label = strings.TrimSpace(*label)
	}
	return result.AppView, nil
}
