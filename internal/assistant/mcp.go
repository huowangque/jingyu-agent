package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	am "xiaojing/internal/agentmcp"
)

// A task is pinned to one named service and one grant revision. Only the
// host loads its credentials. The model cannot configure or select a host.
type useService struct {
	ID       string   `json:"id"`
	Revision string   `json:"revision"`
	Manual   *am.Call `json:"manual,omitempty"`
}

// Only stored on the execution host. This is evidence of the service
// response, independent of any paraphrase produced by the model.
type vendorReceipt struct {
	Service  string          `json:"service"`
	Label    string          `json:"label"`
	Name     string          `json:"name"`
	Sent     json.RawMessage `json:"sent"`
	Received string          `json:"received"`
	At       int64           `json:"at"`
}
type serviceReview struct {
	Service     string  `json:"service"`
	Host        string  `json:"host"`
	Label       string  `json:"label"`
	Description string  `json:"description"`
	Read        bool    `json:"read"`
	Expires     int64   `json:"expires"`
	Call        am.Call `json:"call"`
}

func mcpPermissions(w *Work) error {
	v := w.MCP
	if v == nil || v.ID == "" || !validID.MatchString(v.ID) || !validID.MatchString(v.Revision) {
		return ErrEdit
	}
	if (v.Manual != nil) != w.Builtin || len(w.Files) > 0 || w.Access != (Grants{}) || w.Follow || w.Archive || noInternet.MatchString(strings.Join(strings.Fields(w.Goal), "")) {
		return errors.New("请将接入服务与其他来源分开使用，核对后再归档或跟进")
	}
	if w.MCP.Manual == nil && noDispatch.MatchString(strings.Join(strings.Fields(w.Goal), "")) {
		return errors.New("目标中包含暂停或禁止操作的要求，没有发起调用")
	}
	w.Auto = w.Auto && !asksApproval.MatchString(w.Goal)
	return nil
}
func (e *Engine) service(w Work) (binding, error) {
	if w.MCP == nil || w.Mode != "mcp" {
		return binding{}, ErrEdit
	}
	b, err := e.api.Connections.active(w.MCP.ID, w.MCP.Revision)
	if err != nil {
		return b, err
	}
	if !w.Builtin && (!b.Info.Chat || !b.selectedIn(w.Goal)) {
		return b, errors.New("尚未允许小鲸使用这个服务，请在设置的「接入」中授权并在对话里点名服务")
	}
	return b, nil
}
func (e *Engine) verifyServiceWork(w Work) error {
	b, err := e.service(w)
	if err != nil {
		return err
	}
	if c := w.MCP.Manual; c != nil {
		tool, err := b.tool(c.Name)
		if err != nil {
			return err
		}
		if c.Digest != tool.Digest {
			return errChanged
		}
		return tool.Validate(c.Args)
	}
	return nil
}
func (e *Engine) offerCall(ctx context.Context, j *Job, name string, args json.RawMessage) (string, error) {
	if j.Calls >= 6 {
		return "", errors.New("单次任务最多调用 6 次已接入工具")
	}
	b, err := e.service(j.Work)
	if err != nil {
		return "", err
	}
	t, err := b.tool(name)
	if err != nil {
		return "", err
	}
	if err = t.Validate(args); err != nil {
		return "", err
	}
	if j.Work.ReadOnly && !t.Read {
		return "", errors.New("只读模式不能使用此工具")
	}
	var normalized map[string]any
	if json.Unmarshal(args, &normalized) != nil {
		return "", ErrEdit
	}
	for _, receipt := range j.VendorReceipts {
		var sent map[string]any
		if receipt.Name == name && json.Unmarshal(receipt.Sent, &sent) == nil && string(jsonify(normalized)) == string(jsonify(sent)) {
			return "", errors.New("本任务已收到该操作的回执，请使用已有结果，不能重复调用")
		}
	}
	call := am.Call{Name: name, Args: args, Digest: t.Digest}
	scope := &serviceReview{
		Service: b.Info.Name, Host: b.Info.Host, Label: b.Info.Label, Description: t.Description, Read: t.Read,
		Expires: time.Now().Add(5 * time.Minute).UnixMilli(), Call: call,
	}
	if j.Work.Builtin || !j.Work.Auto || !t.Read || !b.Info.AutoRead {
		line := "请核对这次将交给" + b.Info.Name + "的操作和完整参数。"
		if !t.Read {
			line += "可能影响账号数据、发出消息或产生费用。"
		}
		if !j.Work.Builtin {
			line += "工具返回的内容将交给 DeepSeek 继续处理。"
		}
		j.pause(line, nil)
		j.Pending.Remote = scope
		return "", nil
	}
	j.Approved = scope
	return e.invokeApproved(ctx, j)
}
func (e *Engine) confirmService(j *Job, cmd Command, key string) (any, error) {
	p := j.Pending.Remote
	if !cmd.Accept {
		j.Pending = nil
		j.Status = "stopped"
		j.Unread = false
		j.Observations = nil
		j.add("stop", "未授权操作", "本次调用已取消，不会转交给服务商")
		delete(e.ephemeral, j.ID)
		return true, e.save(j)
	}
	if instant() >= p.Expires {
		return nil, errors.New("确认已过期，请取消本次调用后重新发起")
	}
	b, err := e.service(j.Work)
	if err != nil {
		return nil, err
	}
	t, err := b.tool(p.Call.Name)
	if err != nil || t.Digest != p.Call.Digest {
		return nil, errChanged
	}
	if j.Driver == "deepseek" && e.api.currentKey() == "" && e.ephemeral[j.ID] == "" {
		if key == "" {
			return nil, errors.New("请先重新连接 DeepSeek")
		}
		e.ephemeral[j.ID] = key
	}
	j.Pending = nil
	j.Approved = p
	j.Status = "queued"
	j.Unread = false
	j.add("approve", "已确认一次调用", p.Service+" · "+p.Call.Name)
	if err := e.save(j); err != nil {
		return nil, err
	}
	e.poke()
	return true, nil
}

var errUncertain = errors.New("上次调用被中断，无法确认是否已生效。为避免重复操作，请先到原服务核对")

func (e *Engine) invokeApproved(ctx context.Context, j *Job) (string, error) {
	p := j.Approved
	if j.InFlight {
		return "", errUncertain
	}
	if p == nil || p.Expires <= instant() || j.Calls >= 6 {
		return "", errors.New("调用许可已过期或已用完")
	}
	b, err := e.service(j.Work)
	if err != nil {
		return "", err
	}
	tool, err := b.tool(p.Call.Name)
	if err != nil || tool.Digest != p.Call.Digest {
		return "", errChanged
	}
	// Consume the one-shot grant on disk before attempting any business call.
	// A power loss may leave an unknown outcome, but never a reusable permit.
	j.Approved = nil
	j.InFlight = true
	j.Calls++
	j.add("mcp-start", "正在调用"+b.Info.Name, p.Call.Name+" · "+p.Label)
	if err = e.save(j); err != nil {
		return "", err
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	e.showStep(j, "connected_tool")
	text, err := e.api.Connections.invoke(ctx, b, p.Call)
	if err != nil {
		return "", err
	}
	j.InFlight = false
	if j.Driver != "local" {
		j.VendorReceipts = append(j.VendorReceipts, vendorReceipt{
			Service: b.Info.Name, Label: p.Label, Name: p.Call.Name, Sent: p.Call.Args, Received: text, At: instant(),
		})
	}
	j.add("connected_tool", b.Info.Name+"已返回结果", p.Call.Name)
	j.record("connected_tool", text)
	if j.Driver == "local" {
		title := b.Info.Name + " · " + p.Call.Name
		if err := j.file(title, "text", text); err != nil {
			return "", err
		}
		j.finish("## " + displayText(title) + "\n\n" + displayText(text))
	}
	if err = e.save(j); err != nil {
		return "", err
	}
	return text, nil
}
func (e *Engine) beginConnected(ctx context.Context, j *Job) error {
	if j.InFlight {
		return errUncertain
	}
	if j.Approved != nil {
		_, err := e.invokeApproved(ctx, j)
		return err
	}
	if j.Work.MCP == nil {
		return ErrEdit
	}
	if j.Driver == "local" {
		c := j.Work.MCP.Manual
		if c == nil {
			return errors.New("自然语言使用接入服务需要 DeepSeek，你也可以从设置里选择工具并填写参数")
		}
		j.Plan = []string{"核对已接入的工具和参数", "等待你的授权", "调用一次并保存回执"}
		_, err := e.offerCall(ctx, j, c.Name, c.Args)
		return err
	}
	return nil
}
