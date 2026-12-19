package agentmcp

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	wb "xiaojing/internal/whalebrowser"
)

type Tool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	Input       json.RawMessage `json:"inputSchema"`
	Read        bool            `json:"read"`
	Digest      string          `json:"digest"`
}
type Call struct {
	Name   string          `json:"name"`
	Args   json.RawMessage `json:"args"`
	Digest string          `json:"digest"`
}
type Discovery struct {
	Server   string `json:"server"`
	Protocol string `json:"protocol"`
	Tools    []Tool `json:"tools"`
}
type Adapter struct {
	Executable string            `json:"executable"`
	Args       []string          `json:"args"`
	Env        map[string]string `json:"env"`
	Directory  string            `json:"directory,omitempty"`
}
type Client struct {
	transport http.RoundTripper
	adapters  map[string]Adapter
}

func New() *Client { return &Client{transport: wb.PublicTransport()} }

// Only an explicitly configured host manifest may select executables. No
// request from the app, directory, model or server can provide a command,
// flags, environment, working directory or installation instruction.
func (c *Client) LoadAdapters(path string) error {
	if path == "" {
		return nil
	}
	bad := errors.New("请检查本机 MCP 程序清单格式、绝对路径和文件权限")
	if !filepath.IsAbs(path) {
		return bad
	}
	f, err := os.Open(path)
	if err != nil {
		return bad
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 256<<10 || runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		return bad
	}
	var adapters map[string]Adapter
	decoder := json.NewDecoder(f)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&adapters) != nil || decoder.Decode(new(any)) != io.EOF {
		return bad
	}
	for id, a := range adapters {
		s, ok := Lookup(id)
		if !ok || s.Transport == "guide" || !filepath.IsAbs(a.Executable) || (a.Directory != "" && !filepath.IsAbs(a.Directory)) {
			return bad
		}
		st, err := os.Stat(a.Executable)
		if err != nil || !st.Mode().IsRegular() {
			return bad
		}
		if runtime.GOOS == "windows" && !strings.EqualFold(filepath.Ext(a.Executable), ".exe") {
			return bad
		}
	}
	c.adapters = adapters
	return nil
}
func (c *Client) LocalIDs() []string {
	out := make([]string, 0, len(c.adapters))
	for id := range c.adapters {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}
func (c *Client) local(ctx context.Context, t *Target) (mcp.Transport, error) {
	adapter, ok := c.adapters[t.ID]
	if !ok {
		return nil, errors.New("当前主机还未安装并登记这个本地 MCP 程序")
	}
	cmd := exec.CommandContext(ctx, adapter.Executable, adapter.Args...)
	cmd.Env = []string{}
	for _, name := range []string{"PATH", "SystemRoot", "LANG", "LC_ALL", "TMPDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA"} {
		if val, ok := os.LookupEnv(name); ok {
			cmd.Env = append(cmd.Env, name+"="+val)
		}
	}
	for name, val := range adapter.Env {
		cmd.Env = append(cmd.Env, name+"="+val)
		if len(val) > 3 {
			t.Secrets = append(t.Secrets, val)
		}
	}
	cmd.Dir = adapter.Directory
	cmd.Stderr = io.Discard
	return &mcp.CommandTransport{Command: cmd, TerminateDuration: 2 * time.Second, MaxLineLength: 2 << 20}, nil
}

type pinnedTransport struct {
	target Target
	inner  http.RoundTripper
	status atomic.Int32
}
type capped struct {
	io.Reader
	io.Closer
}

func (p *pinnedTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	// The legacy SSE handshake provides a messages endpoint. Do not allow it
	// to direct credentials to a different host (or the local control plane).
	if r.URL.Scheme != "https" || r.URL.Host != p.target.Host || r.URL.User != nil || r.Host != "" && r.Host != p.target.Host ||
		(r.Method != "GET" && r.Method != "POST" && r.Method != "DELETE") {
		return nil, errors.New("unexpected MCP destination")
	}
	req := r.Clone(r.Context())
	req.Header.Del("Cookie")
	req.Header.Del("Referer")
	for k, vs := range p.target.Headers {
		for _, v := range vs {
			req.Header.Set(k, v)
		}
	}
	res, err := p.inner.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 300 {
		p.status.Store(int32(res.StatusCode))
	}
	res.Body = capped{io.LimitReader(res.Body, 4<<20), res.Body}
	return res, nil
}
func (p *pinnedTransport) problem(ctx context.Context) error {
	if errors.Is(ctx.Err(), context.Canceled) {
		return context.Canceled
	}
	if ctx.Err() != nil {
		return errors.New("MCP 连接超时，请检查服务状态")
	}
	switch p.status.Load() {
	case 401, 403:
		return errors.New("服务未授权，请到官方控制台核对凭据、有效期和账号权限")
	case 400, 404, 405:
		return errors.New("服务不接受该地址或协议，请核对官方 MCP 配置")
	case 522, 502, 503, 504:
		return errors.New("暂时无法连通厂商的 MCP 服务，请稍后重试")
	case 429:
		return errors.New("接口访问过于频繁或额度不足，请稍后再试")
	}
	return errors.New("没能建立 MCP 连接或读取工具，请检查网络、厂商配置和账号权限")
}
func (t Target) redact(text string) string {
	if t.Address != "" {
		text = strings.ReplaceAll(text, t.Address, "[已隐藏服务地址]")
	}
	for _, v := range t.Secrets {
		if v != "" {
			text = strings.ReplaceAll(text, v, "[已隐藏]")
			text = strings.ReplaceAll(text, url.QueryEscape(v), "[已隐藏]")
		}
	}
	return text
}

var validName = regexp.MustCompile(`^[a-zA-Z0-9_.:/-]{1,128}$`)
var readVerb = regexp.MustCompile(`(?i)(^|[_:./-])(list|find|read|get|estimate|query|check|search|fetch|lookup|preview|directions?|price|weather|geocode|regeocode|suggest|route|distance|nearby)([_:./-]|$)`)
var writes = regexp.MustCompile(`(?i)(create|checkout|pay|change|cancel|submit|send|delete|publish|deliver|update|remove|transfer|write|upload|execute|purchase|reply|post|push|subscribe|unlock|refund|insert|approve|apply|reserve|notify|book|confirm|modify|place_order|call_car|add_|restart|install|bash|shell|script|run_)`)

func clip(text string, n int) string {
	if x := []rune(text); len(x) > n {
		return string(x[:n]) + "…"
	}
	return text
}
func (t Target) describe(def *mcp.Tool) (Tool, error) {
	if def == nil || !validName.MatchString(def.Name) || t.redact(def.Name) != def.Name {
		return Tool{}, errors.New("工具名称不符合要求")
	}
	data, err := json.Marshal(def.InputSchema)
	if err != nil || len(data) > 64<<10 || len(data) < 2 || data[0] != '{' || t.redact(string(data)) != string(data) {
		return Tool{}, errors.New("工具参数格式异常")
	}
	a := def.Annotations
	readonly := a != nil && a.ReadOnlyHint && (a.DestructiveHint == nil || !*a.DestructiveHint) && readVerb.MatchString(def.Name) && !writes.MatchString(def.Name)
	fingerprint, _ := json.Marshal([]any{def.Name, def.InputSchema, def.Description, def.Annotations})
	sum := sha256.Sum256(fingerprint)
	return Tool{Name: def.Name, Description: clip(t.redact(strings.Join(strings.Fields(def.Description), " ")), 580), Input: data, Read: readonly, Digest: hex.EncodeToString(sum[:])}, nil
}

var privateArg = regexp.MustCompile(`(?i)(bearer\s+[a-z0-9._-]{8,}|sk-[a-z0-9_-]{12,}|"(access_token|password|authorization|api_?key|private_?key|cookie|webhook|secret)"\s*:|/open-apis/bot/v2/hook/|/cgi-bin/webhook/send)`)

// The same parameters must be shown to the owner and delivered to a tool.
// Reject ambiguous duplicate fields, excessively deep payloads, and numbers
// which cannot survive a JavaScript approval round-trip.
func unambiguousParams(raw []byte) bool {
	if !json.Valid(raw) {
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var walk func(int) bool
	walk = func(depth int) bool {
		if depth > 24 {
			return false
		}
		token, err := dec.Token()
		if err != nil {
			return false
		}
		switch val := token.(type) {
		case json.Number:
			n, err := val.Float64()
			return err == nil && math.Abs(n) <= 9007199254740991
		case json.Delim:
			switch val {
			case '{':
				seen := map[string]struct{}{}
				for dec.More() {
					field, err := dec.Token()
					key, ok := field.(string)
					if err != nil || !ok || key == "__proto__" || key == "prototype" || key == "constructor" {
						return false
					}
					if _, dup := seen[key]; dup {
						return false
					}
					seen[key] = struct{}{}
					if !walk(depth + 1) {
						return false
					}
				}
			case '[':
				for dec.More() {
					if !walk(depth + 1) {
						return false
					}
				}
			default:
				return false
			}
			_, err := dec.Token()
			return err == nil
		}
		return true
	}
	return walk(0)
}

func (tool Tool) Validate(raw json.RawMessage) error {
	errFormat := errors.New("请按工具要求填写参数，检查必填项、类型和允许的取值")
	if len(raw) > 24<<10 || len(raw) == 0 || !unambiguousParams(raw) {
		return errFormat
	}
	if privateArg.Match(raw) {
		return errors.New("请勿在工具参数中填写接入凭据或密码")
	}
	var params map[string]any
	if json.Unmarshal(raw, &params) != nil || params == nil {
		return errFormat
	}
	normalized, err := json.Marshal(params)
	if err != nil {
		return errFormat
	}
	if privateArg.Match(normalized) {
		return errors.New("请勿在工具参数中填写接入凭据或密码")
	}
	var schema jsonschema.Schema
	if json.Unmarshal(tool.Input, &schema) != nil {
		return errFormat
	}
	// No network loader: schemas cannot ask us to dereference remote URLs.
	resolved, err := schema.Resolve(nil)
	if err != nil || resolved.Validate(params) != nil {
		return errFormat
	}
	return nil
}
func (c *Client) connect(ctx context.Context, t *Target) (*mcp.ClientSession, *pinnedTransport, error) {
	rt := &pinnedTransport{target: *t, inner: c.transport}
	hc := &http.Client{Timeout: 24 * time.Second, Transport: rt, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var transport mcp.Transport
	switch t.Transport {
	case "http":
		transport = &mcp.StreamableClientTransport{Endpoint: t.Address, HTTPClient: hc, MaxRetries: -1, DisableStandaloneSSE: true, MaxEventSize: 2 << 20}
	case "sse":
		transport = &mcp.SSEClientTransport{Endpoint: t.Address, HTTPClient: hc, MaxEventSize: 2 << 20}
	case "stdio":
		local, err := c.local(ctx, t)
		if err != nil {
			return nil, rt, err
		}
		transport = local
	default:
		return nil, rt, errors.New("不支持该协议")
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "xiaojing", Version: "1.1.3"}, &mcp.ClientOptions{Logger: slog.New(slog.DiscardHandler)})
	// Legacy SSE servers only understand initialize, and some never reply to
	// server/discover. Request a stateful version and let the SDK negotiate.
	version := "2025-11-25"
	if t.Transport == "sse" {
		version = "2024-11-05"
	}
	session, err := client.Connect(ctx, transport, &mcp.ClientSessionOptions{ProtocolVersion: version})
	if err != nil {
		return nil, rt, rt.problem(ctx)
	}
	return session, rt, nil
}

func (t Target) list(ctx context.Context, session *mcp.ClientSession, rt *pinnedTransport) (Discovery, error) {
	d := Discovery{Tools: []Tool{}}
	info := session.InitializeResult()
	if info == nil || info.ServerInfo == nil {
		return d, errors.New("服务没有提供 MCP 标识")
	}
	d.Protocol = clip(t.redact(info.ProtocolVersion), 60)
	d.Server = clip(t.redact(info.ServerInfo.Name), 100)
	cursor := ""
	seen := map[string]bool{}
	size := 0
	for round := 0; round < 16; round++ {
		result, err := session.ListTools(ctx, &mcp.ListToolsParams{Cursor: cursor})
		if err != nil {
			return d, rt.problem(ctx)
		}
		for _, def := range result.Tools {
			tool, err := t.describe(def)
			if err != nil {
				continue
			}
			if seen[tool.Name] {
				return d, errors.New("服务返回重名工具，无法安全区分")
			}
			seen[tool.Name] = true
			size += len(tool.Input) + len(tool.Description)
			if len(d.Tools) >= 300 || size > 1200<<10 {
				return d, errors.New("工具目录过大，请在官方控制台选择更小的工具集")
			}
			d.Tools = append(d.Tools, tool)
		}
		if result.NextCursor == "" {
			if len(d.Tools) == 0 {
				return d, errors.New("服务没有返回可调用的工具，请核对授权范围")
			}
			return d, nil
		}
		cursor = result.NextCursor
	}
	return d, errors.New("服务工具列表分页异常")
}

func (c *Client) Discover(parent context.Context, cfg Config) (Discovery, error) {
	t, err := cfg.Resolve()
	if err != nil {
		return Discovery{}, err
	}
	ctx, cancel := context.WithTimeout(parent, 19*time.Second)
	defer cancel()
	session, rt, err := c.connect(ctx, &t)
	if err != nil {
		return Discovery{}, err
	}
	defer session.Close()
	return t.list(ctx, session, rt)
}

// A fresh session binds each invocation to the reviewed tool definition.
// The approval flow never replays calls after an ambiguous network failure.
func (c *Client) Invoke(parent context.Context, cfg Config, call Call) (string, error) {
	t, err := cfg.Resolve()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(parent, 29*time.Second)
	defer cancel()
	session, rt, err := c.connect(ctx, &t)
	if err != nil {
		return "", err
	}
	defer session.Close()
	current, err := t.list(ctx, session, rt)
	if err != nil {
		return "", err
	}
	for _, tool := range current.Tools {
		if tool.Name != call.Name || tool.Digest != call.Digest {
			continue
		}
		if err := tool.Validate(call.Args); err != nil {
			return "", err
		}
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		res, err := session.CallTool(ctx, &mcp.CallToolParams{Name: tool.Name, Arguments: call.Args})
		if err != nil {
			return "", errors.New("未取得调用回执。请先在原服务核对状态，未自动重试")
		}
		if res.IsError {
			return "", errors.New("服务报告调用失败，请在原服务核对状态和参数，未自动重试")
		}
		if len(res.InputRequests) > 0 {
			return "", errors.New("服务需要在厂商端补充授权或信息，已停止")
		}
		var b bytes.Buffer
		if res.StructuredContent != nil {
			raw, err := json.MarshalIndent(res.StructuredContent, "", "  ")
			if err == nil {
				b.Write(raw)
			}
		}
		if b.Len() == 0 {
			for _, item := range res.Content {
				if txt, ok := item.(*mcp.TextContent); ok {
					b.WriteString(txt.Text)
					b.WriteByte('\n')
				}
			}
		}
		text := strings.TrimSpace(t.redact(b.String()))
		if text == "" {
			text = "服务已返回成功状态，没有附带文字结果。请在服务端核对。"
		}
		return clip(text, 36000), nil
	}
	return "", errors.New("工具已下线或定义已更改。请刷新工具列表并重新核对")
}
