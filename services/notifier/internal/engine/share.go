package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/watchman/notifier/internal/platform/logx"
	"github.com/watchman/notifier/internal/ports"
)

// Share errors (mapped to HTTP statuses by httpapi).
var (
	ErrShareInvalid     = errors.New("invalid share request")
	ErrShareUnavailable = errors.New("whatsapp not configured")
)

var (
	reE164 = regexp.MustCompile(`^\+[1-9][0-9]{7,14}$`)
	reUUID = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

// ShareRequest is POST /internal/v1/shares/whatsapp (gateway → notifier,
// v1.2.1): a shipment proof link sent as the shipment_proof template.
type ShareRequest struct {
	TenantID    string    `json:"tenant_id"`
	ShareID     string    `json:"share_id"`
	To          string    `json:"to"`
	ContactName string    `json:"contact_name"`
	Locale      string    `json:"locale"`
	Reference   string    `json:"reference"`
	SiteName    string    `json:"site_name"`
	URL         string    `json:"url"`
	ExpiresAt   time.Time `json:"expires_at"`
}

// ShareResult is the answer.
type ShareResult struct {
	Status    string `json:"status"` // sent | duplicate
	MessageID string `json:"message_id,omitempty"`
}

// SendShipmentProof validates and sends one share (idempotent on share_id).
func (e *Engine) SendShipmentProof(ctx context.Context, raw []byte) (ShareResult, error) {
	var r ShareRequest
	if err := json.Unmarshal(raw, &r); err != nil {
		return ShareResult{}, fmt.Errorf("%w: %v", ErrShareInvalid, err)
	}
	u, err := url.Parse(r.URL)
	switch {
	case !reUUID.MatchString(r.TenantID), !reUUID.MatchString(r.ShareID):
		return ShareResult{}, fmt.Errorf("%w: tenant_id and share_id must be UUIDs", ErrShareInvalid)
	case !reE164.MatchString(r.To):
		return ShareResult{}, fmt.Errorf("%w: to must be E.164", ErrShareInvalid)
	case err != nil || u.Scheme != "https" || u.Host == "":
		return ShareResult{}, fmt.Errorf("%w: url must be https", ErrShareInvalid)
	case strings.TrimSpace(r.ContactName) == "":
		return ShareResult{}, fmt.Errorf("%w: contact_name required", ErrShareInvalid)
	}
	if e.WA == nil {
		return ShareResult{}, ErrShareUnavailable
	}
	tpl, ok := e.Cat.WhatsApp["shipment_proof"]
	if !ok {
		return ShareResult{}, ErrShareUnavailable
	}
	first, err := e.State.FirstSeen(ctx, "share:"+strings.ToLower(r.ShareID), 7*24*time.Hour)
	if err != nil {
		return ShareResult{}, err
	}
	if !first {
		return ShareResult{Status: "duplicate"}, nil
	}
	lang := "en"
	if r.Locale == "ta" {
		lang = "ta"
	}
	dash := func(s string) string {
		if strings.TrimSpace(s) == "" {
			return "-"
		}
		return clip(s, 60)
	}
	exp := "-"
	if !r.ExpiresAt.IsZero() {
		exp = r.ExpiresAt.In(ist).Format("02 Jan 2006, 03:04 PM") + " IST"
	}
	id, err := e.WA.SendTemplate(ctx, ports.TemplateMessage{To: r.To, Name: tpl.Name, Language: lang,
		BodyParams: []string{dash(r.ContactName), dash(r.Reference), dash(r.SiteName), r.URL, exp}})
	if err != nil {
		return ShareResult{}, err
	}
	e.Log.InfoContext(ctx, "shipment proof sent", "tenant_id", logx.Safe(r.TenantID), "share_id", logx.Safe(r.ShareID), "to", maskTail(logx.Safe(r.To)))
	return ShareResult{Status: "sent", MessageID: id}, nil
}

func maskTail(p string) string {
	if len(p) <= 4 {
		return "****"
	}
	return strings.Repeat("*", len(p)-4) + p[len(p)-4:]
}
