package whatsapp

import (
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

// MediaClient downloads inbound media from the WhatsApp Cloud API: it
// resolves the media id to a short-lived URL (GET /{media_id}) and streams the
// bytes with the same bearer token (contract v1.1 R4).
type MediaClient struct {
	Base     string // e.g. https://graph.facebook.com/v21.0
	Token    string
	HTTP     *http.Client
	MaxBytes int64
	// AllowHost guards the download URL against SSRF (default: Meta CDN hosts).
	AllowHost func(host string) bool
}

// ErrMediaNotFound is returned when Meta does not know the media id.
var ErrMediaNotFound = errors.New("whatsapp media not found")

// ErrMediaTooLarge is returned when the media exceeds MaxBytes.
var ErrMediaTooLarge = errors.New("whatsapp media too large")

// DefaultAllowHost accepts Meta's media CDN hosts over https.
func DefaultAllowHost(host string) bool {
	h := strings.ToLower(host)
	for _, suf := range []string{".fbsbx.com", ".facebook.com", ".whatsapp.net", ".fbcdn.net"} {
		if strings.HasSuffix(h, suf) {
			return true
		}
	}
	return false
}

func (c *MediaClient) client() *http.Client {
	if c.HTTP != nil {
		return c.HTTP
	}
	return &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

type limitedBody struct {
	io.Reader
	io.Closer
}

// FetchMedia implements ports.MediaFetcher.
func (c *MediaClient) FetchMedia(ctx context.Context, mediaID string) (io.ReadCloser, string, int64, error) {
	if c.Token == "" || c.Base == "" {
		return nil, "", 0, errors.New("whatsapp media client not configured")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.Base+"/"+url.PathEscape(mediaID), nil)
	if err != nil {
		return nil, "", 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	resp, err := c.client().Do(req)
	if err != nil {
		return nil, "", 0, fmt.Errorf("media lookup: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	switch {
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusBadRequest:
		return nil, "", 0, ErrMediaNotFound
	case resp.StatusCode != http.StatusOK:
		return nil, "", 0, fmt.Errorf("media lookup: status %d", resp.StatusCode)
	}
	var meta struct {
		URL      string `json:"url"`
		MimeType string `json:"mime_type"`
		FileSize int64  `json:"file_size"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&meta); err != nil || meta.URL == "" {
		return nil, "", 0, fmt.Errorf("media lookup: invalid response")
	}
	max := c.MaxBytes
	if max <= 0 {
		max = 16 << 20
	}
	if meta.FileSize > max {
		return nil, "", 0, ErrMediaTooLarge
	}
	u, err := url.Parse(meta.URL)
	allow := c.AllowHost
	if allow == nil {
		allow = func(h string) bool { return DefaultAllowHost(h) }
	}
	if err != nil || (u.Scheme != "https" && c.AllowHost == nil) || !allow(u.Hostname()) {
		return nil, "", 0, fmt.Errorf("media url host not allowed")
	}
	dreq, err := http.NewRequestWithContext(ctx, http.MethodGet, meta.URL, nil)
	if err != nil {
		return nil, "", 0, err
	}
	dreq.Header.Set("Authorization", "Bearer "+c.Token)
	dresp, err := c.client().Do(dreq)
	if err != nil {
		return nil, "", 0, fmt.Errorf("media download: %w", err)
	}
	if dresp.StatusCode != http.StatusOK {
		_ = dresp.Body.Close()
		return nil, "", 0, fmt.Errorf("media download: status %d", dresp.StatusCode)
	}
	if dresp.ContentLength > max {
		_ = dresp.Body.Close()
		return nil, "", 0, ErrMediaTooLarge
	}
	mime := meta.MimeType
	if mime == "" {
		mime = dresp.Header.Get("Content-Type")
	}
	size := meta.FileSize
	if size <= 0 {
		size = dresp.ContentLength
	}
	return limitedBody{Reader: io.LimitReader(dresp.Body, max), Closer: dresp.Body}, mime, size, nil
}
