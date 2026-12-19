package assistant

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const foxID = "a_121212121212121212121212"
const bearID = "a_141414141414141414141414"
const teamID = "group_232323232323232323232323"
const meetID = "round_343434343434343434343434"

func companyFixture(t *testing.T) *API {
	t.Helper()
	a := appFor(t)
	t.Cleanup(a.Agent.discussions.close)
	var edits []Edit
	for i, id := range []string{"", foxID, bearID} {
		p := identity{Name: []string{"小鲸", "知夏", "棕糖"}[i], Avatar: []string{"whale", "fox", "bear"}[i], Role: "公开分工" + fmt.Sprint(i), Model: "deepseek-flash", Effort: "high", Soul: "私有灵魂" + fmt.Sprint(i)}
		edits = append(edits, Edit{ID: profileKey(id), Scope: id, Kind: "profile", Data: jsonify(p)})
		edits = append(edits, Edit{ID: "turn_" + id + "sample", Scope: id, Kind: "turn", Data: jsonify(mapping{"messages": []mapping{{"id": "msg_" + id + "sample", "role": "user", "text": "私聊" + fmt.Sprint(i)}}})})
	}
	for i, id := range []string{"", foxID, bearID, sharedSpace} {
		for _, kind := range []string{"task", "memory", "document"} {
			tag := fmt.Sprint(i)
			r := personal{Text: kind + "内容" + tag, Name: kind + tag, Active: true, Category: "灵魂", Date: time.Now().In(time.FixedZone("CST", 28800)).Format(time.DateOnly)}
			edits = append(edits, Edit{ID: kind + "_" + tag, Scope: id, Kind: kind, Data: jsonify(r)})
		}
	}
	edits = append(edits, Edit{ID: teamID, Scope: teamID, Kind: "group", Data: jsonify(discussionGroup{Name: "产品讨论", Guide: "跨部门核查", Members: []string{"", foxID}, Depth: 3})})
	edits = append(edits, Edit{ID: "common", Scope: sharedSpace, Kind: "common", Data: jsonify(commonProfile{Name: "测试公司", Soul: "明确划分建议和事实", Enabled: true})})
	if _, err := a.store.Commit(edits); err != nil {
		t.Fatal(err)
	}
	return a
}
func TestCompanyIsolationAndSync(t *testing.T) {
	a := companyFixture(t)
	secondary := appFor(t)
	delta, err := a.store.Changes(0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := secondary.store.Merge(delta.Items); err != nil {
		t.Fatal(err)
	}
	for _, app := range []*API{a, secondary} {
		e := app.Agent
		if len(e.memberScopes()) != 3 {
			t.Fatal("missing member")
		}
		for i, scope := range []string{"", foxID, bearID} {
			if len(e.scopedPersonal(scope, "memory", "", 20)) != 2 {
				t.Fatal("shared memory not projected")
			}
			if e.sharedSoul() != "明确划分建议和事实" {
				t.Fatal("missing common rules")
			}
			for _, kind := range []string{"task", "document"} {
				values := e.scopedPersonal(scope, kind, "", 30)
				if len(values) != 1 || values[0].Text != kind+"内容"+fmt.Sprint(i) {
					t.Fatal("private workspace mismatch", scope, kind)
				}
			}
			for j := 0; j < 3; j++ {
				_, err = e.dataFor(scope, "document_"+fmt.Sprint(j))
				if (err == nil) != (i == j) {
					t.Fatal("direct-id read escaped space")
				}
			}
		}
		if _, err = e.prepareFor(foxID, []Change{{ID: "task_0", Action: "complete_task"}}, Grants{Agenda: true}); err == nil {
			t.Fatal("changed another member's task")
		}
		r, _ := e.scopedData("document_1")
		if _, err := app.store.Commit([]Edit{{Scope: sharedSpace, ID: r.ID, Kind: r.Kind, Data: r.Data, Expected: r.Version}}); err == nil {
			t.Fatal("rewrote scope in place")
		}
		r.Scope = sharedSpace
		r.Version = Secret()
		r.At++
		if _, err := app.store.Merge([]Item{r.Item}); err == nil {
			t.Fatal("remote rewrote scope")
		}
		for _, invalid := range []Edit{
			{ID: "profile_" + foxID, Kind: "profile", Scope: bearID, Data: []byte(`{"name":"越界"}`)},
			{ID: "memory_secret", Kind: "memory", Scope: teamID, Data: []byte(`{"text":"越界"}`)},
			{ID: "turn_ignored", Kind: "turn", Scope: sharedSpace, Data: []byte(`{"messages":[{"id":"abc","role":"user"}]}`)},
			{ID: "document_bad", Kind: "document", Scope: "../outside", Data: []byte(`{"text":"越界"}`)},
			{ID: "group_aaaaaaaaaaaaaaaaaaaaaaaa", Kind: "group", Scope: "group_aaaaaaaaaaaaaaaaaaaaaaaa", Data: jsonify(discussionGroup{Name: "小组", Depth: 1, Members: []string{foxID, foxID}})},
		} {
			if _, err = app.store.Commit([]Edit{invalid}); err == nil {
				t.Fatal("invalid scope", invalid.ID)
			}
		}
	}
}
func TestCompanyReceiptsAndWorkspaces(t *testing.T) {
	a := companyFixture(t)
	e := a.Agent
	w := sampleWork("digest")
	w.Scope = foxID
	w.InChat = true
	w.Builtin = true
	w.Access = Grants{Library: true}
	w.Archive = true
	job := expectWork(t, e, w, "")
	if job.Status != "done" || !strings.Contains(job.Result, "document内容1") || strings.Contains(job.Result, "document内容0") || len(job.Receipts) != 1 {
		t.Fatalf("unexpected digest %+v", job)
	}
	for _, id := range []string{"turn_" + job.ID, job.Receipts[0].ID} {
		got, _ := e.scopedData(id)
		if got.Scope != foxID || got.Kind == "" {
			t.Fatal("receipt outside space", id)
		}
	}
	for _, scope := range []string{"", bearID} {
		for _, action := range []string{"detail", "delete", "undo-delivery", "retry"} {
			if _, err := e.command(Command{Scope: scope, Action: action, ID: job.ID}, ""); err == nil {
				t.Fatal("cross-space operation", action)
			}
		}
		view, _ := e.command(Command{Action: "board", Scope: scope}, "")
		if len(view.(Board).Jobs) != 0 {
			t.Fatal("board outside space")
		}
	}
	if _, err := e.command(Command{Scope: foxID, Action: "undo-delivery", ID: job.ID}, ""); err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{"", bearID, sharedSpace} {
		w.ReadSpace = &source
		w.Archive = false
		w.InChat = false
		w.ReadOnly = true
		target := map[string]string{"": "0", bearID: "2", sharedSpace: "3"}[source]
		got := expectWork(t, e, w, "")
		if got.Status != "done" || !strings.Contains(got.Result, "document内容"+target) || strings.Contains(got.Result, "document内容1") {
			t.Fatal("wrong cross read", got.Error, got.Result)
		}
		if _, err := e.command(Command{Scope: foxID, Action: "retry", ID: got.ID}, ""); err == nil {
			t.Fatal("reused cross-space grant")
		}
		if _, err := e.queue(w, "routine", ""); err == nil {
			t.Fatal("scheduled foreign data access")
		}
		if _, err := e.command(Command{Action: "schedule", Scope: foxID, Routine: Routine{Work: w, Cadence: "daily", Time: "08:00"}}, ""); err == nil {
			t.Fatal("accepted repeat")
		}
		for _, modify := range []func(*Work){
			func(v *Work) { v.Access.Memory = true }, func(v *Work) { v.Auto = true }, func(v *Work) { v.Access.Web = true }, func(v *Work) { v.Follow = true }, func(v *Work) { v.Archive = true }, func(v *Work) { v.InChat = true }, func(v *Work) { v.ReadOnly = false }, func(v *Work) { v.Access.Agenda = true },
		} {
			bad := w
			modify(&bad)
			if _, err := e.queue(bad, "", ""); err == nil {
				t.Fatal("unsafe cross-space task")
			}
		}
	}
}
func TestCompanyLocalFolderBoundaries(t *testing.T) {
	a := companyFixture(t)
	a.opts.FilesRoot = t.TempDir()
	e := a.Agent
	ids := []string{"", foxID, bearID, sharedSpace}
	for i, id := range ids {
		root, err := e.workFolder(id)
		if err != nil {
			t.Fatal(err)
		}
		err = root.WriteFile("budget.txt", []byte("budget"+fmt.Sprint(i)), 0600)
		root.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
	for i, id := range ids {
		files, err := e.listFilesFor(id)
		value, readErr := e.readFileFor(id, "budget.txt")
		if err != nil || len(files) != 1 || readErr != nil || value != "budget"+fmt.Sprint(i) {
			t.Fatal("folder isolation", id)
		}
	}
	if f, err := e.workFolder("../outside"); err == nil {
		f.Close()
		t.Fatal("invalid folder")
	}
	scope := "a_131313131313131313131313"
	if err := os.Symlink(t.TempDir(), filepath.Join(a.opts.FilesRoot, ".xj-"+scope)); err == nil {
		if f, err := e.workFolder(scope); err == nil {
			f.Close()
			t.Fatal("followed link")
		}
	}
	w := sampleWork("digest")
	w.Scope = foxID
	w.Builtin = true
	src := ""
	w.ReadSpace = &src
	w.Access = Grants{Folder: true}
	w.ReadOnly = true
	j := expectWork(t, e, w, "")
	if !strings.Contains(j.Result, "budget0") || strings.Contains(j.Result, "budget1") {
		t.Fatal("wrong folder material")
	}
}

func waitMeeting(t *testing.T, e *Engine, d discussionRequest) discussionRound {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		item, err := e.discuss("discussion-status", d, "")
		if err != nil {
			t.Fatal(err)
		}
		var r discussionRound
		if err = json.Unmarshal(item.(Item).Data, &r); err != nil {
			t.Fatal(err)
		}
		if r.Status != "running" {
			return r
		}
		time.Sleep(time.Millisecond * 5)
	}
	t.Fatal("discussion timed out")
	return discussionRound{}
}
func TestCompanyDebateOnlyReceivesConsentedData(t *testing.T) {
	a := companyFixture(t)
	e := a.Agent
	var counter atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := int(counter.Add(1))
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/chat/completions" || r.Header.Get("Authorization") != "Bearer test-key-fixture" {
			t.Error("unexpected target")
		}
		for _, fragment := range []string{"私有灵魂", "私聊0", "私聊1", "私聊2", "document内容0", "task内容2", "memory内容1", "memory内容2", "memory内容0", "棕糖", "\"tools\":"} {
			if strings.Contains(string(body), fragment) {
				t.Errorf("unexpected private data or capability: %s", fragment)
			}
		}
		for _, expected := range []string{"知夏", "产品预算", "公开分工0", "明确划分建议和事实", "memory内容3", "公开分工1", "本轮指定材料"} {
			if !strings.Contains(string(body), expected) {
				t.Error("missing", expected)
			}
		}
		if n > 1 && !strings.Contains(string(body), fmt.Sprintf("方案计数%d", n-1)) {
			t.Error("previous speaker was not heard")
		}
		if n == 5 && !strings.Contains(string(body), "作为主持人") {
			t.Error("no synthesis")
		}
		send(w, 200, mapping{"usage": mapping{"prompt_tokens": 14, "completion_tokens": 11}, "choices": []mapping{{"finish_reason": "stop", "message": mapping{"content": fmt.Sprintf("方案计数%d", n)}}}})
	}))
	defer srv.Close()
	a.baseURL = srv.URL
	first := foxID
	d := discussionRequest{Group: teamID, Round: meetID, First: &first, Topic: "商量一下产品预算", Cite: "经用户授权 · 1 段", Excerpt: "本轮指定材料"}
	if _, err := e.discuss("discuss", d, "test-key-fixture"); err != nil {
		t.Fatal(err)
	}
	r := waitMeeting(t, e, d)
	if r.Status != "done" || r.Posts[0].Member != foxID || len(r.Posts) != 5 || r.Posts[2].Phase != "response" || r.Posts[4].Phase != "summary" || counter.Load() != 5 {
		t.Fatalf("discussion failed %+v", r)
	}
	if strings.Contains(string(jsonify(r)), "本轮指定材料") || e.groupHistory(teamID, "") != "" {
		t.Fatal("reused one-time reference")
	}
	if _, err := e.discuss("discuss", d, "test-key-fixture"); err == nil {
		// An in-flight duplicate may return its existing item, never a second execution.
		e.discussions.wg.Wait()
	}
	if counter.Load() != 5 {
		t.Fatal("replayed meeting")
	}
}
func TestCompanyCanEndDebate(t *testing.T) {
	for _, action := range []string{"discussion-stop", "discussion-conclude"} {
		t.Run(action, func(t *testing.T) {
			a := companyFixture(t)
			e := a.Agent
			started := make(chan struct{})
			release := make(chan struct{})
			var count atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if count.Add(1) == 1 {
					close(started)
					select {
					case <-release:
					case <-r.Context().Done():
					case <-time.After(2 * time.Second):
					}
				}
				send(w, 200, mapping{"choices": []mapping{{"message": mapping{"content": "已给出选项"}}}})
			}))
			defer srv.Close()
			a.baseURL = srv.URL
			d := discussionRequest{Group: teamID, Round: meetID, Topic: "如何安排周末"}
			if _, err := e.discuss("discuss", d, "test-key-fixture"); err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-time.After(time.Second):
				t.Fatal("not started")
			}
			another := d
			another.Round = "round_888888888888888888888888"
			if _, err := e.discuss("discuss", another, "test-key-fixture"); err == nil {
				t.Fatal("concurrent same group")
			}
			if _, err := e.discuss(action, d, ""); err != nil {
				t.Fatal(err)
			}
			close(release)
			result := waitMeeting(t, e, d)
			if action == "discussion-stop" && result.Status != "stopped" {
				t.Fatal("not stopped")
			}
			if action == "discussion-conclude" && (result.Status != "done" || len(result.Posts) != 2 || result.Posts[1].Phase != "summary") {
				t.Fatalf("not summarized: %+v", result)
			}
		})
	}
}
func TestCompanyToolBoundary(t *testing.T) {
	a := companyFixture(t)
	e := a.Agent
	w := sampleWork("custom")
	w.Scope = foxID
	w.Access.Library = true
	j := makeJob(w, "")
	j.Plan = []string{"核对"}
	for _, id := range []string{"document_0", "document_2", "document_3"} {
		if _, err := e.invoke(context.Background(), j, "", functionCall{"read_file", string(jsonify(mapping{"id": id}))}); err == nil {
			t.Fatal("guessed foreign file id")
		}
	}
	if _, err := e.invoke(context.Background(), j, "", functionCall{"read_file", `{"id":"document_1"}`}); err != nil {
		t.Fatal(err)
	}
}

func TestCompanyLegacyTabProjection(t *testing.T) {
	a := companyFixture(t)
	var last uint64
	for _, version := range []string{"", "1", "2"} {
		r := httptest.NewRequest(http.MethodGet, "/api/state?after=0", nil)
		if version != "" {
			r.Header.Set("X-Xiaojing-Protocol", version)
		}
		res := httptest.NewRecorder()
		a.state(res, r)
		var page struct {
			Delta Delta `json:"delta"`
		}
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &page) != nil || len(page.Delta.Items) == 0 {
			t.Fatal("missing records", version)
		}
		scoped := false
		for _, item := range page.Delta.Items {
			if item.Scope != "" {
				scoped = true
			}
		}
		if scoped != (version == "2") || last != 0 && last != page.Delta.Cursor {
			t.Fatal("scope protection or pagination failed", version)
		}
		last = page.Delta.Cursor
	}
}

func TestCompanyReminderOwnerAndArchive(t *testing.T) {
	a := companyFixture(t)
	for i, scope := range []string{"", foxID, bearID, sharedSpace} {
		_, err := a.store.Commit([]Edit{{ID: fmt.Sprintf("task_clock_%d", i), Kind: "task", Scope: scope, Data: jsonify(mapping{"date": "2031-02-10", "time": fmt.Sprintf("10:0%d", i), "text": "到点"})}})
		if err != nil {
			t.Fatal(err)
		}
	}
	list := a.store.Reminders()
	if len(list) != 4 {
		t.Fatal("missing reminders", len(list))
	}
	for i, owner := range []string{"小鲸", "知夏", "棕糖", "团队共享"} {
		if list[i].Owner != owner {
			t.Fatal("reminder owner", i, list[i].Owner)
		}
	}
	current, _ := a.Agent.scopedData(profileKey(bearID))
	if _, err := a.store.Commit([]Edit{{ID: current.ID, Kind: "profile", Scope: bearID, Expected: current.Version, Data: jsonify(identity{Name: "棕糖", Archived: true})}}); err != nil {
		t.Fatal(err)
	}
	if reminders := a.store.Reminders(); len(reminders) != 3 || reminders[2].Owner != "团队共享" {
		t.Fatal("archive did not suppress alerts")
	}
}

func TestCompanyLivePermissionChanges(t *testing.T) {
	a := companyFixture(t)
	e := a.Agent
	set := func(id string, value any) {
		t.Helper()
		r, err := e.scopedData(id)
		if err != nil {
			t.Fatal(err)
		}
		_, err = a.store.Commit([]Edit{{Scope: r.Scope, Kind: r.Kind, ID: r.ID, Expected: r.Version, Data: jsonify(value)}})
		if err != nil {
			t.Fatal(err)
		}
	}
	set("common", commonProfile{Name: "公司", Soul: "保留但禁用", Enabled: false})
	if _, err := a.store.Commit([]Edit{{ID: "memory_shared", Kind: "memory", Scope: sharedSpace, Data: jsonify(personal{Active: true, Text: "共享知识", Category: "个人偏好"})}}); err != nil {
		t.Fatal(err)
	}
	rec := e.scopedPersonal(foxID, "memory", "", 20)
	if len(rec) != 2 || strings.Contains(string(jsonify(rec)), "memory内容3") || !strings.Contains(string(jsonify(rec)), "共享知识") || e.sharedSoul() != "" {
		t.Fatalf("wrong shared style projection: %v", rec)
	}
	w := sampleWork("brief")
	w.Scope = foxID
	w.Access.Memory = true
	j := makeJob(w, "")
	j.Plan = []string{"查询"}
	p, _ := e.identity(foxID)
	no := false
	p.Memory = &no
	set(profileKey(foxID), p)
	if _, err := e.invoke(context.Background(), j, "", functionCall{Name: "memory", Arguments: "{}"}); err == nil || j.Work.Access.Memory {
		t.Fatal("used saved memory grant")
	}
	prior := makeJob(w, "")
	prior.record("memory", "privileged observation")
	if e.refreshAccess(prior) == nil {
		t.Fatal("resumed with an observation after permission revoked")
	}
	p.Archived = true
	set(profileKey(foxID), p)
	queued := makeJob(w, "")
	queued.Driver = "local"
	if err := e.run(context.Background(), queued, ""); err == nil || !strings.Contains(err.Error(), "归档") {
		t.Fatal("archived identity still ran", err)
	}
}
