package assistant

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	wb "xiaojing/internal/whalebrowser"
)

// A browser session has one owner at a time, either a panel or a job.
type Browsers struct {
	panel     [3]sync.Mutex
	spare     *starting
	starting  map[string]*starting
	mu        sync.Mutex
	sessions  map[string]*wb.Session
	launch    func(context.Context, http.RoundTripper) (*wb.Session, error)
	transport http.RoundTripper
	life      context.Context
	cancel    func()
}

func newBrowsers() *Browsers {
	ctx, cancel := context.WithCancel(context.Background())
	return &Browsers{starting: map[string]*starting{}, sessions: map[string]*wb.Session{}, launch: wb.Launch, life: ctx, cancel: cancel}
}

// Start Chromium off the shared lock. A slow launch in one tab must not
// hold up live frames, stop commands or navigation in another tab.
type starting struct {
	ready   chan struct{}
	session *wb.Session
	err     error
	cancel  context.CancelFunc
}

func (b *Browsers) launchLocked() *starting {
	ctx, cancel := context.WithCancel(b.life)
	slot := &starting{ready: make(chan struct{}), cancel: cancel}
	launch, rt := b.launch, b.transport
	go func() {
		slot.session, slot.err = launch(ctx, rt)
		if slot.err != nil || slot.session == nil {
			cancel()
		} else {
			go func() { <-slot.session.Done(); cancel() }()
		}
		close(slot.ready)
	}()
	return slot
}
func (b *Browsers) cleanLocked() {
	for key, v := range b.sessions {
		if v.Closed() {
			delete(b.sessions, key)
		}
	}
}

// Prepare at most one empty, short-lived, isolated process when the user
// opens a blank browser. No website is contacted before a request.
func (b *Browsers) prepare() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.cleanLocked()
	if b.spare != nil || b.life.Err() != nil || len(b.sessions)+len(b.starting) >= 7 {
		return
	}
	slot := b.launchLocked()
	b.spare = slot
	time.AfterFunc(75*time.Second, func() {
		b.mu.Lock()
		if b.spare != slot {
			b.mu.Unlock()
			return
		}
		b.spare = nil
		b.mu.Unlock()
		slot.cancel()
		<-slot.ready
		if slot.session != nil {
			slot.session.Close()
		}
	})
}
func (b *Browsers) get(id string, open bool) (*wb.Session, error) {
	b.mu.Lock()
	b.cleanLocked()
	if s := b.sessions[id]; s != nil {
		b.mu.Unlock()
		return s, nil
	}
	if !open || b.life.Err() != nil {
		b.mu.Unlock()
		return nil, wb.ErrClosed
	}
	slot := b.starting[id]
	if slot == nil {
		if len(b.sessions)+len(b.starting) >= 7 {
			b.mu.Unlock()
			return nil, errors.New("正在使用的浏览器过多，请先关闭不用的页面或结束已接管的任务")
		}
		if b.spare != nil {
			slot = b.spare
			b.spare = nil
		} else {
			slot = b.launchLocked()
		}
		b.starting[id] = slot
	}
	b.mu.Unlock()
	<-slot.ready
	b.mu.Lock()
	if b.starting[id] != slot {
		active := slot.session != nil && b.sessions[id] == slot.session
		b.mu.Unlock()
		if active {
			return slot.session, slot.err
		}
		if slot.session != nil {
			slot.session.Close()
		}
		return nil, wb.ErrClosed
	}
	delete(b.starting, id)
	if slot.err != nil || slot.session == nil || slot.session.Closed() {
		b.mu.Unlock()
		slot.cancel()
		if slot.session != nil {
			slot.session.Close()
		}
		if slot.err != nil {
			return nil, slot.err
		}
		return nil, wb.ErrClosed
	}
	b.sessions[id] = slot.session
	b.mu.Unlock()
	return slot.session, nil
}
func (b *Browsers) release(id string) {
	b.mu.Lock()
	s, slot := b.sessions[id], b.starting[id]
	delete(b.sessions, id)
	delete(b.starting, id)
	b.mu.Unlock()
	if slot != nil {
		slot.cancel()
	}
	if s != nil {
		s.Close()
	}
}
func (b *Browsers) Close() {
	b.cancel()
	b.mu.Lock()
	spare := b.spare
	b.spare = nil
	old := b.sessions
	b.sessions = make(map[string]*wb.Session)
	b.starting = make(map[string]*starting)
	b.mu.Unlock()
	if spare != nil {
		<-spare.ready
		if spare.session != nil {
			spare.session.Close()
		}
	}
	for _, s := range old {
		s.Close()
	}
}
func (a *API) browserEndpoint(w http.ResponseWriter, r *http.Request) {
	var op wb.Action
	if !read(w, r, 16384, &op) {
		return
	}
	a.controlPanel(w, r, "", op)
}
func (a *API) controlPanel(w http.ResponseWriter, r *http.Request, scope string, op wb.Action) {
	if op.Tab < 0 || op.Tab > 2 {
		problem(w, 400, "最多可以同时打开三个独立标签页")
		return
	}
	panel := panelKey(scope, op.Tab)
	if op.Op != "close" {
		a.Browsers.panel[op.Tab].Lock()
		defer a.Browsers.panel[op.Tab].Unlock()
	}
	if op.Op == "close" {
		a.Browsers.release(panel)
		send(w, 200, mapping{"ok": true})
		return
	}
	if op.Op == "prepare" {
		b := a.Browsers
		b.prepare()
		send(w, 200, mapping{"ok": true})
		return
	}
	if op.Op == "status" {
		result := mapping{"available": wb.EnginePath() != ""}
		tabs := []mapping{}
		for i := 0; i < 3; i++ {
			if s, err := a.Browsers.get(panelKey(scope, i), false); err == nil {
				v := s.Snapshot()
				if v.ID == "" {
					continue
				}
				tabs = append(tabs, mapping{"slot": i, "title": v.Title, "url": v.URL})
				if i == op.Tab {
					result["view"] = v
				}
			}
		}
		result["tabs"] = tabs
		send(w, 200, result)
		return
	}
	if op.Op == "open" {
		if _, err := wb.Parse(op.URL); err != nil {
			problem(w, 400, err.Error())
			return
		}
	}
	session, err := a.Browsers.get(panel, op.Op == "open")
	if err != nil {
		problem(w, 400, err.Error())
		return
	}
	view, err := session.Do(r.Context(), op)
	if err != nil {
		problem(w, 400, err.Error())
		return
	}
	send(w, 200, view)
}
func (e *Engine) browserStep(ctx context.Context, j *Job, op wb.Action) (string, string, error) {
	if !j.Work.Access.Browser || j.Work.StartURL == "" {
		return "", "", errors.New("没有授权浏览器起始页")
	}
	if j.BrowserSteps >= 10 {
		return "", "", errors.New("单次任务最多操作浏览器 10 次")
	}
	if ctx.Err() != nil {
		return "", "", ctx.Err()
	}
	if op.Op == "open" && j.Page != nil && j.BrowserSteps == 0 {
		op.Op = "read"
	}
	if op.Op == "open" {
		op.URL = j.Work.StartURL
	}
	if op.Op == "" {
		op.Op = "read"
	}
	if op.Op != "open" && op.Op != "read" && op.Op != "click" && op.Op != "down" && op.Op != "up" && op.Op != "find" && op.Op != "back" && op.Op != "forward" && op.Op != "search" {
		return "", "", ErrEdit
	}
	if op.Op == "search" && (strings.TrimSpace(op.Query) == "" || !strings.Contains(j.Work.Goal, op.Query) || sensitive.MatchString(op.Query)) {
		return "", "", errors.New("只允许使用用户在任务目标中写明的站内搜索词")
	}
	s, err := e.api.Browsers.get(j.ID, true)
	if err != nil {
		return "", "", err
	}
	if s.Snapshot().ID == "" && op.Op != "open" {
		if j.Page != nil {
			op.URL = j.Page.URL
		} else {
			op.URL = j.Work.StartURL
		}
		op.Op = "open"
	}
	if j.Page != nil && op.Op != "open" {
		op.Revision = j.Page.ID
	}
	// op.Op has been checked against the browser operation allowlist above.
	e.showStep(j, "browser_"+op.Op)
	v, err := s.Act(ctx, op)
	if err != nil {
		return "", "", err
	}
	j.BrowserSteps++
	j.Page = &v
	if blockedPage(v) {
		return "", "", errPageChallenge
	}
	known := false
	for _, src := range j.Sources {
		if src.URL == v.URL {
			known = true
			break
		}
	}
	if !known {
		j.Sources = append(j.Sources, Source{URL: v.URL, Title: v.Title})
	}
	labels := map[string]string{"open": "打开", "read": "读取", "click": "点击", "down": "向下滚动", "up": "向上滚动", "back": "返回", "forward": "前进", "find": "页内查找", "search": "站内搜索"}
	info := fmt.Sprintf("%s · %s · 浏览至 %d%%", labels[op.Op], v.Title, v.Progress)
	return browserObservation(v), info, nil
}

var errPageChallenge = errors.New("网站显示安全验证、登录或访问限制，未把此页作为资料。请换一个可公开访问的页面")
var gateTitle = regexp.MustCompile(`(?i)^(?:(?:百度|腾讯|知乎|微博|哔哩哔哩|小红书|今日头条|阿里云)[\s:：|_—-]*)?(?:安全验证(?:码)?|验证中心|访问受限|人机验证|请完成验证|访问验证|请先登录|禁止访问|验证码拦截|账号登录|登陆验证|captcha|just a moment\.*|access denied|are you a robot\??|security check|verify you are human)(?:$|[\s|_—–-])`)
var gateBody = regexp.MustCompile(`(?i)(?:请(?:先|完成|进行)?(?:下方|以下|安全|人机|滑块|身份)?验证(?:码)?(?:后|以|，|$)|请拖动滑块|滑动滑块|拖动滑块完成拼图|请点击下方按钮进行验证|访问过于频繁|检测到异常访问|登录后继续访问|请登录后查看|verify (?:that )?you are (?:a )?human|checking your browser|enable javascript and cookies to continue|please complete the security check|unusual traffic from your computer)`)

// A gate is neither a source nor a prompt. End the read without retrying
// or trying to solve it. Long articles discussing CAPTCHAs remain readable.
func blockedPage(v wb.View) bool {
	t := strings.TrimSpace(v.Text)
	return gateTitle.MatchString(strings.TrimSpace(v.Title)) || (len([]rune(t)) < 600 && gateBody.MatchString(t))
}
func browserObservation(v wb.View) string {
	var controls []mapping
	for _, l := range v.Links {
		controls = append(controls, mapping{"index": l.ID, "text": l.Text})
	}
	return string(jsonify(mapping{"可站内搜索": v.Search != nil, "页面": v.Title, "URL": v.URL, "可操作控件": controls, "可见原文": shorten(v.Text, 8200), "进度": v.Progress}))
}

var explicitSiteSearch = regexp.MustCompile(`(?:站内搜索|在站内搜|在网页内搜索|站内搜|站内检索|网站内搜索)[\s：:]*[“"「]?([^”"」,，；;。\n]{1,80})`)
var clickWords = regexp.MustCompile(`(?:点击|点开|进入)[\s：:]*[“"「]?([^”"」,，；;。\n]{1,80})`)

func (e *Engine) browse(ctx context.Context, j *Job) error {
	if j.Reading == nil {
		j.Plan = []string{"读取当前网页", "逐屏提取并核对网页文字", "交付带来源的页面摘录"}
		j.add("plan", "已制定执行计划", strings.Join(j.Plan, " · "))
		j.Reading = &Reading{}
	}
	state := j.Reading
	var text strings.Builder
	seen := map[string]bool{}
	action := wb.Action{Op: "open"}
	if j.Page != nil {
		action.Op = "read"
	}
	for _, line := range state.Lines {
		seen[line] = true
		text.WriteString("> " + line + "\n\n")
	}
	search := explicitSiteSearch.FindStringSubmatch(j.Work.Goal)
	wantClick := clickWords.FindStringSubmatch(j.Work.Goal)
	var note string
	for j.BrowserSteps < 6 {
		_, info, err := e.browserStep(ctx, j, action)
		if err != nil {
			return err
		}
		v := j.Page
		j.add("browser", "浏览网页", info)
		if action.Op == "click" {
			state.Clicked = true
		}
		if action.Op == "search" {
			state.Searched = true
		}
		for _, line := range strings.Split(v.Text, "\n") {
			line = shorten(strings.TrimSpace(line), 550)
			if line == "" || seen[line] {
				continue
			}
			seen[line] = true
			state.Lines = append(state.Lines, line)
			text.WriteString("> " + shorten(line, 550) + "\n\n")
		}
		if err = e.save(j); err != nil {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if s, err := e.api.Browsers.get(j.ID, false); err == nil {
			s.Present(ctx)
		}
		if !state.Searched && len(search) == 2 && v.Search != nil {
			action = wb.Action{Op: "search", Query: strings.TrimSpace(search[1])}
			continue
		}
		if !state.Clicked && len(wantClick) == 2 {
			for _, link := range v.Links {
				if len([]rune(link.Text)) >= 2 && strings.EqualFold(strings.TrimSpace(wantClick[1]), link.Text) {
					action = wb.Action{Op: "click", Index: link.ID}
					break
				}
			}
			if action.Op == "click" {
				continue
			}
		}
		if v.Progress >= 100 || text.Len() > 32000 {
			break
		}
		action = wb.Action{Op: "down"}
	}
	if text.Len() == 0 {
		return errors.New("页面没有可读取的文字，可能需要登录或网站未完成加载")
	}
	f := "# " + j.Page.Title + "\n\n"
	for _, src := range j.Sources {
		f += "[查看原网页](" + src.URL + ")\n\n"
	}
	if len(wantClick) == 2 && !state.Clicked {
		f += "没有找到匹配的可用链接，以下仅为已打开页面的摘录。\n\n"
	}
	if len(search) == 2 && !state.Searched {
		f += "没有找到支持的站内搜索框，未执行站内搜索。\n\n"
	}
	if j.Page.Progress < 100 {
		note = "尚未到达页面底部。"
	}
	f += fmt.Sprintf("已读取 %d 屏。%s以下为网页原文摘录。\n\n", j.BrowserSteps, note) + text.String()
	e.showStep(j, "write_file")
	if err := j.file("网页摘录-"+shorten(j.Page.Title, 40), "markdown", f); err != nil {
		return err
	}
	j.add("write", "网页摘录已保存", fmt.Sprintf("%d 段可见文字", len(seen)))
	j.finish(f)
	return nil
}
