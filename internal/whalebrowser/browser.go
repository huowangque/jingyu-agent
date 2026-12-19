package whalebrowser

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/chromedp/cdproto/fetch"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/chromedp"
)

type Link struct {
	ID   int    `json:"id"`
	Text string `json:"text"`
	URL  string `json:"url,omitempty"`
	Type string `json:"type"`
	X    int    `json:"x"`
	Y    int    `json:"y"`
	W    int    `json:"w"`
	H    int    `json:"h"`
}
type Search struct {
	Action string `json:"action"`
	Name   string `json:"name"`
}
type View struct {
	External []Link  `json:"external,omitempty"`
	Search   *Search `json:"search,omitempty"`
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	URL      string  `json:"url"`
	Text     string  `json:"text"`
	Links    []Link  `json:"links"`
	Image    []byte  `json:"image,omitempty"`
	Progress int     `json:"progress"`
	Back     bool    `json:"back"`
	Forward  bool    `json:"forward"`
	Error    string  `json:"error,omitempty"`
}
type Action struct {
	Tab      int    `json:"tab,omitempty"`
	Op       string `json:"op"`
	URL      string `json:"url,omitempty"`
	Index    int    `json:"index,omitempty"`
	Query    string `json:"query,omitempty"`
	Revision string `json:"revision,omitempty"`
}
type Session struct {
	mu        sync.Mutex
	ctx       context.Context
	cancel    func()
	gate      *guard
	view      View
	last      atomic.Pointer[View]
	screen    display
	pages     []string
	current   int
	stopTimer *time.Timer
}

var ErrLaunch = errors.New("浏览器未能启动。请确认本机已安装 Chromium、Chrome 或 Edge，且支持浏览器沙箱")
var ErrStale = errors.New("页面已更新，请重新读取当前页面")
var ErrClosed = errors.New("页面已关闭或已过期，请重新打开")

func EnginePath() string {
	candidates := []string{"chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "microsoft-edge"}
	if runtime.GOOS == "windows" {
		candidates = nil
		for _, key := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
			dir := os.Getenv(key)
			if dir == "" || !filepath.IsAbs(dir) {
				continue
			}
			candidates = append(candidates, filepath.Join(dir, "Microsoft", "Edge", "Application", "msedge.exe"), filepath.Join(dir, "Google", "Chrome", "Application", "chrome.exe"))
		}
	}
	for _, name := range candidates {
		if p, err := exec.LookPath(name); err == nil && filepath.IsAbs(p) {
			return p
		}
	}
	return ""
}
func Launch(parent context.Context, rt http.RoundTripper) (*Session, error) {
	path := EnginePath()
	if path == "" {
		return nil, ErrLaunch
	}
	// Never attach to an existing browser. A temporary profile and private
	// browser process belong to this session. Only the intercepted public GETs
	// served through guard reach the network, including page subresources.
	opts := []chromedp.ExecAllocatorOption{
		chromedp.NoFirstRun, chromedp.NoDefaultBrowserCheck, chromedp.Headless, chromedp.ExecPath(path),
		chromedp.Flag("no-sandbox", false), chromedp.Flag("disable-background-networking", true),
		chromedp.Flag("disable-extensions", true), chromedp.Flag("disable-sync", true),
		chromedp.Flag("disable-dev-shm-usage", true), chromedp.Flag("disable-gpu", true),
		chromedp.Flag("disable-features", "Translate,MediaRouter,WebRtcHideLocalIpsWithMdns,AutofillServerCommunication"),
		chromedp.Flag("force-webrtc-ip-handling-policy", "disable_non_proxied_udp"),
		chromedp.Flag("incognito", true), chromedp.Flag("proxy-bypass-list", "<-loopback>"),
		chromedp.ProxyServer("http://127.0.0.1:1"), chromedp.WindowSize(1152, 720),
		chromedp.StartTimeout(12 * time.Second),
	}
	root, cancelAlloc := chromedp.NewExecAllocator(parent, opts...)
	ctx, cancel := chromedp.NewContext(root, chromedp.WithErrorf(func(string, ...any) {}))
	s := &Session{ctx: ctx, gate: newGuard(rt), current: -1}
	s.cancel = sync.OnceFunc(func() { cancel(); cancelAlloc() })
	if err := chromedp.Listen(ctx, func(raw any) {
		if frame, ok := raw.(*page.EventScreencastFrame); ok {
			s.onFrame(frame)
			return
		}
		if ev, ok := raw.(*fetch.EventRequestPaused); ok {
			go s.gate.serve(ctx, ev)
		}
	}); err != nil {
		s.cancel()
		return nil, ErrLaunch
	}
	if _, err := chromedp.Call(ctx, fetch.Enable, fetch.EnableParams{}); err != nil {
		s.cancel()
		return nil, ErrLaunch
	}
	if err := chromedp.Do(ctx, chromedp.EmulateViewport(1152, 720)); err != nil {
		s.cancel()
		return nil, ErrLaunch
	}
	s.stopTimer = time.AfterFunc(20*time.Minute, s.cancel)
	return s, nil
}
func (s *Session) Close() {
	if s.stopTimer != nil {
		s.stopTimer.Stop()
	}
	s.cancel()
}
func (s *Session) Closed() bool { return s.ctx.Err() != nil }
func (s *Session) Snapshot() View {
	if v := s.last.Load(); v != nil {
		return *v
	}
	return View{}
}

const getControls = `const controls=()=>Array.from(document.querySelectorAll('a[href],button,[role="button"],summary')).filter(el=>{
 const r=el.getBoundingClientRect(),s=getComputedStyle(el);
 return r.width>3&&r.height>3&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth&&s.visibility!=='hidden'&&s.display!=='none'&&s.opacity!=='0'&&!el.disabled
}).slice(0,130);
const label=el=>(el.innerText||el.getAttribute('aria-label')||el.title||el.querySelector('img')?.alt||'').trim().replace(/\s+/g,' ').slice(0,105);`
const snapshot = `(()=>{` + getControls + `
 const lines=[],main=[],walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT)
 let current,n=0;
 while((current=walk.nextNode())&&n++<15000&&lines.length<240){
  const el=current.parentElement,v=current.textContent?.trim();
  if(!v||!el||/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|INPUT)$/.test(el.tagName))continue
  const r=el.getBoundingClientRect(),s=getComputedStyle(el);
  if(r.bottom<0||r.top>innerHeight||r.width===0||r.height===0||s.visibility==='hidden'||s.display==='none'||s.opacity==='0')continue;
  lines.push(v.slice(0,1500))
  if(el.closest('article,main,[role="main"],#article,#main-content')&&!el.closest('nav,aside,footer,[role="navigation"],[role="menu"],[aria-hidden="true"]'))main.push(v.slice(0,1500))
 }
 let search;
 for(const field of document.querySelectorAll('form input[type="search"],form[role="search"] input[name],form input[name="q"]')){
  const f=field.form,box=field.getBoundingClientRect();
  if(f&&f.method.toLowerCase()==='get'&&!field.disabled&&field.name&&box.width>0&&box.height>0&&!f.querySelector('input[type=password],input[type=file],input[type=email]')){
   search={action:f.action,name:field.name};break
  }
 }
 return {title:document.title.slice(0,200),url:location.href,search,
  text:(main.join(' ').length>=40?main:lines).join('\n').slice(0,12000),progress:Math.min(100,Math.round((scrollY+innerHeight)*100/Math.max(innerHeight,document.documentElement.scrollHeight))),
  links:controls().map((el,i)=>{const r=el.getBoundingClientRect();return {id:i+1,type:el.tagName==='A'?'link':'button',text:label(el),url:el.tagName==='A'?el.href:'',x:Math.round(r.left),y:Math.round(r.top),w:Math.round(r.width),h:Math.round(r.height)}})}
})()`

var safeButton = regexp.MustCompile(`(?i)^(展开|详情|查看详情|查看更多|更多|显示更多|下一页|上一页|下页|上页|加载更多|展开全文|显示全部|继续阅读|next|previous|read more|show more|load more|more|[>›»→〈〉<]|[0-9]{1,3})[ …>.›»→]*$`)
var danger = regexp.MustCompile(`(?i)发送|提交|发布|退出|登录|注册|删除|购买|订单|支付|下载|投票|订阅|收藏|点赞|关注|转账|授权|确认|拒绝|同意|退订|取消|注销|logout|sign.?out|register|pay(?:ment)?[/?]|unsubscribe|delete|remove|submit|sign.?in|checkout|purchase|download`)

var searchField = regexp.MustCompile(`(?i)^(q|query|s|search|keyword|text|wd|keywords|search_query)$`)
var searchPath = regexp.MustCompile(`(?i)(^/$|/(search|find|s|query|w/index\.php)(\.php|\.html|\.aspx)?/?$)`)
var privateSearch = regexp.MustCompile(`(?i)@|邮件|授权码|密码|口令|密钥|身份证|验证码|手机号|\d{7,}|https?://|[\x00-\x1f]`)

func searchTarget(current string, form *Search, query string) (string, error) {
	query = strings.TrimSpace(query)
	if form == nil || !searchField.MatchString(form.Name) || query == "" || utf8.RuneCountInString(query) > 100 || sensitiveURL.MatchString(query) || privateSearch.MatchString(query) {
		return "", errors.New("请使用简短的公开检索词，不能包含凭据或私人信息")
	}
	root, err := Parse(current)
	if err != nil {
		return "", ErrPublic
	}
	dest, err := Parse(form.Action)
	if err != nil || !sameSite(dest.Hostname(), root.Hostname()) || root.Scheme != dest.Scheme || !searchPath.MatchString(dest.Path) || danger.MatchString(dest.Path) {
		return "", ErrPublic
	}
	// Never replay arbitrary hidden form data. Only the visible public search
	// field is sent to a same-site read-only destination as a fresh GET.
	dest.RawQuery = url.Values{form.Name: []string{query}}.Encode()
	dest.Fragment = ""
	return dest.String(), nil
}
func validLink(current string, l Link) bool {
	if l.Text == "" || danger.MatchString(l.Text+" "+l.URL) || l.ID <= 0 || l.W <= 0 || l.H <= 0 {
		return false
	}
	if l.Type == "button" {
		return safeButton.MatchString(l.Text)
	}
	u, err := Parse(l.URL)
	if err != nil {
		return false
	}
	root, err := Parse(current)
	return err == nil && sameSite(root.Hostname(), u.Hostname())
}

// Wait for the new top-level document, not unrelated image/font downloads.
// A loader ID prevents a late event from a previous frame releasing a new page.
func navigate(parent context.Context, url string) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	events := make(chan *page.EventLifecycleEvent, 24)
	if err := chromedp.Listen(ctx, func(raw any) {
		if ev, ok := raw.(*page.EventLifecycleEvent); ok && (ev.Name == "DOMContentLoaded" || ev.Name == "load") {
			select {
			case events <- ev:
			default:
			}
		}
	}); err != nil {
		return err
	}
	dest, err := chromedp.Call(ctx, page.Navigate, page.NavigateParams{URL: url})
	if err != nil {
		return err
	}
	if dest.ErrorText != "" || dest.IsDownload {
		return ErrPublic
	}
	if dest.LoaderID == "" {
		return nil
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case ev := <-events:
			if ev.FrameID == dest.FrameID && ev.LoaderID == dest.LoaderID {
				return nil
			}
		}
	}
}

// Static sites pass synchronously. Hydrated sites wait for real content,
// with a finite bound for genuinely blank pages.
const readyText = `(()=>{const ready=()=>{const text=document.body?.innerText?.trim()||'';return text.length>0&&!/^(?:loading|加载中|正在加载|请稍等|请稍候|正在打开)(?:[\s…。.]*?)$/i.test(text)}
 if(ready())return true
 return new Promise(resolve=>{const end=()=>{observer.disconnect();clearTimeout(limit);resolve(true)},observer=new MutationObserver(()=>{if(ready())end()}),limit=setTimeout(end,1400);observer.observe(document.documentElement,{childList:true,characterData:true,subtree:true,attributes:true})})})()`

func (s *Session) inspect(ctx context.Context, capture bool) (View, error) {
	info, err := chromedp.Run(ctx, chromedp.Evaluate[View](snapshot))
	if err != nil {
		return View{}, errors.New("无法读取网页，请刷新后重试")
	}
	if _, err = Parse(info.URL); err != nil {
		return View{}, ErrPublic
	}
	if info.Search != nil {
		if _, e := searchTarget(info.URL, info.Search, "query"); e != nil {
			info.Search = nil
		}
	}
	// Offsite links can be opened by the human after a separate preview.
	// They are never exposed as autonomous click targets.
	info.Links = func() []Link {
		out := []Link{}
		for _, l := range info.Links {
			if validLink(info.URL, l) && len(out) < 70 {
				out = append(out, l)
			} else if l.Type == "link" && len(info.External) < 35 && validLink(l.URL, l) && !validLink(info.URL, l) {
				info.External = append(info.External, l)
			}
		}
		return out
	}()
	if capture {
		q := int64(76)
		result, err := chromedp.Call(ctx, page.CaptureScreenshot, page.CaptureScreenshotParams{Format: page.CaptureScreenshotFormatJpeg, Quality: &q})
		if err == nil {
			info.Image = result.Data
		}
	}
	var id [12]byte
	_, _ = rand.Read(id[:])
	info.ID = hex.EncodeToString(id[:])
	info.Back = s.current > 0
	info.Forward = s.current < len(s.pages)-1
	return info, nil
}

// Do produces a static JPEG for a human operation. Act is the worker path.
// A separate CDP surface feeds live viewers independently of the agent loop.
func (s *Session) Do(parent context.Context, a Action) (View, error) {
	return s.perform(parent, a, true)
}
func (s *Session) Act(parent context.Context, a Action) (View, error) {
	return s.perform(parent, a, false)
}
func (s *Session) perform(parent context.Context, a Action, capture bool) (View, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Closed() {
		return View{}, ErrClosed
	}
	s.stopTimer.Reset(20 * time.Minute)
	ctx, cancel := context.WithTimeout(s.ctx, 24*time.Second)
	defer cancel()
	halt := context.AfterFunc(parent, cancel)
	defer halt()
	if a.Revision != "" && a.Revision != s.view.ID && a.Op != "open" {
		return View{}, ErrStale
	}
	target := ""
	current := s.current
	switch a.Op {
	case "open":
		target = a.URL
	case "back":
		if s.current < 1 {
			return View{}, ErrStale
		}
		current--
		target = s.pages[current]
	case "forward":
		if s.current >= len(s.pages)-1 {
			return View{}, ErrStale
		}
		current++
		target = s.pages[current]
	case "refresh":
		target = s.view.URL
	case "read":
	case "down", "up":
		dist := 570
		if a.Op == "up" {
			dist = -570
		}
		if _, err := chromedp.Run(ctx, chromedp.Evaluate[bool](fmt.Sprintf("(()=>{scrollBy({left:0,top:%d,behavior:'instant'});return true})()", dist))); err != nil {
			return View{}, ErrClosed
		}
	case "search":
		if a.Revision == "" {
			return View{}, ErrStale
		}
		address, err := searchTarget(s.view.URL, s.view.Search, a.Query)
		if err != nil {
			return View{}, err
		}
		target = address
	case "find":
		query := strings.TrimSpace(a.Query)
		if query == "" || utf8.RuneCountInString(query) > 130 {
			return View{}, errors.New("请输入简短的页内查找词")
		}
		value, _ := json.Marshal(query)
		found, err := chromedp.Run(ctx, chromedp.Evaluate[bool]("window.find("+string(value)+",false,false,true,false,false,false)"))
		if err != nil || !found {
			return View{}, errors.New("当前页面没有找到相关文字")
		}
	case "click":
		var pick Link
		if a.Revision == "" {
			return View{}, ErrStale
		}
		for _, l := range s.view.Links {
			if l.ID == a.Index {
				pick = l
				break
			}
		}
		if !validLink(s.view.URL, pick) {
			return View{}, ErrStale
		}
		if pick.Type == "link" {
			target = pick.URL
		} else {
			// Only safe disclosure/pagination buttons are eligible, never a
			// submit button. Recheck the accessible name against the current DOM.
			arg, _ := json.Marshal(pick.Text)
			code := fmt.Sprintf(`(()=>{%s const el=controls()[%d];if(!el||el.closest('form')||label(el)!==%s)return false;
return new Promise(resolve=>{
 const end=()=>{observer.disconnect();clearTimeout(limit);resolve(true)};
 const observer=new MutationObserver(end),limit=setTimeout(end,650);
 observer.observe(document.body,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:['open','aria-expanded','hidden']});
 el.click();
})})()`, getControls, pick.ID-1, arg)
			ok, err := chromedp.Run(ctx, chromedp.Evaluate[bool](code, chromedp.EvalAwaitPromise))
			if err != nil || !ok {
				return View{}, ErrStale
			}

		}
	default:
		return View{}, errors.New("不支持这项浏览器操作")
	}
	if target != "" {
		u, err := Parse(target)
		if err != nil {
			return View{}, err
		}
		s.gate.begin(u.Hostname())
		if err = navigate(ctx, u.String()); err != nil {
			if reason := s.gate.reason(); reason != "" {
				return View{}, errors.New(reason)
			}
			return View{}, errors.New("网页未能打开，请检查地址或换一个页面")
		}
		if _, err = chromedp.Run(ctx, chromedp.Evaluate[bool](readyText, chromedp.EvalAwaitPromise)); err != nil {
			return View{}, errors.New("网页内容尚未就绪，请刷新后重试")
		}
		if reason := s.gate.reason(); reason != "" {
			return View{}, errors.New(reason)
		}
	} else if a.Op == "open" || s.current < 0 {
		return View{}, ErrPublic
	}
	info, err := s.inspect(ctx, capture)
	if err != nil {
		return View{}, err
	}
	if a.Op == "back" || a.Op == "forward" {
		s.current = current
	}
	if a.Op == "open" || (a.Op == "search" || a.Op == "click") && info.URL != s.view.URL {
		s.pages = append(s.pages[:s.current+1], info.URL)
		if len(s.pages) > 50 {
			s.pages = s.pages[len(s.pages)-50:]
		}
		s.current = len(s.pages) - 1
	}
	info.Back = s.current > 0
	info.Forward = s.current < len(s.pages)-1
	s.view = info
	s.last.Store(&info)
	return info, nil
}
