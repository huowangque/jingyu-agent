package assistant

import (
	"context"
	"errors"
	"fmt"
	"strings"

	wb "xiaojing/internal/whalebrowser"
)

var errNavigating = errors.New("正在操作此页面，请稍后再试")
var errNotHeld = errors.New("此页面当前不由你接管，请刷新后重试")

// Reading is the local reader's checkpoint. Takeover never makes it lose the
// excerpts collected on earlier screens, or run a completed search again.
type Reading struct {
	Lines    []string `json:"lines"`
	Clicked  bool     `json:"clicked"`
	Searched bool     `json:"searched"`
}

func panelKey(scope string, i int) string { return fmt.Sprintf("panel-%s-%d", scope, i) }

// Called under the engine lock. A tab changes owners only after the durable
// job is saved and before the worker can start. No second browser is launched.
func (e *Engine) startFromPanel(cmd Command, key string) (*Job, error) {
	i := *cmd.Panel
	b := e.api.Browsers
	if i < 0 || i >= len(b.panel) || cmd.Revision == "" || cmd.Work.Mode != "browse" {
		return nil, ErrEdit
	}
	if !b.panel[i].TryLock() {
		return nil, errNavigating
	}
	defer b.panel[i].Unlock()
	session, err := b.get(panelKey(cmd.Scope, i), false)
	if err != nil {
		return nil, err
	}
	page := session.Snapshot()
	page.Image = nil
	if page.ID != cmd.Revision {
		return nil, wb.ErrStale
	}
	j, err := e.queueWithPage(cmd.Work, "", key, cmd.Panel, &page)
	if err != nil {
		return nil, err
	}
	b.mu.Lock()
	delete(b.sessions, panelKey(cmd.Scope, i))
	b.sessions[j.ID] = session
	b.mu.Unlock()
	return j, nil
}

// Reuse the starting tab if it is still free. Never overwrite a page opened
// by the user while the worker was browsing.
func (b *Browsers) finish(j *Job) {
	var candidates []int
	if j.Panel != nil {
		candidates = []int{*j.Panel}
	} else if j.Status == "done" && j.Mode == "browse" && j.Schedule == "" && j.Page != nil {
		// A fast chat request can complete before the user taps the whale.
		// Make the final page available without replacing an existing tab.
		candidates = []int{0, 1, 2}
	}
	for _, i := range candidates {
		if i < 0 || i >= len(b.panel) || !b.panel[i].TryLock() {
			continue
		}
		b.mu.Lock()
		current := b.sessions[panelKey(j.Scope, i)]
		if s := b.sessions[j.ID]; s != nil && !s.Closed() && (current == nil || current.Closed()) && b.starting[panelKey(j.Scope, i)] == nil {
			b.sessions[panelKey(j.Scope, i)] = s
			delete(b.sessions, j.ID)
			j.Panel = &i
			b.mu.Unlock()
			b.panel[i].Unlock()
			return
		}
		b.mu.Unlock()
		b.panel[i].Unlock()
	}
	b.release(j.ID)
}

func (e *Engine) pauseBrowser(j *Job) {
	if s, err := e.api.Browsers.get(j.ID, false); err == nil {
		if v := s.Snapshot(); v.ID != "" {
			v.Image = nil
			j.Page = &v
		}
	}
	j.Status = "waiting"
	j.HandOff = true
	j.Error = ""
	j.Pending = nil
	j.add("handoff", "你已接管浏览器", "小鲸已暂停，交还页面后将从当前位置继续。")
}
func (e *Engine) takeBrowser(j *Job) (bool, error) {
	if !j.Work.Access.Browser {
		return false, ErrEdit
	}
	if j.HandOff {
		return true, nil
	}
	if j.Status == "running" && e.active == j.ID && e.stop != nil {
		e.takeoverID = j.ID
		e.stop()
		return true, nil
	}
	if j.Status != "queued" {
		return false, errors.New("此任务已停止浏览")
	}
	e.pauseBrowser(j)
	return true, e.save(j)
}
func (e *Engine) resumeBrowser(j *Job, cmd Command) (bool, error) {
	if j.Status != "waiting" || !j.HandOff || !j.Work.Access.Browser {
		return false, errNotHeld
	}
	if j.Page != nil {
		if cmd.Revision == "" || cmd.Revision != j.Page.ID {
			return false, wb.ErrStale
		}
		j.Work.StartURL = j.Page.URL
	}
	if j.Driver == "deepseek" && e.ephemeral[j.ID] == "" && e.api.currentKey() == "" {
		return false, errors.New("请重新连接 DeepSeek，再交给小鲸")
	}
	j.HandOff = false
	j.Status = "queued"
	j.Unread = false
	j.add("handoff", "已交给小鲸", "从你交还的页面继续执行原任务")
	j.record("handoff", "用户已交还浏览器，请使用当前页面继续原任务，不重复完成的步骤。")
	if err := e.save(j); err != nil {
		return false, err
	}
	e.poke()
	return true, nil
}

// Browser navigation can be slow. Only serialize conflicting operations on
// the same task and do not hold the scheduler lock over network requests.
func (e *Engine) userBrowser(ctx context.Context, id string, op wb.Action) (wb.View, error) {
	var empty wb.View
	if !validID.MatchString(id) || op.Op == "close" || op.Op == "status" {
		return empty, ErrEdit
	}
	e.mu.Lock()
	if e.manual[id] {
		e.mu.Unlock()
		return empty, errNavigating
	}
	j, err := e.load(id)
	if err != nil || !j.HandOff || j.Status != "waiting" || !j.Work.Access.Browser {
		e.mu.Unlock()
		return empty, errNotHeld
	}
	if j.Page != nil && j.Page.ID != op.Revision {
		e.mu.Unlock()
		return empty, wb.ErrStale
	}
	if op.Op == "refresh" && j.Page != nil {
		op.Op = "open"
		op.URL = j.Page.URL
	}
	if op.Op == "open" {
		if _, err := wb.Parse(strings.TrimSpace(op.URL)); err != nil {
			e.mu.Unlock()
			return empty, err
		}
	}
	e.manual[id] = true
	e.mu.Unlock()
	defer func() { e.mu.Lock(); delete(e.manual, id); e.mu.Unlock() }()
	s, err := e.api.Browsers.get(id, op.Op == "open")
	if err != nil {
		return empty, err
	}
	view, err := s.Do(ctx, op)
	if err != nil {
		return empty, err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	j, err = e.load(id)
	if err != nil || !j.HandOff {
		return empty, errNotHeld
	}
	snapshot := view
	snapshot.Image = nil
	j.Page = &snapshot
	return view, e.save(j)
}
