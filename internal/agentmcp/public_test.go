package agentmcp

import (
	"os"
	"testing"
)

func TestFreePublicMCP(t *testing.T) {
	if os.Getenv("XJ_PUBLIC_MCP") != "1" {
		t.Skip("opt in to the public AIHOT tool list; no business tools are executed")
	}
	client := New()
	d, err := client.Discover(t.Context(), Config{ID: "aihot"})
	if err != nil {
		t.Fatal(err)
	}
	t.Log("public service", d.Server, d.Protocol, len(d.Tools))
}
