# WatchMAN

**AI video analytics for Indian jewellery shops and logistics companies. It runs on the CCTV cameras customers already have, processes video centrally in the WatchMAN office, and sends alerts on WhatsApp.**

> Status (Dec 2026): enterprise platform code-complete and verified in CI-equivalent runs (see
> [docs/enterprise/RELEASE-READINESS.md](docs/enterprise/RELEASE-READINESS.md)); go-live depends on the credentials,
> hardware and reviews listed in its GO-LIVE checklist. WatchMAN is **not an ERP** — it integrates with the customer's
> billing / logistics ERP, DVR/NVR and WhatsApp.
> HQ: Tamil Nadu. Founder: solo, full-time, software, AI/CV and sales background. Budget: ₹10–50 lakh for the first 12 months.

## The idea in one paragraph

Most Indian jewellery shops and logistics companies already have CCTV, but nobody watches it until something goes wrong. WatchMAN connects to the shop's existing DVR or NVR (no AI box at the customer site) and analyses the video on GPU servers in the WatchMAN office. It sends **verified alerts with a 10-second clip on WhatsApp, in Tamil and English**: a masked person at the door, a tray out too long, a customer left alone with jewellery, a truck stuck at the dock, smoke in the godown, or a parcel needed for a damage claim. The first two customers are the founder's own jewellery shop and logistics company.

## Platform architecture

Cameras stay on the customer's existing DVR/NVR. The **stream-gateway** in the WatchMAN office k3s cluster is the single
owner of every RTSP connection (directly, or through an optional WireGuard connector); **vision-worker** pulls frames,
runs GPU detection + rule packs and verifies candidates through the **ai-brain** multi-provider AI router; events flow over
**NATS JetStream** to the **gateway** (system-of-record writes, alert policy, public API) and the **notifier** (WhatsApp /
SMS / voice / push with escalation). **Supabase** (Postgres + pgvector, Auth, Storage, Realtime, RLS on every table) is
the system of record. All ingress goes through Cloudflare Tunnel; nothing listens on a public port.

```
DVR/NVR --RTSP--> stream-gateway --frames--> vision-worker --event.detected--> NATS --> gateway --alert.raise--> notifier --> WhatsApp/SMS/voice/push
                       |  clips -> Supabase Storage              |  verify -> ai-brain (Vertex Gemini · Claude · OpenAI · Azure · Bedrock · local Qwen-VL · Sarvam)
web (Next.js) / mobile (Expo) --HTTPS via Cloudflare Tunnel--> gateway --> Supabase (RLS)     WhatsApp inbound --> gateway --> ai-brain assistant
```

Full design: [docs/enterprise/00-blueprint.md](docs/enterprise/00-blueprint.md) · service contracts:
[contracts/README.md](contracts/README.md).

| Component | Language / stack | Role |
|---|---|---|
| [`services/stream-gateway`](services/stream-gateway) | Rust (tokio, axum, FFmpeg) | DVR connection owner, pre-event ring buffer, MJPEG/JPEG frames, clip cutting + upload, camera health, sharded per camera |
| [`services/vision-worker`](services/vision-worker) | Python (GPU, ONNX/TensorRT) | Detection, tracking, pose, ANPR, consented faces, jewellery + logistics rule packs, two-stage verification |
| [`services/ai-brain`](services/ai-brain) | Python (FastAPI) | AI router with budgets/fallback/PII redaction, WhatsApp assistant (Tamil + English, voice notes), captions + pgvector RAG, summaries, MCP server |
| [`services/gateway`](services/gateway) | Go | Public REST API (OpenAPI 3.1), JWT/API-key auth, RBAC, tenant isolation, alert policy, ERP + WhatsApp webhooks, emergency controls, admin |
| [`services/notifier`](services/notifier) | Go | Alert fan-out, escalation chains, quiet hours, dedupe, SMS/voice fallback, Expo/FCM/APNs/Web Push, DLQ |
| [`apps/web`](apps/web) | Next.js (TypeScript) | Role-scoped control panel (super-admin, tenant, site, technician, dealer), PWA, Tamil + English |
| [`apps/mobile`](apps/mobile) | Expo React Native | Customer mode (alerts, clips, SOS, assistant) and technician mode (surveys, offline queue) |
| [`supabase`](supabase) | SQL + pgTAP | Migrations, RLS, storage buckets, seed, database tests |
| [`infra`](infra) | YAML / HCL / shell | Docker Compose (dev), k3s + Argo CD (prod), NATS bootstrap, observability, Terraform (Cloudflare, GCP, Supabase), office watchdog |
| [`ml`](ml) | Python | Model registry, training/export/eval scripts, licence check |

## Quick start

```bash
make dev-up        # generate infra/compose/.env with random secrets, start the full local stack (CPU inference)
                   # web :3000 · api :8080 · supabase :8000 · grafana :3001 · mailpit :8025
make test-all      # Go, Rust, Python, Node, pgTAP and infra test suites
make lint-all      # every linter / formatter / type checker
make security-scan # gitleaks, trivy, semgrep, govulncheck, cargo audit, pip-audit, npm audit (whichever are installed)
make help          # all targets
```

Each component's README has its configuration table, run/test commands and failure-mode coverage.

## UI v2 (web + mobile)

The web panel (`apps/web`, Next.js 16) and the mobile app (`apps/mobile`, Expo) were rebuilt on one design system
(dark first, light theme, English + Tamil, phone widths down to 360 px). Screenshots, made in mock mode with demo
data, are in [docs/screenshots/v2/](docs/screenshots/v2/README.md).

| Web area | Screens | Who uses it |
|---|---:|---|
| Sign-in, account and public pages | 22 | everyone (incl. public verify, live-share, shipment-proof and privacy-request links) |
| Monitor | 46 | tenant owners, managers, viewers |
| Configure | 50 | tenant owners and admins |
| Organisation | 30 | tenant owners and admins |
| Platform admin | 40 | WatchMAN staff (MFA required) |
| Dealer and technician | 22 | dealers, field technicians |
| **Total** | **210** | registry: `apps/web/src/lib/screens/` · spec: [docs/ui-rebuild/SCREENS.md](docs/ui-rebuild/SCREENS.md) |

Mobile: customer mode (home, alerts, live, playback, SOS, emergency, arm/disarm schedule, staff face enrolment,
assistant) and technician mode (jobs, surveys, commissioning, signature, offline queue). There are 55 screenshots.

Live video plays as HLS in every browser: Safari natively, and Chromium and Firefox through
[hls.js](https://github.com/video-dev/hls.js) (Apache-2.0, pinned and lazy-loaded). The player has error recovery and
falls back to the latest snapshot when a stream cannot play.

**Try it without a backend (mock mode):**

```bash
cd apps/web && npm ci && npm run build:mock && PORT=3000 node scripts/start-standalone.mjs   # http://localhost:3000
cd apps/mobile && npm ci && npm run start:mock                                               # Expo (press w for web)
```

| Demo login (mock mode only) | Role |
|---|---|
| `owner@lakshmijewellers.in` | jewellery tenant owner (Lakshmi Jewellers, 3 showrooms) |
| `owner@kaveri-logistics.in` | logistics tenant owner (Kaveri Logistics) |
| `manager@lakshmijewellers.in` · `viewer@lakshmijewellers.in` | site manager · viewer |
| `admin@watchman.in` · `support@watchman.in` | WatchMAN super-admin · support (MFA) |
| `dealer@securetech.in` · `tech@watchman.in` | dealer · technician |

Password `WatchMAN@demo1`, authenticator code `123456`. Mobile mock: any email (its local part picks the role, e.g.
`technician@demo.in`) or a phone number with OTP `123456`. Mock mode is refused in production builds.

## Documentation map

| Where | What |
|---|---|
| [docs/enterprise/](docs/enterprise) | Enterprise blueprint, failure modes, RBAC, security, operations, [security audit](docs/enterprise/security-audit-2026-12.md), [release readiness + go-live checklist](docs/enterprise/RELEASE-READINESS.md) |
| [docs/adr/](docs/adr) | Architecture decision records (central processing, NATS, Supabase, AI router, licences, zero inbound ports, GitOps, backups) |
| [docs/runbooks/](docs/runbooks) | Incident runbooks (office down, power cut, ISP failover, GPU node failure, DLQ replay, secret rotation, WhatsApp ban, …) |
| [contracts/](contracts) | Service contracts of record (NATS subjects, payload schemas, OpenAPI) |
| [SECURITY.md](SECURITY.md), [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) | Vulnerability disclosure, dependency licences |
| `docs/00`–`13` below | The original business plan (market, pricing, MVP spec, roadmap, legal, budget, risks) |

## Business plan: read in this order

| # | Document | What it answers |
|---|----------|-----------------|
| 0 | [docs/00-executive-summary.md](docs/00-executive-summary.md) | The whole plan on 2 pages |
| 1 | [docs/01-decisions-log.md](docs/01-decisions-log.md) | Every question asked and the founder's answer |
| 2 | [docs/02-market-and-competitors.md](docs/02-market-and-competitors.md) | Who exists globally and in India, how many serve jewellery and logistics, and what they can and cannot do |
| 3 | [docs/03-swot-and-strategy.md](docs/03-swot-and-strategy.md) | SWOT, five-forces analysis, positioning, moat |
| 4 | [docs/04-business-model-and-pricing.md](docs/04-business-model-and-pricing.md) | RaaS vs SaaS vs pay-per-use, final prices in INR, unit economics, 3-year model |
| 5 | [docs/05-architecture.md](docs/05-architecture.md) | How it works with central processing in the office: connection options, servers, software stack |
| 6 | [docs/06-hardware-bom.md](docs/06-hardware-bom.md) | What to buy for the WatchMAN office and what each customer needs |
| 7 | [docs/07-product-spec-mvp.md](docs/07-product-spec-mvp.md) | Every MVP feature (jewellery and logistics), with acceptance criteria |
| 8 | [docs/08-roadmap.md](docs/08-roadmap.md) | 90-day pilot plan, 12-month plan, 3-year vision |
| 9 | [docs/09-go-to-market.md](docs/09-go-to-market.md) | Selling in Tamil Nadu: direct, dealers, associations, insurers |
| 10 | [docs/10-legal-compliance.md](docs/10-legal-compliance.md) | Company registration, DPDP Act, CCTV rules, contracts, trademark |
| 11 | [docs/11-budget-and-financials.md](docs/11-budget-and-financials.md) | 12-month budget, revenue scenarios |
| 12 | [docs/12-risks.md](docs/12-risks.md) | Risk register with mitigations |
| 13 | [docs/13-open-questions.md](docs/13-open-questions.md) | What is still undecided |

### Research appendix (about 38,000 words with sources)

- [01 Global landscape](docs/research/01-global-landscape.md): about 45 companies, market size, global pricing
- [02 India landscape](docs/research/02-india-landscape.md): 33 Indian players, INR pricing, regulation, go-to-market realities
- [03 Jewellery vertical](docs/research/03-jewellery-vertical.md): every jewellery-focused vendor, theft patterns, 20 use cases
- [04 Logistics vertical](docs/research/04-logistics-vertical.md): about 75 companies, 18 use cases, sizing
- [05 Technology and hardware](docs/research/05-technology-hardware.md): architecture, INR parts list, model licences, unit economics
- [06 Business models](docs/research/06-business-models.md): RaaS / SaaS / usage / outcome comparison

> Research note: figures tagged *[Est]* are estimates, and *[K-verify]* means "from prior knowledge, verify before using publicly". Several vendor sites were blocked during research. Treat competitor pricing as indicative.
