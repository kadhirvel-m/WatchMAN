package config

import (
	"strings"
	"testing"

	"github.com/watchman/gateway/internal/platform/envcfg"
)

func base() map[string]string {
	return map[string]string{"WM_ENV": "prod", "WM_DATABASE_URL": "postgres://x", "WM_SUPABASE_JWT_SECRET": strings.Repeat("s", 40),
		"WM_API_KEY_PEPPER": strings.Repeat("p", 40), "WM_EVIDENCE_SIGNING_KEY": strings.Repeat("e", 40), "WM_NATS_URL": "nats://nats:4222",
		"WM_WHATSAPP_APP_SECRET": "a", "WM_WHATSAPP_VERIFY_TOKEN": "v", "WM_PUBLIC_BASE_URL": "https://api.watchman.in",
		"WM_SUPABASE_URL": "https://sb", "WM_SUPABASE_SERVICE_ROLE_KEY": "k", "WM_INTERNAL_API_TOKEN": strings.Repeat("i", 40)}
}

func TestConfigValid(t *testing.T) {
	c, err := Load(envcfg.FromMap(base()))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != ":8080" || c.JWTMaxTTL.Hours() != 1 || len(c.TrustedProxies) == 0 {
		t.Fatalf("%+v", c)
	}
}

func TestConfigRejects(t *testing.T) {
	cases := map[string]func(m map[string]string){
		"missing db":        func(m map[string]string) { delete(m, "WM_DATABASE_URL") },
		"memory in prod":    func(m map[string]string) { m["WM_STORE"] = "memory" },
		"short pepper":      func(m map[string]string) { m["WM_API_KEY_PEPPER"] = "short" },
		"no jwt":            func(m map[string]string) { delete(m, "WM_SUPABASE_JWT_SECRET") },
		"wildcard cors":     func(m map[string]string) { m["WM_CORS_ORIGINS"] = "*" },
		"bad duration":      func(m map[string]string) { m["WM_JWT_MAX_TTL"] = "forever" },
		"ttl too long":      func(m map[string]string) { m["WM_JWT_MAX_TTL"] = "48h" },
		"bad cidr":          func(m map[string]string) { m["WM_TRUSTED_PROXIES"] = "not-a-cidr" },
		"missing whatsapp":  func(m map[string]string) { delete(m, "WM_WHATSAPP_APP_SECRET") },
		"bad env":           func(m map[string]string) { m["WM_ENV"] = "qa" },
		"no internal token": func(m map[string]string) { delete(m, "WM_INTERNAL_API_TOKEN") },
		"short internal":    func(m map[string]string) { m["WM_INTERNAL_API_TOKEN"] = "short" },
		"auto create prod":  func(m map[string]string) { m["WM_NATS_AUTO_CREATE"] = "true" },
		"short media token": func(m map[string]string) { m["WM_MEDIA_FETCH_TOKEN"] = "x" },
	}
	for name, mut := range cases {
		m := base()
		mut(m)
		if _, err := Load(envcfg.FromMap(m)); err == nil {
			t.Errorf("%s: expected error", name)
		}
	}
	dev := map[string]string{"WM_ENV": "dev", "WM_STORE": "memory", "WM_SUPABASE_JWT_SECRET": strings.Repeat("s", 40), "WM_API_KEY_PEPPER": strings.Repeat("p", 40), "WM_EVIDENCE_SIGNING_KEY": strings.Repeat("e", 40)}
	if _, err := Load(envcfg.FromMap(dev)); err != nil {
		t.Fatalf("dev memory config: %v", err)
	}
}

func TestStreamGatewayShardsEnv(t *testing.T) {
	cases := []struct {
		name    string
		env     map[string]string
		want    int
		wantErr bool
	}{
		{"default", nil, 1, false},
		{"canonical", map[string]string{"WM_STREAM_GATEWAY_SHARDS": "3"}, 3, false},
		{"legacy alias", map[string]string{"WM_STREAM_GATEWAY_REPLICAS": "4"}, 4, false},
		{"both agree", map[string]string{"WM_STREAM_GATEWAY_SHARDS": "2", "WM_STREAM_GATEWAY_REPLICAS": "2"}, 2, false},
		{"both disagree", map[string]string{"WM_STREAM_GATEWAY_SHARDS": "2", "WM_STREAM_GATEWAY_REPLICAS": "3"}, 0, true},
		{"zero rejected", map[string]string{"WM_STREAM_GATEWAY_SHARDS": "0"}, 0, true},
		{"too many", map[string]string{"WM_STREAM_GATEWAY_SHARDS": "257"}, 0, true},
	}
	for _, tc := range cases {
		m := base()
		for k, v := range tc.env {
			m[k] = v
		}
		c, err := Load(envcfg.FromMap(m))
		if tc.wantErr {
			if err == nil {
				t.Errorf("%s: expected error", tc.name)
			}
			continue
		}
		if err != nil || c.StreamGatewayN != tc.want {
			t.Errorf("%s: got %d, %v; want %d", tc.name, c.StreamGatewayN, err, tc.want)
		}
	}
}
