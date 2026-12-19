package whalebrowser

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/chromedp"
)

// The viewer is a detachable presentation surface. Chromium never needs to
// re-navigate or expose a debugging port when Windows/the web client appears.
// Its event reader only publishes the latest frame and never waits on I/O.
type display struct {
	change  sync.Mutex // serialize start/stop; the CDP event handler never takes it
	mu      sync.Mutex
	viewers map[chan Frame]struct{}
	latest  Frame
	painted chan struct{}
	active  atomic.Bool
}
type Frame struct {
	Image    []byte `json:"image"`
	Revision string `json:"revision,omitempty"`
	Title    string `json:"title,omitempty"`
	URL      string `json:"url,omitempty"`
	Progress int    `json:"progress,omitempty"`
}

func (s *Session) Visible() bool         { return s.screen.active.Load() }
func (s *Session) Done() <-chan struct{} { return s.ctx.Done() }

func (s *Session) onFrame(event *page.EventScreencastFrame) {
	d := &s.screen
	if d.active.Load() && len(event.Data) > 0 && len(event.Data) <= 2<<20 {
		frame := Frame{Image: event.Data}
		if p := s.last.Load(); p != nil {
			frame.Revision, frame.Title, frame.URL, frame.Progress = p.ID, p.Title, p.URL, p.Progress
		}
		d.mu.Lock()
		if len(d.viewers) > 0 {
			d.latest = frame
			for viewer := range d.viewers {
				// Slow links get a fresh frame rather than a backlog of old images.
				select {
				case <-viewer:
				default:
				}
				select {
				case viewer <- frame:
				default:
				}
			}
			if d.painted != nil {
				close(d.painted)
				d.painted = nil
			}
		}
		d.mu.Unlock()
	}
	// Credit is deliberately bounded even on animated pages. Waiting here
	// would deadlock chromedp, so only the ack is deferred, never navigation.
	id := event.SessionID
	time.AfterFunc(65*time.Millisecond, func() {
		if s.Closed() {
			return
		}
		ctx, cancel := context.WithTimeout(s.ctx, time.Second)
		defer cancel()
		_, _ = chromedp.Call(ctx, page.ScreencastFrameAck, page.ScreencastFrameAckParams{SessionID: id})
	})
}

func (s *Session) Watch() (<-chan Frame, func(), error) {
	d := &s.screen
	d.change.Lock()
	defer d.change.Unlock()
	if s.Closed() {
		return nil, nil, ErrClosed
	}
	d.mu.Lock()
	if len(d.viewers) >= 6 {
		d.mu.Unlock()
		return nil, nil, errors.New("同时查看此页面的设备过多")
	}
	ch := make(chan Frame, 1)
	first := len(d.viewers) == 0
	if first {
		d.viewers = make(map[chan Frame]struct{})
		d.active.Store(true)
	}
	d.viewers[ch] = struct{}{}
	if d.latest.Image != nil {
		ch <- d.latest
	}
	d.mu.Unlock()
	if first {
		ctx, cancel := context.WithTimeout(s.ctx, 3*time.Second)
		defer cancel()
		quality := int64(76)
		latest := true
		_, err := chromedp.Call(ctx, page.StartScreencast, page.StartScreencastParams{
			Format: page.StartScreencastFormatJpeg, Quality: &quality, MaxWidth: 1152, MaxHeight: 720, MaxFramesInFlight: 1, SendLastFrame: &latest,
		})
		if err != nil {
			s.unwatch(ch)
			return nil, nil, errors.New("实时画面暂时不可用")
		}
	}
	release := sync.OnceFunc(func() { d.change.Lock(); defer d.change.Unlock(); s.unwatch(ch) })
	return ch, release, nil
}
func (s *Session) unwatch(ch chan Frame) {
	d := &s.screen
	d.mu.Lock()
	delete(d.viewers, ch)
	stop := len(d.viewers) == 0
	if stop {
		d.active.Store(false)
		d.latest = Frame{}
		if d.painted != nil {
			close(d.painted)
			d.painted = nil
		}
	}
	d.mu.Unlock()
	if stop && !s.Closed() {
		ctx, cancel := context.WithTimeout(s.ctx, time.Second)
		defer cancel()
		_, _ = chromedp.Call(ctx, page.StopScreencast, cdp.Empty{})
	}
}

// In visible mode only, let the changed viewport reach the renderer before
// advancing to the next screen. There is no sleep per step in headless mode.
// A static page, a closed viewer or a lost frame cannot stall the worker.
func (s *Session) Present(ctx context.Context) {
	if !s.Visible() {
		return
	}
	d := &s.screen
	d.mu.Lock()
	if len(d.viewers) == 0 {
		d.mu.Unlock()
		return
	}
	if d.painted == nil {
		d.painted = make(chan struct{})
	}
	painted := d.painted
	d.mu.Unlock()
	select {
	case <-ctx.Done():
	case <-s.ctx.Done():
	case <-painted:
	case <-time.After(125 * time.Millisecond):
	}
}
