package assistant

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// A deliberately selected workspace can be read for this run only.
// No standing access is created and its private mind is never included.
func (w Work) source() string {
	if w.ReadSpace != nil {
		return *w.ReadSpace
	}
	return w.Scope
}
func (w Work) checkSpace() error {
	if w.ReadSpace == nil {
		return nil
	}
	if !member(w.source()) && w.source() != sharedSpace || !w.ReadOnly || w.InChat || w.Archive || w.Follow || w.Auto ||
		w.Access.Mail || w.Access.Browser || w.Access.Web || w.Access.Memory || len(w.Files) > 0 {
		return ErrEdit
	}
	switch w.Mode {
	case "digest":
		if !w.Access.Library && !w.Access.Folder || w.Access.Agenda {
			return ErrEdit
		}
	case "brief":
		if !w.Access.Agenda || w.Access.Library || w.Access.Folder {
			return ErrEdit
		}
	default:
		return ErrEdit
	}
	return nil
}
func (e *Engine) ensureReader(w Work) error {
	if w.ReadSpace == nil || w.source() == sharedSpace {
		return nil
	}
	p, err := e.identity(w.source())
	if err != nil || p.Archived {
		return errors.New("该工作空间已归档或不存在，请重新选择")
	}
	return nil
}

// Recheck live settings at execution, tool and approval boundaries. A routine
// may have been scheduled before an assistant was archived or lost access.
// Stop a resumed job if its saved observations already include memory data.
func (e *Engine) refreshAccess(j *Job) error {
	owner, err := e.identity(j.Work.Scope)
	if err != nil || owner.Archived {
		return errors.New("助理已归档或不存在，任务已停止")
	}
	if err = e.ensureReader(j.Work); err != nil {
		return err
	}
	if j.Work.Access.Memory && owner.Memory != nil && !*owner.Memory {
		for _, entry := range j.Observations {
			if strings.HasPrefix(entry, "memory · ") {
				return errors.New("记忆权限已关闭，请重新发起任务")
			}
		}
		j.Work.Access.Memory = false
	}
	return nil
}

// Existing Windows users keep the original top level. Every other space
// is an opaque, validated subdirectory; ordinary folder tools never recurse.
func (e *Engine) workFolder(scope string) (*os.Root, error) {
	if !member(scope) && scope != sharedSpace {
		return nil, ErrEdit
	}
	if e.api.opts.FilesRoot == "" {
		return nil, errors.New("仅 Windows 本机可以访问专用工作文件夹")
	}
	root, err := os.OpenRoot(e.api.opts.FilesRoot)
	if err != nil {
		return nil, errors.New("请先打开本机工作文件夹")
	}
	if scope == "" {
		return root, nil
	}
	defer root.Close()
	name := ".xj-" + scope
	if err = root.Mkdir(name, 0700); err != nil && !os.IsExist(err) {
		return nil, errors.New("未能创建助理工作目录")
	}
	st, err := root.Lstat(name)
	if err != nil || !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("工作目录不安全")
	}
	child, err := root.OpenRoot(name)
	if err != nil {
		return nil, errors.New("未能打开助理工作目录")
	}
	return child, nil
}
func (e *Engine) addFolderFiles(j *Job, files []InputFile) ([]InputFile, error) {
	if !j.Work.Access.Folder || j.Work.Mode != "digest" {
		return files, nil
	}
	list, err := e.listFilesFor(j.Work.source())
	if err != nil {
		return nil, err
	}
	count := 0
	for _, f := range list {
		switch strings.ToLower(filepath.Ext(f.Text)) {
		case ".md", ".txt", ".csv", ".tsv":
		default:
			continue
		}
		if len(files) >= 8 || count >= 5 {
			break
		}
		body, err := e.readFileFor(j.Work.source(), f.Text)
		if err != nil || strings.TrimSpace(body) == "" {
			continue
		}
		files = append(files, InputFile{Name: f.Text, Content: body})
		count++
	}
	if count == 0 && len(files) == 0 && !j.Work.Access.Library {
		return nil, errors.New("当前工作目录里没有可读取的 TXT、Markdown、CSV 或 TSV 文件")
	}
	return files, nil
}
