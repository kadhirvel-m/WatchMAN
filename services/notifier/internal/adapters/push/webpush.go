package push

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/watchman/notifier/internal/ports"
)

// Web Push (RFC 8030) with VAPID application-server identification
// (RFC 8292) and aes128gcm message encryption (RFC 8291 / RFC 8188).

const (
	webPushRecordSize = 4096
	// maxWebPushPlaintext keeps the encrypted body under the 4096-byte limit
	// every push service must accept (RFC 8030 §7.2): 4096 - 86 header - 16
	// tag - 1 delimiter.
	maxWebPushPlaintext = webPushRecordSize - 86 - 16 - 1
)

// b64 decodes base64url with or without padding (browsers emit unpadded,
// some libraries pad) and also tolerates standard base64.
func b64(s string) ([]byte, error) {
	s = strings.TrimRight(strings.TrimSpace(s), "=")
	if b, err := base64.RawURLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	return base64.RawStdEncoding.DecodeString(s)
}

// VAPIDKey is the application server's P-256 key pair.
type VAPIDKey struct {
	priv      *ecdsa.PrivateKey
	publicB64 string // uncompressed point, base64url (the "k" parameter)
}

// ParseVAPIDKey parses the raw 32-byte private scalar (base64url, the format
// produced by `web-push generate-vapid-keys`). When publicKey is non-empty it
// must match the derived public key.
func ParseVAPIDKey(privateKey, publicKey string) (*VAPIDKey, error) {
	raw, err := b64(privateKey)
	if err != nil {
		return nil, fmt.Errorf("vapid private key: %w", err)
	}
	ek, err := ecdh.P256().NewPrivateKey(raw)
	if err != nil {
		return nil, fmt.Errorf("vapid private key: %w", err)
	}
	pub := ek.PublicKey().Bytes() // 0x04 || X || Y
	priv := &ecdsa.PrivateKey{
		PublicKey: ecdsa.PublicKey{Curve: elliptic.P256(), X: new(big.Int).SetBytes(pub[1:33]), Y: new(big.Int).SetBytes(pub[33:])},
		D:         new(big.Int).SetBytes(raw),
	}
	k := &VAPIDKey{priv: priv, publicB64: base64.RawURLEncoding.EncodeToString(pub)}
	if publicKey != "" {
		want, err := b64(publicKey)
		if err != nil || !bytes.Equal(want, pub) {
			return nil, errors.New("vapid public key does not match the private key")
		}
	}
	return k, nil
}

// PublicKey returns the base64url uncompressed public key (applicationServerKey).
func (k *VAPIDKey) PublicKey() string { return k.publicB64 }

// WebPush implements ports.Push / ports.TargetPush for platform=webpush.
type WebPush struct {
	Key     *VAPIDKey
	Subject string // mailto: or https: contact (RFC 8292 §2.1)
	TTL     time.Duration
	HTTP    *http.Client
	// AllowHTTP permits http:// endpoints (tests only).
	AllowHTTP bool
	Now       func() time.Time

	mu   sync.Mutex
	jwts map[string]cachedJWT // audience -> token
}

type cachedJWT struct {
	tok string
	exp time.Time
}

// Send implements ports.Push; Web Push needs the subscription keys, so the
// engine calls SendTarget instead.
func (w *WebPush) Send(context.Context, string, string, string, map[string]string) (string, error) {
	return "", &ports.ProviderError{Provider: "webpush", Code: "no_keys", Message: "web push requires subscription keys", Permanent: true}
}

func (w *WebPush) now() time.Time {
	if w.Now != nil {
		return w.Now()
	}
	return time.Now()
}

// vapidJWT returns a cached ES256 token for the push service origin (valid
// 12 h, reused until 1 h before expiry; RFC 8292 caps exp at 24 h).
func (w *WebPush) vapidJWT(aud string) (string, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	now := w.now()
	if c, ok := w.jwts[aud]; ok && now.Before(c.exp.Add(-time.Hour)) {
		return c.tok, nil
	}
	exp := now.Add(12 * time.Hour)
	t := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"aud": aud, "exp": exp.Unix(), "sub": w.Subject})
	s, err := t.SignedString(w.Key.priv)
	if err != nil {
		return "", err
	}
	if w.jwts == nil {
		w.jwts = map[string]cachedJWT{}
	}
	w.jwts[aud] = cachedJWT{s, exp}
	return s, nil
}

// SendTarget encrypts the notification for the subscription and POSTs it to
// the push service endpoint.
func (w *WebPush) SendTarget(ctx context.Context, t ports.PushTarget, title, body string, data map[string]string) (string, error) {
	perm := func(code, msg string) error {
		return &ports.ProviderError{Provider: "webpush", Code: code, Message: msg, Permanent: true}
	}
	u, err := url.Parse(t.Token)
	if err != nil || u.Host == "" || (u.Scheme != "https" && (!w.AllowHTTP || u.Scheme != "http")) {
		return "", &ports.ProviderError{Provider: "webpush", Code: "bad_endpoint", Message: "subscription endpoint must be an https URL", Permanent: true, Invalid: true}
	}
	uaPub, err1 := b64(t.Keys["p256dh"])
	auth, err2 := b64(t.Keys["auth"])
	if err1 != nil || err2 != nil || len(uaPub) != 65 || len(auth) != 16 {
		return "", &ports.ProviderError{Provider: "webpush", Code: "bad_keys", Message: "subscription keys p256dh/auth are malformed", Permanent: true, Invalid: true}
	}
	payload, _ := json.Marshal(map[string]any{"title": title, "body": body, "data": data, "tag": data["alert_id"]})
	if len(payload) > maxWebPushPlaintext {
		// Trim the body; title + ids are what the service worker needs.
		payload, _ = json.Marshal(map[string]any{"title": title, "body": clipBytes(body, maxWebPushPlaintext-len(title)-512), "data": data, "tag": data["alert_id"]})
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	asPriv, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	enc, err := encryptAES128GCM(payload, uaPub, auth, asPriv, salt)
	if err != nil {
		return "", perm("encrypt", err.Error())
	}
	tok, err := w.vapidJWT(u.Scheme + "://" + u.Host)
	if err != nil {
		return "", perm("vapid", err.Error())
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, t.Token, bytes.NewReader(enc))
	if err != nil {
		return "", perm("bad_endpoint", err.Error())
	}
	ttl := w.TTL
	if ttl <= 0 {
		ttl = time.Hour
	}
	req.Header.Set("Authorization", "vapid t="+tok+", k="+w.Key.publicB64)
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", strconv.Itoa(int(ttl.Seconds())))
	req.Header.Set("Urgency", "high")
	if id := data["alert_id"]; id != "" {
		// Topic (RFC 8030 §5.4): ≤32 base64url chars; replaces an undelivered
		// earlier message for the same alert (escalations).
		req.Header.Set("Topic", clipBytes(strings.ReplaceAll(id, "-", ""), 32))
	}
	c := w.HTTP
	if c == nil {
		c = &http.Client{Timeout: 10 * time.Second}
	}
	resp, err := c.Do(req)
	if err != nil {
		return "", &ports.ProviderError{Provider: "webpush", Code: "network", Message: err.Error()}
	}
	defer func() { _ = resp.Body.Close() }()
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		if loc := resp.Header.Get("Location"); loc != "" {
			return loc, nil
		}
		return "webpush-" + strconv.Itoa(resp.StatusCode), nil
	case resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusGone:
		// RFC 8030 §7.3: the subscription expired or was unsubscribed.
		return "", &ports.ProviderError{Provider: "webpush", Code: strconv.Itoa(resp.StatusCode), Message: string(msg), Permanent: true, Invalid: true}
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
		return "", &ports.ProviderError{Provider: "webpush", Code: strconv.Itoa(resp.StatusCode), Message: string(msg), RetryAfter: retryAfter(resp.Header.Get("Retry-After"))}
	default: // 400/401/403 (VAPID misconfiguration), 413 payload too large
		return "", perm(strconv.Itoa(resp.StatusCode), string(msg))
	}
}

func retryAfter(v string) time.Duration {
	if v == "" {
		return 0
	}
	if s, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && s >= 0 {
		return time.Duration(s) * time.Second
	}
	if t, err := http.ParseTime(v); err == nil {
		if d := time.Until(t); d > 0 {
			return d
		}
	}
	return 0
}

func clipBytes(s string, n int) string {
	if n < 0 {
		n = 0
	}
	if len(s) <= n {
		return s
	}
	// do not split a UTF-8 sequence
	for n > 0 && s[n]&0xC0 == 0x80 {
		n--
	}
	return s[:n]
}

// encryptAES128GCM implements RFC 8291 §3.4 + RFC 8188 with a single record.
func encryptAES128GCM(plaintext, uaPublic, authSecret []byte, asPriv *ecdh.PrivateKey, salt []byte) ([]byte, error) {
	if len(salt) != 16 {
		return nil, errors.New("salt must be 16 bytes")
	}
	if len(plaintext) > maxWebPushPlaintext {
		return nil, errors.New("payload too large for a single web push record")
	}
	uaKey, err := ecdh.P256().NewPublicKey(uaPublic)
	if err != nil {
		return nil, fmt.Errorf("p256dh: %w", err)
	}
	ecdhSecret, err := asPriv.ECDH(uaKey)
	if err != nil {
		return nil, err
	}
	cek, nonce, err := webPushKeys(ecdhSecret, authSecret, uaPublic, asPriv.PublicKey().Bytes(), salt)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	asPub := asPriv.PublicKey().Bytes()
	out := make([]byte, 0, 16+4+1+len(asPub)+len(plaintext)+1+gcm.Overhead())
	out = append(out, salt...)
	out = binary.BigEndian.AppendUint32(out, webPushRecordSize)
	out = append(out, byte(len(asPub)))
	out = append(out, asPub...)
	rec := append(append(make([]byte, 0, len(plaintext)+1), plaintext...), 0x02) // last-record delimiter, no padding
	return gcm.Seal(out, nonce, rec, nil), nil
}

// webPushKeys derives the content-encryption key and nonce (RFC 8291 §3.3/3.4).
func webPushKeys(ecdhSecret, authSecret, uaPublic, asPublic, salt []byte) (cek, nonce []byte, err error) {
	keyInfo := append(append([]byte("WebPush: info\x00"), uaPublic...), asPublic...)
	ikm, err := hkdf.Key(sha256.New, ecdhSecret, authSecret, string(keyInfo), 32)
	if err != nil {
		return nil, nil, err
	}
	prk, err := hkdf.Extract(sha256.New, ikm, salt)
	if err != nil {
		return nil, nil, err
	}
	if cek, err = hkdf.Expand(sha256.New, prk, "Content-Encoding: aes128gcm\x00", 16); err != nil {
		return nil, nil, err
	}
	nonce, err = hkdf.Expand(sha256.New, prk, "Content-Encoding: nonce\x00", 12)
	return cek, nonce, err
}

// decryptAES128GCM is the user-agent side (used by tests and the fake push
// service to prove interoperability).
func decryptAES128GCM(body []byte, uaPriv *ecdh.PrivateKey, authSecret []byte) ([]byte, error) {
	if len(body) < 21 {
		return nil, errors.New("short body")
	}
	salt, idLen := body[:16], int(body[20])
	if len(body) < 21+idLen {
		return nil, errors.New("short header")
	}
	asPub := body[21 : 21+idLen]
	asKey, err := ecdh.P256().NewPublicKey(asPub)
	if err != nil {
		return nil, err
	}
	secret, err := uaPriv.ECDH(asKey)
	if err != nil {
		return nil, err
	}
	cek, nonce, err := webPushKeys(secret, authSecret, uaPriv.PublicKey().Bytes(), asPub, salt)
	if err != nil {
		return nil, err
	}
	block, _ := aes.NewCipher(cek)
	gcm, _ := cipher.NewGCM(block)
	pt, err := gcm.Open(nil, nonce, body[21+idLen:], nil)
	if err != nil {
		return nil, err
	}
	i := len(pt) - 1
	for i >= 0 && pt[i] == 0 {
		i--
	}
	if i < 0 || pt[i] != 0x02 {
		return nil, errors.New("missing last-record delimiter")
	}
	return pt[:i], nil
}
