# WatchMAN UI Rebuild Plan (v2 frontend)

Founder feedback (2 Dec 2026): the v1 web panel and mobile app are too basic — one thin page per area on top of a
257-operation backend, with 13 hand-made components and no charts, data grids, video player or command palette.
Decision: rebuild the whole frontend from scratch with a modern design system; keep the contract-tested data layer.

## Decisions
- Style: **dark-first security-operations look**, clean light mode, deep-teal + gold brand, Inter + Noto Sans Tamil.
- Scope: **web first (about 150 screens), then mobile (about 45 screens)** on the same design system.
- Checkpoint: **sample first** — design system, app shell, operations dashboard, alert detail, live wall — founder approves before the full build.

## Keep (already solid, contract-tested)
`src/lib/api` (generated OpenAPI types, typed client), `src/mocks` (spec-validated MSW), auth/session/MFA, BFF proxy,
CSP/security headers, i18n plumbing, RBAC helpers, health/metrics routes, contract tests.

## Rebuild
1. **Design system**: tokens (colour, type, spacing, radius, elevation, motion) for dark + light; full shadcn/ui set on
   Radix; TanStack Table data grid (sort, filter, column picker, bulk actions, CSV export, saved views); Recharts;
   command palette (cmdk); Motion; drawers (vaul); date-range picker; toasts; skeleton / empty / error states.
2. **WatchMAN components**: video player with event-marker timeline; live camera wall (1/4/9/16); zone editor v2
   (polygons, lines, tripwires, templates, copy between cameras); floor-plan camera map; alert card with clip preview;
   severity heat-map; escalation-chain builder; permission matrix; rule threshold editor with test-on-clip.
3. **Screens (about 150)**
   - Sign-in and onboarding (9): sign-in, OTP, 2FA setup, forgot/reset, invite accept, first-run wizard, session expired, locked.
   - Customer monitor (22): operations dashboard, live wall, alert inbox + triage, alert detail, incident case files,
     event search (filters + plain language), clip library, evidence-pack builder, vehicle log, attendance, footfall/conversion.
   - Customer configure (34): sites, recorders, cameras, connection diagnostics, zones, rule packs per camera, schedules,
     escalation chains, quiet hours, WhatsApp recipients/opt-ins, ERP connectors (field mapping, run history), API keys, webhooks.
   - Customer organisation (24): users, roles + permission matrix, staff + consent + face enrolment, billing, invoices,
     payments, plan change, retention tiers, privacy requests, legal holds, audit log, support tickets.
   - Super-admin (38): customer 360, onboarding pipeline, dealers, plans, invoicing, dunning, AI providers, AI cost,
     model registry + canary, feature flags, emergencies, incidents + post-mortem, DLQ replay, capacity, stream fleet,
     WhatsApp template health, audit, view-as.
   - Dealer (10), Technician (8), Shared (6: notification centre, profile, sessions/devices, help, changelog, status).
4. **Edge cases on every screen**: loading, empty, partial, error + retry, offline, stale, permission denied, edit
   conflict (412), optimistic update + undo, typed confirmation for destructive actions, non-payment read-only,
   maintenance window, emergency banner, view-as banner, long Tamil text, 360 px, keyboard-only, screen reader.
5. **Backend additions**: live video in the browser (secure live proxy through the gateway), recorded playback by
   time range, test-rule-on-clip endpoint, list/filter/aggregate endpoints for new dashboards.
6. **Mobile (about 45 screens)**: same tokens; bottom sheets, gestures, haptics, live view, rich notifications.

## Build order
1. Design system + shell + styleguide + 3 sample screens → **founder approval**
2. Customer monitor → 3. Customer configure + organisation → 4. Super-admin, dealer, technician → 5. Backend additions
→ 6. Mobile → 7. Tests (unit, Playwright, axe, visual regression) + new screenshots.

Branch: `ui-rebuild` (main stays deployable).
