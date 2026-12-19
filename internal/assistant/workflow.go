package assistant

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

type personal struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Text        string `json:"text"`
	Date        string `json:"date,omitempty"`
	Time        string `json:"time,omitempty"`
	Category    string `json:"category,omitempty"`
	Name        string `json:"name,omitempty"`
	Active      bool   `json:"active,omitempty"`
	Generated   bool   `json:"generated,omitempty"`
	Clipped     bool   `json:"clipped,omitempty"`
	Important   bool   `json:"important,omitempty"`
	Done        bool   `json:"done"`
	CompletedAt int64  `json:"completedAt,omitempty"`
	Note        string `json:"note,omitempty"`
	version     string
	edited      int64
}

func (e *Engine) personal(kind, query string, limit int) []personal {
	return e.scopedPersonal("", kind, query, limit)
}
func (e *Engine) scopedPersonal(scope, kind, query string, limit int) []personal {
	result := []personal{}
	useSharedStyle := kind == "memory" && e.commonSettings().Enabled
	terms := strings.Fields(strings.ToLower(query))
	_ = e.store.db.View(func(tx *bolt.Tx) error {
		return tx.Bucket(entries).ForEach(func(id, buf []byte) error {
			if !strings.HasPrefix(string(id), kind+"_") {
				return nil
			}
			var record row
			var p personal
			if json.Unmarshal(buf, &record) != nil || record.Kind != kind || !visibleTo(record.Item, scope) || json.Unmarshal(record.Data, &p) != nil || p.Text == "" {
				return nil
			}
			if kind == "memory" && record.Scope == sharedSpace && p.Category == "灵魂" && !useSharedStyle {
				return nil
			}
			if (kind == "memory" || kind == "document") && !p.Active {
				return nil
			}
			if len(terms) > 0 {
				text := strings.ToLower(p.Name + p.Text + p.Note)
				found := false
				for _, term := range terms {
					if strings.Contains(text, term) {
						found = true
						break
					}
				}
				if !found {
					return nil
				}
			}
			p.ID = record.ID
			p.Kind = record.Kind
			p.version = record.Version
			p.edited = record.At
			result = append(result, p)
			return nil
		})
	})
	sort.Slice(result, func(i, j int) bool {
		a, b := result[i], result[j]
		if kind == "task" {
			if a.Done != b.Done {
				return !a.Done
			}
			if a.Date != b.Date {
				if a.Date == "" {
					return false
				}
				if b.Date == "" {
					return true
				}
				return a.Date < b.Date
			}
			if a.Important != b.Important {
				return a.Important
			}
			if a.Time != b.Time {
				return a.Time < b.Time
			}
		}
		return a.edited > b.edited
	})
	if len(result) > limit {
		return result[:limit]
	}
	return result
}

func (e *Engine) data(id string) (personal, error) { return e.dataFor("", id) }
func (e *Engine) dataFor(scope, id string) (personal, error) {
	var rec row
	err := e.store.db.View(func(tx *bolt.Tx) error { var err error; rec, err = lookup(tx, id); return err })
	var p personal
	if err != nil || !visibleTo(rec.Item, scope) || json.Unmarshal(rec.Data, &p) != nil || p.Text == "" {
		return p, ErrStale
	}
	p.ID = id
	p.Kind = rec.Kind
	p.version = rec.Version
	return p, nil
}

func marshalItem(p personal) []byte {
	return jsonify(map[string]any{"text": p.Text, "date": p.Date, "time": p.Time, "note": p.Note, "important": p.Important, "done": p.Done, "completedAt": p.CompletedAt})
}

func validDate(d string) bool {
	_, e := time.Parse("2006-01-02", d)
	return e == nil
}
func validTime(t string) bool {
	_, e := time.Parse("15:04", t)
	return e == nil && len(t) == 5
}
func (e *Engine) prepare(changes []Change, g Grants) ([]Change, error) {
	return e.prepareFor("", changes, g)
}
func (e *Engine) prepareFor(scope string, changes []Change, g Grants) ([]Change, error) {
	if len(changes) == 0 || len(changes) > 20 {
		return nil, errors.New("一次可以提交 1–20 项变更")
	}
	cleaned := []Change{}
	seen := map[string]bool{}
	for _, c := range changes {
		c.Text = strings.TrimSpace(c.Text)
		c.From = ""
		c.To = ""
		c.Expected = ""
		if c.Date != "" && !validDate(c.Date) || c.Time != "" && (!validTime(c.Time) || c.Date == "") {
			return nil, errors.New("请使用有效的公历日期和 24 小时制时间")
		}
		switch c.Action {
		case "add_task", "complete_task", "reschedule":
			if !g.Agenda {
				return nil, errors.New("没有日程权限")
			}
		case "remember":
			if !g.Memory {
				return nil, errors.New("没有记忆权限")
			}
			c.Date = ""
			c.Time = ""
			if sensitive.MatchString(c.Text) {
				return nil, errors.New("不能自动保存密钥和凭据")
			}
		default:
			return nil, errors.New("不支持该操作")
		}
		if c.Action == "complete_task" || c.Action == "reschedule" {
			p, err := e.dataFor(scope, c.ID)
			if err != nil || p.Kind != "task" || p.Done {
				return nil, errors.New("待办不存在或已完成")
			}
			c.Text = p.Text
			c.Expected = p.version
			if c.Action == "reschedule" {
				if c.Date == "" {
					return nil, errors.New("改期需要新日期")
				}
				c.From = strings.TrimSpace(p.Date + " " + p.Time)
			} else {
				c.Date = p.Date
				c.Time = p.Time
			}
		} else {
			if c.Text == "" || utf8.RuneCountInString(c.Text) > 650 {
				return nil, errors.New("事项内容为空或过长")
			}
			c.ID = map[bool]string{true: "memory_", false: "task_"}[c.Action == "remember"] + Secret()
		}
		dupe := c.Action + "|" + c.Text + "|" + c.Date + "|" + c.Time
		if !seen[dupe] {
			seen[dupe] = true
			cleaned = append(cleaned, c)
		}
	}
	return cleaned, nil
}

var sensitive = regexp.MustCompile("(?i)sk-[a-z0-9_-]{12,}|api[_ -]?key|password|passcode|one[- ]time (password|code)|verification code|security code|验证码|动态码|授权码|密码|口令|私钥|密钥")

func (e *Engine) applyAndSave(j *Job, changes []Change) error {
	g := j.Work.Access
	if len(changes) == 0 {
		return ErrEdit
	}
	if changes[0].Action == "move" {
		if !g.Folder {
			return ErrEdit
		}
		if err := e.moveFilesFor(j.Work.Scope, changes); err != nil {
			return err
		}
		j.Moved = changes
		if err := e.save(j); err != nil {
			// Saving failed after the disk operation. Restore the original files.
			if revertErr := e.moveFilesFor(j.Work.Scope, invertMoves(changes)); revertErr != nil {
				return errors.New("移动文件后保存失败，部分文件需手动核对")
			}
			return err
		}
		return nil
	}
	edits := []Edit{}
	for _, c := range changes {
		if !validID.MatchString(c.ID) {
			return ErrEdit
		}
		switch c.Action {
		case "remember":
			if !g.Memory || sensitive.MatchString(c.Text) {
				return ErrEdit
			}
			edits = append(edits, Edit{ID: c.ID, Kind: "memory", Data: jsonify(map[string]any{"text": c.Text, "category": "个人偏好", "active": true})})
		case "add_task":
			if !g.Agenda {
				return ErrEdit
			}
			edits = append(edits, Edit{ID: c.ID, Kind: "task", Data: marshalItem(personal{Text: c.Text, Date: c.Date, Time: c.Time})})
		case "complete_task", "reschedule":
			if !g.Agenda {
				return ErrEdit
			}
			p, err := e.dataFor(j.Work.Scope, c.ID)
			if err != nil || p.Kind != "task" || p.version != c.Expected {
				return ErrStale
			}
			if c.Action == "complete_task" {
				p.Done = true
				p.CompletedAt = instant()
			} else {
				p.Date = c.Date
				p.Time = c.Time
			}
			edits = append(edits, Edit{ID: p.ID, Kind: "task", Data: marshalItem(p), Expected: c.Expected})
		default:
			return ErrEdit
		}
	}
	for i := range edits {
		edits[i].Scope = j.Work.Scope
	}
	saved, err := e.store.commitWith(edits, func(tx *bolt.Tx) error { return persist(tx.Bucket(system), j) })
	if err != nil {
		return err
	}
	if len(saved) != len(edits) {
		return errors.New("变更未完整写入")
	}
	if e.api.Link != nil {
		e.api.Link.Kick()
	}
	return nil
}

func localNow(w Work) time.Time {
	loc, err := time.LoadLocation(w.Zone)
	if err != nil {
		loc = time.Local
	}
	return time.Now().In(loc)
}
func (j *Job) file(name, format, body string) error {
	if len(j.Outputs) >= 8 {
		return errors.New("已达到每次任务 8 份文件的限制")
	}
	if strings.TrimSpace(body) == "" || len(body) > 240000 {
		return errors.New("报告为空或内容过长")
	}
	if format != "markdown" && format != "csv" && format != "text" {
		return errors.New("文件类型无效")
	}
	name = strings.TrimSpace(shorten(name, 72))
	if name == "" {
		name = "任务成果"
	}
	for _, existing := range j.Outputs {
		if existing.Content == body {
			return errors.New("这份内容已经保存")
		}
	}
	j.Outputs = append(j.Outputs, Output{Name: name, Format: format, Content: body})
	return nil
}

func (e *Engine) briefing(j *Job) error {
	now := localNow(j.Work)
	today := now.Format("2006-01-02")
	review := j.Mode == "review"
	name := "今日简报"
	if review {
		name = "近七天回顾"
	}
	j.Plan = []string{"查看日程与任务完成记录", "识别逾期事项和时间冲突", "按优先级整理清单并生成报告"}
	j.add("plan", "已制定执行计划", strings.Join(j.Plan, " · "))
	e.showStep(j, "agenda")
	tasks := e.scopedPersonal(j.Work.source(), "task", "", 3000)
	j.add("agenda", "已读取日程", fmt.Sprintf("检查了 %d 项记录", len(tasks)))
	e.showStep(j, "review_agenda")
	groups := map[string][]personal{}
	slots := map[string][]string{}
	for _, t := range tasks {
		switch {
		case t.Done:
			stamp := t.CompletedAt
			if stamp == 0 {
				stamp = t.edited
			}
			completed := time.UnixMilli(stamp).In(now.Location()).Format("2006-01-02")
			if completed == today || review && completed >= now.AddDate(0, 0, -6).Format("2006-01-02") && completed <= today {
				groups["已完成"] = append(groups["已完成"], t)
			}
		case t.Date == "":
			groups["待安排"] = append(groups["待安排"], t)
		case t.Date < today || t.Date == today && t.Time != "" && t.Time < now.Format("15:04"):
			groups["已逾期"] = append(groups["已逾期"], t)
		case t.Date == today:
			groups["今天"] = append(groups["今天"], t)
			if t.Time != "" {
				slots[t.Time] = append(slots[t.Time], t.Text)
			}
		case t.Date <= now.AddDate(0, 0, 7).Format("2006-01-02"):
			groups["接下来七天"] = append(groups["接下来七天"], t)
		}
	}
	var warnings []string
	for k, v := range slots {
		if len(v) > 1 {
			warnings = append(warnings, fmt.Sprintf("- **%s** 同时有 %d 项安排，%s。", k, len(v), strings.Join(v, "、")))
		}
	}
	sort.Strings(warnings)
	j.add("verify", "已检查优先级与冲突", fmt.Sprintf("%d 项逾期，%d 处时间冲突", len(groups["已逾期"]), len(warnings)))
	var b strings.Builder
	fmt.Fprintf(&b, "# %s · %s\n\n今天剩余 **%d 项**，逾期 **%d 项**，%s已完成 **%d 项**。\n\n", name, today, len(groups["今天"]), len(groups["已逾期"]), map[bool]string{true: "近七天", false: "今天"}[review], len(groups["已完成"]))
	if len(warnings) > 0 {
		fmt.Fprintf(&b, "## 需要调整的时间\n\n%s\n\n", strings.Join(warnings, "\n"))
	}
	suggestion := ""
	for _, key := range []string{"已逾期", "今天", "待安排"} {
		s := groups[key]
		if len(s) == 0 {
			continue
		}
		choice := s[0]
		for _, t := range s {
			if t.Important {
				choice = t
				break
			}
		}
		suggestion = "建议先处理「" + shorten(choice.Text, 100) + "」。"
		if key == "待安排" {
			suggestion = "今天没有固定安排。可以先给「" + shorten(choice.Text, 100) + "」选个时间。"
		}
		break
	}
	if suggestion == "" {
		suggestion = "今天没有未完成的事项，可以留出一段不被打扰的时间。"
	}
	fmt.Fprintf(&b, "%s\n\n", suggestion)
	for _, key := range []string{"已逾期", "今天", "待安排", "接下来七天", "已完成"} {
		group := groups[key]
		if len(group) == 0 {
			continue
		}
		fmt.Fprintf(&b, "## %s（%d）\n\n", key, len(group))
		for _, t := range group[:min(45, len(group))] {
			mark := ""
			if t.Important {
				mark = "重要 · "
			}
			fmt.Fprintf(&b, "- %s%s %s　%s\n", mark, t.Date, t.Time, shorten(t.Text, 140))
		}
		if len(group) > 45 {
			b.WriteString("\n其余事项可到日程查看。\n")
		}
		b.WriteString("\n")
	}
	if j.Work.Access.Memory {
		e.showStep(j, "memory")
		memories := e.scopedPersonal(j.Work.Scope, "memory", "", 80)
		if len(memories) > 0 {
			b.WriteString("## 相关习惯\n\n")
			found := 0
			for _, m := range memories {
				if m.Category == "个人偏好" && found < 4 {
					b.WriteString("- " + shorten(m.Text, 110) + "\n")
					found++
				}
			}
			if found == 0 {
				b.WriteString("未记录个人偏好。\n")
			}
			j.add("memory", "已核对启用的记忆", fmt.Sprintf("列出 %d 条个人偏好", found))
		}
	}
	report := b.String()
	if err := j.file(name+"-"+today, "markdown", report); err != nil {
		return err
	}
	j.add("write", "已生成并核对简报", "可下载 Word 或 Markdown 文件")
	j.finish(report)
	return nil
}

var actionLine = regexp.MustCompile("(?i)^(?:[-*•☐0-9.、) ]*)?(?:待办|行动项|下一步|跟进|需要|务必|请|todo|action item|\\[ \\])(?:[：:、 ]*)(.+)")
var preferred = regexp.MustCompile("决定|结论|目标|建议|重点|截止|风险|负责人|关键|金额|交付|待办|下一步|跟进|action|重要|结果")
var splitLine = regexp.MustCompile("[\\n。！？]+")

func (e *Engine) digest(j *Job) error {
	if len(j.Outputs) > 0 {
		note := "已整理完毕。"
		for i := len(j.Events) - 1; i >= 0; i-- {
			if j.Events[i].Tool == "approve" || j.Events[i].Tool == "decline" {
				note = j.Events[i].Detail
				break
			}
		}
		j.finish(note + "\n\n" + j.Outputs[0].Content)
		return nil
	}
	j.Plan = []string{"定位相关资料", "提取关键原句与明确行动项", "生成可下载报告，逐项核对待办"}
	j.add("plan", "已制定执行计划", strings.Join(j.Plan, " · "))
	e.showStep(j, "read_file")
	files, folderErr := e.addFolderFiles(j, append([]InputFile{}, j.Work.Files...))
	if folderErr != nil {
		return folderErr
	}
	if j.Work.Access.Library {
		docs := e.scopedPersonal(j.Work.source(), "document", "", 5000)
		named := false
		for _, p := range docs {
			if p.Name != "" && strings.Contains(j.Work.Goal, p.Name) {
				named = true
				break
			}
		}
		for _, p := range docs {
			explicitlyNamed := p.Name != "" && strings.Contains(j.Work.Goal, p.Name)
			if !explicitlyNamed && (named || (j.Work.ReadSpace == nil && (p.Generated || strings.HasPrefix(p.ID, "document_job_"))) || len(j.Work.Files) > 0) {
				continue
			}
			if len(files) >= 12 {
				break
			}
			identical := false
			for _, file := range files {
				if file.Content == p.Text {
					identical = true
					break
				}
			}
			if !identical {
				files = append(files, InputFile{Name: p.Name, Content: p.Text, Clipped: p.Clipped})
			}
		}
	}
	if len(files) == 0 {
		return errors.New("请附上原始资料，或在资料库启用至少一份原始文档。自动生成的报告请手动选择")
	}
	now := localNow(j.Work)
	checkTimes := false
	e.showStep(j, "review_files")
	j.add("library", "已读取资料", fmt.Sprintf("共 %d 份文本", len(files)))
	var out strings.Builder
	fmt.Fprintf(&out, "# 资料要点与行动项\n\n整理于 %s · 本地原句摘录\n\n", now.Format("2006-01-02 15:04"))
	seen := map[string]bool{}
	var changes []Change
	for _, f := range files {
		fmt.Fprintf(&out, "## %s\n\n", shorten(f.Name, 150))
		lines := splitLine.Split(f.Content, 3000)
		count := 0
		for _, line := range lines {
			line = strings.TrimSpace(line)
			if line == "" || seen[line] {
				continue
			}
			seen[line] = true
			if count < 2 || count < 9 && preferred.MatchString(line) {
				fmt.Fprintf(&out, "- %s\n", shorten(line, 190))
				count++
			}
			if m := actionLine.FindStringSubmatch(line); len(m) > 1 && len(changes) < 20 {
				text := shorten(strings.TrimSpace(m[1]), 220)
				if text == "" || sensitive.MatchString(text) {
					continue
				}
				day, tm, check := actionDeadline(text, now)
				changes = append(changes, Change{Action: "add_task", Text: text, Date: day, Time: tm, CheckTime: check})
				checkTimes = checkTimes || check
			}
		}
		if f.Clipped {
			out.WriteString("\n该文件只处理了已提取的部分。\n")
		}
		out.WriteString("\n")
	}
	e.showStep(j, "write_file")
	j.add("read", "已提取原文要点", fmt.Sprintf("检查了 %d 段，找到 %d 个行动项", len(seen), len(changes)))
	if len(changes) > 0 {
		out.WriteString("## 待核对的行动项\n\n")
		for _, c := range changes {
			fmt.Fprintf(&out, "- %s\n", c.Text)
		}
	}
	if err := j.file("资料整理-"+now.Format("2006-01-02"), "markdown", out.String()); err != nil {
		return err
	}
	j.add("write", "报告已生成", "可预览原文摘录并下载 Word 或 Markdown")
	if len(changes) > 0 && j.Work.Access.Agenda && !j.Work.ReadOnly {
		proposed, err := e.prepareFor(j.Work.Scope, changes, j.Work.Access)
		if err != nil {
			return err
		}
		j.Result = out.String()
		if checkTimes {
			j.pause("部分时间有歧义或已过去。请核对日期和时间，再确认要加入的待办。", proposed)
		} else if j.stage(proposed) {
			j.finish(out.String())
		} else {
			j.pause("将以下行动项加入你的待办清单？", proposed)
		}
	} else {
		j.finish(out.String())
	}
	return nil
}
