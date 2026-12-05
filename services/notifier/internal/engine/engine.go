// Package engine is the notifier application core: it turns alert.raise
// messages into durable delivery jobs, runs escalation timers (N03), quiet
// hours/digests (N04), the 24 h session rule (N02), retries with backoff and
// SMS/voice fallback with DLQ (N01), and opt-out handling (N05).
package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/watchman/notifier/internal/contracts"
	"github.com/watchman/notifier/internal/domain"
	"github.com/watchman/notifier/internal/platform/clock"
	"github.com/watchman/notifier/internal/platform/ids"
	"github.com/watchman/notifier/internal/platform/logx"
	"github.com/watchman/notifier/internal/platform/telemetry"
	"github.com/watchman/notifier/internal/ports"
	"github.com/watchman/notifier/templates"
)

// ErrPermanent marks messages that can never be processed (to DLQ at once).
var ErrPermanent = errors.New("permanent failure")

func permanent(err error) error { return fmt.Errorf("%w: %v", ErrPermanent, err) }

// Config tunes the engine.
type Config struct {
	Owner         string        // replica id for job leases
	LeaseTTL      time.Duration // job claim lease
	Workers       int
	MaxMediaBytes int64
	DedupeTTL     time.Duration
	// Backlog additions (contracts/additions/notifier.md).
	IncidentWindow     time.Duration // BL-06 grouping window per site; 0 disables grouping
	UpdateMinGap       time.Duration // BL-06 min gap between threaded updates per user (life-safety exempt)
	MoreActions        bool          // BL-04 "More actions" list after in-session alerts
	TemplatesV2        bool          // BL-04 7-button wm_alert_v2 templates outside the 24 h window
	MaxClipBytes       int64         // BL-03 WhatsApp video cap (16 MB)
	DeterrenceCooldown time.Duration // BL-13 per-site cooldown for automatic deterrence
	// DrillPageSupport lets drills (flags.drill) reach the WatchMAN support
	// desk (WM_DRILL_PAGE_SUPPORT, default false).
	DrillPageSupport bool
}

// Engine wires ports together.
type Engine struct {
	Jobs  ports.JobStore
	State ports.StateStore
	Dir   ports.Directory
	WA    ports.WhatsApp
	SMS   ports.SMS
	Voice ports.Voice
	Push  ports.Push
	// PushBy routes push targets by platform (expo, fcm); falls back to Push.
	PushBy  map[string]ports.Push
	Media   ports.Media
	Pub     ports.Publisher
	Clock   clock.Clock
	Log     *slog.Logger
	Metrics *telemetry.Metrics
	Cat     *templates.Catalog
	Cfg     Config
	// Backlog ports (optional).
	Transcoder ports.Transcoder // BL-03 makes clips WhatsApp-compatible
	Cmd        ports.Commands   // BL-13 gateway control actions
	V2         *templates.V2    // backlog templates (whatsapp_v2.json)

	rt *runtime
}

// runtime is the engine's in-process mutable state.
type runtime struct {
	rateMu      sync.Mutex
	sent        map[string][]time.Time // user → send times (per-recipient rate limit)
	mediaMu     sync.Mutex
	media       map[string]string // alert → uploaded media id ("" when failed)
	policyMu    sync.Mutex
	policyCache map[string]ports.NotifyPolicy // last known (P03: DB down → cached)
}

// New builds an engine with defaults (e is a configuration value).
func New(e Engine) *Engine { //nolint:gocritic // configuration struct passed by value before runtime state exists
	if e.Cfg.LeaseTTL <= 0 {
		e.Cfg.LeaseTTL = 60 * time.Second
	}
	if e.Cfg.Workers <= 0 {
		e.Cfg.Workers = 16
	}
	if e.Cfg.MaxMediaBytes <= 0 {
		e.Cfg.MaxMediaBytes = 5 << 20
	}
	if e.Cfg.DedupeTTL <= 0 {
		e.Cfg.DedupeTTL = 7 * 24 * time.Hour
	}
	if e.Cfg.Owner == "" {
		e.Cfg.Owner = ids.NewV4()
	}
	if e.Cat == nil {
		e.Cat = templates.MustLoad()
	}
	if e.V2 == nil {
		e.V2 = templates.MustLoadV2()
	}
	if e.Cfg.UpdateMinGap <= 0 {
		e.Cfg.UpdateMinGap = 60 * time.Second
	}
	if e.Cfg.MaxClipBytes <= 0 {
		e.Cfg.MaxClipBytes = 16 << 20
	}
	if e.Cfg.DeterrenceCooldown <= 0 {
		e.Cfg.DeterrenceCooldown = 120 * time.Second
	}
	if e.Metrics == nil {
		e.Metrics = telemetry.NewMetrics("wm_notifier")
	}
	e.rt = &runtime{sent: map[string][]time.Time{}, media: map[string]string{}, policyCache: map[string]ports.NotifyPolicy{}}
	return &e
}

func (e *Engine) now() time.Time { return e.Clock.Now() }

// ---------------------------------------------------------------------------
// inbound messages

// HandleRaise plans delivery for wm.alert.raise (idempotent on alert_id).
func (e *Engine) HandleRaise(ctx context.Context, raw []byte) error {
	if err := contracts.Validate("alert.raise", raw); err != nil {
		return permanent(err)
	}
	var a contracts.AlertRaise
	if err := json.Unmarshal(raw, &a); err != nil {
		return permanent(err)
	}
	first, err := e.State.FirstSeen(ctx, "alert:"+a.AlertID, e.Cfg.DedupeTTL)
	if err != nil {
		return err
	}
	if !first {
		return nil // duplicate delivery (dedupe)
	}
	if acked, err := e.State.Acked(ctx, a.AlertID); err != nil {
		return err
	} else if acked && !a.Flags.Resolved {
		return nil
	}
	for _, r := range a.Recipients {
		if r.PhoneE164 != "" {
			if err := e.State.RememberPhone(ctx, r.UserID, r.PhoneE164); err != nil {
				// SF-03: degrades session-window detection (falls back to templates), not delivery.
				e.Log.WarnContext(ctx, "could not remember recipient phone", "alert_id", a.AlertID, "user_id", r.UserID, "err", err)
			}
		}
	}
	if a.Flags.Drill {
		prepareDrill(&a, e.Cfg.DrillPageSupport)
	}
	inc, joined, upgrade, err := e.groupIncident(ctx, &a)
	if a.Flags.Drill {
		inc, joined, upgrade, err = nil, false, false, nil // a drill never joins a real incident
	}
	if err != nil {
		// grouping is a convenience: deliver the alert on its own
		e.Log.WarnContext(ctx, "incident grouping unavailable; delivering alone", "alert_id", a.AlertID, "err", err)
		inc, joined, upgrade = nil, false, false
	}
	incID := ""
	if inc != nil {
		incID = inc.ID
	}
	e.saveAlertMeta(ctx, &a, incID)
	if !a.Flags.Drill { // a drill never sounds a real siren
		if err := e.planDeterrence(ctx, &a); err != nil {
			return err
		}
	}
	if joined && !upgrade {
		// BL-06: one threaded, rate-limited update instead of a new alert;
		// the incident's primary alert keeps escalating until one ack.
		if err := e.planIncidentUpdates(ctx, &a, inc); err != nil {
			return err
		}
		e.publishIncident(ctx, inc, "updated", a.AlertID)
		logx.From(ctx).InfoContext(ctx, "alert grouped into incident", "tenant_id", a.TenantID, "alert_id", a.AlertID, "incident_id", inc.ID)
		return nil
	}
	jobs := domain.PlanAlert(&a, e.now())
	for i := range jobs {
		jobs[i].IncidentID = incID
		if a.Flags.Drill {
			jobs[i].Fallback = withoutVoice(jobs[i].Fallback)
		}
	}
	if inc != nil {
		status := "opened"
		if joined {
			status = "updated"
		}
		e.publishIncident(ctx, inc, status, a.AlertID)
	}
	for _, j := range jobs {
		if err := e.Jobs.Put(ctx, j); err != nil {
			return err
		}
		if j.Level > 0 {
			continue
		}
		e.receipt(ctx, j, "queued", "", "")
	}
	logx.From(ctx).InfoContext(ctx, "alert planned", "tenant_id", a.TenantID, "alert_id", a.AlertID, "severity", a.Severity, "jobs", len(jobs))
	return nil
}

// HandleAck stops escalation (N03) or, for action=escalate, pulls the next
// level forward.
func (e *Engine) HandleAck(ctx context.Context, raw []byte) error {
	if err := contracts.Validate("alert.ack", raw); err != nil {
		return permanent(err)
	}
	var a contracts.AlertAck
	if err := json.Unmarshal(raw, &a); err != nil {
		return permanent(err)
	}
	if a.Via == "whatsapp" {
		if p, ok, _ := e.State.PhoneOf(ctx, a.UserID); ok {
			if err := e.State.TouchSession(ctx, p, a.At); err != nil { // button replies open the 24 h window
				e.Log.WarnContext(ctx, "could not record WhatsApp session window", "alert_id", a.AlertID, "err", err)
			}
		}
	}
	jobs, err := e.Jobs.List(ctx)
	if err != nil {
		return err
	}
	if a.Action == "escalate" {
		next := -1
		for _, j := range jobs {
			if j.AlertID == a.AlertID && j.Kind == ports.KindAlert && j.Level > 0 && (next == -1 || j.Level < next) {
				next = j.Level
			}
		}
		for _, j := range jobs {
			if j.AlertID == a.AlertID && j.Level == next {
				j.DueAt = e.now()
				if err := e.Jobs.Put(ctx, j); err != nil {
					return err
				}
			}
		}
		return e.State.MarkAcked(ctx, a.AlertID, "escalate")
	}
	if err := e.State.MarkAcked(ctx, a.AlertID, a.Action); err != nil {
		return err
	}
	cancelled := 0
	for _, j := range jobs {
		if j.AlertID == a.AlertID && (j.Kind == ports.KindAlert || (j.Kind == ports.KindDeterrence && a.Action == "false_alarm")) {
			if err := e.Jobs.Delete(ctx, j.ID); err != nil {
				return err
			}
			cancelled++
		}
	}
	siblings, err := e.ackIncident(ctx, &a, jobs)
	if err != nil {
		return err
	}
	e.publishFeedback(ctx, &a)
	logx.From(ctx).InfoContext(ctx, "escalation stopped", "siblings_acked", len(siblings), "tenant_id", a.TenantID, "alert_id", a.AlertID, "action", a.Action, "cancelled_jobs", cancelled)
	return nil
}

// HandleChatInbound records customer messages for the 24 h window (N02).
func (e *Engine) HandleChatInbound(ctx context.Context, raw []byte) error {
	var m contracts.ChatInbound
	if err := json.Unmarshal(raw, &m); err != nil || m.PhoneE164 == "" {
		return permanent(fmt.Errorf("invalid chat.inbound"))
	}
	at := m.ReceivedAt
	if at.IsZero() || at.After(e.now()) {
		at = e.now()
	}
	return e.State.TouchSession(ctx, m.PhoneE164, at)
}

// HandleChatOutbound queues an assistant reply for WhatsApp delivery.
func (e *Engine) HandleChatOutbound(ctx context.Context, raw []byte) error {
	if err := contracts.Validate("chat.outbound", raw); err != nil {
		return permanent(err)
	}
	var m contracts.ChatOutbound
	if err := json.Unmarshal(raw, &m); err != nil {
		return permanent(err)
	}
	id := m.MessageID
	if id == "" {
		id = ids.NewV7()
	}
	if first, err := e.State.FirstSeen(ctx, "chat:"+id, e.Cfg.DedupeTTL); err != nil || !first {
		return err
	}
	return e.Jobs.Put(ctx, ports.Job{ID: "c." + id, Kind: ports.KindChat, TenantID: m.TenantID, Phone: m.PhoneE164, Channel: "whatsapp",
		Locale: m.Locale, Attempt: 1, DueAt: e.now(), Chat: &m})
}

// ---------------------------------------------------------------------------
// scheduler

// Tick processes every due job once (called every second in production and
// directly with a fake clock in tests). Jobs are leased so replicas never
// double-send.
func (e *Engine) Tick(ctx context.Context) (int, error) {
	jobs, err := e.Jobs.List(ctx)
	if err != nil {
		return 0, err
	}
	e.Metrics.PendingJobs.Set(float64(len(jobs)))
	now := e.now()
	sem := make(chan struct{}, e.Cfg.Workers)
	var wg sync.WaitGroup
	var mu sync.Mutex
	n := 0
	for _, j := range jobs {
		if j.DueAt.After(now) {
			continue
		}
		ok, err := e.Jobs.Claim(ctx, j.ID, e.Cfg.Owner, e.Cfg.LeaseTTL)
		if err != nil || !ok {
			continue
		}
		j := j
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			defer func() {
				if r := recover(); r != nil {
					e.Log.ErrorContext(ctx, "job panic", "job", j.ID, "panic", fmt.Sprint(r))
				}
			}()
			if err := e.process(ctx, j); err != nil {
				e.Log.ErrorContext(ctx, "job failed", "job", j.ID, "err", err)
			}
			mu.Lock()
			n++
			mu.Unlock()
		}()
	}
	wg.Wait()
	return n, nil
}

// Run ticks until ctx is cancelled.
func (e *Engine) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if _, err := e.Tick(ctx); err != nil {
				e.Log.WarnContext(ctx, "tick failed", "err", err)
			}
		}
	}
}

func (e *Engine) process(ctx context.Context, j ports.Job) error {
	switch j.Kind {
	case ports.KindAlert:
		return e.processAlert(ctx, j)
	case ports.KindDigest:
		return e.processDigest(ctx, j)
	case ports.KindChat:
		return e.processChat(ctx, j)
	case ports.KindIncidentUpdate:
		return e.processIncidentUpdate(ctx, j)
	case ports.KindClip:
		return e.processClip(ctx, j)
	case ports.KindDeterrence:
		return e.processDeterrence(ctx, j)
	}
	return e.Jobs.Delete(ctx, j.ID)
}

func (e *Engine) policy(ctx context.Context, j ports.Job) ports.NotifyPolicy {
	key := j.TenantID + "|" + j.UserID
	siteID := ""
	if j.Alert != nil {
		siteID = j.Alert.SiteID
	}
	p, err := e.Dir.Policy(ctx, j.TenantID, siteID, j.UserID)
	e.rt.policyMu.Lock()
	defer e.rt.policyMu.Unlock()
	if err != nil {
		// P03: database down — use the last known policy; default to deliver.
		e.Log.WarnContext(ctx, "policy lookup failed; using cached policy", "tenant_id", j.TenantID, "err", err)
		return e.rt.policyCache[key]
	}
	e.rt.policyCache[key] = p
	return p
}

func (e *Engine) sentLastHour(user string) int {
	e.rt.rateMu.Lock()
	defer e.rt.rateMu.Unlock()
	cut := e.now().Add(-time.Hour)
	kept := e.rt.sent[user][:0]
	for _, t := range e.rt.sent[user] {
		if t.After(cut) {
			kept = append(kept, t)
		}
	}
	e.rt.sent[user] = kept
	return len(kept)
}

func (e *Engine) recordSent(user string) {
	e.rt.rateMu.Lock()
	e.rt.sent[user] = append(e.rt.sent[user], e.now())
	e.rt.rateMu.Unlock()
}

func (e *Engine) processAlert(ctx context.Context, j ports.Job) error {
	a := j.Alert
	if a == nil {
		return e.Jobs.Delete(ctx, j.ID)
	}
	acked, err := e.State.Acked(ctx, a.AlertID)
	if err != nil {
		return err
	}
	if acked && !a.Flags.Resolved {
		e.Metrics.Suppressed.WithLabelValues("acknowledged").Inc()
		return e.Jobs.Delete(ctx, j.ID) // N03: acknowledged — stop escalating
	}
	pol := e.policy(ctx, j)
	if j.Attempt == 1 && !j.IsFallback {
		if j.Channel == "whatsapp" && (pol.OptedOut || pol.PhoneInvalid) {
			// N05: never message opted-out users on WhatsApp.
			reason := "opted_out"
			if pol.PhoneInvalid {
				reason = "phone_invalid"
			}
			e.receipt(ctx, j, "opted_out", "", reason)
			e.Metrics.Suppressed.WithLabelValues(reason).Inc()
			return e.fallback(ctx, j, reason)
		}
		if hold, reason, until := domain.Suppress(pol, a.Severity, e.sentLastHour(j.UserID), e.now()); hold && !a.Flags.Panic && !a.Flags.Lockdown && !domain.LifeSafety(a.RuleID) {
			return e.holdForDigest(ctx, j, pol, reason, until)
		}
	}
	if j.Channel == "push" && pol.MinPushSeverity != "" && !domain.SeverityAtLeast(a.Severity, pol.MinPushSeverity) && !a.Flags.Panic && !a.Flags.Lockdown {
		// The recipient opted out of push below this severity; other channels
		// of the alert are unaffected, so no fallback.
		e.Metrics.Suppressed.WithLabelValues("below_min_push_severity").Inc()
		e.receipt(ctx, j, "suppressed", "", "below_min_push_severity")
		return e.Jobs.Delete(ctx, j.ID)
	}
	start := time.Now()
	msgID, err := e.sendAlert(ctx, j, pol)
	e.Metrics.SendLatency.WithLabelValues(j.Channel).Observe(time.Since(start).Seconds())
	if err == nil {
		e.Metrics.Sends.WithLabelValues(j.Channel, "sent").Inc()
		if j.Level > 0 {
			e.Metrics.Escalations.WithLabelValues(fmt.Sprint(j.Level)).Inc()
		}
		if j.Level == 0 && j.Attempt == 1 {
			e.Metrics.AlertToSend.Observe(e.now().Sub(a.CreatedAt).Seconds())
		}
		e.recordSent(j.UserID)
		if j.Level == 0 {
			e.rememberThread(ctx, j, msgID)
		}
		e.receipt(ctx, j, "sent", msgID, "")
		return e.Jobs.Delete(ctx, j.ID)
	}
	e.Metrics.Sends.WithLabelValues(j.Channel, "failed").Inc()
	e.receipt(ctx, j, "failed", "", err.Error())
	pe, _ := ports.AsProviderError(err)
	if pe != nil && (pe.OptedOut || pe.Invalid) {
		e.receipt(ctx, j, "opted_out", "", pe.Code)
	}
	retryAfter := time.Duration(0)
	if pe != nil {
		retryAfter = pe.RetryAfter
	}
	if pe == nil || !pe.Permanent {
		if d, ok := domain.NextRetry(j.Attempt, retryAfter); ok {
			j.Attempt++
			j.DueAt = e.now().Add(d)
			j.LastError = truncate(err.Error(), 500)
			return e.Jobs.Put(ctx, j)
		}
	}
	return e.fallback(ctx, j, err.Error())
}

func (e *Engine) fallback(ctx context.Context, j ports.Job, reason string) error {
	for len(j.Fallback) > 0 {
		next := j.Fallback[0]
		j.Fallback = j.Fallback[1:]
		if (next == "sms" || next == "voice") && j.Phone == "" {
			continue
		}
		j.Channel, j.Attempt, j.DueAt, j.LastError, j.IsFallback = next, 1, e.now(), truncate(reason, 500), true
		j.ID = j.ID + "." + next
		e.Log.WarnContext(ctx, "falling back to next channel", "tenant_id", j.TenantID, "alert_id", j.AlertID, "channel", next, "reason", truncate(reason, 200))
		if err := e.Jobs.Put(ctx, j); err != nil {
			return err
		}
		return e.deleteOriginal(ctx, j, next)
	}
	if reason == "opted_out" || reason == "phone_invalid" {
		return e.Jobs.Delete(ctx, j.ID) // N05: honoured; tenant admin is notified by the gateway
	}
	// N01: every channel exhausted — dead-letter and alert ops.
	e.Metrics.DLQ.WithLabelValues("channels_exhausted").Inc()
	e.Log.ErrorContext(ctx, "OPS ALERT: delivery failed on all channels", "tenant_id", j.TenantID, "alert_id", j.AlertID, "user_id", j.UserID, "reason", truncate(reason, 300))
	payload := map[string]any{"schema_version": 1, "tenant_id": nilIfEmpty(j.TenantID), "origin_subject": "wm.alert.raise." + j.TenantID, "msg_id": nilIfEmpty(j.AlertID),
		"consumer": "notifier-delivery", "error": truncate(reason, 3900), "attempts": j.Attempt, "payload": j, "at": e.now().Format(time.RFC3339Nano)}
	if err := e.Pub.Publish(ctx, "wm.dlq.wm.alert.raise."+j.TenantID, "", payload); err != nil {
		return err // keep the job; retried next tick
	}
	return e.Jobs.Delete(ctx, j.ID)
}

func (e *Engine) deleteOriginal(ctx context.Context, j ports.Job, suffix string) error {
	orig := strings.TrimSuffix(j.ID, "."+suffix)
	if orig != j.ID {
		return e.Jobs.Delete(ctx, orig)
	}
	return nil
}

func (e *Engine) holdForDigest(ctx context.Context, j ports.Job, pol ports.NotifyPolicy, reason string, until time.Time) error {
	a := j.Alert
	item := ports.DigestItem{AlertID: a.AlertID, Title: a.Title.Get(j.Locale), Site: a.SiteName, Severity: a.Severity, At: a.CreatedAt}
	n, err := e.State.AddDigest(ctx, j.UserID, item)
	if err != nil {
		return err
	}
	e.Metrics.Suppressed.WithLabelValues(reason).Inc()
	e.receipt(ctx, j, "suppressed", "", reason)
	if n == 1 || !pol.DigestEnabled {
		due := domain.NextDigestTime(pol, until, e.now())
		dj := ports.Job{ID: "d." + j.UserID, Kind: ports.KindDigest, TenantID: j.TenantID, UserID: j.UserID, Phone: j.Phone, Channel: "whatsapp", Locale: j.Locale, Attempt: 1, DueAt: due}
		if existing, ok, _ := e.Jobs.Get(ctx, dj.ID); ok && existing.DueAt.Before(due) {
			dj.DueAt = existing.DueAt
		}
		if err := e.Jobs.Put(ctx, dj); err != nil {
			return err
		}
	}
	return e.Jobs.Delete(ctx, j.ID)
}

func (e *Engine) receipt(ctx context.Context, j ports.Job, status, providerID, errMsg string) {
	if j.Kind != ports.KindAlert || j.Alert == nil || j.UserID == "" {
		return
	}
	p := map[string]any{"schema_version": 1, "tenant_id": j.TenantID, "alert_id": j.AlertID, "recipient_user_id": j.UserID, "channel": j.Channel,
		"status": status, "escalation_level": j.Level, "attempt": j.Attempt, "at": e.now().Format(time.RFC3339Nano)}
	if providerID != "" {
		p["provider_message_id"] = providerID
	}
	if errMsg != "" {
		p["error"] = truncate(errMsg, 1900)
	}
	if err := e.Pub.Publish(ctx, "wm.alert.delivery."+j.TenantID, "", p); err != nil {
		e.Log.WarnContext(ctx, "delivery receipt publish failed", "alert_id", j.AlertID, "err", err)
	}
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}
