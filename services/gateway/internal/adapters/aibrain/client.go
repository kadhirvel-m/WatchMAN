// Package aibrain is the gateway's client for ai-brain internal HTTP
// (contracts §3): POST /v1/assistant/query with the internal bearer token (R5).
package aibrain

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
)

// Client calls ai-brain.
type Client struct {
	BaseURL string
	Token   string // WM_INTERNAL_API_TOKEN
	HTTP    *http.Client
}

// New returns a client with a bounded timeout.
func New(base, token string) *Client {
	return &Client{BaseURL: base, Token: token, HTTP: &http.Client{Timeout: 45 * time.Second}}
}

// AssistantQuery implements ports.AssistantClient.
func (c *Client) AssistantQuery(ctx context.Context, r ports.AssistantRequest) (ports.AssistantResponse, error) {
	var out ports.AssistantResponse
	b, err := json.Marshal(r)
	if err != nil {
		return out, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/assistant/query", bytes.NewReader(b))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("X-WM-Tenant-Id", r.TenantID)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return out, fmt.Errorf("ai-brain: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return out, fmt.Errorf("ai-brain: %w", err)
	}
	switch {
	case resp.StatusCode == http.StatusTooManyRequests:
		return out, &problem.Error{Kind: problem.KindRateLimited, Code: "assistant_rate_limited", Detail: "assistant rate limit reached; try again shortly"}
	case resp.StatusCode == http.StatusUnprocessableEntity || resp.StatusCode == http.StatusBadRequest:
		return out, problem.Validation("assistant_rejected", "the assistant could not process this question")
	case resp.StatusCode == http.StatusForbidden:
		return out, problem.Forbidden("assistant access denied")
	case resp.StatusCode >= 300:
		return out, fmt.Errorf("ai-brain: status %d", resp.StatusCode)
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return out, fmt.Errorf("ai-brain: invalid response: %w", err)
	}
	return out, nil
}

// TestProvider implements ports.AIProviderTester: POST /v1/providers/test with
// the internal bearer. ai-brain answers {provider, ok, latency_ms?, error?}; a
// provider failure is a 200 with ok=false, not an error.
func (c *Client) TestProvider(ctx context.Context, provider, capability, model string) (map[string]any, error) {
	in := map[string]any{"provider": provider}
	if capability != "" {
		in["capability"] = capability
	}
	if model != "" {
		in["model"] = model
	}
	b, err := json.Marshal(in)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/providers/test", bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.Token)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("ai-brain: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 256<<10))
	if err != nil {
		return nil, fmt.Errorf("ai-brain: %w", err)
	}
	switch {
	case resp.StatusCode == http.StatusUnprocessableEntity || resp.StatusCode == http.StatusBadRequest:
		return nil, problem.Validation("provider_test_rejected", "ai-brain rejected the test request (unknown capability or model)")
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return nil, fmt.Errorf("ai-brain provider test: unauthorized (check WM_INTERNAL_API_TOKEN)")
	case resp.StatusCode >= 300:
		return nil, fmt.Errorf("ai-brain provider test: status %d", resp.StatusCode)
	}
	var out map[string]any
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("ai-brain: invalid response: %w", err)
	}
	return out, nil
}
