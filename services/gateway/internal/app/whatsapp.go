package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/watchman/gateway/internal/adapters/whatsapp"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// Inbound keyword handling.
var (
	stopWords  = map[string]bool{"stop": true, "unsubscribe": true, "stop all": true, "நிறுத்து": true, "நிறுத்தவும்": true}
	startWords = map[string]bool{"start": true, "subscribe": true, "தொடங்கு": true}
	sosWords   = map[string]bool{"sos": true, "உதவி": true, "panic": true}
	buttonRe   = regexp.MustCompile(`^(ACK|FALSE|REAL|ESC|RES):([0-9a-fA-F-]{36})$`)
	buttonMap  = map[string]string{"ACK": "ack", "FALSE": "false_alarm", "REAL": "real_incident", "ESC": "escalate", "RES": "resolve"}
)

func normaliseKeyword(s string) string {
	s = strings.TrimFunc(strings.ToLower(s), func(r rune) bool { return unicode.IsSpace(r) || unicode.IsPunct(r) })
	return strings.Join(strings.Fields(s), " ")
}

// InboundResult describes what the webhook did with one message (tests/metrics).
type InboundResult struct {
	WAMessageID string
	Outcome     string // duplicate | unknown_sender | opted_out | opted_in | panic | ack | chat | ignored | error
	TenantID    string
}

type sender struct {
	UserID   string
	Locale   string
	TenantID string
	SiteID   string
}

func (a *App) senderByPhone(ctx context.Context, phone string) (*sender, error) {
	profs, err := a.Store.Find(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "phone_e164", Op: ports.OpEq, Val: phone}, {Col: "disabled_at", Op: ports.OpIsNull}}, Limit: 1})
	if err != nil || len(profs) == 0 {
		return nil, err
	}
	s := &sender{UserID: profs[0].Str("id"), Locale: orDefault(profs[0].Str("locale"), "ta")}
	ms, err := a.Store.Find(ctx, tables.Memberships, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: s.UserID},
		{Col: "revoked_at", Op: ports.OpIsNull}, {Col: "tenant_id", Op: ports.OpNotNull}}, OrderBy: []ports.Order{{Col: "created_at"}}, Limit: 50})
	if err != nil {
		return nil, err
	}
	now := a.Now()
	for _, m := range ms {
		if exp := m.Time("expires_at"); exp != nil && !now.Before(*exp) {
			continue
		}
		s.TenantID, s.SiteID = m.Str("tenant_id"), m.Str("site_id")
		break
	}
	return s, nil
}

// claimInbound makes WhatsApp retries idempotent (24 h) via idempotency_keys.
func (a *App) claimInbound(ctx context.Context, waID string) (bool, error) {
	key := "wa:" + waID
	if len(key) < 8 {
		key += strings.Repeat("_", 8-len(key))
	}
	h := sha256.Sum256([]byte(waID))
	n, err := a.Store.Count(ctx, tables.IdempotencyKeys, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "key", Op: ports.OpEq, Val: key}, {Col: "method", Op: ports.OpEq, Val: "WA"}}})
	if err != nil || n > 0 {
		return false, err
	}
	_, ok, err := a.Store.Insert(ctx, tables.IdempotencyKeys, ports.Row{"key": key, "method": "WA", "path": "/webhooks/whatsapp", "request_hash": hex.EncodeToString(h[:]),
		"response_status": int64(200), "expires_at": a.Now().Add(24 * time.Hour)}, ports.InsertOpts{DoNothing: true})
	return ok, err
}

// HandleWhatsAppInbound processes verified inbound messages: opt-out (N05),
// SOS/உதவி panic, alert buttons → wm.alert.ack, everything else →
// wm.chat.inbound for the assistant.
func (a *App) HandleWhatsAppInbound(ctx context.Context, msgs []whatsapp.Message) []InboundResult {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	log := logx.From(ctx)
	out := make([]InboundResult, 0, len(msgs))
	for _, m := range msgs {
		res := InboundResult{WAMessageID: m.WAMessageID}
		fresh, err := a.claimInbound(ctx, m.WAMessageID)
		if err != nil {
			res.Outcome = "error"
			log.ErrorContext(ctx, "whatsapp idempotency check failed", "err", err)
			out = append(out, res)
			continue
		}
		if !fresh {
			res.Outcome = "duplicate"
			out = append(out, res)
			continue
		}
		s, err := a.senderByPhone(ctx, m.FromE164)
		if err != nil {
			res.Outcome = "error"
			out = append(out, res)
			continue
		}
		if s == nil || s.TenantID == "" {
			res.Outcome = "unknown_sender"
			log.InfoContext(ctx, "whatsapp message from unknown sender", "phone", logx.MaskPhone(logx.Safe(m.FromE164)))
			out = append(out, res)
			continue
		}
		res.TenantID = s.TenantID
		kw := normaliseKeyword(m.Text)
		switch {
		case m.Type == "text" && stopWords[kw]:
			res.Outcome = "opted_out"
			if err := a.markOptOut(ctx, s.UserID, "whatsapp STOP"); err != nil {
				res.Outcome = "error"
			}
		case m.Type == "text" && startWords[kw]:
			res.Outcome = "opted_in"
			_, err = a.Store.Update(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: s.UserID}}},
				ports.Row{"whatsapp_opted_out_at": nil, "whatsapp_opt_in_at": a.Now()})
			if err == nil {
				err = a.Audit(ctx, AuditEntry{TenantID: s.TenantID, Action: "notification.opt_in", ResourceType: "profiles", ResourceID: s.UserID})
			}
			if err != nil {
				res.Outcome = "error"
			}
		case m.Type == "text" && sosWords[kw]:
			res.Outcome = "panic"
			if err := a.whatsappPanic(ctx, s); err != nil {
				res.Outcome = "error"
				log.ErrorContext(ctx, "whatsapp panic failed", "tenant_id", s.TenantID, "err", err)
			}
		case m.Type == "button" && buttonRe.MatchString(m.ButtonPayload):
			res.Outcome = "ack"
			if err := a.whatsappButton(ctx, s, m.ButtonPayload); err != nil {
				res.Outcome = "error"
				log.WarnContext(ctx, "whatsapp button rejected", "tenant_id", s.TenantID, "err", err)
			}
		case m.Type == "unsupported":
			res.Outcome = "ignored"
		default:
			res.Outcome = "chat"
			if err := a.publishChatInbound(ctx, s, m); err != nil {
				res.Outcome = "error"
			}
		}
		out = append(out, res)
	}
	return out
}

func (a *App) whatsappPanic(ctx context.Context, s *sender) error {
	p, err := a.LoadPrincipal(ctx, s.UserID)
	if err != nil {
		return err
	}
	scope, site := "tenant", ""
	if s.SiteID != "" {
		scope, site = "site", s.SiteID
	}
	// Panic is a safety feature: any member who may read alerts for the scope
	// can raise it from WhatsApp; it is executed with system rights and audited
	// with the member as the originator.
	if !p.Can(domain.PermAlertsRead, domain.Target{TenantID: s.TenantID, SiteID: site}, a.Now()) {
		return fmt.Errorf("sender may not raise panic for this scope")
	}
	sys := SystemPrincipal()
	sys.UserID, sys.Email = s.UserID, ""
	_, err = a.TriggerEmergency(WithPrincipal(ctx, sys), EmergencyRequest{Action: "panic", Scope: scope, TenantID: s.TenantID, SiteID: site,
		Reason: "SOS from WhatsApp", Source: "whatsapp", Duration: time.Hour})
	return err
}

func (a *App) whatsappButton(ctx context.Context, s *sender, payload string) error {
	m := buttonRe.FindStringSubmatch(payload)
	alertID := strings.ToLower(m[2])
	p, err := a.LoadPrincipal(ctx, s.UserID)
	if err != nil {
		return err
	}
	rows, err := a.Store.Find(ctx, tables.Alerts, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: alertID}}, Limit: 1})
	if err != nil || len(rows) == 0 {
		return fmt.Errorf("alert not found")
	}
	al := rows[0]
	// The recipient must be allowed to ack this alert's tenant/site (P05).
	if !p.Can(domain.PermAlertsAck, domain.Target{TenantID: al.Str("tenant_id"), SiteID: al.Str("site_id")}, a.Now()) {
		return fmt.Errorf("sender cannot ack alerts of this tenant")
	}
	uctx := WithPrincipal(ctx, p)
	if buttonMap[m[1]] == "resolve" {
		if !p.Can(domain.PermAlertsManage, domain.Target{TenantID: al.Str("tenant_id"), SiteID: al.Str("site_id")}, a.Now()) {
			return fmt.Errorf("sender cannot resolve alerts of this tenant")
		}
		_, err = a.resolveAlertRowVia(uctx, al, s.UserID, "", "whatsapp")
		return err
	}
	_, err = a.applyAck(uctx, al, s.UserID, buttonMap[m[1]], "whatsapp", "")
	return err
}

func (a *App) publishChatInbound(ctx context.Context, s *sender, m whatsapp.Message) error {
	typ := m.Type
	if typ == "unsupported" {
		typ = "text"
	}
	msg := map[string]any{"schema_version": 1, "message_id": ids.NewV7(), "tenant_id": s.TenantID, "user_id": s.UserID, "phone_e164": m.FromE164,
		"wa_message_id": m.WAMessageID, "type": typ, "received_at": m.Timestamp.UTC().Format(time.RFC3339Nano), "locale_hint": s.Locale}
	if m.Text != "" {
		msg["text"] = m.Text
	}
	if m.AudioMediaID != "" {
		msg["audio_media_id"] = m.AudioMediaID
	}
	if m.ImageMediaID != "" {
		msg["image_media_id"] = m.ImageMediaID
	}
	if m.ButtonPayload != "" {
		msg["button_payload"] = m.ButtonPayload
	}
	if m.AudioMime != "" {
		msg["audio_mime"] = m.AudioMime
	}
	if m.InteractiveID != "" {
		msg["interactive_id"] = m.InteractiveID
	}
	if m.ContextID != "" {
		msg["context_wa_message_id"] = m.ContextID
	}
	for _, id := range []string{m.AudioMediaID, m.ImageMediaID} {
		if id != "" {
			if err := a.recordMediaOwner(ctx, s.TenantID, id); err != nil {
				return err
			}
		}
	}
	return a.Publish(ctx, "wm.chat.inbound."+s.TenantID, m.WAMessageID, msg)
}

// MediaOwnerTTL bounds how long ai-brain may fetch inbound media (Meta keeps
// media for 30 days; the assistant needs it only while answering).
const MediaOwnerTTL = 7 * 24 * time.Hour

var mediaIDRe = regexp.MustCompile(`^[0-9A-Za-z_-]{1,128}$`)

// recordMediaOwner binds an inbound WhatsApp media id to its tenant so the
// internal media endpoint can enforce tenant isolation (R4).
func (a *App) recordMediaOwner(ctx context.Context, tenantID, mediaID string) error {
	if !mediaIDRe.MatchString(mediaID) {
		return nil
	}
	h := sha256.Sum256([]byte(mediaID))
	_, _, err := a.Store.Insert(ctx, tables.IdempotencyKeys, ports.Row{"key": "wamedia:" + mediaID, "method": "WAMEDIA", "path": "/internal/v1/whatsapp/media",
		"tenant_id": tenantID, "request_hash": hex.EncodeToString(h[:]), "response_status": int64(200), "expires_at": a.Now().Add(MediaOwnerTTL)},
		ports.InsertOpts{DoNothing: true})
	return err
}

// MediaContent is a fetched inbound media object.
type MediaContent struct {
	Body io.ReadCloser
	Mime string
	Size int64
}

// FetchInboundMedia streams an inbound WhatsApp media object for ai-brain
// (GET /internal/v1/whatsapp/media/{media_id}, X-WM-Tenant-Id). The media id
// must have arrived for that tenant; anything else is 404.
func (a *App) FetchInboundMedia(ctx context.Context, tenantID, mediaID string) (MediaContent, error) {
	var out MediaContent
	tn, err := ids.Normalize(tenantID)
	if err != nil {
		return out, problem.Validation("tenant_id", "X-WM-Tenant-Id must be a UUID")
	}
	if !mediaIDRe.MatchString(mediaID) {
		return out, problem.NotFound("media")
	}
	sys := WithPrincipal(ctx, SystemPrincipal())
	n, err := a.Store.Count(sys, tables.IdempotencyKeys, ports.Query{TenantIDs: []string{tn}, Filters: []ports.Filter{{Col: "key", Op: ports.OpEq, Val: "wamedia:" + mediaID},
		{Col: "method", Op: ports.OpEq, Val: "WAMEDIA"}, {Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}})
	if err != nil {
		return out, a.StoreErr(err, "media")
	}
	if n == 0 {
		return out, problem.NotFound("media")
	}
	if a.Media == nil {
		return out, problem.Unavailable("WhatsApp media download is not configured", nil)
	}
	body, mime, size, err := a.Media.FetchMedia(ctx, mediaID)
	if err != nil {
		var pe *problem.Error
		if errors.As(err, &pe) {
			return out, err
		}
		return out, problem.Unavailable("media download failed", err)
	}
	return MediaContent{Body: body, Mime: mime, Size: size}, nil
}

// markOptOut honours STOP (N05): the profile stops receiving WhatsApp alerts
// (notifier falls back to SMS/push) and tenant admins are notified in-app.
func (a *App) markOptOut(ctx context.Context, userID, why string) error {
	if userID == "" || userID == SystemUserID {
		return nil
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: userID}, {Col: "whatsapp_opted_out_at", Op: ports.OpIsNull}}},
			ports.Row{"whatsapp_opted_out_at": a.Now()})
		if err != nil || len(rows) == 0 {
			return err
		}
		name := orDefault(rows[0].Str("full_name"), "A user")
		ms, err := a.Store.Find(ctx, tables.Memberships, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "user_id", Op: ports.OpEq, Val: userID}, {Col: "revoked_at", Op: ports.OpIsNull}, {Col: "tenant_id", Op: ports.OpNotNull}}})
		if err != nil {
			return err
		}
		seen := map[string]bool{}
		for _, m := range ms {
			t := m.Str("tenant_id")
			if seen[t] {
				continue
			}
			seen[t] = true
			if err := a.Audit(ctx, AuditEntry{TenantID: t, Action: "notification.opt_out", ResourceType: "profiles", ResourceID: userID, Details: map[string]any{"why": why}}); err != nil {
				return err
			}
			admins, err := a.usersWithRoles(ctx, t, "", []string{"tenant_owner", "tenant_admin"})
			if err != nil {
				return err
			}
			title, body := a.Text.Render(domain.TemplateOptOut, nil, map[string]string{"user": name})
			for _, ad := range admins {
				if _, _, err := a.Store.Insert(ctx, tables.NotificationsInbox, ports.Row{"tenant_id": t, "user_id": ad, "kind": "system",
					"title": map[string]any{"en": title.En, "ta": title.Ta}, "body": map[string]any{"en": body.En, "ta": body.Ta}}, ports.InsertOpts{}); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// HandleWhatsAppStatuses records WhatsApp delivery callbacks against alert
// deliveries and marks numbers invalid on permanent failures (N05).
func (a *App) HandleWhatsAppStatuses(ctx context.Context, sts []whatsapp.Status) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	for _, s := range sts {
		prev, err := a.Store.Find(ctx, tables.AlertDeliveries, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "provider_message_id", Op: ports.OpEq, Val: s.WAMessageID}}, Limit: 1})
		if err != nil || len(prev) == 0 {
			continue
		}
		p := prev[0]
		st := s.Status
		if st != "sent" && st != "delivered" && st != "read" && st != "failed" {
			continue
		}
		row := ports.Row{"alert_id": p.Str("alert_id"), "tenant_id": p.Str("tenant_id"), "channel": "whatsapp", "provider": "meta", "provider_message_id": s.WAMessageID,
			"status": st, "attempt": p.Int("attempt"), "at": s.Timestamp}
		if u := p.Str("recipient_user_id"); u != "" {
			row["recipient_user_id"] = u
		}
		if s.ErrorCode != 0 {
			row["error"] = fmt.Sprintf("%d %s", s.ErrorCode, s.ErrorTitle)
		}
		_, inserted, _ := a.Store.Insert(ctx, tables.AlertDeliveries, row, ports.InsertOpts{DoNothing: true})
		if inserted && st == "delivered" {
			a.observeDeliveryLatency(ctx, p.Str("tenant_id"), p.Str("alert_id"), "whatsapp", s.Timestamp)
		}
		// 131026: message undeliverable (not a WhatsApp user / invalid number)
		if st == "failed" && (s.ErrorCode == 131026 || s.ErrorCode == 131021) && p.Str("recipient_user_id") != "" {
			_, _ = a.Store.Update(ctx, tables.Profiles, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: p.Str("recipient_user_id")}, {Col: "phone_invalid_at", Op: ports.OpIsNull}}},
				ports.Row{"phone_invalid_at": a.Now()})
		}
	}
}
