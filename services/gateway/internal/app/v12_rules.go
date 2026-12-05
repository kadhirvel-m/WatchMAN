package app

// Rule test-on-clip (UI v2), prompt-rule compile (BL-11), learned suppression
// (BL-05) and snoozes (BL-04).
//
// Rule tests: the gateway stores a job, makes sure a stored clip exists (a
// camera range is turned into a clip through the existing wm.cmd.clip.request
// flow), then publishes wm.cmd.rule_test.request.<tenant> (vision-worker
// queue group). vision-worker answers on wm.event.rule_test.result.<tenant>
// (WM_EVENTS, durable gateway-rule-test). DispatchRuleTests re-publishes
// unanswered jobs (core NATS has no redelivery) and fails them after 10 min.

import (
	"context"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

const (
	ruleTestMaxRange   = 10 * time.Minute
	ruleTestResend     = 2 * time.Minute
	ruleTestDeadline   = 10 * time.Minute
	ruleTestMaxAttempt = 3
)

// lifeSafetyRe mirrors vision-worker NEVER_SUPPRESS_RULES and the DB check
// suppression_rules_not_safety: these rules can never be snoozed or suppressed.
var lifeSafetyRe = regexp.MustCompile(`(fire|smoke|panic|lockdown|man_down|sos)`)

// LifeSafetyRule reports rules that can never be snoozed / suppressed.
func LifeSafetyRule(ruleID string) bool {
	return ruleID == domain.RulePanic || lifeSafetyRe.MatchString(strings.ToLower(ruleID))
}

func (a *App) ruleExists(ctx context.Context, ruleID string) (bool, error) {
	n, err := a.Store.Count(ctx, tables.RuleDefinitions, ports.Query{Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: ruleID}}})
	if err != nil {
		return false, a.StoreErr(err, "rule definition")
	}
	if n > 0 {
		return true, nil
	}
	n, err = a.Store.Count(ctx, tables.RuleAliases, ports.Query{Filters: []ports.Filter{{Col: "alias", Op: ports.OpEq, Val: ruleID}}})
	return n > 0, a.StoreErr(err, "rule alias")
}

// CreateRuleTest queues a dry run of a rule configuration (POST /rules/test; rule:write; nothing is alerted).
func (a *App) CreateRuleTest(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermRulesWrite)
	if err != nil {
		return nil, err
	}
	ruleID := r.Str("rule_id")
	if ok, err := a.ruleExists(ctx, ruleID); err != nil {
		return nil, err
	} else if !ok {
		return nil, problem.Validation("rule_id", "unknown rule "+ruleID, problem.FieldError{Field: "rule_id", Message: "unknown rule"})
	}
	clipID, camID := r.Str("clip_id"), r.Str("camera_id")
	job := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "rule_id": ruleID, "status": "queued", "progress": 0.0}
	optUser(job, "created_by", ctx)
	req := map[string]any{"thresholds": r.Body["thresholds"], "zone_ids": strsOrEmpty(r.Body["zone_ids"])}
	var cam ports.Row
	var reqClip *struct {
		id       string
		from, to time.Time
	}
	switch {
	case clipID != "":
		cl, err := a.rowFor(ctx, tables.Clips, clipID, domain.PermClipsRead, "clip")
		if err != nil || cl.Str("tenant_id") != tenantID {
			return nil, problem.Validation("clip_id", "unknown clip", problem.FieldError{Field: "clip_id", Message: "not found"})
		}
		job["clip_id"], job["camera_id"], job["site_id"] = cl.Str("id"), cl.Str("camera_id"), cl.Str("site_id")
		req["from"], req["to"] = cl["from_ts"], cl["to_ts"]
		if cam, err = a.cameraFor(ctx, cl.Str("camera_id"), domain.PermRulesRead); err != nil {
			return nil, err
		}
	case camID != "":
		if cam, err = a.cameraFor(ctx, camID, domain.PermRulesRead); err != nil {
			return nil, err
		}
		if cam.Str("tenant_id") != tenantID {
			return nil, problem.NotFound("camera")
		}
		from, to, err := a.parseRange(r.Str("from"), r.Str("to"), 2*time.Minute, ruleTestMaxRange)
		if err != nil {
			return nil, err
		}
		if to.After(a.Now()) {
			return nil, problem.Validation("to", "the range must be in the past")
		}
		job["camera_id"], job["site_id"] = cam.Str("id"), cam.Str("site_id")
		req["from"], req["to"] = from, to
		reqClip = &struct {
			id       string
			from, to time.Time
		}{ids.NewV4(), from, to}
		job["clip_id"] = reqClip.id
		if err := a.Require(ctx, domain.PermClipsRequest, domain.Target{TenantID: tenantID, SiteID: cam.Str("site_id")}); err != nil {
			return nil, err
		}
	default:
		return nil, problem.Validation("source", "give clip_id, or camera_id with from/to", problem.FieldError{Field: "clip_id", Message: "clip_id or camera_id required"})
	}
	for _, z := range strsOrEmpty(r.Body["zone_ids"]) {
		if !ids.Valid(z) {
			return nil, problem.Validation("zone_ids", "zone ids must be UUIDs")
		}
	}
	job["request"] = req
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, _, err := a.Store.Insert(ctx, tables.RuleTestJobs, job, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "rule test")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: job.Str("site_id"), Action: "rule.test_started", ResourceType: "rule_test_jobs", ResourceID: job.Str("id"),
			Details: map[string]any{"rule_id": ruleID, "camera_id": job["camera_id"], "clip_id": job["clip_id"]}})
	})
	if err != nil {
		return nil, err
	}
	if reqClip != nil {
		if err := a.PublishClipRequest(ctx, reqClip.id, tenantID, cam.Str("site_id"), cam.Str("id"), reqClip.from, reqClip.to, "sub", "manual", "", userID(ctx)); err != nil {
			a.Log.WarnContext(ctx, "rule test clip request failed", "job_id", job.Str("id"), "err", err)
		}
	} else {
		a.dispatchRuleTest(ctx, job)
	}
	est := int64(30)
	if reqClip != nil {
		est = 90
	}
	return map[string]any{"job_id": job.Str("id"), "status": "queued", "rule_id": ruleID, "created_at": a.Now().UTC(), "estimated_seconds": est}, nil
}

// dispatchRuleTest publishes the vision-worker request once the clip is stored.
func (a *App) dispatchRuleTest(ctx context.Context, job ports.Row) bool {
	tenantID := job.Str("tenant_id")
	clips, err := a.Store.Find(ctx, tables.Clips, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: job.Str("clip_id")}}, Limit: 1})
	if err != nil || len(clips) == 0 || clips[0].Str("status") != "ok" || clips[0].Str("storage_key") == "" {
		return false
	}
	cl := clips[0]
	req, _ := job["request"].(map[string]any)
	rule := map[string]any{"rule_id": job.Str("rule_id"), "enabled": true, "zone_ids": strsOrEmpty(req["zone_ids"])}
	if th, ok := req["thresholds"].(map[string]any); ok {
		rule["thresholds"] = th
	}
	start := cl["from_ts"]
	if t, ok := start.(time.Time); ok {
		start = t.UTC().Format(time.RFC3339Nano)
	}
	payload := map[string]any{"schema_version": 1, "job_id": job.Str("id"), "tenant_id": tenantID, "camera_id": job.Str("camera_id"), "rule": rule,
		"source": map[string]any{"kind": "clip", "storage_bucket": "clips", "storage_key": cl.Str("storage_key"), "start_at": start},
		"fps":    2.0, "max_frames": 600, "ignore_schedule": true}
	if u := job.Str("created_by"); u != "" {
		payload["requested_by"] = u
	}
	attempts := int64(toF(req["attempts"])) + 1
	if err := a.Publish(ctx, "wm.cmd.rule_test.request."+tenantID, "rtq:"+job.Str("id")+":"+itoa(attempts), payload); err != nil {
		a.Log.WarnContext(ctx, "rule test publish failed", "job_id", job.Str("id"), "err", err)
		return false
	}
	req["attempts"], req["dispatched_at"] = attempts, a.Now().UTC().Format(time.RFC3339Nano)
	set := ports.Row{"request": req, "status": "running"}
	if job["started_at"] == nil {
		set["started_at"] = a.Now()
	}
	_, _ = a.Store.Update(ctx, tables.RuleTestJobs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: job.Str("id")}}}, set)
	return true
}

func itoa(n int64) string {
	b := [20]byte{}
	i := len(b)
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}

// DispatchRuleTests (ticker) publishes jobs whose clip became ready, re-sends
// unanswered requests and fails stale jobs.
func (a *App) DispatchRuleTests(ctx context.Context) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	jobs, err := a.Store.Find(ctx, tables.RuleTestJobs, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: []string{"queued", "running"}}},
		OrderBy: []ports.Order{{Col: "created_at"}}, Limit: 200})
	if err != nil {
		return
	}
	now := a.Now()
	for _, j := range jobs {
		created := j.Time("created_at")
		req, _ := j["request"].(map[string]any)
		if created != nil && now.Sub(*created) > ruleTestDeadline {
			_, _ = a.Store.Update(ctx, tables.RuleTestJobs, ports.Query{TenantIDs: []string{j.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: j.Str("id")}}},
				ports.Row{"status": "failed", "error": "timed out: the clip or the analysis worker did not answer in time", "finished_at": now})
			continue
		}
		disp, _ := req["dispatched_at"].(string)
		if disp == "" {
			a.dispatchRuleTest(ctx, j)
			continue
		}
		if t, err := time.Parse(time.RFC3339Nano, disp); err == nil && now.Sub(t) > ruleTestResend && int64(toF(req["attempts"])) < ruleTestMaxAttempt {
			a.dispatchRuleTest(ctx, j)
		}
	}
}

// RuleTestResult applies wm.event.rule_test.result.<tenant> (idempotent on job_id).
func (a *App) RuleTestResult(ctx context.Context, subjectTenant string, m map[string]any) error {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID, _ := m["tenant_id"].(string)
	jobID, _ := m["job_id"].(string)
	if tenantID != subjectTenant || !ids.Valid(jobID) || !ids.Valid(tenantID) {
		return nil // P05: subject tenant must match; malformed results are dropped
	}
	set := ports.Row{"progress": 1.0, "finished_at": a.Now(), "result": m}
	if strOf(m["status"]) == "ok" {
		set["status"] = "succeeded"
	} else {
		set["status"] = "failed"
		e := strOf(m["error"])
		if e == "" {
			e = "analysis failed"
		}
		if len(e) > 1000 {
			e = e[:1000]
		}
		set["error"] = e
	}
	_, err := a.Store.Update(ctx, tables.RuleTestJobs, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(jobID)},
		{Col: "status", Op: ports.OpIn, Val: []string{"queued", "running"}}}}, set)
	return a.StoreErr(err, "rule test")
}

// GetRuleTest returns a job with detections, would-fire timeline and verdicts (GET /rules/test/{job_id}; rule:read).
func (a *App) GetRuleTest(ctx context.Context, r Req) (map[string]any, error) {
	j, err := a.rowFor(ctx, tables.RuleTestJobs, r.ID, domain.PermRulesRead, "rule test")
	if err != nil {
		return nil, err
	}
	req, _ := j["request"].(map[string]any)
	res, _ := j["result"].(map[string]any)
	src := map[string]any{"clip_id": j["clip_id"], "camera_id": j["camera_id"], "from": req["from"], "to": req["to"], "duration_s": nil}
	out := map[string]any{"job_id": j.Str("id"), "status": j.Str("status"), "rule_id": j.Str("rule_id"), "progress": j.Float("progress"), "source": src,
		"created_at": j["created_at"], "started_at": j["started_at"], "finished_at": j["finished_at"], "error": j["error"],
		"detections": []any{}, "timeline": []any{}, "verdicts": []any{}, "summary": map[string]any{"would_fire": 0, "suppressed": 0, "detections": 0}}
	if j.Str("status") == "running" {
		out["progress"] = 0.5
	}
	if res == nil {
		return out, nil
	}
	if d := toF(res["duration_s"]); d > 0 {
		src["duration_s"] = d
	}
	var dets, verdicts, timeline []any
	fires, suppressed := 0, 0
	for _, f := range toAnySlice(res["fires"]) {
		fm, _ := f.(map[string]any)
		if fm == nil {
			continue
		}
		off := toF(fm["offset_s"])
		for _, o := range toAnySlice(fm["objects"]) {
			om, _ := o.(map[string]any)
			if om == nil {
				continue
			}
			dets = append(dets, map[string]any{"offset_s": off, "at": fm["at"], "track_id": strOf(om["track_id"]), "class": strOf(om["class"]),
				"score": toF(fm["confidence"]), "bbox": toAnySlice(om["bbox"]), "zone_ids": strsOrEmpty(fm["zone_ids"])})
		}
		outcome := "would_fire"
		if s := strOf(fm["suppressed"]); s != "" {
			suppressed++
			switch {
			case strings.Contains(s, "cooldown"):
				outcome = "suppressed_cooldown"
			case strings.Contains(s, "schedule"):
				outcome = "suppressed_schedule"
			case strings.Contains(s, "verif"):
				outcome = "rejected_by_verifier"
			default:
				outcome = "below_threshold"
			}
		} else {
			fires++
		}
		sev := orDefault(strOf(fm["severity"]), "medium")
		verdicts = append(verdicts, map[string]any{"offset_s": off, "severity": sev, "outcome": outcome, "title": i18n(j.Str("rule_id"), j.Str("rule_id"))})
	}
	fireAt := map[float64]bool{}
	for _, v := range verdicts {
		vm := v.(map[string]any)
		if vm["outcome"] == "would_fire" {
			fireAt[math.Round(toF(vm["offset_s"]))] = true
		}
	}
	for _, p := range toAnySlice(res["timeline"]) {
		pm, _ := p.(map[string]any)
		if pm == nil {
			continue
		}
		off := toF(pm["offset_s"])
		timeline = append(timeline, map[string]any{"offset_s": off, "value": toF(pm["candidates"]), "threshold": nil, "would_fire": fireAt[math.Round(off)],
			"reason": "persons=" + itoa(int64(toF(pm["persons"]))) + " vehicles=" + itoa(int64(toF(pm["vehicles"])))})
	}
	if dets != nil {
		out["detections"] = dets
	}
	if timeline != nil {
		out["timeline"] = timeline
	}
	if verdicts != nil {
		out["verdicts"] = verdicts
	}
	out["summary"] = map[string]any{"would_fire": fires, "suppressed": suppressed, "detections": len(dets)}
	return out, nil
}

// ---------------------------------------------------------------------------
// BL-11 prompt rules

// CompileRulePrompt turns a Tamil/English prompt into a rule draft via ai-brain (rule:write; nothing is enabled).
func (a *App) CompileRulePrompt(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermRulesWrite)
	if err != nil {
		return nil, err
	}
	if a.AI == nil {
		return nil, problem.Unavailable("ai-brain is not configured", nil)
	}
	body := map[string]any{"tenant_id": tenantID, "user_id": userID(ctx), "prompt": r.Str("prompt"), "language": orDefault(r.Str("language"), "auto")}
	if s := r.Str("site_id"); s != "" {
		site, err := a.siteFor(ctx, s, domain.PermRulesWrite)
		if err != nil || site.Str("tenant_id") != tenantID {
			return nil, problem.Validation("site_id", "unknown site")
		}
		body["site_id"] = site.Str("id")
	}
	var cams []string
	for _, c := range r.Strs("camera_ids") {
		cam, err := a.cameraFor(ctx, c, domain.PermRulesWrite)
		if err != nil || cam.Str("tenant_id") != tenantID {
			return nil, problem.Validation("camera_ids", "unknown camera "+c)
		}
		cams = append(cams, cam.Str("id"))
	}
	if cams != nil {
		body["camera_ids"] = cams
	}
	st, out, err := a.AI.CompileRule(ctx, body)
	if err != nil {
		a.Metrics.Upstream.WithLabelValues("ai_brain_rule_compile", "error").Inc()
		return nil, problem.Unavailable("ai-brain unavailable", err)
	}
	a.Metrics.Upstream.WithLabelValues("ai_brain_rule_compile", "ok").Inc()
	switch {
	case st == 422 || st == 400:
		msg := "the prompt could not be turned into a rule"
		if m, ok := out["message"].(map[string]any); ok && strOf(m["en"]) != "" {
			msg = strOf(m["en"])
		}
		return nil, problem.Validation("rule_prompt."+orDefault(strOf(out["rejected_reason"]), "rejected"), msg)
	case st == 429:
		return nil, &problem.Error{Kind: problem.KindRateLimited, Code: "rule_compile_rate_limited", Detail: "too many prompt compilations; try again shortly"}
	case st == 403:
		return nil, problem.Forbidden("ai-brain refused the request")
	case st >= 300:
		return nil, problem.Unavailable("ai-brain rule compile failed", nil)
	}
	rule, _ := out["rule"].(map[string]any)
	if rule == nil {
		return nil, problem.Unavailable("ai-brain returned no rule draft", nil)
	}
	warnings := toAnySlice(out["warnings"])
	if warnings == nil {
		warnings = []any{}
	}
	if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "rule.prompt_compiled", ResourceType: "rule_configs",
		Details: map[string]any{"language": body["language"], "prompt_chars": len(r.Str("prompt")), "detector": mapOr(rule["trigger"])["detector"]}}); err != nil {
		return nil, err
	}
	expl := out["explanation"]
	if expl == nil {
		expl = i18n("", "")
	}
	return map[string]any{"rule": rule, "explanation": expl, "warnings": warnings, "estimated_daily_cost_paise": int64(toF(out["estimated_daily_cost_paise"])),
		"shadow_hours": int64(math.Max(toF(out["shadow_hours"]), 24))}, nil
}

func mapOr(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return map[string]any{}
}

// ---------------------------------------------------------------------------
// BL-05 learned suppression

func polygonBBox(poly []any) ([]float64, bool) {
	if len(poly) < 3 {
		return nil, false
	}
	x1, y1, x2, y2 := 1.0, 1.0, 0.0, 0.0
	for _, p := range poly {
		pt := toAnySlice(p)
		if len(pt) != 2 {
			return nil, false
		}
		x, y := toF(pt[0]), toF(pt[1])
		x1, y1, x2, y2 = math.Min(x1, x), math.Min(y1, y), math.Max(x2, x), math.Max(y2, y)
	}
	if x2 <= x1 || y2 <= y1 {
		return nil, false
	}
	return []float64{x1, y1, x2, y2}, true
}

func bboxPolygon(b []any) []any {
	if len(b) != 4 {
		return []any{}
	}
	x1, y1, x2, y2 := toF(b[0]), toF(b[1]), toF(b[2]), toF(b[3])
	return []any{[]any{x1, y1}, []any{x2, y1}, []any{x2, y2}, []any{x1, y2}}
}

func (a *App) suppressionView(s ports.Row) map[string]any {
	status := s.Str("status")
	if status == "active" && s.Time("expires_at") != nil && !a.Now().Before(*s.Time("expires_at")) {
		status = "expired"
	}
	if status == "proposed" {
		status = "active"
	}
	region := toAnySlice(s["region_polygon"])
	if len(region) < 3 {
		region = bboxPolygon(toAnySlice(s["region"]))
	}
	class := ""
	if cs := strsOrEmpty(s["classes"]); len(cs) > 0 {
		class = cs[0]
	}
	return map[string]any{"id": s.Str("id"), "tenant_id": s.Str("tenant_id"), "camera_id": s.Str("camera_id"), "rule_id": orDefault(s.Str("rule_id"), "*"), "class": class,
		"region": region, "has_embedding": len(toAnySlice(s["exemplars"])) > 0, "source": s.Str("source"), "alert_id": s["alert_id"], "created_by": s["created_by"],
		"created_at": s["created_at"], "expires_at": s["expires_at"], "suppressed_count": s.Int("hit_count"), "status": status}
}

// ListSuppressions lists learned suppressions (rule:read).
func (a *App) ListSuppressions(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermRulesRead)
	if err != nil {
		return nil, err
	}
	var f []ports.Filter
	if c, err := uuidParam("camera_id", r.Q["camera_id"]); err != nil {
		return nil, err
	} else if c != "" {
		f = append(f, ports.Filter{Col: "camera_id", Op: ports.OpEq, Val: c})
	}
	if rid := r.Q["rule_id"]; rid != "" {
		f = append(f, ports.Filter{Col: "rule_id", Op: ports.OpEq, Val: rid})
	}
	q := tq(tables.SuppressionRules, tenantID, sites, f...)
	q.SiteNullOK = true
	q.OrderBy, q.Limit = []ports.Order{{Col: "created_at", Desc: true}}, 500
	rows, err := a.Store.Find(ctx, tables.SuppressionRules, q)
	if err != nil {
		return nil, a.StoreErr(err, "suppressions")
	}
	want := r.Q["status"]
	items := []map[string]any{}
	for _, s := range rows {
		if s.Str("status") == "proposed" && want != "proposed" {
			continue
		}
		v := a.suppressionView(s)
		if want != "" && want != "proposed" && v["status"] != want {
			continue
		}
		items = append(items, v)
	}
	return map[string]any{"items": items}, nil
}

func (a *App) suppressionCmd(ctx context.Context, tenantID, action string, s ports.Row) {
	obj := map[string]any{"id": s.Str("id"), "tenant_id": tenantID, "site_id": s["site_id"], "camera_id": s.Str("camera_id"), "rule_id": s["rule_id"],
		"classes": strsOrEmpty(s["classes"]), "region": toAnySlice(s["region"]), "min_overlap": s.Float("min_overlap"), "exemplars": toAnySlice(s["exemplars"]),
		"embedding_model": s["embedding_model"], "similarity": s.Float("similarity"), "time_of_day": s["time_of_day"], "status": s.Str("status"),
		"expires_at": s["expires_at"], "max_idle_days": s["max_idle_days"], "created_at": s["created_at"], "accepted_at": s["accepted_at"]}
	payload := map[string]any{"schema_version": 1, "action": action, "tenant_id": tenantID, "camera_id": s.Str("camera_id"), "suppression_id": s.Str("id"), "suppression": obj,
		"at": a.Now().UTC().Format(time.RFC3339Nano)}
	if err := a.Publish(ctx, "wm.cmd.suppression."+tenantID, "sup:"+action+":"+s.Str("id")+":"+itoa(a.Now().UnixMilli()), payload); err != nil {
		a.Log.WarnContext(ctx, "suppression command publish failed", "tenant_id", tenantID, "err", err)
	}
	a.ConfigChanged(ctx, tenantID, s.Str("site_id"), s.Str("camera_id"), "suppression", s.Str("id"), 1, action)
}

// CreateSuppression stores a "not a threat here" suppression (rule:write; fire/smoke/panic refused).
func (a *App) CreateSuppression(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermRulesWrite)
	if err != nil {
		return nil, err
	}
	cam, err := a.cameraFor(ctx, r.Str("camera_id"), domain.PermRulesWrite)
	if err != nil || cam.Str("tenant_id") != tenantID {
		return nil, problem.Validation("camera_id", "unknown camera", problem.FieldError{Field: "camera_id", Message: "not found"})
	}
	if err := a.RequireWritable(ctx, tenantID, domain.PermRulesWrite); err != nil {
		return nil, err
	}
	ruleID, class := r.Str("rule_id"), strings.ToLower(r.Str("class"))
	if LifeSafetyRule(ruleID) || LifeSafetyRule(class) {
		return nil, problem.Validation("suppression.life_safety", "fire, smoke, panic and other life-safety detections can never be suppressed",
			problem.FieldError{Field: "rule_id", Message: "life-safety rule"})
	}
	if ruleID != "*" {
		if ok, err := a.ruleExists(ctx, ruleID); err != nil {
			return nil, err
		} else if !ok {
			return nil, problem.Validation("rule_id", "unknown rule "+ruleID)
		}
	}
	poly := toAnySlice(r.Body["region"])
	bbox, ok := polygonBBox(poly)
	if !ok {
		return nil, problem.Validation("region", "region must be a polygon of at least 3 normalised points", problem.FieldError{Field: "region", Message: "invalid polygon"})
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "site_id": cam.Str("site_id"), "camera_id": cam.Str("id"), "classes": []string{class},
		"region": []any{bbox[0], bbox[1], bbox[2], bbox[3]}, "region_polygon": poly, "status": "active", "source": "manual",
		"expires_at": a.Now().Add(time.Duration(r.Int("expires_days", 30)) * 24 * time.Hour).UTC(), "accepted_at": a.Now().UTC()}
	if ruleID != "*" {
		row["rule_id"] = ruleID
	}
	if al := r.Str("alert_id"); al != "" {
		alert, err := a.rowFor(ctx, tables.Alerts, al, domain.PermAlertsRead, "alert")
		if err != nil || alert.Str("tenant_id") != tenantID {
			return nil, problem.Validation("alert_id", "unknown alert")
		}
		if LifeSafetyRule(alert.Str("rule_id")) {
			return nil, problem.Validation("suppression.life_safety", "life-safety alerts can never be suppressed")
		}
		row["alert_id"], row["source"], row["source_event_id"] = alert.Str("id"), "alert_feedback", alert["event_id"]
	}
	optUser(row, "created_by", ctx)
	optUser(row, "accepted_by", ctx)
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.SuppressionRules, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "suppression")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: cam.Str("site_id"), Action: "suppression.create", ResourceType: "suppression_rules", ResourceID: row.Str("id"),
			Details: map[string]any{"camera_id": cam.Str("id"), "rule_id": ruleID, "class": class, "alert_id": row["alert_id"]}})
	})
	if err != nil {
		return nil, err
	}
	a.suppressionCmd(ctx, tenantID, "upsert", saved)
	if r.Bool("include_embedding", false) && saved.Str("alert_id") != "" {
		// ask the owning worker for an appearance exemplar; the proposal comes back with
		// feedback_id = suppression id and is merged into this row.
		a.requestExemplar(ctx, tenantID, saved)
	}
	return a.suppressionView(saved), nil
}

func (a *App) requestExemplar(ctx context.Context, tenantID string, s ports.Row) {
	payload := map[string]any{"schema_version": 1, "action": "propose", "feedback_id": s.Str("id"), "tenant_id": tenantID, "site_id": s["site_id"], "camera_id": s.Str("camera_id"),
		"event_id": s["source_event_id"], "rule_id": s["rule_id"], "objects": []any{}, "region": toAnySlice(s["region"]), "source": "web",
		"detected_at": a.Now().UTC().Format(time.RFC3339Nano)}
	if s["source_event_id"] != nil {
		if evs, err := a.Store.Find(ctx, tables.Events, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: s.Str("source_event_id")}}, Limit: 1}); err == nil && len(evs) == 1 {
			payload["snapshot_key"] = evs[0]["snapshot_key"]
			if t := evs[0].Time("started_at"); t != nil {
				payload["detected_at"] = t.UTC().Format(time.RFC3339Nano)
			}
			if objs, ok := evs[0]["objects"].([]any); ok {
				payload["objects"] = objs
			}
		}
	}
	if err := a.Publish(ctx, "wm.cmd.suppression."+tenantID, "sup:propose:"+s.Str("id"), payload); err != nil {
		a.Log.WarnContext(ctx, "suppression exemplar request failed", "tenant_id", tenantID, "err", err)
	}
}

// RevokeSuppression undoes a suppression (rule:write).
func (a *App) RevokeSuppression(ctx context.Context, r Req) error {
	s, err := a.rowFor(ctx, tables.SuppressionRules, r.ID, domain.PermRulesWrite, "suppression")
	if err != nil {
		return err
	}
	if s.Str("status") == "revoked" {
		return nil
	}
	set := ports.Row{"status": "revoked", "revoked_at": a.Now()}
	optUser(set, "revoked_by", ctx)
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Update(ctx, tables.SuppressionRules, ports.Query{TenantIDs: []string{s.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: s.Str("id")}}}, set)
		if err != nil {
			return a.StoreErr(err, "suppression")
		}
		if len(rows) == 1 {
			out = rows[0]
		}
		return a.Audit(ctx, AuditEntry{TenantID: s.Str("tenant_id"), SiteID: s.Str("site_id"), Action: "suppression.revoke", ResourceType: "suppression_rules", ResourceID: s.Str("id")})
	})
	if err != nil {
		return err
	}
	if out != nil {
		a.suppressionCmd(ctx, s.Str("tenant_id"), "revoke", out)
	}
	return nil
}

// SuppressionProposed applies wm.event.suppression_proposed.<tenant>: merges the
// exemplar into a suppression created from the web (feedback_id = suppression id)
// or stores a one-tap 'proposed' row from alert feedback.
func (a *App) SuppressionProposed(ctx context.Context, subjectTenant string, m map[string]any) error {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID, fb, camID := strOf(m["tenant_id"]), strOf(m["feedback_id"]), strOf(m["camera_id"])
	if tenantID != subjectTenant || !ids.Valid(tenantID) || !ids.Valid(fb) || !ids.Valid(camID) {
		return nil
	}
	ruleID := strOf(m["rule_id"])
	if LifeSafetyRule(ruleID) {
		return nil
	}
	region := toAnySlice(m["region"])
	if len(region) != 4 {
		return nil
	}
	ex, err := a.Store.Find(ctx, tables.SuppressionRules, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: fb}}, Limit: 1})
	if err != nil {
		return a.StoreErr(err, "suppression")
	}
	if len(ex) == 1 {
		set := ports.Row{"exemplars": toAnySlice(m["exemplars"])}
		if em := strOf(m["embedding_model"]); em != "" {
			set["embedding_model"] = em
		}
		rows, err := a.Store.Update(ctx, tables.SuppressionRules, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: fb}}}, set)
		if err != nil {
			return a.StoreErr(err, "suppression")
		}
		if len(rows) == 1 && rows[0].Str("status") == "active" {
			a.suppressionCmd(ctx, tenantID, "upsert", rows[0])
		}
		return nil
	}
	cams, err := a.Store.Find(ctx, tables.Cameras, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: camID}}, Limit: 1})
	if err != nil || len(cams) == 0 {
		return a.StoreErr(err, "camera")
	}
	exp := a.Now().Add(30 * 24 * time.Hour).UTC()
	if t, err := time.Parse(time.RFC3339Nano, strOf(m["suggested_expires_at"])); err == nil {
		exp = t.UTC()
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "site_id": cams[0].Str("site_id"), "camera_id": camID, "classes": strsOrEmpty(m["classes"]),
		"region": region, "region_polygon": bboxPolygon(region), "exemplars": toAnySlice(m["exemplars"]), "status": "proposed", "source": "alert_feedback",
		"source_feedback_id": fb, "expires_at": exp}
	if ruleID != "" {
		row["rule_id"] = ruleID
	}
	if e := strOf(m["event_id"]); ids.Valid(e) {
		row["source_event_id"] = e
	}
	if em := strOf(m["embedding_model"]); em != "" {
		row["embedding_model"] = em
	}
	if tod, ok := m["time_of_day"].(map[string]any); ok {
		row["time_of_day"] = tod
	}
	if rs := strOf(m["reason"]); rs != "" {
		row["reason"] = rs
	}
	_, _, err = a.Store.Insert(ctx, tables.SuppressionRules, row, ports.InsertOpts{OnConflict: []string{"tenant_id", "source_feedback_id"}, DoNothing: true})
	return a.StoreErr(err, "suppression proposal")
}

// SuppressionHits applies wm.event.suppression_hits.<tenant>: {hits: {suppression_id: {count, last_hit_at}}} or a list.
func (a *App) SuppressionHits(ctx context.Context, subjectTenant string, m map[string]any) error {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tenantID := strOf(m["tenant_id"])
	if tenantID != subjectTenant || !ids.Valid(tenantID) {
		return nil
	}
	type hit struct {
		n    int64
		last any
	}
	hits := map[string]hit{}
	switch h := m["hits"].(type) {
	case map[string]any:
		for id, v := range h {
			vm, _ := v.(map[string]any)
			if vm == nil {
				hits[id] = hit{int64(toF(v)), m["at"]}
				continue
			}
			hits[id] = hit{int64(toF(vm["count"])), vm["last_hit_at"]}
		}
	case []any:
		for _, v := range h {
			vm, _ := v.(map[string]any)
			if vm != nil {
				hits[strOf(vm["suppression_id"])] = hit{int64(toF(vm["count"])), vm["last_hit_at"]}
			}
		}
	}
	for id, h := range hits {
		if !ids.Valid(id) || h.n <= 0 {
			continue
		}
		rows, err := a.Store.Find(ctx, tables.SuppressionRules, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: strings.ToLower(id)}}, Limit: 1})
		if err != nil || len(rows) == 0 {
			continue
		}
		set := ports.Row{"hit_count": rows[0].Int("hit_count") + h.n, "last_hit_at": a.Now()}
		if s, ok := h.last.(string); ok {
			if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
				set["last_hit_at"] = t
			}
		}
		if _, err := a.Store.Update(ctx, tables.SuppressionRules, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: rows[0].Str("id")}}}, set); err != nil {
			return a.StoreErr(err, "suppression")
		}
	}
	return nil
}

// ---------------------------------------------------------------------------
// BL-04 snoozes

// ListSnoozes lists active snoozes with who set them (alert:read).
func (a *App) ListSnoozes(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermAlertsRead)
	if err != nil {
		return nil, err
	}
	f := []ports.Filter{{Col: "cancelled_at", Op: ports.OpIsNull}, {Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}
	if c, err := uuidParam("camera_id", r.Q["camera_id"]); err != nil {
		return nil, err
	} else if c != "" {
		f = append(f, ports.Filter{Col: "camera_id", Op: ports.OpEq, Val: c})
	}
	if rid := r.Q["rule_id"]; rid != "" {
		f = append(f, ports.Filter{Col: "rule_id", Op: ports.OpEq, Val: rid})
	}
	q := tq(tables.AlertSnoozes, tenantID, sites, f...)
	q.SiteNullOK = true
	q.OrderBy, q.Limit = []ports.Order{{Col: "expires_at"}}, 500
	rows, err := a.Store.Find(ctx, tables.AlertSnoozes, q)
	if err != nil {
		return nil, a.StoreErr(err, "snoozes")
	}
	names := a.profileNames(ctx, rows, "set_by")
	items := []map[string]any{}
	for _, s := range rows {
		var nm any
		if n := names[s.Str("set_by")]; n != "" {
			nm = n
		}
		items = append(items, map[string]any{"id": s.Str("id"), "tenant_id": s.Str("tenant_id"), "camera_id": s["camera_id"], "rule_id": s["rule_id"], "scope": s.Str("scope"),
			"set_by": s["set_by"], "set_by_name": nm, "channel": s.Str("channel"), "created_at": s["created_at"], "expires_at": s["expires_at"]})
	}
	return map[string]any{"items": items}, nil
}

func (a *App) profileNames(ctx context.Context, rows []ports.Row, col string) map[string]string {
	idsSet := map[string]bool{}
	for _, r := range rows {
		if u := r.Str(col); u != "" {
			idsSet[u] = true
		}
	}
	out := map[string]string{}
	if len(idsSet) == 0 {
		return out
	}
	list := make([]string, 0, len(idsSet))
	for k := range idsSet {
		list = append(list, k)
	}
	ps, err := a.Store.Find(ctx, tables.Profiles, ports.Query{Filters: []ports.Filter{{Col: "id", Op: ports.OpIn, Val: list}}, Limit: len(list)})
	if err != nil {
		return out
	}
	for _, p := range ps {
		out[p.Str("id")] = p.Str("display_name")
	}
	return out
}

// CreateSnooze is POST /snoozes: a camera, rule or camera+rule snooze set from
// the web or mobile app (the WhatsApp path goes through the action pipeline).
// It shares snoozeAction's rules: life-safety rules are never snoozed, 7 days
// at most, and a snooze without a camera (whole tenant/site for a rule) needs
// alert:manage. The caller needs alert:ack on the camera / alert's site.
func (a *App) CreateSnooze(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermAlertsAck)
	if err != nil {
		return nil, err
	}
	siteID := ""
	if c := r.Str("camera_id"); c != "" {
		cam, err := a.cameraFor(ctx, c, domain.PermAlertsAck)
		if err != nil || cam.Str("tenant_id") != tenantID {
			return nil, problem.NotFound("camera")
		}
		siteID = cam.Str("site_id")
	} else if al := r.Str("alert_id"); al != "" {
		row, err := a.rowFor(ctx, tables.Alerts, al, domain.PermAlertsAck, "alert")
		if err != nil || row.Str("tenant_id") != tenantID {
			return nil, problem.NotFound("alert")
		}
		siteID = row.Str("site_id")
	}
	if err := a.RequireWritable(ctx, tenantID, domain.PermAlertsAck); err != nil {
		return nil, err
	}
	params := map[string]any{"scope": orDefault(r.Str("scope"), "camera_rule"), "channel": orDefault(r.Str("channel"), "web")}
	if r.Has("minutes") {
		params["minutes"] = r.Body["minutes"]
	}
	if u := r.Str("until"); u != "" {
		params["until"] = u
	}
	req := &actionReq{TenantID: tenantID, Source: params["channel"].(string), Kind: "snooze", SiteID: siteID, CameraID: r.Str("camera_id"), AlertID: r.Str("alert_id"),
		RuleID: r.Str("rule_id"), Params: params, Reason: r.Str("reason")}
	out, err := a.snoozeAction(ctx, req)
	if err != nil {
		return nil, err
	}
	if out.status == "rejected" {
		return nil, problem.Validation(out.errCode, out.errMsg)
	}
	ids, _ := out.result["snooze_ids"].([]string)
	for _, id := range ids {
		if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "snooze.create", ResourceType: "alert_snoozes", ResourceID: id,
			Details: map[string]any{"scope": params["scope"], "channel": params["channel"], "until": out.result["until"]}}); err != nil {
			return nil, err
		}
	}
	if out.result["refused_rule_ids"] == nil {
		out.result["refused_rule_ids"] = []string{}
	}
	return out.result, nil
}

// CancelSnooze ends a snooze early (alert:ack).
func (a *App) CancelSnooze(ctx context.Context, r Req) error {
	s, err := a.rowFor(ctx, tables.AlertSnoozes, r.ID, domain.PermAlertsAck, "snooze")
	if err != nil {
		return err
	}
	if s["cancelled_at"] != nil {
		return nil
	}
	set := ports.Row{"cancelled_at": a.Now()}
	optUser(set, "cancelled_by", ctx)
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, err := a.Store.Update(ctx, tables.AlertSnoozes, ports.Query{TenantIDs: []string{s.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: s.Str("id")}}}, set); err != nil {
			return a.StoreErr(err, "snooze")
		}
		return a.Audit(ctx, AuditEntry{TenantID: s.Str("tenant_id"), SiteID: s.Str("site_id"), Action: "snooze.cancel", ResourceType: "alert_snoozes", ResourceID: s.Str("id")})
	})
}

// activeSnooze reports whether an active snooze covers (camera, rule). Life-safety rules are never snoozed.
func (a *App) activeSnooze(ctx context.Context, tenantID, cameraID, ruleID string) (bool, error) {
	if LifeSafetyRule(ruleID) {
		return false, nil
	}
	rows, err := a.Store.Find(ctx, tables.AlertSnoozes, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{
		{Col: "cancelled_at", Op: ports.OpIsNull}, {Col: "expires_at", Op: ports.OpGt, Val: a.Now()}}, Limit: 200})
	if err != nil {
		return false, err
	}
	for _, s := range rows {
		switch s.Str("scope") {
		case "camera":
			if s.Str("camera_id") == cameraID {
				return true, nil
			}
		case "rule":
			if s.Str("rule_id") == ruleID {
				return true, nil
			}
		case "camera_rule":
			if s.Str("camera_id") == cameraID && s.Str("rule_id") == ruleID {
				return true, nil
			}
		}
	}
	return false, nil
}
