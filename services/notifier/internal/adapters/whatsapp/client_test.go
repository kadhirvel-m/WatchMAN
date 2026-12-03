package whatsapp

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/watchman/notifier/internal/ports"
)

// fakeGraph is a fake WhatsApp Cloud API server.
type fakeGraph struct {
	mu       sync.Mutex
	requests []map[string]any
	failCode int
	status   int
}

func (f *fakeGraph) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer tok" {
		w.WriteHeader(401)
		_, _ = w.Write([]byte(`{"error":{"message":"Invalid OAuth access token","code":190}}`))
		return
	}
	if strings.HasSuffix(r.URL.Path, "/media") {
		if err := r.ParseMultipartForm(1 << 20); err != nil || r.FormValue("messaging_product") != "whatsapp" {
			w.WriteHeader(400)
			return
		}
		_, _ = w.Write([]byte(`{"id":"media-123"}`))
		return
	}
	b, _ := io.ReadAll(r.Body)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	f.mu.Lock()
	f.requests = append(f.requests, m)
	code, st := f.failCode, f.status
	f.mu.Unlock()
	if code != 0 {
		w.Header().Set("Retry-After", "7")
		w.WriteHeader(st)
		_, _ = w.Write([]byte(`{"error":{"message":"err","code":` + itoa(code) + `}}`))
		return
	}
	_, _ = w.Write([]byte(`{"messaging_product":"whatsapp","contacts":[{"wa_id":"919800000010"}],"messages":[{"id":"wamid.ABC"}]}`))
}

func itoa(i int) string { b, _ := json.Marshal(i); return string(b) }

func TestTemplateAndInteractivePayloads(t *testing.T) {
	f := &fakeGraph{}
	ts := httptest.NewServer(f)
	defer ts.Close()
	c := New(ts.URL+"/v21.0", "123", "tok")
	id, err := c.SendTemplate(context.Background(), ports.TemplateMessage{To: "+919800000010", Name: "wm_alert_v1", Language: "ta", HeaderType: "image", HeaderMediaID: "m1",
		BodyParams: []string{"Title", "Site\nline2", "Cam", "01 Dec 18:30", ""}, Buttons: []ports.Button{{ID: "ACK:a1", Title: "OK"}, {ID: "REAL:a1"}, {ID: "FALSE:a1"}}})
	if err != nil || id != "wamid.ABC" {
		t.Fatal(id, err)
	}
	req := f.requests[0]
	if req["to"] != "919800000010" || req["type"] != "template" {
		t.Fatalf("%v", req)
	}
	tpl := req["template"].(map[string]any)
	comps := tpl["components"].([]any)
	if len(comps) != 5 || tpl["language"].(map[string]any)["code"] != "ta" {
		t.Fatalf("components: %v", comps)
	}
	body := comps[1].(map[string]any)["parameters"].([]any)
	if strings.Contains(body[1].(map[string]any)["text"].(string), "\n") || body[4].(map[string]any)["text"] != "-" {
		t.Fatalf("template params must be sanitised: %v", body)
	}
	if comps[2].(map[string]any)["parameters"].([]any)[0].(map[string]any)["payload"] != "ACK:a1" {
		t.Fatal("quick reply payload")
	}
	if _, err := c.SendButtons(context.Background(), "+919800000010", "m1", "body", "WatchMAN", []ports.Button{{ID: "ACK:a1", Title: "✅ சரி இது மிக நீண்ட தலைப்பு"}}); err != nil {
		t.Fatal(err)
	}
	in := f.requests[1]["interactive"].(map[string]any)
	title := in["action"].(map[string]any)["buttons"].([]any)[0].(map[string]any)["reply"].(map[string]any)["title"].(string)
	if len([]rune(title)) > 20 || in["header"] == nil {
		t.Fatalf("button title must be ≤ 20 chars: %q", title)
	}
	if mid, err := c.UploadMedia(context.Background(), []byte{1, 2, 3}, "image/jpeg"); err != nil || mid != "media-123" {
		t.Fatal(mid, err)
	}
}

func TestErrorClassification(t *testing.T) {
	cases := []struct {
		status, code              int
		permanent, invalid, opted bool
		retryAfter                bool
	}{
		{429, 130429, false, false, false, true},
		{400, 131026, true, true, false, false},
		{400, 131050, true, false, true, false},
		{400, 132001, true, false, false, false},
		{400, 131047, true, false, false, false},
		{500, 131000, false, false, false, false},
		{503, 0, false, false, false, false},
		{401, 190, true, false, false, false},
	}
	for _, c := range cases {
		f := &fakeGraph{failCode: c.code, status: c.status}
		if c.code == 0 {
			f.failCode = 1
		}
		ts := httptest.NewServer(f)
		cl := New(ts.URL, "1", "tok")
		_, err := cl.SendText(context.Background(), "+919800000010", "hi")
		ts.Close()
		pe, ok := ports.AsProviderError(err)
		if !ok {
			t.Fatalf("%d: %v", c.code, err)
		}
		if pe.Permanent != c.permanent || pe.Invalid != c.invalid || pe.OptedOut != c.opted || (c.retryAfter && pe.RetryAfter != 7*time.Second) {
			t.Errorf("code %d: %+v", c.code, pe)
		}
	}
	bad := New("http://127.0.0.1:1", "1", "tok")
	if _, err := bad.SendText(context.Background(), "+91", "x"); err == nil {
		t.Fatal("network error expected")
	} else if pe, _ := ports.AsProviderError(err); pe == nil || pe.Permanent {
		t.Fatal("network errors are transient")
	}
}

// TestRichPayloads: list messages, video headers and reply context (BL-03/04/06).
func TestRichPayloads(t *testing.T) {
	f := &fakeGraph{}
	ts := httptest.NewServer(f)
	defer ts.Close()
	c := New(ts.URL+"/v21.0", "123", "tok")
	ctx := context.Background()
	rows := []ports.ListRow{{ID: "SNZ30:a1", Title: "Snooze camera 30 min — very long title", Description: "d"}, {ID: "CALL:a1", Title: "Call"}}
	if _, err := c.SendInteractive(ctx, ports.InteractiveMessage{To: "+919800000010", Body: "More actions", ListButton: "Actions", ListRows: rows, ReplyTo: "wamid.FIRST"}); err != nil {
		t.Fatal(err)
	}
	r := f.requests[0]
	if r["context"].(map[string]any)["message_id"] != "wamid.FIRST" {
		t.Fatalf("reply context missing: %v", r)
	}
	in := r["interactive"].(map[string]any)
	sec := in["action"].(map[string]any)["sections"].([]any)[0].(map[string]any)
	row0 := sec["rows"].([]any)[0].(map[string]any)
	if in["type"] != "list" || len([]rune(row0["title"].(string))) > 24 || row0["id"] != "SNZ30:a1" {
		t.Fatalf("list payload: %v", in)
	}
	if _, err := c.SendInteractive(ctx, ports.InteractiveMessage{To: "+919800000010", HeaderType: "video", HeaderMediaID: "vid1", Body: "b", Buttons: []ports.Button{{ID: "ACK:a1", Title: "OK"}}}); err != nil {
		t.Fatal(err)
	}
	h := f.requests[1]["interactive"].(map[string]any)["header"].(map[string]any)
	if h["type"] != "video" || h["video"].(map[string]any)["id"] != "vid1" {
		t.Fatalf("video header: %v", h)
	}
	if _, err := c.SendMediaReply(ctx, "+919800000010", "video", "vid1", "clip", "wamid.FIRST"); err != nil {
		t.Fatal(err)
	}
	if f.requests[2]["type"] != "video" || f.requests[2]["context"] == nil {
		t.Fatalf("media reply: %v", f.requests[2])
	}
	if _, err := c.SendTemplateReply(ctx, ports.TemplateMessage{To: "+919800000010", Name: "wm_clip_v1", Language: "en", HeaderType: "video", HeaderMediaID: "vid1", BodyParams: []string{"a"}}, "wamid.FIRST"); err != nil {
		t.Fatal(err)
	}
	tr := f.requests[3]
	comps := tr["template"].(map[string]any)["components"].([]any)
	hp := comps[0].(map[string]any)["parameters"].([]any)[0].(map[string]any)
	if hp["type"] != "video" || tr["context"] == nil {
		t.Fatalf("template video header + context: %v", tr)
	}
	if _, err := c.SendTextReply(ctx, "+919800000010", "update", ""); err != nil || f.requests[4]["context"] != nil {
		t.Fatal("no context when replyTo is empty", err)
	}
}
