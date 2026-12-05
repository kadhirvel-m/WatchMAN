// Package kv implements the durable JobStore and StateStore on NATS
// JetStream Key-Value buckets, so escalation timers, retries and digests
// survive restarts and are shared by notifier replicas (leases prevent
// double sends).
package kv

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"github.com/watchman/notifier/internal/ports"
)

// Buckets.
const (
	JobsBucket  = "WM_NOTIFIER_JOBS"
	LeaseBucket = "WM_NOTIFIER_LEASES"
	StateBucket = "WM_NOTIFIER_STATE"
	stateMaxAge = 8 * 24 * time.Hour
)

// Store implements ports.JobStore and ports.StateStore.
type Store struct {
	jobs, leases, state jetstream.KeyValue
	mu                  sync.RWMutex
	cache               map[string]ports.Job
	ready               chan struct{}
}

func key(s string) string {
	// KV keys allow [-/_=.a-zA-Z0-9]; phone numbers carry '+'.
	return strings.NewReplacer("+", "p", ":", "_", " ", "_").Replace(s)
}

// Open creates/binds the buckets and starts the job watcher.
func Open(ctx context.Context, js jetstream.JetStream, leaseTTL time.Duration) (*Store, error) {
	return OpenWith(ctx, js, leaseTTL, true)
}

// BucketConfigs are the KV buckets the notifier needs (provisioned by
// infra/nats in prod; created here only with autoCreate).
func BucketConfigs(leaseTTL time.Duration) []jetstream.KeyValueConfig {
	return []jetstream.KeyValueConfig{
		{Bucket: JobsBucket, History: 1, Description: "notifier durable jobs (timers, retries, digests)"},
		{Bucket: LeaseBucket, History: 1, TTL: leaseTTL, Description: "notifier job leases"},
		{Bucket: StateBucket, History: 1, TTL: stateMaxAge, Description: "notifier dedupe/ack/session state"},
	}
}

// OpenWith binds the KV buckets; with autoCreate (dev, WM_NATS_AUTO_CREATE)
// missing buckets are created (contract v1.1 R1: no stream creation in prod).
func OpenWith(ctx context.Context, js jetstream.JetStream, leaseTTL time.Duration, autoCreate bool) (*Store, error) {
	kvs := make([]jetstream.KeyValue, 0, 3)
	for _, cfg := range BucketConfigs(leaseTTL) {
		var kv jetstream.KeyValue
		var err error
		if autoCreate {
			kv, err = js.CreateOrUpdateKeyValue(ctx, cfg)
		} else {
			kv, err = js.KeyValue(ctx, cfg.Bucket)
			if errors.Is(err, jetstream.ErrBucketNotFound) {
				err = fmt.Errorf("KV bucket missing (provisioned by infra/nats bootstrap; WM_NATS_AUTO_CREATE=true only in dev): %w", err)
			}
		}
		if err != nil {
			return nil, fmt.Errorf("kv %s: %w", cfg.Bucket, err)
		}
		kvs = append(kvs, kv)
	}
	jobs, leases, state := kvs[0], kvs[1], kvs[2]
	s := &Store{jobs: jobs, leases: leases, state: state, cache: map[string]ports.Job{}, ready: make(chan struct{})}
	w, err := jobs.WatchAll(ctx)
	if err != nil {
		return nil, err
	}
	go s.watch(ctx, w)
	select {
	case <-s.ready:
	case <-time.After(30 * time.Second):
		return nil, errors.New("kv: initial job load timed out")
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return s, nil
}

func (s *Store) watch(ctx context.Context, w jetstream.KeyWatcher) {
	defer func() { _ = w.Stop() }()
	readyOnce := sync.Once{}
	for {
		select {
		case <-ctx.Done():
			return
		case e, ok := <-w.Updates():
			if !ok {
				return
			}
			if e == nil {
				readyOnce.Do(func() { close(s.ready) })
				continue
			}
			s.mu.Lock()
			if e.Operation() != jetstream.KeyValuePut {
				delete(s.cache, e.Key())
			} else {
				var j ports.Job
				if json.Unmarshal(e.Value(), &j) == nil {
					s.cache[e.Key()] = j
				}
			}
			s.mu.Unlock()
		}
	}
}

// Put implements ports.JobStore.
func (s *Store) Put(ctx context.Context, j ports.Job) error {
	b, err := json.Marshal(j)
	if err != nil {
		return err
	}
	k := key(j.ID)
	if _, err := s.jobs.Put(ctx, k, b); err != nil {
		return err
	}
	s.mu.Lock()
	s.cache[k] = j
	s.mu.Unlock()
	_ = s.leases.Delete(ctx, k)
	return nil
}

// Get implements ports.JobStore.
func (s *Store) Get(ctx context.Context, id string) (ports.Job, bool, error) {
	e, err := s.jobs.Get(ctx, key(id))
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return ports.Job{}, false, nil
	}
	if err != nil {
		return ports.Job{}, false, err
	}
	var j ports.Job
	return j, true, json.Unmarshal(e.Value(), &j)
}

// Delete implements ports.JobStore.
func (s *Store) Delete(ctx context.Context, id string) error {
	k := key(id)
	if err := s.jobs.Delete(ctx, k); err != nil && !errors.Is(err, jetstream.ErrKeyNotFound) {
		return err
	}
	s.mu.Lock()
	delete(s.cache, k)
	s.mu.Unlock()
	_ = s.leases.Delete(ctx, k)
	return nil
}

// List implements ports.JobStore (from the watched cache).
func (s *Store) List(context.Context) ([]ports.Job, error) {
	s.mu.RLock()
	out := make([]ports.Job, 0, len(s.cache))
	for _, j := range s.cache {
		out = append(out, j)
	}
	s.mu.RUnlock()
	sort.Slice(out, func(i, k int) bool { return out[i].DueAt.Before(out[k].DueAt) })
	return out, nil
}

// Claim implements ports.JobStore: KV Create fails when another replica holds
// the lease; the lease bucket TTL expires abandoned leases.
func (s *Store) Claim(ctx context.Context, id, owner string, _ time.Duration) (bool, error) {
	_, err := s.leases.Create(ctx, key(id), []byte(owner))
	if errors.Is(err, jetstream.ErrKeyExists) {
		return false, nil
	}
	return err == nil, err
}

// FirstSeen implements ports.StateStore.
func (s *Store) FirstSeen(ctx context.Context, k string, _ time.Duration) (bool, error) {
	_, err := s.state.Create(ctx, "seen."+key(k), []byte("1"))
	if errors.Is(err, jetstream.ErrKeyExists) {
		return false, nil
	}
	return err == nil, err
}

// MarkAcked implements ports.StateStore.
func (s *Store) MarkAcked(ctx context.Context, alertID, action string) error {
	_, err := s.state.Put(ctx, "ack."+key(alertID), []byte(action))
	return err
}

// Acked implements ports.StateStore.
func (s *Store) Acked(ctx context.Context, alertID string) (bool, error) {
	e, err := s.state.Get(ctx, "ack."+key(alertID))
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return string(e.Value()) != "escalate", nil
}

// TouchSession implements ports.StateStore.
func (s *Store) TouchSession(ctx context.Context, phone string, at time.Time) error {
	if last, ok, err := s.LastInbound(ctx, phone); err == nil && ok && !at.After(last) {
		return nil
	}
	_, err := s.state.Put(ctx, "session."+key(phone), []byte(at.UTC().Format(time.RFC3339Nano)))
	return err
}

// LastInbound implements ports.StateStore.
func (s *Store) LastInbound(ctx context.Context, phone string) (time.Time, bool, error) {
	e, err := s.state.Get(ctx, "session."+key(phone))
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, err
	}
	t, err := time.Parse(time.RFC3339Nano, string(e.Value()))
	return t, err == nil, err
}

// RememberPhone implements ports.StateStore.
func (s *Store) RememberPhone(ctx context.Context, userID, phone string) error {
	_, err := s.state.Put(ctx, "phone."+key(userID), []byte(phone))
	return err
}

// PhoneOf implements ports.StateStore.
func (s *Store) PhoneOf(ctx context.Context, userID string) (string, bool, error) {
	e, err := s.state.Get(ctx, "phone."+key(userID))
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return string(e.Value()), true, nil
}

// AddDigest implements ports.StateStore with optimistic concurrency.
func (s *Store) AddDigest(ctx context.Context, userID string, it ports.DigestItem) (int, error) {
	k := "digest." + key(userID)
	for i := 0; i < 10; i++ {
		var items []ports.DigestItem
		e, err := s.state.Get(ctx, k)
		switch {
		case errors.Is(err, jetstream.ErrKeyNotFound):
			items = []ports.DigestItem{it}
			b, _ := json.Marshal(items)
			if _, err := s.state.Create(ctx, k, b); errors.Is(err, jetstream.ErrKeyExists) {
				continue
			} else if err != nil {
				return 0, err
			}
			return 1, nil
		case err != nil:
			return 0, err
		}
		_ = json.Unmarshal(e.Value(), &items)
		items = append(items, it)
		if len(items) > 500 {
			items = items[len(items)-500:]
		}
		b, _ := json.Marshal(items)
		if _, err := s.state.Update(ctx, k, b, e.Revision()); err != nil {
			continue
		}
		return len(items), nil
	}
	return 0, errors.New("kv: digest update contention")
}

// TakeDigest implements ports.StateStore.
func (s *Store) TakeDigest(ctx context.Context, userID string) ([]ports.DigestItem, error) {
	k := "digest." + key(userID)
	e, err := s.state.Get(ctx, k)
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var items []ports.DigestItem
	_ = json.Unmarshal(e.Value(), &items)
	if err := s.state.Delete(ctx, k, jetstream.LastRevision(e.Revision())); err != nil {
		return nil, err
	}
	return items, nil
}

// GetJSON implements ports.JSONState.
func (s *Store) GetJSON(ctx context.Context, k string, v any) (uint64, bool, error) {
	e, err := s.state.Get(ctx, "doc."+key(k))
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return e.Revision(), true, json.Unmarshal(e.Value(), v)
}

// PutJSON implements ports.JSONState (KV create/update with revision CAS).
func (s *Store) PutJSON(ctx context.Context, k string, v any, rev uint64) (uint64, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return 0, err
	}
	var nrev uint64
	if rev == 0 {
		nrev, err = s.state.Create(ctx, "doc."+key(k), b)
		if errors.Is(err, jetstream.ErrKeyExists) {
			return 0, ports.ErrConflict
		}
	} else {
		nrev, err = s.state.Update(ctx, "doc."+key(k), b, rev)
		var apiErr *jetstream.APIError
		if errors.Is(err, jetstream.ErrKeyExists) || (errors.As(err, &apiErr) && apiErr.ErrorCode == jetstream.JSErrCodeStreamWrongLastSequence) {
			return 0, ports.ErrConflict
		}
	}
	return nrev, err
}
