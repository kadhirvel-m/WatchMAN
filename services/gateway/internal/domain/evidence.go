package domain

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"time"
)

// EvidenceItem is one file in an evidence pack (P08).
type EvidenceItem struct {
	Kind       string    `json:"kind"` // clip | snapshot | event | document
	RefID      string    `json:"ref_id"`
	StorageKey string    `json:"storage_key,omitempty"`
	SHA256     string    `json:"sha256"`
	SizeBytes  int64     `json:"size_bytes,omitempty"`
	CameraID   string    `json:"camera_id,omitempty"`
	CapturedAt time.Time `json:"captured_at"`
}

// EvidenceManifest is the signed description of an evidence pack.
type EvidenceManifest struct {
	SchemaVersion int            `json:"schema_version"`
	PackID        string         `json:"pack_id"`
	TenantID      string         `json:"tenant_id"`
	SiteID        string         `json:"site_id,omitempty"`
	Title         string         `json:"title"`
	Reason        string         `json:"reason"`
	CreatedBy     string         `json:"created_by"`
	CreatedAt     time.Time      `json:"created_at"`
	Items         []EvidenceItem `json:"items"`
	KeyID         string         `json:"key_id"`
	Algorithm     string         `json:"algorithm"`
	ManifestHash  string         `json:"manifest_sha256,omitempty"`
	Signature     string         `json:"signature,omitempty"`
}

var sha256Re = regexp.MustCompile(`^[0-9a-f]{64}$`)

// canonical returns the deterministic JSON bytes that are hashed and signed
// (signature fields blanked, items sorted).
func (m EvidenceManifest) canonical() ([]byte, error) {
	c := m
	c.ManifestHash, c.Signature = "", ""
	c.Items = append([]EvidenceItem(nil), m.Items...)
	sort.SliceStable(c.Items, func(i, j int) bool {
		if c.Items[i].Kind != c.Items[j].Kind {
			return c.Items[i].Kind < c.Items[j].Kind
		}
		return c.Items[i].RefID < c.Items[j].RefID
	})
	for i := range c.Items {
		c.Items[i].CapturedAt = c.Items[i].CapturedAt.UTC()
	}
	c.CreatedAt = c.CreatedAt.UTC()
	return json.Marshal(c)
}

// SignManifest validates items and fills ManifestHash + HMAC-SHA256 signature.
func SignManifest(m EvidenceManifest, keyID string, key []byte) (EvidenceManifest, error) {
	if len(key) < 32 {
		return m, errors.New("evidence signing key must be >= 32 bytes")
	}
	if len(m.Items) == 0 {
		return m, errors.New("evidence pack needs at least one item")
	}
	for i, it := range m.Items {
		if !sha256Re.MatchString(it.SHA256) {
			return m, fmt.Errorf("item %d has no valid sha256", i)
		}
	}
	m.SchemaVersion, m.KeyID, m.Algorithm = 1, keyID, "HMAC-SHA256"
	b, err := m.canonical()
	if err != nil {
		return m, err
	}
	h := sha256.Sum256(b)
	m.ManifestHash = hex.EncodeToString(h[:])
	mac := hmac.New(sha256.New, key)
	mac.Write(b)
	m.Signature = hex.EncodeToString(mac.Sum(nil))
	return m, nil
}

// VerifyManifest recomputes the hash and checks the signature in constant time.
func VerifyManifest(m EvidenceManifest, key []byte) bool {
	b, err := m.canonical()
	if err != nil {
		return false
	}
	h := sha256.Sum256(b)
	if hex.EncodeToString(h[:]) != m.ManifestHash {
		return false
	}
	mac := hmac.New(sha256.New, key)
	mac.Write(b)
	want := mac.Sum(nil)
	got, err := hex.DecodeString(m.Signature)
	return err == nil && hmac.Equal(want, got)
}
