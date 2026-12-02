// Package whatsapp verifies and parses WhatsApp Cloud API webhooks.
package whatsapp

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"
)

// VerifySignature checks X-Hub-Signature-256 ("sha256=<hex>") over the raw body
// using the Meta app secret, in constant time.
func VerifySignature(appSecret []byte, body []byte, header string) bool {
	if len(appSecret) == 0 || !strings.HasPrefix(header, "sha256=") {
		return false
	}
	got, err := hex.DecodeString(strings.TrimPrefix(header, "sha256="))
	if err != nil || len(got) != sha256.Size {
		return false
	}
	m := hmac.New(sha256.New, appSecret)
	m.Write(body)
	return hmac.Equal(m.Sum(nil), got)
}

// VerifyToken compares the hub.verify_token in constant time.
func VerifyToken(expected, got string) bool {
	if expected == "" || got == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(expected), []byte(got)) == 1
}

// Message is a normalised inbound message.
type Message struct {
	WAMessageID   string
	FromE164      string
	Type          string // text | audio | button | image | interactive | unsupported
	Text          string
	AudioMediaID  string
	ImageMediaID  string
	AudioMime     string
	InteractiveID string // list / button reply id for type=interactive
	ButtonPayload string
	ContextID     string
	Timestamp     time.Time
	PhoneNumberID string
}

// Status is a delivery status callback for an outbound message.
type Status struct {
	WAMessageID   string
	Status        string // sent | delivered | read | failed
	RecipientE164 string
	ErrorCode     int
	ErrorTitle    string
	Timestamp     time.Time
}

type payload struct {
	Object string `json:"object"`
	Entry  []struct {
		ID      string `json:"id"`
		Changes []struct {
			Field string `json:"field"`
			Value struct {
				MessagingProduct string `json:"messaging_product"`
				Metadata         struct {
					PhoneNumberID string `json:"phone_number_id"`
				} `json:"metadata"`
				Messages []struct {
					From      string `json:"from"`
					ID        string `json:"id"`
					Timestamp string `json:"timestamp"`
					Type      string `json:"type"`
					Text      *struct {
						Body string `json:"body"`
					} `json:"text"`
					Audio *struct {
						ID       string `json:"id"`
						MimeType string `json:"mime_type"`
					} `json:"audio"`
					Voice *struct {
						ID       string `json:"id"`
						MimeType string `json:"mime_type"`
					} `json:"voice"`
					Image *struct {
						ID      string `json:"id"`
						Caption string `json:"caption"`
					} `json:"image"`
					Button *struct {
						Payload string `json:"payload"`
						Text    string `json:"text"`
					} `json:"button"`
					Interactive *struct {
						Type        string `json:"type"`
						ButtonReply *struct {
							ID    string `json:"id"`
							Title string `json:"title"`
						} `json:"button_reply"`
						ListReply *struct {
							ID    string `json:"id"`
							Title string `json:"title"`
						} `json:"list_reply"`
					} `json:"interactive"`
					Context *struct {
						ID string `json:"id"`
					} `json:"context"`
				} `json:"messages"`
				Statuses []struct {
					ID          string `json:"id"`
					Status      string `json:"status"`
					Timestamp   string `json:"timestamp"`
					RecipientID string `json:"recipient_id"`
					Errors      []struct {
						Code  int    `json:"code"`
						Title string `json:"title"`
					} `json:"errors"`
				} `json:"statuses"`
			} `json:"value"`
		} `json:"changes"`
	} `json:"entry"`
}

// ErrNotWhatsApp is returned for payloads of other Meta products.
var ErrNotWhatsApp = errors.New("not a whatsapp_business_account payload")

func ts(s string) time.Time {
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return time.Now().UTC()
	}
	return time.Unix(n, 0).UTC()
}

func e164(waID string) string {
	waID = strings.TrimPrefix(waID, "+")
	for _, c := range waID {
		if c < '0' || c > '9' {
			return ""
		}
	}
	if len(waID) < 8 || len(waID) > 15 || waID[0] == '0' {
		return ""
	}
	return "+" + waID
}

// Parse extracts messages and statuses from a webhook body.
func Parse(body []byte) ([]Message, []Status, error) {
	var p payload
	if err := json.Unmarshal(body, &p); err != nil {
		return nil, nil, err
	}
	if p.Object != "whatsapp_business_account" {
		return nil, nil, ErrNotWhatsApp
	}
	var msgs []Message
	var sts []Status
	for _, e := range p.Entry {
		for _, ch := range e.Changes {
			if ch.Field != "messages" {
				continue
			}
			v := ch.Value
			for _, m := range v.Messages {
				from := e164(m.From)
				if from == "" || m.ID == "" {
					continue
				}
				out := Message{WAMessageID: m.ID, FromE164: from, Timestamp: ts(m.Timestamp), PhoneNumberID: v.Metadata.PhoneNumberID}
				if m.Context != nil {
					out.ContextID = m.Context.ID
				}
				switch m.Type {
				case "text":
					out.Type = "text"
					if m.Text != nil {
						out.Text = m.Text.Body
					}
				case "audio", "voice":
					out.Type = "audio"
					if m.Audio != nil {
						out.AudioMediaID, out.AudioMime = m.Audio.ID, m.Audio.MimeType
					} else if m.Voice != nil {
						out.AudioMediaID, out.AudioMime = m.Voice.ID, m.Voice.MimeType
					}
				case "image":
					out.Type = "image"
					if m.Image != nil {
						out.ImageMediaID, out.Text = m.Image.ID, m.Image.Caption
					}
				case "button":
					out.Type = "button"
					if m.Button != nil {
						out.ButtonPayload, out.Text = m.Button.Payload, m.Button.Text
					}
				case "interactive":
					out.Type = "interactive"
					if m.Interactive != nil {
						if m.Interactive.ButtonReply != nil {
							out.Type = "button"
							out.ButtonPayload, out.Text = m.Interactive.ButtonReply.ID, m.Interactive.ButtonReply.Title
						} else if m.Interactive.ListReply != nil {
							out.InteractiveID, out.Text = m.Interactive.ListReply.ID, m.Interactive.ListReply.Title
						}
					}
				default:
					out.Type = "unsupported"
				}
				if len(out.Text) > 4096 {
					out.Text = out.Text[:4096]
				}
				msgs = append(msgs, out)
			}
			for _, s := range v.Statuses {
				st := Status{WAMessageID: s.ID, Status: s.Status, RecipientE164: e164(s.RecipientID), Timestamp: ts(s.Timestamp)}
				if len(s.Errors) > 0 {
					st.ErrorCode, st.ErrorTitle = s.Errors[0].Code, s.Errors[0].Title
				}
				sts = append(sts, st)
			}
		}
	}
	return msgs, sts, nil
}
