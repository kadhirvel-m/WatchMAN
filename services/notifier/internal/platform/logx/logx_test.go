package logx

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func TestJSONLogAndRedaction(t *testing.T) {
	var b bytes.Buffer
	l := New("gateway", "info", &b)
	l.Info("hello", "tenant_id", "t1", "password", "hunter2", "api_key", "k", "phone", MaskPhone("+919876543210"))
	out := b.String()
	for _, want := range []string{`"service":"gateway"`, `"level":"info"`, `"ts":"`, `"msg":"hello"`, `"password":"[REDACTED]"`, `********3210`} {
		if !strings.Contains(out, want) {
			t.Errorf("missing %s in %s", want, out)
		}
	}
	if strings.Contains(out, "hunter2") || strings.Contains(out, "9876543210") {
		t.Fatal("secret or full phone leaked")
	}
}

func TestSA04_PhoneNumbersMaskedInLogs(t *testing.T) {
	var buf bytes.Buffer
	l := New("svc", "info", &buf)
	l.Info("send failed", "phone_e164", "+919876543210", "to", "+14155550123",
		"error", "provider rejected recipient +919876543210 (wa 919812345678)", "camera_id", "c1", "count", 3)
	out := buf.String()
	for _, leak := range []string{"9876543210", "4155550123", "919812345678"} {
		if strings.Contains(out, leak) {
			t.Fatalf("phone leaked: %s", out)
		}
	}
	for _, want := range []string{"3210", "0123", "5678", `"camera_id":"c1"`} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in %s", want, out)
		}
	}
	if ScrubPhones("no numbers 2026-12-02 12345") != "no numbers 2026-12-02 12345" {
		t.Fatal("non-phone text changed")
	}
}

func TestSafeStripsLineBreaks(t *testing.T) {
	if got := Safe("a\r\nfake=entry\nb"); got != "afake=entryb" {
		t.Fatalf("Safe = %q", got)
	}
	if SafeErr(nil) != "" {
		t.Fatal("SafeErr(nil) should be empty")
	}
	if got := SafeErr(errors.New("x\ny")); got != "xy" {
		t.Fatalf("SafeErr = %q", got)
	}
}
