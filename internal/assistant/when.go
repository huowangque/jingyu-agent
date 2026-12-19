package assistant

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// File excerpts lack the surrounding conversational context. Only schedule
// an unambiguous calendar day and time. Keep the original wording on the task.
var actionDay = regexp.MustCompile(`(?:[12][0-9]{3}(?:年|/|-))?[0-9]{1,2}月[0-9]{1,2}[日号]?|[12][0-9]{3}(?:/|-)[0-9]{1,2}(?:/|-)[0-9]{1,2}|大后天|后天|明天|明日|今天|今日|今早|今晚|明早|明晚|今晨|明晨|(?:下下|下|本|这)?个?(?:周|星期|礼拜)[一二三四五六日天1-7]|(?:下个?月|这个?月|本月)?[0-9]{1,2}[号日]`)
var partOfDay = regexp.MustCompile(`凌晨|清晨|早上|早晨|上午|中午|午后|下午|傍晚|晚上|夜里|晚间`)
var dayNumbers = regexp.MustCompile(`\d+`)
var spokenTime = regexp.MustCompile(`(凌晨|清晨|早上|早晨|上午|中午|午后|下午|傍晚|晚上|夜里|晚间|早|晚)?\s*([零〇一二两三四五六七八九十0-9]{1,3})\s*(?:[:：]([0-9]{1,2})|(?:点钟?|时)(?:\s*(半|一刻|三刻|[零〇一二两三四五六七八九十0-9]{1,3})分?)?)`)
var vagueDeadline = regexp.MustCompile(`昨天|昨日|上周|下周|下星期|下个月|周末|月底|月初|本周|这周|每周|每日|每天|下班前|工作日|[0-9]{1,2}/[0-9]{1,2}|[天周时分]后|分钟后|小时[内后]|[0-9]{1,2}号`)
var dateWord = map[string]int{"大后天": 3, "后天": 2, "明天": 1, "明日": 1, "明早": 1, "明晚": 1, "明晨": 1, "今天": 0, "今日": 0, "今晚": 0, "今早": 0, "今晨": 0}

func decimal(raw string) int {
	i, err := strconv.Atoi(raw)
	if err != nil {
		return -1
	}
	return i
}
func spokenNumber(raw string) int {
	if raw == "" {
		return 0
	}
	if n := decimal(raw); n >= 0 {
		return n
	}
	raw = strings.ReplaceAll(strings.ReplaceAll(raw, "两", "二"), "〇", "零")
	digits := []rune(raw)
	digit := func(r rune) int {
		for i, v := range []rune("零一二三四五六七八九") {
			if r == v {
				return i
			}
		}
		return -1
	}
	tens := -1
	for i, r := range digits {
		if r == '十' {
			if tens >= 0 {
				return -1
			}
			tens = i
			continue
		}
		if digit(r) < 0 {
			return -1
		}
	}
	if tens >= 0 {
		if tens > 1 || len(digits)-tens > 2 {
			return -1
		}
		val := 10
		if tens > 0 {
			val = digit(digits[0]) * 10
		}
		if len(digits) > tens+1 {
			val += digit(digits[tens+1])
		}
		return val
	}
	n := 0
	for _, r := range digits {
		n = n*10 + digit(r)
	}
	return n
}
func resolveDay(label string, now time.Time) (time.Time, bool) {
	if days, ok := dateWord[label]; ok {
		return now.AddDate(0, 0, days), true
	}
	if strings.Contains(label, "周") || strings.Contains(label, "星期") || strings.Contains(label, "礼拜") {
		r, _ := utf8.DecodeLastRuneInString(label)
		target := 7
		if r != '天' && r != '日' {
			target = spokenNumber(string(r))
		}
		delta := target - ((int(now.Weekday())+6)%7 + 1)
		switch {
		case strings.HasPrefix(label, "下下"):
			delta += 14
		case strings.HasPrefix(label, "下"):
			delta += 7
		case !strings.HasPrefix(label, "本") && !strings.HasPrefix(label, "这") && delta < 0:
			delta += 7
		}
		return now.AddDate(0, 0, delta), true
	}
	nums := dayNumbers.FindAllString(label, -1)
	y, m, d := now.Date()
	switch len(nums) {
	case 3:
		y = decimal(nums[0])
		m = time.Month(decimal(nums[1]))
		d = decimal(nums[2])
	case 2:
		m = time.Month(decimal(nums[0]))
		d = decimal(nums[1])
		if m < now.Month() || m == now.Month() && d < now.Day() {
			y++
		}
	case 1:
		d = decimal(nums[0])
		if strings.HasPrefix(label, "下") || !strings.Contains(label, "月") && d < now.Day() {
			m++
			if m > 12 {
				m = 1
				y++
			}
		}
	default:
		return time.Time{}, false
	}
	dt := time.Date(y, m, d, 12, 0, 0, 0, now.Location())
	return dt, dt.Year() == y && dt.Month() == m && dt.Day() == d
}
func actionDeadline(text string, now time.Time) (date, clock string, check bool) {
	matches := actionDay.FindAllStringIndex(text, 2)
	if len(matches) > 1 {
		return "", "", true
	}
	if len(matches) == 0 {
		return "", "", spokenTime.MatchString(text) || partOfDay.MatchString(text) || vagueDeadline.MatchString(text)
	}
	start, end := matches[0][0], matches[0][1]
	digit := func(c byte) bool { return c >= '0' && c <= '9' }
	if start > 0 && digit(text[start-1]) || end < len(text) && digit(text[end-1]) && digit(text[end]) {
		return "", "", true
	}
	label := text[start:end]
	d, ok := resolveDay(label, now)
	if !ok {
		return "", "", true
	}
	date = d.Format(time.DateOnly)
	part := " "
	if strings.HasSuffix(label, "早") || strings.HasSuffix(label, "晨") {
		part = "早上"
	}
	if strings.HasSuffix(label, "晚") {
		part = "晚上"
	}
	rest := text[:start] + part + text[end:]
	if vagueDeadline.MatchString(rest) {
		return "", "", true
	}
	times := spokenTime.FindAllStringSubmatch(rest, 2)
	if len(times) > 1 {
		return date, "", true
	}
	if len(times) == 0 {
		return date, "", partOfDay.MatchString(rest) || date < now.Format(time.DateOnly)
	}
	t := times[0]
	period := t[1]
	h := spokenNumber(t[2])
	minute := t[3] + t[4]
	n := spokenNumber(minute)
	switch minute {
	case "半":
		n = 30
	case "一刻":
		n = 15
	case "三刻":
		n = 45
	}
	if h < 0 || h > 23 || n < 0 || n > 59 {
		return date, "", true
	}
	if period == "" && h >= 1 && h <= 6 && t[3] == "" {
		return date, "", true
	}
	switch period {
	case "下午", "午后", "傍晚", "晚上", "夜里", "晚间", "晚":
		if h == 0 {
			return date, "", true
		}
		if h < 12 {
			h += 12
		}
	case "中午":
		if h < 6 {
			h += 12
		}
	case "凌晨", "清晨", "早上", "早晨", "上午", "早":
		if h > 12 {
			return date, "", true
		}
		if h == 12 {
			h = 0
		}
	}
	clock = fmt.Sprintf("%02d:%02d", h, n)
	moment := time.Date(d.Year(), d.Month(), d.Day(), h, n, 0, 0, now.Location())
	if moment.Hour() != h || moment.Minute() != n || !moment.After(now) {
		return date, clock, true
	}
	return date, clock, false
}
