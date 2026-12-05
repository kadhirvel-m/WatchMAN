package engine

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/watchman/notifier/internal/domain"
	"github.com/watchman/notifier/internal/platform/logx"
	"github.com/watchman/notifier/internal/ports"
)

var errNoChannel = &ports.ProviderError{Provider: "notifier", Code: "no_channel", Message: "channel not configured", Permanent: true}

func (e *Engine) buttons(alertID, locale string) []ports.Button {
	b := e.Cat.Buttons
	return []ports.Button{{ID: "ACK:" + alertID, Title: b["ack"].Get(locale)}, {ID: "REAL:" + alertID, Title: b["real_incident"].Get(locale)},
		{ID: "FALSE:" + alertID, Title: b["false_alarm"].Get(locale)}}
}

func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n-1]) + "…"
}

// mediaFor downloads the snapshot once per alert and uploads it to WhatsApp.
func (e *Engine) mediaFor(ctx context.Context, j ports.Job) string {
	a := j.Alert
	if a.SnapshotURL == nil || *a.SnapshotURL == "" || e.Media == nil {
		return ""
	}
	e.rt.mediaMu.Lock()
	if id, ok := e.rt.media[a.AlertID]; ok {
		e.rt.mediaMu.Unlock()
		return id
	}
	e.rt.mediaMu.Unlock()
	id := ""
	data, mime, err := e.Media.Fetch(ctx, *a.SnapshotURL, e.Cfg.MaxMediaBytes)
	if err == nil {
		id, err = e.WA.UploadMedia(ctx, data, mime)
	}
	if err != nil {
		logx.From(ctx).WarnContext(ctx, "snapshot upload failed; sending text template", "alert_id", a.AlertID, "err", err)
		id = ""
	}
	e.rt.mediaMu.Lock()
	e.rt.media[a.AlertID] = id
	e.rt.mediaMu.Unlock()
	return id
}

func (e *Engine) alertText(j ports.Job) (title, body string) {
	a := j.Alert
	title, body = a.Title.Get(j.Locale), a.Body.Get(j.Locale)
	if a.Flags.Drill {
		title = drillTitle(title, j.Locale)
	}
	if a.Flags.Resolved {
		return title, body
	}
	if a.ClipURL != nil && *a.ClipURL != "" {
		lbl := "Clip"
		if j.Locale == "ta" {
			lbl = "வீடியோ"
		}
		body += "\n" + lbl + ": " + *a.ClipURL
	}
	if j.Level > 0 {
		pref := fmt.Sprintf("[Escalation L%d] ", j.Level)
		if j.Locale == "ta" {
			pref = fmt.Sprintf("[அவசர நிலை %d] ", j.Level)
		}
		title = pref + title
	}
	return title, body
}

func (e *Engine) sendAlert(ctx context.Context, j ports.Job, pol ports.NotifyPolicy) (string, error) {
	a := j.Alert
	title, body := e.alertText(j)
	switch j.Channel {
	case "whatsapp":
		if e.WA == nil || j.Phone == "" {
			return "", errNoChannel
		}
		last, ok, err := e.State.LastInbound(ctx, j.Phone)
		if err != nil {
			return "", err
		}
		media := ""
		if !a.Flags.Resolved {
			media = e.mediaFor(ctx, j)
		}
		if domain.InSession(last, ok, e.now()) {
			// N02: inside the 24 h window a free-form interactive message is allowed.
			var id string
			var err error
			if a.Flags.Resolved {
				id, err = e.WA.SendText(ctx, j.Phone, "*"+title+"*\n"+body)
			} else {
				id, err = e.sendSessionButtons(ctx, j, media, clip("*"+title+"*\n"+body, 1024), e.buttons(a.AlertID, j.Locale))
			}
			if pe, ok := ports.AsProviderError(err); !ok || pe.Code != "131047" {
				return id, err
			}
			// window closed on Meta's side (clock skew / missed inbound): use the template.
		}
		lang := "en"
		if j.Locale == "ta" {
			lang = "ta"
		}
		camera := a.CameraName
		if camera == "" {
			camera = "-"
		}
		site := a.SiteName
		if site == "" {
			site = "-"
		}
		tpl := e.Cat.WhatsApp["alert"]
		header := "image"
		if media == "" {
			tpl, header = e.Cat.WhatsApp["alert_text"], ""
		}
		buttons := e.buttons(a.AlertID, j.Locale)
		if e.Cfg.TemplatesV2 && e.V2 != nil && snoozable(a) && !a.Flags.Resolved {
			// BL-04: snooze/call quick replies outside the window (never for life-safety)
			v2 := e.V2.Templates["alert_v2"]
			if media == "" {
				v2 = e.V2.Templates["alert_text_v2"]
			}
			tpl.Name, buttons = v2.Name, e.v2AlertButtons(a.AlertID, j.Locale)
		}
		if a.Flags.Resolved {
			tpl = e.Cat.WhatsApp["notice"]
			return e.WA.SendTemplate(ctx, ports.TemplateMessage{To: j.Phone, Name: tpl.Name, Language: lang, BodyParams: []string{clip(title, 60), clip(body, 900)}})
		}
		return e.sendTemplate(ctx, ports.TemplateMessage{To: j.Phone, Name: tpl.Name, Language: lang, HeaderType: header, HeaderMediaID: media,
			BodyParams: []string{clip(title, 60), clip(site, 60), clip(camera, 60), a.CreatedAt.In(ist).Format("02 Jan 15:04"), clip(body, 700)},
			Buttons:    buttons}, e.threadRoot(ctx, j))
	case "sms":
		if e.SMS == nil || j.Phone == "" {
			return "", errNoChannel
		}
		return e.SMS.Send(ctx, j.Phone, clip("WatchMAN: "+title+". "+body, 480))
	case "voice":
		if e.Voice == nil || j.Phone == "" {
			return "", errNoChannel
		}
		return e.Voice.Call(ctx, j.Phone, title+". "+stripURLs(body), j.Locale)
	case "push":
		if e.Push == nil && len(e.PushBy) == 0 {
			return "", errNoChannel
		}
		// R3: push targets come from push_subscriptions (never from alert.raise).
		targets := pol.PushTargets
		if len(targets) == 0 {
			return "", &ports.ProviderError{Provider: "push", Code: "no_token", Message: "no push subscription registered", Permanent: true}
		}
		var lastErr error
		sent := ""
		for _, t := range targets {
			p := e.Push
			if alt, ok := e.PushBy[t.Platform]; ok && alt != nil {
				p = alt
			}
			if p == nil {
				lastErr = &ports.ProviderError{Provider: "push", Code: "no_provider", Message: "no push provider configured for platform " + t.Platform, Permanent: true}
				continue
			}
			data := map[string]string{"alert_id": a.AlertID, "severity": a.Severity, "site_id": a.SiteID}
			var id string
			var err error
			if tp, ok := p.(ports.TargetPush); ok {
				id, err = tp.SendTarget(ctx, t, title, body, data)
			} else {
				id, err = p.Send(ctx, t.Token, title, body, data)
			}
			if err == nil {
				if sent == "" {
					sent = id
				}
				continue // deliver to every registered device of the recipient
			}
			lastErr = err
			if pe, ok := ports.AsProviderError(err); ok && pe.Invalid && t.ID != "" {
				if rv, ok := e.Dir.(ports.PushRevoker); ok {
					_ = rv.RevokePush(ctx, t.ID, pe.Code) // provider says the token is gone
				}
			}
		}
		if sent != "" {
			return sent, nil
		}
		return "", lastErr
	}
	return "", errNoChannel
}

var ist = func() *time.Location {
	l, err := time.LoadLocation("Asia/Kolkata")
	if err != nil {
		return time.FixedZone("IST", 19800)
	}
	return l
}()

func stripURLs(s string) string {
	var out []string
	for _, line := range strings.Split(s, "\n") {
		if !strings.Contains(line, "http") {
			out = append(out, line)
		}
	}
	return strings.Join(out, " ")
}

func (e *Engine) processDigest(ctx context.Context, j ports.Job) error {
	items, err := e.State.TakeDigest(ctx, j.UserID)
	if err != nil {
		return err
	}
	if len(items) == 0 {
		return e.Jobs.Delete(ctx, j.ID)
	}
	phone := j.Phone
	if phone == "" {
		if p, ok, _ := e.State.PhoneOf(ctx, j.UserID); ok {
			phone = p
		}
	}
	var lines []string
	for i, it := range items {
		if i == 10 {
			lines = append(lines, fmt.Sprintf("+%d more", len(items)-10))
			break
		}
		lines = append(lines, fmt.Sprintf("• %s (%s, %s)", it.Title, it.Site, it.At.In(ist).Format("15:04")))
	}
	summary := clip(strings.Join(lines, "\n"), 900)
	lang := "en"
	if j.Locale == "ta" {
		lang = "ta"
	}
	var sendErr error
	if e.WA != nil && phone != "" {
		last, ok, _ := e.State.LastInbound(ctx, phone)
		if domain.InSession(last, ok, e.now()) {
			_, sendErr = e.WA.SendText(ctx, phone, fmt.Sprintf("%d %s\n%s", len(items), map[string]string{"en": "alerts held during quiet hours:", "ta": "அமைதி நேர எச்சரிக்கைகள்:"}[lang], summary))
		} else {
			_, sendErr = e.WA.SendTemplate(ctx, ports.TemplateMessage{To: phone, Name: e.Cat.WhatsApp["digest"].Name, Language: lang, BodyParams: []string{fmt.Sprint(len(items)), summary}})
		}
	} else {
		sendErr = errNoChannel
	}
	if sendErr != nil {
		pe, _ := ports.AsProviderError(sendErr)
		if (pe == nil || !pe.Permanent) && j.Attempt < domain.MaxAttempts {
			lost := 0
			for _, it := range items {
				if _, err := e.State.AddDigest(ctx, j.UserID, it); err != nil {
					lost++
				}
			}
			if lost > 0 {
				// Silent-failure hunt 2026-12 (SF-01): items that cannot be re-queued would
				// otherwise vanish without a trace; surface them to ops (DLQ metric -> alert).
				e.Metrics.DLQ.WithLabelValues("digest_requeue_failed").Add(float64(lost))
				e.Log.ErrorContext(ctx, "digest items could not be re-queued after a failed send; they will not be retried",
					"user_id", j.UserID, "lost", lost, "items", len(items), "err", sendErr)
			}
			d, _ := domain.NextRetry(j.Attempt, 0)
			j.Attempt++
			j.DueAt = e.now().Add(d)
			return e.Jobs.Put(ctx, j)
		}
		e.Metrics.DLQ.WithLabelValues("digest_failed").Inc()
		e.Log.ErrorContext(ctx, "digest delivery failed", "user_id", j.UserID, "items", len(items), "err", sendErr)
	} else {
		e.Metrics.Sends.WithLabelValues("whatsapp", "digest").Inc()
	}
	return e.Jobs.Delete(ctx, j.ID)
}

func (e *Engine) processChat(ctx context.Context, j ports.Job) error {
	m := j.Chat
	if m == nil || e.WA == nil {
		return e.Jobs.Delete(ctx, j.ID)
	}
	last, ok, err := e.State.LastInbound(ctx, m.PhoneE164)
	if err != nil {
		return err
	}
	var sendErr error
	if domain.InSession(last, ok, e.now()) {
		// buttons ride on the last text part (or a trailing prompt when none)
		lastText := -1
		for i, p := range m.Parts {
			if p.Type == "text" {
				lastText = i
			}
		}
		for i, p := range m.Parts {
			switch p.Type {
			case "text":
				sendErr = e.sendChatText(ctx, m, p.Text, i == lastText)
			case "image", "video", "audio":
				var id string
				if id, sendErr = e.uploadPart(ctx, m, p); sendErr == nil {
					_, sendErr = e.WA.SendMedia(ctx, m.PhoneE164, p.Type, id, clip(p.Caption, 1024))
				}
			}
			if sendErr != nil {
				break
			}
		}
		if sendErr == nil && lastText == -1 && len(m.Buttons) > 0 {
			sendErr = e.sendChatText(ctx, m, map[string]string{"en": "Choose an option:", "ta": "ஒரு தேர்வைத் தேர்ந்தெடுக்கவும்:"}[orEn(m.Locale)], true)
		}
	} else if handled, err := e.kindTemplate(ctx, m); handled {
		// N02: the approved template for this outbound kind
		sendErr = err
	} else {
		// N02: outside the 24 h window only an approved template may be sent.
		text := ""
		for _, p := range m.Parts {
			if p.Type == "text" {
				text = p.Text
				break
			}
		}
		if text == "" {
			text = map[string]string{"en": "Your WatchMAN answer is ready. Reply to see it.", "ta": "உங்கள் WatchMAN பதில் தயார். பார்க்க பதிலளிக்கவும்."}[orEn(m.Locale)]
		}
		title := map[string]string{"en": "WatchMAN assistant", "ta": "WatchMAN உதவியாளர்"}[orEn(m.Locale)]
		_, sendErr = e.WA.SendTemplate(ctx, ports.TemplateMessage{To: m.PhoneE164, Name: e.Cat.WhatsApp["notice"].Name, Language: orEn(m.Locale), BodyParams: []string{title, clip(text, 900)}})
	}
	if sendErr != nil {
		pe, _ := ports.AsProviderError(sendErr)
		if d, ok := domain.NextRetry(j.Attempt, 0); ok && (pe == nil || !pe.Permanent) && !errors.Is(sendErr, context.Canceled) {
			j.Attempt++
			j.DueAt = e.now().Add(d)
			j.LastError = truncate(sendErr.Error(), 500)
			return e.Jobs.Put(ctx, j)
		}
		e.Metrics.DLQ.WithLabelValues("chat_failed").Inc()
		if err := e.Pub.Publish(ctx, "wm.dlq.wm.chat.outbound."+j.TenantID, "", map[string]any{"schema_version": 1, "tenant_id": nilIfEmpty(j.TenantID), "origin_subject": "wm.chat.outbound." + j.TenantID,
			"consumer": "notifier-chat", "error": truncate(sendErr.Error(), 3900), "attempts": j.Attempt, "payload": m, "at": e.now().Format(time.RFC3339Nano)}); err != nil {
			// SF-02: the reply is now lost; make that visible instead of dropping it silently.
			e.Metrics.DLQ.WithLabelValues("dlq_publish_failed").Inc()
			e.Log.ErrorContext(ctx, "assistant reply undeliverable and DLQ publish failed", "tenant_id", j.TenantID, "job_id", j.ID, "err", err, "send_err", sendErr)
		}
	} else {
		e.Metrics.Sends.WithLabelValues("whatsapp", "chat").Inc()
	}
	return e.Jobs.Delete(ctx, j.ID)
}

func orEn(l string) string {
	if l == "ta" {
		return "ta"
	}
	return "en"
}
