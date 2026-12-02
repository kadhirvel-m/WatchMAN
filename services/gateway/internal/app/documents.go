package app

// Generated PDF documents: GST tax invoices, evidence-pack reports and DPDP
// erasure certificates. Each document is rendered deterministically from its
// source record, self-checked, stored under a content-addressed key in the
// tenant's bucket prefix, its sha256 recorded on the record, and served via a
// short-lived signed URL. Repeated requests reuse the stored file (idempotent).

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/pdf"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// SACSaaS is the default SAC for WatchMAN services (information technology
// software services); invoice lines may carry their own code.
const SACSaaS = "998314"

// documentResult is the JSON returned by the download endpoints.
func documentResult(signed map[string]any, sha, filename string, cached bool) map[string]any {
	signed["sha256"] = sha
	signed["filename"] = filename
	signed["content_type"] = "application/pdf"
	signed["cached"] = cached
	return signed
}

// storeDocument self-checks and uploads a generated PDF under
// <prefix>/<sha256[:16]>.pdf. An existing object with that key has the same
// content, so ports.ErrObjectExists counts as success.
func (a *App) storeDocument(ctx context.Context, kind, bucket, prefix string, data []byte) (string, string, error) {
	if a.Uploader == nil {
		return "", "", problem.Unavailable("document storage is not configured", nil)
	}
	if _, err := pdf.Inspect(data); err != nil {
		a.Metrics.Documents.WithLabelValues(kind, "error").Inc()
		return "", "", problem.Internal(fmt.Errorf("generated %s failed self-check: %w", kind, err))
	}
	sum := sha256.Sum256(data)
	sha := hex.EncodeToString(sum[:])
	key := prefix + "/" + sha[:16] + ".pdf"
	if err := validStorageKey(key); err != nil {
		return "", "", problem.Internal(err)
	}
	if err := a.Uploader.Upload(ctx, bucket, key, "application/pdf", data); err != nil && !errors.Is(err, ports.ErrObjectExists) {
		a.Metrics.Documents.WithLabelValues(kind, "error").Inc()
		return "", "", problem.Unavailable("document storage unavailable", err)
	}
	a.Metrics.Documents.WithLabelValues(kind, "generated").Inc()
	return key, sha, nil
}

// ---------------------------------------------------------------------------
// formatting helpers

// FormatINR formats paise as Indian-grouped rupees, e.g. 123456789 → "12,34,567.89".
func FormatINR(paise int64) string {
	neg := paise < 0
	if neg {
		paise = -paise
	}
	r, p := paise/100, paise%100
	s := strconv.FormatInt(r, 10)
	if len(s) > 3 {
		head, tail := s[:len(s)-3], s[len(s)-3:]
		var parts []string
		for len(head) > 2 {
			parts = append([]string{head[len(head)-2:]}, parts...)
			head = head[:len(head)-2]
		}
		if head != "" {
			parts = append([]string{head}, parts...)
		}
		s = strings.Join(parts, ",") + "," + tail
	}
	out := fmt.Sprintf("%s.%02d", s, p)
	if neg {
		out = "-" + out
	}
	return out
}

var (
	ones = []string{"", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen",
		"Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"}
	tens = []string{"", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"}
)

func words99(n int64) string {
	if n < 20 {
		return ones[n]
	}
	if n%10 == 0 {
		return tens[n/10]
	}
	return tens[n/10] + " " + ones[n%10]
}

func words999(n int64) string {
	switch {
	case n == 0:
		return ""
	case n < 100:
		return words99(n)
	case n%100 == 0:
		return ones[n/100] + " Hundred"
	default:
		return ones[n/100] + " Hundred " + words99(n%100)
	}
}

// integerWords spells n in the Indian numbering system (crore, lakh, thousand).
func integerWords(n int64) string {
	if n == 0 {
		return "Zero"
	}
	var parts []string
	if c := n / 10000000; c > 0 {
		parts = append(parts, integerWords(c)+" Crore")
		n %= 10000000
	}
	if l := n / 100000; l > 0 {
		parts = append(parts, words99(l)+" Lakh")
		n %= 100000
	}
	if t := n / 1000; t > 0 {
		parts = append(parts, words99(t)+" Thousand")
		n %= 1000
	}
	if n > 0 {
		parts = append(parts, words999(n))
	}
	return strings.Join(parts, " ")
}

// AmountInWords spells an amount in paise for a tax invoice, e.g.
// 2124000 → "Rupees Twenty One Thousand Two Hundred Forty Only".
func AmountInWords(paise int64) string {
	if paise < 0 {
		return "Minus " + AmountInWords(-paise)
	}
	r, p := paise/100, paise%100
	s := "Rupees " + integerWords(r)
	if p > 0 {
		s += " and " + words99(p) + " Paise"
	}
	return s + " Only"
}

// gstStates maps GST state codes to state / UT names (place of supply).
var gstStates = map[string]string{
	"01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
	"07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland",
	"14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
	"21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "26": "Dadra and Nagar Haveli and Daman and Diu",
	"27": "Maharashtra", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
	"35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
}

func stateLabel(code string) string {
	if n, ok := gstStates[code]; ok {
		return n + " (" + code + ")"
	}
	return code
}

func ist(t *time.Time) string {
	if t == nil || t.IsZero() {
		return "-"
	}
	return t.In(alerttext.IST).Format("02 Jan 2006 15:04 IST")
}

func dateOnly(s string) string {
	if len(s) >= 10 {
		if t, err := time.Parse("2006-01-02", s[:10]); err == nil {
			return t.Format("02 Jan 2006")
		}
	}
	if s == "" {
		return "-"
	}
	return s
}

func addressLines(m map[string]any) string {
	var parts []string
	for _, k := range []string{"line1", "line2", "city", "district", "state", "pincode", "postal_code"} {
		if v, ok := m[k].(string); ok && strings.TrimSpace(v) != "" {
			parts = append(parts, strings.TrimSpace(v))
		}
	}
	return strings.Join(parts, ", ")
}

func footer(label string) func(d *pdf.Doc, page, total int) {
	return func(d *pdf.Doc, page, total int) {
		d.Line(40, pdf.PageHeight-44, pdf.PageWidth-40, pdf.PageHeight-44, 0.4)
		d.Text(40, pdf.PageHeight-32, 7.5, pdf.Regular, label)
		d.TextRight(pdf.PageWidth-40, pdf.PageHeight-32, 7.5, pdf.Regular, fmt.Sprintf("Page %d of %d", page, total))
	}
}

// ---------------------------------------------------------------------------
// GST tax invoice

func (a *App) billingSettings(ctx context.Context) ports.Row {
	rows, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.BillingSettings, ports.Query{AllTenants: true, Limit: 1})
	if err != nil || len(rows) == 0 {
		return ports.Row{"supplier_legal_name": "WatchMAN", "supplier_state_code": a.Cfg.SupplierStateCode, "supplier_gstin": a.Cfg.SupplierGSTIN}
	}
	return rows[0]
}

// RenderInvoicePDF renders a GST tax invoice (rule 46 CGST Rules fields:
// supplier/recipient GSTIN, number, date, place of supply, SAC, taxable value,
// CGST/SGST or IGST, total, amount in words, reverse charge).
func RenderInvoicePDF(inv ports.Row, lines []ports.Row, supplier ports.Row) ([]byte, error) {
	created := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if t, err := time.Parse("2006-01-02", firstN(inv.Str("issue_date"), 10)); err == nil {
		created = t
	}
	number := orDefault(inv.Str("number"), "DRAFT")
	d := pdf.New(pdf.Meta{Title: "Tax Invoice " + number, Author: orDefault(supplier.Str("supplier_legal_name"), "WatchMAN"),
		Subject: "GST tax invoice for " + inv.Str("customer_legal_name"), Keywords: "invoice " + number + " " + inv.Str("id"), Created: created})
	l := pdf.NewLayout(d)
	l.Footer = footer("WatchMAN · " + number + " · This is a computer-generated invoice and does not require a signature.")
	d.Text(l.Left, l.Y+16, 18, pdf.Bold, "TAX INVOICE")
	d.TextRight(l.Right, l.Y+10, 9, pdf.Regular, "Original for Recipient")
	l.Gap(28)
	l.Rule()
	supState := orDefault(inv.Str("supplier_state_code"), supplier.Str("supplier_state_code"))
	supGSTIN := orDefault(inv.Str("supplier_gstin"), supplier.Str("supplier_gstin"))
	l.KV([][2]string{
		{"Supplier", orDefault(supplier.Str("supplier_legal_name"), "WatchMAN")},
		{"Address", orDefault(addressLines(supplier.Map("supplier_address")), "-")},
		{"GSTIN", orDefault(supGSTIN, "-")},
		{"State", stateLabel(supState)},
	}, 110, 9.5)
	l.Gap(4)
	l.Rule()
	pos := inv.Str("place_of_supply")
	l.KV([][2]string{
		{"Invoice number", number},
		{"Invoice date", dateOnly(inv.Str("issue_date"))},
		{"Due date", dateOnly(inv.Str("due_date"))},
		{"Billing period", strings.TrimSpace(dateOnly(inv.Str("period_start")) + " to " + dateOnly(inv.Str("period_end")))},
		{"Place of supply", stateLabel(pos)},
		{"Reverse charge", map[bool]string{true: "Yes", false: "No"}[inv.Bool("reverse_charge")]},
	}, 110, 9.5)
	l.Gap(4)
	l.Rule()
	l.KV([][2]string{
		{"Bill to", orDefault(inv.Str("customer_legal_name"), "-")},
		{"Address", orDefault(addressLines(inv.Map("billing_address")), "-")},
		{"GSTIN", orDefault(inv.Str("customer_gstin"), "Unregistered")},
	}, 110, 9.5)
	l.Gap(8)
	rows := make([][]string, 0, len(lines))
	for i, ln := range lines {
		amt := ln.Int("amount_paise")
		if amt == 0 {
			amt = int64(ln.Float("quantity")*float64(ln.Int("unit_price_paise")) + 0.5)
		}
		rows = append(rows, []string{strconv.Itoa(i + 1), ln.Str("description"), orDefault(ln.Str("sac_code"), SACSaaS),
			strconv.FormatFloat(ln.Float("quantity"), 'f', -1, 64), FormatINR(ln.Int("unit_price_paise")), FormatINR(ln.Int("discount_paise")),
			FormatINR(amt - ln.Int("discount_paise"))})
	}
	l.Table([]pdf.Column{
		{Title: "#", Width: 0.05}, {Title: "Description", Width: 0.37}, {Title: "SAC", Width: 0.09}, {Title: "Qty", Width: 0.07, Align: pdf.AlignRight},
		{Title: "Rate (Rs.)", Width: 0.14, Align: pdf.AlignRight}, {Title: "Discount", Width: 0.12, Align: pdf.AlignRight}, {Title: "Taxable (Rs.)", Width: 0.16, Align: pdf.AlignRight},
	}, rows, 8.5)
	rate := float64(inv.Int("gst_rate_bps")) / 100
	if rate == 0 {
		rate = float64(domain.GSTRateBps) / 100
	}
	totals := [][]string{{"Subtotal", FormatINR(inv.Int("subtotal_paise"))}, {"Discount", FormatINR(inv.Int("discount_paise"))}, {"Taxable value", FormatINR(inv.Int("taxable_paise"))}}
	switch {
	case inv.Bool("reverse_charge"):
		totals = append(totals, []string{"GST payable by recipient (reverse charge)", "0.00"})
	case inv.Int("igst_paise") > 0 || (pos != "" && pos != supState):
		totals = append(totals, []string{fmt.Sprintf("IGST @ %g%%", rate), FormatINR(inv.Int("igst_paise"))})
	default:
		totals = append(totals, []string{fmt.Sprintf("CGST @ %g%%", rate/2), FormatINR(inv.Int("cgst_paise"))},
			[]string{fmt.Sprintf("SGST @ %g%%", rate/2), FormatINR(inv.Int("sgst_paise"))})
	}
	totals = append(totals, []string{"Invoice total (Rs.)", FormatINR(inv.Int("total_paise"))})
	l.Table([]pdf.Column{{Title: "Summary", Width: 0.7}, {Title: "Amount (Rs.)", Width: 0.3, Align: pdf.AlignRight}}, totals, 9)
	l.KV([][2]string{{"Amount in words", AmountInWords(inv.Int("total_paise"))}}, 110, 9.5)
	if n := inv.Str("notes"); n != "" {
		l.Gap(4)
		l.KV([][2]string{{"Notes", n}}, 110, 9)
	}
	if irn := inv.Str("irn"); irn != "" {
		l.KV([][2]string{{"IRN", irn}}, 110, 9)
	}
	l.Gap(10)
	l.Para("Declaration: we declare that this invoice shows the actual price of the services described and that all particulars are true and correct.", 8.5, pdf.Regular)
	l.Para("Invoice id: "+inv.Str("id"), 7.5, pdf.Mono)
	l.Finish()
	return d.Bytes()
}

func firstN(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func (a *App) loadInvoice(ctx context.Context, id string) (ports.Row, error) {
	n, err := ids.Normalize(id)
	if err != nil {
		return nil, problem.NotFound("invoice")
	}
	q, err := a.ScopeQuery(ctx, domain.PermBillingRead, "")
	if err != nil {
		return nil, err
	}
	q.Filters, q.Limit = []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}, 1
	rows, err := a.Store.Find(ctx, tables.Invoices, q)
	if err != nil {
		return nil, a.StoreErr(err, "invoice")
	}
	if len(rows) == 0 {
		return nil, problem.NotFound("invoice")
	}
	return rows[0], nil
}

// InvoicePDF returns a signed URL for the invoice's GST PDF, rendering and
// storing it on first use (GET /invoices/{id}/pdf; billing:read, audited).
func (a *App) InvoicePDF(ctx context.Context, id string) (map[string]any, error) {
	inv, err := a.loadInvoice(ctx, id)
	if err != nil {
		return nil, err
	}
	if s := inv.Str("status"); s == "draft" || s == "void" {
		return nil, problem.Conflict("invoice.not_issued", "only issued invoices have a tax invoice PDF")
	}
	tenantID, invID := inv.Str("tenant_id"), inv.Str("id")
	filename := "invoice-" + strings.NewReplacer("/", "-", " ", "").Replace(orDefault(inv.Str("number"), invID)) + ".pdf"
	key, sha, cached := inv.Str("pdf_storage_key"), inv.Str("pdf_sha256"), true
	if key == "" || sha == "" || !strings.HasPrefix(key, tenantID+"/invoices/") {
		cached = false
		lines, err := a.Store.Find(ctx, tables.InvoiceLines, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "invoice_id", Op: ports.OpEq, Val: invID}},
			OrderBy: []ports.Order{{Col: "created_at"}, {Col: "id"}}, Limit: 200})
		if err != nil {
			return nil, a.StoreErr(err, "invoice lines")
		}
		data, err := RenderInvoicePDF(inv, lines, a.billingSettings(ctx))
		if err != nil {
			return nil, problem.Internal(err)
		}
		if key, sha, err = a.storeDocument(ctx, "invoice", "exports", tenantID+"/invoices/"+invID, data); err != nil {
			return nil, err
		}
		sys := WithPrincipal(ctx, SystemPrincipal())
		if err := a.Store.Tx(sys, func(ctx context.Context) error {
			if _, err := a.Store.Update(ctx, tables.Invoices, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: invID}}},
				ports.Row{"pdf_storage_key": key, "pdf_sha256": sha}); err != nil {
				return a.StoreErr(err, "invoice")
			}
			return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "invoice.pdf_generated", ResourceType: "invoices", ResourceID: invID, Details: map[string]any{"sha256": sha, "storage_key": key}})
		}); err != nil {
			return nil, err
		}
	} else {
		a.Metrics.Documents.WithLabelValues("invoice", "cached").Inc()
	}
	signed, err := a.signObject(ctx, "exports", key, "", "invoice.pdf_downloaded", "invoices", invID, nil)
	if err != nil {
		return nil, err
	}
	return documentResult(signed, sha, filename, cached), nil
}

// ---------------------------------------------------------------------------
// Evidence pack report

// RenderEvidencePDF renders the sealed manifest, the clip/event sha256 list,
// the HMAC signature and the chain of custody (audit trail at render time).
func RenderEvidencePDF(pack ports.Row, custody []ports.Row) ([]byte, error) {
	var m domain.EvidenceManifest
	b, _ := json.Marshal(pack["manifest"])
	_ = json.Unmarshal(b, &m)
	created := m.CreatedAt
	if t := pack.Time("sealed_at"); t != nil {
		created = *t
	}
	d := pdf.New(pdf.Meta{Title: "Evidence pack: " + pack.Str("title"), Author: "WatchMAN", Subject: "Sealed evidence pack " + pack.Str("id"),
		Keywords: "evidence " + pack.Str("id") + " " + pack.Str("case_ref"), Created: created})
	l := pdf.NewLayout(d)
	l.Footer = footer("WatchMAN evidence pack " + pack.Str("id") + " · manifest sha256 " + firstN(pack.Str("manifest_sha256"), 16) + "…")
	d.Text(l.Left, l.Y+16, 17, pdf.Bold, "EVIDENCE PACK — SEALED")
	l.Gap(28)
	l.Rule()
	l.KV([][2]string{
		{"Title", pack.Str("title")},
		{"Case reference", orDefault(pack.Str("case_ref"), "-")},
		{"Reason", orDefault(m.Reason, "-")},
		{"Pack id", pack.Str("id")},
		{"Tenant id", pack.Str("tenant_id")},
		{"Site id", orDefault(pack.Str("site_id"), "all sites")},
		{"Created by", orDefault(m.CreatedBy, pack.Str("created_by"))},
		{"Sealed at", ist(pack.Time("sealed_at"))},
		{"Legal hold", map[bool]string{true: "Yes", false: "No"}[pack.Bool("legal_hold")]},
	}, 110, 9.5)
	l.Gap(6)
	l.Heading("Integrity", 12)
	l.KV([][2]string{
		{"Manifest SHA-256", pack.Str("manifest_sha256")},
		{"Signature", pack.Str("signature")},
		{"Algorithm", orDefault(m.Algorithm, "hmac-sha256")},
		{"Signing key id", orDefault(pack.Str("signing_key_id"), m.KeyID)},
	}, 110, 9)
	l.Para("Verify: recompute SHA-256 over the canonical manifest JSON and the HMAC with the key id above (GET /api/v1/evidence-packs/{id}/verify), then compare each clip's SHA-256 with the downloaded file.", 8, pdf.Regular)
	l.Gap(6)
	l.Heading(fmt.Sprintf("Items (%d)", len(m.Items)), 12)
	items := make([][]string, 0, len(m.Items))
	for i, it := range m.Items {
		items = append(items, []string{strconv.Itoa(i + 1), it.Kind, it.RefID, orDefault(it.CameraID, "-"), ist(&it.CapturedAt), it.SHA256})
	}
	l.Table([]pdf.Column{{Title: "#", Width: 0.05}, {Title: "Kind", Width: 0.08}, {Title: "Reference", Width: 0.2, Font: pdf.Mono}, {Title: "Camera", Width: 0.2, Font: pdf.Mono},
		{Title: "Captured", Width: 0.17}, {Title: "SHA-256", Width: 0.3, Font: pdf.Mono}}, items, 7)
	l.Heading("Chain of custody", 12)
	rows := make([][]string, 0, len(custody))
	for _, c := range custody {
		actor := orDefault(c.Str("actor_id"), c.Str("actor_type"))
		rows = append(rows, []string{ist(c.Time("occurred_at")), c.Str("action"), actor, orDefault(c.Str("actor_ip"), "-")})
	}
	if len(rows) == 0 {
		rows = append(rows, []string{ist(pack.Time("sealed_at")), "evidence.seal", orDefault(m.CreatedBy, "-"), "-"})
	}
	l.Table([]pdf.Column{{Title: "When", Width: 0.24}, {Title: "Action", Width: 0.24}, {Title: "Actor", Width: 0.36, Font: pdf.Mono}, {Title: "IP", Width: 0.16}}, rows, 7.5)
	l.Para("Every later download of this pack or its clips is recorded in the tenant audit log (append-only, P08).", 8, pdf.Regular)
	l.Finish()
	return d.Bytes()
}

func (a *App) loadEvidencePack(ctx context.Context, reg *Registry, id string) (ports.Row, error) {
	pack, err := a.Get(ctx, reg.Get("evidence-packs"), id)
	if err != nil {
		return nil, err
	}
	if pack.Str("status") != "sealed" {
		return nil, problem.Conflict("evidence.not_sealed", "evidence pack is not sealed")
	}
	return pack, nil
}

// EvidencePackDownload returns a signed URL for the pack's PDF report
// (GET /evidence-packs/{id}/download; evidence:read, audited).
func (a *App) EvidencePackDownload(ctx context.Context, reg *Registry, id string) (map[string]any, error) {
	pack, err := a.loadEvidencePack(ctx, reg, id)
	if err != nil {
		return nil, err
	}
	tenantID, packID, siteID := pack.Str("tenant_id"), pack.Str("id"), pack.Str("site_id")
	prefix := tenantID + "/evidence_packs/" + packID
	if siteID != "" {
		prefix = tenantID + "/" + siteID + "/evidence_packs/" + packID
	}
	key, sha, cached := pack.Str("pdf_storage_key"), pack.Str("pdf_sha256"), true
	if key == "" || sha == "" || !strings.HasPrefix(key, tenantID+"/") {
		cached = false
		custody, err := a.Store.Find(WithPrincipal(ctx, SystemPrincipal()), tables.AuditLogs, ports.Query{TenantIDs: []string{tenantID},
			Filters: []ports.Filter{{Col: "resource_id", Op: ports.OpEq, Val: packID}}, OrderBy: []ports.Order{{Col: "occurred_at"}, {Col: "id"}}, Limit: 500})
		if err != nil {
			return nil, a.StoreErr(err, "audit log")
		}
		data, err := RenderEvidencePDF(pack, custody)
		if err != nil {
			return nil, problem.Internal(err)
		}
		if key, sha, err = a.storeDocument(ctx, "evidence_pack", "evidence", prefix, data); err != nil {
			return nil, err
		}
		sys := WithPrincipal(ctx, SystemPrincipal())
		if err := a.Store.Tx(sys, func(ctx context.Context) error {
			if _, err := a.Store.Update(ctx, tables.EvidencePacks, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: packID}}},
				ports.Row{"pdf_storage_key": key, "pdf_sha256": sha}); err != nil {
				return a.StoreErr(err, "evidence pack")
			}
			return a.Audit(ctx, AuditEntry{TenantID: tenantID, SiteID: siteID, Action: "evidence.pdf_generated", ResourceType: "evidence_packs", ResourceID: packID, Details: map[string]any{"sha256": sha}})
		}); err != nil {
			return nil, err
		}
	} else {
		a.Metrics.Documents.WithLabelValues("evidence_pack", "cached").Inc()
	}
	signed, err := a.signObject(ctx, "evidence", key, siteID, "evidence.downloaded", "evidence_packs", packID, nil)
	if err != nil {
		return nil, err
	}
	return documentResult(signed, sha, "evidence-pack-"+packID+".pdf", cached), nil
}

// ---------------------------------------------------------------------------
// DPDP erasure certificate

func maskPhone(p string) string {
	if len(p) <= 4 {
		return p
	}
	return strings.Repeat("•", 4) + p[len(p)-4:]
}

// RenderErasureCertificatePDF renders the DPDP Act 2023 §12 erasure certificate
// with the certificate digest and an HMAC attestation by the platform key.
func RenderErasureCertificatePDF(dr ports.Row, attestation, keyID string) ([]byte, error) {
	created := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	if t := dr.Time("completed_at"); t != nil {
		created = *t
	}
	kind := dr.Str("request_type")
	title := map[string]string{"erasure": "Certificate of Erasure", "export": "Certificate of Data Export", "access": "Certificate of Data Access"}[kind]
	if title == "" {
		title = "Data Principal Request Certificate"
	}
	d := pdf.New(pdf.Meta{Title: title + " " + dr.Str("id"), Author: "WatchMAN", Subject: "DPDP Act 2023 data principal request " + dr.Str("id"),
		Keywords: "dpdp " + kind + " " + dr.Str("id"), Created: created})
	l := pdf.NewLayout(d)
	l.Footer = footer("WatchMAN DPDP certificate · request " + dr.Str("id"))
	d.Text(l.Left, l.Y+16, 17, pdf.Bold, strings.ToUpper(title))
	l.Gap(24)
	l.Para("Digital Personal Data Protection Act, 2023 — data principal request", 9.5, pdf.Regular)
	l.Rule()
	subject := dr.Str("subject_type")
	if n := dr.Str("subject_name"); n != "" {
		subject += " · " + n
	}
	if p := dr.Str("subject_phone_e164"); p != "" {
		subject += " · " + maskPhone(p)
	}
	l.KV([][2]string{
		{"Request id", dr.Str("id")},
		{"Tenant id", dr.Str("tenant_id")},
		{"Request type", kind},
		{"Data principal", subject},
		{"Received via", dr.Str("received_via")},
		{"Received at", ist(dr.Time("created_at"))},
		{"Identity verified", ist(dr.Time("verified_at")) + " (" + orDefault(dr.Str("verification_method"), "-") + ")"},
		{"Completed at", ist(dr.Time("completed_at"))},
		{"Status", dr.Str("status")},
	}, 120, 9.5)
	l.Gap(6)
	l.Heading("Actions performed", 12)
	var rows [][]string
	cert := dr.Map("certificate")
	collect := func(m map[string]any) {
		keys := make([]string, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			rows = append(rows, []string{strings.ReplaceAll(k, "_", " "), fmt.Sprint(m[k])})
		}
	}
	if acts, ok := cert["actions"].(map[string]any); ok {
		collect(acts)
	} else {
		collect(dr.Map("result"))
	}
	if len(rows) == 0 {
		rows = append(rows, []string{"records processed", fmt.Sprint(cert["records"])})
	}
	l.Table([]pdf.Column{{Title: "Data category / action", Width: 0.7}, {Title: "Count", Width: 0.3, Align: pdf.AlignRight}}, rows, 9)
	l.Para("Records under an active legal hold or inside sealed evidence packs are retained as required by law and are excluded from erasure; they are deleted when the hold is released and retention ends.", 8.5, pdf.Regular)
	l.Gap(6)
	l.Heading("Attestation", 12)
	l.KV([][2]string{
		{"Certificate SHA-256", dr.Str("certificate_sha256")},
		{"Attestation", "hmac-sha256:" + attestation},
		{"Key id", keyID},
	}, 120, 9)
	l.Para("The certificate digest is the SHA-256 of the certificate JSON stored with the request; the attestation is an HMAC-SHA256 of that digest with the WatchMAN evidence key.", 8, pdf.Regular)
	l.Finish()
	return d.Bytes()
}

// DataRequestCertificate returns a signed URL for the request's certificate
// PDF (GET /data-requests/{id}/certificate; data_request:read, audited).
func (a *App) DataRequestCertificate(ctx context.Context, reg *Registry, id string) (map[string]any, error) {
	dr, err := a.Get(ctx, reg.Get("data-requests"), id)
	if err != nil {
		return nil, err
	}
	if dr.Str("status") != "completed" || dr.Str("certificate_sha256") == "" {
		return nil, problem.Conflict("data_request.no_certificate", "the request has no certificate yet (it must be executed first)")
	}
	tenantID, reqID := dr.Str("tenant_id"), dr.Str("id")
	key, sha, cached := dr.Str("certificate_pdf_key"), dr.Str("certificate_pdf_sha256"), true
	if key == "" || sha == "" || !strings.HasPrefix(key, tenantID+"/data_requests/") {
		cached = false
		if len(a.Cfg.EvidenceKey) < 32 {
			return nil, problem.Unavailable("certificate signing key not configured", nil)
		}
		mac := hmac.New(sha256.New, a.Cfg.EvidenceKey)
		mac.Write([]byte(dr.Str("certificate_sha256")))
		att := hex.EncodeToString(mac.Sum(nil))
		data, err := RenderErasureCertificatePDF(dr, att, a.Cfg.EvidenceKeyID)
		if err != nil {
			return nil, problem.Internal(err)
		}
		if key, sha, err = a.storeDocument(ctx, "dpdp_certificate", "exports", tenantID+"/data_requests/"+reqID, data); err != nil {
			return nil, err
		}
		sys := WithPrincipal(ctx, SystemPrincipal())
		if err := a.Store.Tx(sys, func(ctx context.Context) error {
			if _, err := a.Store.Update(ctx, tables.DataRequests, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: reqID}}},
				ports.Row{"certificate_pdf_key": key, "certificate_pdf_sha256": sha}); err != nil {
				return a.StoreErr(err, "data request")
			}
			return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "data_request.certificate_generated", ResourceType: "data_requests", ResourceID: reqID, Details: map[string]any{"sha256": sha}})
		}); err != nil {
			return nil, err
		}
	} else {
		a.Metrics.Documents.WithLabelValues("dpdp_certificate", "cached").Inc()
	}
	signed, err := a.signObject(ctx, "exports", key, "", "data_request.certificate_downloaded", "data_requests", reqID, nil)
	if err != nil {
		return nil, err
	}
	return documentResult(signed, sha, "dpdp-certificate-"+reqID+".pdf", cached), nil
}
