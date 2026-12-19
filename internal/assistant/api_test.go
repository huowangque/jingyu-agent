package assistant

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func apiCall(a *API, method, path, token string, body []byte, headers map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}
func TestAPIBoundaries(t *testing.T) {
	a := appFor(t)
	k := a.opts.Token
	for _, q := range []struct {
		method, path, tok string
		headers           map[string]string
		want              int
	}{
		{"GET", "/healthz", "", nil, 200},
		{"GET", "/api/bootstrap", "", nil, 200},
		{"GET", "/api/state", "", nil, 401},
		{"GET", "/api/state", "invalid", nil, 401},
		{"GET", "/api/state", k, nil, 200},
		{"POST", "/api/mail", "", nil, 401},
		{"POST", "/api/windows", k, nil, 404},
		{"GET", "/api/state", k, map[string]string{"Sec-Fetch-Site": "cross-site"}, 403},
		{"GET", "/api%2Fstate", k, nil, 400},
		{"POST", "/api/state", k, map[string]string{"Content-Type": "text/plain"}, 415},
		{"POST", "/api/state", k, map[string]string{"Origin": "https://external.example"}, 403},
		{"POST", "/api/pairing", k, nil, 404},
	} {
		w := apiCall(a, q.method, q.path, q.tok, []byte("{}"), q.headers)
		if w.Code != q.want {
			t.Errorf("%s %s got %d expected %d", q.method, q.path, w.Code, q.want)
		}
		if strings.Contains(w.Body.String(), k) {
			t.Error("secret escaped", q.path)
		}
		if !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") {
			t.Error("frame policy")
		}
	}
	preview, err := New(a.store, nil, Options{Mode: "preview", Token: k, Master: a, Vault: a.opts.Vault, Downloads: fstest.MapFS{
		"XiaoJing-Windows-x64.zip": {Data: []byte("zip")}, "access.token": {Data: []byte(k)},
	}})
	if err != nil {
		t.Fatal(err)
	}
	if preview.Agent != a.Agent || preview.Mail != a.Mail || preview.Browsers != a.Browsers {
		t.Fatal("trial started competing engines")
	}
	w := apiCall(preview, "GET", "/downloads/access.token", "", nil, nil)
	if w.Code != 404 || strings.Contains(w.Body.String(), k) {
		t.Fatal("unexpected download")
	}
	w = apiCall(preview, "GET", "/downloads/XiaoJing-Windows-x64.zip", "", nil, nil)
	if w.Code != 200 || w.Body.String() != "zip" || !strings.Contains(w.Header().Get("Content-Disposition"), "attachment") {
		t.Fatal("missing download")
	}
	if apiCall(preview, "POST", "/api/pairing", "", []byte("{}"), nil).Code != 403 {
		t.Fatal("pairing disclosure")
	}
	w = apiCall(preview, "POST", "/api/pairing", "", []byte("{}"), map[string]string{"Sec-Fetch-Site": "same-origin", "X-Xiaojing-Action": "pair"})
	if w.Code != 200 || !strings.Contains(w.Body.String(), k) {
		t.Fatal("pairing failed")
	}
}
func TestChatContextEffortAndVisibility(t *testing.T) {
	p := prompt{Model: "deepseek-flash", Messages: []message{{Role: "user", Content: "安排一下"}}, Agent: true, Remember: true, Memories: []string{"茶偏好"}, Earlier: "最初的目标", Soul: "回答简洁"}
	body, err := requestBody(p)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{`"reasoning_effort":"high"`, "最初的目标", "回答简洁", "茶偏好", "suggest_memory", "suggest_task"} {
		if !strings.Contains(string(body), expected) {
			t.Fatal("missing", expected)
		}
	}
	p.Effort = "none"
	p.Agent = false
	p.Remember = false
	body, err = requestBody(p)
	if err != nil || bytes.Contains(body, []byte("suggest_")) || bytes.Contains(body, []byte("茶偏好")) || !strings.Contains(string(body), `"reasoning_effort":"none"`) {
		t.Fatal("ignored user preferences")
	}
	p.Effort = "invalid"
	if _, err := requestBody(p); err == nil {
		t.Fatal("invalid effort accepted")
	}
	p.Effort = "high"
	p.Messages[0].Role = "system"
	if _, err := requestBody(p); err == nil {
		t.Fatal("unexpected message role accepted")
	}
}
func TestStreamOnlyReturnsTextAndValidatedProposals(t *testing.T) {
	var events bytes.Buffer
	frame := func(delta any, finish string) {
		events.WriteString("data: ")
		events.Write(jsonify(mapping{"choices": []any{mapping{"delta": delta, "finish_reason": finish}}}))
		events.WriteString("\n\n")
	}
	frame(mapping{"reasoning_content": "do-not-forward", "content": "请核对。"}, "")
	tool := func(i int, name, args string) mapping {
		return mapping{"index": i, "function": mapping{"name": name, "arguments": args}}
	}
	frame(mapping{"tool_calls": []any{
		tool(0, "suggest_task", `{"text":"准备`),
		tool(1, "suggest_task", `{"text":"无效时间","time":"09:20"}`),
		tool(2, "suggest_memory", `{"text":"我的密码 xxx"}`),
		tool(3, "send_mail", `{"text":"不能发送"}`),
	}}, "")
	frame(mapping{"tool_calls": []any{tool(0, "", `周报","date":"2027-04-03","time":"11:30"}`)}}, "tool_calls")
	events.WriteString("data: [DONE]\n\n")
	var sent []any
	for _, p := range []prompt{{Agent: false, Remember: true}, {Agent: true, Cited: "摘录", Remember: true}} {
		var blocked []any
		parseEvents(bytes.NewReader(events.Bytes()), p, func(v any) bool { blocked = append(blocked, v); return true })
		if strings.Contains(string(jsonify(blocked)), "准备周报") {
			t.Fatal("tool proposal escaped a read-only turn")
		}
	}
	parseEvents(&events, prompt{Agent: true, Remember: true}, func(v any) bool { sent = append(sent, v); return true })
	s := string(jsonify(sent))
	if len(sent) != 2 || !strings.Contains(s, "准备周报") || !strings.Contains(s, "请核对") || !strings.Contains(s, `"done":true`) {
		t.Fatal(s)
	}
	for _, disallowed := range []string{"do-not-forward", "无效时间", "我的密码", "不能发送"} {
		if strings.Contains(s, disallowed) {
			t.Error("unexpected output", s)
		}
	}
}
func TestPairSyncHistoryAndProtectedLocalData(t *testing.T) {
	remote := appFor(t)
	local := appFor(t)
	addAccount(t, remote, false)
	srv := httptest.NewServer(remote)
	defer srv.Close()
	link := NewLink(local.store, local.opts.Vault)
	for _, url := range []string{"http://my-server.example", "https://key@my-server.example", "https://example.org/foo", "http://localhost:3981/?anything=1"} {
		if _, err := normalizeServer(url); err == nil {
			t.Error("unsafe pairing", url)
		}
	}
	if err := link.pair(t.Context(), srv.URL, Secret()); err == nil {
		t.Fatal("wrong token accepted")
	}
	if err := link.pair(t.Context(), srv.URL, remote.opts.Token); err != nil {
		t.Fatal(err)
	}
	entries, err := remote.store.Commit([]Edit{
		{ID: "h", Kind: "history", Data: json.RawMessage(`{"chatId":"c","messages":[{"id":"m","role":"user","text":"过去的目标","at":2}]}`)},
		{ID: "c", Kind: "chat", Data: json.RawMessage(`{"title":"会话","pages":["h"],"messages":[]}`)},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = local.store.Commit([]Edit{{ID: "m", Kind: "memory", Data: json.RawMessage(`{"text":"先给结论","category":"灵魂","active":true}`)}})
	if err != nil {
		t.Fatal(err)
	}
	if err := link.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	changes := func(a *API) map[string]Item {
		d, err := a.store.Changes(0)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]Item{}
		for _, it := range d.Items {
			out[it.ID] = it
		}
		return out
	}
	if len(changes(local)) != 3 || len(changes(remote)) != 3 || len(local.store.Local("mail-accounts")) != 0 {
		t.Fatal("sync did not respect data boundary")
	}
	if bytes.Contains(local.store.Local("paired"), []byte(remote.opts.Token)) {
		t.Fatal("pairing credential saved in clear")
	}
	// A whole-record compare-and-swap must reject stale writes atomically.
	_, err = local.store.Commit([]Edit{{ID: "c", Kind: "chat", Data: json.RawMessage("null"), Expected: entries[1].Version}, {ID: "h", Kind: "history", Data: json.RawMessage("null"), Expected: "stale"}})
	if err == nil || string(changes(local)["c"].Data) == "null" {
		t.Fatal("partial transaction")
	}
	_, err = local.store.Commit([]Edit{{ID: "c", Kind: "chat", Data: json.RawMessage("null"), Expected: entries[1].Version}, {ID: "h", Kind: "history", Data: json.RawMessage("null"), Expected: entries[0].Version}})
	if err != nil {
		t.Fatal(err)
	}
	reopened := NewLink(local.store, local.opts.Vault)
	if err := reopened.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	if string(changes(remote)["c"].Data) != "null" || string(changes(remote)["h"].Data) != "null" {
		t.Fatal("deleted history resurrected")
	}
	if err := reopened.Disconnect(); err != nil || len(local.store.Local("paired")) != 0 {
		t.Fatal("pair not cleared")
	}
}
