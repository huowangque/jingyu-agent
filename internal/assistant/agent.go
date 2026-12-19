package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	bolt "go.etcd.io/bbolt"
	"io"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	_ "time/tzdata"
	"unicode/utf8"
	"xiaojing/internal/domestic"
	mb "xiaojing/internal/mailbox"
	wb "xiaojing/internal/whalebrowser"
)

// An execution belongs to one host. Sync only replicates personal records.
// This prevents a recurring job or a pending operation from running twice.
type Grants struct {
	Mail    bool `json:"mail"`
	Browser bool `json:"browser"`
	Agenda  bool `json:"agenda"`
	Memory  bool `json:"memory"`
	Library bool `json:"library"`
	Web     bool `json:"web"`
	Folder  bool `json:"folder"`
}
type InputFile struct {
	Name    string `json:"name"`
	Content string `json:"content"`
	Clipped bool   `json:"clipped,omitempty"`
}
type Work struct {
	ReadSpace    *string         `json:"readSpace,omitempty"`
	Scope        string          `json:"scope,omitempty"`
	MCP          *useService     `json:"mcp,omitempty"`
	Domestic     *domestic.Query `json:"domestic,omitempty"`
	InChat       bool            `json:"inChat,omitempty"`
	MailAccounts []string        `json:"mailAccounts,omitempty"`
	UnreadMail   bool            `json:"unreadMail,omitempty"`
	MailQuery    string          `json:"mailQuery,omitempty"`
	StartURL     string          `json:"startUrl,omitempty"`
	Effort       string          `json:"effort"`
	ReadOnly     bool            `json:"readOnly,omitempty"`
	Auto         bool            `json:"auto"`
	Archive      bool            `json:"archive"`
	Follow       bool            `json:"follow"`
	Builtin      bool            `json:"builtin"`
	Goal         string          `json:"goal"`
	Mode         string          `json:"mode"`
	Model        string          `json:"model"`
	Access       Grants          `json:"access"`
	Zone         string          `json:"zone"`
	Files        []InputFile     `json:"files,omitempty"`
}
type Routine struct {
	Cursor  uint64 `json:"cursor,omitempty"`
	ID      string `json:"id"`
	Work    Work   `json:"work"`
	Cadence string `json:"cadence"`
	Time    string `json:"time"`
	Weekday int    `json:"weekday"`
	Date    string `json:"date,omitempty"`
	Enabled bool   `json:"enabled"`
	Next    int64  `json:"next"`
	Last    int64  `json:"last"`
}
type Summary struct {
	Activity string `json:"activity,omitempty"`
	Scope    string `json:"scope,omitempty"`
	InChat   bool   `json:"inChat,omitempty"`
	Browsing bool   `json:"browsing,omitempty"`
	HandOff  bool   `json:"handoff,omitempty"`
	ID       string `json:"id"`
	Goal     string `json:"goal"`
	Mode     string `json:"mode"`
	Status   string `json:"status"`
	Started  int64  `json:"started"`
	Updated  int64  `json:"updated"`
	Info     string `json:"info"`
	Error    string `json:"error,omitempty"`
	Unread   bool   `json:"unread"`
	Count    int    `json:"count"`
	Schedule string `json:"schedule,omitempty"`
}
type Event struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
	At     int64  `json:"at"`
	Tool   string `json:"tool"`
	Bad    bool   `json:"bad,omitempty"`
}
type Output struct {
	Name    string `json:"name"`
	Format  string `json:"format"`
	Content string `json:"content"`
}
type Source struct {
	URL   string `json:"url"`
	Title string `json:"title"`
}
type Change struct {
	CheckTime bool   `json:"checkTime,omitempty"`
	Action    string `json:"action"`
	ID        string `json:"id,omitempty"`
	Text      string `json:"text"`
	Date      string `json:"date,omitempty"`
	Time      string `json:"time,omitempty"`
	Expected  string `json:"expected,omitempty"`
	From      string `json:"from,omitempty"`
	To        string `json:"to,omitempty"`
}
type Pause struct {
	Remote   *serviceReview `json:"remote,omitempty"`
	ID       string         `json:"id"`
	Question string         `json:"question"`
	Changes  []Change       `json:"changes,omitempty"`
}
type Job struct {
	VendorReceipts []vendorReceipt `json:"vendorReceipts,omitempty"`
	Approved       *serviceReview  `json:"approved,omitempty"`
	InFlight       bool            `json:"inFlight,omitempty"`
	Calls          int             `json:"calls,omitempty"`
	Excerpt        string          `json:"excerpt,omitempty"`
	Links          []Source        `json:"links,omitempty"`
	ChatHost       string          `json:"chatHost,omitempty"`
	ChatVersion    string          `json:"chatVersion,omitempty"`
	UsageLogged    bool            `json:"usageLogged,omitempty"`
	Panel          *int            `json:"panel,omitempty"`
	Reading        *Reading        `json:"reading,omitempty"`
	MailHeaders    []mb.Message    `json:"mailHeaders,omitempty"`
	MailLoaded     bool            `json:"mailLoaded,omitempty"`
	MailReads      int             `json:"mailReads,omitempty"`
	Drafts         []mb.Draft      `json:"drafts,omitempty"`
	BrowserSteps   int             `json:"browserSteps,omitempty"`
	Page           *wb.View        `json:"page,omitempty"`
	DueAt          int64           `json:"dueAt,omitempty"`
	Decided        []string        `json:"decided,omitempty"`
	WebCalls       int             `json:"webCalls,omitempty"`
	ReadIDs        []string        `json:"readIds,omitempty"`
	Staged         []Change        `json:"staged,omitempty"`
	Receipts       []Receipt       `json:"receipts,omitempty"`
	Moved          []Change        `json:"moved,omitempty"`
	Summary
	Work         Work     `json:"work"`
	Plan         []string `json:"plan"`
	Events       []Event  `json:"events"`
	Outputs      []Output `json:"outputs"`
	Sources      []Source `json:"sources"`
	Result       string   `json:"result"`
	Pending      *Pause   `json:"pending,omitempty"`
	Rounds       int      `json:"rounds"`
	Driver       string   `json:"driver"`
	Observations []string `json:"observations,omitempty"`
}
type Board struct {
	Connections []connectionInfo `json:"connections"`
	Accounts    []mb.Account     `json:"accounts"`
	Jobs        []Summary        `json:"jobs"`
	Routines    []Routine        `json:"routines"`
	Folder      bool             `json:"folder"`
	Key         bool             `json:"key"`
}

func shorten(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s))[:n-1] + "…"
}
func jsonify(data any) []byte { buf, _ := json.Marshal(data); return buf }
func instant() int64          { return time.Now().UnixMilli() }
func (j *Job) add(tool, title, detail string) {
	j.Info = title
	j.Events = append(j.Events, Event{Tool: tool, Title: title, Detail: shorten(detail, 700), At: instant()})
}
func (j *Job) record(tool, text string) {
	j.Observations = append(j.Observations, tool+" · "+shorten(text, 12000))
}
func (j *Job) pause(question string, changes []Change) {
	j.Status = "waiting"
	j.Pending = &Pause{ID: Secret(), Question: question, Changes: changes}
	j.add("confirm", "需要你确认", question)
}
func (j *Job) finish(result string) {
	j.Result = result
	j.Status = "done"
	j.add("finish", "任务完成", shorten(result, 140))
}
func parseWork(w *Work) error {
	if err := w.checkSpace(); err != nil {
		return err
	}
	if !member(w.Scope) {
		return ErrEdit
	}
	w.Goal = strings.TrimSpace(w.Goal)
	effort, err := normalizeEffort(w.Effort)
	if err != nil {
		return err
	}
	w.Effort = effort
	if w.Goal == "" || utf8.RuneCountInString(w.Goal) > 8000 {
		return errors.New("请用 1 至 8,000 字描述目标")
	}
	if w.Mode != "mcp" && w.MCP != nil {
		return ErrEdit
	}
	if w.Mode != "domestic" && w.Domestic != nil {
		return ErrEdit
	}
	switch w.Mode {
	case "reminder":
		if utf8.RuneCountInString(w.Goal) > 300 || len(w.Files) > 0 {
			return errors.New("请使用 300 字内的提醒内容，不能包含附件")
		}
		if !w.Auto || !w.Access.Agenda || w.ReadOnly {
			return errors.New("定期提醒需要允许新增待办")
		}
		w.Access = Grants{Agenda: true}
		w.Builtin = true
		w.Archive = false
		w.Follow = false
	case "brief", "review", "digest", "research", "custom", "organize", "browse", "mail", "domestic", "mcp":
	default:
		return errors.New("无效的任务类型")
	}
	if w.Model != "deepseek-v4-pro" && w.Model != "deepseek-flash" {
		return errors.New("无效的模型")
	}
	if w.Zone == "" || w.Zone == "Local" || len(w.Zone) > 80 {
		return errors.New("请检查时区")
	}
	if _, err := time.LoadLocation(w.Zone); err != nil {
		return errors.New("不支持这个时区")
	}
	if len(w.Files) > 8 || len(jsonify(w.Files)) > 950000 {
		return errors.New("附件过多或内容太长")
	}
	for _, f := range w.Files {
		if f.Name == "" || len(f.Name) > 850 || f.Content == "" {
			return errors.New("附件内容无效")
		}
	}
	if w.Mode == "reminder" {
		return nil
	}
	if err := constrainGoal(w); err != nil {
		return err
	}
	if w.Mode == "mcp" {
		return mcpPermissions(w)
	}
	if w.Mode == "domestic" {
		return domesticPermissions(w)
	}
	if w.Follow && (!w.Access.Agenda || !w.Auto) {
		return errors.New("自动跟进需要授权日程和自主处理")
	}
	if w.Mode == "mail" && !w.Access.Mail {
		return errors.New("请选择允许小鲸使用的邮箱")
	}
	if w.Access.Mail {
		if w.Access.Web || w.Access.Browser {
			return errors.New("为保护邮件内容，请将公开网页检索与收件箱整理分开执行")
		}
		seen := map[string]bool{}
		for _, id := range w.MailAccounts {
			if seen[id] {
				return errors.New("不要重复选择同一邮箱")
			}
			seen[id] = true
		}
		if len(w.MailAccounts) < 1 || len(w.MailAccounts) > 3 || len(w.MailQuery) > 300 {
			return errors.New("请授权 1 到 3 个邮箱，缩短检索词")
		}
		w.Auto = false
		w.Follow = false
		for _, id := range w.MailAccounts {
			if !validID.MatchString(id) {
				return ErrEdit
			}
		}
	} else {
		w.MailAccounts = nil
		w.MailQuery = ""
	}
	if w.Mode == "browse" && !w.Access.Browser {
		return errors.New("此任务需要允许浏览器访问")
	}
	if w.Access.Browser {
		u, err := wb.Parse(w.StartURL)
		if err != nil {
			return err
		}
		w.StartURL = u.String()
	} else {
		w.StartURL = ""
	}
	if w.Access.Web && w.Builtin {
		return errors.New("内置工具不支持联网检索")
	}
	if w.Mode == "research" && !w.Access.Web {
		return errors.New("调研任务需要允许联网检索")
	}
	if (w.Mode == "brief" || w.Mode == "review") && !w.Access.Agenda {
		return errors.New("请允许任务查看日程")
	}
	if w.Mode == "organize" && !w.Access.Folder {
		return errors.New("请允许任务读取本机工作文件夹")
	}
	return nil
}

func nextOccurrence(r Routine, base time.Time) (time.Time, error) {
	loc, err := time.LoadLocation(r.Work.Zone)
	if err != nil {
		return time.Time{}, errors.New("无效的时区")
	}
	h, err := time.Parse("15:04", r.Time)
	if err != nil || len(r.Time) != 5 {
		return time.Time{}, errors.New("请设置执行时间")
	}
	b := base.In(loc)
	if r.Cadence == "once" {
		at, err := time.ParseInLocation("2006-01-02 15:04", r.Date+" "+r.Time, loc)
		if err != nil || !at.After(b) {
			return time.Time{}, errors.New("请选择未来的执行时间")
		}
		return at, nil
	}
	for day := 0; day < 9; day++ {
		d := time.Date(b.Year(), b.Month(), b.Day()+day, h.Hour(), h.Minute(), 0, 0, loc)
		if !d.After(b) {
			continue
		}
		if r.Cadence == "daily" || r.Cadence == "weekdays" && d.Weekday() != time.Sunday && d.Weekday() != time.Saturday || r.Cadence == "weekly" && int(d.Weekday()) == r.Weekday {
			return d, nil
		}
	}
	return time.Time{}, errors.New("请选择有效的周期")
}

type Engine struct {
	activity       atomic.Pointer[workActivity]
	discussions    discussionPool
	lastInitiative int64
	takeoverID     string
	manual         map[string]bool
	api            *API
	store          *Store
	mu             sync.Mutex
	signal         chan struct{}
	active         string
	stop           context.CancelFunc
	ephemeral      map[string]string
}

func NewEngine(a *API) *Engine {
	return &Engine{api: a, manual: map[string]bool{}, store: a.store, signal: make(chan struct{}, 1), ephemeral: map[string]string{}}
}
func (e *Engine) poke() {
	select {
	case e.signal <- struct{}{}:
	default:
	}
}
func (e *Engine) board() Board {
	live := e.activity.Load()
	b := Board{Connections: e.api.Connections.infos(), Accounts: e.api.Mail.list(), Jobs: []Summary{}, Routines: []Routine{}, Folder: e.api.opts.FilesRoot != "", Key: e.api.hasKey()}
	_ = e.store.db.View(func(tx *bolt.Tx) error {
		c := tx.Bucket(system).Cursor()
		for k, v := c.Seek([]byte("index/")); k != nil && bytes.HasPrefix(k, []byte("index/")); k, v = c.Next() {
			var s Summary
			if json.Unmarshal(v, &s) == nil {
				if live != nil && s.Status == "running" && s.ID == live.id && s.Scope == live.scope {
					s.Activity = live.step
				}
				b.Jobs = append(b.Jobs, s)
			}
		}
		for k, v := c.Seek([]byte("routine/")); k != nil && bytes.HasPrefix(k, []byte("routine/")); k, v = c.Next() {
			var r Routine
			if json.Unmarshal(v, &r) == nil {
				b.Routines = append(b.Routines, r)
			}
		}
		return nil
	})
	sort.Slice(b.Jobs, func(i, j int) bool { return b.Jobs[i].Updated > b.Jobs[j].Updated })
	sort.Slice(b.Routines, func(i, j int) bool { return b.Routines[i].Next < b.Routines[j].Next })
	return b
}
func (e *Engine) load(id string) (*Job, error) {
	if !validID.MatchString(id) {
		return nil, ErrEdit
	}
	var j Job
	if json.Unmarshal(e.store.Local("job/"+id), &j) != nil {
		return nil, errors.New("任务不存在")
	}
	return &j, nil
}
func persist(b *bolt.Bucket, j *Job) error {
	if err := writeReceiptTurn(b.Tx(), j); err != nil {
		return err
	}
	if j.Status == "done" && j.Driver == "local" && !j.UsageLogged {
		if err := recordUsage(b, time.Now(), usage{Builtin: 1}); err != nil {
			return err
		}
		j.UsageLogged = true
	}
	// A question can outlive the worker and survive a restart.
	j.Activity = ""
	if j.Status == "waiting" && j.Pending != nil && j.Pending.Remote == nil && len(j.Pending.Changes) == 0 {
		j.Activity = "question"
	}
	j.Browsing = j.Work.Access.Browser
	j.Updated = instant()
	j.Count = len(j.Outputs)
	if err := b.Put([]byte("job/"+j.ID), jsonify(j)); err != nil {
		return err
	}
	return b.Put([]byte("index/"+j.ID), jsonify(j.Summary))
}
func (e *Engine) save(j *Job) error {
	return e.store.db.Update(func(tx *bolt.Tx) error { return persist(tx.Bucket(system), j) })
}
func makeJob(w Work, schedule string) *Job {
	t := instant()
	j := &Job{Summary: Summary{Scope: w.Scope, ID: "job_" + Secret(), Goal: shorten(w.Goal, 96), Mode: w.Mode, Status: "queued", Started: t, Schedule: schedule},
		Work: w, Plan: []string{}, Events: []Event{}, Outputs: []Output{}, Sources: []Source{}}
	j.add("start", "任务已接收", w.Goal)
	return j
}
func (e *Engine) queue(w Work, schedule, tabKey string) (*Job, error) {
	return e.queueWithPage(w, schedule, tabKey, nil, nil)
}
func (e *Engine) queueWithPage(w Work, schedule, tabKey string, panel *int, page *wb.View) (*Job, error) {
	if err := parseWork(&w); err != nil {
		return nil, err
	}
	if w.ReadSpace != nil {
		if schedule != "" {
			return nil, ErrEdit
		}
		if err := e.ensureReader(w); err != nil {
			return nil, err
		}
	}
	if w.Mode == "mcp" {
		if schedule != "" {
			return nil, errors.New("请从对话或接入页发起工具调用")
		}
		if err := e.verifyServiceWork(w); err != nil {
			return nil, err
		}
	}
	if w.Access.Folder && e.api.opts.FilesRoot == "" {
		return nil, errors.New("本机文件仅能由 Windows 客户端处理")
	}
	if tabKey != "" && !validKey(tabKey) {
		return nil, errors.New("密钥格式不正确")
	}
	j := makeJob(w, schedule)
	if w.InChat && schedule == "" {
		j.InChat = true
		j.ChatHost = docKey([]byte(e.api.id))
	}
	if page != nil {
		if w.Mode != "browse" || !w.Access.Browser || page.URL != w.StartURL {
			return nil, wb.ErrStale
		}
		j.Panel = panel
		j.Page = page
		j.add("browser", "已接手当前页面", page.Title)
	}
	if err := e.save(j); err != nil {
		return nil, err
	}
	if tabKey != "" {
		e.ephemeral[j.ID] = tabKey
	}
	e.poke()
	return j, nil
}
func (e *Engine) tick(now time.Time) {
	e.mu.Lock()
	defer e.mu.Unlock()
	board := e.board()
	if minute := now.Unix() / 60; minute != e.lastInitiative {
		e.lastInitiative = minute
		e.checkInitiative(now, board)
	}
	for _, r := range board.Routines {
		if r.Work.Scope != "" {
			if p, err := e.identity(r.Work.Scope); err != nil || p.Archived {
				continue
			}
		}
		if r.Enabled && r.Cadence == "watch" {
			e.watch(r, now)
			continue
		}
		if !r.Enabled || r.Next > now.UnixMilli() || r.Next == 0 {
			continue
		}
		// Catch up once after a suspended host wakes. Persist cursor and job atomically.
		j := makeJob(r.Work, r.ID)
		j.DueAt = lastOccurrence(r, now).UnixMilli()
		r.Last = now.UnixMilli()
		if next, err := nextOccurrence(r, now); err == nil {
			r.Next = next.UnixMilli()
		} else {
			r.Next = 0
			r.Enabled = false
		}
		if e.store.db.Update(func(tx *bolt.Tx) error {
			b := tx.Bucket(system)
			if err := b.Put([]byte("routine/"+r.ID), jsonify(r)); err != nil {
				return err
			}
			return persist(b, j)
		}) == nil {
			e.poke()
		}
	}
}
func (e *Engine) Start(ctx context.Context) func() {
	e.recoverDiscussions()
	ctx, cancel := context.WithCancel(ctx)
	e.mu.Lock()
	for _, s := range e.board().Jobs {
		if s.Status == "running" {
			if j, err := e.load(s.ID); err == nil {
				j.Status = "queued"
				j.add("restart", "主机已恢复", "从最后一次工具调用结果继续")
				_ = e.save(j)
			}
		}
	}
	e.mu.Unlock()
	// Keep recording scheduled occurrences even while a model is processing
	// another goal. A single worker owns mutations and enforces the budget.
	var wg sync.WaitGroup
	wg.Go(func() {
		tick := time.NewTicker(10 * time.Second)
		defer tick.Stop()
		e.tick(time.Now())
		e.poke()
		for {
			select {
			case <-ctx.Done():
				return
			case t := <-tick.C:
				e.tick(t)
			}
		}
	})
	wg.Go(func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-e.signal:
				if ctx.Err() != nil {
					return
				}
				if e.executeNext(ctx) {
					e.poke()
				}
			}
		}
	})
	return func() { cancel(); e.discussions.close(); wg.Wait() }
}

func (e *Engine) executeNext(parent context.Context) bool {
	e.mu.Lock()
	var j *Job
	all := e.board().Jobs
	for i := len(all) - 1; i >= 0; i-- {
		if all[i].Status == "queued" {
			j, _ = e.load(all[i].ID)
			if j != nil {
				break
			}
		}
	}
	if j == nil {
		e.mu.Unlock()
		return false
	}
	key := e.ephemeral[j.ID]
	if key == "" {
		key = e.api.currentKey()
	}
	if j.Driver == "" {
		j.Driver = "local"
		if key != "" && j.Mode != "organize" && !j.Work.Builtin {
			j.Driver = "deepseek"
		}
	}
	j.Status = "running"
	j.Error = ""
	j.Pending = nil
	j.add("start", "正在执行", map[string]string{"local": "使用内置工具", "deepseek": "使用 DeepSeek 和已授权的工具"}[j.Driver])
	ctx, cancel := context.WithTimeout(parent, 10*time.Minute)
	e.active = j.ID
	defer e.setActivity(nil)
	e.stop = cancel
	err := e.save(j)
	e.mu.Unlock()
	if err == nil {
		err = e.run(ctx, j, key)
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	defer cancel()
	taken := e.takeoverID == j.ID
	e.takeoverID = ""
	e.active = ""
	e.stop = nil
	if err == nil && ctx.Err() == nil && j.Status == "done" {
		err = e.deliver(j)
	}
	switch {
	case parent.Err() != nil:
		if j.Status == "running" || (j.Status == "done" && len(j.Receipts) == 0) {
			j.Status = "queued"
		}
	case taken:
		e.pauseBrowser(j)
	case ctx.Err() == context.Canceled:
		j.Status = "stopped"
		j.Pending = nil
		if j.InFlight {
			j.Error = errUncertain.Error()
		}
		j.add("stop", "已停止", "已完成的步骤和生成的文件仍保留")
	case err != nil || ctx.Err() != nil:
		j.Status = "failed"
		if ctx.Err() != nil {
			j.Error = "任务超时，可以缩小范围后再试"
		} else {
			j.Error = err.Error()
		}
		j.add("error", "执行未完成", j.Error)
		j.Events[len(j.Events)-1].Bad = true
	}
	if j.Work.Access.Browser && !j.HandOff {
		e.api.Browsers.finish(j)
	}
	if j.Status != "queued" {
		j.Unread = true
		if j.Status != "waiting" {
			j.Observations = nil
			j.Reading = nil
			delete(e.ephemeral, j.ID)
		}
	}
	if e.save(j) == nil && e.api.opts.Notify != nil && j.Unread && (j.Mode != "reminder" || j.Status != "done") {
		e.api.opts.Notify("小鲸 · "+j.Info, shorten(j.Goal, 70))
	}
	return true
}

type DeadlineChoice struct {
	Index int    `json:"index"`
	Date  string `json:"date"`
	Time  string `json:"time"`
}
type Command struct {
	WaitStep   string             `json:"waitStep,omitempty"`
	Discussion *discussionRequest `json:"discussion,omitempty"`
	Scope      string             `json:"scope,omitempty"`
	Connection *connectionOp      `json:"connection,omitempty"`
	Deadlines  []DeadlineChoice   `json:"deadlines,omitempty"`
	Zone       string             `json:"zone,omitempty"`
	Browser    *wb.Action         `json:"browser,omitempty"`
	Panel      *int               `json:"panel,omitempty"`
	Revision   string             `json:"revision,omitempty"`
	Selected   *[]int             `json:"selected,omitempty"`
	Action     string             `json:"action"`
	ID         string             `json:"id"`
	Work       Work               `json:"work"`
	Routine    Routine            `json:"routine"`
	Answer     string             `json:"answer"`
	PauseID    string             `json:"pauseId"`
	Accept     bool               `json:"accept"`
}

func (e *Engine) command(cmd Command, key string) (any, error) {
	if cmd.Discussion != nil {
		return e.discuss(cmd.Action, *cmd.Discussion, key)
	}
	if cmd.Action == "usage" {
		return e.store.usageReport(cmd.Zone, time.Now())
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if !member(cmd.Scope) {
		return nil, ErrEdit
	}
	if cmd.Action == "board" {
		return e.board().forMember(cmd.Scope), nil
	}
	if cmd.Action == "start" || cmd.Action == "schedule" {
		who, err := e.identity(cmd.Scope)
		if err != nil || who.Archived {
			return nil, errors.New("助理不存在或已归档，请刷新后重试")
		}
		cmd.Work.Scope = cmd.Scope
		cmd.Routine.Work.Scope = cmd.Scope
	}
	if cmd.Action == "start" {
		if cmd.Panel != nil {
			return e.startFromPanel(cmd, key)
		}
		return e.queue(cmd.Work, "", key)
	}
	if cmd.Action == "schedule" {
		r := cmd.Routine
		if r.Work.Mode == "mcp" || r.Work.ReadSpace != nil {
			return nil, ErrEdit
		}
		r.Work.InChat = false
		if err := parseWork(&r.Work); err != nil {
			return nil, err
		}
		if len(r.Work.Files) > 0 {
			return nil, errors.New("定时任务请使用资料库内的文件")
		}
		if r.Work.Access.Folder && e.api.opts.FilesRoot == "" {
			return nil, ErrEdit
		}
		if r.ID == "" {
			r.ID = "routine_" + Secret()
			r.Last = 0
		} else {
			if !validID.MatchString(r.ID) {
				return nil, ErrEdit
			}
			var existing Routine
			if json.Unmarshal(e.store.Local("routine/"+r.ID), &existing) != nil {
				return nil, ErrEdit
			}
			if existing.Work.Scope != cmd.Scope {
				return nil, ErrEdit
			}
			r.Last = existing.Last
		}
		if r.Cadence == "watch" {
			if r.Work.Mode != "digest" || !r.Work.Access.Library {
				return nil, errors.New("监听新资料需要启用资料库")
			}
			r.Next = 0
			r.Cursor = e.checkpoint()
			return r, e.store.SaveLocal("routine/"+r.ID, jsonify(r))
		}
		next, err := nextOccurrence(r, time.Now())
		if err != nil {
			return nil, err
		}
		r.Next = next.UnixMilli()
		return r, e.store.SaveLocal("routine/"+r.ID, jsonify(r))
	}
	if !validID.MatchString(cmd.ID) {
		return nil, ErrEdit
	}
	if strings.HasPrefix(cmd.Action, "routine-") {
		var r Routine
		if json.Unmarshal(e.store.Local("routine/"+cmd.ID), &r) != nil {
			return nil, errors.New("定时任务不存在")
		}
		if r.Work.Scope != cmd.Scope {
			return nil, ErrEdit
		}
		switch cmd.Action {
		case "routine-delete":
			return true, e.store.SaveLocal("routine/"+cmd.ID, nil)
		case "routine-run":
			if r.Cadence == "watch" {
				return nil, errors.New("监听任务只在导入新资料时触发")
			}
			return e.queue(r.Work, r.ID, key)
		case "routine-toggle":
			r.Enabled = !r.Enabled
			if r.Enabled && r.Cadence == "watch" {
				r.Cursor = e.checkpoint()
			} else if r.Enabled {
				next, err := nextOccurrence(r, time.Now())
				if err != nil {
					return nil, err
				}
				r.Next = next.UnixMilli()
			}
			return r, e.store.SaveLocal("routine/"+cmd.ID, jsonify(r))
		}
	}
	j, err := e.load(cmd.ID)
	if err != nil {
		return nil, err
	}
	if j.Scope != cmd.Scope {
		return nil, errors.New("该任务属于另一位助理")
	}
	if e.manual[j.ID] && cmd.Action != "detail" {
		return nil, errNavigating
	}
	switch cmd.Action {
	case "takeover":
		return e.takeBrowser(j)
	case "resume-browser":
		return e.resumeBrowser(j, cmd)
	case "detail":
		if j.Unread && j.Status != "running" {
			// Reading a job shouldn't change its position in history.
			j.Unread = false
			_ = e.store.db.Update(func(tx *bolt.Tx) error {
				b := tx.Bucket(system)
				if err := b.Put([]byte("job/"+j.ID), jsonify(j)); err != nil {
					return err
				}
				return b.Put([]byte("index/"+j.ID), jsonify(j.Summary))
			})
		}
		j.Observations = nil
		j.Reading = nil
		return j, nil
	case "stop":
		if j.ID == e.active && e.stop != nil {
			e.takeoverID = ""
			e.stop()
			return true, nil
		}
		if j.Status != "queued" && j.Status != "waiting" {
			return nil, errors.New("任务已结束")
		}
		if j.Work.Access.Browser {
			e.api.Browsers.finish(j)
		}
		j.HandOff = false
		j.Approved = nil
		j.Status = "stopped"
		j.Pending = nil
		j.Observations = nil
		j.Reading = nil
		j.add("stop", "已停止", "已取消未执行的操作")
		delete(e.ephemeral, j.ID)
		return true, e.save(j)
	case "undo-delivery":
		return true, e.undoDelivery(j)
	case "undo":
		if len(j.Moved) == 0 || j.Status != "done" {
			return nil, ErrEdit
		}
		if err = e.moveFilesFor(j.Work.Scope, invertMoves(j.Moved)); err != nil {
			return nil, err
		}
		j.Moved = nil
		j.Result = "文件已还原到工作文件夹。"
		j.add("undo", "归档已撤销", j.Result)
		return true, e.save(j)
	case "retry":
		if j.Work.ReadSpace != nil {
			return nil, errors.New("本次工作空间授权已结束，请重新选择来源")
		}
		if j.InFlight {
			return nil, errUncertain
		}
		if j.Status == "running" || j.Status == "queued" || j.Status == "waiting" {
			return nil, errors.New("请先结束当前任务")
		}
		return e.queue(j.Work, "", key)
	case "answer":
		return e.answer(j, cmd, key)
	case "delete":
		if j.Status == "running" || j.Status == "queued" {
			return nil, errors.New("请先停止任务")
		}
		if j.HandOff {
			e.api.Browsers.release(j.ID)
		}
		delete(e.ephemeral, j.ID)
		return true, e.store.db.Update(func(tx *bolt.Tx) error {
			j.Status = "deleted"
			if err := writeReceiptTurn(tx, j); err != nil {
				return err
			}
			b := tx.Bucket(system)
			if err := b.Delete([]byte("index/" + j.ID)); err != nil {
				return err
			}
			return b.Delete([]byte("job/" + j.ID))
		})
	}
	return nil, ErrEdit
}

func (a *API) agentEndpoint(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/api/agent/command" || r.Method != "POST" {
		problem(w, 404, "请求无效")
		return
	}
	var cmd Command
	if !read(w, r, 1<<20, &cmd) {
		return
	}
	if r.URL.Query().Get("remote") == "1" {
		if a.Link == nil {
			problem(w, 400, "没有服务器连接")
			return
		}
		if cmd.Action == "start" || cmd.Action == "schedule" || cmd.Action == "discuss" {
			if err := a.Link.Sync(r.Context()); err != nil {
				problem(w, 502, err.Error())
				return
			}
		}
		p := a.Link.state()
		if p.Address == "" {
			problem(w, 400, "请先连接服务器")
			return
		}
		req, err := http.NewRequestWithContext(r.Context(), "POST", p.Address+"/api/agent/command", bytes.NewReader(jsonify(cmd)))
		if err != nil {
			problem(w, 400, "请重新配对")
			return
		}
		req.Header.Set("Authorization", "Bearer "+p.Token)
		req.Header.Set("Content-Type", "application/json")
		res, err := a.Link.client.Do(req)
		if err != nil {
			problem(w, 502, "Linux 主机暂时离线，稍后再试")
			return
		}
		defer res.Body.Close()
		if cmd.Action == "browser-live" && (res.StatusCode == 200 || res.StatusCode == http.StatusNoContent) {
			relayFrames(w, res)
			return
		}
		if !strings.HasPrefix(res.Header.Get("Content-Type"), "application/json") {
			problem(w, 502, "远端版本不兼容，请更新服务端")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(res.StatusCode)
		_, _ = io.Copy(w, io.LimitReader(res.Body, 8<<20))
		if cmd.Discussion != nil && cmd.Action != "discussion-status" || cmd.Action == "answer" || cmd.Action == "start" && cmd.Work.InChat || cmd.Action == "delete" || cmd.Action == "undo-delivery" {
			a.Link.Kick()
		}
		return
	}
	if cmd.Action == "mcp" {
		if cmd.Connection == nil {
			problem(w, 400, "缺少接入配置")
			return
		}
		data, err := a.Connections.manage(r.Context(), *cmd.Connection)
		if err != nil {
			problem(w, 400, err.Error())
			return
		}
		send(w, 200, data)
		return
	}
	if cmd.Action == "browser-live" || cmd.Action == "browser" {
		who, err := a.Agent.identity(cmd.Scope)
		if err != nil || who.Archived {
			problem(w, 400, "助理不存在或已归档，请重新选择")
			return
		}
	}
	if (cmd.Action == "browser-live" || cmd.Action == "browser") && cmd.ID != "" {
		if job, err := a.Agent.load(cmd.ID); err != nil || job.Scope != cmd.Scope {
			problem(w, 403, "请切换至执行此任务的助理")
			return
		}
	}
	if cmd.Action == "browser-live" {
		a.Browsers.live(w, r, cmd)
		return
	}
	if cmd.Action == "browser" {
		if cmd.Browser == nil {
			problem(w, 400, "缺少浏览器操作")
			return
		}
		if cmd.ID == "" {
			a.controlPanel(w, r, cmd.Scope, *cmd.Browser)
			return
		}
		view, err := a.Agent.userBrowser(r.Context(), cmd.ID, *cmd.Browser)
		if err != nil {
			problem(w, 400, err.Error())
			return
		}
		send(w, 200, view)
		return
	}
	if cmd.Action == "board" && cmd.WaitStep != "" {
		a.Agent.waitForStep(r.Context(), cmd)
		if r.Context().Err() != nil {
			return
		}
	}
	value, err := a.Agent.command(cmd, r.Header.Get("X-DeepSeek-Key"))
	if err != nil {
		problem(w, 400, err.Error())
		return
	}
	send(w, 200, value)
}
