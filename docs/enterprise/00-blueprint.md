# WatchMAN Enterprise Blueprint (v1.0)

> WatchMAN is **not an ERP**. It is an AI video-intelligence platform that *connects to* a customer's existing billing/logistics ERP, DVR/NVR and WhatsApp. It never replaces them.

Core qualities, in priority order: **Safety · Security · Accuracy · Reliability · Speed**.

## 1. System context

```mermaid
flowchart LR
  subgraph Customer site
    DVR[DVR/NVR + cameras]
    CONN[Secure connector WireGuard - optional]
  end
  subgraph Cloudflare
    CFT[Cloudflare Tunnel + WAF + Zero Trust Access]
  end
  subgraph WatchMAN office k3s cluster
    SG[stream-gateway - Rust]
    VW[vision-worker - Python GPU]
    AIB[ai-brain - Python agentic]
    GW[gateway API - Go]
    NT[notifier - Go]
    WEB[web control panel - Next.js]
    NATS[(NATS JetStream)]
    SB[(Supabase: Postgres+pgvector, Auth, Storage, Realtime)]
    OBS[Prometheus · Loki · Tempo · Grafana · Alertmanager]
  end
  DVR -- RTSP --> SG
  CONN -. tunnel .-> SG
  SG -- frames HTTP/MJPEG --> VW
  VW -- events --> NATS
  SG -- health --> NATS
  NATS --> GW & NT & AIB
  AIB <--> LLM[(AI router: Vertex Gemini default · Claude · OpenAI · Azure · Bedrock · vLLM/Ollama Qwen-VL · Sarvam)]
  NT <--> WA[WhatsApp Cloud API]
  WA -- inbound msgs webhook --> CFT --> GW --> NATS --> AIB
  WEB --> GW
  MOB[Expo mobile app] --> CFT
  GW & AIB & NT & VW & SG --> SB
  ERP[(Customer ERP: billing / TMS / e-way bill)] <--> GW
```

## 2. Services and ownership

| Service | Language | Responsibility |
|---|---|---|
| `services/stream-gateway` | **Rust** (tokio, axum) | Single owner of every DVR/NVR connection (cheap DVRs allow only 2–4 sessions). Per-camera supervisor with exponential backoff and a circuit breaker. Records a rolling pre-event buffer as stream-copied segments (no re-encode). Serves frames (MJPEG/JPEG at a requested fps) to vision workers. Cuts clips on request and uploads them to storage. Emits camera health. |
| `services/vision-worker` | **Python** (GPU) | Pulls frames and batches GPU inference. Detector, tracker, pose, number-plate OCR and consented staff faces. Rule packs (jewellery and logistics). Detection is two-stage: rule, then verification through the AI router. Publishes `event.detected`. |
| `services/ai-brain` | **Python** | Agentic assistant (WhatsApp natural-language Q&A, Tamil and English, voice notes). Multi-provider AI router. Event captioning and embeddings (pgvector RAG). Daily and weekly summaries. MCP server exposing WatchMAN tools. Evaluation harness. |
| `services/gateway` | **Go** | Public REST API (OpenAPI), Supabase JWT auth, RBAC, multi-tenancy, sites, cameras, zones, rules, events, alerts, users, roles, dealers, billing, audit, API keys, ERP and e-way bill integrations, WhatsApp webhook intake, emergency controls, admin. |
| `services/notifier` | **Go** | Alert fan-out: WhatsApp templates and session messages, escalation chains, SMS/voice fallback, dedupe, quiet hours, rate limits, delivery receipts, retries with a dead-letter queue. |
| `apps/web` | **Next.js** (App Router, TS) | Control panel with role-scoped portals: Super-admin (WatchMAN), Tenant owner/admin, Site manager, Viewer, Technician, Dealer. Tamil and English, installable as a PWA. |
| `apps/mobile` | **Expo React Native** | Customer mode (alerts, clips, acknowledge, assistant chat) and Technician mode (site survey, camera checklist, connector install). |
| `supabase/` | SQL | Migrations, row-level security (RLS), pgvector, storage buckets, seed data, pgTAP tests. |
| `infra/` | YAML/HCL | Docker Compose (dev), k3s/Helm (prod), Cloudflare Tunnel and Terraform, observability stack, backups, CI/CD. |

## 3. Key architecture decisions (ADR summary; full ADRs in `docs/adr/`)

1. **Central processing in the office** (founder decision). Edge is optional later. Bandwidth control is mandatory: substreams at 2–5 fps, high-res only for events.
2. **One connection per DVR channel**, owned by the stream-gateway. Vision workers never talk to DVRs directly.
3. **NATS JetStream** is the event bus: durable at-least-once delivery, consumers must be idempotent, idempotency key `event_id` (UUIDv7).
4. **Supabase** is the system of record (Supabase Cloud for dev, self-hosted for prod). The schema is **multi-tenant with RLS on every table**. Services use the service role only from inside the cluster.
5. **AI provider abstraction.** Every LLM/VLM call goes through `ai-router` with per-tenant and per-task policy, fallback chains, budgets and PII redaction. The default is Gemini on Vertex AI (asia-south1).
6. **Permissive licences only** (no AGPL or non-commercial weights). Checked in CI.
7. **Zero open inbound ports.** All ingress goes through Cloudflare Tunnel. Admin access is gated by Cloudflare Access, plus WireGuard for site links.
8. **Observability from day one:** OpenTelemetry traces, Prometheus metrics, Loki logs (JSON), Grafana dashboards and SLO alerts.
9. **Feature flags and kill switches** are stored in the database and cached with a short TTL. Emergency controls can mute, pause or force-escalate per tenant or site, or globally.

## 4. SLOs

| SLO | Target |
|---|---|
| Event → WhatsApp delivered (critical alerts) | p95 ≤ 30 s, p99 ≤ 60 s |
| Stream availability (excluding customer power/internet loss) | ≥ 99.0% per camera per month |
| API availability | 99.9% |
| False alerts | ≤ 2 per analysed camera per day after tuning |
| Assistant answer latency (WhatsApp) | p95 ≤ 15 s (text), ≤ 25 s (voice) |
| Recovery objectives | RPO ≤ 15 min (WAL archiving), RTO ≤ 1 h |

## 5. Roles (RBAC, see `rbac.md`)
`super_admin`, `support_agent`, `ops_engineer` (WatchMAN staff) · `dealer_admin`, `dealer_agent` · `tenant_owner`, `tenant_admin`, `site_manager`, `viewer`, `auditor` · `technician`. Permissions are fine-grained (`resource:action`), assigned per scope (global / dealer / tenant / site). Custom roles are allowed per tenant.

## 6. Vertical packs
- Jewellery: security, counter, staff, sales
- Logistics: gate, dock, claims, safety
- Platform: health/tamper (all sites)

Each rule has: id, pack, severity (`info|low|medium|high|critical`), schedule, zones, thresholds, cooldown, verification policy, escalation policy.

## 7. Quality gates
Unit, integration and contract tests in each language. Playwright end-to-end tests. Load tests (k6) on the API and alert pipeline. AI evaluations (golden Q&A set, false-alert replay set). Security: gitleaks, trivy, semgrep/CodeQL, `cargo audit`, `govulncheck`, `pip-audit`, `npm audit`, and an OWASP 2025 checklist. Every PR runs CI; main deploys to staging, and production uses a canary.
