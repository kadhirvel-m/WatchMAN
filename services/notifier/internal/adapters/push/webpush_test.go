package push

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/watchman/notifier/internal/ports"
)

func mustB64(t *testing.T, s string) []byte {
	t.Helper()
	b, err := b64(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// RFC 8291 §5 (Push Message Encryption Example) test vectors.
const (
	rfcPlaintext  = "When I grow up, I want to be a watermelon"
	rfcASPrivate  = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"
	rfcASPublic   = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"
	rfcUAPrivate  = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"
	rfcUAPublic   = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
	rfcSalt       = "DGv6ra1nlYgDCS1FRnbzlw"
	rfcAuthSecret = "BTBZMqHH6r4Tts7J_aSIgg"
	rfcECDH       = "kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs"
	rfcCEK        = "oIhVW04MRdy2XN9CiKLxTg"
	rfcNonce      = "4h_95klXJ5E_qnoN"
	rfcBody       = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
)

func TestRFC8291_TestVectors(t *testing.T) {
	asPriv, err := ecdh.P256().NewPrivateKey(mustB64(t, rfcASPrivate))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(asPriv.PublicKey().Bytes(), mustB64(t, rfcASPublic)) {
		t.Fatal("as_public mismatch")
	}
	uaPriv, _ := ecdh.P256().NewPrivateKey(mustB64(t, rfcUAPrivate))
	uaPub := mustB64(t, rfcUAPublic)
	if !bytes.Equal(uaPriv.PublicKey().Bytes(), uaPub) {
		t.Fatal("ua_public mismatch")
	}
	uaKey, _ := ecdh.P256().NewPublicKey(uaPub)
	secret, _ := asPriv.ECDH(uaKey)
	if !bytes.Equal(secret, mustB64(t, rfcECDH)) {
		t.Fatalf("ecdh_secret %s", base64.RawURLEncoding.EncodeToString(secret))
	}
	cek, nonce, err := webPushKeys(secret, mustB64(t, rfcAuthSecret), uaPub, asPriv.PublicKey().Bytes(), mustB64(t, rfcSalt))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(cek, mustB64(t, rfcCEK)) || !bytes.Equal(nonce, mustB64(t, rfcNonce)) {
		t.Fatalf("cek %x nonce %x", cek, nonce)
	}
	body, err := encryptAES128GCM([]byte(rfcPlaintext), uaPub, mustB64(t, rfcAuthSecret), asPriv, mustB64(t, rfcSalt))
	if err != nil {
		t.Fatal(err)
	}
	if got := base64.RawURLEncoding.EncodeToString(body); got != rfcBody {
		t.Fatalf("body mismatch\n got %s\nwant %s", got, rfcBody)
	}
	pt, err := decryptAES128GCM(mustB64(t, rfcBody), uaPriv, mustB64(t, rfcAuthSecret))
	if err != nil || string(pt) != rfcPlaintext {
		t.Fatalf("decrypt %q %v", pt, err)
	}
}

func TestVAPIDKeyParse(t *testing.T) {
	k, err := ParseVAPIDKey(rfcASPrivate, rfcASPublic)
	if err != nil || k.PublicKey() != rfcASPublic {
		t.Fatal(k, err)
	}
	if _, err := ParseVAPIDKey(rfcASPrivate, rfcUAPublic); err == nil {
		t.Fatal("mismatched public key must be rejected")
	}
	if _, err := ParseVAPIDKey("not-a-key", ""); err == nil {
		t.Fatal("garbage key must be rejected")
	}
}

type fakePushService struct {
	mu     sync.Mutex
	got    [][]byte
	status int
	uaPriv *ecdh.PrivateKey
	auth   []byte
	vapid  *VAPIDKey
	t      *testing.T
}

func (f *fakePushService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	t := f.t
	// RFC 8292 §3: "vapid t=<jwt>, k=<key>"
	ah := r.Header.Get("Authorization")
	if !strings.HasPrefix(ah, "vapid ") {
		w.WriteHeader(401)
		return
	}
	params := map[string]string{}
	for _, p := range strings.Split(strings.TrimPrefix(ah, "vapid "), ",") {
		kv := strings.SplitN(strings.TrimSpace(p), "=", 2)
		if len(kv) == 2 {
			params[kv[0]] = kv[1]
		}
	}
	if params["k"] != f.vapid.PublicKey() {
		w.WriteHeader(403)
		return
	}
	tok, err := jwt.Parse(params["t"], func(*jwt.Token) (any, error) { return &f.vapid.priv.PublicKey, nil },
		jwt.WithValidMethods([]string{"ES256"}), jwt.WithAudience("http://"+r.Host), jwt.WithExpirationRequired())
	if err != nil || !tok.Valid {
		t.Errorf("vapid jwt: %v", err)
		w.WriteHeader(403)
		return
	}
	if sub, _ := tok.Claims.GetSubject(); sub != "mailto:ops@watchman.example" {
		t.Errorf("sub %q", sub)
	}
	if exp, _ := tok.Claims.GetExpirationTime(); exp.After(time.Now().Add(24 * time.Hour)) {
		t.Error("exp beyond 24h")
	}
	if r.Header.Get("Content-Encoding") != "aes128gcm" || r.Header.Get("TTL") == "" || r.Header.Get("Urgency") != "high" {
		t.Errorf("headers %v", r.Header)
	}
	body, _ := io.ReadAll(r.Body)
	if f.uaPriv != nil {
		pt, err := decryptAES128GCM(body, f.uaPriv, f.auth)
		if err != nil {
			t.Errorf("decrypt: %v", err)
		}
		f.mu.Lock()
		f.got = append(f.got, pt)
		f.mu.Unlock()
	}
	st := f.status
	if st == 0 {
		st = http.StatusCreated
	}
	if st == http.StatusCreated {
		w.Header().Set("Location", "http://"+r.Host+"/m/1")
	}
	w.WriteHeader(st)
}

func newSubscriber(t *testing.T) (*ecdh.PrivateKey, []byte, map[string]string) {
	uaPriv, _ := ecdh.P256().GenerateKey(rand.Reader)
	auth := make([]byte, 16)
	_, _ = rand.Read(auth)
	return uaPriv, auth, map[string]string{"p256dh": base64.RawURLEncoding.EncodeToString(uaPriv.PublicKey().Bytes()), "auth": base64.RawURLEncoding.EncodeToString(auth)}
}

func TestWebPush_DeliversEncryptedPayload(t *testing.T) {
	vk, _ := ParseVAPIDKey(rfcASPrivate, "")
	uaPriv, auth, keys := newSubscriber(t)
	f := &fakePushService{uaPriv: uaPriv, auth: auth, vapid: vk, t: t}
	ts := httptest.NewServer(f)
	defer ts.Close()
	wp := &WebPush{Key: vk, Subject: "mailto:ops@watchman.example", AllowHTTP: true}
	id, err := wp.SendTarget(context.Background(), ports.PushTarget{ID: "s1", Platform: "webpush", Token: ts.URL + "/push/abc", Keys: keys},
		"Tray out too long", "Counter 2", map[string]string{"alert_id": "0193e0a0-0000-7000-8000-000000000001", "severity": "high"})
	if err != nil || !strings.HasSuffix(id, "/m/1") {
		t.Fatal(id, err)
	}
	if len(f.got) != 1 {
		t.Fatal("no message")
	}
	var m map[string]any
	if err := json.Unmarshal(f.got[0], &m); err != nil || m["title"] != "Tray out too long" {
		t.Fatalf("%s %v", f.got[0], err)
	}
	// a second send reuses the cached VAPID JWT
	if _, err := wp.SendTarget(context.Background(), ports.PushTarget{Token: ts.URL + "/push/abc", Keys: keys}, "t", strings.Repeat("ப", 3000), map[string]string{"alert_id": "a"}); err != nil {
		t.Fatal("oversized body must be clipped, not fail:", err)
	}
	if len(wp.jwts) != 1 {
		t.Fatal("vapid jwt per origin must be cached")
	}
}

func TestWebPush_GoneAndNotFoundAreInvalid(t *testing.T) {
	vk, _ := ParseVAPIDKey(rfcASPrivate, "")
	_, _, keys := newSubscriber(t)
	for _, st := range []int{404, 410} {
		f := &fakePushService{vapid: vk, status: st, t: t}
		ts := httptest.NewServer(f)
		wp := &WebPush{Key: vk, Subject: "mailto:ops@watchman.example", AllowHTTP: true}
		_, err := wp.SendTarget(context.Background(), ports.PushTarget{Token: ts.URL + "/p", Keys: keys}, "t", "b", nil)
		ts.Close()
		pe, ok := ports.AsProviderError(err)
		if !ok || !pe.Invalid || !pe.Permanent {
			t.Fatalf("%d: %v", st, err)
		}
	}
	for st, permanent := range map[int]bool{429: false, 503: false, 413: true, 403: true} {
		f := &fakePushService{vapid: vk, status: st, t: t}
		ts := httptest.NewServer(f)
		wp := &WebPush{Key: vk, Subject: "mailto:ops@watchman.example", AllowHTTP: true}
		_, err := wp.SendTarget(context.Background(), ports.PushTarget{Token: ts.URL + "/p", Keys: keys}, "t", "b", nil)
		ts.Close()
		pe, _ := ports.AsProviderError(err)
		if pe == nil || pe.Invalid || pe.Permanent != permanent {
			t.Fatalf("%d: %+v", st, pe)
		}
	}
}

func TestWebPush_RejectsBadSubscriptions(t *testing.T) {
	vk, _ := ParseVAPIDKey(rfcASPrivate, "")
	wp := &WebPush{Key: vk, Subject: "mailto:x@y.z"}
	_, _, keys := newSubscriber(t)
	for _, tg := range []ports.PushTarget{
		{Token: "http://insecure.example/p", Keys: keys}, // https required
		{Token: "https://push.example/p", Keys: map[string]string{"p256dh": "AAAA", "auth": "BBBB"}},
		{Token: "https://push.example/p"},
	} {
		_, err := wp.SendTarget(context.Background(), tg, "t", "b", nil)
		if pe, ok := ports.AsProviderError(err); !ok || !pe.Invalid {
			t.Fatalf("%+v: %v", tg, err)
		}
	}
}
