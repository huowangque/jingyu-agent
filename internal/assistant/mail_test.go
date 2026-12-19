package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	mb "xiaojing/internal/mailbox"
)

type fakeMailbox struct {
	mu      sync.Mutex
	sent    []mb.Draft
	queries []mb.Query
	invalid bool
	fail    bool
}

func (*fakeMailbox) Check(context.Context, mb.Login) error { return nil }
func (f *fakeMailbox) Read(_ context.Context, l mb.Login, q mb.Query) ([]mb.Message, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.queries = append(f.queries, q)
	item := mb.Message{Account: l.ID, UID: 42, Validity: 25, Subject: "项目周报", From: "sender@example.org", Name: "同事", At: 1700000000000}
	if q.UID == 42 {
		if f.invalid {
			item.Validity++
		}
		item.Text = "项目已验收。请确认交付日期。"
		return []mb.Message{item}, nil
	}
	return []mb.Message{item, {Account: l.ID, UID: 53, Validity: 25, Subject: "验证码 987654", From: "test@example.org"}}, nil
}
func (f *fakeMailbox) Send(_ context.Context, _ mb.Login, d mb.Draft) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, d)
	if f.fail {
		return errors.New("mock timeout")
	}
	return nil
}
func addAccount(t *testing.T, a *API, send bool) (*fakeMailbox, mb.Account) {
	t.Helper()
	transport := &fakeMailbox{}
	a.Mail.transport = transport
	if err := a.Mail.connect(t.Context(), "sample@qq.com", "test-code-for-imap", send); err != nil {
		t.Fatal(err)
	}
	return transport, a.Mail.list()[0]
}
func TestMailCredentialsLocalAndEncrypted(t *testing.T) {
	a := appFor(t)
	_, info := addAccount(t, a, false)
	m := a.Mail
	if info.ID == "" || info.CanSend {
		t.Fatal("invalid default permission")
	}
	if bytes.Contains(jsonify(m.list()), []byte("test-code-for-imap")) {
		t.Fatal("secret in list")
	}
	raw := a.store.Local("mail-accounts")
	if len(raw) == 0 || bytes.Contains(raw, []byte(info.Address)) || bytes.Contains(raw, []byte("test-code-for-imap")) {
		t.Fatal("plaintext storage")
	}
	if err := m.connect(t.Context(), "SAMPLE@qq.com", "another", true); err == nil {
		t.Fatal("duplicate changed scope")
	}
	if _, err := m.prepare(mb.Draft{Account: info.ID, To: "peer@example.org", Subject: "回复", Body: "文字"}); err == nil {
		t.Fatal("readonly sent")
	}
	reopened := openMail(a.store, a.opts.Vault)
	login, err := reopened.login(info.ID)
	if err != nil || login.Code != "test-code-for-imap" {
		t.Fatal("cannot decrypt")
	}
	other, _ := LocalVault(t.TempDir())
	if !openMail(a.store, other).unavailable {
		t.Fatal("wrong key should fail closed")
	}
	if err := reopened.disconnect(info.ID); err != nil {
		t.Fatal(err)
	}
	if len(a.store.Local("mail-accounts")) != 0 || len(openMail(a.store, a.opts.Vault).list()) != 0 {
		t.Fatal("credentials still stored")
	}
}
func TestMailSendRequiresExactPreviewOnce(t *testing.T) {
	a := appFor(t)
	f, info := addAccount(t, a, true)
	m := a.Mail
	draft := mb.Draft{Account: info.ID, To: "peer@example.org", Subject: "验收", Body: "记录已收到。"}
	preview, err := m.prepare(draft)
	if err != nil || len(f.sent) != 0 || preview.Draft != draft {
		t.Fatal("bad preview", err)
	}
	call := func(header bool) int {
		req := httptest.NewRequest(http.MethodPost, "/api/mail", bytes.NewReader(jsonify(mailCommand{Action: "send", Ticket: preview.Token, Draft: mb.Draft{To: "different@example.org", Body: "changed"}})))
		if header {
			req.Header.Set("X-Xiaojing-Action", "send-mail")
		}
		w := httptest.NewRecorder()
		a.mailEndpoint(w, req)
		return w.Code
	}
	if call(false) != 403 || len(f.sent) != 0 {
		t.Fatal("missing confirmation was accepted")
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() { _ = call(true) })
	}
	wg.Wait()
	if len(f.sent) != 1 || f.sent[0] != draft {
		t.Fatalf("replay, missing or wrong draft: %#v", f.sent)
	}
	f.fail = true
	preview, _ = m.prepare(draft)
	if call(true) == 200 || call(true) == 200 || len(f.sent) != 2 {
		t.Fatal("timeout allowed a retry")
	}
	preview, _ = m.prepare(draft)
	p := m.pending[preview.Token]
	p.Expires = instant() - 1
	m.pending[p.Token] = p
	if call(true) == 200 {
		t.Fatal("expired preview accepted")
	}
	preview, _ = m.prepare(draft)
	if err := m.disconnect(info.ID); err != nil {
		t.Fatal(err)
	}
	if call(true) == 200 || len(f.sent) != 2 {
		t.Fatal("revoked mailbox could send")
	}
}
func TestMailJobBoundToAccountsAndUIDs(t *testing.T) {
	a := appFor(t)
	f, info := addAccount(t, a, false)
	w := sampleWork("mail")
	w.Goal = "整理未读来信"
	w.Access.Mail = true
	w.Auto = true
	w.Follow = true
	w.MailAccounts = []string{info.ID}
	w.MailQuery = "项目"
	w.UnreadMail = true
	if err := parseWork(&w); err != nil || w.Auto || w.Follow {
		t.Fatal("unsafe permission", err)
	}
	if w.Effort != "high" {
		t.Fatal("wrong default", w.Effort)
	}
	external := w
	external.Access.Web = true
	if err := parseWork(&external); err == nil {
		t.Fatal("mail leaked to web")
	}
	external = w
	external.Access.Browser = true
	external.StartURL = "https://example.org/"
	if err := parseWork(&external); err == nil {
		t.Fatal("mail+browser accepted")
	}
	j := &Job{Work: w}
	e := a.Agent
	if _, err := e.readMail(t.Context(), j, info.ID, 42); err == nil {
		t.Fatal("read before listing")
	}
	result, _, err := e.mailList(t.Context(), j)
	if err != nil || !strings.Contains(result, "项目周报") || strings.Contains(result, "987654") || strings.Contains(result, "test-code-for-imap") {
		t.Fatal("header privacy", err)
	}
	if len(f.queries) != 1 || !f.queries[0].Unread || f.queries[0].Keyword != "项目" || f.queries[0].Limit != 12 {
		t.Fatal("query scope")
	}
	for _, request := range []mb.Message{{Account: "wrong", UID: 42}, {Account: info.ID, UID: 91}} {
		if _, err := e.readMail(t.Context(), j, request.Account, request.UID); err == nil {
			t.Fatal("bad UID")
		}
		if _, err := j.makeDraft(request.Account, request.UID, "您好"); err == nil {
			t.Fatal("unknown recipient")
		}
	}
	f.invalid = true
	if _, err := e.readMail(t.Context(), j, info.ID, 42); err == nil {
		t.Fatal("ignored UIDVALIDITY")
	}
	f.invalid = false
	for range 5 {
		if _, err := e.readMail(t.Context(), j, info.ID, 42); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := e.readMail(t.Context(), j, info.ID, 42); err == nil {
		t.Fatal("read limit")
	}
	reply, err := j.makeDraft(info.ID, 42, "您好")
	if err != nil || reply.To != "sender@example.org" || reply.Subject != "Re: 项目周报" || len(f.sent) != 0 {
		t.Fatal("draft should be bound to originating sender", err)
	}
	j.Drafts = append(j.Drafts, reply)
	if _, err := j.makeDraft(info.ID, 42, "您好"); err == nil {
		t.Fatal("duplicate draft")
	}
	j = &Job{Work: w}
	if err := e.mailBrief(t.Context(), j); err != nil {
		t.Fatal(err)
	}
	if j.Status != "done" || len(j.Outputs) != 1 || !strings.Contains(j.Result, "项目已验收") || len(f.sent) != 0 {
		t.Fatal("wrong report")
	}
	buf, _ := json.Marshal(j)
	if bytes.Contains(buf, []byte("test-code-for-imap")) || bytes.Contains(buf, []byte("987654")) {
		t.Fatal("credential found in job")
	}
}
