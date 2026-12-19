package assistant

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// Inspect the actual status from a second request while a model or search
// is still in flight. Must not need to read the detailed (unread) job.
func TestActivityScopeAndLifetime(t *testing.T) {
	a := companyFixture(t)
	e := a.Agent
	w := sampleWork("custom")
	w.Scope = foxID
	w.Access.Web = true
	j, err := e.queue(w, "", "test-only-key")
	if err != nil {
		t.Fatal(err)
	}
	check := func(status, step string) {
		t.Helper()
		v, err := e.command(Command{Action: "board", Scope: foxID}, "")
		if err != nil {
			t.Error(err)
			return
		}
		jobs := v.(Board).Jobs
		if len(jobs) != 1 || jobs[0].Status != status || jobs[0].Activity != step {
			t.Errorf("expected %s %s, got %+v", status, step, jobs)
		}
		for _, scope := range []string{"", bearID} {
			other, err := e.command(Command{Action: "board", Scope: scope}, "")
			if err != nil || len(other.(Board).Jobs) != 0 {
				t.Error("activity escaped its owner", err)
			}
		}
		if status == "running" {
			saved, err := e.load(j.ID)
			if err != nil || saved.Activity != "" {
				t.Error("transient step persisted", err)
			}
		}
	}
	calls := []functionCall{
		{"set_plan", `{"steps":["核对偏好","查阅资料"]}`},
		{"memory", `{}`},
		{"search", `{"query":"杭州风景"}`},
		{"question", `{"question":"你想周几出发？"}`},
		{"finish", `{"result":"已核对。"}`},
	}
	phases := []string{"plan", "think", "review_memory", "review_sources", "think"}
	var n atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(res http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/tools/search" {
			check("running", "search")
			send(res, 200, mapping{"results": []mapping{{"title": "步行道", "url": "https://example.org/walk", "summary": "摘要"}}})
			return
		}
		i := int(n.Add(1)) - 1
		if i >= len(calls) {
			t.Error("unexpected request")
			http.Error(res, "stop", 400)
			return
		}
		check("running", phases[i])
		send(res, 200, mapping{"choices": []mapping{{"message": mapping{"tool_calls": []mapping{{"function": calls[i]}}}}}})
	}))
	defer upstream.Close()
	a.baseURL = upstream.URL
	check("queued", "")
	e.executeNext(context.Background())
	check("waiting", "question")
	paused, err := e.load(j.ID)
	if err != nil || !paused.Unread || paused.Pending == nil || e.activity.Load() != nil {
		t.Fatal("lost pending input or left activity running", err)
	}
	if _, err = e.command(Command{Action: "answer", Scope: foxID, ID: j.ID, PauseID: paused.Pending.ID, Accept: true, Answer: "周六"}, ""); err != nil {
		t.Fatal(err)
	}
	check("queued", "")
	e.executeNext(context.Background())
	check("done", "")
	if e.activity.Load() != nil {
		t.Error("stale activity")
	}
}

func TestWaitForActivity(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		e := &Engine{}
		j := &Job{Summary: Summary{ID: "job_one", Scope: foxID}}
		e.showStep(j, "search")
		watch := Command{Action: "board", Scope: foxID, ID: j.ID, WaitStep: "search"}
		start := time.Now()
		for _, other := range []Command{
			{Scope: bearID, ID: j.ID, WaitStep: "search"},
			{Scope: foxID, ID: "job_other", WaitStep: "search"},
			{Scope: foxID, ID: j.ID, WaitStep: "fetch"},
		} {
			e.waitForStep(t.Context(), other)
		}
		if time.Since(start) != 0 {
			t.Fatal("stale or unrelated watchers must never wait")
		}
		for _, event := range []string{"advance", "finish", "cancel"} {
			e.showStep(j, "search")
			ctx, cancel := context.WithCancel(t.Context())
			done := make(chan struct{})
			go func() { e.waitForStep(ctx, watch); close(done) }()
			synctest.Wait()
			select {
			case <-done:
				t.Fatalf("returned before %s", event)
			default:
			}
			switch event {
			case "advance":
				e.showStep(j, "fetch")
			case "finish":
				e.setActivity(nil)
			case "cancel":
				cancel()
			}
			<-done
			cancel()
			if time.Since(start) != 0 {
				t.Fatalf("slow response to %s", event)
			}
		}
		e.waitForStep(t.Context(), watch)
		if time.Since(start) != 4*time.Second {
			t.Fatal("missing refresh bound")
		}
	})
}
