package assistant

import (
	"bytes"
	"encoding/json"
	"errors"
	"time"

	bolt "go.etcd.io/bbolt"
)

// The only provider metadata that enters the meter. Never record a key,
// a prompt, a URL, a message, or any model-generated text here.
type tokenUsage struct {
	Input   int64 `json:"prompt_tokens"`
	Output  int64 `json:"completion_tokens"`
	Total   int64 `json:"total_tokens"`
	Hits    int64 `json:"prompt_cache_hit_tokens"`
	Details struct {
		Cached int64 `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
	Completion struct {
		Reasoning int64 `json:"reasoning_tokens"`
	} `json:"completion_tokens_details"`
}

type usage struct {
	Chat      int64 `json:"chat"`
	Agent     int64 `json:"agent"`
	Search    int64 `json:"search"`
	Fetch     int64 `json:"fetch"`
	Builtin   int64 `json:"builtin"`
	Measured  int64 `json:"measured"`
	Input     int64 `json:"input"`
	Output    int64 `json:"output"`
	Reasoning int64 `json:"reasoning"`
	Cached    int64 `json:"cached"`
	Flash     int64 `json:"flash"`
	Pro       int64 `json:"pro"`
}

func (v usage) add(x usage) usage {
	v.Chat += x.Chat
	v.Agent += x.Agent
	v.Search += x.Search
	v.Fetch += x.Fetch
	v.Builtin += x.Builtin
	v.Measured += x.Measured
	v.Input += x.Input
	v.Output += x.Output
	v.Reasoning += x.Reasoning
	v.Cached += x.Cached
	v.Flash += x.Flash
	v.Pro += x.Pro
	return v
}
func measure(model string, t *tokenUsage, chat bool) usage {
	var v usage
	if chat {
		v.Chat = 1
	} else {
		v.Agent = 1
	}
	// A cancelled request may never receive a usage block. Count the
	// request once, without estimating or double-counting reasoning tokens.
	if t == nil || t.Input < 0 || t.Output < 0 || t.Input > 100_000_000 || t.Output > 100_000_000 || t.Input+t.Output == 0 {
		return v
	}
	v.Measured = 1
	v.Input = t.Input
	v.Output = t.Output
	v.Cached = min(t.Input, max(0, t.Hits, t.Details.Cached))
	v.Reasoning = min(t.Output, max(0, t.Completion.Reasoning))
	if model == "deepseek-v4-pro" {
		v.Pro = t.Input + t.Output
	} else {
		v.Flash = t.Input + t.Output
	}
	return v
}

const meterPrefix = "meter/time/"
const meterLifetime = "meter/total"
const meterFormat = "200601021504"

func recordUsage(b *bolt.Bucket, at time.Time, delta usage) error {
	// UTC buckets support local calendar boundaries, including UTC+05:45.
	at = at.UTC().Truncate(15 * time.Minute)
	for _, name := range []string{meterLifetime, meterPrefix + at.Format(meterFormat)} {
		var v usage
		key := []byte(name)
		if data := b.Get(key); data != nil {
			if err := json.Unmarshal(data, &v); err != nil {
				return err
			}
		}
		if err := b.Put(key, jsonify(v.add(delta))); err != nil {
			return err
		}
	}
	prefix := []byte(meterPrefix)
	cutoff := []byte(meterPrefix + at.AddDate(0, 0, -35).Format(meterFormat))
	c := b.Cursor()
	for k, _ := c.Seek(prefix); bytes.HasPrefix(k, prefix) && bytes.Compare(k, cutoff) < 0; k, _ = c.Seek(prefix) {
		if err := c.Delete(); err != nil {
			return err
		}
	}
	return nil
}
func (s *Store) count(v usage) error {
	return s.db.Update(func(tx *bolt.Tx) error { return recordUsage(tx.Bucket(system), time.Now(), v) })
}

type usageReport struct {
	Days     map[string]usage `json:"days"`
	Lifetime usage            `json:"lifetime"`
	Today    string           `json:"today"`
}

func (s *Store) usageReport(zone string, now time.Time) (usageReport, error) {
	var report usageReport
	if zone == "" || len(zone) > 80 || zone == "Local" {
		return report, errors.New("请检查时区")
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return report, errors.New("不支持这个时区")
	}
	now = now.In(loc)
	report.Today = now.Format(time.DateOnly)
	report.Days = map[string]usage{}
	from := now.AddDate(0, 0, -30).Format(time.DateOnly)
	err = s.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(system)
		if data := b.Get([]byte(meterLifetime)); data != nil {
			if err := json.Unmarshal(data, &report.Lifetime); err != nil {
				return err
			}
		}
		c := b.Cursor()
		prefix := []byte(meterPrefix)
		for k, val := c.Seek(prefix); bytes.HasPrefix(k, prefix); k, val = c.Next() {
			at, err := time.Parse(meterFormat, string(k[len(prefix):]))
			if err != nil {
				return err
			}
			day := at.In(loc).Format(time.DateOnly)
			if day < from || day > report.Today {
				continue
			}
			var v usage
			if err = json.Unmarshal(val, &v); err != nil {
				return err
			}
			report.Days[day] = report.Days[day].add(v)
		}
		return nil
	})
	return report, err
}
