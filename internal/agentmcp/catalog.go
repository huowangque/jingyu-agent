// Package agentmcp is an MCP client. The embedded manifest is reference
// material only. It never installs packages, executes directory commands,
// loads icons or delegates authentication to a URL supplied by tool output.
package agentmcp

import (
	_ "embed"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"

	wb "xiaojing/internal/whalebrowser"
)

//go:embed catalog.json
var catalogJSON []byte

type Directory struct {
	UpdatedAt  string `json:"updatedAt"`
	Categories []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"categories"`
	Services []Service `json:"services"`
}
type Service struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	English      string   `json:"nameEn,omitempty"`
	Category     string   `json:"category"`
	Color        string   `json:"color"`
	Summary      string   `json:"summary"`
	URL          string   `json:"url"`
	Types        []string `json:"types"`
	Access       []string `json:"access"`
	Risk         string   `json:"risk"`
	Status       string   `json:"status"`
	Keywords     []string `json:"keywords,omitempty"`
	Aliases      []string `json:"aliases,omitempty"`
	Requirements string   `json:"requirements,omitempty"`
	Cost         string   `json:"cost,omitempty"`
	Steps        []struct {
		Text string `json:"text"`
		URL  string `json:"url"`
	} `json:"steps,omitempty"`
	Transport string     `json:"transport"`
	Endpoints []Endpoint `json:"endpoints,omitempty"`
}
type Endpoint struct {
	Label     string            `json:"label"`
	Note      string            `json:"note,omitempty"`
	Transport string            `json:"transport"`
	URL       string            `json:"url"`
	Headers   map[string]string `json:"headers,omitempty"`
	Fields    []string          `json:"fields,omitempty"`
}

var catalog Directory
var byID = map[string]Service{}
var hole = regexp.MustCompile(`<([^<>]{1,90})>`)

func init() {
	if json.Unmarshal(catalogJSON, &catalog) != nil {
		panic("invalid service catalog")
	}
	for i := range catalog.Services {
		s := &catalog.Services[i]
		for k := range s.Endpoints {
			ep := &s.Endpoints[k]
			texts := []string{ep.URL}
			for _, v := range ep.Headers {
				texts = append(texts, v)
			}
			for _, value := range texts {
				for _, piece := range hole.FindAllStringSubmatch(value, -1) {
					if !slices.Contains(ep.Fields, piece[1]) {
						ep.Fields = append(ep.Fields, piece[1])
					}
				}
			}
			sort.Strings(ep.Fields)
		}
		byID[s.ID] = *s
	}
}
func Catalog() *Directory              { return &catalog }
func Lookup(id string) (Service, bool) { s, ok := byID[id]; return s, ok }

// Config is always encrypted at rest and never included in status, the
// conversation, sync, usage, events or model requests.
type Config struct {
	ID        string            `json:"id"`
	Index     int               `json:"index,omitempty"`
	Fields    map[string]string `json:"fields,omitempty"`
	Address   string            `json:"address,omitempty"`
	Transport string            `json:"transport,omitempty"`
	Header    string            `json:"header,omitempty"`
	Token     string            `json:"token,omitempty"`
}
type Target struct {
	ID        string
	Address   string
	Host      string
	Transport string
	Label     string
	Headers   http.Header
	Secrets   []string
}

func validValue(s string) bool {
	if len(s) < 1 || len(s) > 4096 || strings.ContainsAny(s, "<>\r\n\x00") {
		return false
	}
	for _, r := range s {
		if r < 0x20 || r == 0x7f {
			return false
		}
	}
	return true
}
func authorizedHost(service Service, host string) bool {
	// A consumer must never be prompted to send a vendor key to a lookalike
	// domain. Manual endpoints are limited to the documented vendor domains.
	allowed := map[string][]string{
		"meituan": {"meituan.com", "dianping.com", "meituan.net"},
		"taobao":  {"taobao.com", "alibaba.com", "aliyuncs.com"},
		"ly-tmc":  {"ly.com"},
		"feishu":  {"feishu.cn", "larksuite.com"}, "wecom": {"weixin.qq.com", "wecom.work"},
		"tencent-docs": {"docs.qq.com", "tencent.com"}, "oceanengine": {"oceanengine.com"},
		"unionpay": {"unionpay.com"}, "ifind": {"51ifind.com", "10jqka.com.cn"},
		"aliyun": {"aliyun.com", "aliyuncs.com"}, "feishu-project": {"feishu.cn", "larksuite.com"},
		"jiandaoyun": {"jiandaoyun.com", "finecloud.com"}, "sealos": {"sealos.io", "sealos.run"},
		"flova": {"flova.ai"}, "meshy": {"meshy.ai"}, "higress": {"higress.io", "aliyuncs.com"},
		"dolphindb": {"dolphindb.cn", "dolphindb.com"}, "ctrip-business": {"ctripbiz.com", "ctrip.com"},
		"baidu-search": {"baidu.com", "baidubce.com"}, "baidu-baike": {"baidu.com", "baidubce.com"},
	}
	var domains []string
	if strings.HasPrefix(service.ID, "tencent-") || service.ID == "hunyuan-image" {
		domains = []string{"tencent.com", "tencentcloud.com", "tencentcloudapi.com", "qq.com", "tencentcloudapi.cn"}
	}
	if chosen := allowed[service.ID]; len(chosen) > 0 {
		domains = chosen
	}
	if len(domains) == 0 {
		u, _ := url.Parse(service.URL)
		if u != nil && u.Hostname() != "github.com" {
			domains = []string{u.Hostname()}
		}
	}
	for _, base := range domains {
		if base != "" && (host == base || strings.HasSuffix(host, "."+base)) {
			return true
		}
	}
	return false
}
func (cfg Config) Resolve() (Target, error) {
	var bad = errors.New("请检查服务地址、协议和凭据字段")
	s, ok := byID[cfg.ID]
	if !ok || !slices.Contains(s.Types, "mcp") {
		return Target{}, errors.New("这个条目未提供 MCP 服务")
	}
	t := Target{ID: s.ID, Headers: make(http.Header)}
	if cfg.Transport == "stdio" || s.Transport == "stdio" && cfg.Transport == "" {
		if cfg.Token != "" || cfg.Address != "" || len(cfg.Fields) != 0 {
			return Target{}, bad
		}
		t.Transport = "stdio"
		t.Label = "本机程序"
		t.Host = "本机程序"
		return t, nil
	}
	if s.Transport == "manual" {
		if len(cfg.Fields) != 0 || cfg.Index != 0 || cfg.Transport != "http" && cfg.Transport != "sse" {
			return Target{}, bad
		}
		t.Address = strings.TrimSpace(cfg.Address)
		t.Transport = cfg.Transport
		t.Label = "厂商授权地址"
	} else {
		if cfg.Index < 0 || cfg.Index >= len(s.Endpoints) || cfg.Address != "" {
			return Target{}, bad
		}
		ep := s.Endpoints[cfg.Index]
		for _, k := range ep.Fields {
			val := strings.TrimSpace(cfg.Fields[k])
			if !validValue(val) {
				return Target{}, errors.New("请完整填写官方签发的凭据")
			}
			t.Secrets = append(t.Secrets, val)
		}
		if len(cfg.Fields) != len(ep.Fields) {
			return Target{}, bad
		}
		t.Address = hole.ReplaceAllStringFunc(ep.URL, func(h string) string { return url.QueryEscape(strings.TrimSpace(cfg.Fields[h[1:len(h)-1]])) })
		t.Label = ep.Label
		t.Transport = ep.Transport
		for k, raw := range ep.Headers {
			t.Headers.Set(k, hole.ReplaceAllStringFunc(raw, func(h string) string {
				val := strings.TrimSpace(cfg.Fields[h[1:len(h)-1]])
				if strings.HasPrefix(raw, "Bearer ") {
					val = strings.TrimPrefix(val, "Bearer ")
				}
				if val != "" {
					t.Secrets = append(t.Secrets, val)
				}
				return val
			}))
		}
		if len(ep.Fields) > 0 && cfg.Token != "" {
			return Target{}, bad
		}
	}
	if key := strings.TrimSpace(cfg.Token); key != "" {
		if !validValue(key) || t.Headers.Get("Authorization") != "" {
			return Target{}, bad
		}
		switch cfg.Header {
		case "", "bearer":
			key = strings.TrimPrefix(key, "Bearer ")
			if key == "" {
				return Target{}, bad
			}
			t.Headers.Set("Authorization", "Bearer "+key)
		case "x-api-key":
			t.Headers.Set("X-API-Key", key)
		case "authorization":
			t.Headers.Set("Authorization", key)
		default:
			return Target{}, bad
		}
		t.Secrets = append(t.Secrets, key)
	}
	if !strings.HasPrefix(t.Address, "https://") || strings.ContainsAny(t.Address, " #<>\r\n") || t.Transport != "http" && t.Transport != "sse" {
		return Target{}, bad
	}
	// wb.Parse rejects sensitive URL parameters, which we explicitly allow
	// only after the host and protocol have been separately checked.
	u, err := url.Parse(t.Address)
	if err != nil || u.User != nil || len(t.Address) > 4800 || u.Fragment != "" || u.Port() != "" || u.Host == "" || u.RawPath != "" || strings.ContainsAny(u.Path, "\\\x00\r\n") {
		return Target{}, bad
	}
	base, err := wb.Parse("https://" + u.Host + "/")
	if err != nil || base.Host != u.Host {
		return Target{}, bad
	}
	if s.Transport == "manual" && !authorizedHost(s, u.Hostname()) {
		return Target{}, errors.New("地址不在该服务的厂商域名范围内，请使用官方控制台给出的 HTTPS 地址")
	}
	t.Host = u.Hostname()
	for _, values := range u.Query() {
		for _, x := range values {
			if len(x) >= 5 {
				t.Secrets = append(t.Secrets, x)
			}
		}
	}
	return t, nil
}
