package assistant

import (
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

// The empty scope is the original assistant. This retains old databases
// without migration. Model inputs are projected for one assistant at a
// time. Only explicitly shared records participate in multiple projections.
const sharedSpace = "shared"

var memberID = regexp.MustCompile(`^a_[a-f0-9]{24}$`)
var roomID = regexp.MustCompile(`^group_[a-f0-9]{24}$`)
var messageID = regexp.MustCompile(`^round_[a-f0-9]{24}$`)

func member(scope string) bool { return scope == "" || memberID.MatchString(scope) }
func profileKey(scope string) string {
	if scope == "" {
		return "profile"
	}
	return "profile_" + scope
}

type identity struct {
	Name     string `json:"name"`
	Role     string `json:"role"`
	Avatar   string `json:"avatar"`
	Model    string `json:"model"`
	Effort   string `json:"effort"`
	Soul     string `json:"soul"`
	Memory   *bool  `json:"memory"`
	Archived bool   `json:"archived"`
}
type commonProfile struct {
	Name    string `json:"name"`
	Soul    string `json:"soul"`
	Enabled bool   `json:"enabled"`
}
type discussionGroup struct {
	Name     string   `json:"name"`
	Members  []string `json:"members"`
	Guide    string   `json:"guide"`
	Depth    int      `json:"depth"`
	Archived bool     `json:"archived"`
}

func (g discussionGroup) valid() bool {
	if len(g.Members) < 2 || len(g.Members) > 8 || g.Depth < 1 || g.Depth > 3 || !shortName(g.Name) || utf8.RuneCountInString(g.Guide) > 800 {
		return false
	}
	seen := map[string]bool{}
	for _, id := range g.Members {
		if !member(id) || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}
func shortName(name string) bool {
	return strings.TrimSpace(name) != "" && utf8.RuneCountInString(name) <= 30 && !strings.ContainsAny(name, "\n\r\x00\t")
}
func validScope(r Item) bool {
	empty := string(r.Data) == "null"
	switch r.Kind {
	case "group":
		var g discussionGroup
		return roomID.MatchString(r.ID) && r.Scope == r.ID && (empty || json.Unmarshal(r.Data, &g) == nil && g.valid())
	case "round":
		return roomID.MatchString(r.Scope) && messageID.MatchString(r.ID) && (empty || validRound(r.Data))
	case "common":
		var shared commonProfile
		return r.Scope == sharedSpace && r.ID == "common" && (empty || json.Unmarshal(r.Data, &shared) == nil && utf8.RuneCountInString(shared.Soul) <= 3000 && (shared.Name == "" || shortName(shared.Name)))
	case "profile":
		var p identity
		return member(r.Scope) && r.ID == profileKey(r.Scope) && (empty || json.Unmarshal(r.Data, &p) == nil &&
			(r.Scope == "" && p.Name == "" || shortName(p.Name)) && utf8.RuneCountInString(p.Role) <= 160 &&
			utf8.RuneCountInString(p.Soul) <= 3000 && len(p.Avatar) <= 48 && !(r.Scope == "" && p.Archived))
	case "chat", "history":
		return r.Scope == ""
	case "memory", "task", "document":
		return member(r.Scope) || r.Scope == sharedSpace
	default:
		return member(r.Scope) && !strings.HasPrefix(r.ID, "profile_") && r.ID != "profile" && r.ID != "common"
	}
}
func visibleTo(r Item, scope string) bool {
	return r.Scope == scope || r.Kind == "memory" && r.Scope == sharedSpace
}
func (e *Engine) scopedData(id string) (row, error) {
	var rec row
	err := e.store.db.View(func(tx *bolt.Tx) error { var err error; rec, err = lookup(tx, id); return err })
	return rec, err
}
func (e *Engine) identity(scope string) (identity, error) {
	var who identity
	if !member(scope) {
		return who, ErrEdit
	}
	r, err := e.scopedData(profileKey(scope))
	if err != nil {
		return who, err
	}
	if scope == "" {
		who.Name = "小鲸"
		who.Avatar = "whale"
		who.Model = "deepseek-flash"
		who.Effort = "high"
	}
	if r.Kind != "" && string(r.Data) != "null" {
		if r.Scope != scope || r.Kind != "profile" || json.Unmarshal(r.Data, &who) != nil {
			return who, ErrEdit
		}
	} else if scope != "" {
		return who, ErrEdit
	}
	if who.Name == "" && scope == "" {
		who.Name = "小鲸"
	}
	return who, nil
}
func (e *Engine) commonSettings() commonProfile {
	r, err := e.scopedData("common")
	var s commonProfile
	if err == nil && (r.Kind == "" || string(r.Data) == "null") {
		return commonProfile{Enabled: true, Soul: "先核实事实，表达清楚。主动推进能独立完成的工作，对外承诺和涉及费用的决定先让我确认。"}
	}
	if err == nil && r.Scope == sharedSpace && json.Unmarshal(r.Data, &s) == nil {
		return s
	}
	return commonProfile{}
}
func (e *Engine) sharedSoul() string {
	if s := e.commonSettings(); s.Enabled {
		return s.Soul
	}
	return ""
}
func (e *Engine) memberScopes() []string {
	out := []string{""}
	_ = e.store.db.View(func(tx *bolt.Tx) error {
		c := tx.Bucket(entries).Cursor()
		for k, v := c.Seek([]byte("profile_a_")); strings.HasPrefix(string(k), "profile_a_"); k, v = c.Next() {
			var r row
			var p identity
			if json.Unmarshal(v, &r) == nil && r.Kind == "profile" && memberID.MatchString(r.Scope) && json.Unmarshal(r.Data, &p) == nil && !p.Archived && p.Name != "" {
				out = append(out, r.Scope)
			}
		}
		return nil
	})
	return out
}
func (board Board) forMember(scope string) Board {
	b := board
	b.Jobs = []Summary{}
	b.Routines = []Routine{}
	for _, j := range board.Jobs {
		if j.Scope == scope {
			b.Jobs = append(b.Jobs, j)
		}
	}
	for _, r := range board.Routines {
		if r.Work.Scope == scope {
			b.Routines = append(b.Routines, r)
		}
	}
	return b
}
