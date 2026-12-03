// Package httpapi is the inbound HTTP adapter: REST API /api/v1, webhooks,
// health and metrics endpoints.
package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/propagation"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/domain"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/tables"
)

// Options configures the HTTP adapter.
type Options struct {
	// RateStore shares rate limits across replicas (nil = per replica).
	RateStore           RateStore
	CORSOrigins         []string
	TrustedProxies      []*net.IPNet
	ClientIPHeader      string
	MaxBodyBytes        int64
	MaxUploadBytes      int64
	RateIPPerSec        float64
	RateIPBurst         int
	RatePrincipalPerSec float64
	RatePrincipalBurst  int
	AuthFailLimit       int
	AuthFailWindow      time.Duration
	AuthLockout         time.Duration
	RequestTimeout      time.Duration
	RequireMFAPlatform  bool
	WhatsAppVerifyToken string
	WhatsAppAppSecret   []byte
	RazorpaySecret      []byte
	Version             string
	// InternalTokens are accepted as Bearer on /internal/* (WM_INTERNAL_API_TOKEN,
	// and WM_MEDIA_FETCH_TOKEN for the media endpoint). Empty = /internal disabled.
	InternalToken   string
	MediaFetchToken string
}

// Server wires handlers to the application.
type Server struct {
	App     *app.App
	Reg     *app.Registry
	JWT     *JWTVerifier
	Opt     Options
	Log     *slog.Logger
	Ready   func(ctx context.Context) error
	ipLim   keyedLimiter
	prinLim keyedLimiter
	webLim  keyedLimiter
	// pubLim throttles public no-login links (verify, proof, live share) per IP;
	// intakeLim throttles privacy-request intake (DPDP signage QR) per IP.
	pubLim    keyedLimiter
	intakeLim keyedLimiter
	// mediaLim bounds the live/playback media proxy per IP (HLS fetches many fragments).
	mediaLim keyedLimiter
	// reconLim throttles camera reconnects per camera (1 per 30 s, burst 1).
	reconLim keyedLimiter
	lockout  *Lockout
	router   chi.Router
}

// New builds the server and its router.
func New(a *app.App, reg *app.Registry, v *JWTVerifier, opt Options, log *slog.Logger) *Server {
	if opt.MaxBodyBytes <= 0 {
		opt.MaxBodyBytes = 1 << 20
	}
	if opt.MaxUploadBytes <= 0 {
		opt.MaxUploadBytes = 20 << 20
	}
	if opt.RequestTimeout <= 0 {
		opt.RequestTimeout = 30 * time.Second
	}
	if opt.AuthFailLimit <= 0 {
		opt.AuthFailLimit = 10
	}
	if opt.AuthFailWindow <= 0 {
		opt.AuthFailWindow = 5 * time.Minute
	}
	if opt.AuthLockout <= 0 {
		opt.AuthLockout = 15 * time.Minute
	}
	if opt.RateIPPerSec <= 0 {
		opt.RateIPPerSec, opt.RateIPBurst = 20, 60
	}
	if opt.RatePrincipalPerSec <= 0 {
		opt.RatePrincipalPerSec, opt.RatePrincipalBurst = 10, 40
	}
	s := &Server{App: a, Reg: reg, JWT: v, Opt: opt, Log: log, lockout: NewLockout(opt.AuthFailLimit, opt.AuthFailWindow, opt.AuthLockout)}
	s.ipLim = s.limiter("ip", opt.RateIPPerSec, opt.RateIPBurst)
	s.prinLim = s.limiter("principal", opt.RatePrincipalPerSec, opt.RatePrincipalBurst)
	s.webLim = s.limiter("webhook", 50, 200)
	s.pubLim = s.limiter("public_link", 1, 20)
	s.intakeLim = s.limiter("privacy_intake", 1.0/60, 5)
	s.mediaLim = s.limiter("media", 60, 300)
	s.reconLim = s.limiter("camera_reconnect", 1.0/30, 1)
	s.router = s.routes()
	return s
}

// limiter returns a per-replica limiter, or one shared across replicas when
// Options.RateStore is set (WM_RATE_LIMIT_BACKEND=nats) with local fallback.
func (s *Server) limiter(scope string, rps float64, burst int) keyedLimiter {
	if s.Opt.RateStore == nil {
		return NewLimiter(rps, burst)
	}
	sl := NewSharedLimiter(s.Opt.RateStore, scope, rps, burst)
	sl.OnFallback = func(scope string, err error) {
		if s.App != nil && s.App.Metrics != nil {
			s.App.Metrics.RateFallbacks.WithLabelValues(scope).Inc()
		}
		s.Log.Warn("shared rate limit unavailable; using local limits", "scope", scope, "err", err)
	}
	return sl
}

// Handler returns the root handler.
func (s *Server) Handler() http.Handler { return s.router }

// Janitor evicts idle limiter keys until ctx is done.
func (s *Server) Janitor(ctx context.Context) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.ipLim.Evict()
			s.prinLim.Evict()
			s.webLim.Evict()
			s.pubLim.Evict()
			s.intakeLim.Evict()
			s.mediaLim.Evict()
			s.reconLim.Evict()
		}
	}
}

// ---------------------------------------------------------------------------
// response helpers

type ctxKey int

const (
	keyReqID ctxKey = iota
	keyIP
)

func reqID(ctx context.Context) string { s, _ := ctx.Value(keyReqID).(string); return s }

// ClientIP returns the resolved client IP.
func ClientIP(ctx context.Context) string { s, _ := ctx.Value(keyIP).(string); return s }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(true)
	_ = enc.Encode(v)
}

func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	p := problem.From(err, r.URL.Path, telemetry.TraceID(r.Context()))
	if p.Status >= 500 {
		logx.From(r.Context()).ErrorContext(r.Context(), "request failed", "status", p.Status, "path", r.URL.Path, "err", err)
	}
	if p.Status == http.StatusTooManyRequests {
		w.Header().Set("Retry-After", "60")
	}
	if p.Status == http.StatusServiceUnavailable {
		w.Header().Set("Retry-After", "5")
	}
	problem.Write(w, p)
}

func readBody(w http.ResponseWriter, r *http.Request, max int64) ([]byte, error) {
	r.Body = http.MaxBytesReader(w, r.Body, max)
	b, err := io.ReadAll(r.Body)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return nil, &problem.Error{Kind: problem.KindTooLarge, Code: "body_too_large", Detail: fmt.Sprintf("request body exceeds %d bytes", max)}
		}
		return nil, problem.Validation("invalid_body", "could not read request body")
	}
	return b, nil
}

func (s *Server) jsonBody(w http.ResponseWriter, r *http.Request) ([]byte, error) {
	if ct := r.Header.Get("Content-Type"); ct != "" && !strings.HasPrefix(ct, "application/json") && !strings.HasPrefix(ct, "application/merge-patch+json") {
		return nil, &problem.Error{Kind: problem.KindValidation, Code: "unsupported_media_type", Detail: "Content-Type must be application/json"}
	}
	return readBody(w, r, s.Opt.MaxBodyBytes)
}

// ---------------------------------------------------------------------------
// middleware

type statusWriter struct {
	http.ResponseWriter
	status int
	n      int
}

func (w *statusWriter) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(b)
	w.n += n
	return n, err
}

// Flush lets streaming handlers (media proxy) push each chunk.
func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Unwrap exposes the underlying writer to http.ResponseController.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (s *Server) clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	if ip != nil && s.Opt.ClientIPHeader != "" {
		for _, n := range s.Opt.TrustedProxies {
			if n.Contains(ip) {
				if h := strings.TrimSpace(strings.Split(r.Header.Get(s.Opt.ClientIPHeader), ",")[0]); net.ParseIP(h) != nil {
					return h
				}
				break
			}
		}
	}
	return host
}

func (s *Server) base(next http.Handler) http.Handler {
	tracer := telemetry.Tracer("gateway/http")
	prop := otel.GetTextMapPropagator()
	if prop == nil {
		prop = propagation.TraceContext{}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rid := r.Header.Get("X-Request-Id")
		if rid == "" || len(rid) > 64 {
			rid = ids.NewV4()
		}
		ip := s.clientIP(r)
		ctx := prop.Extract(r.Context(), propagation.HeaderCarrier(r.Header))
		ctx, span := tracer.Start(ctx, r.Method+" "+r.URL.Path)
		defer span.End()
		ctx = context.WithValue(ctx, keyReqID, rid)
		ctx = context.WithValue(ctx, keyIP, ip)
		ctx = app.WithRequestMeta(ctx, app.RequestMeta{IP: ip, UserAgent: r.UserAgent(), RequestID: rid})
		log := s.Log.With("request_id", rid, "trace_id", telemetry.TraceID(ctx))
		ctx = logx.With(ctx, log)
		sw := &statusWriter{ResponseWriter: w}
		h := sw.Header()
		h.Set("X-Request-Id", rid)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		h.Set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		h.Set("Cross-Origin-Resource-Policy", "same-site")
		defer func() {
			if rec := recover(); rec != nil {
				log.ErrorContext(ctx, "panic", "panic", fmt.Sprint(rec), "stack", string(debug.Stack()))
				if sw.status == 0 {
					s.fail(sw, r.WithContext(ctx), problem.Internal(fmt.Errorf("panic")))
				}
			}
			route := chi.RouteContext(ctx)
			pattern := r.URL.Path
			if route != nil && route.RoutePattern() != "" {
				pattern = route.RoutePattern()
			}
			st := sw.status
			if st == 0 {
				st = 200
			}
			span.SetAttributes(attribute.String("http.route", pattern), attribute.Int("http.status_code", st))
			s.App.Metrics.HTTPRequests.WithLabelValues(pattern, r.Method, strconv.Itoa(st)).Inc()
			s.App.Metrics.HTTPDuration.WithLabelValues(pattern, r.Method).Observe(time.Since(start).Seconds())
			if pattern != "/healthz" && pattern != "/readyz" && pattern != "/metrics" {
				log.InfoContext(ctx, "http", "method", r.Method, "route", pattern, "status", st, "bytes", sw.n, "duration_ms", time.Since(start).Milliseconds())
			}
		}()
		next.ServeHTTP(sw, r.WithContext(ctx))
	})
}

func (s *Server) cors(next http.Handler) http.Handler {
	allowed := map[string]bool{}
	for _, o := range s.Opt.CORSOrigins {
		allowed[o] = true
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && allowed[origin] {
			h := w.Header()
			h.Set("Access-Control-Allow-Origin", origin)
			h.Set("Vary", "Origin")
			h.Set("Access-Control-Allow-Credentials", "true")
			h.Set("Access-Control-Expose-Headers", "X-Request-Id, ETag, Location, Retry-After")
			if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
				h.Set("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
				h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key, If-Match, X-API-Key, X-Request-Id, X-WM-Tenant-Id, X-WM-View-As, X-WM-Client, traceparent")
				h.Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		} else if r.Method == http.MethodOptions && origin != "" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) ipRateLimit(l keyedLimiter, scope string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ip := ClientIP(r.Context())
			if !l.AllowCtx(r.Context(), scope+":"+ip) {
				s.App.Metrics.RateLimited.WithLabelValues(scope).Inc()
				s.fail(w, r, &problem.Error{Kind: problem.KindRateLimited, Code: "rate_limited", Detail: "too many requests"})
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func (s *Server) timeout(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), s.Opt.RequestTimeout)
		defer cancel()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// authenticate resolves the principal from a Bearer JWT or X-API-Key.
// Repeated failures from one IP lock it out (P07).
func (s *Server) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		ip := ClientIP(ctx)
		if s.lockout.Blocked(ip) {
			s.App.Metrics.RateLimited.WithLabelValues("auth_lockout").Inc()
			s.fail(w, r, &problem.Error{Kind: problem.KindRateLimited, Code: "auth_locked", Detail: "too many failed authentication attempts; try again later"})
			return
		}
		fail := func(reason string, err error) {
			s.App.Metrics.AuthFailures.WithLabelValues(reason).Inc()
			if s.lockout.Fail(ip) {
				logx.From(ctx).WarnContext(ctx, "auth lockout", "ip", ip)
			}
			var pe *problem.Error
			if errors.As(err, &pe) && pe.Kind == problem.KindUnavailable {
				s.fail(w, r, err)
				return
			}
			w.Header().Set("WWW-Authenticate", `Bearer realm="watchman"`)
			s.fail(w, r, problem.Unauthorized("invalid or expired credentials"))
		}
		var p *domain.Principal
		if key := r.Header.Get("X-API-Key"); key != "" {
			pr, err := s.App.AuthenticateAPIKey(ctx, key, ip)
			if err != nil {
				var pe *problem.Error
				if errors.As(err, &pe) && pe.Kind == problem.KindForbidden {
					s.fail(w, r, err)
					return
				}
				fail("api_key", err)
				return
			}
			p = pr
		} else {
			authz := r.Header.Get("Authorization")
			tok, ok := strings.CutPrefix(authz, "Bearer ")
			if !ok || tok == "" {
				w.Header().Set("WWW-Authenticate", `Bearer realm="watchman"`)
				s.fail(w, r, problem.Unauthorized("missing bearer token or X-API-Key"))
				return
			}
			claims, err := s.JWT.Verify(ctx, strings.TrimSpace(tok))
			if err != nil {
				fail("jwt", err)
				return
			}
			if revoked, err := s.App.TokenRevoked(ctx, firstNonEmpty(claims.SessionID, claims.ID)); err != nil {
				s.fail(w, r, problem.Unavailable("auth store unavailable", err))
				return
			} else if revoked {
				fail("revoked", nil)
				return
			}
			pr, err := s.App.LoadPrincipal(ctx, claims.Subject)
			if err != nil {
				fail("principal", err)
				return
			}
			pr.Email, pr.SessionID = claims.Email, claims.SessionID
			pr.MFAVerified = claims.AAL == "aal2"
			if claims.IssuedAt != nil {
				pr.IssuedAt = claims.IssuedAt.Time
			}
			s.App.TouchSession(ctx, pr, r.UserAgent(), ip) // GET /me/sessions (throttled to 1 write / 5 min / session)
			if s.Opt.RequireMFAPlatform && pr.HasPlatformRole() && !pr.MFAVerified {
				s.fail(w, r, &problem.Error{Kind: problem.KindForbidden, Code: "mfa_required", Detail: "WatchMAN staff accounts must sign in with MFA (TOTP)"})
				return
			}
			p = pr
		}
		s.lockout.Success(ip)
		if va := r.Header.Get("X-WM-View-As"); va != "" {
			// R7: support read-only view-as (platform:impersonate, audited at start).
			if p.Method == domain.AuthAPIKey {
				s.fail(w, r, problem.Forbidden("X-WM-View-As requires a staff user session"))
				return
			}
			target, v, err := s.App.ResolveViewAs(ctx, p, va)
			if err != nil {
				s.fail(w, r, err)
				return
			}
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				s.fail(w, r, &problem.Error{Kind: problem.KindForbidden, Code: "view_as_read_only", Detail: "view-as sessions are read-only"})
				return
			}
			ctx = logx.With(ctx, logx.From(ctx).With("impersonation_id", v.ID, "impersonated_user_id", v.TargetID, "actor_user_id", p.UserID))
			w.Header().Set("X-WM-View-As-User", v.TargetID)
			p = target
		}
		key := "u:" + p.UserID
		if p.Method == domain.AuthAPIKey {
			key = "k:" + p.APIKeyID
		}
		if !s.prinLim.AllowCtx(ctx, key) {
			s.App.Metrics.RateLimited.WithLabelValues("principal").Inc()
			s.fail(w, r, &problem.Error{Kind: problem.KindRateLimited, Code: "rate_limited", Detail: "too many requests"})
			return
		}
		next.ServeHTTP(w, r.WithContext(app.WithPrincipal(ctx, p)))
	})
}

// activeTenant applies the X-WM-Tenant-Id header (R7): it becomes the
// tenant_id query parameter when none is given; a conflicting tenant_id is 422.
func (s *Server) activeTenant(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := strings.TrimSpace(r.Header.Get("X-WM-Tenant-Id"))
		if h == "" {
			next.ServeHTTP(w, r)
			return
		}
		n, err := ids.Normalize(h)
		if err != nil {
			s.fail(w, r, problem.Validation("tenant_id", "X-WM-Tenant-Id must be a UUID"))
			return
		}
		q := r.URL.Query()
		if cur := q.Get("tenant_id"); cur != "" && !strings.EqualFold(cur, n) {
			s.fail(w, r, problem.Validation("tenant_id", "tenant_id query parameter conflicts with X-WM-Tenant-Id"))
			return
		}
		q.Set("tenant_id", n)
		r2 := r.Clone(r.Context())
		r2.URL.RawQuery = q.Encode()
		next.ServeHTTP(w, r2)
	})
}

// internalAuth guards /internal/* with a shared bearer token (contract v1.1 R5),
// compared in constant time. Without a configured token the endpoints are off.
func (s *Server) internalAuth(tokens ...string) func(http.Handler) http.Handler {
	var allowed [][]byte
	for _, t := range tokens {
		if t != "" {
			allowed = append(allowed, []byte(t))
		}
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if len(allowed) == 0 {
				s.fail(w, r, problem.Unavailable("internal API disabled (WM_INTERNAL_API_TOKEN not set)", nil))
				return
			}
			tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
			valid := false
			if ok {
				for _, a := range allowed {
					if subtle.ConstantTimeCompare([]byte(strings.TrimSpace(tok)), a) == 1 {
						valid = true
					}
				}
			}
			if !valid {
				s.App.Metrics.AuthFailures.WithLabelValues("internal_token").Inc()
				w.Header().Set("WWW-Authenticate", `Bearer realm="watchman-internal"`)
				s.fail(w, r, problem.Unauthorized("invalid internal token"))
				return
			}
			next.ServeHTTP(w, r.WithContext(app.WithPrincipal(r.Context(), app.SystemPrincipal())))
		})
	}
}

func firstNonEmpty(xs ...string) string {
	for _, x := range xs {
		if x != "" {
			return x
		}
	}
	return ""
}

// idempotency replays responses for repeated POSTs with the same
// Idempotency-Key (24 h, scoped to actor + path; 422 on body mismatch).
func (s *Server) idempotency(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Idempotency-Key")
		if r.Method != http.MethodPost || key == "" {
			next.ServeHTTP(w, r)
			return
		}
		if len(key) < 8 || len(key) > 255 {
			s.fail(w, r, problem.Validation("idempotency_key", "Idempotency-Key must be 8..255 characters"))
			return
		}
		ctx := r.Context()
		body, err := readBody(w, r, s.Opt.MaxUploadBytes)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		h := sha256.Sum256(append([]byte(r.Method+" "+r.URL.RequestURI()+"\n"), body...))
		hash := hex.EncodeToString(h[:])
		p := app.PrincipalFrom(ctx)
		actor := p.UserID
		if actor == "" {
			actor = p.APIKeyID
		}
		sys := app.WithPrincipal(ctx, app.SystemPrincipal())
		q := ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "key", Op: ports.OpEq, Val: key}, {Col: "actor_id", Op: ports.OpEq, Val: actor},
			{Col: "path", Op: ports.OpEq, Val: r.URL.Path}, {Col: "expires_at", Op: ports.OpGt, Val: s.App.Now()}}, Limit: 1}
		rows, err := s.App.Store.Find(sys, tables.IdempotencyKeys, q)
		if err != nil {
			s.fail(w, r, s.App.StoreErr(err, "idempotency"))
			return
		}
		if len(rows) == 1 {
			rec := rows[0]
			if rec.Str("request_hash") != hash {
				s.fail(w, r, problem.Validation("idempotency_mismatch", "Idempotency-Key was used with a different request"))
				return
			}
			if rec["response_status"] == nil {
				s.fail(w, r, problem.Conflict("idempotency_in_progress", "a request with this Idempotency-Key is still in progress"))
				return
			}
			w.Header().Set("Idempotent-Replayed", "true")
			writeJSON(w, int(rec.Int("response_status")), rec["response_body"])
			return
		}
		row := ports.Row{"key": key, "method": r.Method, "path": r.URL.Path, "request_hash": hash, "locked_until": s.App.Now().Add(time.Minute), "expires_at": s.App.Now().Add(24 * time.Hour)}
		if ids.Valid(actor) {
			row["actor_id"] = actor
		}
		if p.APIKeyTenant != "" {
			row["tenant_id"] = p.APIKeyTenant
		}
		saved, _, err := s.App.Store.Insert(sys, tables.IdempotencyKeys, row, ports.InsertOpts{})
		if err != nil {
			s.fail(w, r, s.App.StoreErr(err, "idempotency"))
			return
		}
		rec := &recorder{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		set := ports.Row{"response_status": int64(rec.status), "locked_until": nil}
		var bodyJSON any
		if json.Unmarshal(rec.buf.Bytes(), &bodyJSON) == nil {
			set["response_body"] = bodyJSON
		}
		if rec.status >= 500 {
			_, _ = s.App.Store.Delete(sys, tables.IdempotencyKeys, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: saved["id"]}}}, false)
			return
		}
		_, _ = s.App.Store.Update(sys, tables.IdempotencyKeys, ports.Query{AllTenants: true, Filters: []ports.Filter{{Col: "id", Op: ports.OpEq, Val: saved["id"]}}}, set)
	})
}

type recorder struct {
	http.ResponseWriter
	status int
	buf    bytes.Buffer
}

func (r *recorder) WriteHeader(c int) { r.status = c; r.ResponseWriter.WriteHeader(c) }
func (r *recorder) Write(b []byte) (int, error) {
	if r.status == 0 {
		r.status = 200
	}
	if r.buf.Len() < 1<<20 {
		r.buf.Write(b)
	}
	return r.ResponseWriter.Write(b)
}
