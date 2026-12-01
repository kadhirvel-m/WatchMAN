package contracts_test

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/watchman/gateway/internal/contracts"
)

// TestEmbeddedSchemasMatchRepo ensures the embedded copy equals contracts/schemas.
func TestEmbeddedSchemasMatchRepo(t *testing.T) {
	repo := filepath.Join("..", "..", "..", "..", "contracts", "schemas")
	entries, err := os.ReadDir(repo)
	if err != nil {
		t.Skip("repository contracts not available:", err)
	}
	for _, e := range entries {
		want, _ := os.ReadFile(filepath.Join(repo, e.Name()))
		got, err := os.ReadFile(filepath.Join("schemas", e.Name()))
		if err != nil || !bytes.Equal(want, got) {
			t.Errorf("%s: embedded schema differs from contracts/schemas (run make sync-contracts)", e.Name())
		}
	}
}

func TestContractExamples(t *testing.T) {
	ok := map[string]string{
		"event.detected": `{"schema_version":1,"event_id":"01938c4e-0000-7000-8000-000000000001","tenant_id":"11111111-1111-4111-8111-111111111111","site_id":"22222222-2222-4222-8222-222222222222","camera_id":"33333333-3333-4333-8333-333333333333","rule_id":"jewellery.counter.tray_out_too_long","pack":"jewellery.counter","severity":"high","started_at":"2026-12-01T18:30:00.123Z","ended_at":null,"detected_at":"2026-12-01T18:30:02.000Z","confidence":0.9,"verification":{"status":"verified","provider":"vertex-gemini","score":0.8},"zone_ids":[],"objects":[{"track_id":"t1","class":"person","bbox":[0.1,0.2,0.3,0.4],"score":0.9}],"attributes":{"duration_s":312},"snapshot_key":null,"clip_request_id":null}`,
		"alert.ack":      `{"schema_version":1,"tenant_id":"11111111-1111-4111-8111-111111111111","alert_id":"01938c4e-0000-7000-8000-000000000001","user_id":"11111111-1111-4111-8111-111111111111","action":"ack","via":"whatsapp","at":"2026-12-01T18:30:00Z"}`,
		"health.camera":  `{"schema_version":1,"tenant_id":"11111111-1111-4111-8111-111111111111","site_id":"22222222-2222-4222-8222-222222222222","camera_id":"33333333-3333-4333-8333-333333333333","status":"auth_failed","reason":"401","fps_in":0,"bitrate_kbps":0,"last_frame_at":null,"consecutive_failures":3,"at":"2026-12-01T18:30:00Z"}`,
		"cmd.clip.ready": `{"schema_version":1,"request_id":"01938c4e-0000-7000-8000-000000000001","tenant_id":"11111111-1111-4111-8111-111111111111","camera_id":"33333333-3333-4333-8333-333333333333","status":"ok","storage_bucket":"clips","storage_key":"11111111-1111-4111-8111-111111111111/c.mp4","duration_s":20,"size_bytes":10,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`,
		"chat.outbound":  `{"schema_version":1,"reply_to":"x","tenant_id":"11111111-1111-4111-8111-111111111111","phone_e164":"+919800000000","parts":[{"type":"text","text":"வணக்கம்"},{"type":"video","storage_key":"k","caption":"clip"}],"locale":"ta"}`,
	}
	for name, doc := range ok {
		if err := contracts.Validate(name, []byte(doc)); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	bad := map[string]string{
		"event.detected": `{"schema_version":1,"event_id":"x"}`,
		"alert.ack":      `{"schema_version":1,"tenant_id":"11111111-1111-4111-8111-111111111111","alert_id":"01938c4e-0000-7000-8000-000000000001","user_id":"11111111-1111-4111-8111-111111111111","action":"delete","via":"whatsapp","at":"2026-12-01T18:30:00Z"}`,
		"cmd.clip.ready": `{"schema_version":1,"request_id":"01938c4e-0000-7000-8000-000000000001","tenant_id":"11111111-1111-4111-8111-111111111111","camera_id":"33333333-3333-4333-8333-333333333333","status":"ok"}`,
		"chat.outbound":  `{"schema_version":1,"reply_to":"x","tenant_id":"11111111-1111-4111-8111-111111111111","phone_e164":"98000","parts":[],"locale":"hi"}`,
	}
	for name, doc := range bad {
		if err := contracts.Validate(name, []byte(doc)); err == nil {
			t.Errorf("%s: invalid document accepted", name)
		}
	}
	if len(contracts.Names()) < 13 {
		t.Fatalf("schemas: %v", contracts.Names())
	}
}
