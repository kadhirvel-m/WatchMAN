// Package httpapi serves the notifier's HTTP surface: /healthz, /readyz,
// /metrics and the internal API (Bearer WM_INTERNAL_API_TOKEN):
// /internal/v1/ops-alerts (contract v1.1 R5/R8) and /internal/v1/shares/whatsapp
// (v1.2.1 shipment proof template), with per-route metrics.
package httpapi

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/watchman/notifier/internal/engine"
	"github.com/watchman/notifier/internal/opsalert"
	"github.com/watchman/notifier/internal/platform/telemetry"
	"github.com/watchman/notifier/internal/ports"
)

// Server holds the HTTP dependencies.
type Server struct {
	Version       string
	InternalToken string
	Ready         func(ctx context.Context) error
	Ops           *opsalert.Relay
	Metrics       *telemetry.Metrics
	// Shares sends shipment proofs (nil: 503).
	Shares ShareSender
}

// ShareSender is the engine's shipment-proof sender.
type ShareSender interface {
	SendShipmentProof(ctx context.Context, raw []byte) (engine.ShareResult, error)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(c int) {
	if s.status == 0 {
		s.status = c
	}
	s.ResponseWriter.WriteHeader(c)
}

// Handler returns the root handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]any{"status": "ok", "version": s.Version})
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if s.Ready != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
			defer cancel()
			if err := s.Ready(ctx); err != nil {
				writeJSON(w, 503, map[string]any{"status": "unavailable", "error": err.Error()})
				return
			}
		}
		writeJSON(w, 200, map[string]any{"status": "ready"})
	})
	mux.Handle("GET /metrics", s.Metrics.Handler())
	mux.Handle("POST /internal/v1/ops-alerts", s.internal(http.HandlerFunc(s.opsAlerts)))
	mux.Handle("POST /internal/v1/shares/whatsapp", s.internal(http.HandlerFunc(s.shareWhatsApp)))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w}
		_, pattern := mux.Handler(r)
		if pattern == "" {
			pattern = "unmatched"
		}
		if i := strings.IndexByte(pattern, ' '); i >= 0 {
			pattern = pattern[i+1:]
		}
		mux.ServeHTTP(sw, r)
		st := sw.status
		if st == 0 {
			st = 200
		}
		s.Metrics.HTTPRequests.WithLabelValues(pattern, r.Method, strconv.Itoa(st)).Inc()
		s.Metrics.HTTPDuration.WithLabelValues(pattern, r.Method).Observe(time.Since(start).Seconds())
	})
}

func problem(w http.ResponseWriter, status int, code, detail string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"type": "about:blank", "title": http.StatusText(status), "status": status, "code": code, "detail": detail})
}

func (s *Server) internal(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.InternalToken == "" {
			problem(w, 503, "internal_disabled", "WM_INTERNAL_API_TOKEN not configured")
			return
		}
		tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || subtle.ConstantTimeCompare([]byte(strings.TrimSpace(tok)), []byte(s.InternalToken)) != 1 {
			w.Header().Set("WWW-Authenticate", `Bearer realm="watchman-internal"`)
			problem(w, 401, "unauthorized", "invalid internal token")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) opsAlerts(w http.ResponseWriter, r *http.Request) {
	if s.Ops == nil {
		problem(w, 503, "ops_relay_disabled", "ops alert relay not configured")
		return
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		problem(w, 413, "body_too_large", "payload exceeds 1 MiB")
		return
	}
	res, err := s.Ops.Handle(r.Context(), b)
	switch {
	case errors.Is(err, opsalert.ErrInvalid):
		problem(w, 400, "invalid_payload", err.Error())
	case errors.Is(err, opsalert.ErrUndelivered):
		w.Header().Set("Retry-After", "30")
		writeJSON(w, 503, res)
	case err != nil:
		problem(w, 503, "unavailable", "state store unavailable")
	default:
		writeJSON(w, 200, res)
	}
}

func (s *Server) shareWhatsApp(w http.ResponseWriter, r *http.Request) {
	if s.Shares == nil {
		problem(w, 503, "shares_disabled", "whatsapp shares not configured")
		return
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil {
		problem(w, 413, "body_too_large", "payload exceeds 64 KiB")
		return
	}
	res, err := s.Shares.SendShipmentProof(r.Context(), b)
	if pe, ok := ports.AsProviderError(err); ok {
		problem(w, 502, "provider_error", "WhatsApp rejected the message: "+pe.Code)
		return
	}
	switch {
	case errors.Is(err, engine.ErrShareInvalid):
		problem(w, 400, "invalid_payload", err.Error())
	case errors.Is(err, engine.ErrShareUnavailable):
		problem(w, 503, "whatsapp_unavailable", err.Error())
	case err != nil:
		problem(w, 502, "send_failed", "could not send the WhatsApp message")
	default:
		writeJSON(w, 200, res)
	}
}
