package assistant

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func readNudges(t *testing.T, a *API) []Item {
	t.Helper()
	x, err := a.store.Changes(0)
	if err != nil {
		t.Fatal(err)
	}
	var list []Item
	for _, r := range x.Items {
		if strings.HasPrefix(r.ID, "turn_notice_") && string(r.Data) != "null" {
			list = append(list, r)
		}
	}
	return list
}
func TestAgendaInitiative(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2030, 3, 6, 9, 0, 0, 0, loc)
	a := appFor(t)
	e := a.Agent
	a.store.observeZone("Invalid/Zone")
	if len(a.store.Local("calendar-zone")) > 0 {
		t.Fatal("invalid time zone accepted")
	}
	a.store.observeZone("Asia/Shanghai")
	task := func(id, hour string) Edit {
		return Edit{ID: "task_" + id, Kind: "task", Data: jsonify(mapping{"text": id, "time": hour, "date": "2030-03-06"})}
	}
	if _, err := a.store.Commit([]Edit{task("a", "10:00"), task("b", "10:00"), task("other", "10:30")}); err != nil {
		t.Fatal(err)
	}
	e.tick(now.UTC())
	rows := readNudges(t, a)
	if len(rows) != 1 || !strings.Contains(string(rows[0].Data), "11:00") {
		t.Fatal("did not suggest the first free slot", len(rows))
	}
	if e.personal("task", "b", 1)[0].Time != "10:00" {
		t.Fatal("changed appointment without confirmation")
	}
	e.tick(now.Add(time.Minute))
	NewEngine(a).tick(now.Add(2 * time.Minute))
	if len(readNudges(t, a)) != 1 {
		t.Fatal("restart repeated conflict")
	}
	if _, err := a.store.Commit([]Edit{{ID: rows[0].ID, Kind: "turn", Expected: rows[0].Version, Data: json.RawMessage("null")}}); err != nil {
		t.Fatal(err)
	}
	e.tick(now.Add(4 * time.Minute))
	if len(readNudges(t, a)) > 0 {
		t.Fatal("deleted notice resurfaced")
	}
	e.tick(now.Add(22 * time.Minute))
	if rows = readNudges(t, a); len(rows) != 1 || !strings.Contains(string(rows[0].Data), "morning") {
		t.Fatal("missed morning")
	}
	e.tick(now.Add(49 * time.Minute))
	if len(readNudges(t, a)) != 2 {
		t.Fatal("missed upcoming appointment")
	}
	e.tick(now.Add(72 * time.Minute))
	e.tick(now.Add(3 * time.Hour))
	if len(readNudges(t, a)) > 3 {
		t.Fatal("more than 4 notices including tombstone")
	}
}
func TestInitiativeSettingsAndJob(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2030, 3, 6, 18, 0, 0, 0, loc)
	tasks := []personal{{ID: "task_1", Text: "周报", Date: "2030-03-06", Time: "14:15"}}
	p := initiativeSettings{Level: "high", Agent: true, Agenda: true}
	if got := agendaNudges(now, p, tasks); len(got) != 1 || got[0].Topic != "follow" {
		t.Fatal(got)
	}
	for _, at := range []int{0, 7, 22, 23} {
		if len(agendaNudges(time.Date(2030, 3, 6, at, 15, 0, 0, loc), p, tasks)) != 0 {
			t.Fatal("quiet hours", at)
		}
	}
	for _, prefs := range []initiativeSettings{{Level: "high", Agent: false, Agenda: true}, {Level: "quiet", Agent: true, Agenda: true}, {Level: "normal", Agent: true, Agenda: true}, {Level: "high", Agent: true, Agenda: false}} {
		if len(agendaNudges(now, prefs, tasks)) > 0 {
			t.Fatal("preference ignored", prefs)
		}
	}
	a := appFor(t)
	a.store.observeZone("Asia/Shanghai")
	j := makeJob(sampleWork("brief"), "routine_A")
	j.Status = "done"
	j.Unread = true
	j.Started = now.Add(-time.Minute).UnixMilli()
	if err := a.Agent.save(j); err != nil {
		t.Fatal(err)
	}
	// Persist stamps Updated using the wall clock. Replay just after completion.
	j.Updated = now.Add(-time.Second).UnixMilli()
	a.Agent.checkInitiative(now, Board{Jobs: []Summary{j.Summary}})
	a.Agent.checkInitiative(now.Add(time.Minute), Board{Jobs: []Summary{j.Summary}})
	rows := readNudges(t, a)
	if len(rows) != 1 || !strings.Contains(string(rows[0].Data), "今日简报") {
		t.Fatal("result notice", len(rows))
	}
}
func TestNoticeFormat(t *testing.T) {
	m := mapping{"role": "assistant", "id": "notice_test", "notice": mapping{"topic": "soon"}}
	it := Item{Kind: "turn", ID: "turn_notice_test", Data: jsonify(mapping{"messages": []mapping{m}})}
	if !validItem(it) {
		t.Fatal("notice rejected")
	}
	it.ID = "turn_other"
	if validItem(it) {
		t.Fatal("arbitrary standalone assistant message")
	}
	it.ID = "turn_notice_test"
	m["notice"] = mapping{"topic": "not-valid"}
	it.Data = jsonify(mapping{"messages": []mapping{m}})
	if validItem(it) {
		t.Fatal("unrecognized topic accepted")
	}
}
