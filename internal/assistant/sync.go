package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type Vault interface {
	Seal([]byte) ([]byte, error)
	Open([]byte) ([]byte, error)
}

type remote struct {
	Address  string `json:"address"`
	Token    string `json:"token"`
	ServerID string `json:"serverId"`
	HasKey   bool   `json:"hasKey"`
	Push     uint64 `json:"push"`
	Pull     uint64 `json:"pull"`
	Last     int64  `json:"last"`
}

type SyncInfo struct {
	Address string `json:"address,omitempty"`
	Last    int64  `json:"last,omitempty"`
	Error   string `json:"error,omitempty"`
	Busy    bool   `json:"busy"`
}

type Link struct {
	store  *Store
	vault  Vault
	client *http.Client
	work   sync.Mutex
	mu     sync.RWMutex
	peer   remote
	info   SyncInfo
	wake   chan struct{}
}

type exchange struct {
	Protocol int    `json:"protocol"`
	ServerID string `json:"serverId"`
	After    uint64 `json:"after"`
	Items    []Item `json:"items"`
}
type answer struct {
	Protocol int    `json:"protocol"`
	ServerID string `json:"serverId"`
	HasKey   bool   `json:"hasKey"`
	Delta    Delta  `json:"delta"`
	Rejected []Item `json:"rejected"`
}

func fixedClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:       timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func NewLink(s *Store, vault Vault) *Link {
	l := &Link{store: s, vault: vault, client: fixedClient(40 * time.Second), wake: make(chan struct{}, 1)}
	if buf := s.Local("paired"); len(buf) > 0 {
		data, err := vault.Open(buf)
		if err != nil || json.Unmarshal(data, &l.peer) != nil {
			l.peer = remote{}
			l.info.Error = "无法解密配对信息，请重新连接"
		} else {
			l.info.Address = l.peer.Address
			l.info.Last = l.peer.Last
		}
	}
	return l
}

func normalizeServer(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Path != "" && u.Path != "/" || len(raw) > 512 {
		return "", errors.New("请填写服务器根地址，如 https://my.example.com")
	}
	loopback := net.ParseIP(u.Hostname()).IsLoopback() || strings.EqualFold(u.Hostname(), "localhost")
	if u.Scheme != "https" && !(u.Scheme == "http" && loopback) {
		return "", errors.New("远程连接请使用 HTTPS，或通过 SSH 隧道连接 127.0.0.1")
	}
	return u.Scheme + "://" + u.Host, nil
}

func (l *Link) state() remote  { l.mu.RLock(); defer l.mu.RUnlock(); return l.peer }
func (l *Link) Info() SyncInfo { l.mu.RLock(); defer l.mu.RUnlock(); return l.info }
func (l *Link) mark(busy bool, err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.info.Busy = busy
	if err != nil {
		l.info.Error = err.Error()
	} else if !busy {
		l.info.Error = ""
	}
}
func (l *Link) save(p remote) error {
	var buf []byte
	if p.Address != "" {
		data, err := json.Marshal(p)
		if err != nil {
			return err
		}
		buf, err = l.vault.Seal(data)
		if err != nil {
			return errors.New("无法通过 Windows 账户保护凭据")
		}
	}
	if err := l.store.SaveLocal("paired", buf); err != nil {
		return errors.New("未能保存配对信息")
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.peer = p
	l.info.Address = p.Address
	l.info.Last = p.Last
	l.info.Error = ""
	return nil
}
func (l *Link) Disconnect() error {
	l.work.Lock()
	defer l.work.Unlock()
	return l.save(remote{})
}
func (l *Link) pair(ctx context.Context, raw, token string) error {
	if !l.work.TryLock() {
		return errors.New("同步正在进行，稍后再试")
	}
	defer l.work.Unlock()
	addr, err := normalizeServer(raw)
	if err != nil {
		return err
	}
	token = strings.TrimSpace(token)
	if len(token) < 24 || len(token) > 512 || strings.ContainsAny(token, "\n\r\t ") {
		return errors.New("配对令牌格式无效")
	}
	p := remote{Address: addr, Token: token}
	var hello answer
	if err = l.roundtrip(ctx, p, "/api/hello", nil, &hello); err != nil {
		return err
	}
	if hello.Protocol != Protocol || !validID.MatchString(hello.ServerID) {
		return errors.New("服务端版本不兼容，请更新服务端")
	}
	p.ServerID = hello.ServerID
	p.HasKey = hello.HasKey
	if err = l.save(p); err != nil {
		return err
	}
	l.Kick()
	return nil
}

func (l *Link) roundtrip(ctx context.Context, p remote, path string, body any, out *answer) error {
	var reader io.Reader
	method := http.MethodGet
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return err
		}
		method = http.MethodPost
		reader = bytes.NewReader(buf)
	}
	req, err := http.NewRequestWithContext(ctx, method, p.Address+path, reader)
	if err != nil {
		return errors.New("服务器地址不正确")
	}
	req.Header.Set("Authorization", "Bearer "+p.Token)
	req.Header.Set("Content-Type", "application/json")
	if path == "/api/merge" {
		req.Header.Set("X-Xiaojing-Zone", string(l.store.Local("calendar-zone")))
	}
	res, err := l.client.Do(req)
	if err != nil {
		return errors.New("无法连接服务器，请检查网络、地址和 HTTPS 证书")
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case 200:
	case 401, 403:
		return errors.New("配对令牌不正确或已失效")
	case 409:
		return errors.New("服务端数据已更换，请确认地址后重新配对")
	case 413:
		return errors.New("上传数据过大，请将反向代理的请求上限设为 12 MB 以上")
	case 400:
		return errors.New("数据未通过校验，请检查系统时间和应用版本")
	default:
		return fmt.Errorf("服务端暂不可用（HTTP %d）", res.StatusCode)
	}
	if json.NewDecoder(io.LimitReader(res.Body, 50<<20)).Decode(out) != nil {
		return errors.New("服务器响应无效，请确认是小鲸服务地址")
	}
	return nil
}

func (l *Link) Sync(ctx context.Context) (err error) {
	if !l.work.TryLock() {
		return nil
	}
	defer l.work.Unlock()
	p := l.state()
	if p.Address == "" {
		return nil
	}
	l.mark(true, nil)
	defer func() { l.mark(false, err) }()
	for {
		local, readErr := l.store.Changes(p.Push)
		if readErr != nil {
			return errors.New("暂时无法读取本机记录")
		}
		var a answer
		body := exchange{Protocol: Protocol, ServerID: p.ServerID, After: p.Pull, Items: local.Items}
		if err = l.roundtrip(ctx, p, "/api/merge", body, &a); err != nil {
			return err
		}
		if a.Protocol != Protocol || a.ServerID != p.ServerID || a.Delta.Reset {
			return errors.New("服务端记录已重置，请重新配对")
		}
		if len(a.Delta.Items) > MaxBatch || len(a.Rejected) > MaxBatch || a.Delta.More && a.Delta.Cursor <= p.Pull {
			return errors.New("同步响应格式错误")
		}
		if _, err = l.store.Merge(a.Delta.Items); err != nil {
			return errors.New("无法写入同步数据")
		}
		if _, err = l.store.Merge(a.Rejected); err != nil {
			return errors.New("无法合并设备间的修改")
		}
		p.Pull = a.Delta.Cursor
		p.Push = local.Cursor
		p.HasKey = a.HasKey
		p.Last = time.Now().UnixMilli()
		if err = l.save(p); err != nil {
			return err
		}
		if !local.More && !a.Delta.More {
			return nil
		}
	}
}

func (l *Link) Kick() {
	select {
	case l.wake <- struct{}{}:
	default:
	}
}
func (l *Link) Run(ctx context.Context) {
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	l.Kick()
	for {
		select {
		case <-ctx.Done():
			return
		case <-l.wake:
		case <-tick.C:
		}
		_ = l.Sync(ctx)
	}
}
