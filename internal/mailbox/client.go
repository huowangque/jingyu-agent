// Package mailbox is the only part of the assistant that speaks IMAP or
// SMTP. It never gives a model the password, raw protocol, or writable IMAP.
package mailbox

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-imap"
	id "github.com/emersion/go-imap-id"
	"github.com/emersion/go-imap/client"
	"github.com/emersion/go-message/charset"
	msg "github.com/emersion/go-message/mail"
	"golang.org/x/net/html"
)

type Account struct {
	ID       string `json:"id"`
	Address  string `json:"address"`
	Provider string `json:"provider"`
	CanSend  bool   `json:"canSend"`
}
type Login struct {
	Account
	Code string `json:"-"`
}
type Message struct {
	UID      uint32 `json:"uid"`
	Validity uint32 `json:"validity"`
	Account  string `json:"account"`
	Subject  string `json:"subject"`
	Name     string `json:"name"`
	From     string `json:"from"`
	At       int64  `json:"at"`
	Seen     bool   `json:"seen"`
	Text     string `json:"text,omitempty"`
	Clipped  bool   `json:"clipped,omitempty"`
}
type Query struct {
	Unread   bool   `json:"unread"`
	Limit    int    `json:"limit"`
	UID      uint32 `json:"uid"`
	Validity uint32 `json:"validity"`
	Keyword  string `json:"keyword"`
}
type Draft struct {
	Account string `json:"account"`
	To      string `json:"to"`
	Subject string `json:"subject"`
	Body    string `json:"body"`
}
type Service interface {
	Check(context.Context, Login) error
	Read(context.Context, Login, Query) ([]Message, error)
	Send(context.Context, Login, Draft) error
}
type Client struct{}
type providers struct{ label, domain string }

var allowed = map[string]providers{
	"qq.com":      {"QQ 邮箱", "qq.com"},
	"foxmail.com": {"QQ 邮箱", "qq.com"},
	"163.com":     {"网易 163", "163.com"},
	"126.com":     {"网易 126", "126.com"},
	"yeah.net":    {"网易 yeah.net", "yeah.net"},
}

func address(raw string) bool {
	a, err := mail.ParseAddress(raw)
	return err == nil && a.Address == raw && len(raw) <= 254 && !strings.ContainsAny(raw, "\r\n <>;,") && strings.Count(raw, "@") == 1
}
func Parse(raw, code string, send bool) (Login, error) {
	email := strings.ToLower(strings.TrimSpace(raw))
	if !address(email) {
		return Login{}, errors.New("请填写完整邮箱地址")
	}
	_, domain, _ := strings.Cut(email, "@")
	p, ok := allowed[domain]
	if !ok {
		return Login{}, errors.New("当前支持 QQ 邮箱、Foxmail、网易 163、126 和 yeah.net 个人邮箱")
	}
	code = strings.TrimSpace(code)
	if len(code) < 6 || len(code) > 160 || strings.ContainsAny(code, "\t\r\n\x00") {
		return Login{}, errors.New("请输入邮箱的客户端授权码")
	}
	return Login{Account: Account{Address: email, CanSend: send, Provider: p.label}, Code: code}, nil
}
func targets(l Login) (string, string, error) {
	_, domain, _ := strings.Cut(l.Address, "@")
	p, ok := allowed[domain]
	if !ok || !address(l.Address) {
		return "", "", errors.New("邮箱服务不支持")
	}
	return "imap." + p.domain, "smtp." + p.domain, nil
}
func dial(ctx context.Context, host, port string) (net.Conn, error) {
	d := tls.Dialer{NetDialer: &net.Dialer{Timeout: 10 * time.Second}, Config: &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}}
	conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(host, port))
	if err != nil {
		return nil, errors.New("无法建立加密连接，请检查网络能否访问 " + host + ":" + port)
	}
	_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
	return conn, nil
}
func inbox(ctx context.Context, l Login, fn func(*client.Client, *imap.MailboxStatus) error) error {
	host, _, err := targets(l)
	if err != nil {
		return err
	}
	conn, err := dial(ctx, host, "993")
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	c, err := client.New(conn)
	if err != nil {
		return errors.New("无法打开邮箱连接")
	}
	c.Timeout = 17 * time.Second
	c.ErrorLog = discardLogger{}
	if err = c.Login(l.Address, l.Code); err != nil {
		return errors.New("邮箱登录失败，请先在邮箱网页设置中开启 IMAP，并使用客户端授权码")
	}
	defer c.Logout()
	app := id.NewClient(c)
	if can, _ := app.SupportID(); can {
		_, _ = app.ID(id.ID{id.FieldName: "XiaoJing", id.FieldVersion: "1.0", id.FieldOS: runtime.GOOS, id.FieldVendor: "XiaoJing"})
	}
	box, err := c.Select("INBOX", true)
	if err != nil {
		return errors.New("无法以只读模式打开收件箱，请检查 IMAP 访问权限或异地登录验证")
	}
	return fn(c, box)
}

type discardLogger struct{}

func (discardLogger) Printf(string, ...any) {}
func (discardLogger) Println(...any)        {}
func (Client) Check(ctx context.Context, l Login) error {
	return inbox(ctx, l, func(_ *client.Client, _ *imap.MailboxStatus) error { return nil })
}
func decode(s string) string {
	d := mime.WordDecoder{CharsetReader: charset.Reader}
	if v, err := d.DecodeHeader(s); err == nil {
		return strings.ToValidUTF8(v, "")
	}
	return strings.ToValidUTF8(s, "")
}
func truncate(s string, n int) string {
	if utf8.RuneCountInString(s) > n {
		return string([]rune(s))[:n]
	}
	return s
}
func (Client) Read(ctx context.Context, l Login, q Query) ([]Message, error) {
	output := []Message{}
	err := inbox(ctx, l, func(c *client.Client, box *imap.MailboxStatus) error {
		if q.UID != 0 && q.Validity != box.UidValidity {
			return errors.New("收件箱索引已改变，请刷新后重新打开")
		}
		if box.Messages == 0 {
			return nil
		}
		size := min(max(q.Limit, 1), 50)
		set := new(imap.SeqSet)
		details := q.UID > 0
		items := []imap.FetchItem{imap.FetchUid, imap.FetchEnvelope, imap.FetchFlags, imap.FetchInternalDate, imap.FetchRFC822Size}
		section := &imap.BodySectionName{Peek: true, Partial: []int{0, 2 << 20}}
		if details {
			set.AddNum(q.UID)
			items = append(items, section.FetchItem())
		} else {
			search := imap.NewSearchCriteria()
			if q.Unread {
				search.WithoutFlags = []string{imap.SeenFlag}
			}
			search.WithoutFlags = append(search.WithoutFlags, imap.DeletedFlag)
			if k := strings.TrimSpace(q.Keyword); k != "" {
				if len(k) > 300 || strings.ContainsAny(k, "\n\r\x00") {
					return errors.New("搜索关键词格式不正确")
				}
				search.Header.Set("Subject", k)
			}
			ids, err := c.UidSearch(search)
			if err != nil {
				return errors.New("检索邮件失败，请稍后再试")
			}
			if len(ids) == 0 {
				return nil
			}
			slices.Sort(ids)
			set.AddNum(ids[max(0, len(ids)-size):]...)
		}
		stream := make(chan *imap.Message, 4)
		done := make(chan error, 1)
		go func() { done <- c.UidFetch(set, items, stream) }()
		var decodeError error
		for m := range stream {
			if m == nil || m.Uid == 0 || m.Envelope == nil {
				continue
			}
			h := m.Envelope
			value := Message{Account: l.ID, UID: m.Uid, Validity: box.UidValidity, Subject: truncate(decode(h.Subject), 500), At: m.InternalDate.UnixMilli(), Seen: slices.Contains(m.Flags, imap.SeenFlag)}
			if value.Subject == "" {
				value.Subject = "（无主题）"
			}
			if value.At < 1 && !h.Date.IsZero() {
				value.At = h.Date.UnixMilli()
			}
			if len(h.From) > 0 && h.From[0] != nil {
				value.Name = truncate(decode(h.From[0].PersonalName), 120)
				value.From = truncate(h.From[0].Address(), 300)
			}
			if details {
				if m.Uid != q.UID {
					continue
				}
				body := m.GetBody(section)
				if body == nil {
					for _, part := range m.Body {
						body = part
						break
					}
				}
				if body == nil {
					decodeError = errors.New("邮件正文暂时无法读取")
					continue
				}
				text, clipped, err := extract(body)
				if err != nil {
					decodeError = err
					continue
				}
				value.Text = text
				value.Clipped = clipped || m.Size > 2<<20
			}
			output = append(output, value)
		}
		if err := <-done; err != nil {
			return errors.New("读取邮件失败，请稍后再试")
		}
		if decodeError != nil {
			return decodeError
		}
		if details && len(output) == 0 {
			return errors.New("没有找到这封邮件，请刷新收件箱")
		}
		sort.Slice(output, func(i, j int) bool { return output[i].UID > output[j].UID })
		return nil
	})
	return output, err
}

func readableHTML(raw string) string {
	t := html.NewTokenizer(strings.NewReader(raw))
	var b strings.Builder
	skip := ""
	for {
		typ := t.Next()
		if typ == html.ErrorToken {
			break
		}
		token := t.Token()
		if skip != "" {
			if typ == html.EndTagToken && token.Data == skip {
				skip = ""
			}
			continue
		}
		if typ == html.StartTagToken {
			switch token.Data {
			case "script", "style", "head", "svg", "noscript", "template":
				skip = token.Data
			case "br", "div", "p", "li", "tr", "hr", "h1", "h2", "h3":
				b.WriteString("\n")
			}
		}
		if typ == html.TextToken {
			b.WriteString(token.Data)
			b.WriteString(" ")
		}
	}
	lines := []string{}
	for _, s := range strings.Split(b.String(), "\n") {
		if line := strings.Join(strings.Fields(s), " "); line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\n")
}
func extract(src io.Reader) (string, bool, error) {
	r, err := msg.CreateReader(io.LimitReader(src, 2<<20))
	if r == nil || err != nil {
		return "", false, errors.New("无法解析邮件编码")
	}
	defer r.Close()
	var plain, rich strings.Builder
	clipped := false
	for i := 0; i < 50; i++ {
		p, err := r.NextPart()
		if err != nil {
			if err != io.EOF {
				clipped = true
			}
			break
		}
		h, ok := p.Header.(*msg.InlineHeader)
		if !ok {
			continue
		}
		typ, _, _ := h.ContentType()
		if typ != "text/plain" && typ != "text/html" {
			continue
		}
		content, err := io.ReadAll(io.LimitReader(p.Body, 512<<10))
		if err != nil || len(content) == 512<<10 {
			clipped = true
		}
		if typ == "text/plain" {
			plain.Write(content)
			plain.WriteString("\n")
		} else {
			rich.WriteString(readableHTML(string(content)))
			rich.WriteString("\n")
		}
		if plain.Len()+rich.Len() > 560000 {
			clipped = true
			break
		}
	}
	s := strings.TrimSpace(plain.String())
	if s == "" {
		s = strings.TrimSpace(rich.String())
	}
	s = strings.ToValidUTF8(strings.ReplaceAll(s, "\x00", ""), "")
	if s == "" {
		return "", false, errors.New("未找到可用正文，暂不提取附件或加密邮件")
	}
	return truncate(s, 42000), clipped || utf8.RuneCountInString(s) > 42000, nil
}
func Validate(d Draft) error {
	if !address(d.To) {
		return errors.New("请填写一位收件人的完整邮箱地址")
	}
	if strings.TrimSpace(d.Subject) == "" || strings.ContainsAny(d.Subject, "\r\n\x00") || len(d.Subject) > 600 {
		return errors.New("请检查主题，不可换行或超过 600 字节")
	}
	if strings.TrimSpace(d.Body) == "" || strings.ContainsRune(d.Body, 0) || len(d.Body) > 120000 {
		return errors.New("请检查邮件正文，最多 120 KB")
	}
	return nil
}
func encode(from string, d Draft) ([]byte, error) {
	if !address(from) {
		return nil, errors.New("发件地址无效")
	}
	if err := Validate(d); err != nil {
		return nil, err
	}
	var b bytes.Buffer
	var n [16]byte
	_, _ = rand.Read(n[:])
	domain := strings.Split(from, "@")[1]
	fmt.Fprintf(&b, "From: %s\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: <%s@%s>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n", from, d.To, mime.QEncoding.Encode("UTF-8", d.Subject), time.Now().Format(time.RFC1123Z), hex.EncodeToString(n[:]), domain)
	w := quotedprintable.NewWriter(&b)
	_, err := io.WriteString(w, d.Body)
	if err != nil {
		return nil, err
	}
	if err = w.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}
func (Client) Send(ctx context.Context, l Login, d Draft) error {
	if !l.CanSend || l.ID != d.Account {
		return errors.New("此邮箱未授权发送")
	}
	body, err := encode(l.Address, d)
	if err != nil {
		return err
	}
	_, host, err := targets(l)
	if err != nil {
		return err
	}
	conn, err := dial(ctx, host, "465")
	if err != nil {
		return err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		return errors.New("SMTP 服务未响应")
	}
	defer c.Close()
	if err = c.Auth(smtp.PlainAuth("", l.Address, l.Code, host)); err != nil {
		return errors.New("SMTP 登录失败，请检查发信权限及授权码")
	}
	if c.Mail(l.Address) != nil || c.Rcpt(d.To) != nil {
		return errors.New("邮件服务拒绝发件人或收件人地址")
	}
	w, err := c.Data()
	if err != nil {
		return errors.New("邮件服务暂时不接受发信")
	}
	if _, err = w.Write(body); err != nil {
		return errors.New("发送中断，请先核对是否发送成功，避免重复发信")
	}
	if err = w.Close(); err != nil {
		return errors.New("未收到服务器成功回执，请核对邮箱，避免重复发信")
	}
	_ = c.Quit()
	return nil
}
