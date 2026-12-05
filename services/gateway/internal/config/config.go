// Package config loads and validates gateway configuration from WM_* env vars.
package config

import (
	"encoding/base64"
	"encoding/hex"
	"github.com/watchman/gateway/internal/platform/netguard"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/watchman/gateway/internal/platform/envcfg"
)

// MaxDBConns bounds WM_DB_MAX_CONNS (the pool size is passed to pgx as int32).
const MaxDBConns = 1000

// Config is the full gateway configuration.
type Config struct {
	Service       string
	Version       string
	Env           string // dev | staging | prod
	HTTPAddr      string
	LogLevel      string
	PublicBaseURL string

	Store              string // postgres | memory (memory only allowed when Env=dev)
	DatabaseURL        string
	DBMaxConns         int
	DBStatementTimeout time.Duration
	DBSecretKEK        string

	NATSURL        string
	NATSCreds      string
	NATSName       string
	ConsumerPrefix string
	NATSAutoCreate bool

	// Internal service auth (contract v1.1 R5) and service URLs.
	InternalAPIToken string
	MediaFetchToken  string
	AIBrainURL       string
	StreamGatewayURL string
	StreamGatewayN   int
	// PrometheusURL is the Prometheus HTTP API base for the ops capacity panel
	// (optional; the panel reports "unavailable" without it).
	PrometheusURL string
	// DestDenyCIDRs / DestAllowCIDRs: SSRF policy for tenant-supplied hosts (netguard).
	DestDenyCIDRs   string
	DestAllowCIDRs  string
	WhatsAppAPIBase string
	WhatsAppToken   string
	MediaMaxBytes   int64
	DetentionLimit  time.Duration
	VisitPairWindow time.Duration

	SupabaseURL            string
	SupabaseServiceRoleKey string
	JWTSecret              []byte
	JWKSURL                string
	JWTIssuer              string
	JWTAudience            string
	JWTMaxTTL              time.Duration
	RequireMFAForPlatform  bool

	APIKeyPepper  []byte
	EvidenceKeyID string
	EvidenceKey   []byte

	WhatsAppVerifyToken   string
	WhatsAppAppSecret     []byte
	RazorpayWebhookSecret []byte

	CORSOrigins         []string
	TrustedProxies      []*net.IPNet
	ClientIPHeader      string
	MaxBodyBytes        int64
	MaxUploadBytes      int64
	RateIPPerSec        float64
	RateIPBurst         int
	RatePrincipalPerSec float64
	RatePrincipalBurst  int
	// RateLimitBackend is local (per replica) or nats (shared JetStream KV, local fallback).
	RateLimitBackend  string
	RateLimitKVBucket string
	AuthFailLimit     int
	AuthFailWindow    time.Duration
	AuthLockout       time.Duration
	RequestTimeout    time.Duration
	ShutdownTimeout   time.Duration

	OTLPEndpoint string
	TraceSample  float64

	SupportUserIDs []string
	// DrillPageSupport lets emergency drills page the WatchMAN support desk
	// (WM_DRILL_PAGE_SUPPORT, default false: drills never page support).
	DrillPageSupport bool
	// DrillAckWindow is how long a drill waits for an acknowledgement before it fails.
	DrillAckWindow time.Duration
	// NotifierURL is the notifier internal API (WM_NOTIFIER_URL) used for
	// WhatsApp template sends (shipment proof). Empty = WhatsApp share unavailable.
	NotifierURL string
	// Razorpay payment-link credentials (WM_RAZORPAY_KEY_ID / _KEY_SECRET);
	// unset = POST /invoices/{id}/payment-link answers 503.
	RazorpayKeyID     string
	RazorpayKeySecret string
	RazorpayAPIBase   string
	SupplierStateCode string
	SupplierGSTIN     string
	StormThreshold    int
	StormWindow       time.Duration
	SweepInterval     time.Duration
	DBMaintenance     bool
}

func decodeKey(s string) []byte {
	if s == "" {
		return nil
	}
	if b, err := base64.StdEncoding.DecodeString(s); err == nil && len(b) >= 32 {
		return b
	}
	if b, err := hex.DecodeString(s); err == nil && len(b) >= 32 {
		return b
	}
	return []byte(s)
}

// streamGatewayShards reads the stream-gateway shard count. WM_STREAM_GATEWAY_SHARDS
// is the canonical name (shared with stream-gateway, vision-worker and the NATS
// bootstrap via ConfigMap wm-common); WM_STREAM_GATEWAY_REPLICAS is accepted as a
// legacy alias. When both are set they must agree, otherwise live snapshots would
// be routed to a shard that does not own the camera.
func streamGatewayShards(r *envcfg.Reader) int {
	const unset = -1
	shards := r.Int("WM_STREAM_GATEWAY_SHARDS", unset)
	replicas := r.Int("WM_STREAM_GATEWAY_REPLICAS", unset)
	switch {
	case shards != unset && replicas != unset && shards != replicas:
		r.Fail("WM_STREAM_GATEWAY_SHARDS (%d) and legacy WM_STREAM_GATEWAY_REPLICAS (%d) disagree", shards, replicas)
		return shards
	case shards != unset:
		return shards
	case replicas != unset:
		return replicas
	default:
		return 1
	}
}

// Load reads configuration from the environment via r.
func Load(r *envcfg.Reader) (Config, error) {
	c := Config{
		Service:                "gateway",
		Version:                r.String("WM_VERSION", "dev"),
		Env:                    r.String("WM_ENV", "prod"),
		HTTPAddr:               r.String("WM_HTTP_ADDR", ":8080"),
		LogLevel:               r.String("WM_LOG_LEVEL", "info"),
		PublicBaseURL:          r.String("WM_PUBLIC_BASE_URL", ""),
		Store:                  r.String("WM_STORE", "postgres"),
		DatabaseURL:            r.String("WM_DATABASE_URL", ""),
		DBMaxConns:             r.Int("WM_DB_MAX_CONNS", 20),
		DBStatementTimeout:     r.Duration("WM_DB_STATEMENT_TIMEOUT", 10*time.Second),
		DBSecretKEK:            r.String("WM_DB_SECRET_KEK", ""),
		NATSURL:                r.String("WM_NATS_URL", ""),
		NATSCreds:              r.String("WM_NATS_CREDS", ""),
		NATSName:               r.String("WM_NATS_NAME", "watchman-gateway"),
		ConsumerPrefix:         r.String("WM_CONSUMER_PREFIX", "gateway"),
		NATSAutoCreate:         r.Bool("WM_NATS_AUTO_CREATE", false),
		InternalAPIToken:       r.String("WM_INTERNAL_API_TOKEN", ""),
		MediaFetchToken:        r.String("WM_MEDIA_FETCH_TOKEN", ""),
		AIBrainURL:             strings.TrimSuffix(r.String("WM_AI_BRAIN_URL", ""), "/"),
		StreamGatewayURL:       r.String("WM_STREAM_GATEWAY_URL", ""),
		StreamGatewayN:         streamGatewayShards(r),
		PrometheusURL:          strings.TrimSuffix(r.String("WM_PROMETHEUS_URL", ""), "/"),
		DestDenyCIDRs:          r.String("WM_DEST_DENY_CIDRS", netguard.DefaultDeny),
		DestAllowCIDRs:         r.String("WM_DEST_ALLOW_CIDRS", netguard.DefaultAllow),
		WhatsAppAPIBase:        strings.TrimSuffix(r.String("WM_WHATSAPP_API_BASE", "https://graph.facebook.com/v21.0"), "/"),
		WhatsAppToken:          r.String("WM_WHATSAPP_TOKEN", ""),
		MediaMaxBytes:          int64(r.Int("WM_MEDIA_MAX_BYTES", 16<<20)),
		DetentionLimit:         r.Duration("WM_DETENTION_LIMIT", 4*time.Hour),
		VisitPairWindow:        r.Duration("WM_VISIT_PAIR_WINDOW", 72*time.Hour),
		SupabaseURL:            strings.TrimSuffix(r.String("WM_SUPABASE_URL", ""), "/"),
		SupabaseServiceRoleKey: r.String("WM_SUPABASE_SERVICE_ROLE_KEY", ""),
		JWTSecret:              []byte(r.String("WM_SUPABASE_JWT_SECRET", "")),
		JWKSURL:                r.String("WM_SUPABASE_JWKS_URL", ""),
		JWTIssuer:              r.String("WM_JWT_ISSUER", ""),
		JWTAudience:            r.String("WM_JWT_AUDIENCE", "authenticated"),
		JWTMaxTTL:              r.Duration("WM_JWT_MAX_TTL", time.Hour),
		RequireMFAForPlatform:  r.Bool("WM_REQUIRE_MFA_PLATFORM", true),
		APIKeyPepper:           decodeKey(r.String("WM_API_KEY_PEPPER", "")),
		EvidenceKeyID:          r.String("WM_EVIDENCE_KEY_ID", "v1"),
		EvidenceKey:            decodeKey(r.String("WM_EVIDENCE_SIGNING_KEY", "")),
		WhatsAppVerifyToken:    r.String("WM_WHATSAPP_VERIFY_TOKEN", ""),
		WhatsAppAppSecret:      []byte(r.String("WM_WHATSAPP_APP_SECRET", "")),
		RazorpayWebhookSecret:  []byte(r.String("WM_RAZORPAY_WEBHOOK_SECRET", "")),
		CORSOrigins:            r.List("WM_CORS_ORIGINS", nil),
		ClientIPHeader:         r.String("WM_CLIENT_IP_HEADER", "CF-Connecting-IP"),
		MaxBodyBytes:           int64(r.Int("WM_MAX_BODY_BYTES", 1<<20)),
		MaxUploadBytes:         int64(r.Int("WM_MAX_UPLOAD_BYTES", 20<<20)),
		RateIPPerSec:           r.Float("WM_RATE_IP_RPS", 20),
		RateIPBurst:            r.Int("WM_RATE_IP_BURST", 60),
		RatePrincipalPerSec:    r.Float("WM_RATE_PRINCIPAL_RPS", 10),
		RatePrincipalBurst:     r.Int("WM_RATE_PRINCIPAL_BURST", 40),
		RateLimitBackend:       r.String("WM_RATE_LIMIT_BACKEND", "local"),
		RateLimitKVBucket:      r.String("WM_RATE_LIMIT_KV_BUCKET", "WM_RATELIMIT"),
		AuthFailLimit:          r.Int("WM_AUTH_FAIL_LIMIT", 10),
		AuthFailWindow:         r.Duration("WM_AUTH_FAIL_WINDOW", 5*time.Minute),
		AuthLockout:            r.Duration("WM_AUTH_LOCKOUT", 15*time.Minute),
		RequestTimeout:         r.Duration("WM_REQUEST_TIMEOUT", 30*time.Second),
		ShutdownTimeout:        r.Duration("WM_SHUTDOWN_TIMEOUT", 25*time.Second),
		OTLPEndpoint:           r.String("WM_OTEL_EXPORTER_OTLP_ENDPOINT", ""),
		TraceSample:            r.Float("WM_TRACE_SAMPLE_RATIO", 0.1),
		SupportUserIDs:         r.List("WM_SUPPORT_USER_IDS", nil),
		DrillPageSupport:       r.Bool("WM_DRILL_PAGE_SUPPORT", false),
		DrillAckWindow:         r.Duration("WM_DRILL_ACK_WINDOW", 15*time.Minute),
		NotifierURL:            strings.TrimSuffix(r.String("WM_NOTIFIER_URL", ""), "/"),
		RazorpayKeyID:          r.String("WM_RAZORPAY_KEY_ID", ""),
		RazorpayKeySecret:      r.String("WM_RAZORPAY_KEY_SECRET", ""),
		RazorpayAPIBase:        strings.TrimSuffix(r.String("WM_RAZORPAY_API_BASE", "https://api.razorpay.com/v1"), "/"),
		SupplierStateCode:      r.String("WM_SUPPLIER_STATE_CODE", "33"),
		SupplierGSTIN:          r.String("WM_SUPPLIER_GSTIN", ""),
		StormThreshold:         r.Int("WM_STORM_THRESHOLD", 6),
		StormWindow:            r.Duration("WM_STORM_WINDOW", 2*time.Minute),
		SweepInterval:          r.Duration("WM_SWEEP_INTERVAL", 30*time.Second),
	}
	for _, cidr := range r.List("WM_TRUSTED_PROXIES", []string{"127.0.0.1/32", "::1/128", "10.0.0.0/8"}) {
		_, n, err := net.ParseCIDR(cidr)
		if err != nil {
			r.Fail("WM_TRUSTED_PROXIES: invalid CIDR %q", cidr)
			continue
		}
		c.TrustedProxies = append(c.TrustedProxies, n)
	}
	switch c.Env {
	case "dev", "staging", "prod":
	default:
		r.Fail("WM_ENV must be dev, staging or prod")
	}
	switch c.RateLimitBackend {
	case "local":
	case "nats":
		if c.NATSURL == "" {
			r.Fail("WM_RATE_LIMIT_BACKEND=nats needs WM_NATS_URL")
		}
	default:
		r.Fail("WM_RATE_LIMIT_BACKEND must be local or nats")
	}
	switch c.Store {
	case "postgres":
		if c.DatabaseURL == "" {
			r.Fail("WM_DATABASE_URL is required when WM_STORE=postgres")
		}
	case "memory":
		if c.Env != "dev" {
			r.Fail("WM_STORE=memory is only allowed with WM_ENV=dev")
		}
	default:
		r.Fail("WM_STORE must be postgres or memory")
	}
	if len(c.JWTSecret) == 0 && c.JWKSURL == "" {
		r.Fail("one of WM_SUPABASE_JWT_SECRET or WM_SUPABASE_JWKS_URL is required")
	}
	if len(c.JWTSecret) > 0 && len(c.JWTSecret) < 32 {
		r.Fail("WM_SUPABASE_JWT_SECRET must be at least 32 bytes")
	}
	if c.JWKSURL != "" {
		if u, err := url.Parse(c.JWKSURL); err != nil || (u.Scheme != "https" && c.Env == "prod") {
			r.Fail("WM_SUPABASE_JWKS_URL must be an https URL")
		}
	}
	if len(c.APIKeyPepper) < 32 {
		r.Fail("WM_API_KEY_PEPPER must be at least 32 bytes")
	}
	if len(c.EvidenceKey) < 32 {
		r.Fail("WM_EVIDENCE_SIGNING_KEY must be at least 32 bytes")
	}
	if c.NATSAutoCreate && c.Env == "prod" {
		r.Fail("WM_NATS_AUTO_CREATE must not be set in prod (streams/durables come from infra/nats)")
	}
	if c.InternalAPIToken != "" && len(c.InternalAPIToken) < 32 {
		r.Fail("WM_INTERNAL_API_TOKEN must be at least 32 characters")
	}
	if c.MediaFetchToken != "" && len(c.MediaFetchToken) < 32 {
		r.Fail("WM_MEDIA_FETCH_TOKEN must be at least 32 characters")
	}
	if _, err := netguard.New(c.DestDenyCIDRs, c.DestAllowCIDRs); err != nil {
		r.Fail("WM_DEST_DENY_CIDRS / WM_DEST_ALLOW_CIDRS: %v", err)
	}
	if c.PrometheusURL != "" {
		if u, err := url.Parse(c.PrometheusURL); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			r.Fail("WM_PROMETHEUS_URL must be an http(s) URL")
		}
	}
	if c.StreamGatewayN < 1 || c.StreamGatewayN > 256 {
		r.Fail("WM_STREAM_GATEWAY_SHARDS must be within [1,256]")
	}
	if c.DetentionLimit <= 0 {
		r.Fail("WM_DETENTION_LIMIT must be positive")
	}
	if c.Env != "dev" {
		if c.InternalAPIToken == "" {
			r.Fail("WM_INTERNAL_API_TOKEN is required (internal endpoints, contract R5)")
		}
		if c.NATSURL == "" {
			r.Fail("WM_NATS_URL is required")
		}
		if len(c.WhatsAppAppSecret) == 0 || c.WhatsAppVerifyToken == "" {
			r.Fail("WM_WHATSAPP_APP_SECRET and WM_WHATSAPP_VERIFY_TOKEN are required")
		}
		if c.PublicBaseURL == "" {
			r.Fail("WM_PUBLIC_BASE_URL is required")
		}
		if c.SupabaseURL == "" || c.SupabaseServiceRoleKey == "" {
			r.Fail("WM_SUPABASE_URL and WM_SUPABASE_SERVICE_ROLE_KEY are required (storage signed URLs, invitations)")
		}
	}
	if c.JWTMaxTTL <= 0 || c.JWTMaxTTL > 24*time.Hour {
		r.Fail("WM_JWT_MAX_TTL must be within (0, 24h]")
	}
	if c.DBMaxConns < 1 || c.DBMaxConns > MaxDBConns {
		r.Fail("WM_DB_MAX_CONNS must be within [1,1000]")
	}
	if c.MaxBodyBytes < 1024 {
		r.Fail("WM_MAX_BODY_BYTES too small")
	}
	if c.TraceSample < 0 || c.TraceSample > 1 {
		r.Fail("WM_TRACE_SAMPLE_RATIO must be within [0,1]")
	}
	if c.SupplierStateCode == "" || len(c.SupplierStateCode) != 2 {
		r.Fail("WM_SUPPLIER_STATE_CODE must be a 2-digit GST state code")
	}
	for _, o := range c.CORSOrigins {
		if o == "*" {
			r.Fail("WM_CORS_ORIGINS must list explicit origins (no wildcard with credentials)")
		}
	}
	return c, r.Err()
}
