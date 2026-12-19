package assistant

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	wb "xiaojing/internal/whalebrowser"
)

type botSetting struct {
	Name     string `json:"name"`
	Endpoint string `json:"endpoint"`
	Secret   string `json:"secret"`
}
type botCommand struct {
	Action   string     `json:"action"`
	Provider string     `json:"provider"`
	Config   botSetting `json:"config"`
	Text     string     `json:"text"`
	Ticket   string     `json:"ticket"`
}
type reviewedMessage struct {
	Provider string `json:"provider"`
	Name     string `json:"name"`
	Text     string `json:"text"`
	Expires  int64  `json:"expires"`
	Ticket   string `json:"ticket"`
}
type groupBots struct {
	mu      sync.Mutex
	pending reviewedMessage
	client  *http.Client
	vault   Vault
	store   *Store
}

func newGroupBots(s *Store, v Vault) *groupBots {
	c := fixedClient(14 * time.Second)
	c.Transport = wb.PublicTransport()
	return &groupBots{store: s, vault: v, client: c}
}

var botHosts = map[string]string{"wecom": "qyapi.weixin.qq.com", "feishu": "open.feishu.cn", "dingtalk": "oapi.dingtalk.com"}
var botToken = regexp.MustCompile(`^[0-9a-zA-Z_-]{10,180}$`)
var botForbidden = regexp.MustCompile(`(?i)@所有人|@全体|@all|<at\b|api[_-]?key\s*[:=]|sk-\w{10,}|/open-apis/bot/v2/hook/|/robot/send\?access_token=|/cgi-bin/webhook/send\?key=`)

func (b botSetting) valid(p string) bool {
	u, err := url.Parse(b.Endpoint)
	if err != nil || u.Scheme != "https" || u.Host != botHosts[p] || u.User != nil || u.Fragment != "" || u.RawPath != "" || len(b.Secret) > 240 || strings.ContainsAny(b.Secret, "\r\n") || len(b.Name) > 180 || b.Name == "" || strings.ContainsAny(b.Name, "\n\r") || botForbidden.MatchString(b.Name) {
		return false
	}
	switch p {
	case "wecom":
		return u.Path == "/cgi-bin/webhook/send" && b.Secret == "" && botToken.MatchString(strings.TrimPrefix(u.RawQuery, "key=")) && strings.HasPrefix(u.RawQuery, "key=")
	case "feishu":
		return u.RawQuery == "" && strings.HasPrefix(u.Path, "/open-apis/bot/v2/hook/") && botToken.MatchString(strings.TrimPrefix(u.Path, "/open-apis/bot/v2/hook/"))
	case "dingtalk":
		return u.Path == "/robot/send" && strings.HasPrefix(u.RawQuery, "access_token=") && botToken.MatchString(strings.TrimPrefix(u.RawQuery, "access_token="))
	}
	return false
}
func signature(key, text string) string {
	h := hmac.New(sha256.New, []byte(key))
	h.Write([]byte(text))
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}
func (g *groupBots) deliver(ctx context.Context, p string, account botSetting, text string) error {
	endpoint := account.Endpoint
	now := time.Now()
	payload := mapping{"msgtype": "text", "text": mapping{"content": text}}
	if p == "feishu" {
		payload = mapping{"msg_type": "text", "content": mapping{"text": text}}
		if account.Secret != "" {
			stamp := strconv.FormatInt(now.Unix(), 10)
			payload["timestamp"] = stamp
			payload["sign"] = signature(stamp+"\n"+account.Secret, "")
		}
	}
	if p == "dingtalk" {
		payload["at"] = mapping{"isAtAll": false}
		if account.Secret != "" {
			stamp := strconv.FormatInt(now.UnixMilli(), 10)
			endpoint += "&timestamp=" + stamp + "&sign=" + url.QueryEscape(signature(account.Secret, stamp+"\n"+account.Secret))
		}
	}
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, bytes.NewReader(jsonify(payload)))
	if err != nil {
		return ErrEdit
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	res, err := g.client.Do(req)
	if err != nil {
		return errors.New("未取得平台回执。请先查看群聊，避免重复发送")
	}
	defer res.Body.Close()
	var ack struct {
		Code   *int `json:"code"`
		Err    *int `json:"errcode"`
		Status *int `json:"StatusCode"`
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(&ack) != nil {
		return errors.New("没有获得有效平台回执，请在原群核对")
	}
	code := ack.Err
	if p == "feishu" {
		code = ack.Code
		if code == nil {
			code = ack.Status
		}
	}
	if code == nil || *code != 0 {
		return errors.New("平台未确认成功，请检查群机器人、签名和关键词配置")
	}
	return nil
}
func (g *groupBots) handle(ctx context.Context, cmd botCommand) (any, error) {
	p := cmd.Provider
	if botHosts[p] == "" || g.vault == nil {
		return nil, ErrEdit
	}
	name := "domestic-bot/" + p
	g.mu.Lock()
	locked := true
	defer func() {
		if locked {
			g.mu.Unlock()
		}
	}()
	if cmd.Action == "remove" {
		g.pending = reviewedMessage{}
		return true, g.store.SaveLocal(name, nil)
	}
	if cmd.Action == "save" {
		account := cmd.Config
		account.Name = strings.TrimSpace(account.Name)
		account.Secret = strings.TrimSpace(account.Secret)
		account.Endpoint = strings.TrimSpace(account.Endpoint)
		if !account.valid(p) {
			return nil, errors.New("请核对群名称、厂商官方 Webhook 地址和签名密钥")
		}
		enc, err := g.vault.Seal(jsonify(account))
		if err != nil {
			return nil, errors.New("凭据保护失败")
		}
		g.pending = reviewedMessage{}
		return mapping{"name": account.Name}, g.store.SaveLocal(name, enc)
	}
	data := g.store.Local(name)
	if len(data) == 0 {
		if cmd.Action == "status" {
			return mapping{"name": ""}, nil
		}
		return nil, errors.New("请先配置群机器人")
	}
	raw, err := g.vault.Open(data)
	var account botSetting
	if err != nil || json.Unmarshal(raw, &account) != nil || !account.valid(p) {
		return nil, errors.New("请重新配置群机器人")
	}
	switch cmd.Action {
	case "status":
		return mapping{"name": account.Name}, nil
	case "preview":
		text := strings.TrimSpace(cmd.Text)
		if len(text) < 1 || len(text) > 2000 || botForbidden.MatchString(text) {
			return nil, errors.New("内容须在 2,000 字节内，不能包含凭据或提醒全体成员")
		}
		g.pending = reviewedMessage{p, account.Name, text, time.Now().Add(2 * time.Minute).UnixMilli(), Secret()}
		return g.pending, nil
	case "send":
		m := g.pending
		if m.Provider != p || m.Expires < instant() || m.Ticket != cmd.Ticket || cmd.Ticket == "" {
			return nil, errors.New("确认已过期或已使用，请重新核对")
		}
		g.pending = reviewedMessage{}
		locked = false
		g.mu.Unlock()
		return true, g.deliver(ctx, p, account, m.Text)
	}
	return nil, ErrEdit
}
func (a *API) botEndpoint(w http.ResponseWriter, r *http.Request) {
	var cmd botCommand
	if !read(w, r, 20000, &cmd) {
		return
	}
	if cmd.Action == "send" && r.Header.Get("X-Xiaojing-Action") != "send-to-group" {
		problem(w, 403, "请在小鲸里核对发送内容")
		return
	}
	result, err := a.Bots.handle(r.Context(), cmd)
	if err != nil {
		problem(w, 400, err.Error())
		return
	}
	send(w, 200, result)
}
