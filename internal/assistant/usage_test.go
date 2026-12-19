package assistant

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

func TestUsageDayBoundariesAndPrivacy(t *testing.T) {
	a := appFor(t)
	start := time.Date(2027, 1, 1, 15, 59, 0, 0, time.UTC)
	if err := a.store.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(system)
		if err := recordUsage(b, start.AddDate(0, 0, -60), usage{Builtin: 6}); err != nil {
			return err
		}
		if err := recordUsage(b, start, usage{Chat: 3, Input: 4}); err != nil {
			return err
		}
		return recordUsage(b, start.Add(time.Minute), usage{Agent: 1, Search: 2})
	}); err != nil {
		t.Fatal(err)
	}
	r, err := a.store.usageReport("Asia/Shanghai", start.Add(time.Minute))
	if err != nil || r.Today != "2027-01-02" || len(r.Days) != 2 || r.Days["2027-01-01"].Chat != 3 || r.Days[r.Today].Agent != 1 || r.Lifetime.Builtin != 6 {
		t.Fatal(err, r)
	}
	u, err := a.store.usageReport("UTC", start.Add(time.Minute))
	if err != nil || len(u.Days) != 1 || u.Days[u.Today].Chat != 3 || u.Days[u.Today].Agent != 1 {
		t.Fatal(err, u)
	}
	if _, err = a.store.usageReport("../../wrong", start); err == nil {
		t.Fatal("invalid zone accepted")
	}
}

func TestUsageProviderAndStream(t *testing.T) {
	a := appFor(t)
	key := "fake-key-for-test"
	const totals = `{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120,"prompt_cache_hit_tokens":40,"completion_tokens_details":{"reasoning_tokens":8}}`
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		if strings.Contains(string(b), `"stream":true`) {
			if !strings.Contains(string(b), `"include_usage":true`) {
				t.Error("stream meter not requested")
			}
			io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"pong\"},\"finish_reason\":\"stop\"}],\"usage\":null}\n\n")
			// Duplicated terminal usage must not double-charge a streaming call.
			for range 2 {
				io.WriteString(w, "data: {\"choices\":[],\"usage\":"+totals+"}\n\n")
			}
			io.WriteString(w, "data: [DONE]\n")
			return
		}
		io.WriteString(w, `{"usage":`+totals+`}`)
	}))
	defer service.Close()
	a.baseURL = service.URL
	body := jsonify(prompt{Model: "deepseek-flash", Messages: []message{{Role: "user", Content: "private subject"}}})
	w := apiCall(a, "POST", "/api/chat", a.opts.Token, body, map[string]string{"X-DeepSeek-Key": key})
	if w.Code != 200 || !strings.Contains(w.Body.String(), "pong") {
		t.Fatal(w.Code, w.Body.String())
	}
	var step step
	if err := a.Agent.provider(t.Context(), key, "/chat/completions", mapping{"model": "deepseek-v4-pro"}, &step); err != nil {
		t.Fatal(err)
	}
	if err := a.Agent.provider(t.Context(), key, "/v1/tools/search", mapping{"query": "private subject"}, &mapping{}); err != nil {
		t.Fatal(err)
	}
	w = apiCall(a, "POST", "/api/agent/command", a.opts.Token, jsonify(Command{Action: "usage", Zone: "UTC"}), nil)
	var report usageReport
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &report) != nil || strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), key) {
		t.Fatal("meter invalid or contains private data")
	}
	v := report.Lifetime
	if v.Chat != 1 || v.Agent != 1 || v.Search != 1 || v.Flash != 120 || v.Pro != 120 || v.Reasoning != 16 || v.Cached != 80 || v.Input != 200 || v.Output != 40 || v.Measured != 2 {
		t.Fatal(v)
	}
}
func TestMeterLocalCompletionAndConcurrency(t *testing.T) {
	a := appFor(t)
	e := a.Agent
	j, err := e.queue(sampleWork("brief"), "", "")
	if err != nil {
		t.Fatal(err)
	}
	e.executeNext(t.Context())
	job, _ := e.load(j.ID)
	if err = e.save(job); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 18 {
		wg.Go(func() {
			if err := a.store.count(measure("deepseek-flash", nil, true)); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	r, err := a.store.usageReport("Asia/Shanghai", time.Now())
	if err != nil || r.Lifetime.Builtin != 1 || r.Lifetime.Chat != 18 || r.Lifetime.Measured != 0 || r.Lifetime.Input != 0 {
		t.Fatal(err, r)
	}
}
