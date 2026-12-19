package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	mb "xiaojing/internal/mailbox"
)

type deliveryPreview struct {
	Draft   mb.Draft `json:"draft"`
	Token   string   `json:"ticket"`
	Expires int64    `json:"expires"`
	From    string   `json:"from"`
}
type mailAccounts struct {
	mu          sync.Mutex
	store       *Store
	vault       Vault
	transport   mb.Service
	accounts    map[string]mb.Login
	pending     map[string]deliveryPreview
	unavailable bool
}
type mailboxKey struct {
	Account mb.Account
	Code    string
}

func openMail(s *Store, v Vault) *mailAccounts {
	m := &mailAccounts{store: s, vault: v, transport: mb.Client{}, accounts: map[string]mb.Login{}, pending: map[string]deliveryPreview{}}
	if v == nil {
		m.unavailable = true
		return m
	}
	if data := s.Local("mail-accounts"); len(data) > 0 {
		raw, err := v.Open(data)
		var stored []mailboxKey
		if err != nil || json.Unmarshal(raw, &stored) != nil {
			m.unavailable = true
			return m
		}
		for _, r := range stored {
			m.accounts[r.Account.ID] = mb.Login{Account: r.Account, Code: r.Code}
		}
	}
	return m
}
func (m *mailAccounts) saveLocked() error {
	if m.unavailable {
		return errors.New("无法打开本机凭据存储，请检查加密密钥")
	}
	list := []mailboxKey{}
	for _, l := range m.accounts {
		list = append(list, mailboxKey{l.Account, l.Code})
	}
	if len(list) == 0 {
		return m.store.SaveLocal("mail-accounts", nil)
	}
	box, err := m.vault.Seal(jsonify(list))
	if err != nil || m.store.SaveLocal("mail-accounts", box) != nil {
		return errors.New("无法加密保存邮箱连接")
	}
	return nil
}
func (m *mailAccounts) list() []mb.Account {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []mb.Account{}
	for _, l := range m.accounts {
		out = append(out, l.Account)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Address < out[j].Address })
	return out
}
func (m *mailAccounts) login(id string) (mb.Login, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a, ok := m.accounts[id]
	if !ok {
		return a, errors.New("邮箱未连接或已断开")
	}
	return a, nil
}
func (m *mailAccounts) connect(ctx context.Context, email, code string, send bool) error {
	l, err := mb.Parse(email, code, send)
	if err != nil {
		return err
	}
	if err = m.transport.Check(ctx, l); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.accounts) >= 8 {
		return errors.New("最多连接八个邮箱，请先断开一个")
	}
	for _, a := range m.accounts {
		if l.Address == a.Address {
			return errors.New("邮箱已连接。如需更改权限，请先断开后重新连接")
		}
	}
	l.ID = "mail_" + Secret()
	m.accounts[l.ID] = l
	if err = m.saveLocked(); err != nil {
		delete(m.accounts, l.ID)
	}
	return err
}
func (m *mailAccounts) disconnect(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.accounts[id]
	if !ok {
		return ErrEdit
	}
	delete(m.accounts, id)
	for k, t := range m.pending {
		if t.Draft.Account == id {
			delete(m.pending, k)
		}
	}
	err := m.saveLocked()
	if err != nil {
		m.accounts[id] = l
	}
	return err
}
func (m *mailAccounts) read(ctx context.Context, id string, q mb.Query) ([]mb.Message, error) {
	l, err := m.login(id)
	if err != nil {
		return nil, err
	}
	return m.transport.Read(ctx, l, q)
}
func (m *mailAccounts) prepare(d mb.Draft) (deliveryPreview, error) {
	d.To = strings.TrimSpace(d.To)
	d.Subject = strings.TrimSpace(d.Subject)
	if err := mb.Validate(d); err != nil {
		return deliveryPreview{}, err
	}
	if sensitive.MatchString(d.Subject+" "+d.Body) && (strings.Contains(strings.ToLower(d.Subject+" "+d.Body), "sk-") || strings.Contains(d.Body, "授权码")) {
		return deliveryPreview{}, errors.New("内容疑似含有密钥或授权码，请移除后再试")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	a, ok := m.accounts[d.Account]
	if !ok || !a.CanSend {
		return deliveryPreview{}, errors.New("请先为该邮箱开启手动确认发信权限")
	}
	for k, v := range m.pending {
		if v.Expires <= instant() {
			delete(m.pending, k)
		}
	}
	if len(m.pending) >= 20 {
		return deliveryPreview{}, errors.New("待确认草稿较多，请稍后再试")
	}
	item := deliveryPreview{Draft: d, From: a.Address, Expires: time.Now().Add(5 * time.Minute).UnixMilli(), Token: Secret()}
	m.pending[item.Token] = item
	return item, nil
}
func (m *mailAccounts) send(ctx context.Context, ticket string) error {
	m.mu.Lock()
	item, ok := m.pending[ticket]
	delete(m.pending, ticket)
	login, live := m.accounts[item.Draft.Account]
	m.mu.Unlock()
	if !ok || item.Expires <= instant() || !live || !login.CanSend || login.Address != item.From {
		return errors.New("确认已过期或已使用，请重新核对草稿")
	}
	// Consume before attempting SMTP. A lost response is never retried.
	return m.transport.Send(ctx, login, item.Draft)
}

type mailCommand struct {
	Action  string   `json:"action"`
	Account string   `json:"account"`
	Address string   `json:"address"`
	Code    string   `json:"code"`
	CanSend bool     `json:"canSend"`
	Query   mb.Query `json:"query"`
	Draft   mb.Draft `json:"draft"`
	Ticket  string   `json:"ticket"`
}

func (a *API) mailEndpoint(w http.ResponseWriter, r *http.Request) {
	var cmd mailCommand
	if !read(w, r, 190000, &cmd) {
		return
	}
	m := a.Mail
	if m.unavailable {
		problem(w, 400, "没有可用的本机凭据存储")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 24*time.Second)
	defer cancel()
	var value any
	var err error
	switch cmd.Action {
	case "accounts":
	case "connect":
		err = m.connect(ctx, cmd.Address, cmd.Code, cmd.CanSend)
	case "disconnect":
		err = m.disconnect(cmd.Account)
	case "inbox":
		value, err = m.read(ctx, cmd.Account, cmd.Query)
	case "preview":
		value, err = m.prepare(cmd.Draft)
	case "send":
		if r.Header.Get("X-Xiaojing-Action") != "send-mail" || cmd.Ticket == "" {
			problem(w, 403, "发信需要本人逐次确认")
			return
		}
		err = m.send(ctx, cmd.Ticket)
		value = mapping{"sent": err == nil}
	default:
		err = ErrEdit
	}
	if err != nil {
		problem(w, 400, err.Error())
		return
	}
	if value == nil {
		value = m.list()
	}
	send(w, 200, value)
}

func (e *Engine) mailList(ctx context.Context, j *Job) (string, string, error) {
	if !j.Work.Access.Mail || len(j.Work.MailAccounts) == 0 {
		return "", "", ErrEdit
	}
	if j.MailLoaded {
		return string(jsonify(j.MailHeaders)), fmt.Sprintf("沿用本次任务已核对的 %d 封邮件", len(j.MailHeaders)), nil
	}
	messages := []mb.Message{}
	for _, account := range j.Work.MailAccounts {
		list, err := e.api.Mail.read(ctx, account, mb.Query{Unread: j.Work.UnreadMail, Limit: 12, Keyword: j.Work.MailQuery})
		if err != nil {
			return "", "", err
		}
		// Raw, sensitive headers stay in the manually opened inbox.
		// Nothing from the body is included in a list observation.
		for _, h := range list {
			if h.Account != account || sensitive.MatchString(h.Subject+" "+h.Name) {
				continue
			}
			h.Text = ""
			messages = append(messages, h)
		}
	}
	sort.Slice(messages, func(i, j int) bool { return messages[i].At > messages[j].At })
	j.MailHeaders = messages[:min(24, len(messages))]
	j.MailLoaded = true
	return string(jsonify(j.MailHeaders)), fmt.Sprintf("已查看 %d 个邮箱，找到 %d 封邮件", len(j.Work.MailAccounts), len(j.MailHeaders)), nil
}
func (e *Engine) readMail(ctx context.Context, j *Job, account string, uid uint32) (mb.Message, error) {
	if !j.Work.Access.Mail || !j.MailLoaded || j.MailReads >= 6 {
		return mb.Message{}, errors.New("请先列出已授权邮件，每项任务最多读 6 封正文")
	}
	for _, h := range j.MailHeaders {
		if h.Account == account && h.UID == uid {
			j.MailReads++
			messages, err := e.api.Mail.read(ctx, account, mb.Query{UID: uid, Validity: h.Validity})
			if err != nil {
				return mb.Message{}, err
			}
			if len(messages) == 1 && messages[0].Account == account && messages[0].UID == uid && messages[0].Validity == h.Validity {
				return messages[0], nil
			}
			break
		}
	}
	return mb.Message{}, errors.New("请从本次已授权的邮件中选择")
}
func (e *Engine) mailBrief(ctx context.Context, j *Job) error {
	j.Plan = []string{"只读检索收件箱", "按时间和发件人核对摘要", "汇总待处理来信并生成报告"}
	j.add("plan", "已制定执行计划", strings.Join(j.Plan, " · "))
	e.showStep(j, "mail_list")
	_, detail, err := e.mailList(ctx, j)
	if err != nil {
		return err
	}
	j.add("mail_list", "已读取邮件列表", detail)
	var b strings.Builder
	now := localNow(j.Work)
	fmt.Fprintf(&b, "# 收件箱简报 · %s\n\n%s。未改变已读状态，未发送邮件。疑似含凭据的标题已自动跳过。\n\n", now.Format("2006-01-02"), detail)
	if len(j.MailHeaders) == 0 {
		b.WriteString("没有符合条件的邮件。\n")
	}
	for i, h := range j.MailHeaders {
		from := h.Name
		if from == "" {
			from = h.From
		}
		flag := "未读"
		if h.Seen {
			flag = "已读"
		}
		at := time.UnixMilli(h.At).In(now.Location()).Format("01-02 15:04")
		fmt.Fprintf(&b, "## %d. %s\n\n%s · %s · %s\n\n", i+1, shorten(h.Subject, 160), shorten(from, 80), at, flag)
		if i >= 3 {
			continue
		}
		if sensitive.MatchString(h.Subject) {
			b.WriteString("可能含有敏感信息，已跳过正文。\n\n")
			continue
		}
		e.showStep(j, "mail_read")
		mail, err := e.readMail(ctx, j, h.Account, h.UID)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			b.WriteString("正文无法读取，仅列出标题。\n\n")
			continue
		}
		excerpt := shorten(strings.Join(strings.Fields(mail.Text), " "), 380)
		if sensitive.MatchString(excerpt) {
			excerpt = "可能含有敏感信息，已略去正文。"
		}
		fmt.Fprintf(&b, "> %s\n\n", excerpt)
	}
	e.showStep(j, "review_mail")
	j.add("mail_read", "已整理来信", fmt.Sprintf("检查了最近 %d 封可读取正文，保留未读标记。", j.MailReads))
	if err := j.file("收件箱简报-"+now.Format("2006-01-02"), "markdown", b.String()); err != nil {
		return err
	}
	j.finish(b.String())
	return nil
}

func (j *Job) makeDraft(account string, uid uint32, body string) (mb.Draft, error) {
	if !j.MailLoaded || !j.Work.Access.Mail {
		return mb.Draft{}, ErrEdit
	}
	if sensitive.MatchString(body) {
		return mb.Draft{}, errors.New("拒绝保存含敏感凭据的模型草稿")
	}
	for _, h := range j.MailHeaders {
		if h.Account == account && h.UID == uid {
			d := mb.Draft{Account: account, To: h.From, Subject: "Re: " + shorten(h.Subject, 150), Body: body}
			if err := mb.Validate(d); err != nil {
				return mb.Draft{}, err
			}
			for _, prior := range j.Drafts {
				if prior.Account == account && prior.To == d.To && prior.Subject == d.Subject {
					return mb.Draft{}, errors.New("回复草稿已经保存")
				}
			}
			return d, nil
		}
	}
	return mb.Draft{}, errors.New("请从本次任务检索的邮件中选择原发件人")
}
