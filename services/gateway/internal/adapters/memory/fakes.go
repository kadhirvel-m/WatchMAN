package memory

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/ports"
)

// Published is one recorded message.
type Published struct {
	Subject string
	MsgID   string
	Payload map[string]any
	Raw     []byte
}

// Bus is an in-memory publisher that records messages and dedupes on msg id
// like JetStream (used in tests and WM_STORE=memory dev mode).
type Bus struct {
	mu       sync.Mutex
	Messages []Published
	seen     map[string]bool
	FailNext error
}

// NewBus returns an empty recorder.
func NewBus() *Bus { return &Bus{seen: map[string]bool{}} }

// Publish implements ports.Publisher.
func (b *Bus) Publish(_ context.Context, subject, msgID string, payload any) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.FailNext != nil {
		err := b.FailNext
		b.FailNext = nil
		return err
	}
	if msgID != "" {
		if b.seen[subject+"|"+msgID] {
			return nil
		}
		b.seen[subject+"|"+msgID] = true
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	b.Messages = append(b.Messages, Published{Subject: subject, MsgID: msgID, Payload: m, Raw: raw})
	return nil
}

// BySubjectPrefix returns messages whose subject starts with prefix.
func (b *Bus) BySubjectPrefix(prefix string) []Published {
	b.mu.Lock()
	defer b.mu.Unlock()
	var out []Published
	for _, m := range b.Messages {
		if strings.HasPrefix(m.Subject, prefix) {
			out = append(out, m)
		}
	}
	return out
}

// Reset clears recorded messages.
func (b *Bus) Reset() { b.mu.Lock(); b.Messages = nil; b.mu.Unlock() }

// Signer returns deterministic fake signed URLs.
type Signer struct{}

// SignedURL implements ports.ObjectSigner.
func (Signer) SignedURL(_ context.Context, bucket, key string, ttl time.Duration) (string, error) {
	if key == "" || strings.Contains(key, "..") {
		return "", errors.New("invalid key")
	}
	return "https://storage.invalid/" + bucket + "/" + url.PathEscape(key) + "?ttl=" + ttl.String(), nil
}

// IdP is a fake identity provider.
type IdP struct {
	mu      sync.Mutex
	Invited map[string]string
	// Redirects records the redirect URL of every invitation (the invitation link).
	Redirects []string
}

// InviteUser implements ports.IdentityProvider.
func (p *IdP) InviteUser(_ context.Context, email, phone, _, redirectTo string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.Redirects = append(p.Redirects, redirectTo)
	if p.Invited == nil {
		p.Invited = map[string]string{}
	}
	k := email + "|" + phone
	if id, ok := p.Invited[k]; ok {
		return id, nil
	}
	id := ids.NewV4()
	p.Invited[k] = id
	return id, nil
}

// DeleteObjects implements ports.ObjectDeleter.
func (Signer) DeleteObjects(_ context.Context, _ string, keys []string) error {
	for _, k := range keys {
		if strings.Contains(k, "..") {
			return errors.New("invalid key")
		}
	}
	return nil
}

// Storage is an in-memory object store (ports.ObjectUploader) for tests/dev.
type Storage struct {
	mu      sync.Mutex
	Objects map[string][]byte // "bucket/key" -> data
	Types   map[string]string
}

// Upload implements ports.ObjectUploader.
func (s *Storage) Upload(_ context.Context, bucket, key, contentType string, data []byte) error {
	if key == "" || strings.Contains(key, "..") || strings.HasPrefix(key, "/") {
		return errors.New("invalid key")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Objects == nil {
		s.Objects, s.Types = map[string][]byte{}, map[string]string{}
	}
	s.Objects[bucket+"/"+key] = append([]byte(nil), data...)
	s.Types[bucket+"/"+key] = contentType
	return nil
}

// Get returns a stored object.
func (s *Storage) Get(bucket, key string) ([]byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.Objects[bucket+"/"+key]
	return b, ok
}

// Snapshots is a fake ports.SnapshotSource returning a tiny JPEG.
type Snapshots struct {
	Err   error
	Calls int
	mu    sync.Mutex
}

// TinyJPEG is a minimal JPEG header used by fakes and tests.
var TinyJPEG = []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01, 0xFF, 0xD9}

// Snapshot implements ports.SnapshotSource.
func (s *Snapshots) Snapshot(_ context.Context, _, _, _ string) ([]byte, time.Time, error) {
	s.mu.Lock()
	s.Calls++
	s.mu.Unlock()
	if s.Err != nil {
		return nil, time.Time{}, s.Err
	}
	return TinyJPEG, time.Now().UTC(), nil
}

// Download implements ports.ObjectDownloader.
func (s *Storage) Download(_ context.Context, bucket, key string, maxBytes int64) ([]byte, error) {
	b, ok := s.Get(bucket, key)
	if !ok {
		return nil, ports.ErrNotFound
	}
	if maxBytes > 0 && int64(len(b)) > maxBytes {
		return nil, errors.New("object too large")
	}
	return b, nil
}
