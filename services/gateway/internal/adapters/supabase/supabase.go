// Package supabase adapts Supabase Storage (signed URLs) and Auth admin
// (invitations) over HTTPS using the service-role key (cluster-internal only).
package supabase

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/ports"
)

// Client talks to Supabase REST endpoints.
type Client struct {
	BaseURL    string
	ServiceKey string
	HTTP       *http.Client
}

// New returns a client with sane timeouts.
func New(base, key string) *Client {
	return &Client{BaseURL: strings.TrimSuffix(base, "/"), ServiceKey: key, HTTP: &http.Client{Timeout: 10 * time.Second}}
}

func (c *Client) do(ctx context.Context, method, path string, body any, out any) (int, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+path, rd)
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.ServiceKey)
	req.Header.Set("apikey", c.ServiceKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return 0, err
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return resp.StatusCode, fmt.Errorf("supabase %s %s: status %d", method, path, resp.StatusCode)
	}
	if out != nil {
		if err := json.Unmarshal(b, out); err != nil {
			return resp.StatusCode, err
		}
	}
	return resp.StatusCode, nil
}

// isRelativePath reports whether s is a path-absolute reference ("/x") and not
// a network-path reference ("//host", "/\\host") that would change the host.
func isRelativePath(s string) bool {
	return strings.HasPrefix(s, "/") && !strings.HasPrefix(s, "//") && !strings.HasPrefix(s, "/\\")
}

func escapeKey(key string) string {
	parts := strings.Split(key, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

// SignedURL implements ports.ObjectSigner.
func (c *Client) SignedURL(ctx context.Context, bucket, key string, ttl time.Duration) (string, error) {
	if strings.Contains(key, "..") || key == "" {
		return "", errors.New("invalid object key")
	}
	var out struct {
		SignedURL string `json:"signedURL"`
	}
	if _, err := c.do(ctx, http.MethodPost, "/storage/v1/object/sign/"+url.PathEscape(bucket)+"/"+escapeKey(key), map[string]any{"expiresIn": int(ttl.Seconds())}, &out); err != nil {
		return "", err
	}
	if out.SignedURL == "" {
		return "", errors.New("supabase returned no signed url")
	}
	if isRelativePath(out.SignedURL) {
		return c.BaseURL + "/storage/v1" + out.SignedURL, nil
	}
	if u, err := url.Parse(out.SignedURL); err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
		return out.SignedURL, nil
	}
	// anything else, e.g. a "//host" or "/\host" network-path reference, is rejected
	return "", errors.New("supabase returned an invalid signed url")
}

// InviteUser implements ports.IdentityProvider: email → /auth/v1/invite,
// phone-only → admin create user (OTP sign-in later).
func (c *Client) InviteUser(ctx context.Context, email, phone, fullName, redirectTo string) (string, error) {
	var out struct {
		ID string `json:"id"`
	}
	meta := map[string]any{"full_name": fullName}
	if email != "" {
		body := map[string]any{"email": email, "data": meta}
		path := "/auth/v1/invite"
		if redirectTo != "" {
			path += "?redirect_to=" + url.QueryEscape(redirectTo)
		}
		if _, err := c.do(ctx, http.MethodPost, path, body, &out); err != nil {
			return "", err
		}
		return out.ID, nil
	}
	body := map[string]any{"phone": phone, "phone_confirm": false, "user_metadata": meta}
	if _, err := c.do(ctx, http.MethodPost, "/auth/v1/admin/users", body, &out); err != nil {
		return "", err
	}
	return out.ID, nil
}

// Ping checks reachability of the Auth health endpoint.
func (c *Client) Ping(ctx context.Context) error {
	_, err := c.do(ctx, http.MethodGet, "/auth/v1/health", nil, nil)
	return err
}

// DeleteObjects implements ports.ObjectDeleter (bulk delete by prefixes).
func (c *Client) DeleteObjects(ctx context.Context, bucket string, keys []string) error {
	for _, k := range keys {
		if strings.Contains(k, "..") || k == "" {
			return errors.New("invalid object key")
		}
	}
	_, err := c.do(ctx, http.MethodDelete, "/storage/v1/object/"+url.PathEscape(bucket), map[string]any{"prefixes": keys}, nil)
	return err
}

// Upload implements ports.ObjectUploader (POST /storage/v1/object/{bucket}/{key}, no upsert).
func (c *Client) Upload(ctx context.Context, bucket, key, contentType string, data []byte) error {
	if strings.Contains(key, "..") || key == "" || strings.HasPrefix(key, "/") {
		return errors.New("invalid object key")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/storage/v1/object/"+url.PathEscape(bucket)+"/"+escapeKey(key), bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.ServiceKey)
	req.Header.Set("apikey", c.ServiceKey)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("x-upsert", "false")
	req.Header.Set("Cache-Control", "max-age=0, private")
	hc := *c.HTTP
	if hc.Timeout < 60*time.Second {
		hc.Timeout = 60 * time.Second
	}
	resp, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode == http.StatusConflict || (resp.StatusCode == http.StatusBadRequest && (bytes.Contains(rb, []byte(`"409"`)) || bytes.Contains(rb, []byte("Duplicate")))) {
		return ports.ErrObjectExists
	}
	if resp.StatusCode >= 300 {
		return fmt.Errorf("supabase upload %s: status %d", bucket, resp.StatusCode)
	}
	return nil
}

// Download implements ports.ObjectDownloader
// (GET /storage/v1/object/authenticated/{bucket}/{key}, service role).
func (c *Client) Download(ctx context.Context, bucket, key string, maxBytes int64) ([]byte, error) {
	if strings.Contains(key, "..") || key == "" || strings.HasPrefix(key, "/") {
		return nil, errors.New("invalid object key")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/storage/v1/object/authenticated/"+url.PathEscape(bucket)+"/"+escapeKey(key), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.ServiceKey)
	req.Header.Set("apikey", c.ServiceKey)
	hc := *c.HTTP
	if hc.Timeout < 60*time.Second {
		hc.Timeout = 60 * time.Second
	}
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusBadRequest {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, ports.ErrNotFound
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("supabase download %s: status %d", bucket, resp.StatusCode)
	}
	if maxBytes <= 0 {
		maxBytes = 64 << 20
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > maxBytes {
		return nil, errors.New("object too large")
	}
	return b, nil
}
