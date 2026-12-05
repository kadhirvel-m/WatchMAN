// Package push sends mobile push notifications through Expo or Firebase
// Cloud Messaging (HTTP v1 with a service-account OAuth token).
package push

import (
	"bytes"
	"context"
	"crypto/rsa"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/watchman/notifier/internal/ports"
)

func do(ctx context.Context, c *http.Client, provider, method, u, bearer string, body any) ([]byte, error) {
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, method, u, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, &ports.ProviderError{Provider: provider, Code: "network", Message: err.Error()}
	}
	defer func() { _ = resp.Body.Close() }()
	out, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		pe := &ports.ProviderError{Provider: provider, Code: strconv.Itoa(resp.StatusCode), Message: string(out)}
		if resp.StatusCode < 500 && resp.StatusCode != 429 {
			pe.Permanent = true
		}
		return nil, pe
	}
	return out, nil
}

// Expo implements ports.Push via the Expo push service.
type Expo struct {
	URL         string // https://exp.host/--/api/v2/push/send
	AccessToken string
	HTTP        *http.Client
}

// Send implements ports.Push.
func (e *Expo) Send(ctx context.Context, token, title, body string, data map[string]string) (string, error) {
	c := e.HTTP
	if c == nil {
		c = &http.Client{Timeout: 10 * time.Second}
	}
	out, err := do(ctx, c, "expo", http.MethodPost, e.URL, e.AccessToken, map[string]any{"to": token, "title": title, "body": body, "data": data,
		"priority": "high", "sound": "default", "channelId": "alerts", "ttl": 3600})
	if err != nil {
		return "", err
	}
	var r struct {
		Data struct {
			Status  string `json:"status"`
			ID      string `json:"id"`
			Message string `json:"message"`
			Details struct {
				Error string `json:"error"`
			} `json:"details"`
		} `json:"data"`
	}
	if err := json.Unmarshal(out, &r); err != nil {
		return "", err
	}
	if r.Data.Status != "ok" {
		return "", &ports.ProviderError{Provider: "expo", Code: r.Data.Details.Error, Message: r.Data.Message,
			Permanent: r.Data.Details.Error == "DeviceNotRegistered" || r.Data.Details.Error == "InvalidCredentials", Invalid: r.Data.Details.Error == "DeviceNotRegistered"}
	}
	return r.Data.ID, nil
}

// ServiceAccount is the subset of a Google service-account JSON key.
type ServiceAccount struct {
	ProjectID   string `json:"project_id"`
	ClientEmail string `json:"client_email"`
	PrivateKey  string `json:"private_key"`
	TokenURI    string `json:"token_uri"`
}

// FCM implements ports.Push via FCM HTTP v1.
type FCM struct {
	SA       ServiceAccount
	BaseURL  string // https://fcm.googleapis.com
	HTTP     *http.Client
	key      *rsa.PrivateKey
	mu       sync.Mutex
	token    string
	tokenExp time.Time
}

// NewFCM parses a service-account key.
func NewFCM(saJSON []byte) (*FCM, error) {
	var sa ServiceAccount
	if err := json.Unmarshal(saJSON, &sa); err != nil {
		return nil, fmt.Errorf("fcm service account: %w", err)
	}
	k, err := jwt.ParseRSAPrivateKeyFromPEM([]byte(sa.PrivateKey))
	if err != nil {
		return nil, fmt.Errorf("fcm private key: %w", err)
	}
	if sa.TokenURI == "" {
		sa.TokenURI = "https://oauth2.googleapis.com/token"
	}
	return &FCM{SA: sa, key: k, BaseURL: "https://fcm.googleapis.com", HTTP: &http.Client{Timeout: 10 * time.Second}}, nil
}

func (f *FCM) accessToken(ctx context.Context) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.token != "" && time.Now().Before(f.tokenExp.Add(-time.Minute)) {
		return f.token, nil
	}
	now := time.Now()
	assertion, err := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{"iss": f.SA.ClientEmail, "scope": "https://www.googleapis.com/auth/firebase.messaging",
		"aud": f.SA.TokenURI, "iat": now.Unix(), "exp": now.Add(time.Hour).Unix()}).SignedString(f.key)
	if err != nil {
		return "", err
	}
	form := url.Values{"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"}, "assertion": {assertion}}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, f.SA.TokenURI, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := f.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	var r struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil || r.AccessToken == "" {
		return "", errors.New("fcm: token exchange failed")
	}
	f.token, f.tokenExp = r.AccessToken, now.Add(time.Duration(r.ExpiresIn)*time.Second)
	return f.token, nil
}

// Send implements ports.Push.
func (f *FCM) Send(ctx context.Context, token, title, body string, data map[string]string) (string, error) {
	at, err := f.accessToken(ctx)
	if err != nil {
		return "", &ports.ProviderError{Provider: "fcm", Code: "auth", Message: err.Error()}
	}
	out, err := do(ctx, f.HTTP, "fcm", http.MethodPost, f.BaseURL+"/v1/projects/"+url.PathEscape(f.SA.ProjectID)+"/messages:send", at,
		map[string]any{"message": map[string]any{"token": token, "notification": map[string]any{"title": title, "body": body}, "data": data,
			"android": map[string]any{"priority": "high", "notification": map[string]any{"channel_id": "alerts"}}, "apns": map[string]any{"headers": map[string]any{"apns-priority": "10"}}}})
	if err != nil {
		return "", err
	}
	var r struct {
		Name string `json:"name"`
	}
	_ = json.Unmarshal(out, &r)
	return r.Name, nil
}
