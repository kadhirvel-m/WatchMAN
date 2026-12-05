// Package opsalert relays Prometheus Alertmanager webhook notifications to the
// WatchMAN ops on-call over WhatsApp (SMS fallback): POST /internal/v1/ops-alerts
// (contract v1.1 R8).
package opsalert

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/watchman/notifier/internal/platform/logx"
	"github.com/watchman/notifier/internal/platform/telemetry"
	"github.com/watchman/notifier/internal/ports"
)

// Webhook is the Alertmanager webhook payload (version 4).
type Webhook struct {
	Version      string            `json:"version"`
	Status       string            `json:"status"`
	Receiver     string            `json:"receiver"`
	GroupKey     string            `json:"groupKey"`
	CommonLabels map[string]string `json:"commonLabels"`
	ExternalURL  string            `json:"externalURL"`
	Alerts       []Alert           `json:"alerts"`
}

// Alert is one alert of the webhook.
type Alert struct {
	Status      string            `json:"status"`
	Labels      map[string]string `json:"labels"`
	Annotations map[string]string `json:"annotations"`
	StartsAt    time.Time         `json:"startsAt"`
	EndsAt      time.Time         `json:"endsAt"`
	Fingerprint string            `json:"fingerprint"`
}

// Result summarises one webhook.
type Result struct {
	Received   int `json:"received"`
	Relayed    int `json:"relayed"`
	Duplicates int `json:"duplicates"`
	Failed     int `json:"failed"`
}

// ErrInvalid is returned for malformed payloads (400).
var ErrInvalid = errors.New("invalid alertmanager payload")

// ErrUndelivered means no on-call could be reached (503: Alertmanager retries).
var ErrUndelivered = errors.New("ops alert not delivered to any on-call")

// Relay sends ops alerts.
type Relay struct {
	WA       ports.WhatsApp
	SMS      ports.SMS
	State    ports.StateStore
	Phones   []string
	Template string // approved WhatsApp template (title, body); "" = session text
	Language string
	Metrics  *telemetry.Metrics
	Log      *slog.Logger
	// MaxAlerts bounds one webhook (Alertmanager groups can be large).
	MaxAlerts int
}

func clip(s string, n int) string {
	s = strings.Join(strings.Fields(s), " ")
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}

// Format renders the title and body for one alert.
func Format(a Alert) (string, string) {
	name := a.Labels["alertname"]
	if name == "" {
		name = "Alert"
	}
	sev := a.Labels["severity"]
	state := strings.ToUpper(a.Status)
	title := fmt.Sprintf("[%s] %s", state, name)
	if sev != "" {
		title += " (" + sev + ")"
	}
	var b strings.Builder
	if s := a.Annotations["summary"]; s != "" {
		b.WriteString(s)
	} else if d := a.Annotations["description"]; d != "" {
		b.WriteString(d)
	}
	keys := make([]string, 0, len(a.Labels))
	for k := range a.Labels {
		if k != "alertname" && k != "severity" {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	for _, k := range keys {
		fmt.Fprintf(&b, " %s=%s", k, a.Labels[k])
	}
	if !a.StartsAt.IsZero() {
		b.WriteString(" since " + a.StartsAt.UTC().Format("02 Jan 15:04 MST"))
	}
	if r := a.Annotations["runbook_url"]; r != "" {
		b.WriteString(" Runbook: " + r)
	}
	return clip(title, 60), clip(b.String(), 900)
}

// Handle parses and relays one Alertmanager webhook. Each (fingerprint,
// status, startsAt) is relayed once per 24 h (Alertmanager re-sends groups).
func (r *Relay) Handle(ctx context.Context, raw []byte) (Result, error) {
	var res Result
	var w Webhook
	if err := json.Unmarshal(raw, &w); err != nil || len(w.Alerts) == 0 {
		return res, ErrInvalid
	}
	max := r.MaxAlerts
	if max <= 0 {
		max = 20
	}
	log := r.Log
	if log == nil {
		log = logx.From(ctx)
	}
	for i, a := range w.Alerts {
		if i >= max {
			break
		}
		res.Received++
		if a.Status != "firing" && a.Status != "resolved" {
			a.Status = w.Status
		}
		key := fmt.Sprintf("opsalert:%s:%s:%d", a.Fingerprint, a.Status, a.StartsAt.Unix())
		if a.Fingerprint == "" {
			key = fmt.Sprintf("opsalert:%s:%s:%s:%d", a.Labels["alertname"], a.Status, w.GroupKey, a.StartsAt.Unix())
		}
		if r.State != nil {
			first, err := r.State.FirstSeen(ctx, key, 24*time.Hour)
			if err != nil {
				return res, err
			}
			if !first {
				res.Duplicates++
				continue
			}
		}
		title, body := Format(a)
		delivered := 0
		for _, phone := range r.Phones {
			if err := r.send(ctx, phone, title, body); err != nil {
				log.WarnContext(ctx, "ops alert send failed", "phone", logx.MaskPhone(logx.Safe(phone)), "alert", logx.Safe(a.Labels["alertname"]), "err", logx.SafeErr(err))
				continue
			}
			delivered++
		}
		outcome := "relayed"
		if delivered == 0 {
			outcome = "failed"
			res.Failed++
		} else {
			res.Relayed++
		}
		if r.Metrics != nil {
			r.Metrics.OpsAlerts.WithLabelValues(a.Status, outcome).Inc()
		}
	}
	if res.Failed > 0 && res.Relayed == 0 {
		return res, ErrUndelivered
	}
	return res, nil
}

func (r *Relay) send(ctx context.Context, phone, title, body string) error {
	var waErr error
	if r.WA != nil {
		if r.Template != "" {
			_, waErr = r.WA.SendTemplate(ctx, ports.TemplateMessage{To: phone, Name: r.Template, Language: r.Language, BodyParams: []string{title, body}})
		} else {
			_, waErr = r.WA.SendText(ctx, phone, title+"\n"+body)
		}
		if waErr == nil {
			return nil
		}
	}
	if r.SMS != nil {
		_, err := r.SMS.Send(ctx, phone, clip("WatchMAN OPS "+title+": "+body, 480))
		return err
	}
	if waErr != nil {
		return waErr
	}
	return errors.New("no channel configured")
}
