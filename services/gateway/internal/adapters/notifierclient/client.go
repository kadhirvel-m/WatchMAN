// Package notifierclient calls the notifier's internal API (Bearer
// WM_INTERNAL_API_TOKEN). It implements ports.ShareSender with
// POST /internal/v1/shares/whatsapp (template shipment_proof).
package notifierclient

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/ports"
)

// Client is the notifier internal API client.
type Client struct {
	Base, Token string
	HTTP        *http.Client
}

// New returns a client; nil when base is empty.
func New(base, token string) *Client {
	if strings.TrimSpace(base) == "" {
		return nil
	}
	return &Client{Base: strings.TrimSuffix(base, "/"), Token: token, HTTP: &http.Client{Timeout: 15 * time.Second}}
}

type shareReq struct {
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

// SendShipmentProof implements ports.ShareSender.
func (c *Client) SendShipmentProof(ctx context.Context, m ports.ShipmentProofMessage) (string, error) {
	body, err := json.Marshal(shareReq{TenantID: m.TenantID, ShareID: m.ShareID, To: m.Phone, ContactName: m.ContactName, Locale: m.Locale,
		Reference: m.Reference, SiteName: m.SiteName, URL: m.URL, ExpiresAt: m.ExpiresAt.UTC()})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.Base+"/internal/v1/shares/whatsapp", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Idempotency-Key", "share:"+m.ShareID)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", fmt.Errorf("notifier: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	var out struct {
		MessageID string `json:"message_id"`
		Detail    string `json:"detail"`
		Error     string `json:"error"`
	}
	_ = json.Unmarshal(b, &out)
	if resp.StatusCode/100 != 2 {
		msg := out.Detail
		if msg == "" {
			msg = out.Error
		}
		return "", fmt.Errorf("notifier: HTTP %d %s", resp.StatusCode, msg)
	}
	return out.MessageID, nil
}
