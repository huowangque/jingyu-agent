// Package whalebrowser owns a separate, ephemeral Chromium profile. Neither the
// model nor the web UI can run JavaScript, give CDP commands, read cookies,
// name a profile on disk, or select arbitrary local files.
package whalebrowser

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/network"
	"github.com/chromedp/chromedp"
	"golang.org/x/net/idna"
)

var ErrPublic = errors.New("仅支持公开的 HTTP 或 HTTPS 网页，请检查域名和链接")
var domainPattern = regexp.MustCompile(`^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z][a-z0-9-]{1,62}$`)
var sensitiveURL = regexp.MustCompile(`(?i)(?:password|authorization|api[_-]?key|access[_-]?token|[?&](?:token|signature|secret|auth|code|key|jwt|session|sid)=|sk-[a-z0-9_-]{12,})`)
var reservedPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"), netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"), netip.MustParsePrefix("192.0.2.0/24"), netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"), netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001:db8::/32"), netip.MustParsePrefix("64:ff9b::/96"), netip.MustParsePrefix("2002::/16"),
}

func publicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() || ip.Zone() != "" {
		return false
	}
	for _, r := range reservedPrefixes {
		if r.Contains(ip) {
			return false
		}
	}
	return true
}
func Parse(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > 3200 || strings.ContainsAny(raw, "\\\r\n\t") {
		return nil, ErrPublic
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || u.Opaque != "" || sensitiveURL.MatchString(raw) {
		return nil, ErrPublic
	}
	decoded, _ := url.QueryUnescape(raw)
	if sensitiveURL.MatchString(decoded) {
		return nil, ErrPublic
	}
	if u.Port() != "" && !(u.Scheme == "https" && u.Port() == "443" || u.Scheme == "http" && u.Port() == "80") {
		return nil, ErrPublic
	}
	host, err := idna.Lookup.ToASCII(strings.ToLower(strings.TrimSuffix(u.Hostname(), ".")))
	if err != nil || !domainPattern.MatchString(host) || len(host) > 253 {
		return nil, ErrPublic
	}
	for _, suffix := range []string{".internal", ".local", ".localhost", ".lan", ".home", ".onion", ".localdomain", ".arpa", ".preview.chatgpt.site", "--preview.chatgpt.site"} {
		if strings.HasSuffix(host, suffix) {
			return nil, ErrPublic
		}
	}
	u.Host = host
	return u, nil
}

func direct(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, ErrPublic
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil || len(ips) == 0 {
		return nil, ErrPublic
	}
	for _, ip := range ips {
		if !publicIP(ip) {
			return nil, ErrPublic
		}
	}
	var d net.Dialer
	d.Timeout = 8 * time.Second
	for _, ip := range ips {
		c, err := d.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
		if err == nil {
			return c, nil
		}
	}
	return nil, errors.New("网页无法连接")
}

type guard struct {
	transport http.RoundTripper
	mu        sync.Mutex
	budget    int64
	count     int
	gate      chan struct{}
	mainHost  string
	failure   string
}

func newGuard(rt http.RoundTripper) *guard {
	if rt == nil {
		transport := http.DefaultTransport.(*http.Transport).Clone()
		original := transport.DialContext
		// Honor configured egress proxies. Direct requests resolve to a pinned
		// public IP, protecting the local assistant and host from DNS rebinding.
		proxies := map[string]bool{}
		for _, scheme := range []string{"http", "https"} {
			req, _ := http.NewRequest("GET", scheme+"://example.com/", nil)
			if proxy, _ := http.ProxyFromEnvironment(req); proxy != nil {
				port := proxy.Port()
				if port == "" {
					port = "80"
					if proxy.Scheme == "https" {
						port = "443"
					}
				}
				proxies[net.JoinHostPort(proxy.Hostname(), port)] = true
			}
		}
		transport.DialContext = func(ctx context.Context, n, a string) (net.Conn, error) {
			if proxies[a] {
				return original(ctx, n, a)
			}
			return direct(ctx, n, a)
		}
		transport.MaxConnsPerHost = 6
		transport.MaxIdleConns = 12
		transport.ResponseHeaderTimeout = 12 * time.Second
		rt = transport
	}
	return &guard{transport: rt, gate: make(chan struct{}, 10)}
}
func (g *guard) begin(host string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.mainHost = host
	g.budget = 32 << 20
	g.count = 0
	g.failure = ""
}
func sameSite(a, b string) bool {
	return a != "" && strings.TrimPrefix(a, "www.") == strings.TrimPrefix(b, "www.")
}
func (g *guard) allow(u *url.URL, document bool) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if document && !sameSite(u.Hostname(), g.mainHost) {
		g.failure = "网站跳转到了其他域名，请直接输入目标网址"
		return false
	}
	g.count++
	return g.budget > 0 && g.count <= 160
}
func (g *guard) note(s string) {
	g.mu.Lock()
	g.failure = s
	g.mu.Unlock()
}
func (g *guard) reason() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.failure
}
func (g *guard) read(ctx context.Context, u *url.URL, accept string) (int, []*fetch.HeaderEntry, []byte, error) {
	select {
	case <-ctx.Done():
		return 0, nil, nil, ctx.Err()
	case g.gate <- struct{}{}:
	}
	defer func() { <-g.gate }()
	ctx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if err != nil {
		return 0, nil, nil, err
	}
	req.Header.Set("Accept", accept)
	req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.6")
	req.Header.Set("User-Agent", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36 XiaoJing/1.0")
	res, err := g.transport.RoundTrip(req)
	if err != nil {
		return 0, nil, nil, err
	}
	defer res.Body.Close()
	// The isolated viewer never forwards stored session cookies, bearer
	// credentials, referers, form bodies, local files, or download requests.
	if strings.Contains(strings.ToLower(res.Header.Get("Content-Disposition")), "attachment") {
		return 0, nil, nil, ErrPublic
	}
	headers := []*fetch.HeaderEntry{{Name: "Cache-Control", Value: "no-store"}}
	for _, name := range []string{"Content-Type", "Content-Language", "Location", "Access-Control-Allow-Origin", "Cross-Origin-Resource-Policy", "Content-Security-Policy", "X-Content-Type-Options"} {
		for _, h := range res.Header.Values(name) {
			headers = append(headers, &fetch.HeaderEntry{Name: name, Value: h})
		}
	}
	payload, err := io.ReadAll(io.LimitReader(res.Body, (5<<20)+1))
	if err != nil || len(payload) > 5<<20 {
		return 0, nil, nil, errors.New("资源太大")
	}
	g.mu.Lock()
	g.budget -= int64(len(payload))
	ok := g.budget >= 0
	g.mu.Unlock()
	if !ok {
		return 0, nil, nil, errors.New("超过网页资源上限")
	}
	return res.StatusCode, headers, payload, nil
}

func (g *guard) serve(ctx context.Context, event *fetch.EventRequestPaused) {
	req := event.Request
	document := event.ResourceType == network.ResourceTypeDocument
	deny := func() {
		_, _ = chromedp.Call(ctx, fetch.FailRequest, fetch.FailRequestParams{RequestID: event.RequestID, ErrorReason: network.ErrorReasonBlockedByClient})
	}
	if req == nil || req.Method != "GET" {
		deny()
		return
	}
	u, err := Parse(req.URL)
	if err != nil || !g.allow(u, document) {
		deny()
		return
	}
	accept := "*/*"
	if document {
		accept = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5"
	}
	code, headers, content, err := g.read(ctx, u, accept)
	if err != nil {
		if document {
			g.note("网页加载失败，请检查网络、域名或站点访问限制")
		}
		deny()
		return
	}
	if document && code >= 400 {
		g.note("网站拒绝访问或页面不存在，请换一个公开页面")
	}
	_, _ = chromedp.Call(ctx, fetch.FulfillRequest, fetch.FulfillRequestParams{RequestID: event.RequestID, ResponseCode: int64(code), ResponseHeaders: headers, Body: content})
}

// PublicTransport returns a transport for a separate provider client with
// the same direct-IP checks as the browser. Callers still pin origins and
// credentials and must reject redirects and unapproved protocols.
func PublicTransport() http.RoundTripper { return newGuard(nil).transport }
