// Package config loads notifier configuration from WM_* env vars.
package config

import (
	"strings"
	"time"

	"github.com/watchman/notifier/internal/platform/envcfg"
)

// Config is the notifier configuration.
type Config struct {
	Env, Version, LogLevel, HTTPAddr   string
	NATSURL, NATSCreds, ConsumerPrefix string
	DatabaseURL                        string
	SupabaseURL, SupabaseServiceKey    string
	MediaAllowedHosts                  []string

	WhatsAppAPIBase, WhatsAppPhoneID, WhatsAppToken string

	SMSProvider, VoiceProvider, PushProvider                                                                                       string
	ExotelBase, ExotelSID, ExotelKey, ExotelToken, ExotelSender, ExotelDLTEntity, ExotelDLTTemplate, ExotelCallerID, ExotelFlowURL string
	TwilioBase, TwilioSID, TwilioToken, TwilioFrom, TwilioMsgService                                                               string
	ExpoURL, ExpoToken                                                                                                             string
	FCMServiceAccountJSON                                                                                                          string
	// APNs token auth (.p8) and Web Push VAPID (RFC 8292).
	APNsKeyP8, APNsKeyID, APNsTeamID, APNsTopic, APNsEnv string
	VAPIDPrivateKey, VAPIDPublicKey, VAPIDSubject        string

	TickInterval    time.Duration
	LeaseTTL        time.Duration
	Workers         int
	OTLPEndpoint    string
	TraceSample     float64
	ShutdownTimeout time.Duration

	// Contract v1.1: R1 dev stream creation, R5 internal auth, R8 ops alerts.
	NATSAutoCreate   bool
	InternalAPIToken string
	OpsOnCallPhones  []string
	OpsAlertTemplate string
	OpsAlertLang     string
	QualityPoll      time.Duration

	// Backlog additions (contracts/additions/notifier.md §7).
	IncidentWindow     time.Duration // BL-06 (0 disables grouping)
	IncidentUpdateGap  time.Duration // BL-06
	AlertMoreActions   bool          // BL-04
	TemplatesV2        bool          // BL-04 (needs wm_alert_v2 approved by Meta)
	DrillPageSupport   bool          // v1.2.1: drills may page the WatchMAN support desk
	ClipMaxBytes       int64         // BL-03
	FFmpegPath         string        // BL-03 ("" = no transcoding)
	ClipMaxSeconds     int           // BL-03
	DeterrenceCooldown time.Duration // BL-13
	GatewayURL         string        // BL-13 POST /internal/v1/actions
	GatewayActionToken string        // BL-13
}

// Load reads and validates configuration.
func Load(r *envcfg.Reader) (Config, error) {
	c := Config{
		Env: r.String("WM_ENV", "prod"), Version: r.String("WM_VERSION", "dev"), LogLevel: r.String("WM_LOG_LEVEL", "info"), HTTPAddr: r.String("WM_HTTP_ADDR", ":8081"),
		NATSURL: r.String("WM_NATS_URL", ""), NATSCreds: r.String("WM_NATS_CREDS", ""), ConsumerPrefix: r.String("WM_CONSUMER_PREFIX", "notifier"),
		DatabaseURL: r.String("WM_DATABASE_URL", ""), SupabaseURL: r.String("WM_SUPABASE_URL", ""), SupabaseServiceKey: r.String("WM_SUPABASE_SERVICE_ROLE_KEY", ""),
		MediaAllowedHosts: r.List("WM_MEDIA_ALLOWED_HOSTS", nil),
		WhatsAppAPIBase:   r.String("WM_WHATSAPP_API_BASE", "https://graph.facebook.com/v21.0"), WhatsAppPhoneID: r.String("WM_WHATSAPP_PHONE_NUMBER_ID", ""),
		WhatsAppToken: r.String("WM_WHATSAPP_TOKEN", ""),
		SMSProvider:   r.String("WM_SMS_PROVIDER", "exotel"), VoiceProvider: r.String("WM_VOICE_PROVIDER", "exotel"), PushProvider: r.String("WM_PUSH_PROVIDER", "expo"),
		ExotelBase: r.String("WM_EXOTEL_BASE_URL", "https://api.exotel.com"), ExotelSID: r.String("WM_EXOTEL_SID", ""), ExotelKey: r.String("WM_EXOTEL_API_KEY", ""),
		ExotelToken: r.String("WM_EXOTEL_API_TOKEN", ""), ExotelSender: r.String("WM_SMS_SENDER_ID", ""), ExotelDLTEntity: r.String("WM_SMS_DLT_ENTITY_ID", ""),
		ExotelDLTTemplate: r.String("WM_SMS_DLT_TEMPLATE_ID", ""), ExotelCallerID: r.String("WM_EXOTEL_CALLER_ID", ""), ExotelFlowURL: r.String("WM_EXOTEL_FLOW_URL", ""),
		TwilioBase: r.String("WM_TWILIO_BASE_URL", "https://api.twilio.com"), TwilioSID: r.String("WM_TWILIO_ACCOUNT_SID", ""), TwilioToken: r.String("WM_TWILIO_AUTH_TOKEN", ""),
		TwilioFrom: r.String("WM_TWILIO_FROM", ""), TwilioMsgService: r.String("WM_TWILIO_MESSAGING_SERVICE_SID", ""),
		ExpoURL: r.String("WM_EXPO_PUSH_URL", "https://exp.host/--/api/v2/push/send"), ExpoToken: r.String("WM_EXPO_ACCESS_TOKEN", ""),
		FCMServiceAccountJSON: r.String("WM_FCM_SERVICE_ACCOUNT_JSON", ""),
		APNsKeyP8:             r.String("WM_APNS_KEY_P8", ""), APNsKeyID: r.String("WM_APNS_KEY_ID", ""), APNsTeamID: r.String("WM_APNS_TEAM_ID", ""),
		APNsTopic: r.String("WM_APNS_TOPIC", ""), APNsEnv: r.String("WM_APNS_ENV", "production"),
		VAPIDPrivateKey: r.String("WM_VAPID_PRIVATE_KEY", ""), VAPIDPublicKey: r.String("WM_VAPID_PUBLIC_KEY", ""), VAPIDSubject: r.String("WM_VAPID_SUBJECT", ""),
		TickInterval: r.Duration("WM_TICK_INTERVAL", time.Second), LeaseTTL: r.Duration("WM_JOB_LEASE_TTL", time.Minute), Workers: r.Int("WM_WORKERS", 16),
		OTLPEndpoint: r.String("WM_OTEL_EXPORTER_OTLP_ENDPOINT", ""), TraceSample: r.Float("WM_TRACE_SAMPLE_RATIO", 0.1),
		ShutdownTimeout: r.Duration("WM_SHUTDOWN_TIMEOUT", 25*time.Second),
		NATSAutoCreate:  r.Bool("WM_NATS_AUTO_CREATE", false), InternalAPIToken: r.String("WM_INTERNAL_API_TOKEN", ""),
		OpsOnCallPhones: r.List("WM_OPS_ONCALL_PHONES", nil), OpsAlertTemplate: r.String("WM_OPS_ALERT_TEMPLATE", "wm_ops_alert"),
		OpsAlertLang: r.String("WM_OPS_ALERT_LANGUAGE", "en"), QualityPoll: r.Duration("WM_WHATSAPP_QUALITY_POLL", 15*time.Minute),
	}
	c.IncidentWindow = r.Duration("WM_INCIDENT_WINDOW", 3*time.Minute)
	c.IncidentUpdateGap = r.Duration("WM_INCIDENT_UPDATE_MIN_GAP", time.Minute)
	c.AlertMoreActions = r.Bool("WM_ALERT_MORE_ACTIONS", true)
	c.TemplatesV2 = r.Bool("WM_WHATSAPP_TEMPLATES_V2", false)
	c.DrillPageSupport = r.Bool("WM_DRILL_PAGE_SUPPORT", false)
	c.ClipMaxBytes = int64(r.Int("WM_CLIP_MAX_MB", 16)) << 20
	c.FFmpegPath = r.String("WM_FFMPEG_PATH", "")
	c.ClipMaxSeconds = r.Int("WM_CLIP_MAX_SECONDS", 60)
	c.DeterrenceCooldown = r.Duration("WM_DETERRENCE_COOLDOWN", 2*time.Minute)
	c.GatewayURL = r.String("WM_GATEWAY_URL", "")
	c.GatewayActionToken = r.String("WM_GATEWAY_ACTION_TOKEN", "")
	if c.IncidentWindow < 0 || c.IncidentWindow > 30*time.Minute {
		r.Fail("WM_INCIDENT_WINDOW must be within [0, 30m]")
	}
	if c.IncidentUpdateGap < 10*time.Second || c.IncidentUpdateGap > 10*time.Minute {
		r.Fail("WM_INCIDENT_UPDATE_MIN_GAP must be within [10s, 10m]")
	}
	if c.ClipMaxBytes < 1<<20 || c.ClipMaxBytes > 16<<20 {
		r.Fail("WM_CLIP_MAX_MB must be 1..16 (WhatsApp video limit)")
	}
	if c.DeterrenceCooldown < 30*time.Second || c.DeterrenceCooldown > time.Hour {
		r.Fail("WM_DETERRENCE_COOLDOWN must be within [30s, 1h]")
	}
	if c.GatewayURL != "" && len(c.GatewayActionToken) < 32 {
		r.Fail("WM_GATEWAY_ACTION_TOKEN (>= 32 chars) is required with WM_GATEWAY_URL")
	}
	if c.Env != "dev" && c.Env != "staging" && c.Env != "prod" {
		r.Fail("WM_ENV must be dev, staging or prod")
	}
	if c.NATSURL == "" {
		r.Fail("WM_NATS_URL is required (durable timers live in JetStream KV)")
	}
	if c.NATSAutoCreate && c.Env == "prod" {
		r.Fail("WM_NATS_AUTO_CREATE must not be set in prod (streams, durables and KV buckets come from infra/nats)")
	}
	if c.InternalAPIToken != "" && len(c.InternalAPIToken) < 32 {
		r.Fail("WM_INTERNAL_API_TOKEN must be at least 32 characters")
	}
	for _, p := range c.OpsOnCallPhones {
		if len(p) < 9 || len(p) > 16 || p[0] != '+' {
			r.Fail("WM_OPS_ONCALL_PHONES must be E.164 numbers")
		}
	}
	if c.Env != "dev" {
		if c.InternalAPIToken == "" {
			r.Fail("WM_INTERNAL_API_TOKEN is required (/internal/v1/ops-alerts, contract R5)")
		}
		if len(c.OpsOnCallPhones) == 0 {
			r.Fail("WM_OPS_ONCALL_PHONES is required (Alertmanager -> WhatsApp ops on-call)")
		}
		if c.WhatsAppPhoneID == "" || c.WhatsAppToken == "" {
			r.Fail("WM_WHATSAPP_PHONE_NUMBER_ID and WM_WHATSAPP_TOKEN are required")
		}
		if c.DatabaseURL == "" {
			r.Fail("WM_DATABASE_URL is required (opt-outs and notification policies)")
		}
		if c.SupabaseURL == "" || c.SupabaseServiceKey == "" {
			r.Fail("WM_SUPABASE_URL and WM_SUPABASE_SERVICE_ROLE_KEY are required (media)")
		}
	}
	switch c.SMSProvider {
	case "exotel":
		if c.Env != "dev" && (c.ExotelSID == "" || c.ExotelKey == "" || c.ExotelToken == "" || c.ExotelSender == "" || c.ExotelDLTTemplate == "") {
			r.Fail("Exotel SMS needs WM_EXOTEL_SID, WM_EXOTEL_API_KEY, WM_EXOTEL_API_TOKEN, WM_SMS_SENDER_ID and WM_SMS_DLT_TEMPLATE_ID")
		}
	case "twilio":
		if c.TwilioSID == "" || c.TwilioToken == "" || (c.TwilioFrom == "" && c.TwilioMsgService == "") {
			r.Fail("Twilio SMS needs WM_TWILIO_ACCOUNT_SID, WM_TWILIO_AUTH_TOKEN and WM_TWILIO_FROM or WM_TWILIO_MESSAGING_SERVICE_SID")
		}
	case "log", "none":
		if c.Env == "prod" {
			r.Fail("WM_SMS_PROVIDER=%s is not allowed in prod (N01 fallback required)", c.SMSProvider)
		}
	default:
		r.Fail("WM_SMS_PROVIDER must be exotel, twilio, log or none")
	}
	switch c.VoiceProvider {
	case "exotel":
		if c.Env != "dev" && (c.ExotelCallerID == "" || c.ExotelFlowURL == "") {
			r.Fail("Exotel voice needs WM_EXOTEL_CALLER_ID and WM_EXOTEL_FLOW_URL")
		}
	case "twilio", "log", "none":
		if c.VoiceProvider != "twilio" && c.Env == "prod" {
			r.Fail("WM_VOICE_PROVIDER=%s is not allowed in prod (critical alerts need voice fallback)", c.VoiceProvider)
		}
	default:
		r.Fail("WM_VOICE_PROVIDER must be exotel, twilio, log or none")
	}
	switch c.PushProvider {
	case "expo", "none":
	case "fcm":
		if c.FCMServiceAccountJSON == "" {
			r.Fail("WM_FCM_SERVICE_ACCOUNT_JSON is required for WM_PUSH_PROVIDER=fcm")
		}
	default:
		r.Fail("WM_PUSH_PROVIDER must be expo, fcm or none")
	}
	if c.APNsKeyP8 != "" && (c.APNsKeyID == "" || c.APNsTeamID == "" || c.APNsTopic == "") {
		r.Fail("WM_APNS_KEY_P8 needs WM_APNS_KEY_ID, WM_APNS_TEAM_ID and WM_APNS_TOPIC")
	}
	if c.APNsEnv != "production" && c.APNsEnv != "sandbox" {
		r.Fail("WM_APNS_ENV must be production or sandbox")
	}
	if c.VAPIDPrivateKey != "" && !strings.HasPrefix(c.VAPIDSubject, "mailto:") && !strings.HasPrefix(c.VAPIDSubject, "https://") {
		r.Fail("WM_VAPID_SUBJECT must be a mailto: or https: contact URI (RFC 8292) when WM_VAPID_PRIVATE_KEY is set")
	}
	if c.TickInterval < 100*time.Millisecond || c.TickInterval > 10*time.Second {
		r.Fail("WM_TICK_INTERVAL must be within [100ms, 10s]")
	}
	if c.Workers < 1 || c.Workers > 256 {
		r.Fail("WM_WORKERS must be 1..256")
	}
	return c, r.Err()
}
