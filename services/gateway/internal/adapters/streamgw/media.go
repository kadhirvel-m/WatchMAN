package streamgw

// stream-gateway media / control API (contract v1.2 §4.7, services/stream-gateway/src/media_http.rs):
// live sessions, recordings, playback, site arm state, bandwidth budget,
// recorder health and fleet status. The gateway only ever talks to the fixed
// shard URL template (never a tenant-supplied host: no SSRF surface).

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
)

// Media API paths (pinned by TestStreamGatewayMediaContract).
const (
	LiveSessionsPathFmt = "/v1/cameras/%s/live-sessions"
	LiveSessionPathFmt  = "/v1/cameras/%s/live-sessions/%s"
	RecordingsPathFmt   = "/v1/cameras/%s/recordings"
	PlaybackPathFmt     = "/v1/cameras/%s/playback"
	ArmStatePathFmt     = "/v1/sites/%s/arm-state"
	BudgetPathFmt       = "/v1/sites/%s/bandwidth-budget"
	RecorderHealthFmt   = "/v1/recorders/%s/health"
	MediaPathPrefix     = "/v1/media/"
)

func (c *Client) shardURL(i int) string {
	return strings.ReplaceAll(c.URLTemplate, "{shard}", strconv.Itoa(i))
}

func (c *Client) call(ctx context.Context, base, method, path, tenantID string, body any) (int, []byte, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, rd)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if tenantID != "" {
		req.Header.Set(TenantHeader, tenantID)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("stream-gateway: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	return resp.StatusCode, b, err
}

func decodeObj(status int, b []byte, what string) (map[string]any, error) {
	switch {
	case status == http.StatusNotFound:
		return nil, ports.ErrUpstreamNotFound
	case status == http.StatusServiceUnavailable || status == http.StatusTooManyRequests:
		return nil, &problem.Error{Kind: problem.KindUnavailable, Code: "stream_gateway_busy", Detail: what + ": stream-gateway is at capacity; try again in a few seconds"}
	case status == http.StatusBadRequest || status == http.StatusUnprocessableEntity:
		var p struct {
			Detail string `json:"detail"`
		}
		_ = json.Unmarshal(b, &p)
		return nil, problem.Validation("stream_gateway_rejected", what+": "+truncate(p.Detail, 200))
	case status < 200 || status >= 300:
		return nil, fmt.Errorf("stream-gateway %s: status %d", what, status)
	}
	out := map[string]any{}
	if len(b) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, fmt.Errorf("stream-gateway %s: %w", what, err)
	}
	return out, nil
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// CreateLiveSession implements ports.MediaGateway.
func (c *Client) CreateLiveSession(ctx context.Context, tenantID, cameraID string, body map[string]any) (map[string]any, error) {
	st, b, err := c.call(ctx, c.BaseURL(cameraID), http.MethodPost, fmt.Sprintf(LiveSessionsPathFmt, url.PathEscape(cameraID)), tenantID, body)
	if err != nil {
		return nil, err
	}
	return decodeObj(st, b, "live session")
}

// CloseLiveSession implements ports.MediaGateway.
func (c *Client) CloseLiveSession(ctx context.Context, tenantID, cameraID, sessionID string) error {
	st, _, err := c.call(ctx, c.BaseURL(cameraID), http.MethodDelete, fmt.Sprintf(LiveSessionPathFmt, url.PathEscape(cameraID), url.PathEscape(sessionID)), tenantID, nil)
	if err != nil {
		return err
	}
	if st == http.StatusNotFound {
		return ports.ErrUpstreamNotFound
	}
	if st != http.StatusNoContent && st != http.StatusOK {
		return fmt.Errorf("stream-gateway close live session: status %d", st)
	}
	return nil
}

// Recordings implements ports.MediaGateway.
func (c *Client) Recordings(ctx context.Context, tenantID, cameraID string, from, to time.Time) (map[string]any, error) {
	q := url.Values{"from": {from.UTC().Format(time.RFC3339)}, "to": {to.UTC().Format(time.RFC3339)}}
	st, b, err := c.call(ctx, c.BaseURL(cameraID), http.MethodGet, fmt.Sprintf(RecordingsPathFmt, url.PathEscape(cameraID))+"?"+q.Encode(), tenantID, nil)
	if err != nil {
		return nil, err
	}
	return decodeObj(st, b, "recordings")
}

// CreatePlayback implements ports.MediaGateway.
func (c *Client) CreatePlayback(ctx context.Context, tenantID, cameraID string, body map[string]any) (map[string]any, error) {
	st, b, err := c.call(ctx, c.BaseURL(cameraID), http.MethodPost, fmt.Sprintf(PlaybackPathFmt, url.PathEscape(cameraID)), tenantID, body)
	if err != nil {
		return nil, err
	}
	return decodeObj(st, b, "playback")
}

func (c *Client) shards() int {
	if c.Shards <= 1 {
		return 1
	}
	return c.Shards
}

// fanOut PUTs body to every shard; shards without cameras of the site answer
// 404 and are skipped. Returns how many shards accepted.
func (c *Client) fanOut(ctx context.Context, tenantID, path string, body map[string]any) (int, error) {
	ok := 0
	var last error
	for i := 0; i < c.shards(); i++ {
		st, _, err := c.call(ctx, c.shardURL(i), http.MethodPut, path, tenantID, body)
		switch {
		case err != nil:
			last = err
		case st == http.StatusNotFound:
		case st >= 200 && st < 300:
			ok++
		default:
			last = fmt.Errorf("stream-gateway shard %d: status %d", i, st)
		}
	}
	if ok == 0 && last != nil {
		return 0, last
	}
	return ok, nil
}

// SetArmState implements ports.MediaGateway (PUT /v1/sites/{id}/arm-state on every shard).
func (c *Client) SetArmState(ctx context.Context, tenantID, siteID string, body map[string]any) (int, error) {
	return c.fanOut(ctx, tenantID, fmt.Sprintf(ArmStatePathFmt, url.PathEscape(siteID)), body)
}

// SetBandwidthBudget implements ports.MediaGateway (PUT /v1/sites/{id}/bandwidth-budget on every shard).
func (c *Client) SetBandwidthBudget(ctx context.Context, tenantID, siteID string, body map[string]any) (int, error) {
	return c.fanOut(ctx, tenantID, fmt.Sprintf(BudgetPathFmt, url.PathEscape(siteID)), body)
}

// RecorderHealth implements ports.MediaGateway: the shard that polls the recorder answers.
func (c *Client) RecorderHealth(ctx context.Context, tenantID, recorderID string) (map[string]any, error) {
	last := ports.ErrUpstreamNotFound
	for i := 0; i < c.shards(); i++ {
		st, b, err := c.call(ctx, c.shardURL(i), http.MethodGet, fmt.Sprintf(RecorderHealthFmt, url.PathEscape(recorderID)), tenantID, nil)
		if err != nil {
			last = err
			continue
		}
		if st == http.StatusNotFound || st == http.StatusMisdirectedRequest || st == http.StatusServiceUnavailable {
			continue // another shard polls it (421) or it was not polled yet (503)
		}
		return decodeObj(st, b, "recorder health")
	}
	return nil, last
}

// Fleet implements ports.MediaGateway: per shard /v1/cameras + reachability.
func (c *Client) Fleet(ctx context.Context) ([]map[string]any, error) {
	out := make([]map[string]any, 0, c.shards())
	for i := 0; i < c.shards(); i++ {
		base := c.shardURL(i)
		row := map[string]any{"index": i, "instance": "stream-gateway-" + strconv.Itoa(i), "status": "down", "cameras": 0, "cameras_online": 0}
		st, b, err := c.call(ctx, base, http.MethodGet, "/v1/cameras", "", nil)
		if err == nil && st == http.StatusOK {
			var list struct {
				Cameras []map[string]any `json:"cameras"`
			}
			if json.Unmarshal(b, &list) != nil || list.Cameras == nil {
				var arr []map[string]any
				if json.Unmarshal(b, &arr) == nil {
					list.Cameras = arr
				}
			}
			online := 0
			for _, cam := range list.Cameras {
				s, _ := cam["state"].(string)
				if s == "" {
					s, _ = cam["status"].(string)
				}
				if s == "online" || s == "streaming" || s == "running" {
					online++
				}
			}
			row["cameras"], row["cameras_online"] = len(list.Cameras), online
			row["status"] = "ok"
			if len(list.Cameras) > 0 && online*2 < len(list.Cameras) {
				row["status"] = "degraded"
			}
			row["last_seen_at"] = time.Now().UTC()
		}
		out = append(out, row)
	}
	return out, nil
}

// EscrowHintFmt is POST /v1/cameras/{id}/escrow/hints (stream-gateway.md §2).
const EscrowHintFmt = "/v1/cameras/%s/escrow/hints"

// EscrowHint implements ports.MediaGateway on the camera's owning shard.
func (c *Client) EscrowHint(ctx context.Context, tenantID, cameraID string, body map[string]any) (map[string]any, error) {
	st, b, err := c.call(ctx, c.BaseURL(cameraID), http.MethodPost, fmt.Sprintf(EscrowHintFmt, url.PathEscape(cameraID)), tenantID, body)
	if err != nil {
		return nil, err
	}
	return decodeObj(st, b, "escrow hint")
}

// MediaUpstream implements ports.MediaGateway.
func (c *Client) MediaUpstream(cameraID string) string { return c.BaseURL(cameraID) }

// InternalToken implements ports.MediaGateway.
func (c *Client) InternalToken() string { return c.Token }
