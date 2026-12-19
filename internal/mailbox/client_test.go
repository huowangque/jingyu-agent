package mailbox

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestProviderTargets(t *testing.T) {
	for domain, host := range map[string]string{"qq.com": "qq.com", "foxmail.com": "qq.com", "163.com": "163.com", "126.com": "126.com", "yeah.net": "yeah.net"} {
		login, err := Parse("User@"+domain, "test-code", false)
		if err != nil {
			t.Fatal(err)
		}
		imap, smtp, err := targets(login)
		if err != nil || imap != "imap."+host || smtp != "smtp."+host || login.CanSend {
			t.Fatalf("bad server for %s", domain)
		}
		raw, _ := json.Marshal(login)
		if bytes.Contains(raw, []byte("test-code")) {
			t.Fatal("code in client payload")
		}
	}
	for _, bad := range []string{"evil@local.test", "evil@qq.com.evil", "one@qq.com, two@126.com", "x@127.0.0.1", "name@qq.com\r\ncc:test"} {
		if _, err := Parse(bad, "test-code", false); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
}
func TestMailHeaderBoundariesAndMIME(t *testing.T) {
	d := Draft{Account: "test", To: "user@example.org", Subject: "海岸项目进度", Body: "您好！\n请核对交付计划。"}
	raw, err := encode("from@163.com", d)
	if err != nil {
		t.Fatal(err)
	}
	text, clipped, err := extract(bytes.NewReader(raw))
	if err != nil || clipped || strings.ReplaceAll(text, "\r\n", "\n") != d.Body {
		t.Fatal(text, err)
	}
	for _, bad := range []Draft{{To: d.To, Subject: "a\r\nBcc: other@example.org", Body: d.Body}, {To: d.To + ",other@example.org", Subject: d.Subject, Body: d.Body}, {To: d.To, Subject: d.Subject, Body: "\x00"}} {
		if Validate(bad) == nil {
			t.Fatal("invalid draft accepted")
		}
	}
	html := "Content-Type: text/html; charset=utf-8\r\n\r\n<html><head><style>do-not-read</style></head><body><p>交付 &amp; 验收</p><script>do-not-read</script><img src='https://remote.example/image'></body></html>"
	text, _, err = extract(strings.NewReader(html))
	if err != nil || !strings.Contains(text, "交付 & 验收") || strings.Contains(text, "do-not-read") || strings.Contains(text, "remote.example") {
		t.Fatalf("HTML extraction: %s, %v", text, err)
	}
	gbk := "Content-Type: text/plain; charset=gbk\r\n\r\n\xc4\xe3\xba\xc3"
	text, _, err = extract(strings.NewReader(gbk))
	if err != nil || text != "你好" {
		t.Fatalf("gbk %q, %v", text, err)
	}
	msg := "Content-Type: multipart/mixed; boundary=sample\r\n\r\n--sample\r\nContent-Type: text/plain\r\n\r\nbody\r\n--sample\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=never.txt\r\n\r\nshould-not-read\r\n--sample--\r\n"
	text, _, err = extract(strings.NewReader(msg))
	if err != nil || text != "body" {
		t.Fatalf("attachment was read %s", text)
	}
}
