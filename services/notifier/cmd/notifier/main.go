// Command notifier delivers WatchMAN alerts over WhatsApp, SMS, voice and push
// with escalation, quiet hours, retries, fallback and a DLQ.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/watchman/notifier/internal/adapters/directory"
	"github.com/watchman/notifier/internal/adapters/ffmpeg"
	"github.com/watchman/notifier/internal/adapters/gateway"
	"github.com/watchman/notifier/internal/adapters/kv"
	"github.com/watchman/notifier/internal/adapters/natsbus"
	"github.com/watchman/notifier/internal/adapters/push"
	"github.com/watchman/notifier/internal/adapters/sms"
	"github.com/watchman/notifier/internal/adapters/storage"
	"github.com/watchman/notifier/internal/adapters/whatsapp"
	"github.com/watchman/notifier/internal/config"
	"github.com/watchman/notifier/internal/engine"
	"github.com/watchman/notifier/internal/httpapi"
	"github.com/watchman/notifier/internal/opsalert"
	"github.com/watchman/notifier/internal/platform/clock"
	"github.com/watchman/notifier/internal/platform/envcfg"
	"github.com/watchman/notifier/internal/platform/ids"
	"github.com/watchman/notifier/internal/platform/logx"
	"github.com/watchman/notifier/internal/platform/telemetry"
	"github.com/watchman/notifier/internal/ports"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "notifier:", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load(envcfg.New())
	if err != nil {
		return fmt.Errorf("invalid configuration:\n%w", err)
	}
	log := logx.New("notifier", cfg.LogLevel, os.Stdout)
	slog.SetDefault(log)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	shutdownTracing, err := telemetry.SetupTracing(ctx, "watchman-notifier", cfg.Version, cfg.OTLPEndpoint, cfg.TraceSample)
	if err != nil {
		return err
	}
	metrics := telemetry.NewMetrics("wm_notifier")

	bus, err := natsbus.Connect(cfg.NATSURL, "watchman-notifier", cfg.NATSCreds, log)
	if err != nil {
		return err
	}
	defer bus.Close()
	bus.AutoCreate = cfg.NATSAutoCreate
	ectx, cancel := context.WithTimeout(ctx, 30*time.Second)
	if err := bus.EnsureStreams(ectx); err != nil {
		cancel()
		return err
	}
	store, err := kv.OpenWith(ctx, bus.JS, cfg.LeaseTTL, cfg.NATSAutoCreate)
	cancel()
	if err != nil {
		return err
	}

	var dir ports.Directory = directory.Static{}
	var dbPing func(context.Context) error
	var invalidate func()
	if cfg.DatabaseURL != "" {
		pg, err := directory.Open(ctx, cfg.DatabaseURL)
		if err != nil {
			return err
		}
		defer pg.Close()
		dir, dbPing, invalidate = pg, pg.Ping, pg.Invalidate
	}
	media := storage.New(cfg.SupabaseURL, cfg.SupabaseServiceKey)
	media.AllowedHosts = cfg.MediaAllowedHosts

	e := engine.Engine{Jobs: store, State: store, Dir: dir, Media: media, Pub: bus, Clock: clock.Real{}, Log: log, Metrics: metrics,
		Cfg: engine.Config{Owner: ids.NewV4(), LeaseTTL: cfg.LeaseTTL, Workers: cfg.Workers,
			IncidentWindow: cfg.IncidentWindow, UpdateMinGap: cfg.IncidentUpdateGap, MoreActions: cfg.AlertMoreActions, TemplatesV2: cfg.TemplatesV2, DrillPageSupport: cfg.DrillPageSupport,
			MaxClipBytes: cfg.ClipMaxBytes, DeterrenceCooldown: cfg.DeterrenceCooldown}}
	if cfg.FFmpegPath != "" {
		e.Transcoder = &ffmpeg.Transcoder{Path: cfg.FFmpegPath, MaxSeconds: cfg.ClipMaxSeconds}
	} else {
		log.Warn("WM_FFMPEG_PATH not set: clips that are not small MP4s fall back to snapshot/link (BL-03)")
	}
	if cfg.GatewayURL != "" {
		e.Cmd = gateway.New(cfg.GatewayURL, cfg.GatewayActionToken)
	} else {
		log.Warn("WM_GATEWAY_URL not set: automatic deterrence (BL-13) disabled")
	}
	var waClient *whatsapp.Client
	if cfg.WhatsAppToken != "" {
		waClient = whatsapp.New(cfg.WhatsAppAPIBase, cfg.WhatsAppPhoneID, cfg.WhatsAppToken)
		e.WA = waClient
	} else {
		log.Warn("WhatsApp not configured (dev): alerts will fall back to other channels")
	}
	exotel := &sms.Exotel{BaseURL: cfg.ExotelBase, SID: cfg.ExotelSID, APIKey: cfg.ExotelKey, APIToken: cfg.ExotelToken, SenderID: cfg.ExotelSender,
		DLTEntityID: cfg.ExotelDLTEntity, DLTTemplateID: cfg.ExotelDLTTemplate, CallerID: cfg.ExotelCallerID, FlowURL: cfg.ExotelFlowURL}
	twilio := &sms.Twilio{BaseURL: cfg.TwilioBase, AccountSID: cfg.TwilioSID, AuthToken: cfg.TwilioToken, From: cfg.TwilioFrom, MessagingServiceSID: cfg.TwilioMsgService}
	logp := sms.Log{L: log}
	switch cfg.SMSProvider {
	case "exotel":
		e.SMS = exotel
	case "twilio":
		e.SMS = twilio
	case "log":
		e.SMS = logp
	}
	switch cfg.VoiceProvider {
	case "exotel":
		e.Voice = exotel
	case "twilio":
		e.Voice = twilio
	case "log":
		e.Voice = logp
	}
	// Push targets are resolved from push_subscriptions (R3) and routed by platform.
	e.PushBy = map[string]ports.Push{}
	expo := &push.Expo{URL: cfg.ExpoURL, AccessToken: cfg.ExpoToken}
	if cfg.PushProvider != "none" {
		e.PushBy["expo"] = expo
	}
	if cfg.FCMServiceAccountJSON != "" {
		f, err := push.NewFCM([]byte(cfg.FCMServiceAccountJSON))
		if err != nil {
			return err
		}
		e.PushBy["fcm"] = f
	}
	if cfg.APNsKeyP8 != "" {
		base := push.APNsProduction
		if cfg.APNsEnv == "sandbox" {
			base = push.APNsSandbox
		}
		a, err := push.NewAPNs(cfg.APNsKeyP8, cfg.APNsKeyID, cfg.APNsTeamID, cfg.APNsTopic, base)
		if err != nil {
			return err
		}
		e.PushBy["apns"] = a
	}
	if cfg.VAPIDPrivateKey != "" {
		k, err := push.ParseVAPIDKey(cfg.VAPIDPrivateKey, cfg.VAPIDPublicKey)
		if err != nil {
			return err
		}
		e.PushBy["webpush"] = &push.WebPush{Key: k, Subject: cfg.VAPIDSubject, HTTP: &http.Client{Timeout: 10 * time.Second}}
	}
	switch cfg.PushProvider {
	case "expo":
		e.Push = expo
	case "fcm":
		e.Push = e.PushBy["fcm"]
	}
	eng := engine.New(e)

	bus.Permanent = func(err error) bool { return errors.Is(err, engine.ErrPermanent) }
	bus.OnOutcome = func(c, o string, _ time.Duration) { metrics.Consumer.WithLabelValues(c, o).Inc() }
	p := cfg.ConsumerPrefix
	// Durables provisioned by infra/nats (contract v1.1 R1).
	for _, c := range []struct {
		stream, durable, filter string
		h                       natsbus.Handler
	}{
		{"WM_ALERTS", p + "-alert-raise", "wm.alert.raise.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleRaise(ctx, b) }},
		{"WM_ALERTS", p + "-alert-ack", "wm.alert.ack.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleAck(ctx, b) }},
		{"WM_CHAT", p + "-chat-outbound", "wm.chat.outbound.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleChatOutbound(ctx, b) }},
	} {
		if err := bus.Consume(ctx, c.stream, c.durable, c.filter, c.h); err != nil {
			return err
		}
	}
	// Per-replica fan-out (ephemeral ordered consumers): inbound chat opens the
	// 24 h session window (idempotent KV write); config changes drop caches.
	if err := bus.ConsumeOrdered(ctx, "WM_CHAT", "chat-inbound-session", []string{"wm.chat.inbound.>"}, func(ctx context.Context, _ string, b []byte) error {
		return eng.HandleChatInbound(ctx, b)
	}); err != nil {
		return err
	}
	// BL-03: every replica sees clip.ready; the shared FirstSeen("clip:<request_id>")
	// claim makes exactly one replica queue the delivery jobs.
	if err := bus.ConsumeOrdered(ctx, "WM_CTRL", "clip-ready", []string{"wm.cmd.clip.ready.>"}, func(ctx context.Context, _ string, b []byte) error {
		if err := eng.HandleClipReady(ctx, b); err != nil {
			log.WarnContext(ctx, "clip.ready not handled", "err", err)
		}
		return nil
	}); err != nil {
		return err
	}
	if err := bus.ConsumeOrdered(ctx, "WM_CTRL", "config-changed", []string{"wm.cmd.config.changed.>"}, func(ctx context.Context, _ string, b []byte) error {
		var m struct {
			Kind string `json:"kind"`
		}
		if json.Unmarshal(b, &m) == nil && (m.Kind == "notify_policy" || m.Kind == "flags") && invalidate != nil {
			invalidate()
		}
		return nil
	}); err != nil {
		return err
	}
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); eng.Run(ctx, cfg.TickInterval) }()
	instance := ids.NewV4()[:8]
	wg.Add(1)
	go func() {
		defer wg.Done()
		t := time.NewTicker(30 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				st, checks := "ok", map[string]any{"nats": map[string]any{"status": "ok"}}
				if dbPing != nil {
					if err := dbPing(ctx); err != nil {
						st, checks["database"] = "degraded", map[string]any{"status": "down", "detail": "unreachable (using cached policies)"}
					}
				}
				_ = bus.Publish(ctx, "wm.health.service.notifier", "", map[string]any{"schema_version": 1, "service": "notifier", "instance": instance,
					"version": cfg.Version, "status": st, "checks": checks, "at": time.Now().UTC().Format(time.RFC3339Nano)})
			}
		}
	}()

	smsPort := e.SMS
	relay := &opsalert.Relay{SMS: smsPort, State: store, Phones: cfg.OpsOnCallPhones, Template: cfg.OpsAlertTemplate, Language: cfg.OpsAlertLang,
		Metrics: metrics, Log: log}
	if waClient != nil {
		relay.WA = waClient
		wg.Add(1)
		go func() {
			defer wg.Done()
			pollQuality(ctx, waClient, cfg.WhatsAppPhoneID, cfg.QualityPoll, metrics, log)
		}()
	}
	api := &httpapi.Server{Version: cfg.Version, InternalToken: cfg.InternalAPIToken, Ops: relay, Metrics: metrics, Shares: eng, Ready: func(context.Context) error { return bus.Ready() }}
	mux := api.Handler()
	hs := &http.Server{Addr: cfg.HTTPAddr, Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second}
	errCh := make(chan error, 1)
	go func() {
		log.Info("notifier listening", "addr", cfg.HTTPAddr, "env", cfg.Env)
		if err := hs.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()
	select {
	case <-ctx.Done():
	case err := <-errCh:
		return err
	}
	log.Info("shutting down")
	sctx, scancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer scancel()
	_ = hs.Shutdown(sctx)
	bus.Close()
	wg.Wait()
	_ = shutdownTracing(sctx)
	return nil
}

// pollQuality refreshes wm_whatsapp_quality_rating (R8) periodically.
func pollQuality(ctx context.Context, c *whatsapp.Client, phoneID string, every time.Duration, m *telemetry.Metrics, log *slog.Logger) {
	if every <= 0 {
		every = 15 * time.Minute
	}
	poll := func() {
		qctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		r, err := c.QualityRating(qctx)
		if err != nil {
			log.Warn("whatsapp quality poll failed", "err", err)
			return
		}
		m.QualityRating.WithLabelValues(phoneID).Set(whatsapp.QualityValue(r))
	}
	poll()
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			poll()
		}
	}
}
