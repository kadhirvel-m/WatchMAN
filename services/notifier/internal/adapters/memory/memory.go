// Package memory provides in-process implementations of the notifier ports
// for tests and local development.
package memory

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/watchman/notifier/internal/ports"
)

// Jobs is an in-memory JobStore with leases.
type Jobs struct {
	mu     sync.Mutex
	m      map[string]ports.Job
	leases map[string]time.Time
	Now    func() time.Time
}

// NewJobs returns an empty store.
func NewJobs(now func() time.Time) *Jobs {
	return &Jobs{m: map[string]ports.Job{}, leases: map[string]time.Time{}, Now: now}
}

func clone(j ports.Job) ports.Job {
	b, _ := json.Marshal(j)
	var out ports.Job
	_ = json.Unmarshal(b, &out)
	return out
}

// Put implements ports.JobStore.
func (s *Jobs) Put(_ context.Context, j ports.Job) error {
	s.mu.Lock()
	s.m[j.ID] = clone(j)
	delete(s.leases, j.ID)
	s.mu.Unlock()
	return nil
}

// Get implements ports.JobStore.
func (s *Jobs) Get(_ context.Context, id string) (ports.Job, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	j, ok := s.m[id]
	return clone(j), ok, nil
}

// Delete implements ports.JobStore.
func (s *Jobs) Delete(_ context.Context, id string) error {
	s.mu.Lock()
	delete(s.m, id)
	delete(s.leases, id)
	s.mu.Unlock()
	return nil
}

// List implements ports.JobStore (sorted by due time).
func (s *Jobs) List(_ context.Context) ([]ports.Job, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]ports.Job, 0, len(s.m))
	for _, j := range s.m {
		out = append(out, clone(j))
	}
	sort.Slice(out, func(i, k int) bool { return out[i].DueAt.Before(out[k].DueAt) })
	return out, nil
}

// Claim implements ports.JobStore.
func (s *Jobs) Claim(_ context.Context, id, _ string, ttl time.Duration) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.m[id]; !ok {
		return false, nil
	}
	if until, ok := s.leases[id]; ok && s.Now().Before(until) {
		return false, nil
	}
	s.leases[id] = s.Now().Add(ttl)
	return true, nil
}

// State is an in-memory StateStore.
type State struct {
	mu      sync.Mutex
	seen    map[string]time.Time
	acked   map[string]string
	session map[string]time.Time
	phones  map[string]string
	digests map[string][]ports.DigestItem
	docs    map[string]doc
	seq     uint64
	Now     func() time.Time
}

// NewState returns an empty state store.
func NewState(now func() time.Time) *State {
	return &State{seen: map[string]time.Time{}, acked: map[string]string{}, session: map[string]time.Time{}, phones: map[string]string{},
		digests: map[string][]ports.DigestItem{}, Now: now}
}

// FirstSeen implements ports.StateStore.
func (s *State) FirstSeen(_ context.Context, key string, ttl time.Duration) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if exp, ok := s.seen[key]; ok && s.Now().Before(exp) {
		return false, nil
	}
	s.seen[key] = s.Now().Add(ttl)
	return true, nil
}

// MarkAcked implements ports.StateStore.
func (s *State) MarkAcked(_ context.Context, id, action string) error {
	s.mu.Lock()
	s.acked[id] = action
	s.mu.Unlock()
	return nil
}

// Acked implements ports.StateStore.
func (s *State) Acked(_ context.Context, id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	a, ok := s.acked[id]
	return ok && a != "escalate", nil
}

// TouchSession implements ports.StateStore.
func (s *State) TouchSession(_ context.Context, phone string, at time.Time) error {
	s.mu.Lock()
	if at.After(s.session[phone]) {
		s.session[phone] = at
	}
	s.mu.Unlock()
	return nil
}

// LastInbound implements ports.StateStore.
func (s *State) LastInbound(_ context.Context, phone string) (time.Time, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.session[phone]
	return t, ok, nil
}

// RememberPhone implements ports.StateStore.
func (s *State) RememberPhone(_ context.Context, u, p string) error {
	s.mu.Lock()
	s.phones[u] = p
	s.mu.Unlock()
	return nil
}

// PhoneOf implements ports.StateStore.
func (s *State) PhoneOf(_ context.Context, u string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.phones[u]
	return p, ok, nil
}

// AddDigest implements ports.StateStore.
func (s *State) AddDigest(_ context.Context, u string, it ports.DigestItem) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.digests[u] = append(s.digests[u], it)
	return len(s.digests[u]), nil
}

// TakeDigest implements ports.StateStore.
func (s *State) TakeDigest(_ context.Context, u string) ([]ports.DigestItem, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.digests[u]
	delete(s.digests, u)
	return d, nil
}

// Directory is a static policy directory.
type Directory struct {
	mu       sync.Mutex
	Policies map[string]ports.NotifyPolicy // by user id ("" = default)
	Err      error
	Revoked  []string
}

// Policy implements ports.Directory.
func (d *Directory) Policy(_ context.Context, _, _, userID string) (ports.NotifyPolicy, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.Err != nil {
		return ports.NotifyPolicy{}, d.Err
	}
	if p, ok := d.Policies[userID]; ok {
		return p, nil
	}
	return d.Policies[""], nil
}

// Set sets a user's policy.
func (d *Directory) Set(userID string, p ports.NotifyPolicy) {
	d.mu.Lock()
	if d.Policies == nil {
		d.Policies = map[string]ports.NotifyPolicy{}
	}
	d.Policies[userID] = p
	d.mu.Unlock()
}

// Sent is one recorded provider call.
type Sent struct {
	Channel, To, Kind, Text string
	Template                *ports.TemplateMessage
	Buttons                 []ports.Button
	Rows                    []ports.ListRow
	ReplyTo, Header         string
}

// Providers is a scriptable fake for all channels.
type Providers struct {
	mu   sync.Mutex
	Sent []Sent
	// Fail returns an error for a channel send (nil = success).
	Fail func(channel, to string) error
	seq  int
}

func (p *Providers) rec(s Sent) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.Fail != nil {
		if err := p.Fail(s.Channel, s.To); err != nil {
			return "", err
		}
	}
	p.seq++
	p.Sent = append(p.Sent, s)
	return fmt.Sprintf("%s-%d", s.Channel, p.seq), nil
}

// ByChannel returns sends on a channel.
func (p *Providers) ByChannel(ch string) []Sent {
	p.mu.Lock()
	defer p.mu.Unlock()
	var out []Sent
	for _, s := range p.Sent {
		if s.Channel == ch {
			out = append(out, s)
		}
	}
	return out
}

// Count returns the number of successful sends.
func (p *Providers) Count() int { p.mu.Lock(); defer p.mu.Unlock(); return len(p.Sent) }

// SendTemplate implements ports.WhatsApp.
func (p *Providers) SendTemplate(_ context.Context, m ports.TemplateMessage) (string, error) {
	return p.rec(Sent{Channel: "whatsapp", To: m.To, Kind: "template", Text: strings.Join(m.BodyParams, "|"), Template: &m})
}

// SendText implements ports.WhatsApp.
func (p *Providers) SendText(_ context.Context, to, text string) (string, error) {
	return p.rec(Sent{Channel: "whatsapp", To: to, Kind: "text", Text: text})
}

// SendButtons implements ports.WhatsApp.
func (p *Providers) SendButtons(_ context.Context, to, _, body, _ string, b []ports.Button) (string, error) {
	return p.rec(Sent{Channel: "whatsapp", To: to, Kind: "buttons", Text: body, Buttons: b})
}

// SendMedia implements ports.WhatsApp.
func (p *Providers) SendMedia(_ context.Context, to, kind, _, caption string) (string, error) {
	return p.rec(Sent{Channel: "whatsapp", To: to, Kind: kind, Text: caption})
}

// UploadMedia implements ports.WhatsApp.
func (p *Providers) UploadMedia(_ context.Context, data []byte, _ string) (string, error) {
	if len(data) == 0 {
		return "", errors.New("empty media")
	}
	return "media-1", nil
}

// SMSPort adapts Providers to ports.SMS.
type SMSPort struct{ P *Providers }

// Send implements ports.SMS.
func (s SMSPort) Send(_ context.Context, to, text string) (string, error) {
	return s.P.rec(Sent{Channel: "sms", To: to, Kind: "sms", Text: text})
}

// VoicePort adapts Providers to ports.Voice.
type VoicePort struct{ P *Providers }

// Call implements ports.Voice.
func (v VoicePort) Call(_ context.Context, to, msg, _ string) (string, error) {
	return v.P.rec(Sent{Channel: "voice", To: to, Kind: "call", Text: msg})
}

// PushPort adapts Providers to ports.Push.
type PushPort struct{ P *Providers }

// Send implements ports.Push.
func (pp PushPort) Send(_ context.Context, token, title, body string, _ map[string]string) (string, error) {
	return pp.P.rec(Sent{Channel: "push", To: token, Kind: "push", Text: title + ": " + body})
}

// Media is a fake media fetcher/signer.
type Media struct{}

// Fetch implements ports.Media.
func (Media) Fetch(_ context.Context, url string, _ int64) ([]byte, string, error) {
	if strings.Contains(url, "fail") {
		return nil, "", errors.New("fetch failed")
	}
	return []byte{0xff, 0xd8, 0xff}, "image/jpeg", nil
}

// SignedURL implements ports.Media.
func (Media) SignedURL(_ context.Context, bucket, key string, _ time.Duration) (string, error) {
	return "https://storage.invalid/" + bucket + "/" + key, nil
}

// Bus records published messages.
type Bus struct {
	mu       sync.Mutex
	Messages []struct {
		Subject string
		Payload map[string]any
		Raw     []byte
	}
}

// Publish implements ports.Publisher.
func (b *Bus) Publish(_ context.Context, subject, _ string, payload any) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	b.mu.Lock()
	b.Messages = append(b.Messages, struct {
		Subject string
		Payload map[string]any
		Raw     []byte
	}{subject, m, raw})
	b.mu.Unlock()
	return nil
}

// Prefix returns payloads published under a subject prefix.
func (b *Bus) Prefix(p string) []map[string]any {
	b.mu.Lock()
	defer b.mu.Unlock()
	var out []map[string]any
	for _, m := range b.Messages {
		if strings.HasPrefix(m.Subject, p) {
			out = append(out, m.Payload)
		}
	}
	return out
}

// RevokePush implements ports.PushRevoker for tests.
func (d *Directory) RevokePush(_ context.Context, id, _ string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.Revoked = append(d.Revoked, id)
	for k, p := range d.Policies {
		var keep []ports.PushTarget
		for _, t := range p.PushTargets {
			if t.ID != id {
				keep = append(keep, t)
			}
		}
		p.PushTargets = keep
		d.Policies[k] = p
	}
	return nil
}

// GetJSON implements ports.JSONState.
func (s *State) GetJSON(_ context.Context, key string, v any) (uint64, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.docs[key]
	if !ok {
		return 0, false, nil
	}
	return d.rev, true, json.Unmarshal(d.data, v)
}

// PutJSON implements ports.JSONState (compare-and-set on revision).
func (s *State) PutJSON(_ context.Context, key string, v any, rev uint64) (uint64, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.docs == nil {
		s.docs = map[string]doc{}
	}
	cur := s.docs[key]
	if cur.rev != rev {
		return 0, ports.ErrConflict
	}
	s.seq++
	s.docs[key] = doc{rev: s.seq, data: b}
	return s.seq, nil
}

type doc struct {
	rev  uint64
	data []byte
}

// SendInteractive implements ports.WhatsAppRich.
func (p *Providers) SendInteractive(_ context.Context, m ports.InteractiveMessage) (string, error) {
	kind := "buttons"
	if len(m.ListRows) > 0 {
		kind = "list"
	}
	return p.rec(Sent{Channel: "whatsapp", To: m.To, Kind: kind, Text: m.Body, Buttons: m.Buttons, Rows: m.ListRows, ReplyTo: m.ReplyTo, Header: m.HeaderType})
}

// SendTextReply implements ports.WhatsAppRich.
func (p *Providers) SendTextReply(_ context.Context, to, text, replyTo string) (string, error) {
	return p.rec(Sent{Channel: "whatsapp", To: to, Kind: "text", Text: text, ReplyTo: replyTo})
}

// SendMediaReply implements ports.WhatsAppRich.
func (p *Providers) SendMediaReply(_ context.Context, to, kind, _, caption, replyTo string) (string, error) {
	return p.rec(Sent{Channel: "whatsapp", To: to, Kind: kind, Text: caption, ReplyTo: replyTo})
}

// SendTemplateReply implements ports.WhatsAppRich.
func (p *Providers) SendTemplateReply(_ context.Context, m ports.TemplateMessage, replyTo string) (string, error) {
	return p.rec(Sent{Channel: "whatsapp", To: m.To, Kind: "template", Text: strings.Join(m.BodyParams, "|"), Template: &m, ReplyTo: replyTo})
}

// Commands is a fake gateway command client.
type Commands struct {
	mu       sync.Mutex
	Requests []ports.DeterrenceRequest
	Err      error
}

// TriggerDeterrence implements ports.Commands.
func (c *Commands) TriggerDeterrence(_ context.Context, r ports.DeterrenceRequest) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.Requests = append(c.Requests, r)
	if c.Err != nil {
		return "", c.Err
	}
	return "applied", nil
}

// Transcoder is a fake transcoder (records calls, returns a fixed mp4).
type Transcoder struct {
	Calls int
	Out   []byte
	Err   error
}

// Transcode implements ports.Transcoder.
func (t *Transcoder) Transcode(_ context.Context, _ []byte, _ string, _ int64) ([]byte, string, error) {
	t.Calls++
	if t.Err != nil {
		return nil, "", t.Err
	}
	return t.Out, "video/mp4", nil
}
