package assistant

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGoalRestrictionsAndPartialApproval(t *testing.T) {
	a := appFor(t)
	e := a.Agent
	w := sampleWork("digest")
	w.Goal = "请先让我确认后再加入待办，不要归档"
	w.Auto = true
	w.Follow = true
	w.Archive = true
	w.Files = []InputFile{{Name: "纪要.txt", Content: "待办：准备演示。\n待办：核对报价。"}}
	j, err := e.queue(w, "", "")
	if err != nil || j.Work.Auto || j.Work.Archive || j.Work.Follow {
		t.Fatal("goal ignored", err, j)
	}
	e.executeNext(context.Background())
	j, _ = e.load(j.ID)
	if j.Status != "waiting" || len(j.Pending.Changes) != 2 {
		t.Fatal("should be waiting", j.Status)
	}
	indexes := []int{9}
	response := Command{Action: "answer", ID: j.ID, PauseID: j.Pending.ID, Accept: true, Selected: &indexes}
	if _, err = e.command(response, ""); err == nil {
		t.Fatal("index out of range")
	}
	indexes = []int{1}
	if _, err = e.command(response, ""); err != nil {
		t.Fatal(err)
	}
	e = NewEngine(a)
	if _, err = e.command(response, ""); err == nil {
		t.Fatal("replay accepted")
	}
	e.executeNext(context.Background())
	j, _ = e.load(j.ID)
	if j.Status != "done" || len(j.Receipts) != 0 {
		t.Fatal("unexpected side effects", j.Status, j.Receipts)
	}
	tasks := e.personal("task", "", 10)
	if len(tasks) != 1 || tasks[0].Text != "核对报价" {
		t.Fatalf("selection %+v", tasks)
	}
	if j.validateChanges([]Change{{Action: "add_task", Text: "准备演示。"}}) == nil {
		t.Fatal("declined change resubmitted")
	}
	w.Goal = "只生成报告，不要新增待办，也不要归档"
	j, err = e.queue(w, "", "")
	if err != nil || !j.Work.ReadOnly || j.Work.Auto {
		t.Fatal("goal must be read only", j, err)
	}
	e.executeNext(context.Background())
	j, _ = e.load(j.ID)
	if j.Status != "done" || len(j.Receipts) > 0 || !strings.Contains(j.Result, "核对报价") {
		t.Fatal(j)
	}
	if len(e.personal("task", "", 10)) != 1 {
		t.Fatal("unexpected change")
	}
}
func TestManualApprovalRollsBackOnConcurrentEdit(t *testing.T) {
	a := appFor(t)
	e := a.Agent
	saved, err := a.store.Commit([]Edit{{ID: "task_original", Kind: "task", Data: marshalItem(personal{Text: "项目会议"})}})
	if err != nil {
		t.Fatal(err)
	}
	w := sampleWork("custom")
	pending, err := e.prepare([]Change{{Action: "add_task", Text: "新事项"}, {Action: "complete_task", ID: saved[0].ID}}, w.Access)
	if err != nil {
		t.Fatal(err)
	}
	j := makeJob(w, "")
	j.pause("确认更改吗", pending)
	if err = e.save(j); err != nil {
		t.Fatal(err)
	}
	_, err = a.store.Commit([]Edit{{ID: saved[0].ID, Kind: "task", Expected: saved[0].Version, Data: marshalItem(personal{Text: "用户已改名"})}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = e.command(Command{Action: "answer", ID: j.ID, Accept: true, PauseID: j.Pending.ID}, "")
	if !errors.Is(err, ErrStale) {
		t.Fatal(err)
	}
	if len(e.personal("task", "", 100)) != 1 {
		t.Fatal("partial write")
	}
	j, _ = e.load(j.ID)
	if j.Status != "waiting" {
		t.Fatal("should remain waiting")
	}
}
func TestIgnoreGeneratedInDigest(t *testing.T) {
	a := appFor(t)
	_, err := a.store.Commit([]Edit{
		{ID: "document_a", Kind: "document", Data: jsonify(mapping{"text": "结论：已完成审批。", "name": "会议纪要.md", "active": true})},
		{ID: "document_b", Kind: "document", Data: jsonify(mapping{"text": "待办：旧报告的事项", "name": "旧报告.md", "active": true, "generated": true})},
	})
	if err != nil {
		t.Fatal(err)
	}
	w := sampleWork("digest")
	w.Auto = true
	w.Follow = true
	w.Access.Library = true
	j, err := a.Agent.queue(w, "", "")
	if err != nil {
		t.Fatal(err)
	}
	a.Agent.executeNext(context.Background())
	j, _ = a.Agent.load(j.ID)
	if j.Status != "done" || strings.Contains(j.Result, "旧报告") || len(j.Receipts) != 0 {
		t.Fatalf("generated/placeholder task %+v", j)
	}
}
func TestWeekdayReminderCatchup(t *testing.T) {
	a := appFor(t)
	e := a.Agent
	w := sampleWork("reminder")
	w.Goal = "做十分钟拉伸"
	w.Auto = true
	loc, _ := time.LoadLocation("Asia/Shanghai")
	base := time.Date(2026, 12, 1, 8, 30, 0, 0, loc)
	now := time.Date(2026, 12, 21, 8, 0, 0, 0, loc)
	r := Routine{Work: w, ID: "routine_reminder", Cadence: "weekdays", Time: "08:30", Enabled: true, Next: base.UnixMilli()}
	if err := a.store.SaveLocal("routine/"+r.ID, jsonify(r)); err != nil {
		t.Fatal(err)
	}
	e.tick(now)
	e.tick(now)
	e.executeNext(context.Background())
	tasks := e.personal("task", "", 20)
	if len(tasks) != 1 || tasks[0].Date != "2026-12-18" || tasks[0].Time != "08:30" {
		t.Fatalf("%+v", tasks)
	}
	e.tick(now.Add(31 * time.Minute))
	e.executeNext(context.Background())
	tasks = e.personal("task", "", 20)
	if len(tasks) != 2 || tasks[1].Date != "2026-12-21" {
		t.Fatalf("%+v", tasks)
	}
}
func TestWebBoundariesAndWindow(t *testing.T) {
	for _, s := range []string{"ftp://example.com", "https://127.0.0.1/test", "https://[::1]/", "http://test.local", "http://user:pw@example.net", "http://10.100.0.4"} {
		if safeURL(s) {
			t.Fatal("URL allowed", s)
		}
	}
	if !safeURL("https://example.com/") || privateQuery.MatchString("https://example.com/latest") {
		t.Fatal("public blocked")
	}
	if !privateQuery.MatchString("alice@example.com") || !privateQuery.MatchString("C:\\Users\\Me\\report") {
		t.Fatal("private data not blocked")
	}
	entries := []string{}
	for i := 0; i < 10; i++ {
		entries = append(entries, strings.Repeat("文档", 6000))
	}
	entries = append(entries, "用户回复 · 跳过第二项")
	if got := contextWindow(entries, 68000); !strings.HasSuffix(got, entries[len(entries)-1]) || len([]rune(got)) > 68020 {
		t.Fatal("lost decision")
	}
}
func TestTransientRetryAndToolBudget(t *testing.T) {
	a := appFor(t)
	e := a.Agent
	var count atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		i := count.Add(1)
		if i == 1 {
			http.Error(w, "temporary", 503)
			return
		}
		call := functionCall{"set_plan", `{"steps":["起草","交付"]}`}
		if i > 2 {
			call = functionCall{"finish", `{"result":"这是完成的草稿。"}`}
		}
		send(w, 200, mapping{"choices": []mapping{{"message": mapping{"tool_calls": []mapping{{"function": call}}}}}})
	}))
	defer up.Close()
	a.baseURL = up.URL
	w := sampleWork("custom")
	w.Goal = "起草一段介绍"
	j, _ := e.queue(w, "", "fake-key-for-test")
	e.executeNext(context.Background())
	j, _ = e.load(j.ID)
	if j.Status != "done" || j.Rounds != 3 || count.Load() != 3 {
		t.Fatal(j)
	}
	j.WebCalls = 6
	if _, _, err := e.web(context.Background(), j, "fake-key-for-test", "search", args{Query: "example"}); err == nil || count.Load() != 3 {
		t.Fatal("exceeded cap", err)
	}
}
