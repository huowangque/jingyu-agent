package assistant

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	bolt "go.etcd.io/bbolt"
)

// Only new, reversible records may be written without a second confirmation.
// Their record IDs and exact revisions form the receipt for a one-step undo.
type Receipt struct {
	ID      string `json:"id"`
	Kind    string `json:"kind"`
	Label   string `json:"label"`
	Version string `json:"version"`
	Date    string `json:"date,omitempty"`
	Time    string `json:"time,omitempty"`
}

func (j *Job) stage(changes []Change) bool {
	if j.Work.ReadOnly || !j.Work.Auto || !j.Work.Access.Agenda || len(changes)+len(j.Staged) > 10 {
		return false
	}
	for _, c := range changes {
		if c.CheckTime || c.Action != "add_task" || sensitive.MatchString(c.Text) {
			return false
		}
	}
	j.Staged = append(j.Staged, changes...)
	j.add("stage", "已提取跟进事项", fmt.Sprintf("准备核对 %d 项新增待办，交付时去重并保存。", len(changes)))
	return true
}

func pickSlot(now time.Time, occupied []personal) (string, string) {
	busy := []time.Time{}
	for _, t := range occupied {
		if !t.Done && t.Time != "" {
			if at, err := time.ParseInLocation("2006-01-02 15:04", t.Date+" "+t.Time, now.Location()); err == nil {
				busy = append(busy, at)
			}
		}
	}
	for i := 1; i <= 14; i++ {
		d := now.AddDate(0, 0, i)
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		for _, h := range []int{9, 10, 11, 14, 15, 16, 17} {
			at := time.Date(d.Year(), d.Month(), d.Day(), h, 0, 0, 0, d.Location())
			free := true
			for _, t := range busy {
				if at.Sub(t).Abs() < time.Hour {
					free = false
					break
				}
			}
			if free {
				return at.Format("2006-01-02"), at.Format("15:04")
			}
		}
	}
	return "", ""
}

func outputName(o Output) string {
	ext := map[string]string{"markdown": "md", "csv": "csv", "text": "txt"}[o.Format]
	if strings.HasSuffix(strings.ToLower(o.Name), "."+ext) {
		return o.Name
	}
	return o.Name + "." + ext
}
func (e *Engine) deliver(j *Job) error {
	if len(j.Receipts) > 0 {
		return nil
	}
	if !j.Work.Archive && !j.Work.Follow && len(j.Staged) == 0 {
		return nil
	}
	if len(j.Outputs) == 0 && j.Work.Archive && j.Result != "" {
		if err := j.file(shorten(j.Goal, 50), "markdown", j.Result); err != nil {
			return err
		}
	}
	now := localNow(j.Work)
	prepared := []Edit{}
	notes := []Receipt{}
	// Stable per-run IDs make re-entry after process termination idempotent.
	if j.Work.Archive {
		for i, o := range j.Outputs {
			name := outputName(o)
			id := fmt.Sprintf("document_%s_%d", j.ID, i)
			body := jsonify(mapping{"name": name, "text": o.Content, "active": true, "generated": true, "origin": j.ID})
			prepared = append(prepared, Edit{ID: id, Kind: "document", Data: body})
			notes = append(notes, Receipt{ID: id, Kind: "document", Label: name})
		}
	}
	var occupied []personal
	if j.Work.Access.Agenda && (j.Work.Follow || len(j.Staged) > 0) {
		occupied = e.scopedPersonal(j.Work.Scope, "task", "", 3000)
	}
	followName := "跟进：" + shorten(j.Goal, 62)
	if len(j.Outputs) > 0 {
		followName = "跟进：" + shorten(j.Outputs[0].Name, 62)
	}
	candidates := append([]Change(nil), j.Staged...)
	if j.Work.Follow && !j.Work.ReadOnly && len(candidates) == 0 && len(j.Decided) == 0 && j.Mode != "digest" {
		candidates = append(candidates, Change{Action: "add_task", Text: followName})
	}
	skipped := 0
	for i, c := range candidates {
		if !j.Work.Access.Agenda || c.Action != "add_task" {
			return ErrEdit
		}
		dupe := false
		for _, t := range occupied {
			if !t.Done && strings.EqualFold(strings.TrimSpace(t.Text), strings.TrimSpace(c.Text)) && (c.Date == "" || c.Date == t.Date && c.Time == t.Time) {
				dupe = true
				break
			}
		}
		if dupe {
			skipped++
			continue
		}
		if c.Date == "" && j.Work.Follow {
			c.Date, c.Time = pickSlot(now, occupied)
		}
		if j.Mode != "reminder" && c.Date != "" && c.Time != "" {
			busy := false
			for _, t := range occupied {
				if !t.Done && t.Date == c.Date && t.Time == c.Time {
					busy = true
					break
				}
			}
			if busy || c.Date+" "+c.Time <= now.Format("2006-01-02 15:04") {
				j.add("conflict", "保留原文，时间待核对", c.Text+" · "+c.Date+" "+c.Time+" 有冲突或已经过去，已作为无时间待办。")
				c.Time = ""
				c.Date = ""
			}
		}
		id := fmt.Sprintf("task_%s_%d", j.ID, i)
		label := j.Goal
		if len(j.Outputs) > 0 {
			label = outputName(j.Outputs[0])
		}
		t := personal{Text: c.Text, Date: c.Date, Time: c.Time, Note: "来自小鲸任务 · " + label}
		prepared = append(prepared, Edit{ID: id, Kind: "task", Data: marshalItem(t)})
		notes = append(notes, Receipt{ID: id, Kind: "task", Label: t.Text, Date: t.Date, Time: t.Time})
		occupied = append(occupied, t)
	}
	if skipped > 0 {
		j.add("verify", "已跳过重复事项", fmt.Sprintf("%d 项待办已存在", skipped))
	}
	if len(prepared) == 0 {
		return nil
	}
	// Finalize the job and all its records in the same database transaction.
	err := e.store.db.Update(func(tx *bolt.Tx) error {
		for i, p := range prepared {
			old, err := lookup(tx, p.ID)
			if err != nil {
				return err
			}
			if old.Version != "" {
				return ErrStale
			}
			it := Item{Scope: j.Work.Scope, ID: p.ID, Kind: p.Kind, Data: p.Data, At: instant(), Version: Secret()}
			if !validItem(it) {
				return ErrEdit
			}
			if err = write(tx, old, it); err != nil {
				return err
			}
			saved, err := lookup(tx, it.ID)
			if err != nil || saved.Version != it.Version {
				return errors.New("写入核验失败")
			}
			notes[i].Version = it.Version
		}
		j.Receipts = notes
		j.Staged = nil
		if len(j.Events) > 0 && j.Events[len(j.Events)-1].Tool == "finish" {
			j.Events = j.Events[:len(j.Events)-1]
		}
		for _, n := range notes {
			if n.Kind == "document" {
				j.add("archive", "报告已归档到资料库", n.Label)
			} else {
				j.add("follow", "已建立跟进待办", strings.TrimSpace(n.Date+" "+n.Time+" "+n.Label))
			}
		}
		j.finish(j.Result)
		return persist(tx.Bucket(system), j)
	})
	if err != nil {
		j.Receipts = nil
		return err
	}
	if e.api.Link != nil {
		e.api.Link.Kick()
	}
	return nil
}

func (e *Engine) undoDelivery(j *Job) error {
	if j.Status != "done" || len(j.Receipts) == 0 {
		return ErrEdit
	}
	var keep []Receipt
	count := 0
	err := e.store.db.Update(func(tx *bolt.Tx) error {
		for _, r := range j.Receipts {
			old, err := lookup(tx, r.ID)
			if err != nil {
				return err
			}
			if old.Scope != j.Work.Scope {
				return ErrEdit
			}
			if old.Version != r.Version {
				if string(old.Data) != "null" {
					keep = append(keep, r)
				}
				continue
			}
			del := Item{Scope: j.Work.Scope, ID: old.ID, Kind: old.Kind, Data: json.RawMessage("null"), At: max(instant(), old.At+1), Version: Secret()}
			if err = write(tx, old, del); err != nil {
				return err
			}
			count++
		}
		j.Receipts = nil
		j.add("undo", "已撤销自动写入", fmt.Sprintf("撤销了 %d 项，保留了 %d 项后续修改过的记录。", count, len(keep)))
		return persist(tx.Bucket(system), j)
	})
	if err == nil && e.api.Link != nil {
		e.api.Link.Kick()
	}
	return err
}

func docKey(data []byte) string { sum := sha256.Sum256(data); return hex.EncodeToString(sum[:8]) }

// A watched library processes new user imports, not the Agent's own reports.
// Save the checkpoint together with the new job. No repeating feedback loop.
func (e *Engine) watch(r Routine, now time.Time) {
	if r.Work.Mode != "digest" || !r.Work.Access.Library {
		return
	}
	delta, err := e.store.Changes(r.Cursor)
	if err != nil || len(delta.Items) == 0 {
		return
	}
	files := []InputFile{}
	start := r.Cursor
	size := 0
	err = e.store.db.Update(func(tx *bolt.Tx) error {
		for _, d := range delta.Items {
			current, err := lookup(tx, d.ID)
			if err != nil {
				return err
			}
			if current.Version != d.Version {
				return ErrStale
			}
			var doc struct {
				Name, Text                 string
				Generated, Active, Clipped bool
			}
			if d.Scope == r.Work.Scope && d.Kind == "document" && json.Unmarshal(d.Data, &doc) == nil && doc.Active && !doc.Generated && doc.Text != "" && !strings.HasPrefix(d.ID, "document_job_") {
				hash := "watch/" + r.ID + "/" + docKey([]byte(doc.Text))
				if tx.Bucket(system).Get([]byte(hash)) == nil {
					if len(files) >= 5 || len(files) > 0 && size+len(d.Data) > 820000 {
						break
					}
					size += len(d.Data)
					if err = tx.Bucket(system).Put([]byte(hash), []byte("done")); err != nil {
						return err
					}
					if len(doc.Text) > 750000 {
						doc.Clipped = true
						doc.Text = shorten(doc.Text, 100000)
					}
					files = append(files, InputFile{Name: doc.Name, Content: doc.Text, Clipped: doc.Clipped})
				}
			}
			r.Cursor = current.Seq
		}
		if len(files) > 0 {
			work := r.Work
			work.Files = files
			work.Access.Library = false
			job := makeJob(work, r.ID)
			job.add("watch", "检测到新资料", fmt.Sprintf("已接收 %d 份新文件", len(files)))
			if err := persist(tx.Bucket(system), job); err != nil {
				return err
			}
			r.Last = now.UnixMilli()
		}
		if r.Cursor == start {
			return nil
		}
		return tx.Bucket(system).Put([]byte("routine/"+r.ID), jsonify(r))
	})
	if err == nil && len(files) > 0 {
		e.poke()
	}
}

func (e *Engine) checkpoint() uint64 {
	var n uint64
	_ = e.store.db.View(func(tx *bolt.Tx) error { n = tx.Bucket(journal).Sequence(); return nil })
	return n
}
