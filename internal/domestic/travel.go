package domestic

import (
	_ "embed"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Public lookup facts only, no executable data from the sites.
// See docs/Domestic.md for source URLs and refresh instructions.
//
//go:embed stations.tsv
var stationTable string

//go:embed areas.tsv
var cityTable string

type place struct{ Name, Code string }

var stations = sync.OnceValue(func() map[string]place {
	catalog := map[string]place{}
	cities := map[string][]place{}
	for row := range strings.SplitSeq(stationTable, "\n") {
		p := strings.Split(row, "\t")
		if len(p) != 3 {
			continue
		}
		value := place{p[0], p[1]}
		catalog[p[0]] = value
		cities[p[2]] = append(cities[p[2]], value)
	}
	for name, values := range cities {
		if len(values) == 1 && catalog[name].Code == "" && name != "" {
			catalog[name] = values[0]
		}
	}
	return catalog
})

func station(name string) (place, error) {
	name = strings.TrimSpace(name)
	if v, ok := stations()[name]; ok {
		return v, nil
	}
	name = strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(name, "火车站"), "站"), "市")
	if v, ok := stations()[name]; ok {
		return v, nil
	}
	if name == "香港" {
		return stations()["香港西九龙"], nil
	}
	return place{}, errors.New("没找到「" + short(name, 20) + "」对应的车站。请填写 12306 中的完整站名")
}

var areas = sync.OnceValue(func() map[string][]place {
	catalog := map[string][]place{}
	for row := range strings.SplitSeq(cityTable, "\n") {
		p := strings.Split(row, "\t")
		if len(p) != 4 {
			continue
		}
		province, city, district, code := p[0], p[1], p[2], p[3]
		name := city
		if district != city {
			name += district
		}
		if province != city {
			name = province + name
		}
		seen := map[string]bool{}
		for _, key := range []string{district, city + district, province + district, name} {
			if !seen[key] {
				catalog[key] = append(catalog[key], place{name, code})
				seen[key] = true
			}
		}
	}
	return catalog
})

func weatherArea(city string) (place, error) {
	s := strings.ReplaceAll(strings.ReplaceAll(strings.TrimSpace(city), "省", ""), "市", "")
	matches := areas()[s]
	if len(matches) == 0 {
		matches = areas()[strings.TrimSuffix(strings.TrimSuffix(s, "区"), "县")]
	}
	if len(matches) == 0 {
		return place{}, errors.New("没有匹配的预报地区。请填写国内城市或区县名，例如杭州或北京海淀")
	}
	if len(matches) > 1 {
		var names []string
		for _, v := range matches[:min(len(matches), 3)] {
			names = append(names, v.Name)
		}
		return place{}, errors.New("有多个同名地区，请补充所在城市。可选 " + strings.Join(names, "、") + " 等")
	}
	return matches[0], nil
}

func rail(q Query, now time.Time) (Report, error) {
	from, err := station(q.From)
	if err != nil {
		return Report{}, err
	}
	to, err := station(q.To)
	if err != nil {
		return Report{}, err
	}
	if from.Code == to.Code {
		return Report{}, errors.New("请选择两个不同的车站")
	}
	date := q.Date
	if date == "" {
		date = now.AddDate(0, 0, q.Offset).Format(time.DateOnly)
	}
	if date < now.Format(time.DateOnly) {
		return Report{}, errors.New("出发日期已经过去，请重新选择")
	}
	params := url.Values{"linktypeid": {"dc"}, "fs": {from.Name + "," + from.Code}, "ts": {to.Name + "," + to.Code}, "date": {date}, "flag": {"N,N,Y"}}
	target := "https://kyfw.12306.cn/otn/leftTicket/init?" + params.Encode()
	text := fmt.Sprintf("已匹配 %s → %s，出发日 %s。", from.Name, to.Name, date)
	if date > now.AddDate(0, 0, 14).Format(time.DateOnly) {
		text += "该日期可能尚未开售。"
	}
	text += "请在 12306 核对余票、车次和价格。"
	return Report{Title: "铁路 12306 · 车次查询", Summary: text, Sections: []Section{
		{Name: "铁路 12306", Link: target, Items: []Entry{{Title: "查看当日车次与余票", Link: target, Detail: from.Name + "（" + from.Code + "） → " + to.Name + "（" + to.Code + "） · " + date}}, Note: "只准备了查询条件，尚未购票、候补或付款。"}}}, nil
}
func address(base string, v url.Values) string { return base + "?" + v.Encode() }
func amapSearch(city, term string) string {
	p := url.Values{"keyword": {term}, "src": {"XiaoJing"}, "callnative": {"0"}}
	if city != "" {
		p.Set("city", city)
	}
	return address("https://uri.amap.com/search", p)
}
func maps(q Query) Report {
	group := Section{Name: "地图服务", Note: "仅生成地图链接。打开后由地图服务查询实时路线，请核对同名地点。"}
	if q.Kind == "place" {
		region := q.City
		p := url.Values{"query": {q.Term}, "output": {"html"}, "src": {"XiaoJing"}}
		if region != "" {
			p.Set("region", region)
		}
		group.Items = []Entry{
			{Title: "高德地图 · " + q.Term, Link: amapSearch(q.City, q.Term)},
			{Title: "百度地图 · " + q.Term, Link: address("https://api.map.baidu.com/place/search", p)},
			{Title: "腾讯地图 · " + q.Term, Link: address("https://apis.map.qq.com/uri/v1/search", url.Values{"keyword": {q.Term}, "region": {region}, "referer": {"XiaoJing"}})},
		}
		return Report{Title: "地点查询", Summary: "已准备好在高德、百度及腾讯地图查找「" + region + q.Term + "」的入口。", Sections: []Section{group}}
	}
	mode := map[string]string{"car": "驾车", "bus": "公交", "ride": "骑行", "walk": "步行"}[q.Way]
	bd := map[string]string{"car": "driving", "bus": "transit", "ride": "riding", "walk": "walking"}[q.Way]
	qq := map[string]string{"car": "drive", "bus": "bus", "ride": "bike", "walk": "walk"}[q.Way]
	args := url.Values{"origin": {q.From}, "destination": {q.To}, "mode": {bd}, "output": {"html"}, "src": {"XiaoJing"}}
	if q.City != "" {
		args.Set("region", q.City)
	}
	group.Items = []Entry{
		{Title: "百度地图 · " + mode, Link: address("https://api.map.baidu.com/direction", args)},
		{Title: "腾讯地图 · " + mode, Link: address("https://apis.map.qq.com/uri/v1/routeplan", url.Values{"type": {qq}, "from": {q.From}, "to": {q.To}, "referer": {"XiaoJing"}})},
		{Title: "高德地图 · 定位终点", Link: amapSearch(q.City, q.To), Detail: "选择地点后点路线，输入出发地「" + q.From + "」。"},
	}
	return Report{Title: "出行路线", Summary: "已准备好从「" + q.From + "」到「" + q.To + "」的" + mode + "路线查询，实际耗时以地图返回为准。", Sections: []Section{group}}
}
