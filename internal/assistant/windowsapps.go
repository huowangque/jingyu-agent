package assistant

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Only explicit, short-lived observations from the local Windows client can
// produce actions. There is no remote shell, raw keyboard, or command API.
type Window struct {
	ID      string `json:"id"`
	Process string `json:"process"`
	Title   string `json:"title"`
	Group   string `json:"group"`
}
type WindowControl struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Label string `json:"label"`
}
type AppView struct {
	Windows  []Window        `json:"windows,omitempty"`
	Window   Window          `json:"window"`
	Text     string          `json:"text"`
	Controls []WindowControl `json:"controls"`
	Revision string          `json:"revision,omitempty"`
	Notice   string          `json:"notice,omitempty"`
}
type LocalAction struct {
	Action  string        `json:"action"`
	Window  Window        `json:"window"`
	Control WindowControl `json:"control"`
	Value   string        `json:"value"`
	Target  string        `json:"target"`
}
type AppBridge func(context.Context, LocalAction) (AppView, error)
type desktopCmd struct {
	Action   string `json:"action"`
	Window   string `json:"window"`
	Revision string `json:"revision"`
	Control  string `json:"control"`
	Value    string `json:"value"`
	Target   string `json:"target"`
	Ticket   string `json:"ticket"`
}
type appPermit struct {
	Action  LocalAction `json:"action"`
	Expires int64       `json:"expires"`
	Ticket  string      `json:"ticket"`
}
type appControl struct {
	mu      sync.Mutex
	bridge  AppBridge
	windows map[string]Window
	session AppView
	expires int64
	permit  appPermit
}

var navControl = regexp.MustCompile(`(?i)^(上一页|下一页|下一条|上一条|查看详情|展开|展开全文|全部展开|收起|上一张|下一张|更多|返回|加载更多|刷新|搜索|查找|next|previous|more|search|expand|back|refresh)$`)

func (c *appControl) command(ctx context.Context, cmd desktopCmd) (any, error) {
	if c.bridge == nil {
		return nil, errors.New("请在 Windows 客户端操作本机窗口")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	switch cmd.Action {
	case "list":
		c.windows = nil
		c.session = AppView{}
		c.expires = 0
		c.permit = appPermit{}
		result, err := c.bridge(ctx, LocalAction{Action: "list"})
		if err != nil {
			return nil, err
		}
		c.windows = map[string]Window{}
		for _, w := range result.Windows {
			c.windows[w.ID] = w
		}
		c.session = AppView{}
		c.permit = appPermit{}
		return result, nil
	case "release":
		c.session = AppView{}
		c.windows = nil
		c.permit = appPermit{}
		c.expires = 0
		return true, nil
	case "read", "focus", "ocr":
		c.permit = appPermit{}
		if cmd.Action != "focus" {
			c.session = AppView{}
			c.expires = 0
		}
		window, ok := c.windows[cmd.Window]
		if !ok {
			return nil, errors.New("请重新选择窗口")
		}
		result, err := c.bridge(ctx, LocalAction{Action: cmd.Action, Window: window})
		if err != nil {
			return nil, err
		}
		if cmd.Action == "focus" {
			return true, nil
		}
		if result.Window.ID != window.ID || result.Window.Group != window.Group || result.Window.Title != window.Title || !strings.EqualFold(result.Window.Process, window.Process) {
			return nil, ErrStale
		}
		result.Revision = Secret()
		c.session = result
		c.expires = time.Now().Add(5 * time.Minute).UnixMilli()
		c.permit = appPermit{}
		return result, nil
	case "prepare":
		c.permit = appPermit{}
		if c.expires <= instant() || cmd.Revision == "" || cmd.Revision != c.session.Revision {
			return nil, errors.New("窗口快照过期，请重新读取")
		}
		for _, button := range c.session.Controls {
			if button.ID != cmd.Control || cmd.Control == "" {
				continue
			}
			action := LocalAction{Window: c.session.Window, Action: button.Kind, Control: button}
			switch button.Kind {
			case "fill", "send":
				if action.Window.Group != "wechat" && action.Window.Group != "qq" && action.Window.Group != "editor" {
					return nil, ErrEdit
				}
				action.Value = strings.TrimSpace(cmd.Value)
				if action.Value == "" || utf8.RuneCountInString(action.Value) > 4000 || sensitive.MatchString(action.Value) || strings.ContainsRune(action.Value, 0) {
					return nil, errors.New("请输入 1 到 4,000 字且不含敏感凭据的正文")
				}
				if button.Kind == "send" {
					if action.Window.Group != "wechat" && action.Window.Group != "qq" {
						return nil, ErrEdit
					}
					action.Target = strings.TrimSpace(cmd.Target)
					if action.Target == "" || len(action.Target) > 240 || strings.ContainsAny(action.Target, "\r\n") {
						return nil, errors.New("请填写当前会话顶部的完整名称")
					}
				}
			case "press":
				if !navControl.MatchString(button.Label) {
					return nil, ErrEdit
				}
			default:
				return nil, ErrEdit
			}
			c.permit = appPermit{Action: action, Ticket: Secret(), Expires: time.Now().Add(90 * time.Second).UnixMilli()}
			return c.permit, nil
		}
		return nil, ErrEdit
	case "apply":
		if cmd.Ticket == "" || c.permit.Ticket != cmd.Ticket || c.permit.Expires <= instant() || c.expires <= instant() {
			return nil, errors.New("该确认已失效，请重新读取窗口")
		}
		action := c.permit.Action
		c.permit = appPermit{}
		c.session = AppView{}
		c.expires = 0
		return c.bridge(ctx, action)
	}
	return nil, ErrEdit
}
func (a *API) windowsEndpoint(w http.ResponseWriter, r *http.Request) {
	var cmd desktopCmd
	if !read(w, r, 1<<16, &cmd) {
		return
	}
	if cmd.Action == "apply" && r.Header.Get("X-Xiaojing-Action") != "apply-control" {
		problem(w, 403, "本机操作需要逐次确认")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 22*time.Second)
	defer cancel()
	result, err := a.Windows.command(ctx, cmd)
	if err != nil {
		problem(w, 400, err.Error())
		return
	}
	send(w, 200, result)
}
