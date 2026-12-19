package assistant

import (
	"context"
	"time"
)

// The engine has one execution worker. Keep its current step separate from
// the durable job log: refreshing a caption must never save a half-run tool,
// advance a receipt, or count as reading a job. Only publish fixed step IDs.
type workActivity struct {
	id, scope, step string
	changed         chan struct{}
}

func (e *Engine) showStep(j *Job, step string) {
	e.setActivity(&workActivity{id: j.ID, scope: j.Scope, step: step, changed: make(chan struct{})})
}

func (e *Engine) setActivity(next *workActivity) {
	if prior := e.activity.Swap(next); prior != nil {
		close(prior.changed)
	}
}

// Long-poll only a step the client has already seen. No scheduler lock or
// database transaction is held while waiting. A short timeout also refreshes
// unrelated jobs on the same board and bounds the lifetime of a stale tab.
func (e *Engine) waitForStep(ctx context.Context, cmd Command) {
	step := e.activity.Load()
	if step == nil || step.id != cmd.ID || step.scope != cmd.Scope || step.step != cmd.WaitStep {
		return
	}
	select {
	case <-step.changed:
	case <-ctx.Done():
	case <-time.After(4 * time.Second):
	}
}

// A model request may take longer than the operation that preceded it. Tell
// the user what is now being examined without exposing prompts or reasoning.
func analysisStep(j *Job) string {
	if len(j.Plan) == 0 {
		return "plan"
	}
	if len(j.Events) == 0 {
		return "think"
	}
	switch j.Events[len(j.Events)-1].Tool {
	case "agenda":
		return "review_agenda"
	case "memory":
		return "review_memory"
	case "files":
		return "choose_files"
	case "read_file":
		return "review_files"
	case "search":
		return "review_sources"
	case "fetch", "browser":
		return "review_page"
	case "mail_list", "mail_read":
		return "review_mail"
	case "write_file", "verify", "connected_tool", "mail_draft":
		return "review_result"
	case "error":
		return "adjust"
	}
	return "think"
}
