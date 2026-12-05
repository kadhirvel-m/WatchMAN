// Package razorpay implements ports.PaymentLinker with Razorpay Payment Links
// (POST /v1/payment_links, HTTP basic auth with the key id and secret).
//
// The link carries notes.tenant_id / notes.invoice_id so the payment_link.paid
// and payment.captured webhooks (signature checked with
// WM_RAZORPAY_WEBHOOK_SECRET) map back to the invoice. It is wired only when
// WM_RAZORPAY_KEY_ID and WM_RAZORPAY_KEY_SECRET are set; otherwise the
// payment-link endpoint answers 503.
package razorpay

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// Client creates Razorpay payment links.
type Client struct {
	KeyID, KeySecret string
	// BaseURL defaults to https://api.razorpay.com/v1.
	BaseURL string
	HTTP    *http.Client
	// CallbackURL, when set, is where Razorpay redirects the payer.
	CallbackURL string
}

// New returns a client; nil when the credentials are missing.
func New(keyID, keySecret, baseURL string) *Client {
	if strings.TrimSpace(keyID) == "" || strings.TrimSpace(keySecret) == "" {
		return nil
	}
	if baseURL == "" {
		baseURL = "https://api.razorpay.com/v1"
	}
	return &Client{KeyID: keyID, KeySecret: keySecret, BaseURL: strings.TrimSuffix(baseURL, "/"), HTTP: &http.Client{Timeout: 15 * time.Second}}
}

// Error is a non-2xx Razorpay answer.
type Error struct {
	Status      int
	Code, Descr string
}

func (e *Error) Error() string {
	return fmt.Sprintf("razorpay: HTTP %d %s: %s", e.Status, e.Code, e.Descr)
}

// ErrInvalid reports arguments Razorpay would reject.
var ErrInvalid = errors.New("razorpay: invalid payment link request")

type linkReq struct {
	Amount         int64             `json:"amount"`
	Currency       string            `json:"currency"`
	AcceptPartial  bool              `json:"accept_partial"`
	ExpireBy       int64             `json:"expire_by,omitempty"`
	ReferenceID    string            `json:"reference_id,omitempty"`
	Description    string            `json:"description"`
	Notify         map[string]bool   `json:"notify"`
	ReminderEnable bool              `json:"reminder_enable"`
	Notes          map[string]string `json:"notes"`
	CallbackURL    string            `json:"callback_url,omitempty"`
	CallbackMethod string            `json:"callback_method,omitempty"`
}

type linkResp struct {
	ID       string `json:"id"`
	ShortURL string `json:"short_url"`
	Status   string `json:"status"`
	Error    *struct {
		Code        string `json:"code"`
		Description string `json:"description"`
	} `json:"error"`
}

// CreatePaymentLink implements ports.PaymentLinker.
func (c *Client) CreatePaymentLink(ctx context.Context, invoiceID, tenantID string, amountPaise int64, description string, expiresAt time.Time) (string, string, error) {
	if amountPaise < 100 || invoiceID == "" || tenantID == "" {
		return "", "", ErrInvalid
	}
	if len(description) > 2048 {
		description = description[:2048]
	}
	body := linkReq{Amount: amountPaise, Currency: "INR", Description: description, ReferenceID: refID(invoiceID),
		Notify: map[string]bool{"sms": false, "email": false}, ReminderEnable: true,
		Notes: map[string]string{"tenant_id": tenantID, "invoice_id": invoiceID, "source": "watchman"}}
	if !expiresAt.IsZero() {
		body.ExpireBy = expiresAt.Unix()
	}
	if c.CallbackURL != "" {
		body.CallbackURL, body.CallbackMethod = c.CallbackURL, "get"
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return "", "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/payment_links", bytes.NewReader(raw))
	if err != nil {
		return "", "", err
	}
	req.SetBasicAuth(c.KeyID, c.KeySecret)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", "", fmt.Errorf("razorpay: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var out linkResp
	_ = json.Unmarshal(b, &out)
	if resp.StatusCode/100 != 2 {
		e := &Error{Status: resp.StatusCode}
		if out.Error != nil {
			e.Code, e.Descr = out.Error.Code, out.Error.Description
		}
		return "", "", e
	}
	if out.ID == "" || out.ShortURL == "" {
		return "", "", fmt.Errorf("razorpay: payment link answer without id or short_url")
	}
	return out.ID, out.ShortURL, nil
}

// refID is the Razorpay reference_id (max 40 chars, unique per link): the
// invoice id without dashes plus a time suffix so a re-issued link after
// expiry does not collide.
func refID(invoiceID string) string {
	s := strings.ReplaceAll(invoiceID, "-", "")
	if len(s) > 28 {
		s = s[:28]
	}
	return fmt.Sprintf("%s-%d", s, time.Now().Unix()%1_000_000_000)
}
