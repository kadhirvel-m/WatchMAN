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

* **Data layer**: TanStack Query on the client (`src/lib/api/client.ts` — one typed function per endpoint;
  all types in `src/lib/api/types.ts`). Optimistic updates with rollback for alert responses, rule toggles,
  camera analysis toggle, feature flags, user roles, dealer lead stages, technician checklists, assistant messages.
* **Auth**: `@supabase/ssr` cookies. Email+password, magic link (PKCE callback `/auth/callback`), phone OTP.
  **TOTP MFA (AAL2) is mandatory** for `super_admin, support_agent, ops_engineer, tenant_owner, tenant_admin,
  dealer_admin` (and anything the gateway flags `mfa_required`) — enforced server-side in `requireSession()`.
* **RBAC**: navigation is filtered by permission (cosmetic) and **every page calls `requirePermission()` on the
  server** (authoritative, redirects to `/forbidden`). The gateway's singular permission vocabulary
  (`alert:ack`, `camera:live_view`, `platform:ops`…) is translated in `src/lib/rbac/gateway-adapter.ts`, the only
  file that knows both vocabularies; grants are scoped to the active tenant.
* **Impersonation**: support/ops staff with `platform:impersonate` can start a 30-minute, read-only, audited
  "view as" session (`/admin/view-as`). Writes are blocked in three places: UI (`useMe().can`), the BFF
  (403 for any non-GET) and the gateway (`X-WM-View-As`).
* **i18n**: `next-intl` without locale routing (cookie `NEXT_LOCALE`, falls back to `Accept-Language`).
  Times are always rendered in `Asia/Kolkata` (P14). `npm run i18n:check` fails on any missing/extra key,
  empty string, missing placeholder, or literal key used in code that is absent from `en.json`.
* **Mock mode** (`NEXT_PUBLIC_WM_MOCK=1`): the BFF answers `/api/v1/*` from MSW request handlers
  (`src/mocks/handlers.ts`) over an in-memory fixture DB (`src/mocks/fixtures.ts`) with the same RBAC,
  tenant isolation, versioning and validation rules. The same handlers back Vitest via `msw/node`.
  A yellow banner is always shown in mock mode.

### Portals & pages

| Portal | Pages |
|---|---|
| Super-admin / staff | Global overview (tenants, sites, cameras online %, alerts/hour, SLOs, AI cost) · Tenants (status: shadow/grace/read-only/paused with reason) · Dealers · Plans & pricing · Invoices & payments · Feature flags (rollout %) · AI providers (health, circuit, test, per-task/tenant fallback chain + budget) · Global emergency · Incidents · Support tickets · Audit explorer · System health (services, NATS queues, DLQ replay, GPUs) · Maintenance windows · View as tenant |
| Tenant | Live dashboard · Alerts inbox (filters, ack / false alarm / real incident / escalate, clip player with snapshot fallback, evidence-pack download) · Event timeline + search (text, plate, waybill, time) · Cameras (live snapshot refresh, health, reconnect) · **Add DVR wizard** (vendor → address → credentials → test → channel discovery → names) · **Zone editor** (SVG polygons on the snapshot, drag/keyboard editing, undo/redo, validation, versions + restore) · Rule packs (schema-driven thresholds, schedules, severity, cooldown, verification, version restore) · AI assistant chat · Reports (jewellery footfall/conversion/staff/attendance; logistics gate log/ANPR, detention, dock turnaround, claims evidence by waybill; CSV export) · Staff & face consent (capture, withdraw → delete within 24 h) · Integrations (ERP CSV upload, API keys shown once, webhooks with HMAC secret, e-way bill) · Notification settings (recipients/channels/language/opt-in, escalation chain, quiet hours, digest) · Users & roles (invite, custom roles via permission matrix) · Billing (plan, retention tier, UPI AutoPay, invoices) · Privacy (DPDP export/delete requests, retention) · Emergency (mute / pause / force-escalate / lockdown / panic with reason, expiry, confirmation) · Audit log |
| Dealer | Customers · Onboard customer · Commissions · Leads |
| Technician | Assigned site surveys · camera health checklist · connector install steps · upload test results (bandwidth check 0.6 Mbps/camera) |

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
| `WM_LOG_LEVEL` | runtime (server) | `info` | `debug|info|warn|error`; JSON-line logs with secrets redacted and phones masked. |
| `PORT` / `HOSTNAME` | runtime | `3000` / `0.0.0.0` | Standalone server bind. |

No secret is ever exposed to the browser: the gateway URL and the user's access token stay on the server
(BFF); only `NEXT_PUBLIC_*` values are inlined.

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
npm test                # vitest + Testing Library + MSW (113 tests)
npm run e2e             # Playwright against a mock-mode production build (42 tests, desktop + 360 px)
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
inbox (optimistic ack + rollback, Tamil), DVR wizard, zone editor (draw, undo/redo, keyboard vertex move).

E2E: login + MFA (cannot be skipped), wrong password, phone OTP, server-side guard, sign-out, portal routing,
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

* The gateway OpenAPI landed while this app was being built. Aligned today: `/me` (via
  `gateway-adapter.ts`), `/sites`, `/cameras`, `/alerts`, `/alerts/{id}/{ack|false-alarm|real-incident|escalate}`,
  `/rule-definitions`, `/rule-configs`, `/roles`, `/api-keys`, `/integrations`, `/staff`, `/emergency`; list calls
  get `tenant_id` from the BFF. The remaining client calls use BFF-friendly paths that the mock implements but
  the gateway exposes differently (e.g. `/admin/feature-flags`→`/feature-flags`, `/privacy/requests`→`/data-requests`,
  `/technician/surveys`→`/site-surveys`, `/dvrs`→`/recorders`, zone versions→`/config-versions`, evidence pack→
  `/evidence-packs`) or not yet at all (`/dashboard`, `/admin/overview`, `/dvrs/test`, `/dvrs/discover`,
  `/assistant/query`, `/notification-settings`, `/reports/{jewellery,logistics,claims}`, `/admin/dlq/replay`,
  `/admin/impersonations`, `/push/subscriptions`). Re-pointing is local to `src/lib/api/client.ts` +
  `types.ts` (`npm run gen:api` already generates `generated.ts`).
* Response shapes of generic gateway `Object` responses are assumed to match `types.ts`; verify against the
  running gateway before go-live.
* Live view is periodic JPEG snapshots (2–8 s), not continuous video; clips play as MP4 from signed BFF paths.
* The in-process login limiter is per instance; the gateway / Supabase / Cloudflare WAF are authoritative.
* Tamil copy was written by the build agent and should be reviewed by a native speaker (legal/consent text first).
* Realtime needs Supabase `postgres_changes` publication on `alerts` and `camera_health` with RLS; without it
  the UI falls back to 20 s polling.
