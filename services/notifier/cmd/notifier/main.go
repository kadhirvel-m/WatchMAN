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
	"github.com/watchman/notifier/internal/adapters/kv"
	"github.com/watchman/notifier/internal/adapters/natsbus"
	"github.com/watchman/notifier/internal/adapters/push"
	"github.com/watchman/notifier/internal/adapters/sms"
	"github.com/watchman/notifier/internal/adapters/storage"
	"github.com/watchman/notifier/internal/adapters/whatsapp"
	"github.com/watchman/notifier/internal/config"
	"github.com/watchman/notifier/internal/engine"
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
	ectx, cancel := context.WithTimeout(ctx, 30*time.Second)
	if err := bus.EnsureStreams(ectx); err != nil {
		cancel()
		return err
	}
	store, err := kv.Open(ctx, bus.JS, cfg.LeaseTTL)
	cancel()
	if err != nil {
		return err
	}

	var dir ports.Directory = directory.Static{}
	var dbPing func(context.Context) error
	if cfg.DatabaseURL != "" {
		pg, err := directory.Open(ctx, cfg.DatabaseURL)
		if err != nil {
			return err
		}
		defer pg.Close()
		dir, dbPing = pg, pg.Ping
	}
	media := storage.New(cfg.SupabaseURL, cfg.SupabaseServiceKey)
	media.AllowedHosts = cfg.MediaAllowedHosts

	e := engine.Engine{Jobs: store, State: store, Dir: dir, Media: media, Pub: bus, Clock: clock.Real{}, Log: log, Metrics: metrics,
		Cfg: engine.Config{Owner: ids.NewV4(), LeaseTTL: cfg.LeaseTTL, Workers: cfg.Workers}}
	if cfg.WhatsAppToken != "" {
		e.WA = whatsapp.New(cfg.WhatsAppAPIBase, cfg.WhatsAppPhoneID, cfg.WhatsAppToken)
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
	switch cfg.PushProvider {
	case "expo":
		e.Push = &push.Expo{URL: cfg.ExpoURL, AccessToken: cfg.ExpoToken}
	case "fcm":
		f, err := push.NewFCM([]byte(cfg.FCMServiceAccountJSON))
		if err != nil {
			return err
		}
		e.Push = f
	}
	eng := engine.New(e)

	bus.Permanent = func(err error) bool { return errors.Is(err, engine.ErrPermanent) }
	bus.OnOutcome = func(c, o string, _ time.Duration) { metrics.Consumer.WithLabelValues(c, o).Inc() }
	p := cfg.ConsumerPrefix
	for _, c := range []struct {
		stream, durable, filter string
		h                       natsbus.Handler
	}{
		{"WM_ALERTS", p + "-raise", "wm.alert.raise.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleRaise(ctx, b) }},
		{"WM_ALERTS", p + "-ack", "wm.alert.ack.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleAck(ctx, b) }},
		{"WM_CHAT", p + "-chat-outbound", "wm.chat.outbound.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleChatOutbound(ctx, b) }},
		{"WM_CHAT", p + "-chat-inbound", "wm.chat.inbound.>", func(ctx context.Context, _ string, b []byte) error { return eng.HandleChatInbound(ctx, b) }},
	} {
		if err := bus.Consume(ctx, c.stream, c.durable, c.filter, c.h); err != nil {
			return err
		}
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

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, 200, map[string]any{"status": "ok", "version": cfg.Version})
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if err := bus.Ready(); err != nil {
			writeJSON(w, 503, map[string]any{"status": "unavailable", "error": err.Error()})
			return
		}
		writeJSON(w, 200, map[string]any{"status": "ready"})
	})
	mux.Handle("GET /metrics", metrics.Handler())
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

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
