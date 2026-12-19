package assistant

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	wb "xiaojing/internal/whalebrowser"
)

type handoffSite struct{}

func (handoffSite) RoundTrip(r *http.Request) (*http.Response, error) {
	page := `<!DOCTYPE html><meta charset=utf-8><title>接管演示</title><main><h1>首页结论</h1><div style="height:790px"></div><p>第二屏的资料</p><div style="height:620px"></div><p>尾页证据</p></main>`
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html; charset=utf-8"}}, Body: io.NopCloser(strings.NewReader(page))}, nil
}
func TestBrowserControlBoundaries(t *testing.T) {
	e := appFor(t).Agent
	w := sampleWork("browse")
	w.Access = Grants{Browser: true}
	w.StartURL = "https://example.com/"
	j, err := e.queue(w, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.userBrowser(t.Context(), j.ID, wb.Action{Op: "down"}); !errors.Is(err, errNotHeld) {
		t.Fatal(err)
	}
	for _, action := range []string{"takeover", "resume-browser", "takeover", "stop"} {
		if _, err = e.command(Command{Action: action, ID: j.ID}, ""); err != nil {
			t.Fatal(action, err)
		}
	}
	if _, err = e.command(Command{Action: "resume-browser", ID: j.ID}, ""); !errors.Is(err, errNotHeld) {
		t.Fatal(err)
	}
	n := -1
	if _, err = e.command(Command{Action: "start", Panel: &n, Work: w, Revision: "stale"}, ""); err == nil {
		t.Fatal("invalid tab")
	}
}
func TestChromeTakeoverAndResume(t *testing.T) {
	if os.Getenv("XJ_CHROME_TEST") != "1" {
		t.Skip("XJ_CHROME_TEST=1 runs Chromium")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	a := appFor(t)
	e := a.Agent
	a.Browsers.transport = handoffSite{}
	defer a.Browsers.Close()
	tab := 1
	orig, err := a.Browsers.get(panelKey("", tab), true)
	if err != nil {
		t.Fatal(err)
	}
	w := sampleWork("browse")
	w.Access = Grants{Browser: true}
	w.StartURL = "https://fixture.example.com/"
	v, err := orig.Do(ctx, wb.Action{Op: "open", URL: w.StartURL})
	if err != nil {
		t.Fatal(err)
	}
	cmd := Command{Action: "start", Work: w, Panel: &tab, Revision: "stale"}
	if _, err = e.command(cmd, ""); !errors.Is(err, wb.ErrStale) {
		t.Fatal(err)
	}
	cmd.Revision = v.ID
	value, err := e.command(cmd, "")
	if err != nil {
		t.Fatal(err)
	}
	id := value.(*Job).ID
	if s, _ := a.Browsers.get(id, false); s != orig {
		t.Fatal("handover replaced the tab")
	}
	if _, err = a.Browsers.get(panelKey("", tab), false); err == nil {
		t.Fatal("tab has two owners")
	}
	stream, detach, err := orig.Watch()
	if err != nil {
		t.Fatal(err)
	}
	defer detach()
	select {
	case frame := <-stream:
		if len(frame.Image) < 100 || frame.Revision != v.ID {
			t.Fatal("invalid display")
		}
	case <-ctx.Done():
		t.Fatal("missing first frame")
	}
	done := make(chan bool, 1)
	go func() { done <- e.executeNext(ctx) }()
	for {
		snap, err := e.load(id)
		if err != nil {
			t.Fatal(err)
		}
		if snap.BrowserSteps >= 1 && snap.Status == "running" {
			break
		}
		if snap.Status != "running" && snap.Status != "queued" {
			t.Fatal(snap.Status, snap.Error)
		}
		select {
		case <-ctx.Done():
			t.Fatal("timeout waiting for running job")
		case <-time.After(20 * time.Millisecond):
		}
	}
	if _, err = e.command(Command{Action: "takeover", ID: id}, ""); err != nil {
		t.Fatal(err)
	}
	<-done
	j, _ := e.load(id)
	if j.Status != "waiting" || !j.HandOff || j.Page == nil {
		t.Fatal("takeover lost page", j.Status, j.Error)
	}
	next, err := e.userBrowser(ctx, id, wb.Action{Op: "down", Revision: j.Page.ID})
	if err != nil || next.Progress <= j.Page.Progress {
		t.Fatal(err, next.Progress, j.Page.Progress)
	}
	if _, err = e.command(Command{Action: "resume-browser", ID: id, Revision: j.Page.ID}, ""); !errors.Is(err, wb.ErrStale) {
		t.Fatal("stale resume", err)
	}
	if _, err = e.command(Command{Action: "resume-browser", ID: id, Revision: next.ID}, ""); err != nil {
		t.Fatal(err)
	}
	if _, err = e.userBrowser(ctx, id, wb.Action{Op: "down", Revision: next.ID}); !errors.Is(err, errNotHeld) {
		t.Fatal("late input", err)
	}
	detach()
	if orig.Visible() {
		t.Fatal("renderer did not detach")
	}
	e.executeNext(ctx)
	j, _ = e.load(id)
	if j.Status != "done" || !strings.Contains(j.Result, "首页结论") || !strings.Contains(j.Result, "尾页证据") || !strings.Contains(j.Result, "第二屏的资料") {
		t.Fatal(j.Status, j.Error, j.Result)
	}
	if s, _ := a.Browsers.get(panelKey("", tab), false); s != orig {
		t.Fatal("completed job did not return the original tab")
	}
}

func TestChallengePageIsNotEvidence(t *testing.T) {
	for _, v := range []wb.View{
		{Title: "百度安全验证"}, {Title: "安全验证码-独立验证"}, {Title: "Just a moment..."}, {Title: "验证", Text: "请拖动滑块进行验证"},
		{Title: "站点", Text: "Please verify you are human to proceed."},
	} {
		if !blockedPage(v) {
			t.Fatal("verification was treated as content", v.Title)
		}
	}
	for _, v := range []wb.View{
		{Title: "安全验证如何保护你的账号", Text: "验证码原理"}, {Title: "研究 CAPTCHA 及其替代品"},
		{Title: "DeepSeek API 文档", Text: "登录后可用"}, {Title: "登录帮助", Text: "如何重置密码？"},
	} {
		if blockedPage(v) {
			t.Fatal("article treated as challenge", v.Title)
		}
	}
}
func TestChromeWorkspaceTabs(t *testing.T) {
	if os.Getenv("XJ_CHROME_TEST") != "1" {
		t.Skip("XJ_CHROME_TEST=1 runs Chromium")
	}
	a := companyFixture(t)
	defer a.Browsers.Close()
	a.Browsers.transport = handoffSite{}
	tab := 0
	s, err := a.Browsers.get(panelKey(foxID, tab), true)
	if err != nil {
		t.Fatal(err)
	}
	w := sampleWork("browse")
	w.Access = Grants{Browser: true}
	w.StartURL = "https://fixture.example.com/"
	v, err := s.Do(t.Context(), wb.Action{Op: "open", URL: w.StartURL})
	if err != nil {
		t.Fatal(err)
	}
	for _, scope := range []string{"", bearID} {
		if _, err := a.Agent.command(Command{Action: "start", Scope: scope, Work: w, Panel: &tab, Revision: v.ID}, ""); err == nil {
			t.Fatal("stole another member's tab")
		}
		result := httptest.NewRecorder()
		a.controlPanel(result, httptest.NewRequest("POST", "/api/browser", nil), scope, wb.Action{Op: "status", Tab: tab})
		if result.Code != 200 || !strings.Contains(result.Body.String(), `"tabs":[]`) || strings.Contains(result.Body.String(), v.URL) {
			t.Fatal("leaked tab status")
		}
		stream := httptest.NewRecorder()
		a.Browsers.live(stream, httptest.NewRequest("POST", "/api/agent/command", nil), Command{Action: "browser-live", Scope: scope, Panel: &tab})
		if stream.Code != 204 {
			t.Fatal("leaked live stream")
		}
	}
	value, err := a.Agent.command(Command{Action: "start", Scope: foxID, Work: w, Panel: &tab, Revision: v.ID}, "")
	if err != nil {
		t.Fatal(err)
	}
	a.Agent.executeNext(t.Context())
	j, err := a.Agent.load(value.(*Job).ID)
	if err != nil || j.Status != "done" || j.Scope != foxID {
		t.Fatal("did not finish for owner")
	}
	if back, err := a.Browsers.get(panelKey(foxID, tab), false); err != nil || back != s {
		t.Fatal("did not return tab")
	}
	if _, err = a.Browsers.get(panelKey("", tab), false); err == nil {
		t.Fatal("tab returned to default member")
	}
}
