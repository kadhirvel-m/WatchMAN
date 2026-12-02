package config

import (
	"testing"

	"github.com/watchman/notifier/internal/platform/envcfg"
)

func prod() map[string]string {
	return map[string]string{"WM_ENV": "prod", "WM_NATS_URL": "nats://n:4222", "WM_WHATSAPP_PHONE_NUMBER_ID": "1", "WM_WHATSAPP_TOKEN": "t",
		"WM_DATABASE_URL": "postgres://x", "WM_SUPABASE_URL": "https://s", "WM_SUPABASE_SERVICE_ROLE_KEY": "k", "WM_EXOTEL_SID": "s", "WM_EXOTEL_API_KEY": "k",
		"WM_EXOTEL_API_TOKEN": "t", "WM_SMS_SENDER_ID": "WTCHMN", "WM_SMS_DLT_TEMPLATE_ID": "1", "WM_EXOTEL_CALLER_ID": "0", "WM_EXOTEL_FLOW_URL": "https://f",
		"WM_INTERNAL_API_TOKEN": "internal-token-0123456789-abcdefghijk", "WM_OPS_ONCALL_PHONES": "+919800000099"}
}

func TestConfig(t *testing.T) {
	if _, err := Load(envcfg.FromMap(prod())); err != nil {
		t.Fatal(err)
	}
	for name, mut := range map[string]func(map[string]string){
		"no nats":         func(m map[string]string) { delete(m, "WM_NATS_URL") },
		"log sms in prod": func(m map[string]string) { m["WM_SMS_PROVIDER"] = "log" },
		"no dlt":          func(m map[string]string) { delete(m, "WM_SMS_DLT_TEMPLATE_ID") },
		"fcm without key": func(m map[string]string) { m["WM_PUSH_PROVIDER"] = "fcm" },
		"bad tick":        func(m map[string]string) { m["WM_TICK_INTERVAL"] = "1h" },
		"no whatsapp":     func(m map[string]string) { delete(m, "WM_WHATSAPP_TOKEN") },
		"no internal":     func(m map[string]string) { delete(m, "WM_INTERNAL_API_TOKEN") },
		"short internal":  func(m map[string]string) { m["WM_INTERNAL_API_TOKEN"] = "x" },
		"no oncall":       func(m map[string]string) { delete(m, "WM_OPS_ONCALL_PHONES") },
		"bad oncall":      func(m map[string]string) { m["WM_OPS_ONCALL_PHONES"] = "98000" },
		"autocreate prod": func(m map[string]string) { m["WM_NATS_AUTO_CREATE"] = "true" },
	} {
		m := prod()
		mut(m)
		if _, err := Load(envcfg.FromMap(m)); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
	if _, err := Load(envcfg.FromMap(map[string]string{"WM_ENV": "dev", "WM_NATS_URL": "nats://x", "WM_SMS_PROVIDER": "log", "WM_VOICE_PROVIDER": "log"})); err != nil {
		t.Fatal(err)
	}
}
