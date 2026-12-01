// Package config loads notifier configuration from WM_* env vars.
package config

import (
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

	TickInterval    time.Duration
	LeaseTTL        time.Duration
	Workers         int
	OTLPEndpoint    string
	TraceSample     float64
	ShutdownTimeout time.Duration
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
		TickInterval:          r.Duration("WM_TICK_INTERVAL", time.Second), LeaseTTL: r.Duration("WM_JOB_LEASE_TTL", time.Minute), Workers: r.Int("WM_WORKERS", 16),
		OTLPEndpoint: r.String("WM_OTEL_EXPORTER_OTLP_ENDPOINT", ""), TraceSample: r.Float("WM_TRACE_SAMPLE_RATIO", 0.1),
		ShutdownTimeout: r.Duration("WM_SHUTDOWN_TIMEOUT", 25*time.Second),
	}
	if c.Env != "dev" && c.Env != "staging" && c.Env != "prod" {
		r.Fail("WM_ENV must be dev, staging or prod")
	}
	if c.NATSURL == "" {
		r.Fail("WM_NATS_URL is required (durable timers live in JetStream KV)")
	}
	if c.Env != "dev" {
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
	if c.TickInterval < 100*time.Millisecond || c.TickInterval > 10*time.Second {
		r.Fail("WM_TICK_INTERVAL must be within [100ms, 10s]")
	}
	if c.Workers < 1 || c.Workers > 256 {
		r.Fail("WM_WORKERS must be 1..256")
	}
	return c, r.Err()
}
