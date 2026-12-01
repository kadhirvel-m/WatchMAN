package whatsapp

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

func TestVerifySignature(t *testing.T) {
	body := []byte(`{"object":"whatsapp_business_account"}`)
	m := hmac.New(sha256.New, []byte("secret"))
	m.Write(body)
	good := "sha256=" + hex.EncodeToString(m.Sum(nil))
	cases := map[string]bool{good: true, "sha256=00": false, "": false, "md5=abc": false, good[:len(good)-2] + "00": false}
	for h, want := range cases {
		if VerifySignature([]byte("secret"), body, h) != want {
			t.Errorf("%q", h)
		}
	}
	if VerifySignature(nil, body, good) {
		t.Fatal("empty secret must fail closed")
	}
	if !VerifyToken("abc", "abc") || VerifyToken("abc", "abd") || VerifyToken("", "") {
		t.Fatal("verify token")
	}
}

func TestParse(t *testing.T) {
	body := []byte(`{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[{"field":"messages","value":{"metadata":{"phone_number_id":"99"},
	"messages":[
	 {"from":"919800000010","id":"m1","timestamp":"1764594000","type":"text","text":{"body":"STOP"}},
	 {"from":"919800000010","id":"m2","timestamp":"1764594000","type":"audio","audio":{"id":"media-1"}},
	 {"from":"919800000010","id":"m3","timestamp":"1764594000","type":"button","button":{"payload":"ACK:abc","text":"OK"}},
	 {"from":"919800000010","id":"m4","timestamp":"1764594000","type":"interactive","interactive":{"type":"button_reply","button_reply":{"id":"FALSE:abc","title":"False"}}},
	 {"from":"919800000010","id":"m5","timestamp":"1764594000","type":"image","image":{"id":"img-1","caption":"look"}},
	 {"from":"919800000010","id":"m6","timestamp":"1764594000","type":"sticker"},
	 {"from":"abc","id":"m7","timestamp":"1764594000","type":"text","text":{"body":"spoof"}}],
	"statuses":[{"id":"wamid.x","status":"failed","timestamp":"1764594000","recipient_id":"919800000010","errors":[{"code":131026,"title":"undeliverable"}]}]}}]}]}`)
	msgs, sts, err := Parse(body)
	if err != nil {
		t.Fatal(err)
	}
	if len(msgs) != 6 {
		t.Fatalf("got %d messages", len(msgs))
	}
	want := []string{"text", "audio", "button", "button", "image", "unsupported"}
	for i, m := range msgs {
		if m.Type != want[i] || m.FromE164 != "+919800000010" {
			t.Errorf("%d: %+v", i, m)
		}
	}
	if msgs[1].AudioMediaID != "media-1" || msgs[3].ButtonPayload != "FALSE:abc" || msgs[4].ImageMediaID != "img-1" {
		t.Fatalf("%+v", msgs)
	}
	if len(sts) != 1 || sts[0].ErrorCode != 131026 {
		t.Fatalf("%+v", sts)
	}
	if _, _, err := Parse([]byte(`{"object":"page"}`)); err != ErrNotWhatsApp {
		t.Fatal("non whatsapp payload")
	}
}
