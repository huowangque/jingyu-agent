package domestic

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
)

func TestTravel(t *testing.T) {
	now := time.Date(2026, 12, 18, 2, 0, 0, 0, time.UTC)
	rail, err := Run(t.Context(), nil, now, Query{Kind: "rail", From: "北京南站", To: "上海虹桥", Offset: 1})
	if err != nil {
		t.Fatal(err)
	}
	address, _ := url.Parse(rail.Sections[0].Link)
	if address.Host != "kyfw.12306.cn" || address.Query().Get("date") != "2026-12-19" || address.Query().Get("fs") != "北京南,VNP" || address.Query().Get("ts") != "上海虹桥,AOH" {
		t.Fatal(address)
	}
	for _, q := range []Query{
		{Kind: "weather", City: "朝阳"}, {Kind: "weather", City: "不存在的城市"},
		{Kind: "rail", From: "北京", To: "北京站"},
		{Kind: "rail", From: "abcdef", To: "上海"}, {Kind: "rail", From: "北京", To: "南京", Date: "2020-12-01"},
		{Kind: "feed", Providers: []string{"baidu", "baidu"}}, {Kind: "place", Term: "https://other.org/"},
		{Kind: "feed", Providers: []string{"not-a-service"}}, {Kind: "video", Term: "bad id"},
	} {
		if _, err := Run(t.Context(), nil, now, q); err == nil {
			t.Fatal(q)
		}
	}
	for k, v := range map[string]string{"北京": "101010100", "海淀区": "101010200", "上海市": "101020100", "杭州": "101210101", "浙江省杭州市西湖区": "101210113"} {
		got, err := weatherArea(k)
		if err != nil || got.Code != v {
			t.Errorf("city %s: %+v %v (want %s)", k, got, err, v)
		}
	}
	m, err := Run(t.Context(), nil, now, Query{Kind: "route", Way: "bus", City: "北京", From: "北京南站", To: "北京大学"})
	if err != nil || len(m.Sections[0].Items) != 3 || !strings.Contains(m.Sections[0].Items[0].Link, "mode=transit") {
		t.Fatal(err)
	}
}
func TestForecastDate(t *testing.T) {
	now := time.Date(2026, 12, 18, 10, 0, 0, 0, china)
	doc := []byte(`<div id="7d"><input id="fc_24h_internal_update_time" value="2026121808"><ul>
 <li class="sky skyid"><h1>18日（今天）</h1><p class="wea">多云</p><p class="tem"><span>10</span>/<i>1℃</i></p></li>
 <li class="sky skyid"><h1>19日（明天）</h1><p class="wea">小雨</p><p class="tem"><span>8</span>/<i>0℃</i></p></li>
 </ul></div>`)
	items, _, err := parseForecast(doc, now, 1)
	if err != nil || len(items) != 1 || !strings.Contains(items[0].Detail, "小雨") {
		t.Fatal(err, items)
	}
	if _, _, err = parseForecast(doc, now.Add(48*time.Hour), 0); err == nil {
		t.Fatal("accepted stale forecast")
	}
}

type mocked func(*http.Request) (*http.Response, error)

func (f mocked) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestFeedLimitsAndPartial(t *testing.T) {
	client := NewClient()
	client.Transport = mocked(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected credentials or method")
		}
		json := `{"data":[{"Title":"not allowed","url":"https://toutiao.com.intranet/1"},{"Title":"测试","Url":"https://www.toutiao.com/trending/11/"},{"Title":"重复","Url":"https://www.toutiao.com/trending/12/"}]}`
		if r.URL.Host != "www.toutiao.com" {
			json = "not available"
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(json)), Header: http.Header{}}, nil
	})
	v, err := Run(t.Context(), client, time.Now(), Query{Kind: "feed", Providers: []string{"toutiao", "zhihu"}, Limit: 1})
	if err != nil || len(v.Sections[0].Items) != 1 || v.Sections[0].Items[0].Title != "测试" || v.Sections[1].Note == "" {
		t.Fatal(err, v)
	}
}
func TestPublicConnectors(t *testing.T) {
	if os.Getenv("XJ_CN_TEST") != "1" {
		t.Skip("opt in to public GETs with XJ_CN_TEST=1")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	for _, q := range []Query{{Kind: "feed", Providers: []string{"ithome", "chinanews", "zhihu", "bili", "baidu", "toutiao"}}, {Kind: "weather", City: "北京"}} {
		result, err := Run(ctx, NewClient(), time.Now(), q)
		if err != nil {
			t.Error(q.Kind, err)
			continue
		}
		for _, s := range result.Sections {
			t.Log(s.Name, len(s.Items), s.Note)
			if len(s.Items) == 0 {
				t.Error("no valid source", s.Name)
			}
		}
	}
}
