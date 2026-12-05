// Package sms provides SMS and voice-call adapters (Exotel, Twilio) behind
// the notifier ports, plus a log-only adapter for development.
package sms

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/notifier/internal/platform/ids"
	"github.com/watchman/notifier/internal/platform/logx"
	"github.com/watchman/notifier/internal/ports"
)

func classify(provider string, resp *http.Response, body []byte) error {
	pe := &ports.ProviderError{Provider: provider, Code: strconv.Itoa(resp.StatusCode), Message: strings.TrimSpace(string(body))}
	if len(pe.Message) > 300 {
		pe.Message = pe.Message[:300]
	}
	switch {
	case resp.StatusCode == http.StatusTooManyRequests:
		ra, _ := strconv.Atoi(resp.Header.Get("Retry-After"))
		pe.RetryAfter = time.Duration(ra) * time.Second
	case resp.StatusCode >= 500:
	default:
		pe.Permanent = true
	}
	return pe
}

func postForm(ctx context.Context, c *http.Client, provider, u, user, pass string, form url.Values) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth(user, pass)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := c.Do(req)
	if err != nil {
		return nil, &ports.ProviderError{Provider: provider, Code: "network", Message: err.Error()}
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return nil, classify(provider, resp, b)
	}
	return b, nil
}

// Exotel implements ports.SMS and ports.Voice using the Exotel v1 API
// (India; DLT entity/template ids are mandatory for SMS).
type Exotel struct {
	BaseURL       string // https://api.exotel.com
	SID           string
	APIKey        string
	APIToken      string
	SenderID      string // DLT header
	DLTEntityID   string
	DLTTemplateID string
	CallerID      string // ExoPhone
	FlowURL       string // ExoML applet that reads CustomField aloud
	HTTP          *http.Client
}

func (e *Exotel) client() *http.Client {
	if e.HTTP != nil {
		return e.HTTP
	}
	return &http.Client{Timeout: 15 * time.Second}
}

// Send implements ports.SMS.
func (e *Exotel) Send(ctx context.Context, to, text string) (string, error) {
	f := url.Values{"From": {e.SenderID}, "To": {to}, "Body": {text}, "DltEntityId": {e.DLTEntityID}, "DltTemplateId": {e.DLTTemplateID}, "Priority": {"high"}}
	b, err := postForm(ctx, e.client(), "exotel", e.BaseURL+"/v1/Accounts/"+url.PathEscape(e.SID)+"/Sms/send.json", e.APIKey, e.APIToken, f)
	if err != nil {
		return "", err
	}
	var r struct {
		SMSMessage struct {
			Sid string `json:"Sid"`
		} `json:"SMSMessage"`
	}
	_ = json.Unmarshal(b, &r)
	return r.SMSMessage.Sid, nil
}

// Call implements ports.Voice.
func (e *Exotel) Call(ctx context.Context, to, message, _ string) (string, error) {
	f := url.Values{"From": {to}, "CallerId": {e.CallerID}, "Url": {e.FlowURL}, "CustomField": {truncate(message, 500)}, "TimeLimit": {"120"}}
	b, err := postForm(ctx, e.client(), "exotel", e.BaseURL+"/v1/Accounts/"+url.PathEscape(e.SID)+"/Calls/connect.json", e.APIKey, e.APIToken, f)
	if err != nil {
		return "", err
	}
	var r struct {
		Call struct {
			Sid string `json:"Sid"`
		} `json:"Call"`
	}
	_ = json.Unmarshal(b, &r)
	return r.Call.Sid, nil
}

// Twilio implements ports.SMS and ports.Voice.
type Twilio struct {
	BaseURL             string // https://api.twilio.com
	AccountSID          string
	AuthToken           string
	From                string
	MessagingServiceSID string
	HTTP                *http.Client
}

func (t *Twilio) client() *http.Client {
	if t.HTTP != nil {
		return t.HTTP
	}
	return &http.Client{Timeout: 15 * time.Second}
}

func (t *Twilio) endpoint(res string) string {
	return t.BaseURL + "/2010-04-01/Accounts/" + url.PathEscape(t.AccountSID) + "/" + res + ".json"
}

// Send implements ports.SMS.
func (t *Twilio) Send(ctx context.Context, to, text string) (string, error) {
	f := url.Values{"To": {to}, "Body": {text}}
	if t.MessagingServiceSID != "" {
		f.Set("MessagingServiceSid", t.MessagingServiceSID)
	} else {
		f.Set("From", t.From)
	}
	b, err := postForm(ctx, t.client(), "twilio", t.endpoint("Messages"), t.AccountSID, t.AuthToken, f)
	if err != nil {
		return "", err
	}
	var r struct {
		Sid string `json:"sid"`
	}
	_ = json.Unmarshal(b, &r)
	return r.Sid, nil
}

// TwiML builds the spoken message (repeated twice, Tamil or Indian English).
func TwiML(message, locale string) string {
	lang := "en-IN"
	if locale == "ta" {
		lang = "ta-IN"
	}
	var esc strings.Builder
	_ = xml.EscapeText(&esc, []byte(truncate(message, 500)))
	say := fmt.Sprintf(`<Say language="%s">%s</Say>`, lang, esc.String())
	return "<Response>" + say + `<Pause length="1"/>` + say + "</Response>"
}

// Call implements ports.Voice.
func (t *Twilio) Call(ctx context.Context, to, message, locale string) (string, error) {
	f := url.Values{"To": {to}, "From": {t.From}, "Twiml": {TwiML(message, locale)}, "Timeout": {"30"}}
	b, err := postForm(ctx, t.client(), "twilio", t.endpoint("Calls"), t.AccountSID, t.AuthToken, f)
	if err != nil {
		return "", err
	}
	var r struct {
		Sid string `json:"sid"`
	}
	_ = json.Unmarshal(b, &r)
	return r.Sid, nil
}

// Log is a development adapter that only logs (phone masked).
type Log struct{ L *slog.Logger }

// Send implements ports.SMS.
func (l Log) Send(_ context.Context, to, text string) (string, error) {
	l.L.Info("sms (log provider)", "to", logx.MaskPhone(to), "chars", len(text))
	return "log-" + ids.NewV4(), nil
}

// Call implements ports.Voice.
func (l Log) Call(_ context.Context, to, _, locale string) (string, error) {
	l.L.Info("voice call (log provider)", "to", logx.MaskPhone(to), "locale", locale)
	return "log-" + ids.NewV4(), nil
}

func truncate(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}
