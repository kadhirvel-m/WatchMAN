// Package natsbus implements the JetStream publisher and durable consumers
// (explicit ack, max_deliver=8, backoff 1s,5s,15s,30s,60s…, DLQ) per
// contracts/README.md §1.
package natsbus

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"
)

// Streams from the contract (name → subjects, retention, max age).
var Streams = []jetstream.StreamConfig{
	{Name: "WM_EVENTS", Subjects: []string{"wm.event.>"}, MaxAge: 7 * 24 * time.Hour, Retention: jetstream.LimitsPolicy, Duplicates: 10 * time.Minute},
	{Name: "WM_ALERTS", Subjects: []string{"wm.alert.>"}, MaxAge: 7 * 24 * time.Hour, Retention: jetstream.LimitsPolicy, Duplicates: 10 * time.Minute},
	{Name: "WM_HEALTH", Subjects: []string{"wm.health.>"}, MaxAge: 2 * 24 * time.Hour, Retention: jetstream.LimitsPolicy, Duplicates: 2 * time.Minute},
	{Name: "WM_CMD", Subjects: []string{"wm.cmd.>"}, MaxAge: 7 * 24 * time.Hour, Retention: jetstream.InterestPolicy, Duplicates: 10 * time.Minute},
	{Name: "WM_CHAT", Subjects: []string{"wm.chat.>"}, MaxAge: 3 * 24 * time.Hour, Retention: jetstream.LimitsPolicy, Duplicates: 10 * time.Minute},
	{Name: "WM_DLQ", Subjects: []string{"wm.dlq.>"}, MaxAge: 30 * 24 * time.Hour, Retention: jetstream.LimitsPolicy},
}

// Backoff is the redelivery schedule (len must be <= MaxDeliver).
var Backoff = []time.Duration{time.Second, 5 * time.Second, 15 * time.Second, 30 * time.Second, 60 * time.Second, 120 * time.Second, 300 * time.Second}

// MaxDeliver is the contract's max deliveries before DLQ.
const MaxDeliver = 8

// Bus wraps a NATS connection and JetStream context.
type Bus struct {
	NC  *nats.Conn
	JS  jetstream.JetStream
	Log *slog.Logger
	// Permanent reports errors that must not be retried (sent to DLQ at once).
	Permanent func(error) bool
	// OnOutcome observes handler outcomes (metrics).
	OnOutcome func(consumer, outcome string, d time.Duration)
	mu        sync.Mutex
	ctxs      []jetstream.ConsumeContext
}

// Connect dials NATS with reconnect forever and returns a Bus.
func Connect(url, name, creds string, log *slog.Logger) (*Bus, error) {
	opts := []nats.Option{nats.Name(name), nats.MaxReconnects(-1), nats.ReconnectWait(2 * time.Second), nats.Timeout(5 * time.Second),
		nats.DisconnectErrHandler(func(_ *nats.Conn, err error) { log.Warn("nats disconnected", "err", err) }),
		nats.ReconnectHandler(func(c *nats.Conn) { log.Info("nats reconnected", "url", c.ConnectedUrlRedacted()) })}
	if creds != "" {
		opts = append(opts, nats.UserCredentials(creds))
	}
	nc, err := nats.Connect(url, opts...)
	if err != nil {
		return nil, fmt.Errorf("nats connect: %w", err)
	}
	js, err := jetstream.New(nc)
	if err != nil {
		nc.Close()
		return nil, err
	}
	return &Bus{NC: nc, JS: js, Log: log}, nil
}

// EnsureStreams creates missing streams (existing ones are left untouched).
func (b *Bus) EnsureStreams(ctx context.Context) error {
	for _, cfg := range Streams {
		if _, err := b.JS.Stream(ctx, cfg.Name); err == nil {
			continue
		} else if !errors.Is(err, jetstream.ErrStreamNotFound) {
			return err
		}
		if _, err := b.JS.CreateStream(ctx, cfg); err != nil && !errors.Is(err, jetstream.ErrStreamNameAlreadyInUse) {
			return fmt.Errorf("create stream %s: %w", cfg.Name, err)
		}
	}
	return nil
}

// Publish implements ports.Publisher (JSON, Nats-Msg-Id dedupe, traceparent header).
func (b *Bus) Publish(ctx context.Context, subject, msgID string, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	msg := nats.NewMsg(subject)
	msg.Data = data
	msg.Header.Set("Content-Type", "application/json")
	otel.GetTextMapPropagator().Inject(ctx, propagation.HeaderCarrier(msg.Header))
	opts := []jetstream.PublishOpt{}
	if msgID != "" {
		opts = append(opts, jetstream.WithMsgID(msgID))
	}
	pctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	_, err = b.JS.PublishMsg(pctx, msg, opts...)
	return err
}

// Handler processes one message payload; subjectTail is the last subject token.
type Handler func(ctx context.Context, subject string, data []byte) error

// Consume starts a durable pull consumer on stream with filter subject.
func (b *Bus) Consume(ctx context.Context, stream, durable, filter string, h Handler) error {
	cons, err := b.JS.CreateOrUpdateConsumer(ctx, stream, jetstream.ConsumerConfig{
		Durable: durable, FilterSubject: filter, AckPolicy: jetstream.AckExplicitPolicy, MaxDeliver: MaxDeliver,
		BackOff: Backoff, AckWait: 30 * time.Second, MaxAckPending: 256, DeliverPolicy: jetstream.DeliverAllPolicy,
	})
	if err != nil {
		return fmt.Errorf("consumer %s: %w", durable, err)
	}
	cc, err := cons.Consume(func(m jetstream.Msg) { b.handle(ctx, durable, m, h) }, jetstream.PullMaxMessages(64))
	if err != nil {
		return err
	}
	b.mu.Lock()
	b.ctxs = append(b.ctxs, cc)
	b.mu.Unlock()
	return nil
}

func (b *Bus) handle(parent context.Context, consumer string, m jetstream.Msg, h Handler) {
	start := time.Now()
	ctx := otel.GetTextMapPropagator().Extract(parent, propagation.HeaderCarrier(m.Headers()))
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	meta, _ := m.Metadata()
	attempts := uint64(1)
	if meta != nil {
		attempts = meta.NumDelivered
	}
	err := safeCall(func() error { return h(ctx, m.Subject(), m.Data()) })
	outcome := "ok"
	switch {
	case err == nil:
		_ = m.Ack()
	case (b.Permanent != nil && b.Permanent(err)) || attempts >= MaxDeliver:
		outcome = "dlq"
		b.Log.ErrorContext(ctx, "message dead-lettered", "consumer", consumer, "subject", m.Subject(), "attempts", attempts, "err", err)
		if derr := b.DeadLetter(ctx, consumer, m, err, int(attempts)); derr != nil {
			b.Log.ErrorContext(ctx, "dlq publish failed; will redeliver", "err", derr)
			_ = m.Nak()
			outcome = "dlq_failed"
			break
		}
		_ = m.Term()
	default:
		outcome = "retry"
		b.Log.WarnContext(ctx, "message failed; will retry", "consumer", consumer, "subject", m.Subject(), "attempts", attempts, "err", err)
		_ = m.Nak() // server applies BackOff schedule
	}
	if b.OnOutcome != nil {
		b.OnOutcome(consumer, outcome, time.Since(start))
	}
}

func safeCall(f func() error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic in handler: %v", r)
		}
	}()
	return f()
}

// DeadLetter publishes the original message wrapped with error details to wm.dlq.<origin>.
func (b *Bus) DeadLetter(ctx context.Context, consumer string, m jetstream.Msg, cause error, attempts int) error {
	var payload any
	if json.Valid(m.Data()) {
		payload = json.RawMessage(m.Data())
	} else {
		payload = m.Data()
	}
	msg := map[string]any{"schema_version": 1, "origin_subject": m.Subject(), "consumer": consumer, "error": truncate(cause.Error(), 3900),
		"attempts": attempts, "payload": payload, "at": time.Now().UTC().Format(time.RFC3339Nano)}
	if id := m.Headers().Get("Nats-Msg-Id"); id != "" {
		msg["msg_id"] = id
	}
	return b.Publish(ctx, "wm.dlq."+m.Subject(), "", msg)
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// LastToken returns the final subject token (tenant id or service name).
func LastToken(subject string) string {
	if i := strings.LastIndexByte(subject, '.'); i >= 0 {
		return subject[i+1:]
	}
	return subject
}

// BusStatus implements ports.BusHealth.
func (b *Bus) BusStatus(ctx context.Context) map[string]any {
	out := map[string]any{"connected": b.NC.IsConnected(), "status": b.NC.Status().String()}
	streams := map[string]any{}
	for _, s := range Streams {
		st, err := b.JS.Stream(ctx, s.Name)
		if err != nil {
			streams[s.Name] = map[string]any{"error": err.Error()}
			continue
		}
		info, err := st.Info(ctx)
		if err != nil {
			continue
		}
		streams[s.Name] = map[string]any{"messages": info.State.Msgs, "bytes": info.State.Bytes, "consumers": info.State.Consumers}
	}
	out["streams"] = streams
	return out
}

// Ready reports connection health.
func (b *Bus) Ready() error {
	if !b.NC.IsConnected() {
		return errors.New("nats not connected")
	}
	return nil
}

// Close drains consumers and the connection.
func (b *Bus) Close() {
	b.mu.Lock()
	for _, c := range b.ctxs {
		c.Drain()
	}
	b.mu.Unlock()
	_ = b.NC.Drain()
}
