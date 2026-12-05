package httpapi

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Claims are the Supabase access-token claims the gateway relies on.
type Claims struct {
	jwt.RegisteredClaims
	Role      string `json:"role"`
	AAL       string `json:"aal"`
	SessionID string `json:"session_id"`
	Email     string `json:"email"`
	Phone     string `json:"phone"`
}

// JWTVerifier validates Supabase JWTs: HS256 with the project JWT secret
// and/or asymmetric (RS256/ES256) keys from the JWKS endpoint.
type JWTVerifier struct {
	Secret   []byte
	JWKSURL  string
	Issuer   string
	Audience string
	MaxTTL   time.Duration // P06: reject long-lived tokens
	Leeway   time.Duration
	Client   *http.Client
	Now      func() time.Time

	mu      sync.RWMutex
	keys    map[string]any
	fetched time.Time
}

var errNoKey = errors.New("unknown signing key")

func b64(s string) ([]byte, error) { return base64.RawURLEncoding.DecodeString(s) }

func (v *JWTVerifier) refresh(ctx context.Context) error {
	if v.JWKSURL == "" {
		return errNoKey
	}
	v.mu.RLock()
	fresh := time.Since(v.fetched) < 30*time.Second
	v.mu.RUnlock()
	if fresh {
		return nil // throttle refreshes (unknown kid spam)
	}
	c := v.Client
	if c == nil {
		c = &http.Client{Timeout: 5 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, v.JWKSURL, nil)
	if err != nil {
		return err
	}
	resp, err := c.Do(req)
	if err != nil {
		return fmt.Errorf("jwks fetch: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("jwks fetch: status %d", resp.StatusCode)
	}
	var set struct {
		Keys []struct {
			Kty, Kid, Alg, Crv, N, E, X, Y, Use string
		} `json:"keys"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, resp.Body, 1<<20)).Decode(&set); err != nil {
		return fmt.Errorf("jwks decode: %w", err)
	}
	keys := map[string]any{}
	for _, k := range set.Keys {
		switch k.Kty {
		case "RSA":
			n, err1 := b64(k.N)
			e, err2 := b64(k.E)
			if err1 != nil || err2 != nil {
				continue
			}
			keys[k.Kid] = &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}
		case "EC":
			if k.Crv != "P-256" {
				continue
			}
			x, err1 := b64(k.X)
			y, err2 := b64(k.Y)
			if err1 != nil || err2 != nil || len(x) > 32 || len(y) > 32 {
				continue
			}
			pt := make([]byte, 65) // 0x04 || X || Y, each left-padded to 32 bytes
			pt[0] = 4
			copy(pt[33-len(x):33], x)
			copy(pt[65-len(y):], y)
			pk, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), pt)
			if err != nil {
				continue // not a point on P-256
			}
			keys[k.Kid] = pk
		}
	}
	v.mu.Lock()
	v.keys, v.fetched = keys, time.Now()
	v.mu.Unlock()
	return nil
}

func (v *JWTVerifier) key(ctx context.Context, t *jwt.Token) (any, error) {
	switch t.Method.(type) {
	case *jwt.SigningMethodHMAC:
		if len(v.Secret) == 0 {
			return nil, errNoKey
		}
		return v.Secret, nil
	case *jwt.SigningMethodRSA, *jwt.SigningMethodECDSA:
		kid, _ := t.Header["kid"].(string)
		v.mu.RLock()
		k, ok := v.keys[kid]
		v.mu.RUnlock()
		if ok {
			return k, nil
		}
		if err := v.refresh(ctx); err != nil {
			return nil, err
		}
		v.mu.RLock()
		k, ok = v.keys[kid]
		v.mu.RUnlock()
		if !ok {
			return nil, errNoKey
		}
		return k, nil
	}
	return nil, fmt.Errorf("unexpected signing method %v", t.Header["alg"])
}

// Verify parses and validates a bearer token.
func (v *JWTVerifier) Verify(ctx context.Context, raw string) (*Claims, error) {
	now := time.Now
	if v.Now != nil {
		now = v.Now
	}
	opts := []jwt.ParserOption{jwt.WithValidMethods([]string{"HS256", "RS256", "ES256"}), jwt.WithExpirationRequired(), jwt.WithIssuedAt(),
		jwt.WithLeeway(v.Leeway), jwt.WithTimeFunc(now)}
	if v.Audience != "" {
		opts = append(opts, jwt.WithAudience(v.Audience))
	}
	if v.Issuer != "" {
		opts = append(opts, jwt.WithIssuer(v.Issuer))
	}
	var c Claims
	_, err := jwt.ParseWithClaims(raw, &c, func(t *jwt.Token) (any, error) { return v.key(ctx, t) }, opts...)
	if err != nil {
		return nil, err
	}
	if c.Subject == "" {
		return nil, errors.New("token has no subject")
	}
	if c.Role != "authenticated" {
		return nil, errors.New("token role is not authenticated")
	}
	if v.MaxTTL > 0 && c.IssuedAt != nil && c.ExpiresAt.Sub(c.IssuedAt.Time) > v.MaxTTL+time.Minute {
		return nil, errors.New("token lifetime exceeds policy")
	}
	return &c, nil
}
