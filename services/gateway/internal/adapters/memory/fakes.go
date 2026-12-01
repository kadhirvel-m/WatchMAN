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
}

// InviteUser implements ports.IdentityProvider.
func (p *IdP) InviteUser(_ context.Context, email, phone, _, _ string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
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
