# WatchMAN mobile (`apps/mobile`)

Expo (SDK 58, React Native 0.88, React 19.3, TypeScript strict, expo-router) app with two modes in one binary, selected by the signed-in user's roles:

| Mode | Roles | Features |
|---|---|---|
| **Customer** | `tenant_owner`, `tenant_admin`, `site_manager`, `viewer` | Alerts inbox (Supabase Realtime + push), alert detail with clip (expo-video) and snapshot, Ack / Real incident / False alarm, **SOS hold-to-confirm** (calls chain + who's being called + 112 fallback), cameras with live snapshot refresh, site health, AI assistant (text + voice notes, image/clip parts), daily summary, emergency controls (mute / pause analysis / lockdown, by permission), settings (English/தமிழ், theme, biometric lock, push, quiet hours) |
| **Technician** | `technician` | Assigned jobs, site survey (DVR details, live DVR test, upload speed test, photos, camera checklist with placement guide, connector status), WireGuard connector install steps (enrollment code), **offline-first upload queue** with retry |

Users with both role families default to Customer mode (alerts first) and can switch in Settings. Other roles (super admin, dealer, auditor) are sent to the web panel.

## Architecture

```
app/                      expo-router routes (thin: validate params with zod, render a feature)
  _layout.tsx             providers + Stack.Protected guards by auth status and mode
  (customer)/             tabs: alerts (stack), cameras, sos, assistant, more (stack)
  (technician)/           stack: jobs, jobs/[id] (survey), connector/[id], guide, queue, settings
src/
  api/                    typed gateway client — REGENERABLE boundary
    types.ts              zod schemas (+ inferred types) for every response; accept gateway DB-row shapes
    client.ts             fetch wrapper: host allow-list, timeouts, retries/backoff, Idempotency-Key,
                          401 refresh-once, RFC 9457 → ApiError, X-WM-Tenant-Id
    endpoints.ts          every path used by the app (single place to diff against openapi.yaml)
    mock/                 fixtures + in-process fake gateway used by mock mode and tests
  auth/                   Supabase Auth (phone OTP, email/password), SecureStore chunked session storage,
                          biometric lock, role → mode selection, permission checks
  realtime/               Supabase Realtime postgres_changes on `alerts` (signal-only → refetch via gateway)
  notifications/          expo-notifications: Android channels, token registration, safe deep links
  offline/                NetInfo ↔ React Query online manager, persisted query cache (AsyncStorage)
  technician/             SubmissionQueue (offline-first), photo store, speed test
  telemetry/              Sentry-compatible envelope reporter (no native SDK; disabled without DSN)
  i18n/                   i18next, en.json + ta.json (parity-tested)
  features/ components/ theme/ settings/ providers/
plugins/                  config plugin: SPKI certificate pinning (Android NSC + iOS NSPinnedDomains)
```

State: server data in TanStack Query (persisted for offline), client prefs in a small zustand store
(AsyncStorage, non-secret), tokens/DVR passwords only in `expo-secure-store`.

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
npm run lint          # eslint (expo flat config + react-hooks compiler rules), 0 warnings
npm test              # jest-expo + @testing-library/react-native v14
npm run test:ci       # with coverage
```

Suites: API client error handling/retries/allow-list, contract alignment, config, role/mode selection
(incl. entry-route redirects), alerts inbox (realtime, filters, Tamil, error+retry), ack actions
(optimistic + rollback, viewer read-only), PANIC hold-to-confirm (touch hold, screen-reader two-step,
idempotent retry, 112 fallback, cancel), technician offline queue (backoff, Retry-After, restart
recovery, no double send, password never persisted unencrypted, recorder created once), survey form,
upload queue screen, emergency controls by role, assistant (text + voice), login, cameras, settings,
i18n parity (keys, placeholders, plurals, every `t()` key exists, enum coverage), telemetry/PII
scrubbing, certificate-pinning config.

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

Aligned with `contracts/openapi.yaml` + `RESOLUTIONS-v1.1.md` (R6/R7): `/me`, `/alerts`,
`/alerts/{id}/ack|false-alarm|real-incident|escalate`, `/clips/{id}/url`, `/cameras`, `/emergency`
(GET/POST, DELETE `/{id}`), `/reports/summary`, `/recorders` (POST, write-only credentials),
`/site-surveys` (POST, spec fields only), `/assistant/query`, `/push/subscriptions` (POST/DELETE),
`/notification-settings`, `/recorders/test`, `/alerts/{id}/snapshot-url` (v1.2: the alert detail signs the
stored `snapshot_key` on demand, 5-minute URL, audited), header `X-WM-Tenant-Id`. Schemas accept the gateway's
DB-row shapes (`id`, `acknowledged_at`, jsonb strings). Endpoints the app still needs that are not in
the spec are listed in `src/api/endpoints.ts` (snapshot, site health, technician jobs, survey photo
upload, speed test, connector enrollment, voice multipart on `/assistant/query`).

## Known limitations

- Native iOS/Android builds and device testing not performed here (Metro `expo export` bundle succeeds).
- No app icon/splash artwork yet (Expo defaults).
- Android runtime permission dialogs are system-localized; app-side rationale strings and iOS
  `Info.plist` prompts are localized en/ta. Tamil copy should get a native-speaker review.
- Supabase Realtime is used as a change signal only; the 60 s refetch is the safety net if it drops.
- Certificate pinning only applies when `WM_CERT_PINS` is provided at build time.
