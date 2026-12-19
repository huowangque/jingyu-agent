package assistant

import (
	"bytes"
	"fmt"
	"strings"

	bolt "go.etcd.io/bbolt"
)

// Typed requests get one durable, evolving receipt in the same conversation.
// It deliberately excludes raw files, mail contents, screenshots, model traces
// and the private task log. The run itself belongs to its original host.
func (j *Job) turnText() string {
	switch j.Status {
	case "queued":
		return "收到，我会在后台处理。"
	case "running":
		return "我正在处理，你可以继续和我聊天。"
	case "waiting":
		if j.Pending != nil && j.Pending.Remote != nil {
			return "已准备好" + j.Pending.Remote.Service + "的工具参数，请核对后再执行。"
		}
		if j.HandOff {
			return "你已接管网页。交还后，我会从当前页面继续。"
		}
		return "有一步需要你核对，确认后我再继续。"
	case "stopped":
		return "任务已停止。"
	case "failed":
		if j.Mode == "domestic" || j.Mode == "browse" || j.Mode == "mcp" {
			return "这次没有完成。" + displayText(shorten(j.Error, 180))
		}
		return "这项任务没有完成。可以查看执行记录或调整目标。"
	case "deleted":
		return "这项任务的执行记录已删除。"
	}
	parts := []string{}
	if len(j.Outputs) > 0 {
		parts = append(parts, fmt.Sprintf("生成 %d 份文件", len(j.Outputs)))
	}
	docs, tasks := 0, 0
	for _, r := range j.Receipts {
		switch r.Kind {
		case "task":
			tasks++
		case "document":
			docs++
		}
	}
	if docs > 0 {
		parts = append(parts, "归档到资料库")
	}
	if tasks > 0 {
		parts = append(parts, fmt.Sprintf("添加 %d 项待办", tasks))
	}
	if len(j.Drafts) > 0 {
		parts = append(parts, fmt.Sprintf("准备 %d 封草稿，等待你核对", len(j.Drafts)))
	}
	if len(j.Events) > 0 && j.Events[len(j.Events)-1].Tool == "undo" {
		return j.Info + "。"
	}
	if j.Mode == "mcp" {
		return "工具已返回结果，可以打开查看。详细内容仅保存在执行设备上。"
	}
	if j.Mode == "domestic" && j.Excerpt != "" {
		if docs+tasks == 0 {
			return j.Excerpt
		}
		return j.Excerpt + "\n\n已" + strings.Join(parts, "，") + "。"
	}
	if len(parts) == 0 {
		return "已完成，结果和执行记录已保存在任务中心。"
	}
	return "已" + strings.Join(parts, "，") + "。"
}

func writeReceiptTurn(tx *bolt.Tx, j *Job) error {
	if !j.InChat || j.ChatHost == "" {
		return nil
	}
	id := "turn_" + j.ID
	old, err := lookup(tx, id)
	if err != nil {
		return err
	}
	// An edit or deletion on either device takes priority over later progress.
	if old.Version != j.ChatVersion || (old.Kind != "" && old.Kind != "turn") || string(old.Data) == "null" {
		return nil
	}
	ref := mapping{"id": j.ID, "host": j.ChatHost, "mode": j.Mode, "status": j.Status, "handoff": j.HandOff}
	if j.Mode == "domestic" && j.Status == "done" && len(j.Links) > 0 {
		ref["links"] = j.Links
	}
	for _, receipt := range j.Receipts {
		if receipt.Kind == "document" {
			ref["document"] = receipt.ID
			break
		}
	}
	answer := mapping{"id": "result_" + j.ID, "role": "assistant", "at": j.Started + 1, "origin": "local", "text": j.turnText()}
	if j.Status != "deleted" {
		answer["job"] = ref
	}
	record := jsonify(mapping{"messages": []mapping{
		{"id": "goal_" + j.ID, "role": "user", "at": j.Started, "text": j.Work.Goal}, answer,
	}})
	if bytes.Equal(record, old.Data) {
		return nil
	}
	next := Item{Scope: j.Work.Scope, ID: id, Kind: "turn", Data: record, At: max(instant(), old.At+1), Version: Secret()}
	if !validItem(next) {
		return ErrEdit
	}
	if err := write(tx, old, next); err != nil {
		return err
	}
	j.ChatVersion = next.Version
	return nil
}
