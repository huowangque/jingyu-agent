// Package assistant contains the shared Windows and Linux application services.
package assistant

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	bolt "go.etcd.io/bbolt"
)

const (
	MaxRecord    = 2 << 20
	MaxBatch     = 1500
	MaxTransfers = 8 << 20
	Protocol     = 2
	Version      = "1.1.3"
)

var (
	entries  = []byte("records-v1")
	journal  = []byte("changes-v1")
	system   = []byte("local-v1")
	validID  = regexp.MustCompile("^[A-Za-z0-9_-]{1,90}$")
	ErrStale = errors.New("记录已在另一处修改，请刷新后重试")
	ErrEdit  = errors.New("记录格式不正确")
)

func Secret() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// Item is replicated as a unit. A deletion keeps the revision and discards all content.
type Item struct {
	Scope   string          `json:"scope,omitempty"`
	ID      string          `json:"id"`
	Kind    string          `json:"kind"`
	Data    json.RawMessage `json:"data"`
	At      int64           `json:"at"`
	Version string          `json:"version"`
}
type Edit struct {
	Scope    string          `json:"scope,omitempty"`
	ID       string          `json:"id"`
	Kind     string          `json:"kind"`
	Data     json.RawMessage `json:"data"`
	Expected string          `json:"expected"`
}
type Delta struct {
	Cursor uint64 `json:"cursor"`
	Items  []Item `json:"items"`
	More   bool   `json:"more,omitempty"`
	Reset  bool   `json:"reset,omitempty"`
}

type Store struct{ db *bolt.DB }

func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	db, err := bolt.Open(filepath.Join(dir, "xiaojing.db"), 0600, &bolt.Options{Timeout: time.Second})
	if err != nil {
		return nil, err
	}
	if err = db.Update(func(tx *bolt.Tx) error {
		for _, bucket := range [][]byte{entries, journal, system} {
			if _, err := tx.CreateBucketIfNotExists(bucket); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}
func (s *Store) Close() error { return s.db.Close() }
func (s *Store) Local(name string) []byte {
	var data []byte
	_ = s.db.View(func(tx *bolt.Tx) error { data = bytes.Clone(tx.Bucket(system).Get([]byte(name))); return nil })
	return data
}
func (s *Store) SaveLocal(name string, data []byte) error {
	return s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(system)
		if len(data) == 0 {
			return b.Delete([]byte(name))
		}
		return b.Put([]byte(name), data)
	})
}

func validItem(r Item) bool {
	if !validID.MatchString(r.ID) || len(r.Data) > MaxRecord || !json.Valid(r.Data) {
		return false
	}
	if !validScope(r) {
		return false
	}
	switch r.Kind {
	case "profile", "turn", "chat", "history", "task", "memory", "favorite", "document", "common", "group", "round":
	default:
		return false
	}
	if string(r.Data) == "null" {
		return true
	}
	var obj map[string]json.RawMessage
	if json.Unmarshal(r.Data, &obj) != nil || obj == nil {
		return false
	}
	switch r.Kind {
	case "turn":
		var messages []struct {
			ID     string
			Role   string
			Notice *nudge
		}
		if !strings.HasPrefix(r.ID, "turn_") || json.Unmarshal(obj["messages"], &messages) != nil || len(messages) < 1 || len(messages) > 2 || !validID.MatchString(messages[0].ID) {
			return false
		}
		if strings.HasPrefix(r.ID, "turn_notice_") {
			m := messages[0]
			if len(messages) != 1 || m.Role != "assistant" || m.Notice == nil || r.ID != "turn_"+m.ID {
				return false
			}
			switch m.Notice.Topic {
			case "result", "collision", "soon", "morning", "follow":
				return true
			default:
				return false
			}
		}
		if messages[0].Role != "user" || messages[0].Notice != nil {
			return false
		}
		if len(messages) == 2 && (messages[1].Notice != nil || messages[1].Role != "assistant" || !validID.MatchString(messages[1].ID) || messages[0].ID == messages[1].ID) {
			return false
		}
	case "chat", "history":
		var msgs []json.RawMessage
		if json.Unmarshal(obj["messages"], &msgs) != nil || msgs == nil {
			return false
		}
	case "task", "favorite", "memory", "document":
		var title string
		if json.Unmarshal(obj["text"], &title) != nil || len(title) == 0 {
			return false
		}
	}
	return true
}

type row struct {
	Item
	Seq uint64 `json:"seq"`
}

func lookup(tx *bolt.Tx, id string) (row, error) {
	var old row
	payload := tx.Bucket(entries).Get([]byte(id))
	if payload == nil {
		return old, nil
	}
	err := json.Unmarshal(payload, &old)
	return old, err
}
func u64(n uint64) []byte { var b [8]byte; binary.BigEndian.PutUint64(b[:], n); return b[:] }

// Only the latest sequence per record is retained. The journal never contains
// message text or old versions of deleted content.
func write(tx *bolt.Tx, old row, next Item) error {
	if old.Kind != "" && (old.Kind != next.Kind || old.Scope != next.Scope) {
		return ErrEdit
	}
	b := tx.Bucket(journal)
	if old.Seq != 0 {
		if err := b.Delete(u64(old.Seq)); err != nil {
			return err
		}
	}
	seq, err := b.NextSequence()
	if err != nil {
		return err
	}
	data, err := json.Marshal(row{Item: next, Seq: seq})
	if err != nil {
		return err
	}
	if err = tx.Bucket(entries).Put([]byte(next.ID), data); err != nil {
		return err
	}
	return b.Put(u64(seq), []byte(next.ID))
}

func (s *Store) Commit(edits []Edit) ([]Item, error) {
	return s.commitWith(edits, nil)
}

// A user's decision and the approved edits must survive a restart together.
func (s *Store) commitWith(edits []Edit, after func(*bolt.Tx) error) ([]Item, error) {
	if len(edits) < 1 || len(edits) > MaxBatch {
		return nil, ErrEdit
	}
	done := make([]Item, 0, len(edits))
	err := s.db.Update(func(tx *bolt.Tx) error {
		for _, edit := range edits {
			old, err := lookup(tx, edit.ID)
			if err != nil {
				return err
			}
			if old.Version != edit.Expected {
				return ErrStale
			}
			if old.Kind != "" && (old.Kind != edit.Kind || old.Scope != edit.Scope) {
				return ErrEdit
			}
			it := Item{Scope: edit.Scope, ID: edit.ID, Kind: edit.Kind, Data: edit.Data, At: max(time.Now().UnixMilli(), old.At+1), Version: Secret()}
			if len(it.Data) > MaxRecord {
				return fmt.Errorf("单条记录不能超过 2 MB，请缩短内容或分批添加附件")
			}
			if !validItem(it) {
				return ErrEdit
			}
			if err = write(tx, old, it); err != nil {
				return err
			}
			done = append(done, it)
		}
		if after != nil {
			return after(tx)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return done, nil
}

func (s *Store) Changes(after uint64) (Delta, error) {
	d := Delta{Cursor: after, Items: []Item{}}
	err := s.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(journal)
		if after > b.Sequence() {
			after = 0
			d.Cursor = 0
			d.Reset = true
		}
		c := b.Cursor()
		size := 0
		for k, v := c.Seek(u64(after + 1)); k != nil; k, v = c.Next() {
			r, err := lookup(tx, string(v))
			if err != nil {
				return err
			}
			if len(d.Items) >= MaxBatch || size+len(r.Data)+512 > MaxTransfers {
				d.More = true
				break
			}
			d.Cursor = binary.BigEndian.Uint64(k)
			d.Items = append(d.Items, r.Item)
			size += len(r.Data) + 512
		}
		return nil
	})
	return d, err
}

// Merge is idempotent. Last edit wins for a single item, including deletions.
// A stable version tie-break also converges for simultaneous offline edits.
func (s *Store) Merge(items []Item) ([]Item, error) {
	if len(items) > MaxBatch {
		return nil, ErrEdit
	}
	losing := []Item{}
	if len(items) == 0 {
		return losing, nil
	}
	err := s.db.Update(func(tx *bolt.Tx) error {
		for _, it := range items {
			if !validItem(it) || !validID.MatchString(it.Version) || len(it.Version) < 16 || it.At < 1 || it.At > time.Now().Add(24*time.Hour).UnixMilli() {
				return ErrEdit
			}
			old, err := lookup(tx, it.ID)
			if err != nil {
				return err
			}
			if old.Version == it.Version {
				continue
			}
			if old.Kind != "" && (old.Kind != it.Kind || old.Scope != it.Scope) {
				return ErrEdit
			}
			if it.At < old.At || it.At == old.At && it.Version < old.Version {
				losing = append(losing, old.Item)
				continue
			}
			if err = write(tx, old, it); err != nil {
				return err
			}
		}
		return nil
	})
	return losing, err
}

type Reminder struct {
	ID, Text, Date, Time string
	Owner                string `json:"-"`
	Done                 bool
}

func (s *Store) Reminders() []Reminder {
	results := []Reminder{}
	_ = s.db.View(func(tx *bolt.Tx) error {
		c := tx.Bucket(entries).Cursor()
		owners := map[string]string{"": "小鲸", sharedSpace: "团队共享"}
		for k, v := c.Seek([]byte("profile")); bytes.HasPrefix(k, []byte("profile")); k, v = c.Next() {
			var r row
			var p identity
			if json.Unmarshal(v, &r) == nil && r.Kind == "profile" && member(r.Scope) && json.Unmarshal(r.Data, &p) == nil && !p.Archived && p.Name != "" {
				owners[r.Scope] = p.Name
			}
		}
		for k, v := c.Seek([]byte("task_")); bytes.HasPrefix(k, []byte("task_")); k, v = c.Next() {
			var r row
			if json.Unmarshal(v, &r) != nil || r.Kind != "task" || owners[r.Scope] == "" {
				continue
			}
			var task Reminder
			if json.Unmarshal(r.Data, &task) == nil && !task.Done && task.Time != "" && task.Date != "" {
				task.ID = r.ID
				task.Owner = owners[r.Scope]
				results = append(results, task)
			}
		}
		return nil
	})
	sort.Slice(results, func(i, j int) bool { return results[i].Date+results[i].Time < results[j].Date+results[j].Time })
	return results
}
