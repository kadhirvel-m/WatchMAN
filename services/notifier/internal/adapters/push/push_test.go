package push

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/watchman/notifier/internal/ports"
)

func TestExpo(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var m map[string]any
		_ = json.NewDecoder(r.Body).Decode(&m)
		if m["to"] == "ExponentPushToken[dead]" {
			_, _ = w.Write([]byte(`{"data":{"status":"error","message":"not registered","details":{"error":"DeviceNotRegistered"}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":{"status":"ok","id":"tkt-1"}}`))
	}))
	defer ts.Close()
	e := &Expo{URL: ts.URL}
	if id, err := e.Send(context.Background(), "ExponentPushToken[ok]", "t", "b", nil); err != nil || id != "tkt-1" {
		t.Fatal(id, err)
	}
	_, err := e.Send(context.Background(), "ExponentPushToken[dead]", "t", "b", nil)
	if pe, ok := ports.AsProviderError(err); !ok || !pe.Invalid || !pe.Permanent {
		t.Fatalf("%v", err)
	}
}

func TestFCM(t *testing.T) {
	key, _ := rsa.GenerateKey(rand.Reader, 2048)
	pemKey := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})
	tokenCalls := 0
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/token":
			tokenCalls++
			_ = r.ParseForm()
			if !strings.Contains(r.Form.Get("grant_type"), "jwt-bearer") || r.Form.Get("assertion") == "" {
				w.WriteHeader(400)
				return
			}
			_, _ = w.Write([]byte(`{"access_token":"ya29.x","expires_in":3600}`))
		case strings.HasSuffix(r.URL.Path, "/messages:send"):
			if r.Header.Get("Authorization") != "Bearer ya29.x" {
				w.WriteHeader(401)
				return
			}
			_, _ = w.Write([]byte(`{"name":"projects/p/messages/1"}`))
		}
	}))
	defer ts.Close()
	sa, _ := json.Marshal(map[string]any{"project_id": "p", "client_email": "svc@p.iam.gserviceaccount.com", "private_key": string(pemKey), "token_uri": ts.URL + "/token"})
	f, err := NewFCM(sa)
	if err != nil {
		t.Fatal(err)
	}
	f.BaseURL = ts.URL
	for i := 0; i < 2; i++ {
		if id, err := f.Send(context.Background(), "tok", "t", "b", map[string]string{"alert_id": "a"}); err != nil || id != "projects/p/messages/1" {
			t.Fatal(id, err)
		}
	}
	if tokenCalls != 1 {
		t.Fatalf("access token must be cached, exchanged %d times", tokenCalls)
	}
}
