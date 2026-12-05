# Local development stack (docker compose)

Runs the whole product on one machine: all six services, NATS JetStream (+ bootstrap), a minimal
self-hosted Supabase, fake XMEye/Dahua DVRs, and the full observability stack.

```
make dev-env      # writes infra/compose/.env with random secrets + signed anon/service JWTs (mode 600, git-ignored)
make dev-up       # build + start everything (CPU inference)
make dev-infra    # only infra: NATS, Supabase, fake DVRs, observability (run services from your IDE)
make dev-up-gpu   # with NVIDIA GPU + DCGM exporter (docker-compose.gpu.yml)
make dev-down     # stop (keep volumes)   |   make dev-clean  # stop + delete volumes
```

| URL (127.0.0.1 only) | What |
|---|---|
| http://localhost:3000 | web control panel |
| http://localhost:8080/api/v1 | gateway API |
| http://localhost:8000 | Supabase (Kong: `/auth/v1`, `/rest/v1`, `/storage/v1`, `/realtime/v1`; `/` = Studio, basic auth `DASHBOARD_*`) |
| postgres://localhost:54322 | Postgres (user `postgres`, password in `.env`) |
| http://localhost:3001 | Grafana (admin / `GRAFANA_ADMIN_PASSWORD`), provisioned dashboards under *WatchMAN* |
| http://localhost:9090 / :9093 | Prometheus / Alertmanager |
| http://localhost:8025 | Mailpit (GoTrue invite/recovery emails) |
| nats://localhost:4222, http://localhost:8222 | NATS / monitoring |
| rtsp://localhost:5541, :5542 | fake XMEye / Dahua DVRs |

## Components

| Service | Image | Notes |
|---|---|---|
| `nats` + `nats-bootstrap` | nats:2.10.29, nats-box | `infra/nats/nats.conf` (per-service users, least privilege); bootstrap creates contract streams/consumers + notifier KV buckets (`WM_NOTIFIER_JOBS/LEASES/STATE`) idempotently; break-glass `ops` user for DLQ replay ([runbook](../../docs/runbooks/dlq-replay.md)) |
| `db` + `db-migrate` | supabase/postgres:15.8.1.020 | init SQL in `supabase/` (role passwords, JWT GUCs, `_realtime`, `wm_metrics` login password only — heartbeat/grants live in migrations); `migrate.sh` applies `supabase/migrations` + `seed.sql`, tracked in `supabase_migrations.schema_migrations` |
| `auth`, `rest`, `realtime`, `storage`, `meta`, `studio`, `kong`, `mailpit` | pinned Supabase images | GoTrue: signup disabled, 15-min JWT, refresh rotation, TOTP MFA; storage = local file backend (`STORAGE_BACKEND=s3` + `--profile objstore` for MinIO) |
| `mediamtx` + `dvr-xmeye` / `dvr-dahua` | mediamtx 1.9.3-ffmpeg + `dvr-sim` | see below |
| `stream-gateway`, `vision-worker`, `ai-brain`, `gateway`, `notifier`, `web` | built from `services/*`, `apps/web` | `WM_*` env per contracts §0; NATS URL carries the per-service user |
| `prometheus`, `alertmanager`, `loki`, `alloy`, `tempo`, `otel-collector`, `grafana`, `postgres-exporter`, `nats-exporter` | pinned | configs in `infra/observability/` |

### Alternative: Supabase CLI
`supabase start` (from the repo root, uses `supabase/config.toml`) gives the same APIs on
:54321/:54322. Then `docker compose up` everything except the Supabase services and point
`WM_SUPABASE_URL=http://host.docker.internal:54321` / `WM_DATABASE_URL=...:54322` in `.env`.
The shared cloud dev project (infra/terraform/supabase-dev) is a third option.

## Fake cameras / DVRs (`dvr-sim/`, `mediamtx/`)

Real cheap DVRs use URLs mediamtx cannot host, so `dvr-sim` (stdlib Python, RTSP-over-TCP proxy)
emulates them and forwards to mediamtx, which generates streams on demand with ffmpeg:

```
XMEye:  rtsp://localhost:5541/user=admin&password=<DVR_PASSWORD>&channel=<n>&stream=<0 main|1 sub>.sdp
Dahua:  rtsp://admin:<DVR_PASSWORD>@localhost:5542/cam/realmonitor?channel=<n>&subtype=<0|1>     (Digest auth)
```
(inside the compose network use `dvr-xmeye:554` / `dvr-dahua:554`)

| Channel | Behaviour | Exercises |
|---|---|---|
| 1–4 | healthy test pattern, H.264 (main 720p@10, sub 360p@5) | normal pipeline |
| 5 | frozen picture with advancing timestamps | V04 frozen detection |
| 6 | black frame | V05 tamper |
| 7 | H.265 main stream | V08 codec handling |
| 8 | publisher exits every 45 s | V01 reconnect/backoff |
| 9 | loops `media/sample.mp4` if present (bring your own clip; `*.mp4` is git-ignored) | realistic detection |

Device misbehaviour: wrong password → 401; after `DVR_LOCKOUT_FAILS` (3) failures the account
locks for 5 min even with the right password (**V02**); more than `DVR_MAX_SESSIONS` (2) sessions
per channel → `453 Not Enough Bandwidth` (**V03**). Tests: `python3 -m unittest -v` in `dvr-sim/`
(5 tests incl. `test_V02_*`, `test_V03_*`). Manually verified with ffprobe against mediamtx 1.9.3:
XMEye/Dahua substreams (h264 640x360), ch7 main (hevc 1280x720), 401 + lockout, 453.

## Security notes
Ports bind to 127.0.0.1 only; containers run with `no-new-privileges`; every secret is generated
per developer; nothing here is used in staging/prod (see `infra/k8s`). Alloy mounts the Docker
socket read-only to read container logs (dev only).
