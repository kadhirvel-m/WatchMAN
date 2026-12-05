// Package natsbus implements the JetStream publisher, durable consumers
// (explicit ack, ack_wait 30 s with in-progress heartbeats, max_deliver 8,
// backoff 5s…600s, DLQ) and ephemeral ordered fan-out consumers per
// contracts/README.md §1 (v1.1 R1).
//
// Streams and durable consumers are provisioned by infra/nats (bootstrap job),
// the single source of truth. The bus only binds to them; it creates streams
// and durables only when AutoCreate is set (WM_NATS_AUTO_CREATE=true, dev/test),
// using the identical configuration.
package natsbus

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/propagation"

	"github.com/watchman/gateway/internal/ports"
)

// Streams mirror infra/nats/streams/*.json (the single source of truth); they
// are only created here in dev with AutoCreate.
var Streams = []jetstream.StreamConfig{
	stream("WM_EVENTS", []string{"wm.event.>"}, jetstream.LimitsPolicy, 20<<30, 7*24*time.Hour),
	stream("WM_ALERTS", []string{"wm.alert.>"}, jetstream.LimitsPolicy, 5<<30, 7*24*time.Hour),
	stream("WM_HEALTH", []string{"wm.health.>"}, jetstream.LimitsPolicy, 5<<30, 2*24*time.Hour),
	stream("WM_CMD", []string{"wm.cmd.clip.request.>", "wm.cmd.escrow.keyframe.>", "wm.cmd.deterrence.>", "wm.cmd.face.enrol.>"}, jetstream.WorkQueuePolicy, 2<<30, 7*24*time.Hour),
	stream("WM_CTRL", []string{"wm.cmd.config.changed.>", "wm.cmd.emergency.>", "wm.cmd.clip.ready.>", "wm.cmd.suppression.>"}, jetstream.LimitsPolicy, 1<<30, 24*time.Hour),
	stream("WM_CHAT", []string{"wm.chat.>"}, jetstream.LimitsPolicy, 2<<30, 3*24*time.Hour),
	stream("WM_DLQ", []string{"wm.dlq.>"}, jetstream.LimitsPolicy, 5<<30, 30*24*time.Hour),
}

func stream(name string, subjects []string, ret jetstream.RetentionPolicy, maxBytes int64, maxAge time.Duration) jetstream.StreamConfig {
	return jetstream.StreamConfig{Name: name, Subjects: subjects, Retention: ret, MaxBytes: maxBytes, MaxAge: maxAge, MaxMsgSize: 1 << 20,
		MaxMsgs: -1, MaxMsgsPerSubject: -1, MaxConsumers: -1, Storage: jetstream.FileStorage, Discard: jetstream.DiscardOld, Replicas: 1,
		Duplicates: 2 * time.Minute, DenyDelete: true, AllowDirect: true}
}

// streamFor applies the WM_CMD shard partitioning transform (infra/nats:
// wm.cmd.clip.request.<tenant>.<camera> -> ...<tenant>.<camera>.<partition>).
func streamFor(cfg jetstream.StreamConfig, shards int) jetstream.StreamConfig {
	if cfg.Name == "WM_CMD" {
		if shards < 1 {
			shards = 1
		}
		cfg.SubjectTransform = &jetstream.SubjectTransformConfig{Source: "wm.cmd.clip.request.*.*",
			Destination: fmt.Sprintf("wm.cmd.clip.request.{{wildcard(1)}}.{{wildcard(2)}}.{{partition(%d,2)}}", shards)}
	}
	return cfg
}

// Backoff is the redelivery schedule (len must be < MaxDeliver).
var Backoff = []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second, 60 * time.Second, 120 * time.Second, 300 * time.Second, 600 * time.Second}

// Consumer tunables fixed by contract v1.1 R1.
const (
	MaxDeliver = 8
	AckWait    = 30 * time.Second
	// HandlerTimeout bounds one handler invocation (kept alive by in-progress acks).
	HandlerTimeout = 2 * time.Minute
)

// inProgressEvery is how often a running handler extends its ack deadline.
// NATS rewrites ack_wait to the first backoff step (5 s) when a backoff is
// set, so slow handlers must heartbeat well inside that.
var inProgressEvery = 2 * time.Second

// SetInProgressEvery overrides the in-progress interval (tests); returns a restore func.
func SetInProgressEvery(d time.Duration) func() {
	old := inProgressEvery
	inProgressEvery = d
	return func() { inProgressEvery = old }
}

// ConsumerConfig is the durable consumer definition (identical to infra/nats/consumers).
func ConsumerConfig(durable, filter string) jetstream.ConsumerConfig {
	return jetstream.ConsumerConfig{
		Durable: durable, FilterSubject: filter, AckPolicy: jetstream.AckExplicitPolicy, MaxDeliver: MaxDeliver,
		BackOff: Backoff, AckWait: AckWait, MaxAckPending: 1000, MaxWaiting: 512, DeliverPolicy: jetstream.DeliverAllPolicy,
		ReplayPolicy: jetstream.ReplayInstantPolicy, Description: durable + " on " + filter,
	}
}

// Bus wraps a NATS connection and JetStream context.
type Bus struct {
	NC  *nats.Conn
	JS  jetstream.JetStream
	Log *slog.Logger
	// Permanent reports errors that must not be retried (sent to DLQ at once).
	Permanent func(error) bool
	// OnOutcome observes handler outcomes (metrics).
	OnOutcome func(consumer, outcome string, d time.Duration)
	// AutoCreate allows creating missing streams/durables (WM_NATS_AUTO_CREATE, dev only).
	AutoCreate bool
	// Shards is the stream-gateway replica count used for the WM_CMD partition transform (dev).
	Shards int
	mu     sync.Mutex
	ctxs   []jetstream.ConsumeContext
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

// EnsureStreams verifies every contract stream exists. Missing streams are
// created only with AutoCreate (dev); in prod they come from infra/nats.
func (b *Bus) EnsureStreams(ctx context.Context) error {
	var missing []string
	for _, cfg := range Streams {
		if _, err := b.JS.Stream(ctx, cfg.Name); err == nil {
			continue
		} else if !errors.Is(err, jetstream.ErrStreamNotFound) {
			return err
		}
		if !b.AutoCreate {
			missing = append(missing, cfg.Name)
			continue
		}
		if _, err := b.JS.CreateStream(ctx, streamFor(cfg, b.Shards)); err != nil && !errors.Is(err, jetstream.ErrStreamNameAlreadyInUse) {
			return fmt.Errorf("create stream %s: %w", cfg.Name, err)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("jetstream streams missing (provisioned by infra/nats bootstrap; set WM_NATS_AUTO_CREATE=true only in dev): %s", strings.Join(missing, ", "))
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
	if isCoreSubject(subject) {
		// core NATS request subjects (no stream; queue-group consumers, e.g.
		// wm.cmd.rule_test.request.<tenant> -> vision-worker-rule-test).
		if msgID != "" {
			msg.Header.Set(nats.MsgIdHdr, msgID)
		}
		return b.NC.PublishMsg(msg)
	}
	opts := []jetstream.PublishOpt{}
	if msgID != "" {
		opts = append(opts, jetstream.WithMsgID(msgID))
	}
	pctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	_, err = b.JS.PublishMsg(pctx, msg, opts...)
	return err
}

// CoreSubjects are published on core NATS (not captured by any stream).
var CoreSubjects = []string{"wm.cmd.rule_test.request."}

func isCoreSubject(subject string) bool {
	for _, p := range CoreSubjects {
		if strings.HasPrefix(subject, p) {
			return true
		}
	}
	return false
}

// Handler processes one message payload; subjectTail is the last subject token.
type Handler func(ctx context.Context, subject string, data []byte) error

// Consume binds to the durable pull consumer (created by infra/nats; created
// here only with AutoCreate) and processes messages with explicit ack.
func (b *Bus) Consume(ctx context.Context, stream, durable, filter string, h Handler) error {
	var cons jetstream.Consumer
	var err error
	if b.AutoCreate {
		cons, err = b.JS.CreateOrUpdateConsumer(ctx, stream, ConsumerConfig(durable, filter))
	} else {
		cons, err = b.JS.Consumer(ctx, stream, durable)
		if errors.Is(err, jetstream.ErrConsumerNotFound) {
			err = fmt.Errorf("durable %s/%s missing (provisioned by infra/nats bootstrap): %w", stream, durable, err)
		}
	}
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

// ConsumeOrdered starts a per-replica ephemeral ordered consumer (DeliverNew)
// for fan-out subjects on WM_CTRL (config.changed, emergency). Every replica
// sees every message; handler errors are logged (no redelivery: the handlers
// must be idempotent refreshes).
func (b *Bus) ConsumeOrdered(ctx context.Context, stream, name string, filters []string, h Handler) error {
	cons, err := b.JS.OrderedConsumer(ctx, stream, jetstream.OrderedConsumerConfig{FilterSubjects: filters, DeliverPolicy: jetstream.DeliverNewPolicy})
	if err != nil {
		return fmt.Errorf("ordered consumer %s: %w", name, err)
	}
	cc, err := cons.Consume(func(m jetstream.Msg) {
		start := time.Now()
		hctx := otel.GetTextMapPropagator().Extract(ctx, propagation.HeaderCarrier(m.Headers()))
		hctx, cancel := context.WithTimeout(hctx, HandlerTimeout)
		defer cancel()
		outcome := "ok"
		if err := safeCall(func() error { return h(hctx, m.Subject(), m.Data()) }); err != nil {
			outcome = "error"
			b.Log.WarnContext(hctx, "fan-out message failed", "consumer", name, "subject", m.Subject(), "err", err)
		}
		if b.OnOutcome != nil {
			b.OnOutcome(name, outcome, time.Since(start))
		}
	})
	if err != nil {
		return err
	}
	b.mu.Lock()
	b.ctxs = append(b.ctxs, cc)
	b.mu.Unlock()
	return nil
}

// inProgress keeps the ack deadline alive while a handler runs longer than
// the in-progress interval (contract: handlers that may exceed 10 s send in-progress acks).
func inProgress(ctx context.Context, m jetstream.Msg, every time.Duration) func() {
	done := make(chan struct{})
	go func() {
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-ctx.Done():
				return
			case <-t.C:
				_ = m.InProgress()
			}
		}
	}()
	return func() { close(done) }
}

func (b *Bus) handle(parent context.Context, consumer string, m jetstream.Msg, h Handler) {
	start := time.Now()
	ctx := otel.GetTextMapPropagator().Extract(parent, propagation.HeaderCarrier(m.Headers()))
	ctx, cancel := context.WithTimeout(ctx, HandlerTimeout)
	defer cancel()
	meta, _ := m.Metadata()
	attempts := uint64(1)
	if meta != nil {
		attempts = meta.NumDelivered
	}
	stop := inProgress(ctx, m, inProgressEvery)
	err := safeCall(func() error { return h(ctx, m.Subject(), m.Data()) })
	stop()
	outcome := "ok"
	switch {
	case err == nil:
		if aerr := m.Ack(); aerr != nil {
			// SF-07: processed but not acked -> one idempotent redelivery; make it visible.
			outcome = "ack_failed"
			b.Log.WarnContext(ctx, "ack failed; message will be redelivered (handlers are idempotent)", "consumer", consumer, "subject", m.Subject(), "err", aerr)
		}
	case (b.Permanent != nil && b.Permanent(err)) || attempts >= MaxDeliver:
		outcome = "dlq"
		b.Log.ErrorContext(ctx, "message dead-lettered", "consumer", consumer, "subject", m.Subject(), "attempts", attempts, "err", err)
		if derr := b.DeadLetter(ctx, consumer, m, err, int(attempts)); derr != nil {
			// At max_deliver the server will not redeliver: the message is lost unless the DLQ recovers.
			b.Log.ErrorContext(ctx, "dlq publish failed; redelivery only if attempts remain", "consumer", consumer, "subject", m.Subject(), "attempts", attempts, "err", derr)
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

// ReplayDLQ re-publishes dead-lettered messages whose origin subject starts
// with originPrefix (a trailing ">" or "*" is ignored) to that origin subject,
// scanning WM_DLQ from fromSeq. The original Nats-Msg-Id is kept so a replay
// repeated within the duplicate window is de-duplicated by JetStream.
func (b *Bus) ReplayDLQ(ctx context.Context, originPrefix string, fromSeq uint64, limit int, dryRun bool) (ports.DLQReplayResult, error) {
	res := ports.DLQReplayResult{DryRun: dryRun, FromSeq: fromSeq, OriginLike: originPrefix, Subjects: []string{}, Errors: []string{}}
	prefix := strings.TrimRight(originPrefix, ">*")
	if limit <= 0 || limit > 1000 {
		limit = 100
	}
	stream, err := b.JS.Stream(ctx, "WM_DLQ")
	if err != nil {
		return res, err
	}
	info, err := stream.Info(ctx)
	if err != nil {
		return res, err
	}
	seq := fromSeq
	if seq < info.State.FirstSeq {
		seq = info.State.FirstSeq
	}
	seen := map[string]bool{}
	const maxScan = 20000
	for ; seq <= info.State.LastSeq && res.Scanned < maxScan && res.Replayed < limit; seq++ {
		if err := ctx.Err(); err != nil {
			return res, err
		}
		m, err := stream.GetMsg(ctx, seq)
		if errors.Is(err, jetstream.ErrMsgNotFound) {
			continue
		}
		if err != nil {
			return res, err
		}
		res.Scanned++
		res.LastSeq = seq
		var d struct {
			Origin  string          `json:"origin_subject"`
			MsgID   string          `json:"msg_id"`
			Payload json.RawMessage `json:"payload"`
		}
		if err := json.Unmarshal(m.Data, &d); err != nil || d.Origin == "" || len(d.Payload) == 0 || !strings.HasPrefix(d.Origin, prefix) || strings.HasPrefix(d.Origin, "wm.dlq.") {
			res.Skipped++
			continue
		}
		data := []byte(d.Payload)
		var s string
		if json.Unmarshal(d.Payload, &s) == nil {
			// non-JSON originals are stored base64-encoded
			if raw, err := base64.StdEncoding.DecodeString(s); err == nil {
				data = raw
			}
		}
		if !dryRun {
			msg := nats.NewMsg(d.Origin)
			msg.Data = data
			msg.Header.Set("Content-Type", "application/json")
			msg.Header.Set("Wm-Replayed-From-Seq", fmt.Sprint(seq))
			opts := []jetstream.PublishOpt{}
			if d.MsgID != "" {
				opts = append(opts, jetstream.WithMsgID(d.MsgID))
			}
			pctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			_, err := b.JS.PublishMsg(pctx, msg, opts...)
			cancel()
			if err != nil {
				if len(res.Errors) < 20 {
					res.Errors = append(res.Errors, d.Origin+": "+err.Error())
				}
				continue
			}
		}
		res.Replayed++
		if !seen[d.Origin] && len(res.Subjects) < 100 {
			seen[d.Origin] = true
			res.Subjects = append(res.Subjects, d.Origin)
		}
	}
	return res, nil
}

var (
	dlqUUID  = regexp.MustCompile(`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`)
	dlqPhone = regexp.MustCompile(`\+?[0-9]{10,15}`)
	dlqKeyV  = regexp.MustCompile(`(?i)"(token|secret|password|authorization|api_key|phone_e164|phone|email|rtsp_url[a-z_]*)"\s*:\s*"[^"]*"`)
)

// redactPreview truncates a payload and masks secrets, phones and credentials.
func redactPreview(b []byte) string {
	s := string(b)
	if len(s) > 600 {
		s = s[:600]
	}
	s = dlqKeyV.ReplaceAllString(s, `"$1":"[redacted]"`)
	s = dlqPhone.ReplaceAllString(s, "[number]")
	if len(s) > 300 {
		s = s[:300] + "…"
	}
	return s
}

// InspectDLQ scans the newest WM_DLQ messages (≤ 2000) and groups them by
// origin subject with the tenant token wildcarded; previews are redacted.
func (b *Bus) InspectDLQ(ctx context.Context, samplesPerSubject int) ([]ports.DLQSubject, int64, error) {
	stream, err := b.JS.Stream(ctx, "WM_DLQ")
	if err != nil {
		return nil, 0, err
	}
	info, err := stream.Info(ctx)
	if err != nil {
		return nil, 0, err
	}
	total := int64(info.State.Msgs)
	first := info.State.FirstSeq
	if info.State.LastSeq > 2000 && info.State.LastSeq-2000 > first {
		first = info.State.LastSeq - 2000
	}
	groups := map[string]*ports.DLQSubject{}
	var order []string
	for seq := info.State.LastSeq; seq >= first && seq > 0; seq-- {
		if err := ctx.Err(); err != nil {
			return nil, 0, err
		}
		m, err := stream.GetMsg(ctx, seq)
		if errors.Is(err, jetstream.ErrMsgNotFound) {
			continue
		}
		if err != nil {
			return nil, 0, err
		}
		var d struct {
			Origin   string          `json:"origin_subject"`
			Error    string          `json:"error"`
			Attempts int64           `json:"attempts"`
			Payload  json.RawMessage `json:"payload"`
		}
		_ = json.Unmarshal(m.Data, &d)
		toks := strings.Split(d.Origin, ".")
		tenant := ""
		if n := len(toks); n > 0 && dlqUUID.MatchString(toks[n-1]) {
			tenant, toks[n-1] = toks[n-1], "*"
		}
		pattern := strings.Join(toks, ".")
		g := groups[pattern]
		if g == nil {
			g = &ports.DLQSubject{Subject: "wm.dlq." + pattern, Origin: pattern, LastError: d.Error}
			groups[pattern] = g
			order = append(order, pattern)
		}
		g.Count++
		t := m.Time
		if g.NewestAt == nil {
			g.NewestAt = &t
		}
		g.OldestAt = &t
		if len(g.Samples) < samplesPerSubject {
			e := d.Error
			if len(e) > 300 {
				e = e[:300]
			}
			g.Samples = append(g.Samples, ports.DLQSample{Seq: seq, ReceivedAt: t, Attempts: d.Attempts, Error: dlqPhone.ReplaceAllString(e, "[number]"), TenantID: tenant, Preview: redactPreview(d.Payload)})
		}
	}
	out := make([]ports.DLQSubject, 0, len(order))
	for _, k := range order {
		out = append(out, *groups[k])
	}
	return out, total, nil
}
