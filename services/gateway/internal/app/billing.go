package app

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/alerttext"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
	"github.com/watchman/gateway/internal/tables"
)

// InvoiceSchema validates POST /invoices.
var InvoiceSchema = schema.Obj(schema.S{
	"tenant_id": schema.UUID(), "subscription_id": schema.UUID(), "period_start": schema.Date(), "period_end": schema.Date(),
	"due_in_days": schema.Int(0, 90), "reverse_charge": schema.Bool(), "notes": schema.Str(2000),
	"lines": schema.S{"type": "array", "minItems": 1, "maxItems": 100, "items": schema.Obj(schema.S{
		"plan_id": schema.UUID(), "description": schema.StrMin(1, 500), "sac_code": schema.Pattern(`^[0-9]{6}$`),
		"quantity": schema.Num(0.001, 1e6), "unit_price_paise": schema.Int(0, 1e12), "discount_paise": schema.Int(0, 1e12)}, "description", "quantity", "unit_price_paise")},
}, "tenant_id", "lines")

var invoiceV = schema.MustCompile(InvoiceSchema)

// CreateInvoice drafts a GST invoice (18%: CGST+SGST intra-state, IGST inter-state).
func (a *App) CreateInvoice(ctx context.Context, raw []byte) (ports.Row, error) {
	body, err := invoiceV.ValidateJSON(raw)
	if err != nil {
		return nil, err
	}
	tenantID := strings.ToLower(body["tenant_id"].(string))
	if err := a.Require(ctx, domain.PermBillingWrite, domain.Target{TenantID: tenantID}); err != nil {
		return nil, err
	}
	trows, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}, Limit: 1})
	if err != nil {
		return nil, a.StoreErr(err, "tenant")
	}
	if len(trows) == 0 {
		return nil, problem.NotFound("tenant")
	}
	t := trows[0]
	supplierState := a.Cfg.SupplierStateCode
	pos := t.Str("state_code")
	if pos == "" {
		pos = domain.StateFromGSTIN(t.Str("gstin"))
	}
	if pos == "" {
		pos = supplierState
	}
	var subtotal, discount int64
	type line struct {
		row    ports.Row
		amount int64
	}
	var lines []line
	for _, l := range body["lines"].([]any) {
		m := l.(map[string]any)
		qty := m["quantity"].(float64)
		unit := int64(m["unit_price_paise"].(float64))
		amt := int64(math.Round(qty * float64(unit)))
		disc := int64(0)
		if d, ok := m["discount_paise"].(float64); ok {
			disc = int64(d)
		}
		if disc > amt {
			return nil, problem.Validation("invoice.discount", "line discount exceeds amount")
		}
		subtotal += amt
		discount += disc
		r := ports.Row{"tenant_id": tenantID, "description": m["description"], "quantity": qty, "unit_price_paise": unit, "discount_paise": disc}
		if pid, ok := m["plan_id"].(string); ok {
			r["plan_id"] = strings.ToLower(pid)
		}
		if s, ok := m["sac_code"].(string); ok {
			r["sac_code"] = s
		}
		lines = append(lines, line{r, amt})
	}
	taxable := subtotal - discount
	rc, _ := body["reverse_charge"].(bool)
	tax, err := domain.ComputeGST(taxable, supplierState, pos)
	if err != nil {
		return nil, problem.Validation("invoice.gst", err.Error())
	}
	if rc {
		tax.CGSTPaise, tax.SGSTPaise, tax.IGSTPaise, tax.TotalTaxPaise, tax.TotalPaise = 0, 0, 0, 0, taxable
	}
	due := 15
	if d, ok := body["due_in_days"].(float64); ok {
		due = int(d)
	}
	invID := ids.NewV4()
	inv := ports.Row{"id": invID, "tenant_id": tenantID, "status": "draft", "currency": "INR", "supplier_state_code": supplierState,
		"customer_legal_name": orDefault(t.Str("legal_name"), t.Str("name")), "place_of_supply": pos, "billing_address": nonNilMap(t.Map("billing_address")),
		"reverse_charge": rc, "gst_rate_bps": int64(domain.GSTRateBps), "subtotal_paise": subtotal, "discount_paise": discount, "taxable_paise": taxable,
		"cgst_paise": tax.CGSTPaise, "sgst_paise": tax.SGSTPaise, "igst_paise": tax.IGSTPaise, "total_paise": tax.TotalPaise,
		"due_date": a.Now().In(alerttext.IST).AddDate(0, 0, due).Format("2006-01-02")}
	if a.Cfg.SupplierGSTIN != "" {
		inv["supplier_gstin"] = a.Cfg.SupplierGSTIN
	}
	if g := t.Str("gstin"); g != "" {
		inv["customer_gstin"] = g
	}
	for _, k := range []string{"period_start", "period_end", "notes"} {
		if v, ok := body[k]; ok {
			inv[k] = v
		}
	}
	if s, ok := body["subscription_id"].(string); ok {
		inv["subscription_id"] = strings.ToLower(s)
	}
	var saved ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		var err error
		if saved, _, err = a.Store.Insert(ctx, tables.Invoices, inv, ports.InsertOpts{}); err != nil {
			return a.StoreErr(err, "invoice")
		}
		for _, l := range lines {
			l.row["invoice_id"] = invID
			if _, _, err := a.Store.Insert(ctx, tables.InvoiceLines, l.row, ports.InsertOpts{}); err != nil {
				return a.StoreErr(err, "invoice line")
			}
		}
		rows, err := a.Store.Find(ctx, tables.Invoices, ports.Query{TenantIDs: []string{tenantID}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: invID}}, Limit: 1})
		if err != nil {
			return err
		}
		saved = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "invoice.create", ResourceType: "invoices", ResourceID: invID, Details: map[string]any{"total_paise": saved["total_paise"]}})
	})
	return saved, err
}

// IssueInvoice moves a draft invoice to issued (numbering by DB trigger: WM/2026-27/000001).
func (a *App) IssueInvoice(ctx context.Context, id string) (ports.Row, error) {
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
	inv := rows[0]
	if err := a.Require(ctx, domain.PermBillingWrite, domain.Target{TenantID: inv.Str("tenant_id")}); err != nil {
		return nil, err
	}
	if inv.Str("status") != "draft" {
		return nil, problem.Conflict("invoice.not_draft", "only draft invoices can be issued")
	}
	var out ports.Row
	err = a.Store.Tx(ctx, func(ctx context.Context) error {
		today := a.Now().In(alerttext.IST).Format("2006-01-02")
		set := ports.Row{"status": "issued", "issue_date": today}
		if !a.DBTriggers() {
			cnt, err := a.Store.Count(ctx, tables.Invoices, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "number", Op: ports.OpNotNull}}})
			if err != nil {
				return err
			}
			set["number"] = fmt.Sprintf("WM/%s/%06d", financialYear(a.Now().In(alerttext.IST)), cnt+1)
		}
		rows, err := a.Store.Update(ctx, tables.Invoices, ports.Query{TenantIDs: []string{inv.Str("tenant_id")}, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: n}}}, set)
		if err != nil || len(rows) == 0 {
			return a.StoreErr(err, "invoice")
		}
		out = rows[0]
		return a.Audit(ctx, AuditEntry{TenantID: inv.Str("tenant_id"), Action: "invoice.issue", ResourceType: "invoices", ResourceID: n, Details: map[string]any{"number": out["number"]}})
	})
	return out, err
}

func financialYear(d time.Time) string {
	y := d.Year()
	if d.Month() < time.April {
		y--
	}
	return fmt.Sprintf("%d-%02d", y, (y+1)%100)
}

// VerifyRazorpaySignature checks X-Razorpay-Signature (hex HMAC-SHA256 of the raw body).
func VerifyRazorpaySignature(secret []byte, body []byte, sig string) bool {
	if len(secret) == 0 || sig == "" {
		return false
	}
	m := hmac.New(sha256.New, secret)
	m.Write(body)
	want := hex.EncodeToString(m.Sum(nil))
	return hmac.Equal([]byte(want), []byte(strings.ToLower(sig)))
}

type razorpayEvent struct {
	Event   string `json:"event"`
	Payload struct {
		Payment *struct {
			Entity struct {
				ID             string            `json:"id"`
				Amount         int64             `json:"amount"`
				Currency       string            `json:"currency"`
				Status         string            `json:"status"`
				Method         string            `json:"method"`
				OrderID        string            `json:"order_id"`
				ErrorReason    string            `json:"error_reason"`
				Notes          map[string]string `json:"notes"`
				AmountRefunded int64             `json:"amount_refunded"`
			} `json:"entity"`
		} `json:"payment"`
		PaymentLink *struct {
			Entity struct {
				ID         string            `json:"id"`
				Status     string            `json:"status"`
				AmountPaid int64             `json:"amount_paid"`
				Notes      map[string]string `json:"notes"`
			} `json:"entity"`
		} `json:"payment_link"`
	} `json:"payload"`
}

// HandleRazorpayWebhook applies a verified Razorpay event idempotently.
// notes.tenant_id / notes.invoice_id are set when the order is created.
func (a *App) HandleRazorpayWebhook(ctx context.Context, eventID string, body []byte) error {
	var ev razorpayEvent
	if err := json.Unmarshal(body, &ev); err != nil {
		return problem.Validation("razorpay.invalid", "invalid payload")
	}
	if ev.Payload.PaymentLink != nil {
		if err := a.applyPaymentLinkEvent(ctx, &ev); err != nil {
			return err
		}
		if ev.Event != "payment_link.paid" || ev.Payload.Payment == nil {
			return nil
		}
		// the payment of a paid link: notes come from the link
		pl := ev.Payload.PaymentLink.Entity
		if ev.Payload.Payment.Entity.Notes == nil {
			ev.Payload.Payment.Entity.Notes = map[string]string{}
		}
		for _, k := range []string{"tenant_id", "invoice_id"} {
			if ev.Payload.Payment.Entity.Notes[k] == "" {
				ev.Payload.Payment.Entity.Notes[k] = pl.Notes[k]
			}
		}
		ev.Event = "payment.captured"
	}
	if ev.Payload.Payment == nil {
		return nil // events we do not handle are acknowledged
	}
	pe := ev.Payload.Payment.Entity
	tenantID, invoiceID := strings.ToLower(pe.Notes["tenant_id"]), strings.ToLower(pe.Notes["invoice_id"])
	if !ids.Valid(tenantID) || pe.ID == "" || pe.Amount <= 0 || (pe.Currency != "" && pe.Currency != "INR") {
		return problem.Validation("razorpay.unmapped", "payment has no WatchMAN tenant reference")
	}
	status := map[string]string{"payment.captured": "captured", "payment.authorized": "authorized", "payment.failed": "failed", "refund.processed": "refunded"}[ev.Event]
	if status == "" {
		return nil
	}
	if status == "refunded" && pe.AmountRefunded < pe.Amount {
		status = "partially_refunded"
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	method := map[string]string{"upi": "upi", "card": "card", "netbanking": "netbanking", "emandate": "enach", "nach": "enach"}[pe.Method]
	tq := []string{tenantID}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		existing, err := a.Store.Find(ctx, tables.Payments, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "provider", Op: ports.OpEq, Val: "razorpay"}, {Col: "provider_payment_id", Op: ports.OpEq, Val: pe.ID}}, Limit: 1})
		if err != nil {
			return err
		}
		raw := map[string]any{"event": ev.Event, "event_id": eventID, "order_id": pe.OrderID, "method": pe.Method, "status": pe.Status}
		var pay ports.Row
		if len(existing) == 1 {
			cur := existing[0]
			if rank(cur.Str("status")) >= rank(status) {
				return nil // idempotent / out-of-order
			}
			set := ports.Row{"status": status, "raw": raw}
			if status == "captured" {
				set["captured_at"] = a.Now()
			}
			if status == "failed" {
				set["failure_reason"] = pe.ErrorReason
			}
			if strings.Contains(status, "refunded") {
				set["refunded_paise"] = pe.AmountRefunded
			}
			rows, err := a.Store.Update(ctx, tables.Payments, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: cur.Str("id")}}}, set)
			if err != nil {
				return err
			}
			pay = rows[0]
		} else {
			row := ports.Row{"tenant_id": tenantID, "provider": "razorpay", "provider_payment_id": pe.ID, "amount_paise": pe.Amount, "status": status, "raw": raw}
			if method != "" {
				row["method"] = method
			}
			if ids.Valid(invoiceID) {
				row["invoice_id"] = invoiceID
			}
			if status == "captured" {
				row["captured_at"] = a.Now()
			}
			if status == "failed" && pe.ErrorReason != "" {
				row["failure_reason"] = pe.ErrorReason
			}
			if pay, _, err = a.Store.Insert(ctx, tables.Payments, row, ports.InsertOpts{}); err != nil {
				return err
			}
		}
		if !a.DBTriggers() && pay.Str("invoice_id") != "" {
			if err := a.applyPaymentToInvoice(ctx, tenantID, pay.Str("invoice_id")); err != nil {
				return err
			}
		}
		if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "payment." + status, ResourceType: "payments", ResourceID: pay.Str("id"), Details: map[string]any{"provider_payment_id": pe.ID, "amount_paise": pe.Amount}}); err != nil {
			return err
		}
		if status == "captured" {
			_, err := a.refreshTenantBillingState(ctx, tenantID)
			return err
		}
		return nil
	})
}

// applyPaymentLinkEvent records payment_link.paid / .expired / .cancelled on
// the payment_links row (idempotent; a paid link never goes back).
func (a *App) applyPaymentLinkEvent(ctx context.Context, ev *razorpayEvent) error {
	pl := ev.Payload.PaymentLink.Entity
	status := map[string]string{"payment_link.paid": "paid", "payment_link.expired": "expired", "payment_link.cancelled": "cancelled"}[ev.Event]
	tenantID := strings.ToLower(pl.Notes["tenant_id"])
	if status == "" || pl.ID == "" {
		return nil
	}
	if !ids.Valid(tenantID) {
		return problem.Validation("razorpay.unmapped", "payment link has no WatchMAN tenant reference")
	}
	ctx = WithPrincipal(ctx, SystemPrincipal())
	tq := []string{tenantID}
	return a.Store.Tx(ctx, func(ctx context.Context) error {
		rows, err := a.Store.Find(ctx, tables.PaymentLinks, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "link_id", Op: ports.OpEq, Val: pl.ID}}, Limit: 1, ForUpdate: true})
		if err != nil {
			return a.StoreErr(err, "payment link")
		}
		if len(rows) == 0 || rows[0].Str("status") == status || rows[0].Str("status") == "paid" {
			return nil
		}
		set := ports.Row{"status": status}
		if status == "paid" {
			set["paid_at"] = a.Now()
		}
		if _, err := a.Store.Update(ctx, tables.PaymentLinks, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: rows[0].Str("id")}}}, set); err != nil {
			return a.StoreErr(err, "payment link")
		}
		return a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "payment_link." + status, ResourceType: "invoices", ResourceID: rows[0].Str("invoice_id"),
			Details: map[string]any{"link_id": pl.ID, "amount_paid": pl.AmountPaid}})
	})
}

func rank(s string) int {
	return map[string]int{"created": 0, "authorized": 1, "failed": 1, "captured": 2, "partially_refunded": 3, "refunded": 4}[s]
}

// applyPaymentToInvoice emulates wm.on_payment_change() for the memory store.
func (a *App) applyPaymentToInvoice(ctx context.Context, tenantID, invoiceID string) error {
	tq := []string{tenantID}
	pays, err := a.Store.Find(ctx, tables.Payments, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "invoice_id", Op: ports.OpEq, Val: invoiceID}, {Col: "status", Op: ports.OpIn, Val: []string{"captured", "partially_refunded", "refunded"}}}})
	if err != nil {
		return err
	}
	var paid int64
	for _, p := range pays {
		paid += p.Int("amount_paise") - p.Int("refunded_paise")
	}
	invs, err := a.Store.Find(ctx, tables.Invoices, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: invoiceID}}, Limit: 1})
	if err != nil || len(invs) == 0 {
		return err
	}
	inv := invs[0]
	if s := inv.Str("status"); s == "draft" || s == "void" {
		return nil
	}
	set := ports.Row{"amount_paid_paise": paid}
	if paid >= inv.Int("total_paise") {
		set["status"] = "paid"
	} else if paid > 0 {
		set["status"] = "partially_paid"
	}
	_, err = a.Store.Update(ctx, tables.Invoices, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: invoiceID}}}, set)
	return err
}

// refreshTenantBillingState applies P11 (grace 7 d → read-only → paused; never
// deletes data) from the oldest unpaid overdue invoice.
func (a *App) refreshTenantBillingState(ctx context.Context, tenantID string) (string, error) {
	tq := []string{tenantID}
	trows, err := a.Store.Find(ctx, tables.Tenants, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}, Limit: 1})
	if err != nil || len(trows) == 0 {
		return "", err
	}
	t := trows[0]
	cur := domain.SubscriptionState(t.Str("status"))
	if t.Bool("status_override") {
		return string(cur), nil // manual super-admin status (PATCH /tenants/{id}/status) wins over P11
	}
	if cur == "onboarding" || cur == domain.SubShadow || cur == domain.SubCanceled {
		return string(cur), nil
	}
	invs, err := a.Store.Find(ctx, tables.Invoices, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: []string{"issued", "partially_paid", "overdue"}}},
		OrderBy: []ports.Order{{Col: "due_date"}}, Limit: 1})
	if err != nil {
		return "", err
	}
	var due *time.Time
	if len(invs) == 1 && invs[0].Str("due_date") != "" {
		d, err := time.ParseInLocation("2006-01-02", invs[0].Str("due_date")[:10], alerttext.IST)
		if err == nil {
			end := d.Add(24 * time.Hour) // due at end of the due date (IST)
			if a.Now().After(end) {
				due = &end
			}
		}
	}
	next := domain.NextSubscriptionState(cur, due, a.Now())
	if next == cur {
		return string(cur), nil
	}
	set := ports.Row{"status": string(next)}
	now := a.Now()
	switch next {
	case domain.SubGrace:
		set["grace_until"] = due.Add(domain.GracePeriod)
	case domain.SubReadOnly:
		set["read_only_since"] = now
	case domain.SubPaused:
		set["paused_since"] = now
	case domain.SubActive:
		set["grace_until"], set["read_only_since"], set["paused_since"] = nil, nil, nil
	}
	if _, err := a.Store.Update(ctx, tables.Tenants, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: tenantID}}}, set); err != nil {
		return "", err
	}
	subStatus := map[domain.SubscriptionState]string{domain.SubGrace: "grace", domain.SubReadOnly: "read_only", domain.SubPaused: "paused", domain.SubActive: "active"}[next]
	if _, err := a.Store.Update(ctx, tables.Subscriptions, ports.Query{TenantIDs: tq, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: []string{"active", "past_due", "grace", "read_only", "paused"}}}},
		ports.Row{"status": subStatus}); err != nil {
		return "", err
	}
	if err := a.Audit(ctx, AuditEntry{TenantID: tenantID, Action: "tenant.billing_state", ResourceType: "tenants", ResourceID: tenantID, Details: map[string]any{"from": cur, "to": next}}); err != nil {
		return "", err
	}
	owners, err := a.usersWithRoles(ctx, tenantID, "", []string{"tenant_owner", "tenant_admin"})
	if err != nil {
		return "", err
	}
	msg := map[domain.SubscriptionState][2]string{
		domain.SubGrace:    {"Payment overdue: 7-day grace period started", "கட்டணம் தாமதம்: 7 நாள் சலுகைக் காலம் தொடங்கியது"},
		domain.SubReadOnly: {"Account is read-only until payment is received", "கட்டணம் பெறும் வரை கணக்கு படிக்க மட்டும்"},
		domain.SubPaused:   {"Video analysis paused due to non-payment. Your data is safe.", "கட்டணம் செலுத்தாததால் வீடியோ பகுப்பாய்வு நிறுத்தப்பட்டது. உங்கள் தரவு பாதுகாப்பாக உள்ளது."},
		domain.SubActive:   {"Payment received. Thank you!", "கட்டணம் பெறப்பட்டது. நன்றி!"},
	}[next]
	for _, o := range owners {
		if _, _, err := a.Store.Insert(ctx, tables.NotificationsInbox, ports.Row{"tenant_id": tenantID, "user_id": o, "kind": "billing", "title": map[string]any{"en": msg[0], "ta": msg[1]}}, ports.InsertOpts{}); err != nil {
			return "", err
		}
	}
	a.ConfigChanged(ctx, tenantID, "", "", "subscription", tenantID, 0, "upsert")
	return string(next), nil
}

// SweepBilling re-evaluates P11 for every tenant (run periodically).
func (a *App) SweepBilling(ctx context.Context) (map[string]string, error) {
	ctx = WithPrincipal(ctx, SystemPrincipal())
	ts, err := a.Store.Find(ctx, tables.Tenants, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "status", Op: ports.OpIn, Val: []string{"active", "grace", "read_only", "paused"}}}, Limit: 10000})
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, t := range ts {
		var st string
		err := a.Store.Tx(ctx, func(ctx context.Context) error {
			var err error
			st, err = a.refreshTenantBillingState(ctx, t.Str("id"))
			return err
		})
		if err != nil {
			a.Log.WarnContext(ctx, "billing sweep failed", "tenant_id", t.Str("id"), "err", err)
			continue
		}
		if st != t.Str("status") {
			out[t.Str("id")] = st
		}
	}
	return out, nil
}
