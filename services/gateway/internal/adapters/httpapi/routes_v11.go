package httpapi

// Contract v1.1 R7 endpoints, mobile-app endpoints and the internal API (R4/R5).

import (
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/platform/problem"
	"github.com/watchman/gateway/internal/ports"
	"github.com/watchman/gateway/internal/schema"
)

// ConnectorEndpointHost is the WireGuard hub host returned with enrollment codes.
var ConnectorEndpointHost = "vpn.watchman.in"

func tenantQ(r *http.Request) string { return r.URL.Query().Get("tenant_id") }

func isMultipart(r *http.Request) bool {
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return mt == "multipart/form-data"
}

// readPart reads one file field of a multipart form, bounded by max.
func readPart(r *http.Request, field string, max int64) ([]byte, string, error) {
	f, hdr, err := r.FormFile(field)
	if err != nil {
		return nil, "", problem.Validation("multipart."+field, field+" file is required")
	}
	defer func() { _ = f.Close() }()
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return nil, "", problem.Validation("multipart."+field, "could not read "+field)
	}
	if int64(len(b)) > max {
		return nil, "", &problem.Error{Kind: problem.KindTooLarge, Code: field + "_too_large", Detail: field + " exceeds " + strconv.FormatInt(max, 10) + " bytes"}
	}
	return b, hdr.Header.Get("Content-Type"), nil
}

func parseMultipart(w http.ResponseWriter, r *http.Request, max int64) error {
	r.Body = http.MaxBytesReader(w, r.Body, max+64<<10)
	if err := r.ParseMultipartForm(max + 64<<10); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return &problem.Error{Kind: problem.KindTooLarge, Code: "body_too_large", Detail: "upload too large"}
		}
		return problem.Validation("multipart", "invalid multipart form")
	}
	return nil
}

// V11Routes returns the contract v1.1 / mobile routes.
func (s *Server) V11Routes() []Route {
	A := s.App
	var routes []Route
	add := func(rt Route, f func(w http.ResponseWriter, r *http.Request) (any, error)) {
		st := rt.Status
		if st == 0 {
			st = 200
		}
		rt.h = s.h(f, st)
		routes = append(routes, rt)
	}
	id := func(r *http.Request) string { return chi.URLParam(r, "id") }
	window := func(r *http.Request) (time.Time, time.Time, error) {
		to, err := parseTimeParam(r, "to", A.Now())
		if err != nil {
			return to, to, err
		}
		from, err := parseTimeParam(r, "from", to.Add(-7*24*time.Hour))
		return from, to, err
	}
	add(Route{Method: "GET", Path: "/dashboard", OpID: "get_dashboard", Summary: "Tenant home dashboard (open alerts, cameras, events, emergencies)", Tag: "dashboard",
		Query: []string{"tenant_id"}, Resp: RespDashboard, Perm: "alert:read"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.Dashboard(r.Context(), tenantQ(r))
	})
	add(Route{Method: "GET", Path: "/admin/overview", OpID: "admin_overview", Summary: "WatchMAN ops overview (platform:ops)", Tag: "admin", Resp: RespAdminOverview, Perm: "platform:ops"},
		func(w http.ResponseWriter, r *http.Request) (any, error) { return A.AdminOverview(r.Context()) })
	add(Route{Method: "POST", Path: "/recorders/test", OpID: "test_recorder", Summary: "Probe a DVR/NVR: TCP, RTSP and credentials (credentials are not stored)", Tag: "recorders",
		Request: app.RecorderTestSchema, Resp: RespRecorderTest, Perm: "camera:write"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.TestRecorder(r.Context(), b)
	})
	add(Route{Method: "POST", Path: "/recorders/discover", OpID: "discover_recorders", Summary: "Scan a private site subnet (≤ /24) or host list for RTSP recorders", Tag: "recorders",
		Request: app.RecorderDiscoverSchema, Resp: RespRecorderDiscover, Perm: "camera:write"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.DiscoverRecorders(r.Context(), b)
	})
	add(Route{Method: "POST", Path: "/assistant/query", OpID: "assistant_query", Summary: "Ask the assistant (JSON text, or multipart voice note ≤ 2 min / 5 MB); proxies ai-brain", Tag: "assistant",
		Request: app.AssistantQuerySchema, Multipart: RespVoiceForm, Resp: RespAssistant, Perm: "assistant:use"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		if isMultipart(r) {
			if err := parseMultipart(w, r, app.MaxVoiceNoteBytes); err != nil {
				return nil, err
			}
			audio, ct, err := readPart(r, "audio", app.MaxVoiceNoteBytes)
			if err != nil {
				return nil, err
			}
			dur, _ := strconv.ParseFloat(r.FormValue("audio_duration_s"), 64)
			mt := r.FormValue("audio_mime")
			if mt == "" {
				mt = ct
			}
			return A.AssistantVoice(r.Context(), app.VoiceNote{Audio: audio, Mime: mt, DurationS: dur, Locale: r.FormValue("locale"),
				ConversationID: r.FormValue("conversation_id"), TenantHint: tenantQ(r)})
		}
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.AssistantQuery(r.Context(), tenantQ(r), b)
	})
	add(Route{Method: "GET", Path: "/notification-settings", OpID: "get_notification_settings", Summary: "My effective notification settings for the active tenant", Tag: "notifications",
		Query: []string{"tenant_id"}, Resp: RespNotificationSettings}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.NotificationSettings(r.Context(), tenantQ(r))
	})
	add(Route{Method: "PUT", Path: "/notification-settings", OpID: "put_notification_settings", Summary: "Update my (scope=me) or the tenant default (scope=tenant) notification settings", Tag: "notifications",
		Request: app.NotificationSettingsSchema, Query: []string{"tenant_id"}, Resp: RespNotificationSettings}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.UpdateNotificationSettings(r.Context(), tenantQ(r), b)
	})
	for _, rep := range []struct {
		path, op, sum string
		f             func(r *http.Request, from, to time.Time) (map[string]any, error)
		resp          schema.S
	}{
		{"/reports/jewellery", "report_jewellery", "Jewellery analytics (detections, outcomes, footfall)", func(r *http.Request, f, t time.Time) (map[string]any, error) {
			return A.JewelleryReport(r.Context(), tenantQ(r), r.URL.Query().Get("site_id"), f, t)
		}, RespVerticalReport},
		{"/reports/logistics", "report_logistics", "Logistics analytics (gate visits, dwell, detention, unknown vehicles)", func(r *http.Request, f, t time.Time) (map[string]any, error) {
			return A.LogisticsReport(r.Context(), tenantQ(r), r.URL.Query().Get("site_id"), f, t)
		}, RespVerticalReport},
		{"/reports/claims", "report_claims", "Insurance-claim material: incidents, sealed evidence packs", func(r *http.Request, f, t time.Time) (map[string]any, error) {
			return A.ClaimsReport(r.Context(), tenantQ(r), r.URL.Query().Get("site_id"), f, t)
		}, RespClaimsReport},
	} {
		rep := rep
		add(Route{Method: "GET", Path: rep.path, OpID: rep.op, Summary: rep.sum, Tag: "reports", Query: []string{"tenant_id", "site_id", "from", "to"}, Resp: rep.resp, Perm: "report:read"},
			func(w http.ResponseWriter, r *http.Request) (any, error) {
				from, to, err := window(r)
				if err != nil {
					return nil, err
				}
				return rep.f(r, from, to)
			})
	}
	add(Route{Method: "POST", Path: "/admin/dlq/replay", OpID: "replay_dlq", Summary: "Re-publish dead-lettered messages to their origin subject (platform:ops)", Tag: "admin",
		Request: app.DLQReplaySchema, Resp: RespDLQReplay, Perm: "platform:ops"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.ReplayDLQ(r.Context(), b)
	})
	add(Route{Method: "POST", Path: "/admin/impersonations", OpID: "start_impersonation", Summary: "Start a read-only support view-as session (X-WM-View-As)", Tag: "admin",
		Request: app.ImpersonationSchema, Status: 201, Resp: RespImpersonation, Perm: "platform:impersonate"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.StartImpersonation(r.Context(), b)
	})
	add(Route{Method: "DELETE", Path: "/admin/impersonations/{id}", OpID: "end_impersonation", Summary: "End a view-as session", Tag: "admin", Status: 204, Perm: "platform:impersonate"},
		func(w http.ResponseWriter, r *http.Request) (any, error) {
			return nil, A.EndImpersonation(r.Context(), id(r))
		})
	add(Route{Method: "POST", Path: "/push/subscriptions", OpID: "subscribe_push", Summary: "Register this device for push alerts (Expo/FCM/APNs/Web Push)", Tag: "notifications",
		Request: app.PushSubscribeSchema, Status: 201, Query: []string{"tenant_id"}, Resp: RespPushSubscription}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		b, err := body(s, w, r)
		if err != nil {
			return nil, err
		}
		return A.SubscribePush(r.Context(), tenantQ(r), b)
	})
	add(Route{Method: "DELETE", Path: "/push/subscriptions", OpID: "unsubscribe_push", Summary: "Revoke my push subscription (?token= or JSON {token|id})", Tag: "notifications",
		Query: []string{"token", "platform"}, Resp: RespRevoked}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		var b []byte
		if r.ContentLength != 0 && r.Body != nil {
			var err error
			if b, err = body(s, w, r); err != nil {
				return nil, err
			}
		}
		if pl := r.URL.Query().Get("platform"); pl != "" && len(b) == 0 && r.URL.Query().Get("token") != "" {
			b = []byte(`{"token":` + strconv.Quote(r.URL.Query().Get("token")) + `,"platform":` + strconv.Quote(pl) + `}`)
		}
		return A.UnsubscribePush(r.Context(), b, r.URL.Query().Get("token"))
	})
	// mobile
	add(Route{Method: "GET", Path: "/cameras/{id}/snapshot", OpID: "camera_snapshot", Summary: "Live snapshot (stored in the snapshots bucket; short-lived signed URL)", Tag: "cameras",
		Query: []string{"quality"}, Resp: RespSnapshot, Perm: "camera:live_view"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.CameraSnapshot(r.Context(), id(r), r.URL.Query().Get("quality"))
	})
	add(Route{Method: "GET", Path: "/sites/{id}/health", OpID: "site_health", Summary: "Site camera connectivity summary and issues", Tag: "sites", Resp: RespSiteHealth, Perm: "camera:read"},
		func(w http.ResponseWriter, r *http.Request) (any, error) { return A.SiteHealth(r.Context(), id(r)) })
	add(Route{Method: "GET", Path: "/technician/jobs", OpID: "list_technician_jobs", Summary: "My assigned field jobs (site surveys / installs)", Tag: "technician", Resp: RespJobList, Perm: "survey:read"},
		func(w http.ResponseWriter, r *http.Request) (any, error) { return A.TechnicianJobs(r.Context()) })
	add(Route{Method: "GET", Path: "/technician/jobs/{id}", OpID: "get_technician_job", Summary: "One field job", Tag: "technician", Resp: RespJob, Perm: "survey:read"},
		func(w http.ResponseWriter, r *http.Request) (any, error) { return A.TechnicianJob(r.Context(), id(r)) })
	add(Route{Method: "GET", Path: "/technician/jobs/{id}/connector", OpID: "connector_enrollment", Summary: "Issue a single-use WireGuard connector enrollment code (30 min, audited)", Tag: "technician",
		Resp: RespConnectorEnrollment, Perm: "connector:write"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		return A.ConnectorEnrollment(r.Context(), id(r), ConnectorEndpointHost)
	})
	add(Route{Method: "POST", Path: "/site-surveys/photos", OpID: "upload_survey_photo", Summary: "Upload a site survey photo (multipart: site_id, survey_id?, photo; ≤ 5 MB JPEG/PNG/WebP) → surveys/<tenant>/<site>/<survey_id>/<uuid>.<ext>", Tag: "site_surveys",
		Multipart: RespPhotoForm, Status: 201, Resp: RespUpload, Perm: "survey:write"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		if !isMultipart(r) {
			return nil, problem.Validation("unsupported_media_type", "Content-Type must be multipart/form-data")
		}
		if err := parseMultipart(w, r, app.MaxSurveyPhotoBytes); err != nil {
			return nil, err
		}
		data, _, err := readPart(r, "photo", app.MaxSurveyPhotoBytes)
		if err != nil {
			return nil, err
		}
		return A.UploadSurveyPhoto(r.Context(), r.FormValue("site_id"), r.FormValue("survey_id"), data)
	})
	add(Route{Method: "POST", Path: "/technician/speed-test", OpID: "speed_test_upload", Summary: "Upload speed test (JSON {payload} or octet-stream, ≤ 10 MB)", Tag: "technician",
		Request: speedTestSchema, Resp: RespSpeedTest, Perm: "survey:write"}, func(w http.ResponseWriter, r *http.Request) (any, error) {
		if err := A.RequireFieldTech(r.Context()); err != nil {
			return nil, err
		}
		start := time.Now()
		r.Body = http.MaxBytesReader(w, r.Body, app.MaxSpeedTestBytes+1024)
		n, err := io.Copy(io.Discard, r.Body)
		if err != nil {
			var mbe *http.MaxBytesError
			if errors.As(err, &mbe) {
				return nil, &problem.Error{Kind: problem.KindTooLarge, Code: "body_too_large", Detail: "speed test payload exceeds 10 MB"}
			}
			return nil, problem.Validation("invalid_body", "could not read body")
		}
		d := time.Since(start)
		mbps := 0.0
		if d > 0 {
			mbps = float64(n*8) / d.Seconds() / 1e6
		}
		return map[string]any{"received_bytes": n, "server_duration_ms": float64(d.Microseconds()) / 1000, "server_mbps": mbps}, nil
	})
	routes = append(routes, Route{Method: "GET", Path: "/technician/speed-test", OpID: "speed_test_download", Summary: "Download speed test: returns ?bytes=N random bytes (≤ 10 MB)", Tag: "technician",
		Query: []string{"bytes"}, Binary: "application/octet-stream", Perm: "survey:write", h: func(w http.ResponseWriter, r *http.Request) {
			if err := A.RequireFieldTech(r.Context()); err != nil {
				s.fail(w, r, err)
				return
			}
			n, err := strconv.Atoi(orDef(r.URL.Query().Get("bytes"), "1048576"))
			if err != nil || n < 1 || n > app.MaxSpeedTestBytes {
				s.fail(w, r, problem.Validation("bytes", "bytes must be 1..10485760"))
				return
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Length", strconv.Itoa(n))
			w.Header().Set("Cache-Control", "no-store")
			_, _ = io.CopyN(w, rand.Reader, int64(n))
		}})
	return routes
}

var speedTestSchema = schema.Obj(schema.S{"payload": schema.Str(app.MaxSpeedTestBytes)})

var enrollSchema = schema.Obj(schema.S{"code": schema.Pattern(`^[A-Za-z2-9]{4}-?[A-Za-z2-9]{4}-?[A-Za-z2-9]{4}-?[A-Za-z2-9]{4}$`),
	"public_key": schema.Pattern(`^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$`), "serial": schema.Pattern(`^[A-Za-z0-9._-]{1,64}$`)}, "code", "public_key")

var enrollV = schema.MustCompile(enrollSchema)

func (s *Server) connectorEnroll(w http.ResponseWriter, r *http.Request) {
	b, err := readBody(w, r, 16<<10)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	m, err := enrollV.ValidateJSON(b)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	serial, _ := m["serial"].(string)
	res, err := s.App.RedeemEnrollment(r.Context(), m["code"].(string), m["public_key"].(string), serial)
	if err != nil {
		s.App.Metrics.AuthFailures.WithLabelValues("connector_enroll").Inc()
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, res)
}

// InternalRoutes are service-to-service endpoints under /internal (R4/R5).
func (s *Server) InternalRoutes() []Route {
	return []Route{{Method: "GET", Path: "/internal/v1/whatsapp/media/{media_id}", OpID: "internal_whatsapp_media",
		Summary: "Stream inbound WhatsApp media to ai-brain (Bearer WM_MEDIA_FETCH_TOKEN or WM_INTERNAL_API_TOKEN; X-WM-Tenant-Id)", Tag: "internal",
		Internal: true, Binary: "application/octet-stream", h: s.internalMedia},
		{Method: "POST", Path: "/internal/v1/actions", OpID: "internal_action", Tag: "internal", Internal: true, Request: reqGatewayAction, Resp: respGatewayAction,
			Summary: "Control action from ai-brain / notifier (Bearer WM_INTERNAL_API_TOKEN; X-WM-Tenant-Id = tenant_id; Idempotency-Key = action_id). " +
				"The actor is re-authorised for the kind's permission at the site; exactly-once per action_id (contracts/schemas/gateway.action.request.json)",
			h: s.internalActions},
		{Method: "GET", Path: "/internal/v1/stream-state", OpID: "internal_stream_state", Tag: "internal", Internal: true, Resp: respStreamState,
			Summary: "Arm overrides and bandwidth budgets of every site, as stream-gateway PUT bodies; pulled by each shard on start (Bearer WM_INTERNAL_API_TOKEN)",
			h:       s.internalStreamState}}
}

var respStreamState = obj(S{
	"arm_states": arr(obj(S{"site_id": tUUID, "tenant_id": tUUID, "armed": tBoolN, "until": tTimeN, "reason": tStr, "actor": tStr}, "site_id", "tenant_id", "armed", "until", "reason", "actor")),
	"bandwidth_budgets": arr(obj(S{"site_id": tUUID, "tenant_id": tUUID, "mode": enumOf("auto", "normal", "saver", "event_only"), "monthly_mb": tInt, "total_cameras": tInt},
		"site_id", "tenant_id", "mode", "total_cameras")),
	"generated_at": tTime}, "arm_states", "bandwidth_budgets", "generated_at")

func (s *Server) internalStreamState(w http.ResponseWriter, r *http.Request) {
	tok, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if s.Opt.InternalToken == "" || subtle.ConstantTimeCompare([]byte(strings.TrimSpace(tok)), []byte(s.Opt.InternalToken)) != 1 {
		s.App.Metrics.AuthFailures.WithLabelValues("internal_stream_state_token").Inc()
		s.fail(w, r, problem.Forbidden("stream state needs WM_INTERNAL_API_TOKEN"))
		return
	}
	out, err := s.App.StreamState(r.Context())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) internalMedia(w http.ResponseWriter, r *http.Request) {
	tenant := r.Header.Get("X-WM-Tenant-Id")
	if tenant == "" {
		s.fail(w, r, problem.Validation("tenant_id", "X-WM-Tenant-Id header is required"))
		return
	}
	mc, err := s.App.FetchInboundMedia(r.Context(), tenant, chi.URLParam(r, "media_id"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	defer func() { _ = mc.Body.Close() }()
	ct := mc.Mime
	if ct == "" || strings.ContainsAny(ct, "\r\n") {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "no-store")
	if mc.Size > 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(mc.Size, 10))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, mc.Body)
}

// emergencyItems converts rows to the client view (callees, status).
func (s *Server) emergencyItems(r *http.Request, rows []ports.Row) []map[string]any {
	out := make([]map[string]any, 0, len(rows))
	for _, row := range rows {
		out = append(out, s.App.EmergencyView(r.Context(), row))
	}
	return out
}
