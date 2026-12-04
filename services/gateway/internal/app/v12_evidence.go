package app

// Contract v1.2 evidence and privacy operations: BSA s.63 / insurer
// certificates for sealed packs (BL-08), monthly insurer / ROI certificates
// (BL-32), public hash verification, DPDP signage, register and privacy masks
// (BL-09) and the public privacy-request intake.

import (
	"context"
	"crypto/rand"
	"encoding/base32"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/pdf"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

func (a *App) verifyURL(sha string) string { return a.publicURL("/verify/" + sha) }

// ascii keeps PDF text in WinAnsi (the built-in PDF fonts cannot render Tamil;
// Tamil signage text is in the HTML/web view and the WhatsApp templates).
func ascii(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r < 0x2000 {
			b.WriteRune(r)
		}
	}
	return strings.TrimSpace(b.String())
}

// ---------------------------------------------------------------------------
// BL-08 court / insurer certificate

// RenderEvidenceCertificatePDF renders the BSA 2023 s.63(4) certificate (or the insurer variant).
func RenderEvidenceCertificatePDF(pack ports.Row, variant, signer, designation, narrative string, at time.Time) ([]byte, error) {
	title := "CERTIFICATE UNDER SECTION 63(4), BHARATIYA SAKSHYA ADHINIYAM, 2023"
	if variant == "insurer" {
		title = "CCTV EVIDENCE CERTIFICATE FOR INSURANCE CLAIM"
	}
	d := pdf.New(pdf.Meta{Title: title, Author: "WatchMAN", Subject: "Evidence pack " + pack.Str("id"), Keywords: "certificate " + pack.Str("id"), Created: at})
	l := pdf.NewLayout(d)
	l.Footer = footer("WatchMAN certificate for evidence pack " + pack.Str("id"))
	l.Heading(title, 13)
	l.Rule()
	l.KV([][2]string{
		{"Evidence pack", pack.Str("id")},
		{"Title", ascii(pack.Str("title"))},
		{"Case reference", orDefault(ascii(pack.Str("case_ref")), "-")},
		{"Sealed at", ist(pack.Time("sealed_at"))},
		{"Manifest SHA-256", pack.Str("manifest_sha256")},
		{"Report SHA-256", orDefault(pack.Str("pdf_sha256"), "-")},
	}, 120, 9)
	l.Gap(6)
	l.Para("I, "+ascii(signer)+", "+orDefault(ascii(designation), "authorised signatory")+", state that: (a) the electronic records listed in the evidence pack identified above "+
		"were produced by the WatchMAN video surveillance system from CCTV cameras regularly used to store and process information in the ordinary course of the activities of the premises; "+
		"(b) throughout the material period the computer system was operating properly, or any period in which it was not did not affect the electronic records or their accuracy; "+
		"(c) the records were sealed with the SHA-256 hashes printed in the pack manifest, and any copy can be verified by recomputing them; "+
		"(d) to the best of my knowledge and belief the particulars above are true.", 9, pdf.Regular)
	if narrative != "" {
		l.Gap(4)
		l.Heading("Summary of events", 11)
		l.Para(ascii(narrative), 8.5, pdf.Regular)
	}
	l.Gap(16)
	l.KV([][2]string{{"Signature", "______________________"}, {"Name", ascii(signer)}, {"Designation", orDefault(ascii(designation), "-")}, {"Date", ist(&at)}}, 120, 9.5)
	l.Para("Verify this certificate: compute the SHA-256 of this PDF and enter it at the WatchMAN public verification page.", 8, pdf.Regular)
	l.Finish()
	return d.Bytes()
}

// CreateEvidenceCertificate is POST /evidence-packs/{id}/certificate:
// renders the certificate, stores it write-once, places a legal hold.
func (a *App) CreateEvidenceCertificate(ctx context.Context, r Req) (map[string]any, error) {
	pack, err := a.rowFor(ctx, tables.EvidencePacks, r.ID, domain.PermEvidenceCreate, "evidence pack")
	if err != nil {
		return nil, err
	}
	if pack.Str("status") != "sealed" {
		return nil, problem.Conflict("evidence.not_sealed", "the evidence pack must be sealed first")
	}
	tenantID := pack.Str("tenant_id")
	if err := a.RequireWritable(ctx, tenantID, domain.PermEvidenceCreate); err != nil {
		return nil, err
	}
	variant, lang := r.Str("variant"), orDefault(r.Str("language"), "en")
	narrative := ""
	if a.AI != nil {
		if st, out, err := a.AI.EvidenceNarrative(ctx, map[string]any{"tenant_id": tenantID, "evidence_pack_id": pack.Str("id"), "variant": variant, "language": "en",
			"case_ref": pack.Str("case_ref"), "event_ids": strsOrEmpty(pack["event_ids"])}); err == nil && st == 200 {
			if s, ok := out["narrative"].(string); ok {
				narrative = s
			} else if m, ok := out["narrative"].(map[string]any); ok {
				narrative = strOf(m["en"])
			}
		}
	}
	now := a.Now().UTC()
	doc, err := RenderEvidenceCertificatePDF(pack, variant, r.Str("signer_name"), r.Str("signer_designation"), narrative, now)
	if err != nil {
		return nil, problem.Internal(err)
	}
	siteSeg := orDefault(pack.Str("site_id"), "00000000-0000-0000-0000-000000000000")
	key, sha, err := a.storeDocument(ctx, "evidence_certificate", "evidence", tenantID+"/"+siteSeg+"/certificates/"+pack.Str("id"), doc)
	if err != nil {
		return nil, err
	}
	certID := ids.NewV4()
	var holdID string
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		hold := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "scope": "records", "record_ids": append(strsOrEmpty(pack["clip_ids"]), pack.Str("id")),
			"reason": "Certificate " + variant + " issued for evidence pack", "case_ref": pack["case_ref"]}
		if s := pack.Str("site_id"); s != "" {
			hold["site_id"] = s
		}
		optUser(hold, "created_by", ctx)
		if h, _, err := a.Store.Insert(ctx, tables.LegalHolds, hold, ports.InsertOpts{}); err == nil {
			holdID = h.Str("id")
		} else if err != ports.ErrConstraint {
			return a.StoreErr(err, "legal hold")
		}
		row := ports.Row{"id": certID, "tenant_id": tenantID, "evidence_pack_id": pack.Str("id"), "variant": variant, "status": "ready", "language": lang,
			"signer_name": r.Str("signer_name"), "signer_designation": nilIfEmpty(r.Str("signer_designation")), "insurer_template": nilIfEmpty(r.Str("insurer_template")),
			"storage_key": key, "sha256": sha, "generated_at": now, "legal_hold_id": nilIfEmpty(holdID)}
		if s := pack.Str("site_id"); s != "" {
			row["site_id"] = s
		}
		optUser(row, "created_by", ctx)
		if _, _, err := a.Store.Insert(ctx, tables.EvidenceCertificates, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "certificate")
		}
		if _, err := a.Store.Update(ctx, tables.EvidencePacks, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: pack.Str("id")}}},
			ports.Row{"legal_hold": true}); err != nil {
			return a.StoreErr(err, "evidence pack")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: pack.Str("site_id"), Action: "evidence.certificate", ResourceType: "evidence_packs", ResourceID: pack.Str("id"),
			Details: map[string]any{"certificate_id": certID, "variant": variant, "sha256": sha, "legal_hold_id": holdID}})
	})
	if err != nil {
		return nil, err
	}
	signed, err := a.signObject(ctx, "evidence", key, pack.Str("site_id"), "evidence.certificate_download", "evidence_certificates", certID, nil)
	if err != nil {
		return nil, err
	}
	return map[string]any{"evidence_pack_id": pack.Str("id"), "certificate_id": certID, "variant": variant, "status": "ready", "pdf_url": signed["url"], "sha256": sha,
		"verify_url": a.verifyURL(sha), "legal_hold_id": nilIfEmpty(holdID), "generated_at": now}, nil
}

// ---------------------------------------------------------------------------
// BL-32 periodic certificates

func (a *App) certificateView(ctx context.Context, c ports.Row) map[string]any {
	m := c.Map("metrics")
	if m == nil {
		m = map[string]any{}
	}
	var u, v any
	if c.Str("storage_key") != "" {
		u, v = a.signKey(ctx, c.Str("tenant_id"), "exports", c.Str("storage_key")), a.verifyURL(c.Str("sha256"))
	}
	return map[string]any{"id": c.Str("id"), "tenant_id": c.Str("tenant_id"), "kind": c.Str("kind"), "period": c.Str("period"), "site_id": c["site_id"], "status": c.Str("status"),
		"pdf_url": u, "sha256": c["sha256"], "verify_url": v, "generated_at": c["generated_at"],
		"metrics": map[string]any{"uptime_pct": m["uptime_pct"], "armed_coverage_pct": m["armed_coverage_pct"], "alerts": int64(toF(m["alerts"])), "real_incidents": int64(toF(m["real_incidents"])),
			"p50_ack_seconds": m["p50_ack_seconds"], "false_alarm_rate": m["false_alarm_rate"]}}
}

// ListCertificates is GET /certificates.
func (a *App) ListCertificates(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermReportsRead)
	if err != nil {
		return nil, err
	}
	if _, err := uuidParam("site_id", r.Q["site_id"]); err != nil {
		return nil, err
	}
	q := tq(tables.PeriodicCertificates, tenantID, sites, optFilters(r, "kind", "site_id")...)
	q.SiteNullOK = true
	q.OrderBy, q.Limit = []ports.Order{{Col: "period", Desc: true}, {Col: "created_at", Desc: true}}, 200
	rows, err := a.Store.Find(ctx, tables.PeriodicCertificates, q)
	if err != nil {
		return nil, a.StoreErr(err, "certificates")
	}
	items := []map[string]any{}
	for _, c := range rows {
		items = append(items, a.certificateView(ctx, c))
	}
	return map[string]any{"items": items}, nil
}

// CreateCertificate is POST /certificates: computes the month's metrics from
// the analytics aggregates, renders the PDF and stores it (202; status ready
// once stored, failed on error).
func (a *App) CreateCertificate(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, err := a.ActiveTenant(ctx, r.Tenant, domain.PermReportsRead)
	if err != nil {
		return nil, err
	}
	period := r.Str("period")
	start, err := time.ParseInLocation("2006-01", period, IST)
	if err != nil {
		return nil, problem.Validation("period", "period must be YYYY-MM")
	}
	end := start.AddDate(0, 1, 0)
	if !start.Before(a.Now()) {
		return nil, problem.Validation("period", "the period must have started")
	}
	if end.After(a.Now()) {
		end = a.Now().In(IST)
	}
	var siteID string
	var siteName = "All sites"
	if s := r.Str("site_id"); s != "" {
		site, err := a.siteFor(ctx, s, domain.PermReportsRead)
		if err != nil || site.Str("tenant_id") != tenantID {
			return nil, problem.NotFound("site")
		}
		siteID, siteName = site.Str("id"), site.Str("name")
	}
	q := map[string]string{"from": start.UTC().Format(time.RFC3339), "to": end.UTC().Format(time.RFC3339), "bucket": "week"}
	if siteID != "" {
		q["site_id"] = siteID
	}
	sub := Req{Tenant: tenantID, Q: q}
	metrics := map[string]any{"alerts": int64(0), "real_incidents": int64(0)}
	status := "ready"
	var errMsg string
	if lg, err := a.BranchLeague(ctx, sub); err == nil {
		var alerts, real int64
		var ups []float64
		var p50s []float64
		var fa, n int64
		for _, s := range lg["sites"].([]map[string]any) {
			alerts += s["alerts"].(int64)
			real += s["real_incidents"].(int64)
			if u, ok := s["uptime_pct"].(float64); ok {
				ups = append(ups, u)
			}
			if p, ok := s["p50_ack_seconds"].(float64); ok {
				p50s = append(p50s, p)
			}
			if f, ok := s["false_alarm_rate"].(float64); ok {
				fa += int64(f * float64(s["alerts"].(int64)))
				n += s["alerts"].(int64)
			}
		}
		metrics = map[string]any{"uptime_pct": mean(ups), "armed_coverage_pct": nil, "alerts": alerts, "real_incidents": real, "p50_ack_seconds": percentile(p50s, 0.5), "false_alarm_rate": ratio(fa, n)}
	} else {
		status, errMsg = "failed", "metrics unavailable"
	}
	id := ids.NewV4()
	row := ports.Row{"id": id, "tenant_id": tenantID, "kind": r.Str("kind"), "period": period, "status": "generating", "metrics": metrics}
	if siteID != "" {
		row["site_id"] = siteID
	}
	optUser(row, "created_by", ctx)
	if _, _, err := a.Store.Insert(ctx, tables.PeriodicCertificates, row, ports.InsertOpts{}); err != nil {
		return nil, a.StoreErr(err, "certificate")
	}
	set := ports.Row{"status": status}
	if status == "ready" {
		now := a.Now().UTC()
		d := pdf.New(pdf.Meta{Title: "WatchMAN monthly certificate " + period, Author: "WatchMAN", Subject: r.Str("kind"), Created: now})
		l := pdf.NewLayout(d)
		l.Footer = footer("WatchMAN certificate " + id)
		l.Heading(map[string]string{"monthly_insurer": "MONTHLY SECURITY MONITORING CERTIFICATE", "roi": "MONTHLY SECURITY VALUE REPORT"}[r.Str("kind")], 14)
		l.Rule()
		f := func(v any, suffix string) string {
			if v == nil {
				return "-"
			}
			return fmt.Sprint(v) + suffix
		}
		l.KV([][2]string{{"Period", period}, {"Sites", ascii(siteName)}, {"Camera uptime", f(metrics["uptime_pct"], " %")}, {"Alerts", f(metrics["alerts"], "")},
			{"Real incidents", f(metrics["real_incidents"], "")}, {"Median acknowledgement", f(metrics["p50_ack_seconds"], " s")}, {"False-alarm rate", f(metrics["false_alarm_rate"], "")}}, 150, 10)
		l.Para("Figures are computed from the WatchMAN alert and camera-health records of the period (Asia/Kolkata). Verify this PDF by its SHA-256 at the public verification page.", 8, pdf.Regular)
		l.Finish()
		doc, err := d.Bytes()
		if err == nil {
			var key, sha string
			key, sha, err = a.storeDocument(ctx, "periodic_certificate", "exports", tenantID+"/reports/certificates/"+period, doc)
			if err == nil {
				set["storage_key"], set["sha256"], set["generated_at"] = key, sha, now
			}
		}
		if err != nil {
			set["status"], errMsg = "failed", "document generation failed"
		}
	}
	if errMsg != "" {
		set["error"] = errMsg
	}
	rows, err := a.Store.Update(ctx, tables.PeriodicCertificates, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: id}}}, set)
	if err != nil || len(rows) == 0 {
		return nil, a.StoreErr(err, "certificate")
	}
	if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "certificate.create", ResourceType: "periodic_certificates", ResourceID: id,
		Details: map[string]any{"kind": r.Str("kind"), "period": period, "status": set["status"]}}); err != nil {
		return nil, err
	}
	return a.certificateView(ctx, rows[0]), nil
}

// ---------------------------------------------------------------------------
// public verification

var sha256Re = regexp.MustCompile(`^[0-9a-f]{64}$`)

func maskName(s string) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) <= 2 {
		return "***"
	}
	return string(r[:2]) + strings.Repeat("*", min(len(r)-2, 6))
}

// PublicVerify is GET /public/verify/{sha256} (rate limited by the caller).
// Only reveals whether the hash is a sealed WatchMAN document and when it
// was sealed; the issuer name is masked.
func (a *App) PublicVerify(ctx context.Context, sha string) (map[string]any, error) {
	sha = strings.ToLower(strings.TrimSpace(sha))
	if !sha256Re.MatchString(sha) {
		return nil, problem.Validation("sha256", "sha256 must be 64 hex characters")
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	out := map[string]any{"sha256": sha, "match": false, "kind": nil, "evidence_pack_id": nil, "sealed_at": nil, "issuer_masked": nil, "checked_at": a.Now().UTC(),
		"custody": []map[string]any{}}
	issuer := func(tenantID string) any {
		rows, err := a.Store.Find(ctx, tables.Tenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}, Limit: 1})
		if err != nil || len(rows) == 0 {
			return nil
		}
		return maskName(rows[0].Str("name"))
	}
	for _, col := range []string{"pdf_sha256", "manifest_sha256"} {
		rows, err := a.Store.Find(ctx, tables.EvidencePacks, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: col, Op: ports.OpEq, Val: sha}, {Col: "status", Op: ports.OpEq, Val: "sealed"}}, Limit: 1})
		if err != nil {
			return nil, a.StoreErr(err, "evidence")
		}
		if len(rows) == 1 {
			out["match"], out["kind"], out["evidence_pack_id"], out["sealed_at"], out["issuer_masked"] = true, "evidence_file", rows[0].Str("id"), rows[0]["sealed_at"], issuer(rows[0].Str("tenant_id"))
			out["custody"] = a.custodyTrail(ctx, rows[0].Str("tenant_id"), rows[0].Str("id"))
			return out, nil
		}
	}
	rows, err := a.Store.Find(ctx, tables.Clips, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "sha256", Op: ports.OpEq, Val: sha}, {Col: "legal_hold", Op: ports.OpEq, Val: true}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "clips")
	}
	if len(rows) == 1 {
		out["match"], out["kind"], out["sealed_at"], out["issuer_masked"] = true, "evidence_file", rows[0]["ready_at"], issuer(rows[0].Str("tenant_id"))
		out["custody"] = a.custodyTrail(ctx, rows[0].Str("tenant_id"), rows[0].Str("id"))
		return out, nil
	}
	certs, err := a.Store.Find(ctx, tables.EvidenceCertificates, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "sha256", Op: ports.OpEq, Val: sha}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "certificates")
	}
	if len(certs) == 1 {
		out["match"], out["kind"], out["evidence_pack_id"], out["sealed_at"], out["issuer_masked"] = true, "certificate", certs[0].Str("evidence_pack_id"), certs[0]["generated_at"], issuer(certs[0].Str("tenant_id"))
		out["custody"] = a.custodyTrail(ctx, certs[0].Str("tenant_id"), certs[0].Str("evidence_pack_id"), certs[0].Str("id"))
		return out, nil
	}
	pcs, err := a.Store.Find(ctx, tables.PeriodicCertificates, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "sha256", Op: ports.OpEq, Val: sha}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "certificates")
	}
	if len(pcs) == 1 {
		out["match"], out["kind"], out["sealed_at"], out["issuer_masked"] = true, "report", pcs[0]["generated_at"], issuer(pcs[0].Str("tenant_id"))
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// BL-09 DPDP privacy kit

func newIntakeCode() string {
	b := make([]byte, 10)
	_, _ = rand.Read(b)
	return strings.ToLower(base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(b))
}

// CreatePrivacySignage is POST /privacy/signage: DPDP notice PDF + intake QR code.
func (a *App) CreatePrivacySignage(ctx context.Context, r Req) (map[string]any, error) {
	site, err := a.siteFor(ctx, r.Str("site_id"), domain.PermRetentionRead)
	if err != nil {
		return nil, err
	}
	tenantID := site.Str("tenant_id")
	if r.Tenant != "" && !strings.EqualFold(r.Tenant, tenantID) {
		return nil, problem.NotFound("site")
	}
	ret, _, err := a.retentionView(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	trows, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}, Limit: 1})
	if err != nil || len(trows) == 0 {
		return nil, a.StoreErr(err, "tenant")
	}
	code := newIntakeCode()
	qr := a.publicURL("/privacy-request/" + code)
	grievance := map[string]any{"name": nilIfEmpty(r.Str("grievance_name")), "phone": nilIfEmpty(r.Str("grievance_phone")), "email": nilIfEmpty(r.Str("grievance_email"))}
	now := a.Now().UTC()
	d := pdf.New(pdf.Meta{Title: "CCTV notice " + ascii(site.Str("name")), Author: "WatchMAN", Subject: "DPDP Act 2023 CCTV notice", Created: now})
	l := pdf.NewLayout(d)
	size := 1.0
	if r.Str("size") == "A3" {
		size = 1.4
	}
	l.Heading("CCTV IN OPERATION", 24*size)
	l.Rule()
	l.Para("This area is monitored by CCTV for the safety of people and property. Operated by "+ascii(trows[0].Str("legal_name")+" "+trows[0].Str("name"))+" at "+ascii(site.Str("name"))+".", 11*size, pdf.Regular)
	l.KV([][2]string{
		{"Purpose", "Security, theft and fire prevention, safety of staff and visitors"},
		{"Retention", fmt.Sprintf("Recordings are kept for %v days unless needed as evidence", ret["retention_days"])},
		{"Your rights", "Access, correction, erasure and grievance under the Digital Personal Data Protection Act, 2023"},
		{"Grievance officer", orDefault(ascii(r.Str("grievance_name")), "Site manager")},
		{"Contact", orDefault(r.Str("grievance_phone"), r.Str("grievance_email"))},
		{"Make a request", qr},
	}, 110, 9.5*size)
	l.Para("Tamil text of this notice is shown at the link above.", 8, pdf.Regular)
	l.Finish()
	doc, err := d.Bytes()
	if err != nil {
		return nil, problem.Internal(err)
	}
	key, sha, err := a.storeDocument(ctx, "privacy_signage", "exports", tenantID+"/reports/privacy/"+site.Str("id"), doc)
	if err != nil {
		return nil, err
	}
	langs := r.Strs("languages")
	if len(langs) == 0 {
		langs = []string{"ta", "en"}
	}
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "site_id": site.Str("id"), "code": code, "size": r.Str("size"), "languages": langs, "grievance": grievance, "storage_key": key, "sha256": sha}
	optUser(row, "created_by", ctx)
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, _, err := a.Store.Insert(ctx, tables.PrivacyIntakeCodes, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "intake code")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: site.Str("id"), Action: "privacy.signage", ResourceType: "privacy_intake_codes", ResourceID: row.Str("id"), Details: map[string]any{"size": r.Str("size")}})
	})
	if err != nil {
		return nil, err
	}
	u := a.signKey(ctx, tenantID, "exports", key)
	if u == nil {
		u = ""
	}
	return map[string]any{"site_id": site.Str("id"), "size": r.Str("size"), "pdf_url": u, "qr_url": qr, "intake_code": code, "generated_at": now}, nil
}

// PrivacyRegister is GET /privacy/register (per-camera DPDP register).
func (a *App) PrivacyRegister(ctx context.Context, r Req) (map[string]any, error) {
	tenantID, sites, err := a.tenantScope(ctx, r.Tenant, domain.PermRetentionRead)
	if err != nil {
		return nil, err
	}
	if s := r.Q["site_id"]; s != "" {
		if _, err := uuidParam("site_id", s); err != nil {
			return nil, err
		}
		sites = []string{strings.ToLower(s)}
	}
	cams, err := a.cameraNames(ctx, tenantID, sites)
	if err != nil {
		return nil, err
	}
	names, err := a.siteNames(ctx, tenantID, sites)
	if err != nil {
		return nil, err
	}
	ret, _, err := a.retentionView(ctx, tenantID)
	if err != nil {
		return nil, err
	}
	privRows, err := a.Store.Find(ctx, tables.CameraPrivacy, ports.Query{TenantIDs: []string{tenantID}, Limit: 10000})
	if err != nil {
		return nil, a.StoreErr(err, "camera privacy")
	}
	priv := map[string]ports.Row{}
	for _, p := range privRows {
		priv[p.Str("camera_id")] = p
	}
	sign, err := a.Store.Find(ctx, tables.PrivacyIntakeCodes, ports.Query{TenantIDs: []string{tenantID}, OrderBy: []ports.Order{{Col: "created_at", Desc: true}}, Limit: 1000})
	if err != nil {
		return nil, a.StoreErr(err, "intake codes")
	}
	signAt := map[string]any{}
	for _, s := range sign {
		if _, ok := signAt[s.Str("site_id")]; !ok {
			signAt[s.Str("site_id")] = s["created_at"]
		}
	}
	items := []map[string]any{}
	for _, id := range sortedKeys(boolSet(mapKeysRow(cams))) {
		c := cams[id]
		if c["deleted_at"] != nil {
			continue
		}
		p := priv[id]
		purpose := any(i18n("Security and safety", "பாதுகாப்பு"))
		basis, masks, blur, audio := "legitimate_use_security", int64(0), false, false
		if p != nil {
			if m := p.Map("purpose"); len(m) > 0 {
				purpose = m
			}
			basis = orDefault(p.Str("lawful_basis"), basis)
			masks, blur, audio = int64(len(toAnySlice(p["masks"]))), p.Bool("face_blur_exports"), p.Bool("audio")
		}
		items = append(items, map[string]any{"camera_id": id, "camera_name": c.Str("name"), "site_id": c.Str("site_id"), "site_name": names[c.Str("site_id")], "purpose": purpose,
			"lawful_basis": basis, "retention_days": ret["retention_days"], "masks": masks, "face_blur_exports": blur, "audio": audio, "signage_at": signAt[c.Str("site_id")]})
	}
	return map[string]any{"items": items}, nil
}

func mapKeysRow(m map[string]ports.Row) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func privacyMaskView(camID string, p ports.Row) ports.Row {
	out := ports.Row{"camera_id": camID, "version": int64(0), "face_blur_exports": false, "masks": []any{}, "updated_at": nil}
	if p != nil {
		out["version"], out["face_blur_exports"], out["masks"], out["updated_at"] = p.Int("version"), p.Bool("face_blur_exports"), orEmptyList(p["masks"]), p["updated_at"]
	}
	return out
}

// GetPrivacyMasks is GET /cameras/{id}/privacy-masks.
func (a *App) GetPrivacyMasks(ctx context.Context, r Req) (ports.Row, error) {
	cam, err := a.cameraFor(ctx, r.ID, domain.PermZonesRead)
	if err != nil {
		return nil, err
	}
	rows, err := a.Store.Find(ctx, tables.CameraPrivacy, ports.Query{TenantIDs: []string{cam.Str("tenant_id")}, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: cam.Str("id")}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "privacy masks")
	}
	var p ports.Row
	if len(rows) == 1 {
		p = rows[0]
	}
	return privacyMaskView(cam.Str("id"), p), nil
}

// PutPrivacyMasks is PUT /cameras/{id}/privacy-masks (versioned, If-Match → 412).
func (a *App) PutPrivacyMasks(ctx context.Context, r Req) (ports.Row, error) {
	cam, err := a.cameraFor(ctx, r.ID, domain.PermZonesWrite)
	if err != nil {
		return nil, err
	}
	tenantID := cam.Str("tenant_id")
	if err := a.RequireWritable(ctx, tenantID, domain.PermZonesWrite); err != nil {
		return nil, err
	}
	want, check, err := ifMatchVersion(r.IfMatch)
	if err != nil {
		return nil, err
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if err := a.Store.Lock(ctx, "privacy_masks:"+cam.Str("id")); err != nil {
			return a.StoreErr(err, "privacy masks")
		}
		rows, err := a.Store.Find(ctx, tables.CameraPrivacy, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "camera_id", Op: ports.OpEq, Val: cam.Str("id")}}, Limit: 1})
		if err != nil {
			return a.StoreErr(err, "privacy masks")
		}
		var ver int64
		if len(rows) == 1 {
			ver = rows[0].Int("version")
		}
		if check && ver != want {
			return errVersion
		}
		row := ports.Row{"camera_id": cam.Str("id"), "tenant_id": tenantID, "site_id": cam.Str("site_id"), "masks": r.Body["masks"], "face_blur_exports": r.Bool("face_blur_exports", len(rows) == 1 && rows[0].Bool("face_blur_exports")),
			"version": ver + 1}
		optUser(row, "updated_by", ctx)
		saved, _, err := a.Store.Insert(ctx, tables.CameraPrivacy, row, ports.InsertOpts{OnConflict: []string{"camera_id"}, Update: []string{"masks", "face_blur_exports", "version", "updated_by"}})
		if err != nil {
			return a.StoreErr(err, "privacy masks")
		}
		out = saved
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: cam.Str("site_id"), Action: "camera.privacy_masks", ResourceType: "cameras", ResourceID: cam.Str("id"),
			Details: map[string]any{"masks": len(toAnySlice(r.Body["masks"])), "version": ver + 1}})
	})
	if err != nil {
		return nil, err
	}
	a.ConfigChanged(ctx, tenantID, cam.Str("site_id"), cam.Str("id"), "camera", cam.Str("id"), out.Int("version"), "update")
	return privacyMaskView(cam.Str("id"), out), nil
}

// PublicPrivacyRequest is POST /public/privacy-requests (signage QR intake;
// rate limited by the caller). The intake code decides the tenant: nothing
// in the body can choose it.
func (a *App) PublicPrivacyRequest(ctx context.Context, r Req) (map[string]any, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	codes, err := a.Store.Find(ctx, tables.PrivacyIntakeCodes, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "code", Op: ports.OpEq, Val: strings.ToLower(r.Str("code"))},
		{Col: "revoked_at", Op: ports.OpIsNull}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "intake code")
	}
	if len(codes) == 0 {
		return nil, problem.NotFound("privacy notice")
	}
	c := codes[0]
	tenantID := c.Str("tenant_id")
	declared := r.Str("subject_type")
	subject := "contact"
	if declared == "visitor" {
		subject = "visitor"
	}
	desc := fmt.Sprintf("[%s via CCTV notice at site %s] %s", r.Str("subject_type"), c.Str("site_id"), r.Str("details"))
	if t := r.Str("occurred_at"); t != "" {
		desc += " (occurred at " + t + ")"
	}
	if r.Str("email") != "" {
		desc += " Contact email: " + r.Str("email")
	}
	due := a.Now().Add(30 * 24 * time.Hour)
	row := ports.Row{"id": ids.NewV4(), "tenant_id": tenantID, "status": "received", "due_at": due, "request_type": r.Str("request_type"), "subject_type": subject,
		"subject_name": r.Str("name"), "description": firstN(desc, 4000), "received_via": "web", "declared_subject_type": declared}
	if p := r.Str("phone"); p != "" {
		row["subject_phone_e164"] = p
	}
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		if _, _, err := a.Store.Insert(ctx, tables.DataRequests, row, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "data request")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: c.Str("site_id"), Action: "data_request.public_intake", ResourceType: "data_requests", ResourceID: row.Str("id"),
			Details: map[string]any{"type": r.Str("request_type"), "ip": MaskIP(r.IP)}})
	})
	if err != nil {
		return nil, err
	}
	return map[string]any{"reference": "DR-" + strings.ToUpper(row.Str("id")[:8]), "status": "received", "due_at": due.UTC()}, nil
}
