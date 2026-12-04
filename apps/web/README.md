# WatchMAN web control panel (`apps/web`)

Role-scoped control panel for WatchMAN — the AI video-intelligence platform for Indian jewellery shops and
logistics companies. One Next.js app serves four portals: **WatchMAN super-admin / staff**, **tenant**
(owner, admin, site manager, viewer, auditor), **dealer** and **technician**. Every string ships in
**English and Tamil**, it works in light and dark themes, installs as a **PWA** (offline shell + Web Push ready)
and is responsive down to **360 px**.

It is a client of the Go gateway (`/api/v1`, `contracts/openapi.yaml`) and of Supabase (Auth + Realtime).
It never talks to DVRs, NATS or the database directly.

## Architecture

```
Browser ──(same-origin, cookies)──► Next.js (App Router, Node runtime)
   │                                  ├─ src/proxy.ts        per-request CSP nonce, Supabase session refresh, auth redirect
   │                                  ├─ Server Components    requireSession()/requirePermission() guards on every page
   │                                  ├─ /api/v1/[...path]    BFF proxy → WM_GATEWAY_URL/api/v1 (attaches JWT server-side,
   │                                  │                       CSRF same-origin check, read-only view-as enforcement,
   │                                  │                       traceparent, timeouts, body cap, Prometheus metrics)
   │                                  ├─ server actions       login (password / magic link / phone OTP), TOTP MFA, locale,
   │                                  │                       tenant switch, audited read-only "view as"
   │                                  └─ /healthz /readyz /metrics
   └──(wss, anon key + user JWT)──► Supabase Realtime (alerts, camera_health; RLS-scoped) — polling fallback
```

* **Data layer**: TanStack Query on the client. API types are **generated** from `contracts/openapi.yaml`
  (`npm run gen:api` → `src/lib/api/generated.ts`); `src/lib/api/types.ts` only names them
  (`Site = components['schemas']['Sites']`, `ResponseOf<'/dashboard','get'>`, …). `src/lib/api/client.ts` calls
  the gateway through `get/post/put/patch/del(route, …)`, whose route must be a path the contract declares for that
  method and whose query/body/response types come from the generated operation — an off-contract call does not
  compile. `jsonb` columns are narrowed with `src/lib/api/json.ts`. Optimistic updates with rollback for alert
  responses, rule toggles, camera analysis toggle, feature flags, user roles and technician checklists.
* **Auth**: `@supabase/ssr` cookies. Email+password, magic link (PKCE callback `/auth/callback`), phone OTP.
  **TOTP MFA (AAL2) is mandatory** for `super_admin, support_agent, ops_engineer, tenant_owner, tenant_admin,
  dealer_admin` (and anything the gateway flags `mfa_required`) — enforced server-side in `requireSession()`.
* **RBAC**: navigation is filtered by permission (cosmetic) and **every page calls `requirePermission()` on the
  server** (authoritative, redirects to `/forbidden`). The gateway's singular permission vocabulary
  (`alert:ack`, `camera:live_view`, `platform:ops`…) is translated in `src/lib/rbac/gateway-adapter.ts`, the only
  file that knows both vocabularies; grants are scoped to the active tenant.
* **Active tenant / impersonation**: the BFF sends the active tenant as `X-WM-Tenant-Id`. Support/ops staff with
  `platform:impersonate` start a 30-minute read-only "view as" session for a tenant user (`/admin/view-as` →
  `POST /admin/impersonations`); the returned token is kept in an httpOnly cookie and sent as `X-WM-View-As`
  (ended with `DELETE /admin/impersonations/{id}`). Writes are blocked in three places: UI (`useMe().can`), the BFF
  (403 for any non-GET) and the gateway.
* **Web Push**: with `NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY` set, "Enable on this browser" subscribes via the service
  worker and registers `POST /push/subscriptions {platform: "webpush", token: endpoint, keys}`.
* **i18n**: `next-intl` without locale routing (cookie `NEXT_LOCALE`, falls back to `Accept-Language`).
  Times are always rendered in `Asia/Kolkata` (P14). `npm run i18n:check` fails on any missing/extra key,
  empty string, missing placeholder, or literal key used in code that is absent from `en.json`.
* **Mock mode** (`NEXT_PUBLIC_WM_MOCK=1`): the BFF answers `/api/v1/*` from MSW request handlers
  (`src/mocks/handlers.ts`) over an in-memory fixture DB (`src/mocks/fixtures.ts`, typed with the generated schemas)
  with gateway-vocabulary RBAC, tenant isolation, `config_versions`, `If-Match` and validation rules. Handlers are
  registered with `route(method, specPath, …)` (typed against the contract); every mocked response in every Vitest
  test is validated against the spec's response schema with ajv (`src/test/contract.ts`), and an unmatched
  `/api/v1` request fails the test.
  A yellow banner is always shown in mock mode.

### Portals & pages

| Portal | Pages |
|---|---|
| Super-admin / staff | Global overview (tenants, sites, cameras online %, alerts/hour, SLOs, AI cost) · Tenants (status: shadow/grace/read-only/paused with reason) · Dealers · Plans & pricing · Invoices & payments · Feature flags (rollout %) · AI providers (health, circuit, test, per-task/tenant fallback chain + budget) · Global emergency · Incidents · Support tickets · Audit explorer · System health (services, NATS queues, DLQ replay, GPU utilisation/memory, consumer backlog) · Maintenance windows · View as tenant |
| Tenant | Live dashboard · Alerts inbox (filters, ack / false alarm / real incident / escalate, signed clip player with V10 notice, sealed evidence pack + verification) · Event timeline + search (site, camera, severity, time, plate → gate visits) · Cameras (live snapshot refresh, health) · **Add DVR wizard** (vendor → address/subnet scan → credentials → RTSP test → channels → names) · **Zone editor** (SVG polygons on the snapshot, drag/keyboard editing, undo/redo, validation, versions + restore) · Rule packs (schema-driven thresholds, schedules, severity, cooldown, verification, version restore) · AI assistant chat · Reports (daily/weekly/monthly summary; jewellery & logistics alert/detection reports; gate log + dwell; claims evidence packs; CSV export) · Staff & face consent (capture, withdraw → delete within 24 h) · Integrations (ERP CSV upload, API keys shown once, webhook integrations with HMAC secret, e-way bill) · Notification settings (my + business channels/language/quiet hours/push/digest, escalation chain, push devices) · Users & roles (invite, custom roles via permission matrix) · Billing (plan, retention tier, UPI AutoPay, invoices) · Privacy (DPDP export/delete requests, retention) · Emergency (mute / pause / force-escalate / lockdown / panic with reason, expiry, confirmation) · Audit log |
| Dealer | Customers · Onboard customer · Sales leads (pipeline, mark lost with reason) · Commissions |
| Technician | Assigned site surveys · camera health checklist · connector install steps · upload test results (bandwidth check 0.6 Mbps/camera) |

## UI v2 (design sample, branch `ui-rebuild`)

The frontend is being rebuilt on a new design system (see `docs/ui-rebuild/PLAN.md`). The data layer, auth, BFF,
i18n plumbing and mocks are unchanged; old pages keep working inside the new shell until they are rebuilt.

* **Tokens** – `src/app/globals.css`: CSS variables for dark (default) and light: surfaces, borders, text tiers,
  teal + gold brand, status, a severity scale that is never colour-only (glyph shape + label + luminance ramp),
  chart palette, radius, elevation, motion. Fonts are self-hosted (Inter, Noto Sans Tamil; OFL) in `src/app/fonts`.
* **`src/components/ds`** – Radix-based component library in shadcn style (Button, IconButton, inputs, Select,
  Combobox, Tabs, SegmentedControl, badges, menus, Dialog/ConfirmDialog (typed confirmation), Sheet/Drawer, Toast,
  Card, Stat, Table, **DataGrid** (TanStack Table v9 + Virtual), DateRangePicker, Timeline, Stepper, Banner,
  CommandPalette, Recharts wrappers, loading / empty / error / permission states).
* **`src/components/wm`** – AlertCard, VideoPlayer, CameraTile, LiveWall, SeverityHeatmap, EventTimelineStrip,
  SiteHealthList, EscalationProgress, and `SimScene` (a labelled, simulated camera scene used only in mock mode).
* **`src/components/shell`** – collapsible role-aware sidebar, business/site switcher, ⌘K palette, notification inbox,
  live indicator, language + theme toggles, breadcrumbs, mobile drawer, system banners.
* **Sample screens** – `/dashboard`, `/alerts/[id]`, `/live` (new) and `/styleguide` (mock mode or WatchMAN staff).
* Alert responses are optimistic with a 5-second **Undo** (the request is only sent when the window closes);
  409/412 conflicts roll back and reload. Live wall tiles are snapshot-based until the gateway ships a live proxy.
* Screenshots: `docs/ui-rebuild/sample/`.

## Configuration

| Variable | Scope | Default | Description |
|---|---|---|---|
| `NEXT_PUBLIC_WM_MOCK` | build (public) | `0` | `1` = run entirely on MSW mock data (demo / e2e). Never enable in production. |
| `NEXT_PUBLIC_SUPABASE_URL` | build (public) | – | Supabase project URL (Auth + Realtime; added to CSP `connect-src`). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | build (public) | – | Supabase anon key (public by design; RLS protects data). |
| `NEXT_PUBLIC_WM_APP_URL` | build (public) | request host | Absolute app URL used for magic-link redirects. |
| `NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY` | build (public) | – | Web Push VAPID public key (push disabled when empty). |
| `WM_GATEWAY_URL` | runtime (server) | `http://localhost:8080` | Gateway base URL (cluster-internal). Required in production when mock mode is off. |
| `WM_GATEWAY_TIMEOUT_MS` | runtime (server) | `15000` | Per-request gateway timeout (×8 for CSV upload / channel discovery). |
| `WM_MEDIA_ORIGINS` | runtime (server) | – | Comma-separated exact https origins that serve HLS/MP4 to the browser (stream-gateway, signed-URL CDN). Added to CSP `media-src` and `connect-src`. Without them every player falls back to snapshots. |
| `WM_LOG_LEVEL` | runtime (server) | `info` | `debug|info|warn|error`; JSON-line logs with secrets redacted and phones masked. |
| `PORT` / `HOSTNAME` | runtime | `3000` / `0.0.0.0` | Standalone server bind. |

No secret is ever exposed to the browser: the gateway URL and the user's access token stay on the server
(BFF); only `NEXT_PUBLIC_*` values are inlined.

### Video playback

`src/lib/media/hls.ts` picks the engine per stream. HLS (`.m3u8`) plays through hls.js 1.7.4 (Apache-2.0, pinned and
loaded with a dynamic import only when a stream is shown) when the browser has Media Source Extensions, and through
the native player otherwise (iOS Safari). MP4 files play directly. Live streams use low-latency settings and a small
buffer. Fatal errors follow a recovery policy: media errors are recovered in place, then retried with the audio codec
swapped; network errors reload the playlist up to 3 times. If recovery fails, the component shows its snapshot
fallback. Teardown destroys the hls.js instance and releases the decoder. Used by `VideoPlayer`, `HlsVideo`, the live
wall `CameraTile`, alert clips and the public `/share` view. Tests: `src/lib/media/hls.test.ts`,
`src/components/wm/hls-video.test.tsx`, and `e2e/hls.spec.ts`, which plays a real H.264 fixture in Chromium.

## Run

```bash
npm ci
npm run dev:mock            # http://localhost:3000, demo data, no backend needed
npm run dev                 # real mode (needs Supabase + gateway env)
npm run build && npm run start:standalone
```

Mock accounts (password `WatchMAN@demo1`; TOTP / SMS OTP `123456`):
`admin@watchman.in` (super admin) · `support@watchman.in` · `ops@watchman.in` · `owner@lakshmijewellers.in`
(jewellery owner, MFA) · `manager@lakshmijewellers.in` (site manager, phone `+91 98765 43211`) ·
`viewer@lakshmijewellers.in` · `auditor@lakshmijewellers.in` · `owner@kaveri-logistics.in` (logistics) ·
`dealer@securetech.in` · `tech@watchman.in`.

## Test

```bash
npm run lint            # eslint (next core-web-vitals + typescript), zero warnings
npm run typecheck       # tsc --noEmit (strict, noUncheckedIndexedAccess)
npm run i18n:check      # en/ta parity + key usage
npm test                # vitest + Testing Library + MSW + contract checks (199 tests)
npm run e2e             # Playwright against a mock-mode production build (47 tests, desktop + 360 px)
npm run gen:api         # openapi-typescript → src/lib/api/generated.ts from contracts/openapi.yaml
```

Playwright uses the preinstalled Chromium at `/opt/pw-browsers/chromium-1243/chrome-linux64/chrome`
(override with `PW_CHROMIUM_PATH`); it never downloads browsers. `@playwright/test` is pinned to 1.63.0 to match.

Unit/component coverage: permission guards and role → portal routing, gateway permission adapter, zone
geometry (area, self-intersection, bounds, duplicate names) and undo/redo history, every form schema
(auth, DVR, rules from `rule_definitions`, notifications/escalation, integrations incl. SSRF guard, privacy,
emergency confirmation, maintenance, staff/consent, dealer, technician), i18n parity, API client (problem+json,
idempotency, timeouts), mock-gateway contract (tenant isolation, RBAC, read-only view-as, versioning/rollback),
CSP/headers, CSRF/path guards, login limiter, log redaction, CSV formula-injection, ConfirmDialog, alerts
inbox (optimistic ack + rollback, Tamil), DVR wizard, zone editor (draw, undo/redo, keyboard vertex move), v1.2 panel
features (`src/features/panel-completion.test.tsx`: snapshot/PDF downloads, reconnect rate limit, assistant history
scopes, dealer leads, provider test, manual payment, tenant status, plan + tenant retention tier, run retry, capacity).

E2E: invoice PDF download, assistant history restore, camera reconnect + rate limit, dealer leads, provider test,
GPU/queue panels, manual payment, tenant suspension (`e2e/panel.spec.ts`), login + MFA (cannot be skipped), wrong password, phone OTP, server-side guard, sign-out, portal routing,
add-DVR wizard, draw zone + restore version, ack alert + evidence pack, false alarm, switch AI provider chain,
read-only view-as (BFF rejects forced writes), emergency mute (reason, expiry, banner, audit, clear), panic
phrase, Tamil toggle + persistence, dark theme, no horizontal scroll at 360 px (English and Tamil), mobile drawer,
axe-core WCAG 2.2 AA scans (no serious/critical violations) on 8 pages, skip link.

## Failure-mode coverage

| ID | Behaviour in the web app | Where / test |
|---|---|---|
| **P07** | TOTP MFA mandatory for staff/admin roles (server-enforced), login limiter 5/15 min per account+IP, MFA attempts limited, generic errors (no account enumeration) | `lib/auth/session.ts`, `app/(auth)/*`; `rbac.test.ts` "P07…", `security.test.ts` "P07…", `e2e/auth.spec.ts` "P07…" |
| **P13** | Zones and rule configs are versioned: save sends `base_version` (409 conflict UI), validation blocks bad polygons/params, one-click **restore** of any version | `features/zones`, `features/rules`; `handlers.test.ts` "P13…", `e2e/zones.spec.ts` |
| P05 | Tenant-scoped grants only for the active tenant; cross-tenant 404 handled; tenant id sent on every gateway call | `gateway-adapter.test.ts`, `handlers.test.ts` "P05…" |
| P06 | JWT never reaches client JS for API calls (BFF), Supabase refresh rotation in `proxy.ts`, sessions revocable via sign-out | `lib/server/bff.ts` |
| P09 / P10 | DPDP export/delete workflow UI (DELETE confirmation), consent capture + withdrawal (template deletion due ≤ 24 h shown) | `features/privacy`, `features/staff`; `forms.test.ts`, `handlers.test.ts` "P10…" |
| P11 | Billing shows grace / read-only / paused notices; tenant status changes need a reason | `features/billing`, `features/admin/business.tsx` |
| P14 | All times rendered in Asia/Kolkata, stored/sent as UTC | `i18n/request.ts`, `components/common/time.tsx` |
| A01 | Alerts sent "unverified" are labelled; AI provider chains editable per task/tenant with health test | alerts UI, `/admin/ai`; `handlers.test.ts` "A01…", `e2e/admin.spec.ts` |
| V02 / V10 | DVR wizard explains auth failure and the 3-attempt lock-out guard; clip player falls back to snapshot | `dvr-wizard.test.tsx`, `e2e/alerts.spec.ts` |
| N03 / N04 / N05 | Escalation chain editor (first level immediate, increasing timers, last level → support desk), quiet hours with "critical always delivered", opt-out (STOP) recipients cannot get WhatsApp | `features/notifications`; `forms.test.ts` |
| Emergency | Mute / pause / force-escalate / lockdown / panic: confirmation, mandatory reason, auto-expiry, typed phrase for panic & global, banner while active, audited | `features/emergency`; `confirm-dialog.test.tsx`, `e2e/emergency.spec.ts` |

## Security

Nonce-based CSP with `strict-dynamic` (no `unsafe-inline` scripts, `unsafe-eval` only in dev), `frame-ancestors
'none'`, HSTS, `nosniff`, `X-Frame-Options: DENY`, strict `Permissions-Policy`, COOP/CORP, `poweredByHeader:
false`. BFF: same-origin (Sec-Fetch-Site / Origin) check on mutations, path-traversal guard, 20 MB body cap,
allow-listed request/response headers, `redirect: manual`, timeouts, problem+json errors without internals.
Inputs validated with Zod on the client (and again by the gateway). Open-redirect-safe `next` param. CSV export
neutralises spreadsheet formulas. Webhook URLs must be public HTTPS (SSRF guard). API keys / webhook secrets are
displayed once. Cookies: `HttpOnly`, `SameSite=Lax/Strict`, `Secure` in production. `/metrics` must stay
cluster-internal (do not route it through Cloudflare Tunnel).

## Docker

```bash
docker build -t watchman/web \
  --build-arg NEXT_PUBLIC_SUPABASE_URL=… --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=… .
docker run -p 3000:3000 -e WM_GATEWAY_URL=http://gateway:8080 watchman/web
```

Multi-stage build → `gcr.io/distroless/nodejs22-debian12:nonroot` running the Next.js standalone server as
`nonroot`, with a `/healthz` HEALTHCHECK.

## Contract alignment & known limitations

* **Contract conformance** (`src/mocks/contract.test.ts`): all 165 gateway call sites (155 distinct operations) in
  the app exist in `contracts/openapi.yaml`; all 154 MSW routes exist in the spec; every GET route and a sweep of
  ~50 representative writes return bodies that validate against the response schemas; no code calls `/api/v1`
  outside the typed helpers.
* **Contract v1.2 panel features** (every one backed by a typed gateway endpoint with RBAC, tenant scope and audit;
  see `contracts/README.md` §4.5): alert snapshot images and generic signed downloads (`/alerts/{id}/snapshot-url`,
  `/storage/signed-url`), GST tax invoice / evidence-pack / DPDP-certificate PDFs (`/invoices/{id}/pdf`,
  `/evidence-packs/{id}/download`, `/data-requests/{id}/certificate`; the button shows the stored SHA-256), camera
  "reconnect stream" (`camera:manage`, 1 per camera per 30 s), assistant conversation history (own, or the whole
  business with `conversation:read`, read-only and audited), dealer leads (`/dealer/leads`), live AI provider test,
  manual "record payment" on issued invoices (super admin / finance), super-admin tenant status override with a
  reason, plan retention tier and the owner's retention-tier choice within the plan (raw retention policies stay
  WatchMAN-only), import / webhook delivery history with retry, GPU and queue-depth panels (Prometheus; each
  panel degrades to "unavailable" on its own). Signed URLs are opened only when `https:` (or inline in mock mode).
* Live view is periodic snapshots from `GET /cameras/{id}/snapshot` (2-minute signed URLs), not continuous video; clips play from `GET /clips/{id}/url` signed URLs.
* The in-process login limiter is per instance; the gateway / Supabase / Cloudflare WAF are authoritative.
* Tamil copy was written by the build agent and should be reviewed by a native speaker (legal/consent text first).
* Realtime needs Supabase `postgres_changes` publication on `alerts` and `camera_health` with RLS; without it
  the UI falls back to 20 s polling.
