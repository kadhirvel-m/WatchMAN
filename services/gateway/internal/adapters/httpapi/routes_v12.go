package httpapi

// Contract v1.2 plumbing shared by routes_ui2.go and routes_backlog.go: the
// app.Req envelope (validated JSON body, query, If-Match, client IP), public
// no-login links with per-IP limits, the internal control endpoint and the
// live / playback media proxy to the owning stream-gateway shard.

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
)

// v12Req builds the request envelope; the body is validated against v (nil: no body).
func (s *Server) v12Req(w http.ResponseWriter, r *http.Request, v *schema.Validator) (app.Req, error) {
	req := app.Req{Tenant: tenantQ(r), ID: chi.URLParam(r, "id"), SubID: chi.URLParam(r, "session_id"), Q: queryMap(r),
		IfMatch: r.Header.Get("If-Match"), IP: ClientIP(r.Context()), UA: r.UserAgent()}
	if j := chi.URLParam(r, "job_id"); j != "" {
		// /staff/{id}/face-templates/jobs/{job_id}: the job is the subject, the parent id goes to SubID
		if req.ID != "" && req.SubID == "" {
			req.SubID = req.ID
		}
		req.ID = j
	}
	if v == nil {
		return req, nil
	}
	raw, err := readBody(w, r, s.Opt.MaxBodyBytes)
	if err != nil {
		return req, err
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		raw = []byte("{}")
	}
	m, err := v.ValidateJSON(raw)
	if err != nil {
		return req, err
	}
	req.Body = m
	return req, nil
}

// v12 wires a typed handler to a route: compiled body schema, envelope, status.
func (s *Server) v12(rt Route, f func(ctx context.Context, r app.Req) (any, error)) Route {
	var v *schema.Validator
	if rt.Request != nil {
		v = schema.MustCompile(rt.Request)
	}
	st := rt.Status
	if st == 0 {
		st = http.StatusOK
	}
	rt.Stub = false
	rt.h = s.h(func(w http.ResponseWriter, r *http.Request) (any, error) {
		req, err := s.v12Req(w, r, v)
		if err != nil {
			return nil, err
		}
		return f(r.Context(), req)
	}, st)
	return rt
}

// m adapts handlers returning a map.
func m(f func(context.Context, app.Req) (map[string]any, error)) func(context.Context, app.Req) (any, error) {
	return func(ctx context.Context, r app.Req) (any, error) {
		out, err := f(ctx, r)
		if err != nil {
			return nil, err
		}
		return out, nil
	}
}

// row adapts handlers returning a versioned row (ETag).
func row(f func(context.Context, app.Req) (ports.Row, error)) func(context.Context, app.Req) (any, error) {
	return func(ctx context.Context, r app.Req) (any, error) {
		out, err := f(ctx, r)
		if err != nil {
			return nil, err
		}
		return out, nil
	}
}

// none adapts 204 handlers.
func none(f func(context.Context, app.Req) error) func(context.Context, app.Req) (any, error) {
	return func(ctx context.Context, r app.Req) (any, error) { return nil, f(ctx, r) }
}

// allowIP applies a per-IP limiter inside a handler (problem+json 429).
func (s *Server) allowIP(r *http.Request, l keyedLimiter, scope string) error {
	if l == nil {
		return nil
	}
	if !l.AllowCtx(r.Context(), scope+":"+ClientIP(r.Context())) {
		s.App.Metrics.RateLimited.WithLabelValues(scope).Inc()
		return &problem.Error{Kind: problem.KindRateLimited, Code: "rate_limited", Detail: "too many requests"}
	}
	return nil
}

// ---------------------------------------------------------------------------
// internal control endpoint

// internalActions is POST /internal/v1/actions (ai-brain / notifier). The
// internal group accepts the media-fetch token too; actions need the full
// internal API token.
func (s *Server) internalActions(w http.ResponseWriter, r *http.Request) {
	tok, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if s.Opt.InternalToken == "" || subtle.ConstantTimeCompare([]byte(strings.TrimSpace(tok)), []byte(s.Opt.InternalToken)) != 1 {
		s.App.Metrics.AuthFailures.WithLabelValues("internal_action_token").Inc()
		s.fail(w, r, problem.Forbidden("actions need WM_INTERNAL_API_TOKEN"))
		return
	}
	raw, err := readBody(w, r, 256<<10)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out, err := s.App.ExecuteAction(r.Context(), r.Header.Get("X-WM-Tenant-Id"), r.Header.Get("Idempotency-Key"), raw)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// ---------------------------------------------------------------------------
// media proxy: /media/{camera_id}/{token}/* -> owning shard /v1/media/...
// The upstream host comes from configuration only (no SSRF); the token is the
// stream-gateway HMAC media token (verified by the shard). The gateway checks
// its shape, camera and expiry first so junk never reaches a shard.

var mediaQueryKeys = map[string]bool{"_HLS_msn": true, "_HLS_part": true, "fps": true, "width": true}

var mediaRespHeaders = []string{"Content-Type", "Content-Length", "Cache-Control", "Content-Disposition", "Content-Range", "Accept-Ranges", "X-WM-Stale", "X-WM-Frame-Ts", "Last-Modified", "ETag"}

var mediaClient = &http.Client{Transport: &http.Transport{Proxy: nil, MaxIdleConnsPerHost: 64, ResponseHeaderTimeout: 20 * time.Second, IdleConnTimeout: 90 * time.Second},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func mediaTokenOK(tok, cameraID string, now time.Time) bool {
	if len(tok) > 2048 || strings.ContainsAny(tok, "/?#%\\ ") {
		return false
	}
	enc, sig, ok := strings.Cut(tok, ".")
	if !ok || sig == "" {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(enc)
	if err != nil {
		return false
	}
	var c struct {
		K   string `json:"k"`
		C   string `json:"c"`
		Exp int64  `json:"exp"`
	}
	if json.Unmarshal(raw, &c) != nil || (c.K != "live" && c.K != "playback") {
		return false
	}
	return strings.EqualFold(c.C, cameraID) && now.Unix() < c.Exp
}

func (s *Server) mediaProxy(w http.ResponseWriter, r *http.Request) {
	cam, tok, rest := chi.URLParam(r, "camera_id"), chi.URLParam(r, "token"), chi.URLParam(r, "*")
	if err := s.allowIP(r, s.mediaLim, "media"); err != nil {
		s.fail(w, r, err)
		return
	}
	if !ids.Valid(cam) || !app.ValidMediaPath(rest) || !mediaTokenOK(tok, cam, time.Now()) {
		s.fail(w, r, problem.NotFound("media"))
		return
	}
	if s.App.Streams == nil {
		s.fail(w, r, problem.Unavailable("live video is not configured", nil))
		return
	}
	base := strings.TrimSuffix(s.App.Streams.MediaUpstream(strings.ToLower(cam)), "/")
	if base == "" {
		s.fail(w, r, problem.Unavailable("live video is not configured", nil))
		return
	}
	u := base + "/v1/media/" + strings.ToLower(cam) + "/" + tok + "/" + rest
	q := r.URL.Query()
	var keep []string
	for k := range mediaQueryKeys {
		if v := q.Get(k); v != "" && len(v) <= 12 && strings.Trim(v, "0123456789") == "" {
			keep = append(keep, k+"="+v)
		}
	}
	if len(keep) > 0 {
		u += "?" + strings.Join(keep, "&")
	}
	up, err := http.NewRequestWithContext(r.Context(), http.MethodGet, u, nil)
	if err != nil {
		s.fail(w, r, problem.NotFound("media"))
		return
	}
	if rg := r.Header.Get("Range"); rg != "" && len(rg) < 100 {
		up.Header.Set("Range", rg)
	}
	resp, err := mediaClient.Do(up)
	if err != nil {
		s.App.Metrics.Upstream.WithLabelValues("media_proxy", "error").Inc()
		s.fail(w, r, problem.Unavailable("live video unavailable", err))
		return
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 400 {
		if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusGone {
			s.fail(w, r, problem.NotFound("media"))
			return
		}
		s.App.Metrics.Upstream.WithLabelValues("media_proxy", "error").Inc()
		s.fail(w, r, problem.Unavailable("live video unavailable", nil))
		return
	}
	for _, h := range mediaRespHeaders {
		if v := resp.Header.Get(h); v != "" && !strings.ContainsAny(v, "\r\n") {
			w.Header().Set(h, v)
		}
	}
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	// the server's 60 s write timeout would cut MJPEG / long playback; media
	// tokens are short-lived, so cap one stream at 30 min instead
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(30 * time.Minute))
	w.WriteHeader(resp.StatusCode)
	fl, _ := w.(http.Flusher)
	buf := make([]byte, 32<<10)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
			if fl != nil {
				fl.Flush()
			}
		}
		if rerr != nil {
			if rerr != io.EOF {
				s.App.Metrics.Upstream.WithLabelValues("media_proxy", "error").Inc()
			}
			return
		}
	}
}
