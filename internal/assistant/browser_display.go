package assistant

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

// Live image traffic is kept out of the job history, sync, model context
// and ordinary progress polling. Viewing never changes control ownership.
func (b *Browsers) live(w http.ResponseWriter, r *http.Request, cmd Command) {
	id := cmd.ID
	if cmd.Panel != nil {
		if id != "" || *cmd.Panel < 0 || *cmd.Panel >= len(b.panel) {
			problem(w, 400, "标签页无效")
			return
		}
		id = panelKey(cmd.Scope, *cmd.Panel)
	} else if !strings.HasPrefix(id, "job_") || !validID.MatchString(id) {
		problem(w, 400, "任务无效")
		return
	}
	s, err := b.get(id, false)
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Context().Err() != nil {
		return
	}
	frames, release, err := s.Watch()
	if err != nil {
		problem(w, 409, err.Error())
		return
	}
	defer release()
	f, ok := w.(http.Flusher)
	if !ok {
		problem(w, 500, "当前服务无法传输实时画面")
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	enc := json.NewEncoder(w)
	if enc.Encode(mapping{"connected": true}) != nil {
		return
	}
	f.Flush()
	// Renew periodically even if an intermediary fails to report client loss.
	end := time.NewTimer(25 * time.Second)
	defer end.Stop()
	ping := time.NewTicker(2 * time.Second)
	defer ping.Stop()
	for {
		var data any
		select {
		case <-r.Context().Done():
			return
		case <-s.Done():
			return
		case <-end.C:
			return
		case <-ping.C:
			data = mapping{"alive": true}
		case frame := <-frames:
			data = frame
		}
		b.mu.Lock()
		owner := b.sessions[id]
		b.mu.Unlock()
		if owner != s {
			return
		}
		if enc.Encode(data) != nil {
			return
		}
		f.Flush()
	}
}

// The paired Windows client relays only this authenticated response stream.
// Frames are never buffered into a full response or forwarded to other peers.
func relayFrames(w http.ResponseWriter, res *http.Response) {
	if res.StatusCode == http.StatusNoContent {
		w.WriteHeader(res.StatusCode)
		return
	}
	f, ok := w.(http.Flusher)
	if !ok || res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "application/x-ndjson") {
		problem(w, 502, "请更新云端的浏览器服务")
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	src := io.LimitReader(res.Body, 72<<20)
	buf := make([]byte, 64<<10)
	for {
		n, err := src.Read(buf)
		if n != 0 {
			if _, writeErr := w.Write(buf[:n]); writeErr != nil {
				return
			}
			f.Flush()
		}
		if err != nil {
			return
		}
	}
}
