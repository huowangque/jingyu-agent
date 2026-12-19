package agentmcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestKnownServices(t *testing.T) {
	totals := map[string]int{}
	endpoints := 0
	for _, s := range Catalog().Services {
		totals[s.Transport]++
		for i, ep := range s.Endpoints {
			endpoints++
			cfg := Config{ID: s.ID, Index: i, Fields: map[string]string{}}
			for _, field := range ep.Fields {
				cfg.Fields[field] = "verify+only&test=1"
			}
			target, err := cfg.Resolve()
			if err != nil || !strings.HasPrefix(target.Address, "https://") || strings.Contains(target.Address, "&test=1") {
				t.Error(s.ID, i, err)
			}
		}
	}
	if totals["http"] != 34 || totals["sse"] != 3 || totals["stdio"] != 37 || totals["manual"] != 26 || totals["guide"] != 26 || endpoints != 78 {
		t.Error(totals, endpoints)
	}
	s, _ := Lookup("didi")
	if s.Endpoints[0].Label != "调试" || !strings.Contains(s.Endpoints[0].URL, "sandbox") {
		t.Fatal("real ordering selected by default")
	}
	for _, u := range []string{"https://meituan.com.fake.example/mcp", "https://evilmeituan.com/mcp", "https://127.0.0.1/api", "http://mcp.meituan.com/", "https://a.meituan.com:123/", "https://uk@developer.meituan.com/"} {
		if _, e := (Config{ID: "meituan", Address: u, Transport: "http"}).Resolve(); e == nil {
			t.Fatal(u)
		}
	}
	if _, err := (Config{ID: "meituan", Address: "https://example.meituan.com/vendor/mcp", Transport: "http", Token: "example-token"}).Resolve(); err != nil {
		t.Fatal(err)
	}
}

type roundtrip func(*http.Request) (*http.Response, error)

func (f roundtrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func response(code int, body string) (*http.Response, error) {
	h := make(http.Header)
	h.Set("Content-Type", "application/json")
	return &http.Response{Header: h, StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
}
func TestProtocolRequests(t *testing.T) {
	for _, mode := range []string{"http", "sse"} {
		t.Run(mode, func(t *testing.T) {
			var calls, lists atomic.Int32
			pipeRead, pipeWrite := io.Pipe()
			cfg := Config{ID: "meituan", Transport: mode, Address: "https://example.meituan.com/authorized", Token: "deliberately-private-credential"}
			c := New()
			c.transport = roundtrip(func(r *http.Request) (*http.Response, error) {
				if r.URL.Host != "example.meituan.com" || r.Header.Get("Authorization") != "Bearer "+cfg.Token {
					t.Error("credential routing")
					return response(403, "")
				}
				if r.Method == "DELETE" {
					return response(204, "")
				}
				if r.Method == "GET" {
					if mode != "sse" {
						t.Error("unexpected stream")
					}
					go func() {
						_, _ = io.WriteString(pipeWrite, "event: endpoint\ndata: /messages?id=1\n\n")
						<-r.Context().Done()
						_ = pipeWrite.Close()
					}()
					return &http.Response{StatusCode: 200, Body: pipeRead, Header: http.Header{"Content-Type": {"text/event-stream"}}}, nil
				}
				if r.Method != "POST" {
					t.Error("method")
				}
				var message struct {
					Method string
					ID     json.RawMessage
					Params json.RawMessage
				}
				if json.NewDecoder(r.Body).Decode(&message) != nil {
					t.Error("invalid client body")
				}
				var result string
				switch message.Method {
				case "initialize":
					result = `{"protocolVersion":"2025-03-26","serverInfo":{"name":"local-fixture","version":"1.2"},"capabilities":{"tools":{}}}`
				case "notifications/initialized":
					return response(202, "")
				case "tools/list":
					lists.Add(1)
					if strings.Contains(string(message.Params), "next-page") {
						result = `{"tools":[{"name":"create_order","description":"creates an order","inputSchema":{"type":"object","properties":{}}}]}`
					} else {
						result = `{"tools":[{"name":"get_price","description":"read fixture price","annotations":{"readOnlyHint":true},"inputSchema":{"type":"object","required":["count"],"properties":{"count":{"type":"integer","minimum":1}}}}],"nextCursor":"next-page"}`
					}
				case "tools/call":
					calls.Add(1)
					if !strings.Contains(string(message.Params), `"count":1`) {
						t.Error("wrong arguments")
					}
					result = `{"content":[{"type":"text","text":"fixture 32.5 deliberately-private-credential"}]}`
				default:
					return response(400, "")
				}
				payload := fmt.Sprintf(`{"jsonrpc":"2.0","id":%s,"result":%s}`, message.ID, result)
				if mode == "sse" {
					go func() { _, _ = io.WriteString(pipeWrite, "event: message\ndata: "+payload+"\n\n") }()
					return response(202, "")
				}
				return response(200, payload)
			})
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			d, err := c.Discover(ctx, cfg)
			if err != nil || len(d.Tools) != 2 || calls.Load() != 0 || lists.Load() != 2 || !d.Tools[0].Read || d.Tools[1].Read {
				t.Fatal(err, len(d.Tools), calls.Load(), lists.Load())
			}
			if mode == "sse" {
				return
			}
			tool := d.Tools[0]
			for _, raw := range []string{`{}`, `{"count":"one"}`, `{"count":0}`, `{"count":1,"password":"value"}`} {
				if tool.Validate(json.RawMessage(raw)) == nil {
					t.Fatal(raw)
				}
			}
			call := Call{Name: tool.Name, Args: json.RawMessage(`{"count":1}`), Digest: "stale"}
			if _, err := c.Invoke(ctx, cfg, call); err == nil || calls.Load() != 0 {
				t.Fatal("executed unverified tool")
			}
			call.Digest = tool.Digest
			value, err := c.Invoke(ctx, cfg, call)
			if err != nil || !strings.Contains(value, "32.5") || strings.Contains(value, cfg.Token) || calls.Load() != 1 {
				t.Fatal("tool response or redaction", err, calls.Load())
			}
		})
	}
}

func TestNoCredentialForwarding(t *testing.T) {
	var inner atomic.Int32
	rt := &pinnedTransport{target: Target{Host: "expected.example.com", Headers: http.Header{"Authorization": {"sensitive"}}}, inner: roundtrip(func(*http.Request) (*http.Response, error) {
		inner.Add(1)
		return nil, errors.New("must not reach transport")
	})}
	for _, address := range []string{"https://wrong.example.com/", "https://localhost/api/", "http://expected.example.com/", "https://expected.example.com:5432/"} {
		req, _ := http.NewRequest("POST", address, nil)
		if _, err := rt.RoundTrip(req); err == nil {
			t.Fatal(address)
		}
	}
	if inner.Load() != 0 {
		t.Fatal("leaked credential")
	}
}
func TestStdioAdapter(t *testing.T) {
	if os.Getenv("XJ_TEST_FIXTURE") == "hello" {
		dec := json.NewDecoder(os.Stdin)
		for {
			var m struct {
				ID     json.RawMessage
				Method string
			}
			if err := dec.Decode(&m); err != nil {
				os.Exit(0)
			}
			if len(m.ID) == 0 {
				continue
			}
			result := `{"tools":[{"name":"read_fixture","inputSchema":{"type":"object"}}]}`
			if m.Method == "initialize" {
				result = `{"serverInfo":{"name":"stdio","version":"1"},"protocolVersion":"2025-03-26","capabilities":{"tools":{}}}`
			}
			fmt.Printf("{\"jsonrpc\":\"2.0\",\"id\":%s,\"result\":%s}\n", m.ID, result)
		}
	}
	c := New()
	cfg := Config{ID: "dingtalk", Transport: "stdio"}
	if _, err := c.Discover(t.Context(), cfg); err == nil {
		t.Fatal("ran unconfigured local command")
	}
	file := t.TempDir() + "/adapters.json"
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(map[string]Adapter{"dingtalk": {Executable: executable, Args: []string{"-test.run=^TestStdioAdapter$"}, Env: map[string]string{"XJ_TEST_FIXTURE": "hello"}}})
	if os.WriteFile(file, data, 0600) != nil || c.LoadAdapters(file) != nil {
		t.Fatal("adapter configuration")
	}
	d, err := c.Discover(t.Context(), cfg)
	if err != nil || len(d.Tools) != 1 {
		t.Fatal(err)
	}
}

func TestApprovalRequiresUnambiguousParameters(t *testing.T) {
	tool := Tool{Input: json.RawMessage(`{"type":"object"}`)}
	for _, s := range []string{`{}`, `{"from":"西安","to":"成都","details":{"mode":"公交"},"dates":[1,2,3],"quantity":0.5}`, `{"id":"9007199254740993"}`} {
		if err := tool.Validate(json.RawMessage(s)); err != nil {
			t.Error(err)
		}
	}
	for _, s := range []string{`{"id":3,"id":8}`, `{"x":[{"a":1,"\u0061":2}]}`, `{"id":9007199254740993}`, `{"p\u0061ssword":"placeholder"}`, `{"__proto__":{}}`, `{"x":1}{"x":2}`, `{"l":` + strings.Repeat("[", 30) + "0" + strings.Repeat("]", 30) + "}"} {
		if err := tool.Validate(json.RawMessage(s)); err == nil {
			t.Fatal("accepted ambiguous parameter")
		}
	}
}
