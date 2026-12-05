// Package logx configures structured JSON logging per contracts/README.md §0.
package logx

import (
	"context"
	"io"
	"log/slog"
	"os"
	"regexp"
	"strings"
	"time"
)

type ctxKey struct{}

// New builds a JSON slog logger with `ts`, `level`, `service`, `msg` keys.
func New(service, level string, w io.Writer) *slog.Logger {
	if w == nil {
		w = os.Stdout
	}
	var lv slog.Level
	switch strings.ToLower(level) {
	case "debug":
		lv = slog.LevelDebug
	case "warn":
		lv = slog.LevelWarn
	case "error":
		lv = slog.LevelError
	default:
		lv = slog.LevelInfo
	}
	h := slog.NewJSONHandler(w, &slog.HandlerOptions{Level: lv, ReplaceAttr: func(_ []string, a slog.Attr) slog.Attr {
		switch a.Key {
		case slog.TimeKey:
			a.Key = "ts"
			if t, ok := a.Value.Any().(time.Time); ok {
				a.Value = slog.StringValue(t.UTC().Format("2006-01-02T15:04:05.000Z07:00"))
			}
		case slog.LevelKey:
			a.Value = slog.StringValue(strings.ToLower(a.Value.String()))
		}
		if isSensitiveKey(a.Key) {
			return slog.String(a.Key, "[REDACTED]")
		}
		if a.Value.Kind() == slog.KindString {
			v := a.Value.String()
			if isPhoneKey(a.Key) {
				return slog.String(a.Key, MaskPhone(v))
			}
			if phoneRe.MatchString(v) {
				// Provider errors and free text can echo recipients (contracts §0: last 4 only).
				return slog.String(a.Key, ScrubPhones(v))
			}
		}
		return a
	}})
	return slog.New(h).With("service", service)
}

func isSensitiveKey(k string) bool {
	k = strings.ToLower(k)
	for _, s := range []string{"password", "secret", "token", "authorization", "api_key", "apikey", "credential"} {
		if strings.Contains(k, s) {
			return true
		}
	}
	return false
}

func isPhoneKey(k string) bool {
	k = strings.ToLower(k)
	return strings.Contains(k, "phone") || strings.Contains(k, "msisdn") || k == "wa_id"
}

// phoneRe matches E.164-like numbers (+ and 10–15 digits, or a bare Indian
// mobile number with country code).
var phoneRe = regexp.MustCompile(`\+[1-9][0-9]{9,14}|\b91[6-9][0-9]{9}\b`)

// ScrubPhones masks every phone-number-like sequence in s to its last 4 digits.
func ScrubPhones(s string) string {
	return phoneRe.ReplaceAllStringFunc(s, MaskPhone)
}

// MaskPhone masks an E.164 number to its last 4 digits (contracts §0).
func MaskPhone(p string) string {
	if len(p) <= 4 {
		return "****"
	}
	return strings.Repeat("*", len(p)-4) + p[len(p)-4:]
}

// With stores a logger in ctx.
func With(ctx context.Context, l *slog.Logger) context.Context {
	return context.WithValue(ctx, ctxKey{}, l)
}

// From returns the ctx logger or slog.Default.
func From(ctx context.Context) *slog.Logger {
	if l, ok := ctx.Value(ctxKey{}).(*slog.Logger); ok && l != nil {
		return l
	}
	return slog.Default()
}

// Safe strips CR and LF from a user-influenced value before it is logged, so
// a crafted value cannot forge additional log lines in text sinks (CWE-117).
// The JSON handler already escapes control characters; this keeps the value
// safe for any handler and makes the intent explicit at the call site.
func Safe(s string) string {
	s = strings.ReplaceAll(s, "\n", "")
	return strings.ReplaceAll(s, "\r", "")
}

// SafeErr is Safe applied to err.Error(); a nil error logs as "".
func SafeErr(err error) string {
	if err == nil {
		return ""
	}
	return Safe(err.Error())
}
