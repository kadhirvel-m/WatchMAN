// Package streamgw is the gateway's client for stream-gateway internal HTTP
// (contracts §2): live snapshots from the shard that owns the camera
// (fnv1a32(lower(camera_id)) % N, contract v1.1 R9), with the internal bearer (R5).
package streamgw

import (
	"context"
	"fmt"
	"hash/fnv"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Client fetches snapshots.
type Client struct {
	// URLTemplate is e.g. http://stream-gateway-{shard}.stream-gateway-headless:8090
	// ("{shard}" optional for a single replica).
	URLTemplate string
	Shards      int
	Token       string
	HTTP        *http.Client
	MaxBytes    int64
}

// New returns a client with bounded timeouts.
func New(tmpl string, shards int, token string) *Client {
	return &Client{URLTemplate: strings.TrimSuffix(tmpl, "/"), Shards: shards, Token: token, HTTP: &http.Client{Timeout: 10 * time.Second}, MaxBytes: 5 << 20}
}

// Shard returns the owning stream-gateway replica for a camera.
func Shard(cameraID string, n int) int {
	if n <= 1 {
		return 0
	}
	h := fnv.New32a()
	_, _ = h.Write([]byte(strings.ToLower(strings.TrimSpace(cameraID))))
	return int(h.Sum32() % uint32(n))
}

// BaseURL returns the shard base URL for a camera.
func (c *Client) BaseURL(cameraID string) string {
	return strings.ReplaceAll(c.URLTemplate, "{shard}", strconv.Itoa(Shard(cameraID, c.Shards)))
}

// Contract §2 (stream-gateway internal HTTP): the snapshot route and the
// frame-timestamp header. Pinned by TestStreamGatewayContract against
// services/stream-gateway/src/http.rs.
const (
	SnapshotPathFmt = "/v1/cameras/%s/snapshot.jpg"
	FrameTsHeader   = "X-WM-Frame-Ts"
	TenantHeader    = "X-WM-Tenant-Id"
)

// Snapshot implements ports.SnapshotSource:
// GET /v1/cameras/{camera_id}/snapshot.jpg?quality=sub|main on the owning
// shard; the frame capture time comes from X-WM-Frame-Ts (RFC 3339, ms).
func (c *Client) Snapshot(ctx context.Context, tenantID, cameraID, quality string) ([]byte, time.Time, error) {
	if quality != "main" {
		quality = "sub"
	}
	u := c.BaseURL(cameraID) + fmt.Sprintf(SnapshotPathFmt, url.PathEscape(cameraID)) + "?quality=" + quality
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, time.Time{}, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Accept", "image/jpeg")
	if tenantID != "" {
		req.Header.Set(TenantHeader, tenantID)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("stream-gateway: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, time.Time{}, fmt.Errorf("stream-gateway snapshot: status %d", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "" && !strings.HasPrefix(ct, "image/jpeg") {
		return nil, time.Time{}, fmt.Errorf("stream-gateway snapshot: unexpected content type %q", ct)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, c.MaxBytes+1))
	if err != nil {
		return nil, time.Time{}, err
	}
	if int64(len(b)) > c.MaxBytes {
		return nil, time.Time{}, fmt.Errorf("stream-gateway snapshot too large")
	}
	at := time.Now().UTC()
	if ts := resp.Header.Get(FrameTsHeader); ts != "" {
		if t, err := time.Parse(time.RFC3339Nano, ts); err == nil {
			at = t.UTC()
		}
	}
	return b, at, nil
}
