package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"

	am "xiaojing/internal/agentmcp"
)

// The credential and its discovered tool set live together on one host.
// The board exposes safe metadata only, never a signed endpoint, schema,
// headers, private installation path or bearer value.
type connectionInfo struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Host      string   `json:"host"`
	Transport string   `json:"transport"`
	Label     string   `json:"label"`
	Revision  string   `json:"revision"`
	Active    bool     `json:"active"`
	Count     int      `json:"count"`
	Checked   int64    `json:"checked"`
	AutoRead  bool     `json:"autoRead"`
	Chat      bool     `json:"chat"`
	Index     int      `json:"index"`
	Server    string   `json:"server"`
	Protocol  string   `json:"protocol"`
	Aliases   []string `json:"aliases,omitempty"`
}
type binding struct {
	// Each saved revision owns a revocable lease. It is never serialized.
	lease  context.Context
	revoke context.CancelFunc
	Info   connectionInfo `json:"info"`
	Config am.Config      `json:"config"`
	Tools  []am.Tool      `json:"tools"`
}
type connectionOp struct {
	Op       string     `json:"op"`
	ID       string     `json:"id"`
	Revision string     `json:"revision"`
	Config   *am.Config `json:"config,omitempty"`
	Enabled  bool       `json:"enabled"`
	Chat     bool       `json:"chat"`
	AutoRead bool       `json:"autoRead"`
}
type mcpClient interface {
	Discover(context.Context, am.Config) (am.Discovery, error)
	Invoke(context.Context, am.Config, am.Call) (string, error)
	LocalIDs() []string
}
type connections struct {
	mu             sync.RWMutex
	store          *Store
	vault          Vault
	client         mcpClient
	adaptersFailed bool
	list           map[string]binding
	pending        map[string]bool
}

var errConnect = errors.New("请在设置的「接入」中连接并启用服务")
var errChanged = errors.New("连接或授权范围已变化，请重新核对服务")

func newConnections(s *Store, v Vault) *connections {
	client := am.New()
	a := &connections{store: s, vault: v, client: client, list: make(map[string]binding), pending: make(map[string]bool)}
	if err := client.LoadAdapters(os.Getenv("XIAOJING_MCP_STDIO")); err != nil {
		a.adaptersFailed = true
	}
	if v == nil {
		return a
	}
	for _, service := range am.Catalog().Services {
		blob := s.Local("mcp-bind/" + service.ID)
		if len(blob) == 0 {
			continue
		}
		data, err := v.Open(blob)
		var current binding
		if err == nil && json.Unmarshal(data, &current) == nil && current.Info.ID == service.ID && current.Config.ID == service.ID {
			if target, err := current.Config.Resolve(); err == nil && current.Info.Host == target.Host && current.Info.Label == target.Label && current.Info.Transport == target.Transport {
				if target.Transport == "stdio" && !slices.Contains(client.LocalIDs(), service.ID) {
					current.Info.Active = false
				}
				current.Info.Aliases = serviceAliases(service)
				a.install(current)
			}
		}
	}
	return a
}

// Called on startup or with the write lock after a durable commit.
func (a *connections) install(b binding) {
	if old, ok := a.list[b.Info.ID]; ok {
		old.revoke()
	}
	b.lease, b.revoke = context.WithCancel(context.Background())
	a.list[b.Info.ID] = b
}

// Cancelling a grant also cancels ongoing discovery before the business
// request. Once a provider has already received the call we cannot roll it back.
func (a *connections) invoke(parent context.Context, b binding, call am.Call) (string, error) {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	stop := context.AfterFunc(b.lease, cancel)
	defer stop()
	if b.lease.Err() != nil {
		return "", errChanged
	}
	text, err := a.client.Invoke(ctx, b.Config, call)
	if err != nil && b.lease.Err() != nil {
		return "", errors.New("接入授权已变更，已停止等待。若操作已发出，请到原服务核对")
	}
	return text, err
}
func (a *connections) infos() []connectionInfo {
	a.mu.RLock()
	defer a.mu.RUnlock()
	out := make([]connectionInfo, 0, len(a.list))
	for _, b := range a.list {
		out = append(out, b.Info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Checked > out[j].Checked })
	return out
}
func (a *connections) active(id, revision string) (binding, error) {
	a.mu.RLock()
	defer a.mu.RUnlock()
	b, ok := a.list[id]
	if !ok || !b.Info.Active {
		return binding{}, errConnect
	}
	if revision == "" || revision != b.Info.Revision {
		return binding{}, errChanged
	}
	return b, nil
}
func (a *connections) save(b binding) error {
	if a.vault == nil {
		return errors.New("当前主机没有可用的凭据保护服务")
	}
	buf := jsonify(b)
	if len(buf) == 0 {
		return ErrEdit
	}
	sealed, err := a.vault.Seal(buf)
	if err != nil {
		return errors.New("加密凭据失败")
	}
	if err = a.store.SaveLocal("mcp-bind/"+b.Info.ID, sealed); err != nil {
		return errors.New("接入配置保存失败")
	}
	a.install(b)
	return nil
}
func (a *connections) manage(ctx context.Context, cmd connectionOp) (any, error) {
	if cmd.Op == "list" || cmd.Op == "catalog" {
		result := mapping{"connections": a.infos(), "local": a.client.LocalIDs(), "adapterError": a.adaptersFailed}
		if cmd.Op == "catalog" {
			result["catalog"] = am.Catalog()
		}
		return result, nil
	}
	s, ok := am.Lookup(cmd.ID)
	if !ok || !slices.Contains(s.Types, "mcp") {
		return nil, errors.New("此条目没有 MCP 接口")
	}
	a.mu.Lock()
	b, exists := a.list[cmd.ID]
	if cmd.Op == "tools" {
		a.mu.Unlock()
		if !exists {
			return nil, errConnect
		}
		return mapping{"tools": b.Tools, "info": b.Info}, nil
	}
	if a.pending[cmd.ID] {
		a.mu.Unlock()
		return nil, errors.New("正在核对该服务，请稍候")
	}
	if cmd.Revision != b.Info.Revision || !exists && cmd.Op != "connect" {
		a.mu.Unlock()
		return nil, errChanged
	}
	switch cmd.Op {
	case "remove":
		defer a.mu.Unlock()
		if err := a.store.SaveLocal("mcp-bind/"+cmd.ID, nil); err != nil {
			return nil, err
		}
		b.revoke()
		delete(a.list, cmd.ID)
		return true, nil
	case "access":
		defer a.mu.Unlock()
		b.Info.Active = cmd.Enabled
		b.Info.Chat = cmd.Chat
		b.Info.AutoRead = cmd.AutoRead && cmd.Chat
		b.Info.Revision = Secret()
		if err := a.save(b); err != nil {
			return nil, err
		}
		return b.Info, nil
	case "connect", "refresh":
		a.pending[cmd.ID] = true
		a.mu.Unlock()
		defer func() { a.mu.Lock(); delete(a.pending, cmd.ID); a.mu.Unlock() }()
	default:
		a.mu.Unlock()
		return nil, ErrEdit
	}
	if cmd.Op == "connect" {
		if cmd.Config == nil || cmd.Config.ID != cmd.ID {
			return nil, ErrEdit
		}
		b = binding{Config: *cmd.Config}
		b.Info.Active = true
		b.Info.Chat = cmd.Chat
		// Per-service unattended reads always require an explicit second opt-in.
	}
	target, err := b.Config.Resolve()
	if err != nil {
		return nil, err
	}
	if target.Transport == "stdio" && !slices.Contains(a.client.LocalIDs(), s.ID) {
		return nil, errors.New("该主机没有登记这个本地 MCP 程序")
	}
	d, err := a.client.Discover(ctx, b.Config)
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if len(d.Tools) == 0 {
		return nil, errors.New("服务未返回可用工具")
	}
	flags := b.Info
	// A changed tool set must never inherit permission to run newly added tools.
	if len(d.Tools) != len(b.Tools) {
		flags.AutoRead = false
	} else {
		for i, x := range d.Tools {
			if b.Tools[i].Digest != x.Digest {
				flags.AutoRead = false
				break
			}
		}
	}
	aliases := serviceAliases(s)
	b.Info = connectionInfo{
		ID: s.ID, Name: s.Name, Host: target.Host, Label: target.Label, Index: b.Config.Index, Transport: target.Transport, Checked: instant(), Revision: Secret(),
		Active: flags.Active, Chat: flags.Chat, AutoRead: flags.AutoRead, Count: len(d.Tools), Server: d.Server, Protocol: d.Protocol, Aliases: aliases,
	}
	b.Tools = d.Tools
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.save(b); err != nil {
		return nil, err
	}
	return b.Info, nil
}

func (b binding) tool(name string) (am.Tool, error) {
	for _, tool := range b.Tools {
		if tool.Name == name {
			return tool, nil
		}
	}
	return am.Tool{}, errors.New("没有授权此工具，请先刷新工具列表")
}
func (b binding) forModel() []mapping {
	list := []mapping{}
	size := 0
	for _, t := range b.Tools {
		if size+len(t.Input) > 42000 || len(list) >= 60 {
			break
		}
		list = append(list, mapping{"name": t.Name, "description": shorten(t.Description, 180), "parameters": t.Input, "readOnly": t.Read})
		size += len(t.Input)
	}
	return list
}
func serviceAliases(s am.Service) []string {
	aliases := append([]string{}, s.Aliases...)
	// A generic query such as "打车" must not opt the user into a vendor.
	if s.ID == "didi" {
		aliases = []string{"滴滴出行"}
	}
	if len(s.English) >= 3 {
		aliases = append(aliases, s.English)
	}
	return aliases
}
func (b binding) selectedIn(goal string) bool {
	for _, name := range append([]string{b.Info.Name}, b.Info.Aliases...) {
		if len(strings.TrimSpace(name)) > 0 && strings.Contains(strings.ToLower(goal), strings.ToLower(name)) {
			return true
		}
	}
	return false
}
