package assistant

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func TestWindowsControlOnlyObservedTargets(t *testing.T) {
	ctx := t.Context()
	win := Window{ID: "23-81273", Title: "微信", Group: "wechat", Process: "Weixin"}
	handled := []LocalAction{}
	a := appFor(t)
	c := &a.Windows
	if _, err := c.command(ctx, desktopCmd{Action: "list"}); err == nil {
		t.Fatal("Linux must never access a desktop")
	}
	c.bridge = func(ctx context.Context, op LocalAction) (AppView, error) {
		switch op.Action {
		case "list":
			return AppView{Windows: []Window{win}}, nil
		case "read":
			return AppView{Window: win, Controls: []WindowControl{
				{ID: "aa", Kind: "send", Label: "发送"}, {ID: "bb", Kind: "fill", Label: "正文"}, {ID: "cc", Kind: "press", Label: "转账"},
				{ID: "dd", Kind: "press", Label: "下一页"}, {ID: "ee", Kind: "shell", Label: "拒绝"},
			}}, nil
		default:
			handled = append(handled, op)
			return AppView{Notice: "已处理"}, nil
		}
	}
	run := func(cmd desktopCmd) any {
		v, err := c.command(ctx, cmd)
		if err != nil {
			t.Fatal(cmd, err)
		}
		return v
	}
	deny := func(cmd desktopCmd) {
		if _, err := c.command(ctx, cmd); err == nil {
			t.Fatal("allowed", cmd.Action, cmd.Control)
		}
	}
	deny(desktopCmd{Action: "read", Window: win.ID})
	run(desktopCmd{Action: "list"})
	deny(desktopCmd{Action: "read", Window: "other"})
	read := func() AppView { return run(desktopCmd{Action: "read", Window: win.ID}).(AppView) }
	v := read()
	command := desktopCmd{Action: "prepare", Revision: v.Revision, Control: "aa", Value: "我收到了"}
	deny(command)
	command.Target = "张三"
	for _, id := range []string{"cc", "ee", "ff"} {
		bad := command
		bad.Control = id
		deny(bad)
	}
	first := run(command).(appPermit)
	run(desktopCmd{Action: "prepare", Revision: v.Revision, Control: "dd"})
	deny(desktopCmd{Action: "apply", Ticket: first.Ticket})
	deny(desktopCmd{Action: "prepare", Revision: v.Revision, Control: "bb", Value: "我的验证码 123456"})
	renewed := read()
	deny(command)
	command.Revision = renewed.Revision
	fresh := run(command).(appPermit)
	if len(handled) > 0 {
		t.Fatal("preview had side effects")
	}
	apply := desktopCmd{Action: "apply", Ticket: fresh.Ticket, Value: "替换草稿", Target: "其他人"}
	post := func(header bool) int {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/api/windows", bytes.NewReader(jsonify(apply)))
		if header {
			r.Header.Set("X-Xiaojing-Action", "apply-control")
		}
		a.windowsEndpoint(w, r)
		return w.Code
	}
	if post(false) != 403 || len(handled) != 0 {
		t.Fatal("no explicit confirmation")
	}
	var wg sync.WaitGroup
	for range 6 {
		wg.Go(func() { post(true) })
	}
	wg.Wait()
	if len(handled) != 1 || handled[0].Target != "张三" || handled[0].Value != command.Value || handled[0].Action != "send" {
		t.Fatalf("replay or mutation %#v", handled)
	}
	deny(apply)
	command.Revision = read().Revision
	p := run(command).(appPermit)
	c.permit.Expires = instant() - 1
	deny(desktopCmd{Action: "apply", Ticket: p.Ticket})
	p = run(command).(appPermit)
	run(desktopCmd{Action: "release"})
	deny(desktopCmd{Action: "apply", Ticket: p.Ticket})
	deny(command)
	run(desktopCmd{Action: "list"})
	win.Title = "不同的会话"
	deny(desktopCmd{Action: "read", Window: win.ID})
}
