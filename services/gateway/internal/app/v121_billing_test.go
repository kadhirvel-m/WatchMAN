package app_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
	"github.com/watchman/gateway/internal/testkit"
)

type fakeLinker struct {
	calls int
	err   error
}

func (f *fakeLinker) CreatePaymentLink(_ context.Context, invoiceID, tenantID string, amount int64, _ string, _ time.Time) (string, string, error) {
	f.calls++
	if f.err != nil {
		return "", "", f.err
	}
	return "plink_1", "https://rzp.io/i/x", nil
}

func seedInvoice(w *testkit.World) string {
	inv := w.Insert(tables.Invoices, ports.Row{"tenant_id": w.TenantA, "status": "issued", "number": "WM/2026-27/000009", "issue_date": "2026-11-01", "due_date": "2026-11-28",
		"place_of_supply": "33", "subtotal_paise": int64(100000), "taxable_paise": int64(100000), "cgst_paise": int64(9000), "sgst_paise": int64(9000), "total_paise": int64(118000)})
	return inv.Str("id")
}

// Gap 8: payment links are 503 until Razorpay is configured; a link is
// created once and payment_link.paid marks it paid and pays the invoice.
func TestV121_RazorpayPaymentLinkLifecycle(t *testing.T) {
	w := testkit.New(t)
	invID := seedInvoice(w)
	ctx := w.Ctx(w.OwnerA)
	if _, err := w.App.CreatePaymentLink(ctx, app.Req{ID: invID}); statusOf(err) != 503 {
		t.Fatalf("unconfigured must be 503: %v", err)
	}
	fl := &fakeLinker{}
	w.App.Payments = fl
	out, err := w.App.CreatePaymentLink(ctx, app.Req{ID: invID})
	if err != nil || out["url"] != "https://rzp.io/i/x" {
		t.Fatalf("%v %+v", err, out)
	}
	if _, err := w.App.CreatePaymentLink(ctx, app.Req{ID: invID}); err != nil || fl.calls != 1 {
		t.Fatalf("an open link must be reused (calls %d, %v)", fl.calls, err)
	}
	body := `{"event":"payment_link.paid","payload":{"payment_link":{"entity":{"id":"plink_1","status":"paid","amount_paid":118000,"notes":{"tenant_id":"` + w.TenantA +
		`","invoice_id":"` + invID + `"}}},"payment":{"entity":{"id":"pay_9","amount":118000,"currency":"INR","status":"captured","method":"upi"}}}}`
	for i := 0; i < 2; i++ { // replay is idempotent
		if err := w.App.HandleRazorpayWebhook(context.Background(), "evt_pl", []byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	link := w.Store.Rows("public.payment_links")[0]
	if link.Str("status") != "paid" || link["paid_at"] == nil {
		t.Fatalf("link %+v", link)
	}
	if n := len(w.Store.Rows("public.payments")); n != 1 {
		t.Fatalf("payments %d", n)
	}
	if st := w.Store.Find1(tables.Invoices, invID).Str("status"); st != "paid" {
		t.Fatalf("invoice %s", st)
	}
	// provider error is an upstream failure (503), never 500
	inv2 := w.Insert(tables.Invoices, ports.Row{"tenant_id": w.TenantA, "status": "issued", "number": "WM/2026-27/000010", "issue_date": "2026-11-01", "due_date": "2026-11-28",
		"place_of_supply": "33", "subtotal_paise": int64(1000), "taxable_paise": int64(1000), "total_paise": int64(1180)})
	w.App.Payments = &fakeLinker{err: errors.New("razorpay: HTTP 400")}
	if _, err := w.App.CreatePaymentLink(ctx, app.Req{ID: inv2.Str("id")}); statusOf(err) != 503 {
		t.Fatalf("provider failure must be 503: %v", err)
	}
	if !app.VerifyRazorpaySignature([]byte("whsec"), []byte(body), hmacHex([]byte("whsec"), []byte(body))) ||
		app.VerifyRazorpaySignature([]byte("whsec"), []byte(body), hmacHex([]byte("other"), []byte(body))) {
		t.Fatal("signature verification")
	}
}

type fakeShares struct {
	got []ports.ShipmentProofMessage
	err error
}

func (f *fakeShares) SendShipmentProof(_ context.Context, m ports.ShipmentProofMessage) (string, error) {
	f.got = append(f.got, m)
	if f.err != nil {
		return "", f.err
	}
	return "wamid.1", nil
}

// Gap 7: a shipment proof can be sent as the WhatsApp template besides the link.
func TestV121_ShipmentProofWhatsApp(t *testing.T) {
	w := testkit.New(t)
	sh := w.Insert(tables.Shipments, ports.Row{"tenant_id": w.TenantB, "site_id": w.SiteB1, "lr_number": "LR-77", "dock": "D1", "direction": "load",
		"started_at": w.Clock.Now(), "proof_status": "ready"})
	ctx := w.Ctx(w.OwnerB)
	body := map[string]any{"contact_name": "Ravi", "phone": "+919811111111", "channel": "whatsapp", "locale": "ta"}
	// not configured: link still created, WhatsApp unavailable
	out, err := w.App.ShareShipmentProof(ctx, app.Req{ID: sh.Str("id"), Body: body})
	if err != nil {
		t.Fatal(err)
	}
	if wa := out["whatsapp"].(map[string]any); wa["status"] != "unavailable" || out["url"] == "" {
		t.Fatalf("%+v", out)
	}
	fs := &fakeShares{}
	w.App.Shares = fs
	out, err = w.App.ShareShipmentProof(ctx, app.Req{ID: sh.Str("id"), Body: body})
	if err != nil {
		t.Fatal(err)
	}
	if wa := out["whatsapp"].(map[string]any); wa["status"] != "sent" || wa["message_id"] != "wamid.1" {
		t.Fatalf("%+v", out)
	}
	if len(fs.got) != 1 || fs.got[0].Reference != "LR-77" || fs.got[0].SiteName != "Hosur Hub" || fs.got[0].URL != out["url"] || fs.got[0].Locale != "ta" {
		t.Fatalf("sent %+v", fs.got)
	}
	share := w.Store.Find1(tables.ShipmentShares, out["link_id"].(string))
	if share.Str("wa_status") != "sent" || share.Str("channel") != "whatsapp" {
		t.Fatalf("share %+v", share)
	}
	fs.err = errors.New("notifier: HTTP 502")
	out, err = w.App.ShareShipmentProof(ctx, app.Req{ID: sh.Str("id"), Body: body})
	if err != nil || out["whatsapp"].(map[string]any)["status"] != "failed" {
		t.Fatalf("failed send must keep the link: %v %+v", err, out)
	}
	if _, err := w.App.ShareShipmentProof(ctx, app.Req{ID: sh.Str("id"), Body: map[string]any{"contact_name": "Ravi", "channel": "whatsapp"}}); statusOf(err) != 422 {
		t.Fatalf("whatsapp without phone must be 422: %v", err)
	}
	// plain link share stays as before
	out, err = w.App.ShareShipmentProof(ctx, app.Req{ID: sh.Str("id"), Body: map[string]any{"contact_name": "Ravi"}})
	if err != nil || out["channel"] != "link" || out["whatsapp"] != nil {
		t.Fatalf("%v %+v", err, out)
	}
}
