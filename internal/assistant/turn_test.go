package assistant

import (
	"encoding/json"
	"strings"
	"testing"

	bolt "go.etcd.io/bbolt"
)

func readChatJob(t *testing.T, e *Engine, id string) Item {
	t.Helper()
	var got row
	if err := e.store.db.View(func(tx *bolt.Tx) error {
		r, err := lookup(tx, "turn_"+id)
		got = r
		return err
	}); err != nil {
		t.Fatal(err)
	}
	return got.Item
}

func chatWork() Work {
	w := sampleWork("digest")
	w.InChat = true
	w.Archive = true
	w.Auto = true
	w.Files = []InputFile{{Name: "private-file.txt", Content: "private-source-content\n待办：确认版本\n"}}
	return w
}

func TestJobReceiptsInOneTurn(t *testing.T) {
	a := appFor(t)
	e := a.Agent
	j, err := e.queue(chatWork(), "", "")
	if err != nil {
		t.Fatal(err)
	}
	initial := readChatJob(t, e, j.ID)
	if !validItem(initial) || !strings.Contains(string(initial.Data), "queued") || !strings.Contains(string(initial.Data), a.Status().DeviceID) {
		t.Fatal(string(initial.Data))
	}
	e.executeNext(t.Context())
	receipt := readChatJob(t, e, j.ID)
	value := string(receipt.Data)
	if !validItem(receipt) || receipt.Version == initial.Version || !strings.Contains(value, "done") || !strings.Contains(value, "添加 1 项待办") || !strings.Contains(value, "document_") {
		t.Fatal(value)
	}
	if strings.Contains(value, "private") || strings.Contains(value, "确认版本") {
		t.Fatal("attachment leaked into the receipt")
	}
	if _, err = e.command(Command{ID: j.ID, Action: "undo-delivery"}, ""); err != nil {
		t.Fatal(err)
	}
	undo := string(readChatJob(t, e, j.ID).Data)
	if !strings.Contains(undo, "已撤销") || strings.Contains(undo, "document_") {
		t.Fatal(undo)
	}
	if _, err = e.command(Command{ID: j.ID, Action: "delete"}, ""); err != nil {
		t.Fatal(err)
	}
	removed := string(readChatJob(t, e, j.ID).Data)
	if !strings.Contains(removed, "执行记录已删除") || strings.Contains(removed, `"job":`) {
		t.Fatal(removed)
	}
	delta, err := e.store.Changes(0)
	if err != nil {
		t.Fatal(err)
	}
	turns := 0
	for _, r := range delta.Items {
		if r.Kind == "turn" {
			turns++
		}
	}
	if turns != 1 {
		t.Fatalf("created %d conversation entries", turns)
	}
}

func TestRemovedReceiptStaysRemoved(t *testing.T) {
	a := appFor(t)
	e := a.Agent
	j, err := e.queue(chatWork(), "", "")
	if err != nil {
		t.Fatal(err)
	}
	old := readChatJob(t, e, j.ID)
	if _, err = e.store.Commit([]Edit{{Kind: "turn", ID: old.ID, Expected: old.Version, Data: json.RawMessage("null")}}); err != nil {
		t.Fatal(err)
	}
	e.executeNext(t.Context())
	if string(readChatJob(t, e, j.ID).Data) != "null" {
		t.Fatal("deleted conversation reappeared")
	}
	j, _ = e.load(j.ID)
	if j.Status != "done" {
		t.Fatal(j.Status)
	}
	w := chatWork()
	w.InChat = false
	j, err = e.queue(w, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if readChatJob(t, e, j.ID).Version != "" {
		t.Fatal("another tool wrote to chat without consent")
	}
}
