package assistant

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"
)

// Measure the entire built-in read flow from the first cold Chromium launch
// through the final saved report. The in-process site never touches the web.
func TestChromeBackgroundRead(t *testing.T) {
	if os.Getenv("XJ_CHROME_TEST") != "1" {
		t.Skip("XJ_CHROME_TEST=1 runs Chromium")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	a := appFor(t)
	a.Browsers.transport = handoffSite{}
	defer a.Browsers.Close()
	w := sampleWork("browse")
	w.Access = Grants{Browser: true}
	w.StartURL = "https://fixture.example.com/"
	j, err := a.Agent.queue(w, "", "")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if !a.Agent.executeNext(ctx) {
		t.Fatal("job not processed")
	}
	took := time.Since(start)
	j, err = a.Agent.load(j.ID)
	if err != nil || j.Status != "done" || j.Page == nil || !strings.Contains(j.Result, "第二屏的资料") || !strings.Contains(j.Result, "尾页证据") || !strings.Contains(j.Result, "首页结论") {
		t.Fatal(err, j.Error, j.Result)
	}
	if len(j.Page.Image) != 0 {
		t.Fatal("unattended reader stored a screenshot")
	}
	t.Logf("cold start to report in %s, %d screens, %d stored frame bytes", took, j.BrowserSteps, len(j.Page.Image))
}
