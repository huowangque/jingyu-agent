package assistant

import (
	"testing"
	"time"
)

func TestActionDeadlines(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 30, 0, 0, time.FixedZone("CST", 8*3600))
	for _, tc := range []struct {
		text, day, hour string
		check           bool
	}{
		{"明天下午三点跟客户核对", "2026-12-19", "15:00", false},
		{"明早八点半准备会议", "2026-12-19", "08:30", false},
		{"后天中午十二点四十提交", "2026-12-20", "12:40", false},
		{"下周五下午两点一刻交稿", "2026-12-25", "14:15", false},
		{"本周日 09:30 发配件清单", "2026-12-20", "09:30", false},
		{"下下星期一反馈", "2026-12-28", "", false},
		{"1月3日 15：05 复盘", "2027-01-03", "15:05", false},
		{"下个月15号晚上七点三刻预演", "2027-01-15", "19:45", false},
		{"2027-01-03 9:30 开会", "2027-01-03", "09:30", false},
		{"2027年2月12号反馈", "2027-02-12", "", false},
		{"核对运费和报价 202.40 元", "", "", false},
		{"明天或后天通知", "", "", true},
		{"明天九点或十点送样", "2026-12-19", "", true},
		{"2月30日会议", "", "", true},
		{"明天三点开会", "2026-12-19", "", true},
		{"今天 08:30 到达", "2026-12-18", "08:30", true},
		{"2027-02-12 25:99 到达", "2027-02-12", "", true},
		{"下午两点出发", "", "", true},
		{"下周检查", "", "", true},
	} {
		date, hour, check := actionDeadline(tc.text, now)
		if date != tc.day || hour != tc.hour || check != tc.check {
			t.Errorf("%s => %q %q %v", tc.text, date, hour, check)
		}
	}
}

func TestApprovalForAmbiguousDeadline(t *testing.T) {
	a := appFor(t)
	e := a.Agent
	w := sampleWork("digest")
	w.Auto = true
	w.Follow = true
	w.Files = []InputFile{{Name: "提取的窗口内容.txt", Content: "待办：明天或后天核对送货单。\n待办：明天下午两点半提交报告。"}}
	j, err := e.queue(w, "", "")
	if err != nil {
		t.Fatal(err)
	}
	e.executeNext(t.Context())
	j, _ = e.load(j.ID)
	if j.Status != "waiting" || j.Pending == nil || len(j.Pending.Changes) != 2 || !j.Pending.Changes[0].CheckTime || j.Pending.Changes[1].Time != "14:30" {
		t.Fatalf("unexpected proposal %+v", j.Pending)
	}
	if len(e.personal("task", "", 10)) != 0 {
		t.Fatal("wrote before confirmation")
	}
	cmd := Command{Action: "answer", ID: j.ID, PauseID: j.Pending.ID, Accept: true, Deadlines: []DeadlineChoice{{Index: 1, Date: "2027-01-06", Time: "16:35"}}}
	if _, err = e.command(cmd, ""); err == nil {
		t.Fatal("could edit an unflagged change")
	}
	cmd.Deadlines[0].Index = 0
	cmd.Deadlines[0].Time = "24:69"
	if _, err = e.command(cmd, ""); err == nil {
		t.Fatal("invalid time allowed")
	}
	cmd.Deadlines[0].Time = "16:35"
	if _, err = e.command(cmd, ""); err != nil {
		t.Fatal(err)
	}
	e.executeNext(t.Context())
	got := e.personal("task", "送货单", 4)
	if len(got) != 1 || got[0].Date != "2027-01-06" || got[0].Time != "16:35" {
		t.Fatal(got)
	}
}
