package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	am "xiaojing/internal/agentmcp"
)

// All account operations in these tests terminate in process. There is
// never a real vendor credential or a live order.
const secretForFixture = "fixture-private-key-956344"
const reviewedInput = `{"from":"上海站"}`

type serviceStub struct {
	count      atomic.Int32
	discovered atomic.Int32
	changed    bool
	interrupt  chan struct{}
	lost       bool
	args       string
}

func (*serviceStub) LocalIDs() []string { return []string{} }
func (s *serviceStub) Discover(ctx context.Context, cfg am.Config) (am.Discovery, error) {
	s.discovered.Add(1)
	schema := json.RawMessage(`{"type":"object","required":["from"],"properties":{"from":{"type":"string"}},"additionalProperties":false}`)
	read := am.Tool{Name: "get_price", Digest: "uniqueRead", Description: "查询价格", Read: true, Input: schema}
	write := am.Tool{Name: "create_order", Digest: "uniqueWrite", Description: "创建订单", Input: schema}
	if s.changed {
		read.Digest = "newVersion"
	}
	return am.Discovery{Server: "demo", Protocol: "2025-11-25", Tools: []am.Tool{read, write}}, nil
}
func (s *serviceStub) Invoke(ctx context.Context, cfg am.Config, call am.Call) (string, error) {
	if s.interrupt != nil {
		close(s.interrupt)
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(time.Second):
		}
	}
	if cfg.Token != secretForFixture {
		return "", errors.New("missing stored credential")
	}
	s.count.Add(1)
	s.args = string(call.Args)
	if s.lost {
		return "", errors.New("未取得回执")
	}
	return "测试回执 21.60", nil
}
func withService(t *testing.T) (*API, *serviceStub, connectionInfo) {
	t.Helper()
	a := appFor(t)
	c := a.Connections
	stub := new(serviceStub)
	c.client = stub
	cfg := &am.Config{ID: "meituan", Transport: "http", Address: "https://fixture.meituan.com/mcp", Token: secretForFixture}
	op := connectionOp{Op: "connect", ID: cfg.ID, Config: cfg, Chat: true, AutoRead: true}
	val, err := c.manage(t.Context(), op)
	if err != nil {
		t.Fatal(err)
	}
	info := val.(connectionInfo)
	if info.AutoRead || !info.Active || !info.Chat || info.Count != 2 || info.Revision == "" {
		t.Fatal("improper initial grant")
	}
	return a, stub, info
}
func setAccess(t *testing.T, c *connections, info connectionInfo, enable, chat, auto bool) connectionInfo {
	t.Helper()
	val, err := c.manage(t.Context(), connectionOp{Op: "access", ID: info.ID, Revision: info.Revision, Enabled: enable, AutoRead: auto, Chat: chat})
	if err != nil {
		t.Fatal(err)
	}
	return val.(connectionInfo)
}
func serviceWork(info connectionInfo, manual bool) Work {
	w := sampleWork("mcp")
	w.Access = Grants{}
	w.MCP = &useService{ID: info.ID, Revision: info.Revision}
	w.Builtin = manual
	w.InChat = !manual
	w.Goal = "通过美团查询价格"
	w.Auto = true
	if manual {
		w.MCP.Manual = &am.Call{Name: "create_order", Digest: "uniqueWrite", Args: json.RawMessage(reviewedInput)}
	}
	return w
}
func expectWork(t *testing.T, e *Engine, w Work, key string) *Job {
	t.Helper()
	j, err := e.queue(w, "", key)
	if err != nil {
		t.Fatal(err)
	}
	if !e.executeNext(t.Context()) {
		t.Fatal("task not found")
	}
	snap, err := e.load(j.ID)
	if err != nil {
		t.Fatal(err)
	}
	return snap
}
func TestConnectionStorageAndLimits(t *testing.T) {
	a, stub, info := withService(t)
	c := a.Connections
	for _, op := range []string{"catalog", "list", "tools"} {
		out, err := c.manage(t.Context(), connectionOp{Op: op, ID: info.ID})
		if err != nil || bytes.Contains(jsonify(out), []byte(secretForFixture)) {
			t.Fatalf("unsafe %s", op)
		}
	}
	stored := c.store.Local("mcp-bind/meituan")
	if len(stored) == 0 || bytes.Contains(stored, []byte(secretForFixture)) {
		t.Fatal("not sealed")
	}
	again := newConnections(c.store, c.vault)
	b, err := again.active(info.ID, info.Revision)
	if err != nil || b.Config.Token != secretForFixture {
		t.Fatal("cannot recover on a host restart")
	}
	for _, s := range []string{"https://example.com/mcp", "https://127.0.0.1/mcp", "http://fixture.meituan.com/mcp", "https://fixture.meituan.com.example.com/"} {
		bad := connectionOp{Op: "connect", ID: info.ID, Revision: info.Revision, Config: &am.Config{ID: info.ID, Address: s, Transport: "http"}}
		if _, err := c.manage(t.Context(), bad); err == nil {
			t.Fatal("unexpected host allowed")
		}
	}
	if stub.discovered.Load() != 1 {
		t.Fatal("a bad config reached the client")
	}
	w := serviceWork(info, false)
	for _, change := range []func(*Work){
		func(v *Work) { v.Access.Library = true },
		func(v *Work) { v.Access.Mail = true },
		func(v *Work) { v.Access.Web = true },
		func(v *Work) { v.Goal = "给我查一下价格" },
		func(v *Work) { v.Goal = "通过美团查询价格，不要联网" },
		func(v *Work) { v.Archive = true },
		func(v *Work) { v.Files = []InputFile{{Name: "x", Content: "private"}} },
	} {
		x := w
		change(&x)
		if _, err := a.Agent.queue(x, "", ""); err == nil {
			t.Fatalf("unexpected permission for %+v", x)
		}
	}
	if _, err := a.Agent.queue(w, "routine", ""); err == nil {
		t.Fatal("background call allowed")
	}
	info = setAccess(t, c, info, true, true, true)
	if !info.AutoRead {
		t.Fatal("opt-in lost")
	}
	stub.changed = true
	val, err := c.manage(t.Context(), connectionOp{Op: "refresh", ID: info.ID, Revision: info.Revision})
	if err != nil || val.(connectionInfo).AutoRead {
		t.Fatal("new tool inherited a grant")
	}
	if _, err = c.active(info.ID, info.Revision); !errors.Is(err, errChanged) {
		t.Fatal("old revision accepted")
	}
	info = val.(connectionInfo)
	info = setAccess(t, c, info, true, false, true)
	if info.AutoRead {
		t.Fatal("read without chat")
	}
	if _, err := a.Agent.queue(serviceWork(info, false), "", ""); err == nil {
		t.Fatal("disabled chat allowed")
	}
	if _, err := c.manage(t.Context(), connectionOp{Op: "remove", ID: info.ID, Revision: info.Revision}); err != nil {
		t.Fatal(err)
	}
	if len(c.infos()) != 0 || len(newConnections(c.store, c.vault).infos()) != 0 {
		t.Fatal("disconnect did not persist")
	}
}

func reviewManual(t *testing.T, a *API, info connectionInfo) (*Job, Command) {
	t.Helper()
	j := expectWork(t, a.Agent, serviceWork(info, true), "")
	if j.Status != "waiting" || j.Pending == nil || j.Pending.Remote == nil || string(j.Pending.Remote.Call.Args) != reviewedInput || j.Pending.Remote.Service != "美团" || j.Pending.Remote.Read {
		t.Fatalf("invalid review: %+v", j)
	}
	return j, Command{Action: "answer", ID: j.ID, PauseID: j.Pending.ID, Accept: true}
}
func TestServiceReviewOnce(t *testing.T) {
	a, stub, info := withService(t)
	e := a.Agent
	info = setAccess(t, a.Connections, info, true, true, true)
	j, cmd := reviewManual(t, a, info)
	if stub.count.Load() != 0 {
		t.Fatal("unconfirmed order")
	}
	cmd.Work = serviceWork(info, true)
	cmd.Work.MCP.Manual.Args = []byte(`{"from":"替换的参数"}`)
	if _, err := e.command(cmd, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := e.command(cmd, ""); err == nil {
		t.Fatal("reused approval")
	}
	e.executeNext(t.Context())
	done, _ := e.load(j.ID)
	if done.Status != "done" || done.InFlight || done.Approved != nil || done.Calls != 1 || stub.count.Load() != 1 || stub.args != reviewedInput || !strings.Contains(done.Result, "21.60") {
		t.Fatalf("incorrect call: %+v", done)
	}
	if bytes.Contains(jsonify(done), []byte(secretForFixture)) {
		t.Fatal("credential in job")
	}
	_, reject := reviewManual(t, a, info)
	reject.Accept = false
	if _, err := e.command(reject, ""); err != nil {
		t.Fatal(err)
	}
	if e.executeNext(t.Context()) || stub.count.Load() != 1 {
		t.Fatal("rejected operation ran")
	}
}
func TestServiceReviewExpiredOrRevoked(t *testing.T) {
	for _, test := range []string{"expired", "disabled", "removed", "changedAfterApproval"} {
		t.Run(test, func(t *testing.T) {
			a, stub, info := withService(t)
			e := a.Agent
			j, cmd := reviewManual(t, a, info)
			switch test {
			case "expired":
				j.Pending.Remote.Expires = instant() - 10
				if err := e.save(j); err != nil {
					t.Fatal(err)
				}
			case "disabled":
				setAccess(t, a.Connections, info, false, true, false)
			case "removed":
				if _, err := a.Connections.manage(t.Context(), connectionOp{Op: "remove", ID: info.ID, Revision: info.Revision}); err != nil {
					t.Fatal(err)
				}
			case "changedAfterApproval":
				if _, err := e.command(cmd, ""); err != nil {
					t.Fatal(err)
				}
				setAccess(t, a.Connections, info, true, false, false)
				e.executeNext(t.Context())
			}
			if _, err := e.command(cmd, ""); err == nil || stub.count.Load() != 0 {
				t.Fatal("grant reused")
			}
		})
	}
}
func TestServiceCancelDuringHandshake(t *testing.T) {
	a, stub, info := withService(t)
	j, cmd := reviewManual(t, a, info)
	if _, err := a.Agent.command(cmd, ""); err != nil {
		t.Fatal(err)
	}
	stub.interrupt = make(chan struct{})
	done := make(chan struct{})
	go func() { defer close(done); a.Agent.executeNext(t.Context()) }()
	select {
	case <-stub.interrupt:
	case <-time.After(2 * time.Second):
		t.Fatal("no invocation")
	}
	setAccess(t, a.Connections, info, false, false, false)
	<-done
	snap, _ := a.Agent.load(j.ID)
	if stub.count.Load() != 0 || snap.Status != "failed" || !strings.Contains(snap.Error, "授权已变更") {
		t.Fatal("in-flight handshake was not cancelled")
	}
}
func TestServiceLostReplyNotRepeated(t *testing.T) {
	a, stub, info := withService(t)
	j, cmd := reviewManual(t, a, info)
	stub.lost = true
	if _, err := a.Agent.command(cmd, ""); err != nil {
		t.Fatal(err)
	}
	a.Agent.executeNext(t.Context())
	snap, _ := a.Agent.load(j.ID)
	if !snap.InFlight || snap.Status != "failed" || snap.Approved != nil {
		t.Fatal("uncertain call not recorded")
	}
	if _, err := a.Agent.command(Command{Action: "retry", ID: j.ID}, ""); !errors.Is(err, errUncertain) {
		t.Fatal("allowed replay")
	}
	// Simulate recovery of a job that lost power between dispatch and response.
	snap.Status = "queued"
	if err := a.Agent.save(snap); err != nil {
		t.Fatal(err)
	}
	a.Agent.executeNext(t.Context())
	after, _ := a.Agent.load(j.ID)
	if stub.count.Load() != 1 || after.Error != errUncertain.Error() {
		t.Fatal("crash recovery replayed a call")
	}
}

func TestModelCallsOnlySelectedService(t *testing.T) {
	for _, mode := range []string{"explicit", "auto", "write", "ask"} {
		t.Run(mode, func(t *testing.T) {
			a, stub, info := withService(t)
			if mode != "explicit" {
				info = setAccess(t, a.Connections, info, true, true, true)
			}
			name := "get_price"
			if mode == "write" {
				name = "create_order"
			}
			steps := []functionCall{
				{"set_plan", `{"steps":["查询","核对"]}`},
				{"connected_tool", `{"name":"` + name + `","parameters":` + reviewedInput + `}`},
				{"finish", `{"result":"测试结果为 21.60。"}`},
			}
			var counter atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				step := int(counter.Add(1) - 1)
				body, _ := io.ReadAll(r.Body)
				if step >= len(steps) || r.URL.Path != "/chat/completions" || bytes.Contains(body, []byte(secretForFixture)) || bytes.Contains(body, []byte("fixture.meituan.com")) {
					t.Error("bad model parameters or step count")
					http.Error(w, "unexpected", 400)
					return
				}
				if step == 2 && !bytes.Contains(body, []byte("测试回执")) {
					t.Error("missing actual response")
				}
				send(w, 200, mapping{"choices": []mapping{{"message": mapping{"tool_calls": []mapping{{"function": steps[step]}}}}}})
			}))
			defer upstream.Close()
			a.baseURL = upstream.URL
			w := serviceWork(info, false)
			if mode == "ask" {
				w.Goal += "，先问我确认"
			}
			snap := expectWork(t, a.Agent, w, "test-key-1234567890")
			if mode != "auto" {
				if snap.Status != "waiting" || snap.Pending == nil || snap.Pending.Remote == nil || stub.count.Load() != 0 {
					t.Fatalf("expected review before call: %s, %s", snap.Status, snap.Error)
				}
				if _, err := a.Agent.command(Command{Action: "answer", ID: snap.ID, PauseID: snap.Pending.ID, Accept: true}, ""); err != nil {
					t.Fatal(err)
				}
				a.Agent.executeNext(t.Context())
				snap, _ = a.Agent.load(snap.ID)
			}
			if snap.Status != "done" || len(snap.VendorReceipts) != 1 || stub.count.Load() != 1 || counter.Load() != 3 || !strings.Contains(snap.Result, "21.60") {
				t.Fatalf("unexpected result %s, %s, %d", snap.Status, snap.Error, counter.Load())
			}
			if strings.Contains(snap.turnText(), "21.60") {
				t.Fatal("private data echoed into synchronized chat")
			}
			if _, err := a.Agent.offerCall(t.Context(), snap, name, []byte(reviewedInput)); err == nil || stub.count.Load() != 1 {
				t.Fatal("permitted duplicate call")
			}
		})
	}
}
