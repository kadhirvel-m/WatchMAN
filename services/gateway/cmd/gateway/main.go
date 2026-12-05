// Command gateway is the WatchMAN public REST API, webhook intake and event /
// health ingestion service.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/watchman/gateway/internal/adapters/aibrain"
	"github.com/watchman/gateway/internal/adapters/httpapi"
	"github.com/watchman/gateway/internal/adapters/memory"
	"github.com/watchman/gateway/internal/adapters/natsbus"
	"github.com/watchman/gateway/internal/adapters/netprobe"
	"github.com/watchman/gateway/internal/adapters/notifierclient"
	"github.com/watchman/gateway/internal/adapters/postgres"
	"github.com/watchman/gateway/internal/adapters/prometheus"
	"github.com/watchman/gateway/internal/adapters/razorpay"
	"github.com/watchman/gateway/internal/adapters/streamgw"
	"github.com/watchman/gateway/internal/adapters/supabase"
	"github.com/watchman/gateway/internal/adapters/whatsapp"
	"github.com/watchman/gateway/internal/app"
	"github.com/watchman/gateway/internal/config"
	"github.com/watchman/gateway/internal/contracts"
	"github.com/watchman/gateway/internal/platform/clock"
	"github.com/watchman/gateway/internal/platform/envcfg"
	"github.com/watchman/gateway/internal/platform/ids"
	"github.com/watchman/gateway/internal/platform/logx"
	"github.com/watchman/gateway/internal/platform/netguard"
	"github.com/watchman/gateway/internal/platform/telemetry"
	"github.com/watchman/gateway/internal/ports"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "gateway:", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load(envcfg.New())
	if err != nil {
		return fmt.Errorf("invalid configuration:\n%w", err)
	}
	log := logx.New(cfg.Service, cfg.LogLevel, os.Stdout)
	slog.SetDefault(log)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	shutdownTracing, err := telemetry.SetupTracing(ctx, "watchman-gateway", cfg.Version, cfg.OTLPEndpoint, cfg.TraceSample)
	if err != nil {
		return err
	}
	metrics := telemetry.NewMetrics("wm_gateway")

	var store ports.Store
	var secrets ports.SecretStore
	var readyDB func(context.Context) error
	switch cfg.Store {
	case "postgres":
		maxConns := cfg.DBMaxConns
		if maxConns < 1 || maxConns > config.MaxDBConns {
			return fmt.Errorf("WM_DB_MAX_CONNS must be within [1,%d]", config.MaxDBConns)
		}
		pg, err := postgres.Open(ctx, cfg.DatabaseURL, int32(maxConns), postgres.Options{KEK: cfg.DBSecretKEK, StatementTimeout: cfg.DBStatementTimeout})
		if err != nil {
			return err
		}
		defer pg.Close()
		store, secrets, readyDB = pg, pg, pg.Ping
	default:
		mem := memory.New()
		store, secrets, readyDB = mem, mem, mem.Ping
		log.Warn("using in-memory store (WM_ENV=dev only)")
	}

	var pub ports.Publisher
	var bus *natsbus.Bus
	if cfg.NATSURL != "" {
		bus, err = natsbus.Connect(cfg.NATSURL, cfg.NATSName, cfg.NATSCreds, log)
		if err != nil {
			return err
		}
		defer bus.Close()
		bus.AutoCreate, bus.Shards = cfg.NATSAutoCreate, cfg.StreamGatewayN
		ectx, cancel := context.WithTimeout(ctx, 15*time.Second)
		if err := bus.EnsureStreams(ectx); err != nil {
			cancel()
			return err
		}
		cancel()
		pub = bus
	} else {
		pub = memory.NewBus()
		log.Warn("WM_NATS_URL not set: messages are recorded in memory only (dev)")
	}

	var signer ports.ObjectSigner = memory.Signer{}
	var idp ports.IdentityProvider = &memory.IdP{}
	if cfg.SupabaseURL != "" && cfg.SupabaseServiceRoleKey != "" {
		sb := supabase.New(cfg.SupabaseURL, cfg.SupabaseServiceRoleKey)
		signer, idp = sb, sb
	}

	a := app.New(store, secrets, pub, signer, clock.Real{}, log, metrics, app.Config{
		StormThreshold: cfg.StormThreshold, StormWindow: cfg.StormWindow, EvidenceKeyID: cfg.EvidenceKeyID, EvidenceKey: cfg.EvidenceKey,
		APIKeyPepper: cfg.APIKeyPepper, SupportUserIDs: cfg.SupportUserIDs, DrillPageSupport: cfg.DrillPageSupport, DrillAckWindow: cfg.DrillAckWindow, SupplierStateCode: cfg.SupplierStateCode, SupplierGSTIN: cfg.SupplierGSTIN,
		PublicBaseURL: cfg.PublicBaseURL, APIKeyEnv: map[bool]string{true: "live", false: "test"}[cfg.Env == "prod"],
		DetentionLimit: cfg.DetentionLimit, VisitPairWindow: cfg.VisitPairWindow, MediaFetchToken: cfg.MediaFetchToken, InternalAPIToken: cfg.InternalAPIToken,
		AIBrainURL: cfg.AIBrainURL, WhatsAppAPIBase: cfg.WhatsAppAPIBase, WhatsAppToken: cfg.WhatsAppToken, MediaMaxBytes: cfg.MediaMaxBytes,
	})
	a.IdP = idp
	a.Prober = netprobe.New()
	guard, err := netguard.New(cfg.DestDenyCIDRs, cfg.DestAllowCIDRs)
	if err != nil {
		return err
	}
	a.NetGuard = guard
	if up, ok := signer.(ports.ObjectUploader); ok {
		a.Uploader = up
	} else if cfg.Env == "dev" {
		a.Uploader = &memory.Storage{}
	}
	if dl, ok := signer.(ports.ObjectDownloader); ok {
		a.Downloader = dl
	} else if ms, ok := a.Uploader.(*memory.Storage); ok {
		a.Downloader = ms
	}
	if cfg.AIBrainURL != "" {
		ab := aibrain.New(cfg.AIBrainURL, cfg.InternalAPIToken)
		a.Assistant, a.AIProviders, a.AI = ab, ab, ab
	}
	if cfg.PrometheusURL != "" {
		a.Prom = prometheus.New(cfg.PrometheusURL)
	}
	if cfg.WhatsAppToken != "" {
		a.Media = &whatsapp.MediaClient{Base: cfg.WhatsAppAPIBase, Token: cfg.WhatsAppToken, MaxBytes: cfg.MediaMaxBytes}
	}
	if rz := razorpay.New(cfg.RazorpayKeyID, cfg.RazorpayKeySecret, cfg.RazorpayAPIBase); rz != nil {
		a.Payments = rz // unset: POST /invoices/{id}/payment-link answers 503
	}
	if nc := notifierclient.New(cfg.NotifierURL, cfg.InternalAPIToken); nc != nil {
		a.Shares = nc // unset: WhatsApp shipment shares report wa_status unavailable
	}
	if cfg.StreamGatewayURL != "" {
		sg := streamgw.New(cfg.StreamGatewayURL, cfg.StreamGatewayN, cfg.InternalAPIToken)
		a.Snapshots, a.Cameras, a.Streams = sg, sg, sg
	}
	if bus != nil {
		a.Bus = bus
		a.DLQ = bus
	}
	reg := app.NewRegistry()
	jwtv := &httpapi.JWTVerifier{Secret: cfg.JWTSecret, JWKSURL: cfg.JWKSURL, Issuer: cfg.JWTIssuer, Audience: cfg.JWTAudience, MaxTTL: cfg.JWTMaxTTL, Leeway: 30 * time.Second}
	var rateStore httpapi.RateStore
	if cfg.RateLimitBackend == "nats" && bus != nil {
		rateStore = natsbus.NewKVRateStore(bus.JS, cfg.RateLimitKVBucket, cfg.NATSAutoCreate)
	}
	srv := httpapi.New(a, reg, jwtv, httpapi.Options{
		RateStore:   rateStore,
		CORSOrigins: cfg.CORSOrigins, TrustedProxies: cfg.TrustedProxies, ClientIPHeader: cfg.ClientIPHeader, MaxBodyBytes: cfg.MaxBodyBytes,
		MaxUploadBytes: cfg.MaxUploadBytes, RateIPPerSec: cfg.RateIPPerSec, RateIPBurst: cfg.RateIPBurst, RatePrincipalPerSec: cfg.RatePrincipalPerSec,
		RatePrincipalBurst: cfg.RatePrincipalBurst, AuthFailLimit: cfg.AuthFailLimit, AuthFailWindow: cfg.AuthFailWindow, AuthLockout: cfg.AuthLockout,
		RequestTimeout: cfg.RequestTimeout, RequireMFAPlatform: cfg.RequireMFAForPlatform, WhatsAppVerifyToken: cfg.WhatsAppVerifyToken,
		WhatsAppAppSecret: cfg.WhatsAppAppSecret, RazorpaySecret: cfg.RazorpayWebhookSecret, Version: cfg.Version,
		InternalToken: cfg.InternalAPIToken, MediaFetchToken: cfg.MediaFetchToken,
	}, log)
	srv.Ready = func(ctx context.Context) error {
		if err := readyDB(ctx); err != nil {
			return errors.New("database unavailable") // P03: readiness fails, API drained
		}
		if bus != nil {
			return bus.Ready()
		}
		return nil
	}

	var wg sync.WaitGroup
	if bus != nil {
		bus.Permanent = func(err error) bool { return errors.Is(err, app.ErrPermanent) }
		bus.OnOutcome = func(c, o string, d time.Duration) {
			metrics.ConsumerMsgs.WithLabelValues(c, o).Inc()
			metrics.ConsumerLatency.WithLabelValues(c).Observe(d.Seconds())
		}
		p := cfg.ConsumerPrefix
		consumers := []struct {
			stream, durable, filter string
			h                       natsbus.Handler
		}{
			{"WM_EVENTS", p + "-events", "wm.event.detected.>", func(ctx context.Context, subj string, b []byte) error {
				_, err := a.IngestEvent(ctx, natsbus.LastToken(subj), b)
				return err
			}},
			{"WM_HEALTH", p + "-health-camera", "wm.health.camera.>", func(ctx context.Context, subj string, b []byte) error {
				_, err := a.HandleCameraHealth(ctx, natsbus.LastToken(subj), b)
				return err
			}},
			{"WM_HEALTH", p + "-health-service", "wm.health.service.>", func(ctx context.Context, subj string, b []byte) error { return a.Health.Handle(b) }},
			{"WM_ALERTS", p + "-alert-delivery", "wm.alert.delivery.>", func(ctx context.Context, subj string, b []byte) error {
				return a.HandleDelivery(ctx, natsbus.LastToken(subj), b)
			}},
			// clip.ready lives on the WM_CTRL fan-out stream; the durable makes
			// exactly one gateway replica persist each clip (contract v1.1 R1).
			{"WM_CTRL", p + "-clip-ready", "wm.cmd.clip.ready.>", func(ctx context.Context, subj string, b []byte) error {
				return a.HandleClipReady(ctx, natsbus.LastToken(subj), b)
			}},
			// contract v1.2 (one durable per subject, so the -events durable never
			// sees, and never dead-letters, the new wm.event.* subjects)
			{"WM_EVENTS", p + "-escrow", "wm.event.escrow.>", func(ctx context.Context, subj string, b []byte) error {
				if err := contracts.Validate("event.escrow", b); err != nil {
					return app.Permanent(err)
				}
				return a.HandleEscrowManifest(ctx, natsbus.LastToken(subj), b)
			}},
			{"WM_EVENTS", p + "-rule-test", "wm.event.rule_test.result.>", func(ctx context.Context, subj string, b []byte) error {
				m, err := app.ValidatedMap("event.rule_test.result", natsbus.LastToken(subj), b)
				if err != nil {
					return err
				}
				return a.RuleTestResult(ctx, natsbus.LastToken(subj), m)
			}},
			{"WM_EVENTS", p + "-suppression-proposed", "wm.event.suppression_proposed.>", func(ctx context.Context, subj string, b []byte) error {
				m, err := app.ValidatedMap("event.suppression_proposed", natsbus.LastToken(subj), b)
				if err != nil {
					return err
				}
				return a.SuppressionProposed(ctx, natsbus.LastToken(subj), m)
			}},
			{"WM_EVENTS", p + "-suppression-hits", "wm.event.suppression_hits.>", func(ctx context.Context, subj string, b []byte) error {
				m, err := app.ValidatedMap("event.suppression_hits", natsbus.LastToken(subj), b)
				if err != nil {
					return err
				}
				return a.SuppressionHits(ctx, natsbus.LastToken(subj), m)
			}},
			{"WM_EVENTS", p + "-appearance", "wm.event.appearance.>", func(ctx context.Context, subj string, b []byte) error {
				return a.HandleAppearance(ctx, natsbus.LastToken(subj), b)
			}},
			{"WM_EVENTS", p + "-heatmap", "wm.event.heatmap.>", func(ctx context.Context, subj string, b []byte) error {
				return a.HandleHeatmap(ctx, natsbus.LastToken(subj), b)
			}},
			{"WM_HEALTH", p + "-health-recorder", "wm.health.recorder.>", func(ctx context.Context, subj string, b []byte) error {
				if err := contracts.Validate("health.recorder", b); err != nil {
					return app.Permanent(err)
				}
				return a.HandleRecorderHealth(ctx, natsbus.LastToken(subj), b)
			}},
			{"WM_HEALTH", p + "-health-bandwidth", "wm.health.bandwidth.>", func(ctx context.Context, subj string, b []byte) error {
				if err := contracts.Validate("health.bandwidth", b); err != nil {
					return app.Permanent(err)
				}
				return a.HandleBandwidthHealth(ctx, natsbus.LastToken(subj), b)
			}},
			{"WM_HEALTH", p + "-health-quality", "wm.health.quality.>", func(ctx context.Context, subj string, b []byte) error {
				return a.HandleQuality(ctx, natsbus.LastToken(subj), b)
			}},
			{"WM_ALERTS", p + "-alert-incident", "wm.alert.incident.>", func(ctx context.Context, subj string, b []byte) error {
				if err := contracts.Validate("alert.incident", b); err != nil {
					return app.Permanent(err)
				}
				return a.HandleAlertIncident(ctx, natsbus.LastToken(subj), b)
			}},
			// v1.2.1: stream-gateway deterrence output results
			{"WM_EVENTS", p + "-deterrence-result", "wm.event.deterrence.>", func(ctx context.Context, subj string, b []byte) error {
				return a.HandleDeterrenceResult(ctx, natsbus.LastToken(subj), b)
			}},
			// vision-worker escrow keyframe hints -> owning stream-gateway shard (HTTP bridge)
			{"WM_CMD", p + "-escrow-keyframe", "wm.cmd.escrow.keyframe.>", func(ctx context.Context, subj string, b []byte) error {
				if err := contracts.Validate("cmd.escrow.keyframe", b); err != nil {
					return app.Permanent(err)
				}
				return a.HandleEscrowKeyframe(ctx, subj, b)
			}},
		}
		for _, c := range consumers {
			if err := bus.Consume(ctx, c.stream, c.durable, c.filter, c.h); err != nil {
				return err
			}
		}
	}

	// periodic jobs: emergency auto-expiry, offline sweeper (V01/V12), P11 billing.
	ticker := func(name string, every time.Duration, f func(context.Context) error) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			t := time.NewTicker(every)
			defer t.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-t.C:
					jctx, cancel := context.WithTimeout(ctx, every)
					if err := f(jctx); err != nil {
						log.Warn("periodic job failed", "job", name, "err", err)
					}
					cancel()
				}
			}
		}()
	}
	ticker("expire_emergencies", cfg.SweepInterval, func(ctx context.Context) error { _, err := a.ExpireEmergencies(ctx); return err })
	ticker("offline_sweep", cfg.SweepInterval, func(ctx context.Context) error { _, err := a.SweepOfflineCameras(ctx); return err })
	ticker("vehicle_visits", 5*time.Minute, func(ctx context.Context) error { _, err := a.SweepVehicleVisits(ctx); return err })
	ticker("rule_tests", 30*time.Second, func(ctx context.Context) error { a.DispatchRuleTests(ctx); return nil })
	ticker("stream_state_resync", 5*time.Minute, a.ResyncStreamState)
	ticker("emergency_drills", time.Minute, func(ctx context.Context) error { _, err := a.SweepDrills(ctx); return err })
	ticker("billing_sweep", time.Hour, func(ctx context.Context) error { _, err := a.SweepBilling(ctx); return err })
	if cfg.Store == "postgres" && cfg.DBMaintenance {
		var lastRetention time.Time
		ticker("db_maintenance", app.MaintenanceInterval, func(ctx context.Context) error {
			daily := time.Since(lastRetention) > 20*time.Hour
			if err := a.RunDBMaintenance(ctx, daily); err != nil {
				return err
			}
			if daily {
				lastRetention = time.Now()
			}
			return nil
		})
	}
	if del, ok := signer.(ports.ObjectDeleter); ok && cfg.Store == "postgres" {
		ticker("storage_purge", 5*time.Minute, func(ctx context.Context) error { _, err := a.ProcessPurgeQueue(ctx, del, 200); return err })
	}
	instance := ids.NewV4()[:8]
	ticker("service_health", 30*time.Second, func(ctx context.Context) error {
		st := "ok"
		checks := map[string]any{"database": map[string]any{"status": "ok"}}
		if err := readyDB(ctx); err != nil {
			st = "degraded"
			checks["database"] = map[string]any{"status": "down", "detail": "unreachable"}
		}
		return pub.Publish(ctx, "wm.health.service.gateway", "", map[string]any{"schema_version": 1, "service": "gateway", "instance": instance,
			"version": cfg.Version, "status": st, "checks": checks, "at": time.Now().UTC().Format(time.RFC3339Nano)})
	})
	wg.Add(1)
	go func() { defer wg.Done(); srv.Janitor(ctx) }()

	hs := &http.Server{Addr: cfg.HTTPAddr, Handler: srv.Handler(), ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 60 * time.Second,
		WriteTimeout: 60 * time.Second, IdleTimeout: 120 * time.Second, MaxHeaderBytes: 64 << 10}
	errCh := make(chan error, 1)
	go func() {
		log.Info("gateway listening", "addr", cfg.HTTPAddr, "env", cfg.Env, "version", cfg.Version)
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
	sctx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := hs.Shutdown(sctx); err != nil {
		log.Error("http shutdown", "err", err)
	}
	if bus != nil {
		bus.Close()
	}
	wg.Wait()
	_ = shutdownTracing(sctx)
	return nil
}
