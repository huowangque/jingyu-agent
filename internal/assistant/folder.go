package assistant

import (
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

func category(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".docx", ".pdf", ".txt", ".md", ".rtf", ".doc", ".odt":
		return "文档"
	case ".xlsx", ".xls", ".csv", ".tsv", ".ods":
		return "表格"
	case ".pptx", ".ppt", ".odp":
		return "演示"
	case ".png", ".jpg", ".jpeg", ".webp", ".heic", ".gif", ".bmp":
		return "图片"
	case ".mp3", ".wav", ".aac", ".m4a", ".mp4", ".mov", ".mkv", ".webm":
		return "音视频"
	case ".zip", ".rar", ".7z", ".tar", ".gz":
		return "压缩包"
	}
	return ""
}
func safeBase(name string) bool {
	return filepath.IsLocal(name) && filepath.Base(name) == name && !strings.ContainsAny(name, "\\/:*?<>|\"") && !strings.HasPrefix(name, ".") && !strings.HasPrefix(name, "~") && !sensitive.MatchString(name) && name != "" && strings.TrimSpace(name) == name
}
func (e *Engine) listFilesFor(scope string) ([]Change, error) {
	root, err := e.workFolder(scope)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return nil, errors.New("不能读取工作文件夹")
	}
	defer dir.Close()
	files, err := dir.ReadDir(2000)
	if err != nil && err != io.EOF {
		return nil, errors.New("不能列出文件")
	}
	list := []Change{}
	for _, f := range files {
		if len(list) >= 100 {
			break
		}
		if !safeBase(f.Name()) || category(f.Name()) == "" || !f.Type().IsRegular() {
			continue
		}
		st, err := f.Info()
		if err != nil || !st.Mode().IsRegular() {
			continue
		}
		to := filepath.Join(category(f.Name()), f.Name())
		if _, err = root.Lstat(to); !os.IsNotExist(err) {
			continue
		}
		list = append(list, Change{Action: "move", Text: f.Name(), From: f.Name(), To: to, Expected: fmt.Sprintf("%d-%d", st.Size(), st.ModTime().UnixNano())})
	}
	return list, nil
}
func (e *Engine) readFile(name string) (string, error) { return e.readFileFor("", name) }
func (e *Engine) readFileFor(scope, name string) (string, error) {
	if !safeBase(name) {
		return "", errors.New("请选择工作文件夹中的文件")
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".md", ".txt", ".csv", ".tsv":
	default:
		return "", errors.New("本机读取支持 TXT、Markdown、CSV 和 TSV。PDF 和 Word 请添加为任务附件")
	}
	root, err := e.workFolder(scope)
	if err != nil {
		return "", err
	}
	defer root.Close()
	st, err := root.Lstat(name)
	if err != nil || !st.Mode().IsRegular() {
		return "", errors.New("文件无效")
	}
	f, err := root.Open(name)
	if err != nil {
		return "", errors.New("文件不能打开")
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 90000))
	if err != nil {
		return "", errors.New("文件读取失败")
	}
	return shorten(strings.ToValidUTF8(string(b), ""), 12000), nil
}

// Approved moves stay inside the dedicated directory. Link-then-remove
// refuses to replace an existing target. Preflight the complete batch first.
func (e *Engine) moveFilesFor(scope string, changes []Change) error {
	root, err := e.workFolder(scope)
	if err != nil {
		return err
	}
	defer root.Close()
	for _, c := range changes {
		base := c.Text
		target := filepath.Join(category(base), base)
		if c.Action != "move" || !safeBase(base) || category(base) == "" || !(c.From == base && c.To == target || c.From == target && c.To == base) {
			return ErrEdit
		}
		st, err := root.Lstat(c.From)
		if err != nil || !st.Mode().IsRegular() || fmt.Sprintf("%d-%d", st.Size(), st.ModTime().UnixNano()) != c.Expected {
			return errors.New("原文件已更改，请重新盘点")
		}
		if _, err = root.Lstat(c.To); !os.IsNotExist(err) {
			return errors.New("目标已存在，不会覆盖已有文件")
		}
		dir := category(base)
		if fi, err := root.Lstat(dir); err == nil && (!fi.IsDir() || fi.Mode()&os.ModeSymlink != 0) {
			return errors.New("目标目录无效")
		}
	}
	moved := []Change{}
	defer func() {
		if err != nil {
			for i := len(moved) - 1; i >= 0; i-- {
				c := moved[i]
				if root.Link(c.To, c.From) == nil {
					_ = root.Remove(c.To)
				}
			}
		}
	}()
	for _, c := range changes {
		if err = root.MkdirAll(filepath.Dir(c.To), 0700); err != nil {
			return errors.New("无法创建分类目录")
		}
		if err = root.Link(c.From, c.To); err != nil {
			return errors.New("无法归档，请检查文件占用和 NTFS 磁盘支持")
		}
		if err = root.Remove(c.From); err != nil {
			_ = root.Remove(c.To)
			return errors.New("文件被占用，请关闭占用文件的程序")
		}
		moved = append(moved, c)
	}
	return nil
}

func invertMoves(moves []Change) []Change {
	undo := append([]Change(nil), moves...)
	for i, c := range undo {
		undo[i].From = c.To
		undo[i].To = c.From
	}
	return undo
}

func safeCSV(s string) string {
	if s == "" {
		return ""
	}
	r, _ := utf8.DecodeRuneInString(strings.TrimSpace(s))
	if strings.ContainsRune("=+-@", r) || strings.HasPrefix(s, "\t") || strings.HasPrefix(s, "\r") {
		return "'" + s
	}
	return s
}
func (e *Engine) organize(j *Job) error {
	if len(j.Outputs) > 0 {
		if len(j.Moved) > 0 {
			j.finish(fmt.Sprintf("已归档 %d 个文件。移动前后的路径保留在清单中，可以从任务详情撤销。", len(j.Moved)))
		} else {
			j.finish("保留了分类清单，文件位置未改变。")
		}
		return nil
	}
	j.Plan = []string{"查看专用工作文件夹", "按类型生成归档预览", "确认后移动文件并核对结果"}
	j.add("plan", "已制定执行计划", strings.Join(j.Plan, " · "))
	moves, err := e.listFilesFor(j.Work.Scope)
	if err != nil {
		return err
	}
	j.add("list_files", "已检查工作文件夹", fmt.Sprintf("找到 %d 个可归档文件，仅处理根目录内支持的文件", len(moves)))
	if len(moves) == 0 {
		j.finish("工作文件夹里暂时没有可归档的文件。请把待整理的文档、图片或表格放进工作文件夹再运行。已分类文件和同名目标会自动跳过。")
		return nil
	}
	var b strings.Builder
	w := csv.NewWriter(&b)
	_ = w.Write([]string{"文件名", "所在分类", "目标路径"})
	for _, c := range moves {
		_ = w.Write([]string{safeCSV(c.Text), category(c.Text), safeCSV(c.To)})
	}
	w.Flush()
	if err := j.file("归档预览", "csv", b.String()); err != nil {
		return err
	}
	j.add("write", "已生成归档清单", "原文件尚未移动，同名目标不会被覆盖")
	j.pause("确认在工作文件夹内按类型归档这批文件？", moves)
	return nil
}
