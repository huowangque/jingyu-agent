package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"xiaojing/internal/domestic"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestGroupBotsRequirePrivateOneUseReceipt(t *testing.T) {
	for name, setting := range map[string]botSetting{
		"wecom":    {"公司提醒", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test-key-private", ""},
		"dingtalk": {"公司提醒", "https://oapi.dingtalk.com/robot/send?access_token=test-key-private", "test-sign"},
		"feishu":   {"公司提醒", "https://open.feishu.cn/open-apis/bot/v2/hook/test-key-private", "test-sign"},
	} {
		t.Run(name, func(t *testing.T) {
			a := appFor(t)
			ctx := t.Context()
			submit := func(cmd botCommand) (any, error) { cmd.Provider = name; return a.Bots.handle(ctx, cmd) }
			calls := 0
			a.Bots.client.Transport = transportFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.URL.Host != botHosts[name] || r.Method != "POST" || r.URL.Scheme != "https" {
					t.Fatal("unexpected destination")
				}
				var payload struct {
					Text      struct{ Content string }
					Content   struct{ Text string }
					Timestamp string
					Sign      string
				}
				if json.NewDecoder(r.Body).Decode(&payload) != nil || payload.Text.Content+payload.Content.Text != "已核对的内容" {
					t.Fatal("content changed")
				}
				if name == "dingtalk" {
					q := r.URL.Query()
					if q.Get("timestamp") == "" || q.Get("sign") != signature(setting.Secret, q.Get("timestamp")+"\n"+setting.Secret) {
						t.Fatal("invalid DingTalk signature")
					}
				}
				if name == "feishu" && (payload.Timestamp == "" || payload.Sign != signature(payload.Timestamp+"\n"+setting.Secret, "")) {
					t.Fatal("invalid Feishu signature")
				}
				if calls == 2 {
					return nil, errors.New("no response")
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"code":0,"errcode":0}`)), Header: http.Header{}}, nil
			})
			for _, invalid := range []string{strings.Replace(setting.Endpoint, "https:", "http:", 1), strings.Replace(setting.Endpoint, botHosts[name], "not-a-bot.invalid", 1), setting.Endpoint + "#fragment", setting.Endpoint + "&target=invalid"} {
				changed := setting
				changed.Endpoint = invalid
				if _, err := submit(botCommand{Action: "save", Config: changed}); err == nil {
					t.Fatal("accepted an invalid endpoint")
				}
			}
			if _, err := submit(botCommand{Action: "save", Config: setting}); err != nil {
				t.Fatal(err)
			}
			encrypted := string(a.store.Local("domestic-bot/" + name))
			if encrypted == "" || strings.Contains(encrypted, "test-key-private") || strings.Contains(encrypted, "test-sign") {
				t.Fatal("plaintext stored")
			}
			status, err := submit(botCommand{Action: "status"})
			if err != nil || strings.Contains(string(jsonify(status)), "test-") {
				t.Fatal("credential in status")
			}
			for _, bad := range []string{" ", "@所有人 你好", "一个 API_key=secret", "@all", "<at user_id=all>"} {
				if _, err = submit(botCommand{Action: "preview", Text: bad}); err == nil {
					t.Fatal("accepted invalid message")
				}
			}
			check := func() botCommand {
				v, err := submit(botCommand{Action: "preview", Text: "已核对的内容"})
				if err != nil {
					t.Fatal(err)
				}
				return botCommand{Action: "send", Provider: name, Ticket: v.(reviewedMessage).Ticket, Text: "替换内容"}
			}
			first := check()
			if calls != 0 {
				t.Fatal("sent while preparing")
			}
			plain := apiCall(a, "POST", "/api/group", a.opts.Token, jsonify(first), nil)
			if plain.Code != 403 || calls != 0 {
				t.Fatal("handshake not required")
			}
			if _, err = submit(botCommand{Action: "save", Config: setting}); err != nil {
				t.Fatal(err)
			}
			if _, err = submit(first); err == nil || calls != 0 {
				t.Fatal("configuration update kept pending ticket")
			}
			cmd := check()
			reply := apiCall(a, "POST", "/api/group", a.opts.Token, jsonify(cmd), map[string]string{"X-Xiaojing-Action": "send-to-group"})
			if reply.Code != 200 || calls != 1 {
				t.Fatal(reply.Code, calls)
			}
			if _, err = submit(cmd); err == nil || calls != 1 {
				t.Fatal("duplicate message")
			}
			missing := check()
			if _, err = submit(missing); err == nil || !strings.Contains(err.Error(), "回执") || !strings.Contains(err.Error(), "重复发送") {
				t.Fatal("missing error for uncertain response")
			}
			if _, err = submit(missing); err == nil || calls != 2 {
				t.Fatal("retry after uncertain response")
			}
			if _, err = submit(botCommand{Action: "remove"}); err != nil || len(a.store.Local("domestic-bot/"+name)) != 0 {
				t.Fatal("removal failed")
			}
		})
	}
}
func TestDomesticRailReportStaysInAssignedSpace(t *testing.T) {
	a := companyFixture(t)
	e := a.Agent
	a.publicClient.Transport = transportFunc(func(r *http.Request) (*http.Response, error) {
		t.Fatal("rail planning should not make external requests")
		return nil, context.Canceled
	})
	w := sampleWork("domestic")
	w.Scope = foxID
	w.Goal = "查询明天北京南到上海虹桥的高铁并归档"
	w.Domestic = &domestic.Query{Kind: "rail", From: "北京南", To: "上海虹桥", Offset: 1}
	w.InChat = true
	w.Access = Grants{}
	w.ReadOnly = true
	w.Builtin = true
	w.Archive = true
	j := expectWork(t, e, w, "")
	if j.Status != "done" || len(j.Outputs) != 1 || len(j.Links) != 1 || !strings.HasPrefix(j.Links[0].URL, "https://kyfw.12306.cn/") || !strings.Contains(j.Result, "尚未购票") || len(j.Receipts) != 1 {
		t.Fatalf("missing report: %s %s", j.Error, j.Result)
	}
	for _, id := range []string{"turn_" + j.ID, j.Receipts[0].ID} {
		cur, err := e.scopedData(id)
		if err != nil || cur.Scope != foxID || !strings.Contains(string(cur.Data), "12306") {
			t.Fatal("missing receipt or scope")
		}
	}
	if _, err := e.dataFor("", j.Receipts[0].ID); err == nil {
		t.Fatal("read from another workspace")
	}
	w.Access = Grants{Memory: true}
	if _, err := e.queue(w, "", ""); err == nil {
		t.Fatal("granted private memory to public query")
	}
}
