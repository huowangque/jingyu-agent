package assistant

import (
	"context"
	"encoding/json"
	"time"
)

// Due returns newly due desktop alerts in the local time zone. On wake it
// allows a 20-minute grace period but does not replay old events.
func Due(tasks []Reminder, now time.Time, seen map[string]string) []Reminder {
	due := []Reminder{}
	active := map[string]bool{}
	for _, t := range tasks {
		key := t.Date + " " + t.Time
		active[t.ID] = true
		if t.Done || seen[t.ID] == key {
			continue
		}
		at, err := time.ParseInLocation("2006-01-02 15:04", key, now.Location())
		if err == nil && !at.After(now) && now.Sub(at) < 20*time.Minute {
			due = append(due, t)
			seen[t.ID] = key
		}
	}
	for id := range seen {
		if !active[id] {
			delete(seen, id)
		}
	}
	return due
}

func WatchReminders(ctx context.Context, s *Store, show func(string)) {
	seen := map[string]string{}
	_ = json.Unmarshal(s.Local("alerted"), &seen)
	if seen == nil {
		seen = map[string]string{}
	}
	tick := time.NewTicker(12 * time.Second)
	defer tick.Stop()
	for {
		before := len(seen)
		tasks := Due(s.Reminders(), time.Now(), seen)
		for _, task := range tasks {
			show(task.Owner + "  ·  " + task.Time + "  " + task.Text)
		}
		if before != len(seen) || len(tasks) > 0 {
			data, _ := json.Marshal(seen)
			_ = s.SaveLocal("alerted", data)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// When a host wakes after several recurring occurrences, use only the most
// recent scheduled time. A once-only reminder retains its original date.
func lastOccurrence(r Routine, now time.Time) time.Time {
	first := time.UnixMilli(r.Next)
	if r.Cadence == "once" {
		return first
	}
	if next, err := nextOccurrence(r, now.AddDate(0, 0, -8)); err == nil && next.After(first) {
		first = next
	}
	for i := 0; i < 9; i++ {
		next, err := nextOccurrence(r, first)
		if err != nil || next.After(now) {
			break
		}
		first = next
	}
	return first
}

func (e *Engine) remind(j *Job) error {
	now := localNow(j.Work)
	due := now
	if j.DueAt != 0 {
		due = time.UnixMilli(j.DueAt).In(now.Location())
	}
	j.Plan = []string{"检查本次提醒的触发时间", "核对重复项并加入日程"}
	j.add("schedule", "提醒时间已到", due.Format("2006-01-02 15:04 MST"))
	if !j.Work.Auto || !j.Work.Access.Agenda || j.Work.ReadOnly {
		return ErrEdit
	}
	j.Staged = []Change{{Action: "add_task", Text: j.Work.Goal, Date: due.Format("2006-01-02"), Time: due.Format("15:04")}}
	j.finish("**" + due.Format("2006-01-02 15:04") + "**　" + j.Work.Goal)
	return nil
}
