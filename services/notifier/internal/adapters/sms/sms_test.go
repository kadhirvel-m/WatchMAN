package sms

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/watchman/notifier/internal/ports"
)

func TestExotelAndTwilio(t *testing.T) {
	var got []string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		u, p, _ := r.BasicAuth()
		got = append(got, r.URL.Path+"|"+u+":"+p+"|"+r.Form.Encode())
		switch {
		case strings.Contains(r.URL.Path, "/Sms/send.json"):
			_, _ = w.Write([]byte(`{"SMSMessage":{"Sid":"sms-1"}}`))
		case strings.Contains(r.URL.Path, "/Calls/connect.json"):
			_, _ = w.Write([]byte(`{"Call":{"Sid":"call-1"}}`))
		case strings.HasSuffix(r.URL.Path, "/Messages.json"):
			if r.Form.Get("To") == "+910000" {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"code":21211,"message":"invalid To"}`))
				return
			}
			_, _ = w.Write([]byte(`{"sid":"SM1"}`))
		case strings.HasSuffix(r.URL.Path, "/Calls.json"):
			w.WriteHeader(503)
		}
	}))
	defer ts.Close()
	ex := &Exotel{BaseURL: ts.URL, SID: "acme", APIKey: "k", APIToken: "t", SenderID: "WTCHMN", DLTEntityID: "e1", DLTTemplateID: "t1", CallerID: "0444", FlowURL: "https://flow"}
	if id, err := ex.Send(context.Background(), "+919800000010", "WatchMAN: alert"); err != nil || id != "sms-1" {
		t.Fatal(id, err)
	}
	if !strings.Contains(got[0], "DltTemplateId=t1") || !strings.Contains(got[0], "k:t") {
		t.Fatalf("DLT ids and auth required: %s", got[0])
	}
	if id, err := ex.Call(context.Background(), "+919800000010", "Fire at Hosur", "ta"); err != nil || id != "call-1" {
		t.Fatal(id, err)
	}
	tw := &Twilio{BaseURL: ts.URL, AccountSID: "AC1", AuthToken: "tok", From: "+15550000000"}
	if id, err := tw.Send(context.Background(), "+919800000010", "hi"); err != nil || id != "SM1" {
		t.Fatal(id, err)
	}
	if _, err := tw.Send(context.Background(), "+910000", "hi"); err == nil {
		t.Fatal("expected error")
	} else if pe, _ := ports.AsProviderError(err); !pe.Permanent {
		t.Fatal("4xx is permanent")
	}
	if _, err := tw.Call(context.Background(), "+919800000010", "x", "en"); err == nil {
		t.Fatal("expected error")
	} else if pe, _ := ports.AsProviderError(err); pe.Permanent {
		t.Fatal("5xx is transient")
	}
	x := TwiML(`Fire <now> & "run"`, "ta")
	if !strings.Contains(x, `language="ta-IN"`) || strings.Contains(x, "<now>") {
		t.Fatalf("TwiML must escape user text: %s", x)
	}
}
