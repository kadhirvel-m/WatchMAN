// Package whatsapp is a WhatsApp Cloud API (Graph API) client with error
// classification for retry/fallback decisions (N01, N02, N05).
package whatsapp

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/watchman/notifier/internal/ports"
)

// Client talks to graph.facebook.com.
type Client struct {
	BaseURL       string // e.g. https://graph.facebook.com/v21.0
	PhoneNumberID string
	Token         string
	HTTP          *http.Client
}

// New returns a client with timeouts.
func New(base, phoneID, token string) *Client {
	return &Client{BaseURL: strings.TrimSuffix(base, "/"), PhoneNumberID: phoneID, Token: token, HTTP: &http.Client{Timeout: 15 * time.Second}}
}

type apiError struct {
	Error struct {
		Message      string `json:"message"`
		Type         string `json:"type"`
		Code         int    `json:"code"`
		ErrorSubcode int    `json:"error_subcode"`
		ErrorData    struct {
			Details string `json:"details"`
		} `json:"error_data"`
	} `json:"error"`
}

// Classify maps a Graph API error to a ProviderError.
func Classify(status int, code int, msg string, retryAfter time.Duration) *ports.ProviderError {
	pe := &ports.ProviderError{Provider: "whatsapp", Code: strconv.Itoa(code), Message: msg, RetryAfter: retryAfter}
	switch {
	case status == http.StatusTooManyRequests || code == 130429 || code == 131048 || code == 131056 || code == 4 || code == 80007:
		if pe.RetryAfter == 0 {
			pe.RetryAfter = 30 * time.Second
		}
	case code == 131026:
		pe.Permanent, pe.Invalid = true, true
	case code == 131050:
		pe.Permanent, pe.OptedOut = true, true
	case code == 131047: // outside the 24 h window: template required
		pe.Permanent = true
	case code >= 132000 && code <= 132999: // template missing/paused/param mismatch
		pe.Permanent = true
	case code == 190 || code == 10 || code == 200 || code == 100 || code == 131008 || code == 131009 || code == 131051:
		pe.Permanent = true
	case status >= 500 || code == 131000 || code == 131016 || code == 1 || code == 2:
		// transient
	case status >= 400:
		pe.Permanent = true
	}
	return pe
}

func (c *Client) post(ctx context.Context, path string, body io.Reader, ctype string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/"+c.PhoneNumberID+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", ctype)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, &ports.ProviderError{Provider: "whatsapp", Code: "network", Message: err.Error()}
	}
	defer func() { _ = resp.Body.Close() }()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		var ae apiError
		_ = json.Unmarshal(b, &ae)
		ra, _ := strconv.Atoi(resp.Header.Get("Retry-After"))
		msg := ae.Error.Message
		if ae.Error.ErrorData.Details != "" {
			msg += ": " + ae.Error.ErrorData.Details
		}
		return nil, Classify(resp.StatusCode, ae.Error.Code, msg, time.Duration(ra)*time.Second)
	}
	return b, nil
}

func to(p string) string { return strings.TrimPrefix(p, "+") }

func (c *Client) send(ctx context.Context, payload map[string]any) (string, error) {
	payload["messaging_product"] = "whatsapp"
	payload["recipient_type"] = "individual"
	b, _ := json.Marshal(payload)
	out, err := c.post(ctx, "/messages", bytes.NewReader(b), "application/json")
	if err != nil {
		return "", err
	}
	var r struct {
		Messages []struct {
			ID string `json:"id"`
		} `json:"messages"`
	}
	if err := json.Unmarshal(out, &r); err != nil || len(r.Messages) == 0 {
		return "", &ports.ProviderError{Provider: "whatsapp", Code: "bad_response", Message: "no message id in response"}
	}
	return r.Messages[0].ID, nil
}

// SendTemplate implements ports.WhatsApp.
func (c *Client) SendTemplate(ctx context.Context, m ports.TemplateMessage) (string, error) {
	return c.send(ctx, templatePayload(m))
}

func templatePayload(m ports.TemplateMessage) map[string]any {
	var comps []any
	if m.HeaderType != "" && m.HeaderMediaID != "" {
		comps = append(comps, map[string]any{"type": "header", "parameters": []any{map[string]any{"type": m.HeaderType, m.HeaderType: map[string]any{"id": m.HeaderMediaID}}}})
	}
	if len(m.BodyParams) > 0 {
		ps := make([]any, len(m.BodyParams))
		for i, p := range m.BodyParams {
			ps[i] = map[string]any{"type": "text", "text": sanitizeParam(p)}
		}
		comps = append(comps, map[string]any{"type": "body", "parameters": ps})
	}
	for i, b := range m.Buttons {
		comps = append(comps, map[string]any{"type": "button", "sub_type": "quick_reply", "index": strconv.Itoa(i), "parameters": []any{map[string]any{"type": "payload", "payload": b.ID}}})
	}
	tpl := map[string]any{"name": m.Name, "language": map[string]any{"code": m.Language}}
	if len(comps) > 0 {
		tpl["components"] = comps
	}
	return map[string]any{"to": to(m.To), "type": "template", "template": tpl}
}

// sanitizeParam: template parameters may not contain newlines/tabs or 4+ spaces.
func sanitizeParam(s string) string {
	s = strings.NewReplacer("\n", " · ", "\t", " ").Replace(s)
	for strings.Contains(s, "    ") {
		s = strings.ReplaceAll(s, "    ", " ")
	}
	if strings.TrimSpace(s) == "" {
		return "-"
	}
	return s
}

// SendText implements ports.WhatsApp.
func (c *Client) SendText(ctx context.Context, toPhone, text string) (string, error) {
	return c.send(ctx, map[string]any{"to": to(toPhone), "type": "text", "text": map[string]any{"body": text, "preview_url": strings.Contains(text, "https://")}})
}

func trunc(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// SendButtons implements ports.WhatsApp (interactive reply buttons, max 3).
func (c *Client) SendButtons(ctx context.Context, toPhone, headerImageID, body, footer string, buttons []ports.Button) (string, error) {
	bs := []any{}
	for i, b := range buttons {
		if i == 3 {
			break
		}
		bs = append(bs, map[string]any{"type": "reply", "reply": map[string]any{"id": b.ID, "title": trunc(b.Title, 20)}})
	}
	in := map[string]any{"type": "button", "body": map[string]any{"text": trunc(body, 1024)}, "action": map[string]any{"buttons": bs}}
	if footer != "" {
		in["footer"] = map[string]any{"text": trunc(footer, 60)}
	}
	if headerImageID != "" {
		in["header"] = map[string]any{"type": "image", "image": map[string]any{"id": headerImageID}}
	}
	return c.send(ctx, map[string]any{"to": to(toPhone), "type": "interactive", "interactive": in})
}

// SendMedia implements ports.WhatsApp.
func (c *Client) SendMedia(ctx context.Context, toPhone, kind, mediaID, caption string) (string, error) {
	obj := map[string]any{"id": mediaID}
	if caption != "" && kind != "audio" {
		obj["caption"] = trunc(caption, 1024)
	}
	return c.send(ctx, map[string]any{"to": to(toPhone), "type": kind, kind: obj})
}

// UploadMedia implements ports.WhatsApp (multipart upload → media id).
func (c *Client) UploadMedia(ctx context.Context, data []byte, mime string) (string, error) {
	if len(data) == 0 {
		return "", &ports.ProviderError{Provider: "whatsapp", Code: "empty_media", Message: "empty media", Permanent: true}
	}
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	_ = w.WriteField("messaging_product", "whatsapp")
	_ = w.WriteField("type", mime)
	h := make(textproto.MIMEHeader)
	h.Set("Content-Disposition", `form-data; name="file"; filename="media"`)
	h.Set("Content-Type", mime)
	part, err := w.CreatePart(h)
	if err != nil {
		return "", err
	}
	_, _ = part.Write(data)
	_ = w.Close()
	out, err := c.post(ctx, "/media", &buf, w.FormDataContentType())
	if err != nil {
		return "", err
	}
	var r struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(out, &r); err != nil || r.ID == "" {
		return "", fmt.Errorf("whatsapp media upload: no id")
	}
	return r.ID, nil
}

// QualityRating reads the phone number's quality rating (GREEN, YELLOW, RED,
// UNKNOWN) from the Graph API for the wm_whatsapp_quality_rating gauge (R8).
func (c *Client) QualityRating(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/"+url.PathEscape(c.PhoneNumberID)+"?fields=quality_rating", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("quality rating: status %d", resp.StatusCode)
	}
	var out struct {
		QualityRating string `json:"quality_rating"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&out); err != nil {
		return "", err
	}
	return strings.ToUpper(out.QualityRating), nil
}

// QualityValue maps a rating to the gauge value (GREEN=2, YELLOW=1, RED=0, unknown=-1).
func QualityValue(r string) float64 {
	switch strings.ToUpper(r) {
	case "GREEN", "HIGH":
		return 2
	case "YELLOW", "MEDIUM":
		return 1
	case "RED", "LOW":
		return 0
	}
	return -1
}

// withContext threads a message under replyTo (WhatsApp "context").
func withContext(payload map[string]any, replyTo string) map[string]any {
	if replyTo != "" {
		payload["context"] = map[string]any{"message_id": replyTo}
	}
	return payload
}

// SendInteractive implements ports.WhatsAppRich: reply buttons (<= 3) or a
// list (<= 10 rows), optional image/video/text header and reply context.
func (c *Client) SendInteractive(ctx context.Context, m ports.InteractiveMessage) (string, error) {
	in := map[string]any{"body": map[string]any{"text": trunc(m.Body, 1024)}}
	if len(m.ListRows) > 0 {
		rows := []any{}
		for i, r := range m.ListRows {
			if i == 10 {
				break
			}
			row := map[string]any{"id": trunc(r.ID, 200), "title": trunc(r.Title, 24)}
			if r.Description != "" {
				row["description"] = trunc(r.Description, 72)
			}
			rows = append(rows, row)
		}
		label := m.ListButton
		if label == "" {
			label = "Actions"
		}
		in["type"] = "list"
		in["action"] = map[string]any{"button": trunc(label, 20), "sections": []any{map[string]any{"title": trunc(label, 24), "rows": rows}}}
	} else {
		bs := []any{}
		for i, b := range m.Buttons {
			if i == 3 {
				break
			}
			bs = append(bs, map[string]any{"type": "reply", "reply": map[string]any{"id": trunc(b.ID, 256), "title": trunc(b.Title, 20)}})
		}
		in["type"] = "button"
		in["action"] = map[string]any{"buttons": bs}
	}
	if m.Footer != "" {
		in["footer"] = map[string]any{"text": trunc(m.Footer, 60)}
	}
	switch m.HeaderType {
	case "image", "video":
		if m.HeaderMediaID != "" && len(m.ListRows) == 0 { // list headers are text-only
			in["header"] = map[string]any{"type": m.HeaderType, m.HeaderType: map[string]any{"id": m.HeaderMediaID}}
		}
	case "text":
		if m.HeaderText != "" {
			in["header"] = map[string]any{"type": "text", "text": trunc(m.HeaderText, 60)}
		}
	}
	return c.send(ctx, withContext(map[string]any{"to": to(m.To), "type": "interactive", "interactive": in}, m.ReplyTo))
}

// SendTextReply implements ports.WhatsAppRich.
func (c *Client) SendTextReply(ctx context.Context, toPhone, text, replyTo string) (string, error) {
	return c.send(ctx, withContext(map[string]any{"to": to(toPhone), "type": "text", "text": map[string]any{"body": text, "preview_url": strings.Contains(text, "https://")}}, replyTo))
}

// SendMediaReply implements ports.WhatsAppRich.
func (c *Client) SendMediaReply(ctx context.Context, toPhone, kind, mediaID, caption, replyTo string) (string, error) {
	obj := map[string]any{"id": mediaID}
	if caption != "" && kind != "audio" {
		obj["caption"] = trunc(caption, 1024)
	}
	return c.send(ctx, withContext(map[string]any{"to": to(toPhone), "type": kind, kind: obj}, replyTo))
}

// SendTemplateReply implements ports.WhatsAppRich (template with reply context).
func (c *Client) SendTemplateReply(ctx context.Context, m ports.TemplateMessage, replyTo string) (string, error) {
	return c.send(ctx, withContext(templatePayload(m), replyTo))
}
