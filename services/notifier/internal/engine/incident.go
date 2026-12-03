package engine

import (
	"context"
	"crypto/sha1" //nolint:gosec // UUIDv5 is defined over SHA-1 (RFC 9562); not used for security
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/watchman/notifier/internal/contracts"
	"github.com/watchman/notifier/internal/domain"
	"github.com/watchman/notifier/internal/platform/ids"
	"github.com/watchman/notifier/internal/platform/logx"
	"github.com/watchman/notifier/internal/ports"
)

// BL-06 incident grouping: alerts of the same site within IncidentWindow that
// share a rule family or a camera become one incident with one WhatsApp
// thread. The first alert is delivered (and escalated) normally; later alerts
// only post a coalesced threaded update, unless they raise the severity (then
// they are delivered and escalated in the same thread). One ack acknowledges
// every alert of the incident and stops all escalation.

// IncAlert is one alert inside an incident document.
type IncAlert struct {
	ID       string         `json:"id"`
	RuleID   string         `json:"rule_id"`
	Severity string         `json:"severity"`
	Title    contracts.I18n `json:"title"`
	Camera   string         `json:"camera,omitempty"`
	At       time.Time      `json:"at"`
}

// Incident is the durable incident document ("inc.<id>").
type Incident struct {
	ID          string               `json:"id"`
	TenantID    string               `json:"tenant_id"`
	SiteID      string               `json:"site_id"`
	SiteName    string               `json:"site_name,omitempty"`
	Family      string               `json:"family"`
	CameraIDs   []string             `json:"camera_ids,omitempty"`
	MaxSeverity string               `json:"max_severity"`
	OpenedAt    time.Time            `json:"opened_at"`
	LastAt      time.Time            `json:"last_at"`
	Alerts      []IncAlert           `json:"alerts"`
	Messages    map[string]string    `json:"messages,omitempty"`    // phone -> first WhatsApp message id (thread root)
	Notified    map[string]int       `json:"notified,omitempty"`    // user -> alerts covered by sent messages
	LastUpdate  map[string]time.Time `json:"last_update,omitempty"` // user -> last threaded update
	Acked       bool                 `json:"acked,omitempty"`
	AckAction   string               `json:"ack_action,omitempty"`
	AckedBy     string               `json:"acked_by,omitempty"`
}

// AlertMeta is the per-alert document ("alert.<id>") used for clips, feedback
// and incident lookups after the raise message is gone.
type AlertMeta struct {
	Alert      contracts.AlertRaise `json:"alert"`
	IncidentID string               `json:"incident_id,omitempty"`
	AckAction  string               `json:"ack_action,omitempty"`
}

type openPtr struct {
	ID     string    `json:"id"`
	LastAt time.Time `json:"last_at"`
}

func (e *Engine) js() ports.JSONState {
	if s, ok := e.State.(ports.JSONState); ok {
		return s
	}
	return nil
}

// update applies fn to the JSON document at key with optimistic concurrency.
func update[T any](ctx context.Context, js ports.JSONState, key string, fn func(cur *T, exists bool) (bool, error)) (T, error) {
	var zero T
	for i := 0; i < 8; i++ {
		var cur T
		rev, ok, err := js.GetJSON(ctx, key, &cur)
		if err != nil {
			return zero, err
		}
		write, err := fn(&cur, ok)
		if err != nil || !write {
			return cur, err
		}
		if _, err := js.PutJSON(ctx, key, cur, rev); errors.Is(err, ports.ErrConflict) {
			continue
		} else if err != nil {
			return zero, err
		}
		return cur, nil
	}
	return zero, fmt.Errorf("state: contention on %s", key)
}

func (e *Engine) saveAlertMeta(ctx context.Context, a *contracts.AlertRaise, incidentID string) {
	js := e.js()
	if js == nil {
		return
	}
	cp := *a
	_, err := update(ctx, js, "alert."+a.AlertID, func(m *AlertMeta, _ bool) (bool, error) {
		m.Alert, m.IncidentID = cp, incidentID
		return true, nil
	})
	if err == nil && a.EventID != nil && *a.EventID != "" {
		_, err = update(ctx, js, "event."+*a.EventID, func(v *openPtr, _ bool) (bool, error) {
			v.ID = a.AlertID
			return true, nil
		})
	}
	if err != nil {
		e.Log.WarnContext(ctx, "alert metadata not stored (clips/feedback degrade)", "alert_id", a.AlertID, "err", err)
	}
}

func (e *Engine) alertMeta(ctx context.Context, alertID string) (AlertMeta, bool) {
	js := e.js()
	if js == nil {
		return AlertMeta{}, false
	}
	var m AlertMeta
	_, ok, err := js.GetJSON(ctx, "alert."+alertID, &m)
	return m, ok && err == nil
}

func groupable(a *contracts.AlertRaise) bool {
	return !a.Flags.Panic && !a.Flags.Lockdown && !a.Flags.ForceEscalate && !a.Flags.Resolved && !a.Flags.StormSummary
}

func compatible(inc *Incident, a *contracts.AlertRaise) bool {
	fam := domain.RuleFamily(a.RuleID)
	if fam == inc.Family {
		return true
	}
	if domain.LifeSafety(a.RuleID) {
		return false // life-safety alerts only join their own family
	}
	if a.CameraID != nil {
		for _, c := range inc.CameraIDs {
			if c == *a.CameraID {
				return true
			}
		}
	}
	return false
}

// groupIncident assigns the alert to an open incident or opens a new one.
// It returns the incident, whether the alert joined an existing incident and
// whether it raised the incident's severity.
func (e *Engine) groupIncident(ctx context.Context, a *contracts.AlertRaise) (*Incident, bool, bool, error) {
	js := e.js()
	if js == nil || e.Cfg.IncidentWindow <= 0 || !groupable(a) {
		return nil, false, false, nil
	}
	now := e.now()
	ia := IncAlert{ID: a.AlertID, RuleID: a.RuleID, Severity: a.Severity, Title: a.Title, Camera: a.CameraName, At: a.CreatedAt}
	ptrKey := "inc.open." + a.TenantID + "." + a.SiteID
	var ptr openPtr
	if _, ok, err := js.GetJSON(ctx, ptrKey, &ptr); err != nil {
		return nil, false, false, err
	} else if ok && ptr.ID != "" && now.Sub(ptr.LastAt) <= e.Cfg.IncidentWindow {
		joined, upgrade := false, false
		inc, err := update(ctx, js, "inc."+ptr.ID, func(inc *Incident, exists bool) (bool, error) {
			joined, upgrade = false, false
			if !exists || inc.Acked || now.Sub(inc.LastAt) > e.Cfg.IncidentWindow || !compatible(inc, a) {
				return false, nil
			}
			for _, x := range inc.Alerts {
				if x.ID == a.AlertID {
					joined = true
					return false, nil // redelivery
				}
			}
			joined = true
			if domain.SeverityRank(a.Severity) > domain.SeverityRank(inc.MaxSeverity) {
				upgrade, inc.MaxSeverity = true, a.Severity
			}
			inc.Alerts = append(inc.Alerts, ia)
			if len(inc.Alerts) > 200 {
				inc.Alerts = inc.Alerts[len(inc.Alerts)-200:]
			}
			if a.CameraID != nil && !contains(inc.CameraIDs, *a.CameraID) {
				inc.CameraIDs = append(inc.CameraIDs, *a.CameraID)
			}
			inc.LastAt = now
			return true, nil
		})
		if err != nil {
			return nil, false, false, err
		}
		if joined {
			e.touchPtr(ctx, js, ptrKey, inc.ID, now)
			return &inc, true, upgrade, nil
		}
	}
	inc := Incident{ID: ids.NewV7At(now), TenantID: a.TenantID, SiteID: a.SiteID, SiteName: a.SiteName, Family: domain.RuleFamily(a.RuleID),
		MaxSeverity: a.Severity, OpenedAt: now, LastAt: now, Alerts: []IncAlert{ia}}
	if a.CameraID != nil {
		inc.CameraIDs = []string{*a.CameraID}
	}
	if _, err := js.PutJSON(ctx, "inc."+inc.ID, inc, 0); err != nil {
		return nil, false, false, err
	}
	e.touchPtr(ctx, js, ptrKey, inc.ID, now)
	return &inc, false, false, nil
}

func (e *Engine) touchPtr(ctx context.Context, js ports.JSONState, key, id string, now time.Time) {
	if _, err := update(ctx, js, key, func(p *openPtr, _ bool) (bool, error) {
		if p.ID != id && p.ID != "" && now.Sub(p.LastAt) <= e.Cfg.IncidentWindow && p.LastAt.After(now) {
			return false, nil
		}
		p.ID, p.LastAt = id, now
		return true, nil
	}); err != nil {
		e.Log.WarnContext(ctx, "incident pointer update failed", "key", key, "err", err)
	}
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

// planIncidentUpdates queues coalesced threaded updates for a grouped alert.
func (e *Engine) planIncidentUpdates(ctx context.Context, a *contracts.AlertRaise, inc *Incident) error {
	safety := domain.LifeSafety(a.RuleID)
	for _, r := range a.Recipients {
		if r.EscalationLevel != 0 || r.Channel != "whatsapp" || r.PhoneE164 == "" {
			continue
		}
		id := "u." + inc.ID + "." + r.UserID
		if existing, ok, err := e.Jobs.Get(ctx, id); err != nil {
			return err
		} else if ok {
			if safety && existing.DueAt.After(e.now()) {
				existing.DueAt = e.now() // life-safety updates are never throttled
				if err := e.Jobs.Put(ctx, existing); err != nil {
					return err
				}
			}
			continue
		}
		due := e.now()
		if last, ok := inc.LastUpdate[r.UserID]; ok && !safety {
			if next := last.Add(e.Cfg.UpdateMinGap); next.After(due) {
				due = next
			}
		}
		locale := r.Locale
		if locale == "" {
			locale = "ta"
		}
		j := ports.Job{ID: id, Kind: ports.KindIncidentUpdate, TenantID: a.TenantID, AlertID: a.AlertID, UserID: r.UserID, Phone: r.PhoneE164,
			Channel: "whatsapp", Locale: locale, Attempt: 1, DueAt: due, IncidentID: inc.ID}
		if err := e.Jobs.Put(ctx, j); err != nil {
			return err
		}
	}
	return nil
}

func (e *Engine) processIncidentUpdate(ctx context.Context, j ports.Job) error {
	js := e.js()
	if js == nil || e.WA == nil {
		return e.Jobs.Delete(ctx, j.ID)
	}
	var inc Incident
	if _, ok, err := js.GetJSON(ctx, "inc."+j.IncidentID, &inc); err != nil {
		return err
	} else if !ok || inc.Acked {
		e.Metrics.Suppressed.WithLabelValues("incident_acknowledged").Inc()
		return e.Jobs.Delete(ctx, j.ID)
	}
	covered := inc.Notified[j.UserID]
	if covered < 1 {
		covered = 1 // the primary alert itself
	}
	if covered >= len(inc.Alerts) {
		return e.Jobs.Delete(ctx, j.ID)
	}
	fresh := inc.Alerts[covered:]
	var lines []string
	for i, x := range fresh {
		if i == 8 {
			lines = append(lines, fmt.Sprintf("+%d", len(fresh)-8))
			break
		}
		cam := ""
		if x.Camera != "" {
			cam = " – " + x.Camera
		}
		lines = append(lines, fmt.Sprintf("• %s%s (%s)", x.Title.Get(j.Locale), cam, x.At.In(ist).Format("15:04")))
	}
	summary := clip(strings.Join(lines, "\n"), 700)
	site := inc.SiteName
	if site == "" {
		site = "-"
	}
	replyTo := inc.Messages[j.Phone]
	last, ok, err := e.State.LastInbound(ctx, j.Phone)
	if err != nil {
		return err
	}
	rich, isRich := e.WA.(ports.WhatsAppRich)
	ackBtn := []ports.Button{{ID: "ACK:" + inc.Alerts[0].ID, Title: e.v2Button("ack", j.Locale)}}
	var sendErr error
	if domain.InSession(last, ok, e.now()) {
		head := map[string]string{"en": "➕ %d more alert(s) in this incident:\n%s\nOne OK acknowledges all.", "ta": "➕ இந்த சம்பவத்தில் மேலும் %d எச்சரிக்கை(கள்):\n%s\nஒரு சரி அனைத்தையும் ஏற்கும்."}[orEn(j.Locale)]
		body := fmt.Sprintf(head, len(fresh), summary)
		if isRich {
			_, sendErr = rich.SendInteractive(ctx, ports.InteractiveMessage{To: j.Phone, Body: body, Buttons: ackBtn, ReplyTo: replyTo, Footer: "WatchMAN"})
		} else {
			_, sendErr = e.WA.SendButtons(ctx, j.Phone, "", body, "WatchMAN", ackBtn)
		}
	} else {
		tpl := e.V2.Templates["incident_update"]
		m := ports.TemplateMessage{To: j.Phone, Name: tpl.Name, Language: orEn(j.Locale), BodyParams: []string{fmt.Sprint(len(fresh)), clip(site, 60), summary}, Buttons: ackBtn}
		if isRich {
			_, sendErr = rich.SendTemplateReply(ctx, m, replyTo)
		} else {
			_, sendErr = e.WA.SendTemplate(ctx, m)
		}
	}
	if sendErr != nil {
		pe, _ := ports.AsProviderError(sendErr)
		if d, ok := domain.NextRetry(j.Attempt, 0); ok && (pe == nil || !pe.Permanent) {
			j.Attempt++
			j.DueAt = e.now().Add(d)
			j.LastError = truncate(sendErr.Error(), 500)
			return e.Jobs.Put(ctx, j)
		}
		e.Metrics.DLQ.WithLabelValues("incident_update_failed").Inc()
		e.Log.ErrorContext(ctx, "incident update undeliverable", "incident_id", inc.ID, "user_id", j.UserID, "err", sendErr)
		return e.Jobs.Delete(ctx, j.ID)
	}
	e.Metrics.Sends.WithLabelValues("whatsapp", "incident_update").Inc()
	now, total := e.now(), len(inc.Alerts)
	if _, err := update(ctx, js, "inc."+inc.ID, func(c *Incident, exists bool) (bool, error) {
		if !exists {
			return false, nil
		}
		if c.Notified == nil {
			c.Notified = map[string]int{}
		}
		if c.LastUpdate == nil {
			c.LastUpdate = map[string]time.Time{}
		}
		if total > c.Notified[j.UserID] {
			c.Notified[j.UserID] = total
		}
		c.LastUpdate[j.UserID] = now
		return true, nil
	}); err != nil {
		e.Log.WarnContext(ctx, "incident progress not saved (may repeat an update)", "incident_id", inc.ID, "err", err)
	}
	return e.Jobs.Delete(ctx, j.ID)
}

// rememberThread stores the first WhatsApp message id per phone (thread root).
func (e *Engine) rememberThread(ctx context.Context, j ports.Job, msgID string) {
	js := e.js()
	if js == nil || j.IncidentID == "" || msgID == "" || j.Channel != "whatsapp" || j.Phone == "" {
		return
	}
	if _, err := update(ctx, js, "inc."+j.IncidentID, func(c *Incident, exists bool) (bool, error) {
		if !exists {
			return false, nil
		}
		if c.Messages == nil {
			c.Messages = map[string]string{}
		}
		if c.Notified == nil {
			c.Notified = map[string]int{}
		}
		if _, ok := c.Messages[j.Phone]; ok {
			return false, nil
		}
		c.Messages[j.Phone] = msgID
		if c.Notified[j.UserID] < 1 {
			c.Notified[j.UserID] = 1
		}
		return true, nil
	}); err != nil {
		e.Log.WarnContext(ctx, "incident thread root not stored", "incident_id", j.IncidentID, "err", err)
	}
}

func (e *Engine) threadRoot(ctx context.Context, j ports.Job) string {
	js := e.js()
	if js == nil || j.IncidentID == "" {
		return ""
	}
	var inc Incident
	if _, ok, err := js.GetJSON(ctx, "inc."+j.IncidentID, &inc); err != nil || !ok {
		return ""
	}
	return inc.Messages[j.Phone]
}

// ackIncident acknowledges every alert of the incident containing alertID.
func (e *Engine) ackIncident(ctx context.Context, a *contracts.AlertAck, jobs []ports.Job) ([]string, error) {
	js := e.js()
	if js == nil {
		return nil, nil
	}
	meta, ok := e.alertMeta(ctx, a.AlertID)
	if ok {
		if _, err := update(ctx, js, "alert."+a.AlertID, func(m *AlertMeta, exists bool) (bool, error) {
			if !exists {
				return false, nil
			}
			m.AckAction = a.Action
			return true, nil
		}); err != nil {
			e.Log.WarnContext(ctx, "alert ack not recorded in metadata", "alert_id", a.AlertID, "err", err)
		}
	}
	if !ok || meta.IncidentID == "" {
		return nil, nil
	}
	first := false
	inc, err := update(ctx, js, "inc."+meta.IncidentID, func(c *Incident, exists bool) (bool, error) {
		if !exists || c.Acked {
			return false, nil
		}
		first = true
		c.Acked, c.AckAction, c.AckedBy = true, a.Action, a.UserID
		return true, nil
	})
	if err != nil || !first {
		return nil, err
	}
	var siblings []string
	for _, x := range inc.Alerts {
		if x.ID == a.AlertID {
			continue
		}
		siblings = append(siblings, x.ID)
		// siblings are acknowledged through the incident (not labelled false/real)
		if err := e.State.MarkAcked(ctx, x.ID, "ack"); err != nil {
			return nil, err
		}
	}
	for _, j := range jobs {
		if (j.Kind == ports.KindAlert && contains(siblings, j.AlertID)) || (j.Kind == ports.KindIncidentUpdate && j.IncidentID == inc.ID) {
			if err := e.Jobs.Delete(ctx, j.ID); err != nil {
				return nil, err
			}
		}
	}
	e.publishIncident(ctx, &inc, "acknowledged", a.AlertID)
	logx.From(ctx).InfoContext(ctx, "incident acknowledged", "tenant_id", inc.TenantID, "incident_id", inc.ID, "alerts", len(inc.Alerts), "action", a.Action)
	return siblings, nil
}

// publishIncident emits wm.alert.incident.<tenant> (contracts/additions/notifier.md §3).
func (e *Engine) publishIncident(ctx context.Context, inc *Incident, status, alertID string) {
	alertIDs := make([]string, 0, len(inc.Alerts))
	for _, x := range inc.Alerts {
		alertIDs = append(alertIDs, x.ID)
	}
	p := map[string]any{"schema_version": 1, "incident_id": inc.ID, "tenant_id": inc.TenantID, "site_id": inc.SiteID, "status": status,
		"alert_ids": alertIDs, "alert_id": alertID, "max_severity": inc.MaxSeverity, "family": inc.Family, "opened_at": inc.OpenedAt.Format(time.RFC3339Nano),
		"at": e.now().Format(time.RFC3339Nano)}
	if inc.Acked {
		p["ack_action"], p["acked_by"] = inc.AckAction, inc.AckedBy
	}
	if err := e.Pub.Publish(ctx, "wm.alert.incident."+inc.TenantID, inc.ID+"."+status+"."+fmt.Sprint(len(alertIDs)), p); err != nil {
		e.Log.WarnContext(ctx, "incident publish failed", "incident_id", inc.ID, "err", err)
	}
}

// ---------------------------------------------------------------------------
// BL-05 feedback

var feedbackNS = [16]byte{0x8f, 0x0b, 0x7a, 0x52, 0x3c, 0x1d, 0x4e, 0x8f, 0xa0, 0xb2, 0x6d, 0x5e, 0x4c, 0x3b, 0x2a, 0x19}

// uuid5 implements RFC 9562 UUIDv5 (same namespace/name as ai-brain, so both
// producers derive the same id for the same feedback source).
func uuid5(ns [16]byte, name string) string {
	h := sha1.New() //nolint:gosec // RFC 9562 UUIDv5
	h.Write(ns[:])
	h.Write([]byte(name))
	var b [16]byte
	copy(b[:], h.Sum(nil))
	b[6] = (b[6] & 0x0f) | 0x50
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// publishFeedback emits wm.event.feedback.<tenant> for false_alarm /
// real_incident acks (vision-worker learns suppressions, BL-05).
func (e *Engine) publishFeedback(ctx context.Context, a *contracts.AlertAck) {
	if a.Action != "false_alarm" && a.Action != "real_incident" {
		return
	}
	id := uuid5(feedbackNS, a.AlertID+":"+a.UserID+":"+a.Action+":alert_ack")
	p := map[string]any{"schema_version": 1, "feedback_id": id, "tenant_id": a.TenantID, "alert_id": a.AlertID, "label": a.Action, "source": "alert_ack",
		"via": a.Via, "user_id": a.UserID, "suppressible": true, "at": a.At.UTC().Format(time.RFC3339Nano)}
	if a.Note != nil && *a.Note != "" {
		p["note"] = truncate(*a.Note, 500)
	}
	if m, ok := e.alertMeta(ctx, a.AlertID); ok {
		al := m.Alert
		p["site_id"], p["rule_id"] = al.SiteID, al.RuleID
		if al.CameraID != nil {
			p["camera_id"] = *al.CameraID
		}
		if al.EventID != nil {
			p["event_id"] = *al.EventID
		}
		if m.IncidentID != "" {
			p["incident_id"] = m.IncidentID
		}
		p["suppressible"] = !domain.LifeSafety(al.RuleID)
	}
	if err := e.Pub.Publish(ctx, "wm.event.feedback."+a.TenantID, id, p); err != nil {
		e.Log.WarnContext(ctx, "feedback publish failed", "alert_id", a.AlertID, "err", err)
		return
	}
	e.Metrics.Sends.WithLabelValues("bus", "feedback").Inc()
}
