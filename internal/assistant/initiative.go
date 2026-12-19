package assistant

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	bolt "go.etcd.io/bbolt"
)

// Only a signed-in client supplies the personal calendar's IANA time zone.
// No autonomous model calls are needed for this pass. An offline Windows
// client and the server derive identical IDs for the same calendar signal.
func (s *Store) observeZone(name string) {
	if name == "" || len(name) > 80 || name == "Local" || string(s.Local("calendar-zone")) == name {
		return
	}
	if _, err := time.LoadLocation(name); err == nil {
		_ = s.SaveLocal("calendar-zone", []byte(name))
	}
}

type initiativeSettings struct {
	Agent    bool   `json:"agent"`
	Agenda   bool   `json:"agenda"`
	Nickname string `json:"nickname"`
	Level    string `json:"initiative"`
}
type nudge struct {
	Topic    string  `json:"topic"`
	Task     string  `json:"task,omitempty"`
	Revision string  `json:"revision,omitempty"`
	Date     string  `json:"date,omitempty"`
	Time     string  `json:"time,omitempty"`
	Text     string  `json:"-"`
	Key      string  `json:"-"`
	Job      mapping `json:"-"`
}

func (s *nudge) bind(t personal) {
	s.Task = t.ID
	s.Revision = t.version
}
func publicTitle(text string) string {
	if sensitive.MatchString(text) {
		return "一项待办"
	}
	return "「" + shorten(strings.Join(strings.Fields(text), " "), 52) + "」"
}
func slotAfter(day time.Time, after time.Time, booked []time.Time) (string, string) {
	// Suggest a free half hour. Only the user's edit dialog can save it.
	from := after.Add(30 * time.Minute)
	for ; from.Before(day.AddDate(0, 0, 1)) && from.Hour() < 22; from = from.Add(15 * time.Minute) {
		available := true
		for _, when := range booked {
			if delta := from.Sub(when); delta > -30*time.Minute && delta < 30*time.Minute {
				available = false
				break
			}
		}
		if available {
			return from.Format(time.DateOnly), from.Format("15:04")
		}
	}
	return "", ""
}

func agendaNudges(now time.Time, p initiativeSettings, tasks []personal) []nudge {
	if !p.Agenda || !p.Agent || p.Level == "quiet" || now.Hour() < 8 || now.Hour() >= 22 {
		return nil
	}
	today := now.Format(time.DateOnly)
	day := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	var open, past, timed []personal
	var booked []time.Time
	for _, t := range tasks {
		if t.Done || t.Date == "" || !validDate(t.Date) || t.Date > today {
			continue
		}
		if t.Date < today {
			past = append(past, t)
			continue
		}
		open = append(open, t)
		if validTime(t.Time) {
			timed = append(timed, t)
		}
	}
	sort.SliceStable(timed, func(i, j int) bool {
		if timed[i].Time == timed[j].Time {
			return timed[i].ID < timed[j].ID
		}
		return timed[i].Time < timed[j].Time
	})
	for _, t := range timed {
		at, _ := time.ParseInLocation("2006-01-02 15:04", t.Date+" "+t.Time, now.Location())
		booked = append(booked, at)
	}
	var out []nudge
	for i := 1; i < len(timed); i++ {
		prior, next := timed[i-1], timed[i]
		if !booked[i-1].After(now) || prior.Time != next.Time {
			continue
		}
		line := fmt.Sprintf("%s 的%s和%s撞时间了。", prior.Time, publicTitle(prior.Text), publicTitle(next.Text))
		date, hour := slotAfter(day, booked[i], booked)
		if hour != "" {
			line += "今天 " + hour + " 还有空，要把后面这件挪过去吗？"
		}
		x := nudge{Topic: "collision", Key: today + prior.ID + next.ID + prior.Time, Text: line, Date: date, Time: hour}
		x.bind(next)
		out = append(out, x)
	}
	if p.Level != "high" {
		return out
	}
	for i, t := range timed {
		until := booked[i].Sub(now)
		if until > 2*time.Minute && until <= 15*time.Minute {
			x := nudge{Topic: "soon", Key: today + t.ID + t.Time, Text: fmt.Sprintf("再过 %d 分钟就到 %s 了，别忘了%s。", int((until+time.Minute-1)/time.Minute), t.Time, publicTitle(t.Text))}
			x.bind(t)
			out = append(out, x)
		}
	}
	if len(open) == 0 && len(past) == 0 {
		return out
	}
	who := strings.TrimSpace(p.Nickname)
	if who != "" && !sensitive.MatchString(who) {
		who = shorten(who, 20) + "，"
	} else {
		who = ""
	}
	if now.Hour() < 11 && len(open) > 0 {
		line := fmt.Sprintf("%s早上好。今天有 %d 件事要处理。", who, len(open))
		upcoming := false
		for i, t := range timed {
			if booked[i].After(now) {
				line += "接下来是 " + t.Time + " 的" + publicTitle(t.Text) + "。"
				upcoming = true
				break
			}
		}
		if !upcoming {
			line += "可以先看看" + publicTitle(open[0].Text) + "。"
		}
		if len(past) > 0 {
			line += fmt.Sprintf("还有 %d 项逾期。", len(past))
		}
		out = append(out, nudge{Topic: "morning", Text: line, Key: today, Date: today})
	}
	var follow []personal
	for i, t := range timed {
		if now.Sub(booked[i]) >= 45*time.Minute {
			follow = append(follow, t)
		}
	}
	if now.Hour() >= 18 {
		for _, t := range open {
			if t.Time == "" {
				follow = append(follow, t)
			}
		}
	}
	follow = append(follow, past...)
	if now.Hour() >= 11 && len(follow) > 0 {
		sort.SliceStable(follow, func(i, j int) bool {
			if follow[i].Important != follow[j].Important {
				return follow[i].Important
			}
			return follow[i].Date > follow[j].Date
		})
		t := follow[0]
		// One daily follow-up. Never mark something complete or move it on inference.
		x := nudge{Topic: "follow", Key: today, Text: who + publicTitle(t.Text) + "还没划掉。已经办好了，还是需要改个时间？"}
		x.bind(t)
		out = append(out, x)
	}
	return out
}

// Store these as real assistant-only messages. A notice is idempotent across
// restarts, merges and deletion. A tombstone still counts as delivered.
func (e *Engine) postNudge(scope string, now time.Time, x nudge) bool {
	prefix := "turn_notice_" + now.Format("20060102") + "_"
	if scope != "" {
		prefix = "turn_notice_" + scope + "_" + now.Format("20060102") + "_"
	}
	id := prefix + "agenda_" + docKey([]byte(x.Topic+"\n"+x.Key))
	if x.Job != nil {
		id = "turn_notice_job_" + docKey([]byte(x.Key))
	}
	var delivered bool
	if err := e.store.db.View(func(tx *bolt.Tx) error { delivered = tx.Bucket(entries).Get([]byte(id)) != nil; return nil }); err != nil || delivered {
		return false
	}
	done := false
	err := e.store.db.Update(func(tx *bolt.Tx) error {
		old, err := lookup(tx, id)
		if err != nil || old.Version != "" {
			return err
		}
		if x.Job == nil {
			c := tx.Bucket(entries).Cursor()
			key := []byte(prefix + "agenda_")
			n := 0
			for k, data := c.Seek(key); bytes.HasPrefix(k, key); k, data = c.Next() {
				n++
				if n >= 4 {
					return nil
				}
				var rec row
				if json.Unmarshal(data, &rec) == nil && now.UnixMilli()-rec.At < (15*time.Minute).Milliseconds() {
					return nil
				}
			}
		}
		if x.Task != "" {
			ref, err := lookup(tx, x.Task)
			if err != nil || ref.Scope != scope || ref.Version != x.Revision || string(ref.Data) == "null" {
				return err
			}
		}
		if x.Job != nil {
			var current Summary
			jobID, _ := x.Job["id"].(string)
			if json.Unmarshal(tx.Bucket(system).Get([]byte("index/"+jobID)), &current) != nil || current.Scope != scope || !current.Unread || current.Status != x.Job["status"] {
				return nil
			}
		}
		m := mapping{"id": strings.TrimPrefix(id, "turn_"), "role": "assistant", "at": now.UnixMilli(), "text": x.Text, "origin": "local", "notice": x}
		if x.Job != nil {
			m["job"] = x.Job
		}
		item := Item{Scope: scope, ID: id, Kind: "turn", At: now.UnixMilli(), Data: jsonify(mapping{"messages": []mapping{m}}), Version: Secret()}
		if !validItem(item) {
			return ErrEdit
		}
		if err = write(tx, old, item); err != nil {
			return err
		}
		done = true
		return nil
	})
	if err != nil || !done {
		return false
	}
	if e.api.Link != nil {
		e.api.Link.Kick()
	}
	if x.Job == nil && e.api.opts.Notify != nil {
		who, _ := e.identity(scope)
		e.api.opts.Notify(who.Name+" · 日程", shorten(x.Text, 86))
	}
	return true
}

func (e *Engine) checkInitiative(stamp time.Time, board Board) {
	name := string(e.store.Local("calendar-zone"))
	if name == "" {
		return
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return
	}
	now := stamp.In(loc)
	if now.Hour() < 8 || now.Hour() >= 22 {
		return
	}
	for _, scope := range e.memberScopes() {
		e.initiativeFor(scope, stamp, now, loc, board.forMember(scope))
	}
}
func (e *Engine) initiativeFor(scope string, stamp, now time.Time, loc *time.Location, board Board) {
	record, err := e.scopedData(profileKey(scope))
	if err != nil {
		return
	}
	p := initiativeSettings{Agent: true, Agenda: true, Level: "high"}
	if record.Kind != "" && json.Unmarshal(record.Data, &p) != nil {
		return
	}
	if !p.Agent || p.Level == "quiet" {
		return
	}
	// Status notices are independent of calendar access. A job initiated
	// in chat already owns a receipt, so it gets no second completion post.
	hasBrief := false
	for _, summary := range board.Jobs {
		j := summary
		age := stamp.Sub(time.UnixMilli(j.Updated))
		if j.Schedule != "" && j.Mode == "brief" && time.UnixMilli(j.Started).In(loc).YearDay() == now.YearDay() && age < 24*time.Hour {
			hasBrief = true
		}
		if j.InChat || !j.Unread || age > 4*time.Hour || age < 0 || j.Mode == "reminder" || j.HandOff {
			continue
		}
		if j.Schedule == "" && (age < 2*time.Minute || age > 20*time.Minute) {
			continue
		}
		if j.Status != "done" && j.Status != "waiting" && j.Status != "failed" {
			continue
		}
		title := map[string]string{"domestic": "国内服务", "mail": "邮件简报", "browse": "网页阅读", "brief": "今日简报", "review": "每周复盘", "digest": "资料整理", "research": "调研", "organize": "文件整理"}[j.Mode]
		if title == "" {
			title = "你交代的任务"
		}
		text := title + "已经完成了。"
		if j.Status == "done" && j.Count > 0 {
			text = fmt.Sprintf("%s已经完成了，给你整理了 %d 份文件。", title, j.Count)
		}
		if j.Status == "waiting" {
			text = title + "有一步需要你确认，我已经暂停了。"
		}
		if j.Status == "failed" {
			text = title + "还没完成。我保留了执行记录，可以一起看看原因。"
		}
		x := nudge{Topic: "result", Key: j.ID + "|" + j.Status, Text: text, Job: mapping{"id": j.ID, "mode": j.Mode, "host": docKey([]byte(e.api.id)), "status": j.Status}}
		if e.postNudge(scope, now, x) {
			break
		}
	}
	if !p.Agenda {
		return
	}
	if e.api.Link != nil {
		peer := e.api.Link.state()
		if peer.Address != "" && peer.Last > 0 && stamp.Sub(time.UnixMilli(peer.Last)) < 2*time.Minute {
			return
		}
	}
	for _, item := range agendaNudges(now, p, e.scopedPersonal(scope, "task", "", 5000)) {
		if item.Topic == "morning" && hasBrief {
			continue
		}
		if e.postNudge(scope, now, item) {
			break
		}
	}
}
