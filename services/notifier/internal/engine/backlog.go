package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/watchman/notifier/internal/contracts"
	"github.com/watchman/notifier/internal/domain"
	"github.com/watchman/notifier/internal/ports"
)

// Backlog features (contracts/additions/notifier.md): BL-03 clip delivery,
// BL-04 extra alert actions, BL-13 automatic deterrence and the chat.outbound
// additions (buttons / kind templates / reply context).

func (e *Engine) v2Button(key, locale string) string {
	if e.V2 != nil {
		if t, ok := e.V2.Buttons[key]; ok {
			return t.Get(locale)
		}
	}
	return e.Cat.Buttons[key].Get(locale)
}

// v2AlertButtons are the seven quick replies of wm_alert_v2 (never used for
// life-safety rules, which cannot be snoozed).
func (e *Engine) v2AlertButtons(alertID, locale string) []ports.Button {
	keys := []struct{ k, id string }{{"ack", "ACK"}, {"real_incident", "REAL"}, {"false_alarm", "FALSE"}, {"snooze_30m", "SNZ30"},
		{"snooze_2h", "SNZ2H"}, {"snooze_today", "SNZDAY"}, {"call", "CALL"}}
	out := make([]ports.Button, 0, len(keys))
	for _, x := range keys {
		out = append(out, ports.Button{ID: x.id + ":" + alertID, Title: e.v2Button(x.k, locale)})
	}
	return out
}

func snoozable(a *contracts.AlertRaise) bool {
	return !domain.LifeSafety(a.RuleID) && !a.Flags.Panic && !a.Flags.Lockdown
}

func hasDeterrence(a *contracts.AlertRaise) bool {
	return a.Deterrence != nil && (len(a.Deterrence.OutputIDs) > 0 || a.Deterrence.MessageKey != "")
}

// moreActionRows is the BL-04 "More actions" list sent after the alert buttons.
func (e *Engine) moreActionRows(a *contracts.AlertRaise, locale string) []ports.ListRow {
	row := func(key, id string) ports.ListRow {
		t := ""
		if e.V2 != nil {
			t = e.V2.Rows[key].Get(locale)
		}
		return ports.ListRow{ID: id + ":" + a.AlertID, Title: clip(t, 24)}
	}
	var rows []ports.ListRow
	if snoozable(a) {
		rows = append(rows, row("snooze_30m", "SNZ30"), row("snooze_2h", "SNZ2H"), row("snooze_today", "SNZDAY"))
	}
	rows = append(rows, row("call", "CALL"))
	if hasDeterrence(a) {
		rows = append(rows, row("talkdown", "TALK"))
	}
	return rows
}

// sendSessionButtons sends the in-session alert (threaded under the incident
// root when grouped) and, when enabled, the "More actions" list.
func (e *Engine) sendSessionButtons(ctx context.Context, j ports.Job, media, body string, buttons []ports.Button) (string, error) {
	rich, ok := e.WA.(ports.WhatsAppRich)
	if !ok {
		return e.WA.SendButtons(ctx, j.Phone, media, body, "WatchMAN", buttons)
	}
	m := ports.InteractiveMessage{To: j.Phone, Body: body, Footer: "WatchMAN", Buttons: buttons, ReplyTo: e.threadRoot(ctx, j)}
	if media != "" {
		m.HeaderType, m.HeaderMediaID = "image", media
	}
	id, err := rich.SendInteractive(ctx, m)
	if err != nil || !e.Cfg.MoreActions || j.Alert == nil || j.Alert.Flags.Resolved {
		return id, err
	}
	more := map[string]string{"en": "More actions for this alert:", "ta": "இந்த எச்சரிக்கைக்கு மேலும் செயல்கள்:"}[orEn(j.Locale)]
	if _, lerr := rich.SendInteractive(ctx, ports.InteractiveMessage{To: j.Phone, Body: more, ListButton: clip(e.v2Button("more", j.Locale), 20),
		ListRows: e.moreActionRows(j.Alert, j.Locale), ReplyTo: id}); lerr != nil {
		// the alert itself was delivered; the list is a convenience
		e.Log.WarnContext(ctx, "more-actions list not sent", "alert_id", j.AlertID, "err", lerr)
	}
	return id, nil
}

// sendTemplate threads a template under replyTo when supported.
func (e *Engine) sendTemplate(ctx context.Context, m ports.TemplateMessage, replyTo string) (string, error) {
	if rich, ok := e.WA.(ports.WhatsAppRich); ok && replyTo != "" {
		return rich.SendTemplateReply(ctx, m, replyTo)
	}
	return e.WA.SendTemplate(ctx, m)
}

// ---------------------------------------------------------------------------
// BL-03 clip delivery

// HandleClipReady queues WhatsApp clip delivery for wm.cmd.clip.ready when the
// clip belongs to an alert this notifier delivered.
func (e *Engine) HandleClipReady(ctx context.Context, raw []byte) error {
	if err := contracts.Validate("cmd.clip.ready", raw); err != nil {
		return permanent(err)
	}
	var c contracts.ClipReady
	if err := json.Unmarshal(raw, &c); err != nil {
		return permanent(err)
	}
	if c.Status == "failed" || c.StorageKey == nil || *c.StorageKey == "" {
		return nil
	}
	if !strings.HasPrefix(*c.StorageKey, c.TenantID+"/") {
		return permanent(fmt.Errorf("clip key outside tenant prefix"))
	}
	alertID := ""
	if c.AlertID != nil {
		alertID = *c.AlertID
	} else if c.EventID != nil && *c.EventID != "" {
		if js := e.js(); js != nil {
			var p openPtr
			if _, ok, err := js.GetJSON(ctx, "event."+*c.EventID, &p); err != nil {
				return err
			} else if ok {
				alertID = p.ID
			}
		}
	}
	if alertID == "" {
		return nil // an assistant/manual clip, not an alert clip
	}
	meta, ok := e.alertMeta(ctx, alertID)
	if !ok || meta.Alert.TenantID != c.TenantID || meta.Alert.Flags.Resolved {
		return nil
	}
	if meta.AckAction == "false_alarm" {
		e.Metrics.Suppressed.WithLabelValues("clip_false_alarm").Inc()
		return nil
	}
	if first, err := e.State.FirstSeen(ctx, "clip:"+c.RequestID, e.Cfg.DedupeTTL); err != nil || !first {
		return err
	}
	bucket := c.StorageBucket
	if bucket == "" {
		bucket = "clips"
	}
	ref := &ports.ClipRef{Bucket: bucket, Key: *c.StorageKey}
	if c.DurationS != nil {
		ref.DurationS = *c.DurationS
	}
	if c.SHA256 != nil {
		ref.SHA256 = *c.SHA256
	}
	a := meta.Alert
	for _, r := range a.Recipients {
		if r.EscalationLevel != 0 || r.Channel != "whatsapp" || r.PhoneE164 == "" {
			continue
		}
		locale := r.Locale
		if locale == "" {
			locale = "ta"
		}
		al := a
		j := ports.Job{ID: "v." + a.AlertID + "." + r.UserID, Kind: ports.KindClip, TenantID: a.TenantID, AlertID: a.AlertID, UserID: r.UserID,
			Phone: r.PhoneE164, Channel: "whatsapp", Locale: locale, Attempt: 1, DueAt: e.now(), Alert: &al, Clip: ref, IncidentID: meta.IncidentID}
		if err := e.Jobs.Put(ctx, j); err != nil {
			return err
		}
	}
	return nil
}

func (e *Engine) clipCaption(a *contracts.AlertRaise, locale string) string {
	t := a.CreatedAt.In(ist).Format("02 Jan 15:04")
	site := a.SiteName
	if site == "" {
		site = "-"
	}
	en := fmt.Sprintf("🎥 Clip: %s – %s, %s", a.Title.Get("en"), site, t)
	ta := fmt.Sprintf("🎥 வீடியோ: %s – %s, %s", a.Title.Get("ta"), site, t)
	if locale == "ta" {
		return clip(ta+"\n"+en, 1024)
	}
	return clip(en+"\n"+ta, 1024)
}

// clipMedia downloads, transcodes when needed and uploads the clip.
func (e *Engine) clipMedia(ctx context.Context, j ports.Job) (string, error) {
	if e.Media == nil {
		return "", errNoChannel
	}
	u, err := e.Media.SignedURL(ctx, j.Clip.Bucket, j.Clip.Key, 10*time.Minute)
	if err != nil {
		return "", err
	}
	data, mime, err := e.Media.Fetch(ctx, u, 8*e.Cfg.MaxClipBytes)
	if err != nil {
		return "", err
	}
	if int64(len(data)) > e.Cfg.MaxClipBytes || !strings.HasPrefix(mime, "video/mp4") {
		if e.Transcoder == nil {
			return "", &ports.ProviderError{Provider: "notifier", Code: "clip_too_large", Message: fmt.Sprintf("clip %d bytes %s and no transcoder", len(data), mime), Permanent: true}
		}
		if data, mime, err = e.Transcoder.Transcode(ctx, data, mime, e.Cfg.MaxClipBytes); err != nil {
			return "", err
		}
		if int64(len(data)) > e.Cfg.MaxClipBytes {
			return "", &ports.ProviderError{Provider: "notifier", Code: "clip_too_large", Message: "transcoded clip still over the size cap", Permanent: true}
		}
	}
	return e.WA.UploadMedia(ctx, data, mime)
}

func (e *Engine) processClip(ctx context.Context, j ports.Job) error {
	if e.WA == nil || j.Alert == nil || j.Clip == nil {
		return e.Jobs.Delete(ctx, j.ID)
	}
	if m, ok := e.alertMeta(ctx, j.AlertID); ok && m.AckAction == "false_alarm" {
		e.Metrics.Suppressed.WithLabelValues("clip_false_alarm").Inc()
		return e.Jobs.Delete(ctx, j.ID)
	}
	a := j.Alert
	last, ok, err := e.State.LastInbound(ctx, j.Phone)
	if err != nil {
		return err
	}
	session := domain.InSession(last, ok, e.now())
	replyTo := e.threadRoot(ctx, j)
	caption := e.clipCaption(a, j.Locale)
	lang := orEn(j.Locale)
	site := a.SiteName
	if site == "" {
		site = "-"
	}
	when := a.CreatedAt.In(ist).Format("02 Jan 15:04")
	rich, isRich := e.WA.(ports.WhatsAppRich)
	stage := "video"
	// 1. the clip as a WhatsApp video
	id, err := e.clipMedia(ctx, j)
	if err == nil {
		if session {
			if isRich {
				_, err = rich.SendMediaReply(ctx, j.Phone, "video", id, caption, replyTo)
			} else {
				_, err = e.WA.SendMedia(ctx, j.Phone, "video", id, caption)
			}
		} else {
			tpl := e.V2.Templates["clip"]
			_, err = e.sendTemplate(ctx, ports.TemplateMessage{To: j.Phone, Name: tpl.Name, Language: lang, HeaderType: "video", HeaderMediaID: id,
				BodyParams: []string{clip(a.Title.Get(j.Locale), 60), clip(site, 60), when}, Buttons: e.buttons(a.AlertID, j.Locale)}, replyTo)
		}
	}
	if err != nil && session {
		// 2. the snapshot image (session only: outside it the alert template already carried it)
		e.Log.WarnContext(ctx, "clip video not delivered; falling back to snapshot", "alert_id", a.AlertID, "err", err)
		stage = "image"
		if media := e.mediaFor(ctx, j); media != "" {
			if isRich {
				_, err = rich.SendMediaReply(ctx, j.Phone, "image", media, caption, replyTo)
			} else {
				_, err = e.WA.SendMedia(ctx, j.Phone, "image", media, caption)
			}
		}
	}
	if err != nil {
		// 3. a signed link
		e.Log.WarnContext(ctx, "clip media not delivered; falling back to a link", "alert_id", a.AlertID, "err", err)
		stage = "link"
		err = e.sendClipLink(ctx, j, session, replyTo, caption, site, when)
	}
	if err != nil {
		pe, _ := ports.AsProviderError(err)
		if d, ok := domain.NextRetry(j.Attempt, 0); ok && (pe == nil || !pe.Permanent) {
			j.Attempt++
			j.DueAt = e.now().Add(d)
			j.LastError = truncate(err.Error(), 500)
			return e.Jobs.Put(ctx, j)
		}
		e.Metrics.DLQ.WithLabelValues("clip_failed").Inc()
		e.Log.ErrorContext(ctx, "clip undeliverable", "alert_id", a.AlertID, "user_id", j.UserID, "err", err)
		return e.Jobs.Delete(ctx, j.ID)
	}
	e.Metrics.Sends.WithLabelValues("whatsapp", "clip_"+stage).Inc()
	return e.Jobs.Delete(ctx, j.ID)
}

func (e *Engine) sendClipLink(ctx context.Context, j ports.Job, session bool, replyTo, caption, site, when string) error {
	if e.Media == nil {
		return errNoChannel
	}
	link, err := e.Media.SignedURL(ctx, j.Clip.Bucket, j.Clip.Key, 24*time.Hour)
	if err != nil {
		return err
	}
	if session {
		text := caption + "\n" + link
		if rich, ok := e.WA.(ports.WhatsAppRich); ok {
			_, err = rich.SendTextReply(ctx, j.Phone, text, replyTo)
		} else {
			_, err = e.WA.SendText(ctx, j.Phone, text)
		}
		return err
	}
	tpl := e.V2.Templates["clip_link"]
	_, err = e.sendTemplate(ctx, ports.TemplateMessage{To: j.Phone, Name: tpl.Name, Language: orEn(j.Locale),
		BodyParams: []string{clip(j.Alert.Title.Get(j.Locale), 60), clip(site, 60), when, link}}, replyTo)
	return err
}

// ---------------------------------------------------------------------------
// BL-13 automatic deterrence

func (e *Engine) planDeterrence(ctx context.Context, a *contracts.AlertRaise) error {
	if e.Cmd == nil || a.Deterrence == nil || !a.Deterrence.Auto || !hasDeterrence(a) {
		return nil
	}
	// only verified, live, high/critical alerts trigger a speaker or siren automatically
	if a.Flags.Unverified || a.Flags.ShadowMode || a.Flags.Resolved || a.Flags.StormSummary || domain.SeverityRank(a.Severity) < domain.SeverityRank("high") {
		return nil
	}
	al := *a
	return e.Jobs.Put(ctx, ports.Job{ID: "t." + a.AlertID, Kind: ports.KindDeterrence, TenantID: a.TenantID, AlertID: a.AlertID, Channel: "gateway",
		Attempt: 1, DueAt: e.now(), Alert: &al})
}

func (e *Engine) processDeterrence(ctx context.Context, j ports.Job) error {
	a := j.Alert
	if e.Cmd == nil || a == nil || a.Deterrence == nil {
		return e.Jobs.Delete(ctx, j.ID)
	}
	if m, ok := e.alertMeta(ctx, a.AlertID); ok && (m.AckAction == "false_alarm" || m.AckAction == "resolve") {
		e.Metrics.Suppressed.WithLabelValues("deterrence_cancelled").Inc()
		return e.Jobs.Delete(ctx, j.ID)
	}
	if j.Attempt == 1 {
		cd := e.Cfg.DeterrenceCooldown
		if a.Deterrence.CooldownS > 0 {
			cd = time.Duration(a.Deterrence.CooldownS) * time.Second
		}
		first, err := e.State.FirstSeen(ctx, "deter:"+a.TenantID+":"+a.SiteID, cd)
		if err != nil {
			return err
		}
		if !first {
			e.Metrics.Suppressed.WithLabelValues("deterrence_cooldown").Inc()
			return e.Jobs.Delete(ctx, j.ID)
		}
	}
	r := ports.DeterrenceRequest{ActionID: uuid5(feedbackNS, a.AlertID+":deterrence:auto"), TenantID: a.TenantID, SiteID: a.SiteID, AlertID: a.AlertID,
		OutputIDs: a.Deterrence.OutputIDs, MessageKey: a.Deterrence.MessageKey, Trigger: "auto_verified", Reason: "verified " + a.Severity + " alert " + a.RuleID}
	if a.CameraID != nil {
		r.CameraID = *a.CameraID
	}
	status, err := e.Cmd.TriggerDeterrence(ctx, r)
	if err != nil {
		pe, _ := ports.AsProviderError(err)
		if d, ok := domain.NextRetry(j.Attempt, 0); ok && j.Attempt < 3 && (pe == nil || !pe.Permanent) {
			j.Attempt++
			j.DueAt = e.now().Add(d)
			j.LastError = truncate(err.Error(), 500)
			return e.Jobs.Put(ctx, j)
		}
		status = "failed"
		e.Log.ErrorContext(ctx, "deterrence trigger failed", "tenant_id", a.TenantID, "alert_id", a.AlertID, "err", err)
	}
	e.Metrics.Sends.WithLabelValues("gateway", "deterrence_"+status).Inc()
	return e.Jobs.Delete(ctx, j.ID)
}

// ---------------------------------------------------------------------------
// chat.outbound additions

func (e *Engine) chatButtons(m *contracts.ChatOutbound) []ports.Button {
	out := make([]ports.Button, 0, len(m.Buttons))
	for i, b := range m.Buttons {
		if i == 3 {
			break
		}
		out = append(out, ports.Button{ID: truncate(b.ID, 256), Title: clip(b.Title, 20)})
	}
	return out
}

// sendChatText sends a text part in session, with buttons/reply context when given.
func (e *Engine) sendChatText(ctx context.Context, m *contracts.ChatOutbound, text string, withButtons bool) error {
	rich, isRich := e.WA.(ports.WhatsAppRich)
	switch {
	case withButtons && len(m.Buttons) > 0 && isRich:
		_, err := rich.SendInteractive(ctx, ports.InteractiveMessage{To: m.PhoneE164, Body: clip(text, 1024), Footer: "WatchMAN", Buttons: e.chatButtons(m), ReplyTo: m.ContextWAMessageID})
		return err
	case withButtons && len(m.Buttons) > 0:
		_, err := e.WA.SendButtons(ctx, m.PhoneE164, "", clip(text, 1024), "WatchMAN", e.chatButtons(m))
		return err
	case m.ContextWAMessageID != "" && isRich:
		_, err := rich.SendTextReply(ctx, m.PhoneE164, clip(text, 4096), m.ContextWAMessageID)
		return err
	}
	_, err := e.WA.SendText(ctx, m.PhoneE164, clip(text, 4096))
	return err
}

// kindTemplate sends the approved template for m.Kind outside the 24 h window.
// ok=false means the kind has no template (or its parameters do not fit) and
// the caller falls back to the generic notice template.
func (e *Engine) kindTemplate(ctx context.Context, m *contracts.ChatOutbound) (bool, error) {
	key := map[string]string{"report": "report", "duty_check": "duty_check", "duty_missed": "duty_missed", "closing_checklist": "closing_checklist", "confirmation": "confirmation"}[m.Kind]
	if key == "" || e.V2 == nil {
		return false, nil
	}
	tpl, ok := e.V2.Templates[key]
	if !ok || len(m.TemplateParams) != len(tpl.BodyParams) {
		return false, nil
	}
	params := make([]string, len(m.TemplateParams))
	for i, p := range m.TemplateParams {
		params[i] = clip(strings.ReplaceAll(p, "\n", " "), 200)
	}
	tm := ports.TemplateMessage{To: m.PhoneE164, Name: tpl.Name, Language: orEn(m.Locale), BodyParams: params}
	if n := len(tpl.Buttons); n > 0 {
		btn := e.chatButtons(m)
		if len(btn) < n {
			return false, nil // a quick reply without its payload would be a dead button
		}
		tm.Buttons = btn[:n]
	}
	if tpl.Header == "image" {
		id := ""
		for _, p := range m.Parts {
			if p.Type == "image" {
				var err error
				if id, err = e.uploadPart(ctx, m, p); err != nil {
					e.Log.WarnContext(ctx, "template header image not uploaded", "kind", m.Kind, "err", err)
					id = ""
				}
				break
			}
		}
		if id == "" {
			return false, nil
		}
		tm.HeaderType, tm.HeaderMediaID = "image", id
	}
	_, err := e.sendTemplate(ctx, tm, m.ContextWAMessageID)
	return true, err
}

// uploadPart fetches a stored part (tenant prefix enforced) and uploads it.
func (e *Engine) uploadPart(ctx context.Context, m *contracts.ChatOutbound, p contracts.Part) (string, error) {
	if e.Media == nil {
		return "", errNoChannel
	}
	bucket := map[string]string{"image": "snapshots", "video": "clips", "audio": "assistant"}[p.Type]
	if p.StorageBucket != "" {
		bucket = p.StorageBucket
	}
	if !strings.HasPrefix(p.StorageKey, m.TenantID+"/") {
		return "", &ports.ProviderError{Provider: "notifier", Code: "foreign_media", Message: "media outside tenant prefix", Permanent: true}
	}
	u, err := e.Media.SignedURL(ctx, bucket, p.StorageKey, 10*time.Minute)
	if err != nil {
		return "", err
	}
	data, mime, err := e.Media.Fetch(ctx, u, 16<<20)
	if err != nil {
		return "", err
	}
	return e.WA.UploadMedia(ctx, data, mime)
}
