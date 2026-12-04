package app

import (
	"strings"
	"testing"
	"time"

	"github.com/watchman/gateway/internal/platform/pdf"
	"github.com/watchman/gateway/internal/ports"
)

func TestAmountInWordsIndianSystem(t *testing.T) {
	for paise, want := range map[int64]string{
		0:             "Rupees Zero Only",
		100:           "Rupees One Only",
		2124000:       "Rupees Twenty One Thousand Two Hundred Forty Only",
		10000050:      "Rupees One Lakh and Fifty Paise Only",
		1234567899:    "Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Ninety Nine Paise Only",
		100000000000:  "Rupees One Hundred Crore Only",
		99999:         "Rupees Nine Hundred Ninety Nine and Ninety Nine Paise Only",
		111111111:     "Rupees Eleven Lakh Eleven Thousand One Hundred Eleven and Eleven Paise Only",
		-500:          "Minus Rupees Five Only",
		1900000000000: "Rupees One Thousand Nine Hundred Crore Only",
	} {
		if got := AmountInWords(paise); got != want {
			t.Errorf("%d: %q want %q", paise, got, want)
		}
	}
}

func TestFormatINRGrouping(t *testing.T) {
	for paise, want := range map[int64]string{0: "0.00", 5: "0.05", 99999: "999.99", 100000: "1,000.00", 12345678: "1,23,456.78", 123456789012: "1,23,45,67,890.12", -100000: "-1,000.00"} {
		if got := FormatINR(paise); got != want {
			t.Errorf("%d: %q want %q", paise, got, want)
		}
	}
}

func TestInterStateInvoiceUsesIGSTAndTamil(t *testing.T) {
	inv := ports.Row{"id": "i1", "number": "WM/2026-27/000007", "status": "issued", "issue_date": "2026-12-02", "supplier_state_code": "33", "place_of_supply": "29",
		"customer_legal_name": "ஸ்பீட் Logistics", "customer_gstin": "29ABCDE1234F1Z5", "subtotal_paise": int64(100000), "taxable_paise": int64(100000),
		"igst_paise": int64(18000), "total_paise": int64(118000), "gst_rate_bps": int64(1800)}
	b, err := RenderInvoicePDF(inv, []ports.Row{{"description": "Logistics Gate", "quantity": 1.0, "unit_price_paise": int64(100000), "amount_paise": int64(100000)}},
		ports.Row{"supplier_legal_name": "WatchMAN Technologies Pvt Ltd", "supplier_gstin": "33AAACW1234B1Z2"})
	if err != nil {
		t.Fatal(err)
	}
	in, err := pdf.Inspect(b)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"IGST @ 18%", "180.00", "1,180.00", "Karnataka (29)", "Logistics", "Rupees One Thousand One Hundred Eighty Only", "ஸ்பீட்"} {
		if !strings.Contains(in.Text, want) {
			t.Errorf("missing %q", want)
		}
	}
	if strings.Contains(in.Text, "CGST") {
		t.Error("inter-state invoice must not show CGST")
	}
	if !strings.Contains(in.Info["Subject"], "ஸ்பீட் Logistics") {
		t.Errorf("full Unicode name must be preserved in metadata: %q", in.Info["Subject"])
	}
	// deterministic: same record → same bytes (content-addressed storage)
	b2, _ := RenderInvoicePDF(inv, []ports.Row{{"description": "Logistics Gate", "quantity": 1.0, "unit_price_paise": int64(100000), "amount_paise": int64(100000)}},
		ports.Row{"supplier_legal_name": "WatchMAN Technologies Pvt Ltd", "supplier_gstin": "33AAACW1234B1Z2"})
	if string(b) != string(b2) {
		t.Error("invoice rendering must be deterministic")
	}
}

func TestStoragePolicyMirrorsBucketRLS(t *testing.T) {
	const tn, site = "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"
	for _, c := range []struct {
		bucket, key, perm, site string
		ok                      bool
	}{
		{"clips", tn + "/" + site + "/c/x.mp4", "clip:read", site, true},
		{"snapshots", tn + "/" + site + "/c/x.jpg", "event:read", site, true},
		{"evidence", tn + "/consents/x.pdf", "staff_consent:read", "", true},
		{"evidence", tn + "/evidence_packs/p/x.pdf", "evidence:read", "", true},
		{"exports", tn + "/invoices/i/x.pdf", "billing:read", "", true},
		{"exports", tn + "/data_requests/d/x.pdf", "data_request:read", "", true},
		{"exports", tn + "/reports/x.pdf", "report:read", "", true},
		{"surveys", tn + "/" + site + "/s/x.jpg", "survey:read", site, true},
		{"imports", tn + "/i/runs/x.csv", "integration:read", "", true},
		{"exports", tn + "/misc/x.csv", "", "", false},
		{"clips", "x/" + site + "/c.mp4", "", "", false},
		{"clips", tn + "//c.mp4", "", "", false},
		{"clips", tn + "/a/../b.mp4", "", "", false},
		{"clips", tn + "/a\\b.mp4", "", "", false},
		{"clips", "/" + tn + "/c.mp4", "", "", false},
		{"vault", tn + "/x", "", "", false},
		{"assistant", tn + "/other/x.wav", "", "", false},
	} {
		got, err := storagePolicy(c.bucket, c.key)
		if (err == nil) != c.ok {
			t.Errorf("%s/%s: err=%v", c.bucket, c.key, err)
			continue
		}
		if c.ok && (got.Perm != c.perm || got.SiteID != c.site || got.TenantID != tn) {
			t.Errorf("%s/%s: %+v", c.bucket, c.key, got)
		}
	}
}

// Gap 9: evidence packs and certificates draw Tamil with the embedded font
// (shaped), and the text extracts as logical Unicode.
func TestEvidenceDocumentsRenderTamil(t *testing.T) {
	sealed := time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)
	pack := ports.Row{"id": "6f1b8c2e-1111-4a2b-9c3d-000000000001", "tenant_id": "6f1b8c2e-2222-4a2b-9c3d-000000000002", "title": "கடை திருட்டு — டிசம்பர் 2",
		"case_ref": "FIR 123/2026", "sealed_at": sealed, "manifest_sha256": strings.Repeat("ab", 32),
		"manifest": map[string]any{"reason": "காவல் துறை கோரிக்கை", "created_at": sealed.Format(time.RFC3339), "items": []any{}}}
	b, err := RenderEvidencePDF(pack, nil)
	if err != nil {
		t.Fatal(err)
	}
	in, err := pdf.Inspect(b)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"கடை திருட்டு", "காவல் துறை கோரிக்கை", "FIR 123/2026"} {
		if !strings.Contains(in.Text, want) {
			t.Errorf("evidence pack lacks %q", want)
		}
	}
	c, err := RenderEvidenceCertificatePDF(pack, "court_bsa63", "முருகன் செல்வம்", "உரிமையாளர்", "சிசிடிவி பதிவுகள் மாற்றமின்றி உள்ளன.", sealed)
	if err != nil {
		t.Fatal(err)
	}
	ci, err := pdf.Inspect(c)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"முருகன் செல்வம்", "உரிமையாளர்", "சிசிடிவி பதிவுகள்"} {
		if !strings.Contains(ci.Text, want) {
			t.Errorf("certificate lacks %q:\n%s", want, ci.Text)
		}
	}
	if !strings.Contains(string(c), "/NotoSansTamil") {
		t.Error("certificate must embed the Tamil font")
	}
}
