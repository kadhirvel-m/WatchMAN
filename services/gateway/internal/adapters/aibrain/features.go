package aibrain

// ai-brain feature endpoints (contracts/additions/ai-brain.md): POST
// /v1/rules/compile (BL-11), /v1/evidence/narrative (FIR / narrative draft)
// and /v1/search (hybrid NL + appearance search). Internal bearer (R5) and
// X-WM-Tenant-Id equal to the body tenant_id, which the gateway always takes
// from the authenticated principal (A03).

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
)

func (c *Client) post(ctx context.Context, path string, body map[string]any) (int, map[string]any, error) {
	b, err := json.Marshal(body)
	if err != nil {
		return 0, nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+path, bytes.NewReader(b))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.Token)
	if t, ok := body["tenant_id"].(string); ok {
		req.Header.Set("X-WM-Tenant-Id", t)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("ai-brain: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return resp.StatusCode, nil, fmt.Errorf("ai-brain: %w", err)
	}
	out := map[string]any{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &out); err != nil {
			return resp.StatusCode, nil, fmt.Errorf("ai-brain %s: invalid JSON (status %d)", path, resp.StatusCode)
		}
	}
	return resp.StatusCode, out, nil
}

// CompileRule implements ports.AIFeatures.
func (c *Client) CompileRule(ctx context.Context, body map[string]any) (int, map[string]any, error) {
	return c.post(ctx, "/v1/rules/compile", body)
}

// EvidenceNarrative implements ports.AIFeatures.
func (c *Client) EvidenceNarrative(ctx context.Context, body map[string]any) (int, map[string]any, error) {
	return c.post(ctx, "/v1/evidence/narrative", body)
}

// Search implements ports.AIFeatures.
func (c *Client) Search(ctx context.Context, body map[string]any) (int, map[string]any, error) {
	return c.post(ctx, "/v1/search", body)
}
