package domestic

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"golang.org/x/net/html"
)

func attr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}
func nodeText(n *html.Node) string {
	var b strings.Builder
	for node := range n.Descendants() {
		if node.Type == html.TextNode {
			b.WriteString(strings.Join(strings.Fields(node.Data), ""))
		}
	}
	return b.String()
}
func parseForecast(data []byte, now time.Time, offset int) ([]Entry, string, error) {
	doc, err := html.Parse(bytes.NewReader(data))
	if err != nil {
		return nil, "", err
	}
	var days *html.Node
	var issued time.Time
	for node := range doc.Descendants() {
		if node.Type != html.ElementNode {
			continue
		}
		switch attr(node, "id") {
		case "7d":
			days = node
		case "fc_24h_internal_update_time":
			issued, _ = time.ParseInLocation("2006010215", attr(node, "value"), china)
		}
	}
	if days == nil || issued.IsZero() {
		return nil, "", errors.New("中国天气网没有返回带发布时间的预报")
	}
	if now.Sub(issued) > 25*time.Hour || issued.Sub(now) > 2*time.Hour {
		return nil, "", errors.New("来源返回的是旧预报，请打开中国天气网核对最新天气")
	}
	want := now.AddDate(0, 0, offset).Format(time.DateOnly)
	var out []Entry
	day := 0
	for node := range days.Descendants() {
		if node.Data != "li" || !strings.Contains(" "+attr(node, "class")+" ", " sky ") {
			continue
		}
		var name, sky, temp, wind string
		for item := range node.Descendants() {
			if item.Data == "h1" {
				name = nodeText(item)
			}
			if item.Data != "p" {
				continue
			}
			switch attr(item, "class") {
			case "wea":
				sky = nodeText(item)
			case "tem":
				temp = nodeText(item)
			case "win":
				wind = nodeText(item)
			}
		}
		date := issued.AddDate(0, 0, day)
		day++
		if date.Format(time.DateOnly) < want {
			continue
		}
		if sky == "" || temp == "" || !(strings.HasPrefix(name, fmt.Sprint(date.Day())+"日") || strings.HasPrefix(name, date.Format("02")+"日")) {
			return nil, "", errors.New("天气预报日期不一致，请在来源页面核对")
		}
		when := date.Format("01月02日")
		if date.Format(time.DateOnly) == now.Format(time.DateOnly) {
			when += "（今天）"
		}
		if date.Format(time.DateOnly) == now.AddDate(0, 0, 1).Format(time.DateOnly) {
			when += "（明天）"
		}
		// The provider publishes high / low. During the evening only the low
		// remains, so preserve the actual field rather than inventing a maximum.
		temp = strings.TrimPrefix(temp, "/")
		line := sky + "，" + temp
		if wind != "" {
			line += "，风力 " + wind
		}
		out = append(out, Entry{Title: when, Detail: line})
		if day >= 7 {
			break
		}
	}
	if len(out) == 0 {
		return nil, "", errors.New("该日期还没有可核对的预报")
	}
	return out, issued.Format("01-02 15:04"), nil
}
func forecast(ctx context.Context, c *http.Client, now time.Time, q Query) (Report, error) {
	p, err := weatherArea(q.City)
	if err != nil {
		return Report{}, err
	}
	target := "https://www.weather.com.cn/weather/" + p.Code + ".shtml"
	data, err := get(ctx, c, target)
	if err != nil {
		return Report{}, err
	}
	entries, stamp, err := parseForecast(data, now, q.Offset)
	if err != nil {
		return Report{}, err
	}
	entries = entries[:min(len(entries), q.Limit)]
	first := entries[0]
	summary := p.Name + " " + first.Title + " " + first.Detail + "。"
	switch {
	case strings.ContainsAny(first.Detail, "雨雹"):
		summary += "出门记得带伞，路上留点余量。"
	case strings.Contains(first.Detail, "雪"):
		summary += "路面可能湿滑，出门多留些时间。"
	case strings.ContainsAny(first.Detail, "雾霾"):
		summary += "出行前留意能见度和当地预警。"
	}
	summary += "\n\n中国天气网 · " + stamp + " 发布（北京时间）"
	return Report{Title: p.Name + "天气预报", Summary: summary, Sections: []Section{{Name: "中国天气网", Link: target, Note: "发布于 " + stamp + "（北京时间）。双温度依次为最高、最低。", Items: entries}}}, nil
}
