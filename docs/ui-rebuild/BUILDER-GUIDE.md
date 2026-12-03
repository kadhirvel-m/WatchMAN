# UI v2 builder guide

You are one of six area builders (`auth-shared`, `monitor`, `configure`, `org`, `admin`, `dealer-tech`) working in
parallel on branch `ui-rebuild`. [SCREENS.md](./SCREENS.md) lists your routes, permissions, operations, edge cases
and the files you own. This guide covers how to build a screen so the six areas merge cleanly and look like one product.

## 1. Rules that keep the merge clean

1. **Only edit files you own** (SCREENS.md §3): your route folders, `src/features/<area>-*/`, `src/lib/screens/<area>.ts`,
   `src/mocks/areas/<area>.ts` and `<area>.fixtures.ts`, `src/messages/{en,ta}/<area>.json`, and `e2e/<area>.spec.ts`.
2. **Never edit orchestrator files**: the DS, shell, common components, `client.ts`, `hooks.ts`, `platform.ts`, `nav.ts`,
   rbac, auth, `proxy.ts`, `core.json`, the mock kit and platform mocks, `contracts/` and `services/`. If you need a
   change there (a DS component, a nav entry, a contract field), ask the orchestrator. Do not copy and fork it.
3. **Do not add routes** that are not in the registry. To add one, add it to your `src/lib/screens/<area>.ts`, create
   the page, and run `npm run screens:md`. `screens.test.ts` fails on unregistered pages and on missing ones.
4. **Do not commit.** The orchestrator commits.

## 2. Replacing a placeholder

Every route already has a page. A placeholder looks like this:

```tsx
export const generateMetadata = () => screenMetadata('incidents');
export default function Page() { return <ScreenPlaceholder area="monitor" screen="incidents" />; }
```

Replace it with the real page, following `src/app/(app)/alerts/[id]/page.tsx`:

```tsx
import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { IncidentsView } from '@/features/monitor-incidents/incidents-view';

export const generateMetadata = () => screenMetadata('incidents');
export default async function Page() {
  await requirePermission('incidents:read'); // exactly the registry `perm`; screens.test.ts checks the string
  return <IncidentsView />;
}
```

Then set the screen's `status` to `'v1'` or `'v2'` in your registry file (use `'v2'` when it is fully built on the DS)
and run `npm run screens:md`. Server page, client view: keep the page a server component that only guards and reads
`params`, and put the UI in a `'use client'` view under `src/features/`.

For `anyOf`/`allOf` permissions, pass the same object to `requirePermission`. For screens with `perm: null`, use
`requireSession()`. Auth-shell screens (`src/app/(auth)`) are public; `/mfa` needs a pre-session.

## 3. Building blocks (use these, do not hand-roll)

| Need | Use |
|---|---|
| Page title, actions, breadcrumbs | `PageHeader`, `Breadcrumbs` (`components/ds/page`); `useCrumb(label)` for dynamic crumbs |
| Tables | `DataGrid` (`components/ds/data-grid`): sort, facets, column picker, density, saved views, bulk actions, CSV |
| Cards, stats, charts | `Card`, `Stat` (`components/ds/stat`), `charts.tsx` (Recharts, theme-aware) |
| Forms | `Input`, `Select`, `Combobox`, `controls.tsx`, `DateRangePicker`, react-hook-form + zod |
| Overlays | `Dialog`, `Sheet` (drawers), `Popover`, `Menu`, `Tooltip` |
| States | `Skeleton`, `SkeletonRows`, `LoadingRegion`, `EmptyState`, `ErrorState`, `PermissionDenied`, `QueryBoundary` (`components/ds/states`) |
| Destructive confirm | `ConfirmDialog` with `destructive` and `confirmPhrase` (typed confirmation), `requireReason`, `durations` |
| Toasts | `toast` (`components/ds/toast`) |
| System strips | `Banner kind="readonly" / "info" / "offline" …` (`components/ds/banner`) |
| Time, money | `<Time value mode="relative|short|date|time">`, `formatPaise` (`lib/utils`) |
| Permissions in UI | `useMe().can(perm)`, `<Can perm>`; `useMe().readOnly` in view-as |
| WatchMAN widgets | `components/wm/*`: `video-player`, `event-timeline-strip`, `live-wall`, `camera-tile`, `alert-card`, `severity-heatmap`, `escalation-progress`, `site-health-list` (a v2 zone editor does not exist yet; ask before building one) |

See them all live at `/styleguide` in mock mode. Use design tokens (`bg-surface`, `text-muted-foreground`,
`border-border`, `text-primary`, `bg-gold-muted` …), never raw colours. Dark is the default; check light as well.

**Exemplars to copy from:** `src/features/dashboard/dashboard-view.tsx` (KPIs, charts, triage list),
`src/features/alerts/alert-detail.tsx` (detail page, clip player, actions), `src/features/live/live-view.tsx`
(live wall), `src/features/styleguide/styleguide-view.tsx` (every DS component).

## 4. Data

- Call the gateway only through the typed helpers in `@/lib/api/client`: `get`, `post`, `put`, `patch`, `del`
  (`get('/incidents/{id}', { params: { id } })`), or the existing `api.*` methods. Types come from
  `src/lib/api/types` (`ResponseOf<'/path','get'>`, `BodyOf`, `QueryOf`).
- Put TanStack Query hooks in your feature folder (`src/features/<area>-x/queries.ts`), following
  `src/lib/api/platform.ts`. Do not add hooks to `hooks.ts` or `platform.ts`. Query keys start with the resource
  (`['incidents', …]`) so other areas' invalidations work.
- Pagination: lists return `{ items, next_cursor? }`. Pass `cursor` back for the next page; use `useInfiniteQuery` or
  `listAll` for small sets.
- **Contract-first operations** (SCREENS.md §6) are mocked now and answer **501** on the real gateway until the
  backend lands. Treat 501 like an unavailable dependency: `ErrorState` with retry, never a crash.
- Need a field or operation that is not in the spec? Ask the orchestrator. Do not invent client-side types.

### Mutations

- **Optimistic + undo** for reversible actions (acknowledge, snooze, toggle, archive): follow
  `src/features/alerts/use-alert-action.ts`. Snapshot the caches, patch them, show a toast with Undo, send after the
  undo window or on dismiss, and roll back on error.
- **Destructive** actions (delete, revoke, disarm, downgrade, end emergency) use `ConfirmDialog confirmPhrase`. They
  are never optimistic.
- **409/412 conflict** (`ApiError.isConflict`): show "changed by someone else", keep the user's input, and offer to
  reload and re-apply. Send `If-Match` where the operation documents an ETag.
- **403**: `ErrorState` maps it to permission denied, or read-only in view-as. **422**: show the problem's field errors
  on the form fields.

## 5. Banners and global states

The shell already shows **offline**, **demo (mock mode)**, **view-as** and **emergency** banners. Do not duplicate them.
`useMe().readOnly` is true in view-as, and `can()` then denies writes.

**Non-payment read-only and maintenance are not in the shell yet.** Until they are:
- a write rejected with 403 shows `ErrorState`;
- a screen whose main purpose is writing may show `Banner kind="readonly"` when the tenant is read-only;
- during an active window (`GET /maintenance-windows`) it may show `Banner kind="info"`.

Every screen handles the universal edge cases U1–U20 in SCREENS.md §2, plus its own edge list.

## 6. i18n

- All user-visible text comes from messages. Use `useTranslations('<yourNamespace>')` or
  `getTranslations('<yourNamespace>')`.
- Add keys to **both** `src/messages/en/<area>.json` and `src/messages/ta/<area>.json`. Use real Tamil, not English
  copies; mark doubtful strings for review in your report.
- Only use the top-level namespaces you own (SCREENS.md §3). Create new ones only in your own file, with names
  unlikely to collide (`incidentCases`, not `cases`).
- Screen titles are `screens.<key>` in core.json and already translated. Read them, do not redefine them.
- Use ICU for plurals and variables (`{count, plural, one {# alert} other {# alerts}}`). Placeholders must match
  between en and ta.
- `npm run i18n:check` must pass: parity, no empty strings, no duplicated namespaces or keys, and every literal key
  used in code exists.

## 7. Layout and accessibility

- The page must work at **360 px**: no page-level horizontal scroll (the e2e suite measures it). Grids may scroll
  inside their container or become cards. Stack the header actions.
- Long Tamil labels: no fixed-width buttons, allow wrapping, test with `locale: 'ta'`.
- Use semantic landmarks and headings (one `h1` via `PageHeader`). Every control has a label, icon buttons have an
  `aria-label`, and focus is visible. Dialogs trap focus and Esc closes them. Charts carry a text summary or a table
  alternative.
- No serious or critical axe violations (WCAG 2.2 AA).

## 8. Mocks (mock mode is how the founder reviews)

- `npm run dev:mock` (or `build:mock` and `start`) runs the app against the in-browser MSW gateway with seeded
  tenants. Sign in with any demo user below, password **`WatchMAN@demo1`**, OTP **`123456`**:

  | Role | Email |
  |---|---|
  | super admin | `admin@watchman.in` (support: `support@watchman.in`, ops: `ops@watchman.in`) |
  | tenant owner, jewellery (Tamil UI) | `owner@lakshmijewellers.in` |
  | site manager / viewer / auditor | `manager@` · `viewer@` · `auditor@lakshmijewellers.in` |
  | tenant owner, logistics | `owner@kaveri-logistics.in` |
  | dealer | `dealer@securetech.in` |
  | technician | `tech@watchman.in` |

- Missing data or behaviour goes in **your** `src/mocks/areas/<area>.ts`, using
  `mockRoute(method, specPath, gatewayPerm, fn)`, and `<area>.fixtures.ts`.
  - Use `ctx.id(group, n)` with your id group (SCREENS.md §3) and timestamps from `ctx.now`.
  - Keep new tables in `areaStore(db, '<area>', init)`.
  - Helpers come from `src/mocks/kit.ts`: `scope`, `paginate`, `audit`, `problem` and others.
- To change a handler someone else owns (core or platform), register yours with `{ override: true }`. Never edit
  their file.
- Every mock response is validated against the spec in `src/mocks/contract.test.ts`. Mocks must be realistic: Indian
  names, ₹ in paise, IST times, and both verticals (jewellery and logistics).
- **Public no-login pages** (`/verify`, `/share/[token]`, `/proof/[token]`, `/privacy-request/[code]`) call root
  `/public/*` operations, which MSW does not serve. Build them against a typed local fixture behind a small fetch
  wrapper in your feature folder, and keep that wrapper's real path pointing at the spec operation.

## 9. Tests

- **Vitest + Testing Library** for each view: `renderWithProviders(<View />, { me: testMe(userId), locale })` from
  `src/test/render.tsx`.
  - The MSW test server serves the same mocks. Override them per test with `server.use(...)`, and switch roles with
    `actAs()` (`src/test/msw.ts`).
  - Cover: data, empty, error with retry, permission-hidden actions, optimistic undo, 409, and a Tamil render.
- **Playwright** in `e2e/<area>.spec.ts`. Use `login` and `resetMock` from `e2e/helpers.ts` and follow
  `e2e/sample-screens.spec.ts`: axe (no serious violations), 360 px overflow check, keyboard paths.
  - Tests share one mock backend (one worker), so call `resetMock` in `beforeEach`.
- **Selectors:** prefer roles and accessible names. Existing e2e tests look up nav links by non-exact names
  ('Alerts', 'Live wall', 'Leads', 'AI providers', 'Users & roles'), so new labels must not contain those words.
- Before handing back, run the whole suite: `npm run lint && npm run typecheck && npm run i18n:check && npm test`, then
  `npm run build:mock && npx playwright test --trace off e2e/<area>.spec.ts`.

## 10. Definition of done for a screen

- [ ] The page guards with the registry permission, and the registry status is updated (`npm run screens:md` re-run)
- [ ] Built only from DS / wm components and tokens; dark and light checked
- [ ] Handles U1–U20 and the screen's own edge cases
- [ ] All contract operations listed for it are used through typed helpers; 501 handled
- [ ] en + ta strings in your namespace; `i18n:check` passes
- [ ] 360 px, keyboard, axe clean
- [ ] Vitest for the view, Playwright for the main flow
- [ ] Mock data rich enough for the founder demo, in your area mock files
