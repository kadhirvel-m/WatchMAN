package push

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/watchman/notifier/internal/ports"
)

// APNs endpoints (HTTP/2 only).
const (
	APNsProduction = "https://api.push.apple.com"
	APNsSandbox    = "https://api.sandbox.push.apple.com"
)

// APNs implements ports.Push for platform=apns using token-based (JWT, ES256
// signed with the .p8 auth key) provider authentication over HTTP/2.
type APNs struct {
	BaseURL string // APNsProduction or APNsSandbox
	KeyID   string // 10-char key id (JWT header "kid")
	TeamID  string // 10-char team id (JWT claim "iss")
	Topic   string // app bundle id (apns-topic)
	HTTP    *http.Client
	Now     func() time.Time

	key      *ecdsa.PrivateKey
	mu       sync.Mutex
	token    string
	tokenIat time.Time
}

// NewAPNs parses the PKCS#8 .p8 key (PEM). The HTTP client forces HTTP/2.
func NewAPNs(p8PEM, keyID, teamID, topic, baseURL string) (*APNs, error) {
	if keyID == "" || teamID == "" || topic == "" {
		return nil, errors.New("apns: key id, team id and topic are required")
	}
	// Kubernetes secrets sometimes carry literal "\n".
	p8PEM = strings.ReplaceAll(p8PEM, `\n`, "\n")
	k, err := jwt.ParseECPrivateKeyFromPEM([]byte(p8PEM))
	if err != nil {
		return nil, fmt.Errorf("apns p8 key: %w", err)
	}
	if baseURL == "" {
		baseURL = APNsProduction
	}
	tr := &http.Transport{ForceAttemptHTTP2: true, TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12}, MaxIdleConnsPerHost: 4, IdleConnTimeout: 5 * time.Minute}
	return &APNs{BaseURL: strings.TrimRight(baseURL, "/"), KeyID: keyID, TeamID: teamID, Topic: topic, key: k,
		HTTP: &http.Client{Timeout: 10 * time.Second, Transport: tr}}, nil
}

func (a *APNs) now() time.Time {
	if a.Now != nil {
		return a.Now()
	}
	return time.Now()
}

// providerToken returns the cached JWT. Apple requires refreshing between 20
// and 60 minutes and rejects more than one refresh per 20 minutes
// (TooManyProviderTokenUpdates), so tokens are reused for 50 minutes.
func (a *APNs) providerToken(force bool) (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	if a.token != "" && now.Sub(a.tokenIat) < 50*time.Minute && (!force || now.Sub(a.tokenIat) < 20*time.Minute) {
		return a.token, nil
	}
	t := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"iss": a.TeamID, "iat": now.Unix()})
	t.Header["kid"] = a.KeyID
	s, err := t.SignedString(a.key)
	if err != nil {
		return "", err
	}
	a.token, a.tokenIat = s, now
	return s, nil
}

// Send implements ports.Push.
func (a *APNs) Send(ctx context.Context, token, title, body string, data map[string]string) (string, error) {
	if _, err := hex.DecodeString(token); err != nil || len(token) < 64 || len(token) > 200 {
		return "", &ports.ProviderError{Provider: "apns", Code: "BadDeviceToken", Message: "device token must be hex", Permanent: true, Invalid: true}
	}
	payload := map[string]any{"aps": map[string]any{"alert": map[string]any{"title": title, "body": body}, "sound": "default",
		"interruption-level": "time-sensitive", "thread-id": "alerts"}}
	for k, v := range data {
		if k != "aps" {
			payload[k] = v
		}
	}
	b, _ := json.Marshal(payload)
	if len(b) > 4096 {
		payload["aps"].(map[string]any)["alert"].(map[string]any)["body"] = clipBytes(body, len(body)-(len(b)-4096)-8)
		b, _ = json.Marshal(payload)
	}
	id, err := a.post(ctx, token, b, data["alert_id"], false)
	if pe, ok := ports.AsProviderError(err); ok && (pe.Code == "ExpiredProviderToken" || pe.Code == "InvalidProviderToken") {
		id, err = a.post(ctx, token, b, data["alert_id"], true) // refresh the provider token once
	}
	return id, err
}

func (a *APNs) post(ctx context.Context, token string, body []byte, collapse string, refresh bool) (string, error) {
	jwtTok, err := a.providerToken(refresh)
	if err != nil {
		return "", &ports.ProviderError{Provider: "apns", Code: "auth", Message: err.Error(), Permanent: true}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.BaseURL+"/3/device/"+token, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("authorization", "bearer "+jwtTok)
	req.Header.Set("apns-topic", a.Topic)
	req.Header.Set("apns-push-type", "alert")
	req.Header.Set("apns-priority", "10")
	req.Header.Set("apns-expiration", strconv.FormatInt(a.now().Add(time.Hour).Unix(), 10))
	if collapse != "" {
		req.Header.Set("apns-collapse-id", clipBytes(collapse, 64))
	}
	req.Header.Set("content-type", "application/json")
	resp, err := a.HTTP.Do(req)
	if err != nil {
		return "", &ports.ProviderError{Provider: "apns", Code: "network", Message: err.Error()}
	}
	defer func() { _ = resp.Body.Close() }()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode == http.StatusOK {
		return resp.Header.Get("apns-id"), nil
	}
	var r struct {
		Reason string `json:"reason"`
	}
	_ = json.Unmarshal(raw, &r)
	pe := &ports.ProviderError{Provider: "apns", Code: r.Reason, Message: strconv.Itoa(resp.StatusCode) + " " + r.Reason}
	if pe.Code == "" {
		pe.Code = strconv.Itoa(resp.StatusCode)
	}
	switch {
	case resp.StatusCode == http.StatusGone || r.Reason == "Unregistered" || r.Reason == "BadDeviceToken" || r.Reason == "DeviceTokenNotForTopic":
		// 410 Unregistered / bad token: the subscription must be revoked.
		pe.Permanent, pe.Invalid = true, true
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
		pe.RetryAfter = retryAfter(resp.Header.Get("Retry-After"))
	case r.Reason == "ExpiredProviderToken" || r.Reason == "InvalidProviderToken":
		// retried once with a fresh token by Send; transient otherwise
	default:
		pe.Permanent = true // 400 payload/topic errors, 403 key problems, 404 BadPath, 413
	}
	return "", pe
}
