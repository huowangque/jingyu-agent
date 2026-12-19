package assistant

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"xiaojing/internal/domestic"
)

// Never let feed titles turn into active markdown, directives or destinations.
// Outbound URLs are constructed and checked by the source-specific adapter.
var escapePublic = strings.NewReplacer("\\", "\\\\", "[", "\\[", "]", "\\]", "(", "\\(", ")", "\\)", "*", "\\*", "_", "\\_", "#", "\\#", "<", "&lt;", ">", "&gt;", "`", "\\`", "|", "\\|", "~", "\\~")

func displayText(s string) string { return escapePublic.Replace(s) }

func (e *Engine) domesticReport(ctx context.Context, j *Job) error {
	q := j.Work.Domestic
	if q == nil {
		return ErrEdit
	}
	j.Plan = []string{"核对查询条件", "准备查询结果和来源", "交付可保存的报告"}
	if q.UsesNetwork() {
		j.Plan[1] = "读取公开来源，核对格式和日期"
	}
	j.add("plan", "正在核对查询", j.Plan[1])
	if err := e.save(j); err != nil {
		return err
	}
	e.showStep(j, "domestic")
	report, err := domestic.Run(ctx, e.api.publicClient, time.Now(), *q)
	if err != nil {
		return err
	}
	e.showStep(j, "review_result")
	var body strings.Builder
	fmt.Fprintf(&body, "# %s\n\n%s\n\n", displayText(report.Title), displayText(report.Summary))
	for _, section := range report.Sections {
		title := displayText(section.Name)
		fmt.Fprintf(&body, "## %s\n\n", title)
		if section.Link != "" {
			j.Sources = append(j.Sources, Source{Title: section.Name, URL: section.Link})
			fmt.Fprintf(&body, "[打开%s](%s)\n\n", title, section.Link)
		}
		for _, item := range section.Items {
			label := displayText(item.Title)
			if item.Link != "" {
				label = "[" + label + "](" + item.Link + ")"
			}
			if item.Detail != "" {
				label += " · " + displayText(item.Detail)
			}
			fmt.Fprintf(&body, "- %s\n", label)
		}
		if section.Note != "" {
			fmt.Fprintf(&body, "\n%s\n\n", displayText(section.Note))
		}
		j.add("domestic", section.Name, fmt.Sprintf("核对 %d 条", len(section.Items)))
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err := j.file(report.Title, "markdown", body.String()); err != nil {
		return err
	}
	j.Excerpt = displayText(report.Summary)
	// Include at most three user-clickable actions in the single thread.
	for _, part := range report.Sections {
		if len(j.Links) >= 3 {
			break
		}
		switch q.Kind {
		case "route", "place", "rail", "video":
			for _, item := range part.Items {
				if item.Link != "" && len(j.Links) < 3 {
					j.Links = append(j.Links, Source{Title: shorten(item.Title, 24), URL: item.Link})
				}
			}
		case "weather":
			j.Links = append(j.Links, Source{Title: "查看预报来源", URL: part.Link})
		}
	}
	j.finish(body.String())
	return nil
}

func domesticPermissions(w *Work) error {
	q := w.Domestic
	if q == nil {
		return ErrEdit
	}
	if err := q.Validate(); err != nil {
		return err
	}
	g := w.Access
	if g.Browser || g.Memory || g.Folder || g.Library || g.Mail || len(w.Files) != 0 || !w.Builtin || g.Web != q.UsesNetwork() ||
		g.Agenda != w.Follow || w.Follow && !w.Auto {
		return errors.New("请核对国内服务的来源和跟进权限")
	}
	if w.Follow && w.ReadOnly {
		return ErrEdit
	}
	return nil
}
