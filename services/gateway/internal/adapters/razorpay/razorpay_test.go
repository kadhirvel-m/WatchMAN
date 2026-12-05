package razorpay

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestNewNeedsCredentials(t *testing.T) {
	if New("", "secret", "") != nil || New("rzp_test", "", "") != nil {
		t.Fatal("client without credentials must be nil")
	}
	if c := New("rzp_test", "s", ""); c == nil || c.BaseURL != "https://api.razorpay.com/v1" {
		t.Fatalf("client %+v", c)
	}
}

func TestCreatePaymentLink(t *testing.T) {
	var got linkReq
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, p, ok := r.BasicAuth()
		if !ok || u != "rzp_test_key" || p != "sekret" || r.URL.Path != "/v1/payment_links" || r.Method != http.MethodPost {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"code":"BAD_REQUEST_ERROR","description":"auth"}}`))
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&got)
		_, _ = w.Write([]byte(`{"id":"plink_123","short_url":"https://rzp.io/i/abc","status":"created"}`))
	}))
	defer srv.Close()
	c := New("rzp_test_key", "sekret", srv.URL+"/v1/")
	exp := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	id, url, err := c.CreatePaymentLink(context.Background(), "6f1b8c2e-1111-4a2b-9c3d-000000000001", "6f1b8c2e-2222-4a2b-9c3d-000000000002", 118000, "WatchMAN invoice WM/2026-27/0001", exp)
	if err != nil {
		t.Fatal(err)
	}
	if id != "plink_123" || url != "https://rzp.io/i/abc" {
		t.Fatalf("got %s %s", id, url)
	}
	if got.Amount != 118000 || got.Currency != "INR" || got.ExpireBy != exp.Unix() || got.Notes["tenant_id"] != "6f1b8c2e-2222-4a2b-9c3d-000000000002" ||
		got.Notes["invoice_id"] != "6f1b8c2e-1111-4a2b-9c3d-000000000001" || len(got.ReferenceID) > 40 {
		t.Fatalf("request %+v", got)
	}
}

func TestCreatePaymentLinkErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"code":"BAD_REQUEST_ERROR","description":"amount too low"}}`))
	}))
	defer srv.Close()
	c := New("k", "s", srv.URL)
	_, _, err := c.CreatePaymentLink(context.Background(), "inv", "ten", 5000, "x", time.Time{})
	var re *Error
	if !errors.As(err, &re) || re.Status != 400 || re.Descr != "amount too low" {
		t.Fatalf("err %v", err)
	}
	if _, _, err := c.CreatePaymentLink(context.Background(), "inv", "ten", 50, "x", time.Time{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("below ₹1 must be invalid: %v", err)
	}
}
