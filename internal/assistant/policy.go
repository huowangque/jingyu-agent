package assistant

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// Treat explicit restrictions in the goal as a ceiling on the switches. The
// document text, model output and web results never have a say in permissions.
var (
	noDispatch     = regexp.MustCompile(`(?:别|不要|禁止|不要再|请勿|无需|不用|不必|停止|不允许|不要自动|不要帮我|先别|不需要)(?:再|给我|帮我|替我|去|继续|自动|直接)?(?:用|使用|打开|查|搜|看|读|分析|整理|接入|连接|调取|调用|运行|执行|访问|启动|获取|上网|联网|生成|创建|浏览|调研|发送|推送|通知)`)
	noConfirmation = regexp.MustCompile(`(无需|不必|不用|不需要|不要)(再)?(等|经|让我|请|向|由)?我?(确认|批准|同意|审核)`)
	asksApproval   = regexp.MustCompile(`(等|先|需|需要|请|经过|向|让|给|由|待|找)(我|本人|用户|人工)(先|来|手动|逐项)?(确认|核对|审核|批准|同意)|(确认|同意|审核|批准)(以后|之后|后|完)(才|再|加入|添加|执行|创建)|逐项确认|先确认|先问我|不要自动|手动确认|未经(我)?(允许|同意|确认)`)
	noWrites       = regexp.MustCompile(`(别|不要|不用|无需|不必|禁止|不需要|不)(自动)?(加|创建|添加|生成|新增|写入|改动|修改|建立|安排|设置|记录)?(任何|新的?|到|进|入|我的)?(待办|任务|跟进|日程|提醒|记忆)|只(做|生成|输出|整理|写|出|给我)(一份|份|个)?(报告|文档|清单|简报|总结)|仅供参考|只读模式`)
	noArchive      = regexp.MustCompile(`(别|不要|不用|无需|不必|禁止|不需要|不)(自动)?(归档|存(入|进|到)资料库)`)
	noInternet     = regexp.MustCompile(`(别|不要|不用|无需|不必|禁止|不需要|不)(连接网络|联网|上网)|仅(限)?本地`)
)

func constrainGoal(w *Work) error {
	text := strings.Join(strings.Fields(w.Goal), "")
	if asksApproval.MatchString(noConfirmation.ReplaceAllString(text, "")) {
		w.Auto = false
		w.Follow = false
	}
	if noWrites.MatchString(text) {
		w.ReadOnly = true
	}
	if w.ReadOnly {
		w.Auto = false
		w.Follow = false
	}
	if noArchive.MatchString(text) {
		w.Archive = false
	}
	if strings.Contains(text, "仅本地") || strings.Contains(text, "仅限本地") || strings.Contains(text, "不调用模型") {
		w.Builtin = true
	}
	if noInternet.MatchString(text) && (w.Access.Web || w.Access.Browser) {
		return errors.New("目标中要求不联网，请关闭联网检索并选择本地可用的任务")
	}
	if w.Mode == "organize" && (w.ReadOnly || !w.Access.Folder) {
		return errors.New("归档文件需要允许本机文件操作")
	}
	return nil
}

func decisionKey(c Change) string {
	target := strings.ToLower(strings.Trim(strings.Join(strings.Fields(c.Text), ""), "，。！？,.!?"))
	if c.Action == "reschedule" || c.Action == "complete_task" {
		target = c.ID
	}
	return c.Action + ":" + docKey([]byte(target))
}
func (j *Job) validateChanges(changes []Change) error {
	if j.Work.ReadOnly {
		return errors.New("本次任务只读，不能更改日程或记忆")
	}
	known := map[string]bool{}
	for _, key := range j.Decided {
		known[key] = true
	}
	for _, c := range j.Staged {
		known[decisionKey(c)] = true
	}
	for _, c := range changes {
		if known[decisionKey(c)] {
			return errors.New("用户已处理、拒绝或已暂存过这项操作，不能再次提交，请继续完成其余工作")
		}
	}
	return nil
}

// The browser only chooses indices inside the stored, versioned proposal.
// It cannot replace the content of approved changes or introduce a new action.
func (e *Engine) answer(j *Job, cmd Command, key string) (any, error) {
	if j.Status != "waiting" || j.Pending == nil || j.Pending.ID != cmd.PauseID {
		return nil, errors.New("该确认已处理，请刷新")
	}
	if err := e.refreshAccess(j); err != nil {
		return nil, err
	}
	if len(cmd.Answer) > 10000 {
		return nil, ErrEdit
	}
	note := strings.TrimSpace(cmd.Answer)
	if key != "" && !validKey(key) {
		return nil, errors.New("密钥格式不正确")
	}
	if j.Pending.Remote != nil {
		return e.confirmService(j, cmd, key)
	}
	proposed := j.Pending.Changes
	var approved []Change
	if len(proposed) > 0 {
		if j.Work.ReadOnly {
			return nil, ErrEdit
		}
		var rejected []string
		selected := make(map[int]bool)
		if cmd.Selected != nil {
			for _, i := range *cmd.Selected {
				if i < 0 || i >= len(proposed) || selected[i] {
					return nil, ErrEdit
				}
				selected[i] = true
			}
		}
		// Only a specifically flagged new task can receive a corrected
		// deadline. Never trust a task ID, text or action supplied by a client.
		changed := make(map[int]bool)
		for _, choice := range cmd.Deadlines {
			i := choice.Index
			if i < 0 || i >= len(proposed) || changed[i] || proposed[i].Action != "add_task" || !proposed[i].CheckTime {
				return nil, ErrEdit
			}
			if choice.Date != "" && !validDate(choice.Date) || choice.Time != "" && (choice.Date == "" || !validTime(choice.Time)) {
				return nil, errors.New("请核对日期和时间")
			}
			proposed[i].Date = choice.Date
			proposed[i].Time = choice.Time
			changed[i] = true
		}
		for i, c := range proposed {
			j.Decided = append(j.Decided, decisionKey(c))
			if cmd.Accept && (cmd.Selected == nil || selected[i]) {
				approved = append(approved, c)
			} else {
				rejected = append(rejected, c.Text)
			}
		}
		if cmd.Accept && len(approved) == 0 {
			return nil, errors.New("请勾选至少一项，或选择跳过这一步")
		}
		if len(approved) > 0 {
			detail := fmt.Sprintf("已执行 %d 项更改。", len(approved))
			if len(rejected) > 0 {
				detail += fmt.Sprintf("另有 %d 项已跳过。", len(rejected))
			}
			j.add("approve", "已按确认执行", detail)
			note = "用户已批准并执行成功的操作：" + string(jsonify(approved)) + " " + note
		} else {
			j.add("decline", "已跳过", "按你的要求，未更改这些项目。")
		}
		if len(rejected) > 0 {
			note += "\n用户已跳过的项目，不得再次提交：" + string(jsonify(rejected))
		}
	} else if cmd.Accept {
		if note == "" {
			return nil, errors.New("请输入补充内容")
		}
		j.add("answer", "已补充信息", note)
	} else {
		note = "用户选择跳过这个问题，请用已有信息继续。" + note
		j.add("decline", "已跳过", "继续使用已有信息")
	}
	j.record("用户回复", note)
	j.Pending = nil
	j.Status = "queued"
	j.Unread = false
	var err error
	if len(approved) > 0 {
		err = e.applyAndSave(j, approved)
	} else {
		err = e.save(j)
	}
	if err != nil {
		return nil, err
	}
	if key != "" {
		e.ephemeral[j.ID] = key
	}
	e.poke()
	return true, nil
}
