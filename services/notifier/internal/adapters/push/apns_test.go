package push

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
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

const (
	goodTok = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"
	deadTok = "deaddeaddeaddeaddeaddeaddeaddeaddeaddeaddeaddeaddeaddeaddeaddead"
)

func p8(t *testing.T) (*ecdsa.PrivateKey, string) {
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, err := x509.MarshalPKCS8PrivateKey(k)
	if err != nil {
		t.Fatal(err)
	}
	return k, string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

type fakeAPNs struct {
	t        *testing.T
	pub      *ecdsa.PublicKey
	mu       sync.Mutex
	tokens   map[string]int
	expireOn string // reject this JWT once with ExpiredProviderToken
	bodies   []map[string]any
}

func (f *fakeAPNs) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.ProtoMajor != 2 {
		f.t.Errorf("APNs requires HTTP/2, got %s", r.Proto)
	}
	reply := func(code int, reason string) {
		w.WriteHeader(code)
		_, _ = w.Write([]byte(`{"reason":"` + reason + `"}`))
	}
	bearer := strings.TrimPrefix(r.Header.Get("authorization"), "bearer ")
	tok, err := jwt.Parse(bearer, func(tk *jwt.Token) (any, error) {
		if tk.Header["kid"] != "KEYID12345" {
			return nil, jwt.ErrTokenInvalidId
		}
		return f.pub, nil
	}, jwt.WithValidMethods([]string{"ES256"}), jwt.WithIssuer("TEAMID1234"), jwt.WithIssuedAt())
	if err != nil || !tok.Valid {
		reply(403, "InvalidProviderToken")
		return
	}
	f.mu.Lock()
	f.tokens[bearer]++
	expire := bearer == f.expireOn
	if expire {
		f.expireOn = ""
	}
	f.mu.Unlock()
	if expire {
		reply(403, "ExpiredProviderToken")
		return
	}
	if r.Header.Get("apns-topic") != "in.watchman.app" || r.Header.Get("apns-push-type") != "alert" || r.Header.Get("apns-priority") != "10" {
		reply(400, "MissingTopic")
		return
	}
	switch strings.TrimPrefix(r.URL.Path, "/3/device/") {
	case deadTok:
		reply(410, "Unregistered")
		return
	case goodTok:
	default:
		reply(400, "BadDeviceToken")
		return
	}
	var m map[string]any
	b, _ := io.ReadAll(r.Body)
	_ = json.Unmarshal(b, &m)
	f.mu.Lock()
	f.bodies = append(f.bodies, m)
	f.mu.Unlock()
	w.Header().Set("apns-id", "EC1BF194-B3B2-424A-89A9-5A918A6E3A6A")
	w.WriteHeader(200)
}

func newFakeAPNs(t *testing.T) (*APNs, *fakeAPNs, func()) {
	k, pemKey := p8(t)
	f := &fakeAPNs{t: t, pub: &k.PublicKey, tokens: map[string]int{}}
	ts := httptest.NewUnstartedServer(f)
	ts.EnableHTTP2 = true
	ts.StartTLS()
	a, err := NewAPNs(strings.ReplaceAll(pemKey, "\n", `\n`), "KEYID12345", "TEAMID1234", "in.watchman.app", ts.URL)
	if err != nil {
		t.Fatal(err)
	}
	a.HTTP = ts.Client() // trusts the test CA; HTTP/2 negotiated via ALPN
	return a, f, ts.Close
}

func TestAPNs_TokenAuthOverHTTP2(t *testing.T) {
	a, f, done := newFakeAPNs(t)
	defer done()
	for i := 0; i < 3; i++ {
		id, err := a.Send(context.Background(), goodTok, "Tray out too long", "Counter 2", map[string]string{"alert_id": "al-1", "severity": "high"})
		if err != nil || id == "" {
			t.Fatal(id, err)
		}
	}
	if len(f.tokens) != 1 {
		t.Fatalf("provider token must be reused (got %d distinct)", len(f.tokens))
	}
	aps := f.bodies[0]["aps"].(map[string]any)
	if aps["alert"].(map[string]any)["title"] != "Tray out too long" || f.bodies[0]["alert_id"] != "al-1" {
		t.Fatalf("%v", f.bodies[0])
	}
}

func TestAPNs_UnregisteredAndBadTokenAreInvalid(t *testing.T) {
	a, _, done := newFakeAPNs(t)
	defer done()
	for _, tok := range []string{deadTok, strings.Repeat("0", 64), "not-hex"} {
		_, err := a.Send(context.Background(), tok, "t", "b", nil)
		pe, ok := ports.AsProviderError(err)
		if !ok || !pe.Invalid || !pe.Permanent {
			t.Fatalf("%s: %v", tok, err)
		}
	}
}

func TestAPNs_ExpiredProviderTokenRefreshesOnce(t *testing.T) {
	a, f, done := newFakeAPNs(t)
	defer done()
	clock := time.Now().Add(-2 * time.Hour) // stay in the past: the fake validates iat
	a.Now = func() time.Time { return clock }
	if _, err := a.Send(context.Background(), goodTok, "t", "b", nil); err != nil {
		t.Fatal(err)
	}
	first := a.token
	clock = clock.Add(25 * time.Minute) // past the 20-min minimum refresh interval
	f.expireOn = first
	if _, err := a.Send(context.Background(), goodTok, "t", "b", nil); err != nil {
		t.Fatal(err)
	}
	if a.token == first {
		t.Fatal("token must be refreshed after ExpiredProviderToken")
	}
	clock = clock.Add(51 * time.Minute)
	_, _ = a.Send(context.Background(), goodTok, "t", "b", nil)
	if len(f.tokens) != 3 {
		t.Fatalf("token must rotate after 50 min, got %d", len(f.tokens))
	}
}

func TestAPNs_RejectsBadKey(t *testing.T) {
	if _, err := NewAPNs("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n", "K", "T", "x", ""); err == nil {
		t.Fatal("bad key must fail")
	}
	_, pemKey := p8(t)
	if _, err := NewAPNs(pemKey, "", "T", "x", ""); err == nil {
		t.Fatal("missing key id must fail")
	}
}
