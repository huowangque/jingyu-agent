package assistant

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"xiaojing/internal/domestic"
	wb "xiaojing/internal/whalebrowser"
)

type Options struct {
	OpenHTTPS     func(string) error
	Windows       AppBridge
	Downloads     fs.FS
	Mode          string // "server", "desktop", or a private, login-gated Cloud preview.
	Token         string
	Key           string
	Vault         Vault
	Host          string
	Hotkey        bool
	DesktopAction func(string) error
	Master        *API
	Notify        func(string, string)
	FilesRoot     string
	OpenFolder    func(string) error
}
type API struct {
	Bots         *groupBots
	Connections  *connections
	publicClient *http.Client
	Windows      appControl
	Mail         *mailAccounts
	Browsers     *Browsers
	store        *Store
	opts         Options
	Link         *Link
	id           string
	mux          *http.ServeMux
	keys         *modelState
	Agent        *Engine
	client       *http.Client
	baseURL      string
	calls        chan struct{}
}
type modelState struct {
	sync.RWMutex
	value   string
	managed bool
}

func (a *API) currentKey() string { a.keys.RLock(); defer a.keys.RUnlock(); return a.keys.value }

type Status struct {
	DeviceID  string   `json:"deviceId"`
	PairedID  string   `json:"pairedId,omitempty"`
	Downloads bool     `json:"downloads,omitempty"`
	Managed   bool     `json:"managed"`
	Mode      string   `json:"mode"`
	Version   string   `json:"version"`
	Key       string   `json:"key"`
	Hotkey    bool     `json:"hotkey"`
	Sync      SyncInfo `json:"sync"`
}

func New(s *Store, assets fs.FS, o Options) (*API, error) {
	if o.Mode != "desktop" && o.Mode != "server" && o.Mode != "preview" {
		return nil, errors.New("unknown application mode")
	}
	if o.Mode != "preview" && len(o.Token) < 24 {
		return nil, errors.New("at least 24 characters are required for the access token")
	}
	a := &API{publicClient: domestic.NewClient(), store: s, opts: o, mux: http.NewServeMux(), keys: &modelState{value: o.Key, managed: o.Key != ""}, client: fixedClient(4 * time.Minute), baseURL: "https://api.deepseek.com", calls: make(chan struct{}, 1)}
	if o.Mode == "desktop" {
		if o.Vault == nil || o.Host == "" {
			return nil, errors.New("desktop authentication is unavailable")
		}
		a.Link = NewLink(s, o.Vault)
		a.Windows.bridge = o.Windows
	}
	if o.Master != nil {
		a.keys = o.Master.keys
	} else if o.Vault != nil && o.Key == "" {
		if buf := s.Local("model-key"); len(buf) > 0 {
			if clear, err := o.Vault.Open(buf); err == nil {
				a.keys.value = string(clear)
			}
		}
	}
	a.id = string(s.Local("identity"))
	if a.id == "" {
		a.id = Secret()
		if err := s.SaveLocal("identity", []byte(a.id)); err != nil {
			return nil, err
		}
	}
	if o.Master != nil {
		a.Agent = o.Master.Agent
		a.Connections = o.Master.Connections
		a.Bots = o.Master.Bots
		a.Browsers = o.Master.Browsers
		a.Mail = o.Master.Mail
	} else {
		a.Agent = NewEngine(a)
		a.Connections = newConnections(s, o.Vault)
		a.Bots = newGroupBots(s, o.Vault)
		a.Browsers = newBrowsers()
		a.Mail = openMail(s, o.Vault)
	}
	m := a.mux
	m.HandleFunc("/api/agent/", a.agentEndpoint)
	m.HandleFunc("GET /api/state", a.state)
	m.HandleFunc("POST /api/state", a.edit)
	m.HandleFunc("POST /api/chat", a.chat)
	m.HandleFunc("POST /api/browser", a.browserEndpoint)
	m.HandleFunc("POST /api/group", a.botEndpoint)
	m.HandleFunc("POST /api/mail", a.mailEndpoint)
	m.HandleFunc("POST /api/key", a.testKey)
	if o.Mode == "preview" {
		if o.Downloads != nil {
			// Never turn the downloads directory into a file server.
			for _, name := range []string{"XiaoJing-Windows-x64.zip", "XiaoJing-Windows-ARM64.zip", "XiaoJing-Linux-x64.tar.gz", "XiaoJing-Linux-ARM64.tar.gz", "XiaoJing-Source.zip", "XiaoJing-Guide.pdf", "SHA256SUMS.txt"} {
				m.HandleFunc("GET /downloads/"+name, func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
					http.ServeFileFS(w, r, o.Downloads, name)
				})
			}
		}
		// Only available in the separately built, owner-authenticated trial.
		// Never expose this route on the normal Linux or desktop listener.
		m.HandleFunc("POST /api/pairing", func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Sec-Fetch-Site") != "same-origin" || r.Header.Get("X-Xiaojing-Action") != "pair" {
				problem(w, 403, "请在鲸屿的设置页面进行配对")
				return
			}
			send(w, 200, map[string]string{"token": o.Token})
		})
	}
	if o.Mode == "server" {
		m.HandleFunc("GET /api/hello", func(w http.ResponseWriter, r *http.Request) {
			send(w, 200, answer{Protocol: Protocol, ServerID: a.id, HasKey: a.hasKey()})
		})
		m.HandleFunc("POST /api/merge", a.merge)
	}
	if o.Mode == "desktop" {
		m.HandleFunc("POST /api/windows", a.windowsEndpoint)
		m.HandleFunc("POST /api/connect", func(w http.ResponseWriter, r *http.Request) {
			var input struct {
				Address string `json:"address"`
				Token   string `json:"token"`
			}
			if !read(w, r, 2048, &input) {
				return
			}
			if err := a.Link.pair(r.Context(), input.Address, input.Token); err != nil {
				problem(w, 400, err.Error())
				return
			}
			send(w, 200, a.Status())
		})
		m.HandleFunc("POST /api/disconnect", func(w http.ResponseWriter, r *http.Request) {
			if err := a.Link.Disconnect(); err != nil {
				problem(w, 500, "无法删除配对信息")
				return
			}
			send(w, 200, a.Status())
		})
		m.HandleFunc("POST /api/sync", func(w http.ResponseWriter, r *http.Request) {
			if err := a.Link.Sync(r.Context()); err != nil {
				problem(w, 502, err.Error())
				return
			}
			send(w, 200, a.Status())
		})
		m.HandleFunc("POST /api/desktop", func(w http.ResponseWriter, r *http.Request) {
			var input struct {
				Action string `json:"action"`
				Scope  string `json:"scope"`
				URL    string `json:"url"`
			}
			if !read(w, r, 4400, &input) {
				return
			}
			switch input.Action {
			case "open-link":
				target, err := wb.Parse(input.URL)
				if err != nil || !strings.HasPrefix(input.URL, "https://") || target.Scheme != "https" || strings.ContainsAny(input.URL, "\"\r\n") || r.Header.Get("X-Xiaojing-Action") != "open-link" || o.OpenHTTPS == nil {
					problem(w, 400, "请先核对目标网站")
					return
				}
				if err = o.OpenHTTPS(target.String()); err != nil {
					problem(w, 503, "请检查默认浏览器")
					return
				}
			case "folder":
				if input.Scope != sharedSpace {
					if _, err := a.Agent.identity(input.Scope); err != nil {
						problem(w, 400, "请核对助理")
						return
					}
				}
				folder, err := a.Agent.workFolder(input.Scope)
				if err != nil {
					problem(w, 400, err.Error())
					return
				}
				path := folder.Name()
				_ = folder.Close()
				if o.OpenFolder == nil || o.OpenFolder(path) != nil {
					problem(w, 503, "无法打开工作目录")
					return
				}
			case "keys", "hide", "speech", "test-notification":
				if o.DesktopAction == nil || o.DesktopAction(input.Action) != nil {
					problem(w, 503, "暂时无法执行该操作，请检查系统设置")
					return
				}
			default:
				problem(w, 400, "未知的桌面操作")
				return
			}
			send(w, 200, map[string]bool{"ok": true})
		})
	}
	m.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) { problem(w, 404, "接口不存在或操作不受支持") })
	if assets != nil {
		files := http.FileServer(http.FS(assets))
		m.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			if r.URL.Path != "/" && strings.HasSuffix(r.URL.Path, "/") {
				http.NotFound(w, r)
				return
			}
			if strings.HasPrefix(r.URL.Path, "/assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			files.ServeHTTP(w, r)
		}))
	}
	return a, nil
}
func (a *API) hasKey() bool {
	return a.currentKey() != ""
}
func (a *API) Status() Status {
	s := Status{DeviceID: docKey([]byte(a.id)), Managed: a.keys.managed, Mode: a.opts.Mode, Version: Version, Key: "none", Hotkey: a.opts.Hotkey}
	if a.opts.Mode == "preview" && a.opts.Downloads != nil {
		_, err := fs.Stat(a.opts.Downloads, "XiaoJing-Windows-x64.zip")
		s.Downloads = err == nil
	}
	if a.Link != nil {
		s.Sync = a.Link.Info()
		if id := a.Link.state().ServerID; id != "" {
			s.PairedID = docKey([]byte(id))
		}
		if a.Link.state().HasKey {
			s.Key = "remote"
		}
	}
	if a.hasKey() {
		if a.opts.Mode == "desktop" {
			s.Key = "device"
		} else {
			s.Key = "server"
		}
	}
	return s
}

func (a *API) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Permissions-Policy", "camera=(), geolocation=(), microphone=(self)")
	policy := "default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'self' blob:"
	if a.opts.Mode != "preview" {
		policy += "; frame-ancestors 'none'"
		w.Header().Set("X-Frame-Options", "DENY")
	}
	w.Header().Set("Content-Security-Policy", policy)
	if a.opts.Host != "" && !strings.EqualFold(r.Host, a.opts.Host) {
		problem(w, 403, "地址无效")
		return
	}
	if r.URL.RawPath != "" && (strings.Contains(strings.ToLower(r.URL.RawPath), "%2f") || strings.Contains(strings.ToLower(r.URL.RawPath), "%5c")) {
		problem(w, 400, "地址格式无效")
		return
	}
	if r.URL.Path == "/healthz" {
		send(w, 200, map[string]any{"ok": true, "version": Version})
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/") {
		if r.URL.Path == "/api/bootstrap" && r.Method == http.MethodGet {
			send(w, 200, map[string]any{"mode": a.opts.Mode, "version": Version})
			return
		}
		if a.opts.Mode != "preview" {
			got := sha256.Sum256([]byte(r.Header.Get("Authorization")))
			want := sha256.Sum256([]byte("Bearer " + a.opts.Token))
			if subtle.ConstantTimeCompare(got[:], want[:]) != 1 {
				problem(w, 401, "请使用服务器配对令牌登录")
				return
			}
		}
		if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			problem(w, 403, "拒绝跨站请求")
			return
		}
		if r.Method == http.MethodPost {
			if ct := strings.Split(r.Header.Get("Content-Type"), ";")[0]; ct != "application/json" {
				problem(w, 415, "请使用 JSON 请求")
				return
			}
			if origin := r.Header.Get("Origin"); origin != "" && a.opts.Mode != "preview" {
				u, err := url.Parse(origin)
				if err != nil || !strings.EqualFold(u.Host, r.Host) {
					problem(w, 403, "请求来源与地址不符，请检查反向代理 Host 设置")
					return
				}
			}
		}
	}
	a.mux.ServeHTTP(w, r)
}

func send(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}
func problem(w http.ResponseWriter, status int, msg string) {
	send(w, status, map[string]string{"error": msg})
}
func read(w http.ResponseWriter, r *http.Request, limit int64, data any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if err := dec.Decode(data); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			problem(w, 413, "数据量过大，请缩短内容后再试")
		} else {
			problem(w, 400, "请求格式不正确")
		}
		return false
	}
	if dec.Decode(&struct{}{}) != io.EOF {
		problem(w, 400, "请求格式不正确")
		return false
	}
	return true
}

func (a *API) state(w http.ResponseWriter, r *http.Request) {
	a.store.observeZone(r.Header.Get("X-Xiaojing-Zone"))
	n, err := strconv.ParseUint(r.URL.Query().Get("after"), 10, 64)
	if err != nil {
		n = 0
	}
	delta, err := a.store.Changes(n)
	if err != nil {
		problem(w, 500, "暂时无法读取记录")
		return
	}
	// A pre-company tab can keep polling after its server is upgraded.
	// It cannot interpret scope and would otherwise flatten every assistant's
	// records into the original timeline. Preserve pagination while projecting.
	if r.Header.Get("X-Xiaojing-Protocol") != strconv.Itoa(Protocol) {
		out := delta.Items[:0]
		for _, item := range delta.Items {
			if item.Scope == "" {
				out = append(out, item)
			}
		}
		delta.Items = out
	}
	send(w, 200, map[string]any{"status": a.Status(), "delta": delta})
}

func (a *API) edit(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Edits []Edit `json:"edits"`
	}
	if !read(w, r, 12<<20, &input) {
		return
	}
	// New clients append a turn to the single timeline. Legacy records
	// are accepted for edits only, never as new named conversations.
	for _, e := range input.Edits {
		if (e.Kind == "chat" || e.Kind == "history") && e.Expected == "" {
			problem(w, 400, "小鲸只有一条持续对话，请刷新到当前版本")
			return
		}
	}
	done, err := a.store.Commit(input.Edits)
	if err != nil {
		if errors.Is(err, ErrStale) {
			problem(w, 409, err.Error())
		} else if errors.Is(err, ErrEdit) {
			problem(w, 400, err.Error())
		} else {
			problem(w, 400, "保存失败，请检查磁盘空间和单条记录是否超过 2 MB")
		}
		return
	}
	if a.Link != nil {
		a.Link.Kick()
	}
	send(w, 200, map[string]any{"items": done})
}

func (a *API) merge(w http.ResponseWriter, r *http.Request) {
	var input exchange
	if !read(w, r, 12<<20, &input) {
		return
	}
	if input.Protocol != Protocol || input.ServerID != a.id {
		problem(w, 409, "同步目标已更换")
		return
	}
	a.store.observeZone(r.Header.Get("X-Xiaojing-Zone"))
	rejected, err := a.store.Merge(input.Items)
	if err != nil {
		problem(w, 400, "同步数据无效")
		return
	}
	delta, err := a.store.Changes(input.After)
	if err != nil {
		problem(w, 500, "无法读取同步记录")
		return
	}
	send(w, 200, answer{Protocol: Protocol, ServerID: a.id, HasKey: a.hasKey(), Delta: delta, Rejected: rejected})
}
