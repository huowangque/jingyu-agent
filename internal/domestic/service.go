// Package domestic implements bounded, read-only connectors. The client
// supplies service identifiers and terms, never fetch URLs, cookies or code.
package domestic

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type Query struct {
	Kind      string   `json:"kind"`
	Providers []string `json:"providers,omitempty"`
	City      string   `json:"city,omitempty"`
	From      string   `json:"from,omitempty"`
	To        string   `json:"to,omitempty"`
	Date      string   `json:"date,omitempty"`
	Way       string   `json:"way,omitempty"`
	Term      string   `json:"term,omitempty"`
	Limit     int      `json:"limit,omitempty"`
	Offset    int      `json:"offset,omitempty"`
}
type Entry struct {
	Title  string `json:"title"`
	Link   string `json:"link,omitempty"`
	Detail string `json:"detail,omitempty"`
}
type Section struct {
	Name  string  `json:"name"`
	Link  string  `json:"link,omitempty"`
	Items []Entry `json:"items,omitempty"`
	Note  string  `json:"note,omitempty"`
}
type Report struct {
	Title    string    `json:"title"`
	Summary  string    `json:"summary"`
	Sections []Section `json:"sections"`
}

var unsafeTerm = regexp.MustCompile(`(?i)https?:|://|[<>\x00-\x1f]|@|(?:\d[ -]*){8,}|验证码|授权码|身份证|密码|私钥|密钥|[?&](?:t|auth|key)=|sk-[a-z0-9_-]{10,}`)
var china = time.FixedZone("CST", 8*3600)

func short(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > n {
		return string([]rune(s)[:n]) + "…"
	}
	return s
}
func (q *Query) Validate() error {
	for _, v := range []*string{&q.Term, &q.City, &q.From, &q.To} {
		*v = strings.TrimSpace(*v)
		if utf8.RuneCountInString(*v) > 100 || unsafeTerm.MatchString(*v) {
			return errors.New("请使用简短的地名或公开关键词，不要包含凭据和私人信息")
		}
	}
	if q.Offset < 0 || q.Offset > 6 || q.Limit < 0 || q.Limit > 12 || len(q.Providers) > 7 {
		return errors.New("超出查询范围")
	}
	if q.Limit == 0 {
		q.Limit = 5
	}
	if q.Date != "" {
		if _, err := time.Parse(time.DateOnly, q.Date); err != nil {
			return errors.New("请核对出发日期")
		}
	}
	if q.Way != "" && q.Way != "car" && q.Way != "walk" && q.Way != "bus" && q.Way != "ride" {
		return errors.New("请选择出行方式")
	}
	seen := map[string]bool{}
	for _, key := range q.Providers {
		if seen[key] || sources[key].Name == "" {
			return errors.New("请选择不同的公开信息源")
		}
		seen[key] = true
	}
	if q.Kind != "feed" && len(q.Providers) > 0 {
		return errors.New("不支持此查询组合")
	}
	switch q.Kind {
	case "feed":
		if len(q.Providers) == 0 {
			return errors.New("请选择要查看的资讯来源")
		}
	case "weather":
		if _, err := weatherArea(q.City); err != nil {
			return err
		}
	case "rail":
		if _, err := station(q.From); err != nil {
			return err
		}
		if _, err := station(q.To); err != nil {
			return err
		}
		if q.From == q.To {
			return errors.New("出发站与到达站不能相同")
		}
	case "route":
		if q.From == "" || q.To == "" || q.From == q.To {
			return errors.New("请填写不同的出发地点和目的地")
		}
		if q.Way == "" {
			q.Way = "bus"
		}
	case "place":
		if q.Term == "" {
			return errors.New("请输入查询地点")
		}
	case "video":
		if !videoID.MatchString(q.Term) {
			return errors.New("请提供 B 站视频的完整 BV 号")
		}
	default:
		return errors.New("不支持的国内服务")
	}
	return nil
}

func (q Query) UsesNetwork() bool {
	return q.Kind == "feed" || q.Kind == "weather" || q.Kind == "video"
}
func NewClient() *http.Client {
	return &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}
func get(ctx context.Context, c *http.Client, endpoint string) ([]byte, error) {
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	r.Header.Set("User-Agent", "XiaoJing/1.0 (personal RSS and public data reader)")
	r.Header.Set("Accept-Language", "zh-CN,zh;q=0.9")
	res, err := c.Do(r)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("暂时连不上公开数据源")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("来源返回 HTTP %d", res.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, (2<<20)+1))
	if err != nil || len(data) > 2<<20 || len(data) == 0 {
		return nil, errors.New("来源返回的内容为空或超出大小限制")
	}
	return data, nil
}

func Run(ctx context.Context, client *http.Client, now time.Time, q Query) (Report, error) {
	now = now.In(china)
	if err := q.Validate(); err != nil {
		return Report{}, err
	}
	switch q.Kind {
	case "rail":
		return rail(q, now)
	case "route", "place":
		return maps(q), nil
	case "weather":
		return forecast(ctx, client, now, q)
	case "video":
		return video(ctx, client, q)
	}
	report := Report{Title: "国内资讯", Sections: make([]Section, len(q.Providers))}
	// Parallel, bounded to four public requests. Keep the user's source order.
	var wg sync.WaitGroup
	limit := make(chan struct{}, 4)
	var errs = make([]error, len(q.Providers))
	for i, k := range q.Providers {
		wg.Go(func() {
			select {
			case limit <- struct{}{}:
			case <-ctx.Done():
				errs[i] = ctx.Err()
				return
			}
			defer func() { <-limit }()
			report.Sections[i], errs[i] = readSource(ctx, client, k, q, now)
		})
	}
	wg.Wait()
	if ctx.Err() != nil {
		return Report{}, ctx.Err()
	}
	total, ok := 0, 0
	var lines []string
	for i, s := range report.Sections {
		if len(s.Items) > 0 {
			ok++
			total += len(s.Items)
			lines = append(lines, s.Name+" · "+short(s.Items[0].Title, 49))
		} else if errs[i] != nil {
			report.Sections[i].Note = errs[i].Error()
		}
	}
	if len(q.Providers) == 1 {
		report.Title = sources[q.Providers[0]].Name
		if len(report.Sections[0].Items) > 0 {
			lines = nil
			for i, item := range report.Sections[0].Items[:min(3, total)] {
				lines = append(lines, fmt.Sprintf("%d. %s", i+1, short(item.Title, 60)))
			}
		}
	}
	if ok == 0 {
		if len(errs) == 1 && errs[0] != nil {
			return Report{}, errors.New(report.Title + " · " + errs[0].Error())
		}
		if q.Term != "" {
			return Report{}, errors.New("返回的公开榜单中没有匹配内容。可以换个关键词或打开相应平台搜索")
		}
		return Report{}, errors.New("暂时没读到可核对的公开榜单，请稍后重试或打开平台查看")
	}
	report.Summary = fmt.Sprintf("%s共读到 %d 条。", report.Title, total)
	if q.Term != "" {
		report.Summary = fmt.Sprintf("公开榜单中有 %d 条与「%s」有关。", total, q.Term)
	}
	if ok < len(q.Providers) {
		report.Summary += fmt.Sprintf("有 %d 个来源未返回匹配内容。", len(q.Providers)-ok)
	}
	report.Summary += "\n\n" + strings.Join(lines[:min(4, len(lines))], "\n\n")
	return report, nil
}

// Every link stored in a report is either synthesized from a trusted base
// and encoded parameters, or checked against a per-source host policy.
func safeLink(raw string, allowed ...string) string {
	if len(raw) > 1900 || strings.ContainsAny(raw, "<>\n\r[]()\\ ") {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Port() != "" || (u.Scheme != "https" && u.Scheme != "http") {
		return ""
	}
	for _, domain := range allowed {
		if u.Hostname() == domain || strings.HasSuffix(u.Hostname(), "."+domain) {
			u.Scheme = "https"
			return u.String()
		}
	}
	return ""
}
