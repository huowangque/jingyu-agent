package assistant

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"sync/atomic"
	"testing"
	"time"
)

// Only the upstream is simulated. The UI, persistence, queue, tools, pause,
// streaming, discussion and server authentication all run their normal paths.
// The browser advances each blocked request explicitly instead of racing timers.
func TestActivityUI(t *testing.T) {
	if os.Getenv("XJ_ACTIVITY_UI") != "1" {
		t.Skip("build the web app and set XJ_ACTIVITY_UI=1")
	}
	t.Setenv("XIAOJING_MCP_STDIO", "")
	for _, size := range []string{"desktop", "mobile"} {
		t.Run(size, func(t *testing.T) {
			dir := t.TempDir()
			store, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			vault, err := LocalVault(dir)
			if err != nil {
				t.Fatal(err)
			}
			token := Secret()
			a, err := New(store, os.DirFS("../../dist"), Options{Mode: "server", Token: token, Key: "local-fixture-key", Vault: vault})
			if err != nil {
				t.Fatal(err)
			}
			defer a.Browsers.Close()
			gates := make(chan struct{}, 10)
			chatGates := make(chan struct{}, 10)
			ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
			steps := []functionCall{
				{"set_plan", `{"steps":["查找公开路线","核对来源","整理步行路线"]}`},
				{"search", `{"query":"杭州湖边散步路线"}`},
				{"fetch", `{"url":"https://example.org/lakeside"}`},
				{"write_file", `{"name":"湖边散步","format":"markdown","content":"北山街到孤山，沿湖慢行。\n\n[来源](https://example.org/lakeside)"}`},
				{"verify", `{}`},
				{"question", `{"question":"你准备留出多长时间？"}`},
				{"finish", `{"result":"路线已整理好，适合留出一个下午慢慢走。"}`},
			}
			var count atomic.Int32
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/advance" && r.Method == http.MethodPost && r.Header.Get("X-Fixture") == token {
					if r.URL.Query().Has("chat") {
						chatGates <- struct{}{}
					} else {
						gates <- struct{}{}
					}
					w.WriteHeader(204)
					return
				}
				if r.Header.Get("Authorization") != "Bearer local-fixture-key" {
					http.Error(w, "fixture", 403)
					return
				}
				var req struct {
					Stream bool              `json:"stream"`
					Tools  []json.RawMessage `json:"tools"`
				}
				if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
					http.Error(w, "request", 400)
					return
				}
				gate := gates
				if req.Stream {
					gate = chatGates
				}
				await := func() bool {
					select {
					case <-ctx.Done():
						return false
					case <-r.Context().Done():
						return false
					case <-gate:
						return true
					}
				}
				if !await() {
					return
				}
				switch {
				case r.URL.Path == "/v1/tools/search":
					send(w, 200, mapping{"results": []mapping{{"url": "https://example.org/lakeside", "title": "湖畔小径", "summary": "沿湖步道"}}})
				case r.URL.Path == "/v1/tools/fetch":
					send(w, 200, mapping{"title": "湖畔小径", "content": "从北山街沿湖步行至孤山。"})
				case req.Stream:
					w.Header().Set("Content-Type", "text/event-stream")
					fmt.Fprintln(w, `data: {"choices":[{"delta":{"content":"从北山街走到孤山吧。"}}]}`)
					_ = http.NewResponseController(w).Flush()
					if !await() {
						return
					}
					fmt.Fprintln(w, `data: {"choices":[{"delta":{"content":"沿着湖边慢慢走，累了就找张长椅坐一会儿。"},"finish_reason":"stop"}]}`)
					fmt.Fprintln(w, "data: [DONE]")
				case len(req.Tools) == 0:
					send(w, 200, mapping{"choices": []mapping{{"message": mapping{"content": "建议预留半小时休息，回程时间更灵活。"}}}})
				default:
					i := int(count.Add(1)) - 1
					if i >= len(steps) {
						t.Error("unexpected tool")
						http.Error(w, "stop", 400)
						return
					}
					send(w, 200, mapping{"choices": []mapping{{"message": mapping{"tool_calls": []mapping{{"function": steps[i]}}}}}})
				}
			}))
			defer provider.Close()
			a.baseURL = provider.URL
			stop := a.Agent.Start(ctx)
			defer stop()
			app := httptest.NewServer(a)
			defer app.Close()
			defer cancel()
			cmd := exec.CommandContext(ctx, "node", "tests/e2e.cjs", size)
			cmd.Dir = "../.."
			cmd.Env = append(os.Environ(), "E2E_ACTIVITY_URL="+app.URL, "E2E_ACTIVITY_GATE="+provider.URL+"/advance", "E2E_ACTIVITY_TOKEN="+token)
			cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
			if err = cmd.Run(); err != nil {
				t.Fatal(err)
			}
		})
	}
}
