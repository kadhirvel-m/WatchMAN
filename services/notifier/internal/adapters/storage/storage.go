// Package storage fetches alert media over HTTPS (signed URLs) and signs
// Supabase Storage keys for assistant replies.
package storage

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
)

// Client implements ports.Media.
type Client struct {
	SupabaseURL string
	ServiceKey  string
	HTTP        *http.Client
	// AllowedHosts restricts fetches (SSRF guard); empty = only SupabaseURL host.
	AllowedHosts []string
}

// New returns a client.
func New(base, key string) *Client {
	return &Client{SupabaseURL: strings.TrimSuffix(base, "/"), ServiceKey: key, HTTP: &http.Client{Timeout: 15 * time.Second}}
}

func (c *Client) allowed(u *url.URL) bool {
	if u.Scheme != "https" && u.Scheme != "http" {
		return false
	}
	hosts := c.AllowedHosts
	if len(hosts) == 0 && c.SupabaseURL != "" {
		if su, err := url.Parse(c.SupabaseURL); err == nil {
			hosts = []string{su.Host}
		}
	}
	for _, h := range hosts {
		if strings.EqualFold(u.Host, h) {
			return true
		}
	}
	return false
}

// Fetch implements ports.Media with a size cap.
func (c *Client) Fetch(ctx context.Context, raw string, maxBytes int64) ([]byte, string, error) {
	u, err := url.Parse(raw)
	if err != nil || !c.allowed(u) {
		return nil, "", errors.New("media url not allowed")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, "", err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("media fetch: status %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, "", err
	}
	if int64(len(b)) > maxBytes {
		return nil, "", errors.New("media too large")
	}
	mime := resp.Header.Get("Content-Type")
	if mime == "" {
		mime = http.DetectContentType(b)
	}
	return b, strings.Split(mime, ";")[0], nil
}

// SignedURL implements ports.Media using the Storage sign endpoint.
func (c *Client) SignedURL(ctx context.Context, bucket, key string, ttl time.Duration) (string, error) {
	if key == "" || strings.Contains(key, "..") {
		return "", errors.New("invalid key")
	}
	parts := strings.Split(key, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	b, _ := json.Marshal(map[string]any{"expiresIn": int(ttl.Seconds())})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.SupabaseURL+"/storage/v1/object/sign/"+url.PathEscape(bucket)+"/"+strings.Join(parts, "/"), bytes.NewReader(b))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+c.ServiceKey)
	req.Header.Set("apikey", c.ServiceKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 300 {
		return "", fmt.Errorf("sign: status %d", resp.StatusCode)
	}
	var r struct {
		SignedURL string `json:"signedURL"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil || r.SignedURL == "" {
		return "", errors.New("sign: no url")
	}
	if isRelativePath(r.SignedURL) {
		return c.SupabaseURL + "/storage/v1" + r.SignedURL, nil
	}
	if u, err := url.Parse(r.SignedURL); err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
		return r.SignedURL, nil
	}
	// anything else, e.g. a "//host" or "/\host" network-path reference, is rejected
	return "", errors.New("sign: invalid url")
}

// isRelativePath reports whether s is a path-absolute reference ("/x") and not
// a network-path reference ("//host", "/\host") that would change the host.
func isRelativePath(s string) bool {
	return strings.HasPrefix(s, "/") && !strings.HasPrefix(s, "//") && !strings.HasPrefix(s, "/\\")
}
