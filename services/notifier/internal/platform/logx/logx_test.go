package logx

import (
	"bytes"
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
