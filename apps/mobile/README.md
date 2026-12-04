# WatchMAN mobile (`apps/mobile`)

Expo SDK 58 (React Native 0.88, React 19.3, TypeScript strict, expo-router) app with two modes in one binary, picked from the signed-in user's roles. Visual language: dark-first security operations (deep teal + gold, Inter + Noto Sans Tamil), full light theme, English and தமிழ்.

| Mode | Roles | Screens |
|---|---|---|
| **Customer** | `tenant_owner`, `tenant_admin`, `site_manager`, `viewer` | Home (arm state hero, needs-you-now, KPIs, live peek, digest), Alerts (swipe ack / long-press sheet / screen-reader actions, undo, severity filters, incidents), Alert detail (clip with event markers, AI verification, escalation chain, actions), Incidents + incident detail, Live wall (single/grid, paging), Camera live (talk-down, snapshot, PiP, fullscreen), Playback (24 h timeline, gaps, events), Clips + clip detail, Evidence pack builder, Search (natural language + voice, similar appearance), SOS hold-to-confirm, Robbery mode, Emergency controls (mute / pause AI / lockdown / drills), Arm and schedule, Closing checklist, Snoozes, Sites + site detail, Recorder health, Image quality, Reports + daily digest, Inbox, Share live view, Assistant, Profile, Settings (appearance, language, notifications, quiet hours, recipients, sessions), Help, About |
| **Technician** | `technician` | Jobs (list + schematic map), Job detail (step runner), Site survey, Bandwidth test, Install checklist, Commission list + per-camera commissioning (stream test, zone sketch, placement score, override), Recorder check, Parts used, Customer sign-off (signature), Connector enrolment, Field guide, Upload/sync queue, Profile |

Shared: sign-in (phone OTP / email), MFA, biometric lock, onboarding, unsupported-role screen. Every data screen handles loading (skeletons), empty, error + retry, offline (queued actions with undo), stale data, permission denied, read-only tenant, maintenance window and active emergency, and supports long Tamil strings, large text, screen readers, haptics and reduced motion.

Users with both role families default to Customer mode and can switch in Settings. Other roles (super admin, dealer, auditor) are sent to the web panel.

## Architecture

```
app/                      expo-router routes (one-line re-exports of screens)
  _layout.tsx             providers + Stack.Protected guards by auth status, mode and onboarding
  (auth)/ lock onboarding unsupported
  (customer)/(tabs)/      home, alerts, live, sos, more  (+ ~35 stacked routes)
  (technician)/(tabs)/    jobs, sync, tech-profile       (+ job/survey/bandwidth/install/commission/...)
src/
  api/                    typed gateway client (zod schemas, endpoints.ts = every path) + mock gateway
  ds/                     design system: tokens, theme (dark/light, reduce motion), Text, Button, Card,
                          Banner, controls, charts, states (skeleton/empty/error/denied), icons
  wm/                     WatchMAN components: Screen (banner stack), alerts, media (live/clip players,
                          SimScene "Demo footage"), draw (zone sketch, signature), TabBar
  screens/customer|tech|auth/   feature screens
  data/                   React Query hooks, app status (offline/maintenance/emergency/read-only/stale)
  offline/                outbox (undo window, Idempotency-Key = item id), persisted query cache
  technician/             submission queue, job progress store, job completion runner, photo store
  demo/                   scenario store + DemoBridge (URL params on web, mock mode only)
  lib/                    time (IST), hooks (useNow, useLatest, usePanResponder), masking
  i18n/                   en.json + ta.json (parity-tested)
  platform/ auth/ notifications/ realtime/ telemetry/ settings/ providers/
```

Platform fallbacks are real `.web.ts` modules (secure store → sessionStorage, biometrics, push, photo store), never node_modules patches.

## Run

```bash
npm install
npm run start:mock        # no backend needed: EXPO_PUBLIC_WM_MOCK=1
```

Mock logins: phone + code `123456` (numbers ending `0000` → technician), or email whose local part is
a role (`technician@demo.in`, `viewer@demo.in`, `site_manager@demo.in`; anything else → owner), any
6+ char password. Mock mode is refused for production builds (runtime config check and `app.config.ts`).

Against a real gateway: copy `.env.example` → `.env.local` and fill in the values. Native modules
(secure store, biometrics, notifications, video, audio) need a development build:
`eas build --profile development` (Expo Go works for most screens in mock mode).

### Demo mode (web) and screenshots

```bash
EXPO_PUBLIC_WM_MOCK=1 npx expo export --platform web     # → dist/ (serve with an SPA fallback)
```

Mock data: **Lakshmi Jewellers** (3 Chennai showrooms, 16 cameras) and **Kaveri Logistics** (3 warehouses). Simulated camera scenes are always labelled "Demo footage". In mock mode on web, URL parameters drive every state:

`?as=owner|kaveri|viewer|manager|admin|technician` (auto sign-in) `&theme=dark|light` `&lang=en|ta` `&motion=reduce`
`&demo=offline,readOnly,maintenance,emergency,failLists,empty,slow,stale` `&onboarding=1`

Screenshots (390x844 @2x, dark / light / Tamil, all states, technician flow) live in `docs/ui-rebuild/mobile/`.

## Configuration

Runtime (`EXPO_PUBLIC_*` — compiled into the bundle, therefore **public**; never put secrets here):

| Variable | Required | Description |
|---|---|---|
| `EXPO_PUBLIC_WM_MOCK` | no | `1` = fixtures, no backend (dev/preview only) |
| `EXPO_PUBLIC_WM_ENV` | no | `development` \| `preview` \| `production` |
| `EXPO_PUBLIC_WM_API_BASE_URL` | yes* | Gateway origin (https; http only for localhost in development) |
| `EXPO_PUBLIC_WM_API_HOST_ALLOWLIST` | yes* | Comma list of hosts (or `*.domain`) the API client may call |
| `EXPO_PUBLIC_WM_MEDIA_HOST_ALLOWLIST` | no | Hosts allowed to serve snapshots/clips (defaults to API list) |
| `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` | yes* | Auth + Realtime (anon key is public; RLS protects data) |
| `EXPO_PUBLIC_SENTRY_DSN` | no | Sentry/GlitchTip DSN; empty = reporting disabled |
| `EXPO_PUBLIC_WM_REQUEST_TIMEOUT_MS` | no | Default 15000 |

\* not needed in mock mode. Build-time only: `WM_APP_VARIANT`, `EAS_PROJECT_ID` (enables Expo push
tokens + EAS Update), `WM_IOS_BUNDLE_ID`, `WM_ANDROID_PACKAGE`, `WM_CERT_PINS`
(`host=PIN1|PIN2;host2=…`, SPKI SHA-256 base64, ≥2 pins per host), `WM_CERT_PIN_EXPIRY`.

## Build (EAS)

```bash
npm i -g eas-cli && eas login
eas init                                   # sets EAS_PROJECT_ID
eas build --profile development --platform android   # dev client, mock mode, internal
eas build --profile preview --platform all            # staging API, internal distribution (APK on Android)
WM_CERT_PINS="api.watchman.in=<pin1>|<pin2>" eas build --profile production --platform all
eas submit --profile production
```

Profiles live in `eas.json` (development / preview / production) and set `WM_APP_VARIANT`, which
changes the bundle id suffix (`.dev`, `.preview`) and app name. Production hosts in `eas.json`
(`api.watchman.in`, `supabase.watchman.in`) are placeholders — set the real domains before release.
Native builds were **not** run in this environment.

## Test / quality

```bash
npm run typecheck     # tsc --noEmit (strict, noUncheckedIndexedAccess)
npm run lint          # eslint (expo flat config + React Compiler hook rules), 0 warnings
npm test              # jest-expo + @testing-library/react-native v14
npm run i18n:check    # en/ta parity, placeholders, plurals, every t() key, enum coverage
```

Suites (14): API client, contract alignment, config, roles/entry redirects, auth screens, every customer screen rendered against the mock gateway plus shared states (loading, empty, error/retry, offline, read-only, maintenance, emergency, permission denied), alerts (screen-reader actions, undo, long-press sheet, offline queue, snooze), PANIC hold-to-confirm, outbox, technician screens (jobs, steps, survey, bandwidth, checklist, commissioning, parts, signature, offline completion and sync), i18n, telemetry, pinning.

## Security

- Tokens: Supabase session in Keychain/Keystore via chunked `expo-secure-store` adapter
  (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`); optional biometric re-lock after 60 s in background.
- API host allow-list + https-only + no credentials in URLs + redirect host check; media URLs must be
  https from allow-listed hosts; optional SPKI pinning; cleartext disabled.
- No secrets in the bundle (only public anon key / DSN). DVR passwords are held in SecureStore only
  until `POST /recorders` succeeds (write-only credentials), never in AsyncStorage or survey JSON.
- All responses, route params and push payloads validated with zod; tenant scope is server-enforced
  (the client only sends `X-WM-Tenant-Id` from `/me`).
- Error reports scrub bearer tokens, JWTs, passwords and phone numbers (masked to last 4).
- Android: backup disabled; storage/location/phone-state/overlay permissions blocked.

## Failure-mode coverage (mobile side)

| ID / case | Behaviour | Test |
|---|---|---|
| Emergency: panic button | Hold 3 s → `POST /emergency {action:"panic"}` (idempotent, 4 retries) → callees + elapsed time; offline/failed → direct `tel:112` | `panic.test.tsx` |
| Emergency controls | Mute / pause / lockdown with reason + auto-expiry, end via `DELETE /emergency/{id}`; permission-gated | `contract.test.tsx` |
| A01 unverified alerts | "Unverified" badge + explanation on detail | `alerts.test.tsx` (fixture) |
| A10 voice note too long | Recording capped at 2 min, auto-stop and send | `useVoiceNote.ts` |
| N04 quiet hours | Settings explain critical always delivered; HH:MM validation | `customerScreens.test.tsx` |
| V01/V12 site offline | Site health shows "power/internet likely down" | `SiteHealth.tsx` |
| P03 / offline | Persisted query cache, offline banner, actions disabled offline | `technicianScreens.test.tsx` |
| P06 stolen/expired JWT | 401 → single refresh → sign-out on failure; tokens in secure storage | `apiClient.test.ts` |
| P14 time zone | UTC stored, IST displayed (fixed +05:30) | `lib/time.ts` |
| Technician offline | Queue with backoff (cap 15 min), Retry-After, crash recovery, idempotent photos/survey | `technicianQueue.test.ts` |

## Contract alignment

Every path the app calls is in `src/api/endpoints.ts` and is checked against `contracts/openapi.yaml` (v1.2.2, `/api/v1` prefix) by `__tests__/contractPaths.test.ts`: each client function is invoked against a capturing fetch, and the test fails if a call is not a contract operation, or if a JSON body uses an undeclared property, an invalid enum value or misses a required field. Schemas accept the gateway's DB-row shapes.

Aligned with v1.2.2:

- **Arm state** — `GET/PUT /sites/{id}/arm-state`: `state` is `armed | disarmed | schedule`, PUT sends `{ action: arm | disarm | extend | schedule, reason?, until?, source: "mobile" }`. Arm changes queued by older app versions (`state`) are still replayed as actions.
- **/me banners** — `billing_state` (grace / read_only / paused, with `grace_until`), `active_maintenance` and `active_emergencies` (with the drill flag) drive the same banner stack as the web shell.
- **Permissions** — the app gates on the gateway's permission keys (`alert:ack`, `emergency:trigger`, `face_template:write`, …), the same keys `/me` returns.
- **Face enrolment** — More → Staff face enrolment: `GET /staff`, `POST /staff/{id}/face-templates` (multipart), then `GET /staff/{id}/face-templates/jobs/{job_id}` until done. Each rejected photo shows the reason from `contracts/schemas/face.enrol.result.json` in English or Tamil.
- **Snoozes** — `POST /snoozes` (`create_snooze`, v1.2.2) with `channel: "mobile"`.
- **Job completion** — jobs are site surveys, so the signed report is merged into the survey checklist and sent with `PATCH /site-surveys/{id}` (`status: submitted`, parts, signature path in the web viewBox).
- **Shipment proof shares** are a web/console feature (`POST /shipments/{id}/share`, `channel: link | whatsapp`); the mobile app has no shipment screens.

## Known limitations

- Native iOS/Android builds and device testing not performed here; the web export and jest cover the UI.
- No app icon/splash artwork yet (Expo defaults).
- Real video uses expo-video for gateway HLS URLs; mock/demo mode only shows simulated scenes labelled "Demo footage".
- Voice search/assistant voice notes have no speech-to-text in mock mode (an example query is filled).
- Tamil copy should get a native-speaker review.
- Supabase Realtime is a change signal only; the 60 s refetch is the safety net if it drops.
- Certificate pinning only applies when `WM_CERT_PINS` is provided at build time.
