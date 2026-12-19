package domestic

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type source struct{ Name, Home, Endpoint, Domain string }

var sources = map[string]source{
	"baidu":     {"百度热搜", "https://top.baidu.com/board?tab=realtime", "https://top.baidu.com/api/board?platform=wise&tab=realtime", "baidu.com"},
	"zhihu":     {"知乎热榜", "https://www.zhihu.com/hot", "https://api.zhihu.com/topstory/hot-lists/total?limit=10", "zhihu.com"},
	"toutiao":   {"今日头条热榜", "https://www.toutiao.com/", "https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc", "toutiao.com"},
	"bili":      {"哔哩哔哩热门", "https://www.bilibili.com/v/popular/all", "https://api.bilibili.com/x/web-interface/popular?ps=10&pn=1", "bilibili.com"},
	"chinanews": {"中新网即时新闻", "https://www.chinanews.com.cn/scroll-news/news1.html", "https://www.chinanews.com.cn/rss/scroll-news.xml", "chinanews.com.cn"},
	"ithome":    {"IT之家科技资讯", "https://www.ithome.com/", "https://www.ithome.com/rss/", "ithome.com"},
}
var questionID = regexp.MustCompile(`^\d{3,25}$`)
var videoID = regexp.MustCompile(`^BV[A-Za-z0-9]{10}$`)

type videoInfo struct {
	Title string `json:"title"`
	BV    string `json:"bvid"`
	Owner struct {
		Name string `json:"name"`
	} `json:"owner"`
	Pub      int64  `json:"pubdate"`
	Duration int    `json:"duration"`
	Desc     string `json:"desc"`
}

func (v videoInfo) entry() Entry {
	if !videoID.MatchString(v.BV) || strings.TrimSpace(v.Title) == "" {
		return Entry{}
	}
	d := "UP 主 " + short(v.Owner.Name, 40)
	if v.Pub > 0 {
		d += " · " + time.Unix(v.Pub, 0).In(china).Format(time.DateOnly)
	}
	if v.Duration > 0 {
		d += fmt.Sprintf(" · %02d:%02d", v.Duration/60, v.Duration%60)
	}
	return Entry{Title: v.Title, Link: "https://www.bilibili.com/video/" + v.BV + "/", Detail: d}
}
func video(ctx context.Context, c *http.Client, q Query) (Report, error) {
	endpoint := "https://api.bilibili.com/x/web-interface/view?bvid=" + url.QueryEscape(q.Term)
	data, err := get(ctx, c, endpoint)
	if err != nil {
		return Report{}, err
	}
	var payload struct {
		Code int
		Data videoInfo
	}
	if json.Unmarshal(data, &payload) != nil || payload.Code != 0 || payload.Data.BV != q.Term || payload.Data.Title == "" {
		return Report{}, errors.New("未找到该视频的公开信息，请核对 BV 号或打开 B 站查看")
	}
	item := payload.Data.entry()
	summary := short(item.Title, 108) + "\n\n" + item.Detail
	if payload.Data.Desc != "" {
		summary += "\n\n简介 · " + short(payload.Data.Desc, 190)
	}
	return Report{Title: "B 站视频资料", Summary: summary, Sections: []Section{{Name: "哔哩哔哩", Link: item.Link, Items: []Entry{item}, Note: "仅提取公开视频资料与简介，不包含字幕和视频正文。"}}}, nil
}
func readSource(ctx context.Context, c *http.Client, key string, q Query, now time.Time) (Section, error) {
	src := sources[key]
	part := Section{Name: src.Name, Link: src.Home}
	data, err := get(ctx, c, src.Endpoint)
	if err != nil {
		return part, err
	}
	seen := map[string]bool{}
	add := func(x Entry) {
		x.Title = short(x.Title, 140)
		x.Detail = short(x.Detail, 190)
		x.Link = safeLink(x.Link, src.Domain)
		if x.Link == "" || x.Title == "" || seen[x.Title] || len(part.Items) >= q.Limit {
			return
		}
		if q.Term != "" && !strings.Contains(strings.ToLower(x.Title+" "+x.Detail), strings.ToLower(q.Term)) {
			return
		}
		seen[x.Title] = true
		part.Items = append(part.Items, x)
	}
	switch key {
	case "baidu":
		var dataSet struct {
			Success bool
			Data    struct {
				Cards []struct {
					Content []struct{ Content []struct{ Word string } }
				}
			}
		}
		if json.Unmarshal(data, &dataSet) == nil && dataSet.Success {
			for _, card := range dataSet.Data.Cards {
				for _, list := range card.Content {
					for _, item := range list.Content {
						add(Entry{Title: item.Word, Link: "https://www.baidu.com/s?wd=" + url.QueryEscape(item.Word)})
					}
				}
			}
		}
	case "zhihu":
		var dataSet struct {
			Data []struct {
				Target struct {
					ID    json.Number
					Title string
				}
			}
		}
		if json.Unmarshal(data, &dataSet) == nil {
			for _, x := range dataSet.Data {
				if questionID.MatchString(string(x.Target.ID)) {
					add(Entry{Title: x.Target.Title, Link: "https://www.zhihu.com/question/" + string(x.Target.ID)})
				}
			}
		}
	case "toutiao":
		var dataSet struct{ Data []struct{ Title, URL string } }
		if json.Unmarshal(data, &dataSet) == nil {
			for _, x := range dataSet.Data {
				add(Entry{Title: x.Title, Link: x.URL})
			}
		}
	case "bili":
		var dataSet struct {
			Code int
			Data struct{ List []videoInfo }
		}
		if json.Unmarshal(data, &dataSet) == nil && dataSet.Code == 0 {
			for _, x := range dataSet.Data.List {
				add(x.entry())
			}
		}
	case "chinanews", "ithome":
		var dataSet struct {
			Items []struct {
				Title string `xml:"title"`
				Link  string `xml:"link"`
				Date  string `xml:"pubDate"`
			} `xml:"channel>item"`
		}
		if xml.Unmarshal(data, &dataSet) == nil {
			for _, x := range dataSet.Items {
				date, err := http.ParseTime(x.Date)
				if err != nil {
					date, err = time.Parse(time.RFC1123Z, x.Date)
				}
				if err != nil || now.Sub(date) > 48*time.Hour || date.After(now.Add(2*time.Hour)) {
					continue
				}
				add(Entry{Title: x.Title, Link: x.Link, Detail: date.In(china).Format("01-02 15:04") + " 发布"})
			}
		}
	}
	if len(part.Items) == 0 {
		if q.Term != "" {
			return part, errors.New("本次榜单没有匹配该关键词的可用内容")
		}
		return part, errors.New("未返回可核对的公开条目，可能受站点限制或数据已过期")
	}
	part.Note = "读取于 " + now.Format("2006-01-02 15:04") + "（北京时间），顺序按来源返回结果。"
	return part, nil
}
