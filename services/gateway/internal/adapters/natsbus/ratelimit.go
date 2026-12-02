package natsbus

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"sync"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

// DefaultRateLimitBucket is the JetStream KV bucket holding shared rate-limit
// state (infra-provisioned; created here only with WM_NATS_AUTO_CREATE).
const DefaultRateLimitBucket = "WM_RATELIMIT"

// ErrRateContention is returned when CAS retries are exhausted.
var ErrRateContention = errors.New("rate limit: kv contention")

// KVRateStore keeps GCRA state (the "theoretical arrival time", unix nanos)
// per key in a JetStream KV bucket shared by every gateway replica. Updates
// are compare-and-set on the entry revision, so concurrent replicas never
// lose increments. GCRA is exactly a token bucket (rate 1/interval, burst).
type KVRateStore struct {
	JS         jetstream.JetStream
	Bucket     string
	AutoCreate bool
	Retries    int

	mu sync.Mutex
	kv jetstream.KeyValue
}

// NewKVRateStore binds the bucket lazily (a missing bucket only causes
// fallbacks until infra creates it).
func NewKVRateStore(js jetstream.JetStream, bucket string, autoCreate bool) *KVRateStore {
	if bucket == "" {
		bucket = DefaultRateLimitBucket
	}
	return &KVRateStore{JS: js, Bucket: bucket, AutoCreate: autoCreate, Retries: 6}
}

func (s *KVRateStore) store(ctx context.Context) (jetstream.KeyValue, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.kv != nil {
		return s.kv, nil
	}
	kv, err := s.JS.KeyValue(ctx, s.Bucket)
	if errors.Is(err, jetstream.ErrBucketNotFound) && s.AutoCreate {
		kv, err = s.JS.CreateKeyValue(ctx, jetstream.KeyValueConfig{Bucket: s.Bucket, History: 1, TTL: 25 * time.Hour, // same config as ai-brain (daily windows)
			Description: "gateway/ai-brain shared rate limits (dev auto-create)"})
	}
	if err != nil {
		return nil, fmt.Errorf("rate limit bucket %s: %w", s.Bucket, err)
	}
	s.kv = kv
	return kv, nil
}

// TakeGCRA consumes one request for key under a token bucket of `burst`
// tokens refilled every `interval`; it reports whether the request is allowed.
func (s *KVRateStore) TakeGCRA(ctx context.Context, key string, interval time.Duration, burst int, now time.Time) (bool, error) {
	kv, err := s.store(ctx)
	if err != nil {
		return false, err
	}
	limit := time.Duration(burst) * interval
	for i := 0; i < s.Retries; i++ {
		var tat time.Time
		var rev uint64
		e, err := kv.Get(ctx, key)
		switch {
		case errors.Is(err, jetstream.ErrKeyNotFound) || errors.Is(err, jetstream.ErrKeyDeleted):
		case err != nil:
			return false, err
		default:
			rev = e.Revision()
			if n, perr := strconv.ParseInt(string(e.Value()), 10, 64); perr == nil {
				tat = time.Unix(0, n)
			}
		}
		if tat.Before(now) {
			tat = now
		}
		next := tat.Add(interval)
		if next.Sub(now) > limit {
			return false, nil
		}
		val := []byte(strconv.FormatInt(next.UnixNano(), 10))
		if rev == 0 {
			_, err = kv.Create(ctx, key, val)
		} else {
			_, err = kv.Update(ctx, key, val, rev)
		}
		if err == nil {
			return true, nil
		}
		if errors.Is(err, jetstream.ErrKeyExists) || isWrongSequence(err) {
			continue // another replica won the race: re-read
		}
		return false, err
	}
	return false, ErrRateContention
}

func isWrongSequence(err error) bool {
	var apiErr *jetstream.APIError
	return errors.As(err, &apiErr) && apiErr.ErrorCode == jetstream.JSErrCodeStreamWrongLastSequence
}
