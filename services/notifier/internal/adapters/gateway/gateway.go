// Package gateway calls the gateway's internal control endpoint
// (POST /internal/v1/actions, contracts/additions/ai-brain.md §4) for actions
// the notifier initiates: BL-13 automatic deterrence.
package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/watchman/notifier/internal/ports"
)

// Client implements ports.Commands.
type Client struct {
	BaseURL string
	Token   string
	HTTP    *http.Client
	Now     func() time.Time
}

// New builds a client with a 10 s timeout.
func New(base, token string) *Client {
	return &Client{BaseURL: strings.TrimSuffix(base, "/"), Token: token, HTTP: &http.Client{Timeout: 10 * time.Second}, Now: time.Now}
}

type response struct {
	Status string `json:"status"`
	Error  *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

// TriggerDeterrence posts kind=deterrence.trigger. It returns the gateway
// status (applied|noop|rejected) or "unavailable" when the endpoint does not
// exist yet (404/405/501, permanent). 5xx and transport errors are retryable.
func (c *Client) TriggerDeterrence(ctx context.Context, r ports.DeterrenceRequest) (string, error) {
	params := map[string]any{"trigger": r.Trigger}
	if len(r.OutputIDs) > 0 {
		params["output_ids"] = r.OutputIDs
	}
	if r.MessageKey != "" {
		params["message_key"] = r.MessageKey
	}
	body := map[string]any{"schema_version": 1, "action_id": r.ActionID, "tenant_id": r.TenantID, "actor_user_id": nil, "source": "system",
		"kind": "deterrence.trigger", "site_id": r.SiteID, "alert_id": r.AlertID, "params": params, "confirmed": true,
		"reason": truncate(r.Reason, 500), "requested_at": c.Now().UTC().Format(time.RFC3339Nano)}
	if r.CameraID != "" {
		body["camera_id"] = r.CameraID
	}
	b, err := json.Marshal(body)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/internal/v1/actions", bytes.NewReader(b))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("X-WM-Tenant-Id", r.TenantID)
	req.Header.Set("Idempotency-Key", r.ActionID)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", &ports.ProviderError{Provider: "gateway", Code: "transport", Message: err.Error()}
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	switch {
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed || resp.StatusCode == http.StatusNotImplemented:
		return "unavailable", nil
	case resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests:
		return "", &ports.ProviderError{Provider: "gateway", Code: fmt.Sprint(resp.StatusCode), Message: truncate(string(raw), 300)}
	case resp.StatusCode >= 400:
		return "rejected", nil
	}
	var out response
	if err := json.Unmarshal(raw, &out); err != nil || out.Status == "" {
		return "", &ports.ProviderError{Provider: "gateway", Code: "bad_response", Message: "unparseable action response", Permanent: true}
	}
	return out.Status, nil
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}
