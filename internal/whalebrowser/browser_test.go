package whalebrowser

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"testing"
	"time"
)

type mockSite func(*http.Request) (*http.Response, error)

func (m mockSite) RoundTrip(r *http.Request) (*http.Response, error) { return m(r) }
func TestPublicGuard(t *testing.T) {
	for _, raw := range []string{"file:///etc/passwd", "localhost:8000", "https://example.local/", "https://127.0.0.1/", "http://[::1]", "chrome://version", "http://example.org:8000/", "https://example.org/?access_token=leak", "https://root@example.org/", "https://0x7f.1/", "https://a--3000--preview.chatgpt.site/"} {
		if _, err := Parse(raw); err == nil {
			t.Error(raw)
		}
	}
	for _, ip := range []string{"127.1.2.3", "10.31.2.3", "::1", "::ffff:192.168.1.1", "169.254.169.254", "100.64.0.1"} {
		if publicIP(netip.MustParseAddr(ip)) {
			t.Error(ip)
		}
	}
	if !publicIP(netip.MustParseAddr("1.1.1.1")) {
		t.Fatal("public IP rejected")
	}
}
func TestIsolatedChromium(t *testing.T) {
	if os.Getenv("XJ_CHROME_TEST") != "1" {
		t.Skip("set XJ_CHROME_TEST=1 to run real Chromium against a simulated origin")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Second)
	defer cancel()
	fixture := mockSite(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host != "fixture.example.com" || req.Method != "GET" || req.Header.Get("Cookie") != "" {
			return nil, errors.New("unexpected request")
		}
		body := `<!doctype html><meta charset=utf-8><title>演示站</title><main><h1>新品资料 2026</h1><a href="/new">产品详情</a> <a href="https://other.example.com/">跨域</a><a href="http://127.0.0.1/">内网</a><button>支付</button><button onclick="this.innerText='现在已展开'">展开</button><form method="get" action="/search?ignore=1"><input name="q" type="search"><input name="hidden" type="hidden" value="extra"></form><div style="height:1000px"></div><p>页底说明</p></main>`
		if req.URL.Path == "/search" && len(req.URL.Query()) == 1 && req.URL.Query().Get("q") == "站内价格" {
			body = `<!doctype html><meta charset=utf-8><title>搜索结果</title><h1>搜索结果 36 元</h1>`
		}
		if req.URL.Path == "/new" {
			body = `<!doctype html><meta charset=utf-8><title>详细资料</title><h1>价格 36 元</h1>`
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"text/html; charset=utf-8"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	if url := os.Getenv("XJ_PUBLIC_SMOKE"); url != "" {
		s, err := Launch(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		view, err := s.Do(ctx, Action{Op: "open", URL: url})
		if err != nil || view.Title == "" || len(view.Text) < 15 || len(view.Image) < 1000 {
			t.Fatal(view.Title, err)
		}
		t.Log("public test page", view.Title, len(view.Image))
		return
	}
	s, err := Launch(ctx, fixture)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	v, err := s.Do(ctx, Action{Op: "open", URL: "https://fixture.example.com/"})
	if err != nil || len(v.Links) != 2 || !strings.Contains(v.Text, "新品资料") || !bytes.HasPrefix(v.Image, []byte{0xff, 0xd8}) {
		t.Fatalf("%v, controls=%+v, title=%s, len=%d, text=%q", err, v.Links, v.Title, len(v.Image), v.Text)
	}
	if len(v.External) != 1 || v.Search == nil {
		t.Fatalf("offsite preview or search form not recognized %+v", v.External)
	}
	if _, err = s.Do(ctx, Action{Op: "click", Index: v.External[0].ID, Revision: v.ID}); !errors.Is(err, ErrStale) {
		t.Fatal("offsite unconfirmed click")
	}
	if _, err = s.Do(ctx, Action{Op: "search", Query: "test@test.com", Revision: v.ID}); err == nil {
		t.Fatal("private search allowed")
	}
	v, err = s.Do(ctx, Action{Op: "search", Query: "站内价格", Revision: v.ID})
	if err != nil || !strings.Contains(v.Text, "搜索结果 36 元") {
		t.Fatal(err, v.Text)
	}
	v, err = s.Do(ctx, Action{Op: "back", Revision: v.ID})
	if err != nil {
		t.Fatal("go back", err)
	}
	initial := v
	v, err = s.Do(ctx, Action{Op: "click", Index: v.Links[1].ID, Revision: v.ID})
	if err != nil || !strings.Contains(v.Text, "现在已展开") {
		t.Fatal(err, v.Text)
	}
	if _, err = s.Do(ctx, Action{Op: "click", Index: 1, Revision: initial.ID}); !errors.Is(err, ErrStale) {
		t.Fatal("stale action allowed")
	}
	v, err = s.Do(ctx, Action{Op: "click", Index: v.Links[0].ID, Revision: v.ID})
	if err != nil || !strings.Contains(v.Text, "36 元") || !v.Back {
		t.Fatal(err, v.Text)
	}
	v, err = s.Do(ctx, Action{Op: "back", Revision: v.ID})
	if err != nil || !v.Forward {
		t.Fatal(err, v.Text)
	}
	v, err = s.Do(ctx, Action{Op: "down", Revision: v.ID})
	if err != nil || !strings.Contains(v.Text, "页底说明") {
		t.Fatal(err, v.Text)
	}
	t.Log(fmt.Sprintf("%s 截图 %d 字节；安全控件 %d", initial.Title, len(initial.Image), len(initial.Links)))
}

func TestSearchTargets(t *testing.T) {
	for _, f := range []*Search{nil, {Name: "q", Action: "https://other.example.com/search"}, {Name: "q", Action: "https://example.com/checkout"}, {Name: "name", Action: "https://example.com/search"}, {Name: "q", Action: "http://example.com/search"}} {
		if _, err := searchTarget("https://example.com/", f, "hello"); err == nil {
			t.Fatal("unsafe search", f)
		}
	}
}
