package opsalert_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/watchman/notifier/internal/adapters/memory"
	"github.com/watchman/notifier/internal/opsalert"
	"github.com/watchman/notifier/internal/platform/telemetry"
)

const payload = `{"version":"4","status":"firing","receiver":"watchman-oncall","groupKey":"{}:{alertname=\"NotifierDeadLetters\"}",
 "alerts":[{"status":"firing","labels":{"alertname":"NotifierDeadLetters","severity":"page","namespace":"watchman"},
 "annotations":{"summary":"3 notifications dead-lettered in 15m","runbook_url":"https://runbooks/whatsapp"},
 "startsAt":"2026-12-01T10:00:00Z","fingerprint":"abc123"}]}`

func TestOpsAlertRelayedOnceToEachOnCall(t *testing.T) {
	prov := &memory.Providers{}
	r := &opsalert.Relay{WA: prov, SMS: memory.SMSPort{P: prov}, State: memory.NewState(time.Now), Phones: []string{"+919800000099", "+919800000098"},
		Template: "wm_ops_alert", Language: "en", Metrics: telemetry.NewMetrics("wm_t")}
	res, err := r.Handle(context.Background(), []byte(payload))
	if err != nil || res.Relayed != 1 || res.Received != 1 {
		t.Fatalf("%+v %v", res, err)
	}
	wa := prov.ByChannel("whatsapp")
	if len(wa) != 2 || wa[0].Template.Name != "wm_ops_alert" || !strings.Contains(wa[0].Text, "[FIRING] NotifierDeadLetters (page)") || !strings.Contains(wa[0].Text, "Runbook") {
		t.Fatalf("whatsapp: %+v", wa)
	}
	// Alertmanager repeat of the same group is de-duplicated
	res, _ = r.Handle(context.Background(), []byte(payload))
	if res.Duplicates != 1 || len(prov.ByChannel("whatsapp")) != 2 {
		t.Fatalf("dedupe: %+v", res)
	}
	// resolved is a new notification
	res, _ = r.Handle(context.Background(), []byte(strings.ReplaceAll(payload, `"status":"firing"`, `"status":"resolved"`)))
	if res.Relayed != 1 {
		t.Fatalf("resolved: %+v", res)
	}
}

func TestOpsAlertFallsBackToSMSAndReportsUndelivered(t *testing.T) {
	prov := &memory.Providers{Fail: func(ch, _ string) error {
		if ch == "whatsapp" {
			return errors.New("wa down")
		}
		return nil
	}}
	r := &opsalert.Relay{WA: prov, SMS: memory.SMSPort{P: prov}, State: memory.NewState(time.Now), Phones: []string{"+919800000099"}, Template: "wm_ops_alert"}
	if res, err := r.Handle(context.Background(), []byte(payload)); err != nil || res.Relayed != 1 || len(prov.ByChannel("sms")) != 1 {
		t.Fatalf("sms fallback: %+v %v", res, err)
	}
	prov.Fail = func(string, string) error { return errors.New("all down") }
	r.State = memory.NewState(time.Now)
	if _, err := r.Handle(context.Background(), []byte(payload)); !errors.Is(err, opsalert.ErrUndelivered) {
		t.Fatalf("undelivered must be reported for Alertmanager retry: %v", err)
	}
	if _, err := r.Handle(context.Background(), []byte(`{"alerts":[]}`)); !errors.Is(err, opsalert.ErrInvalid) {
		t.Fatal("empty payload is invalid")
	}
}
