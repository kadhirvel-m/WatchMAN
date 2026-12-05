# WatchMAN UI v2 screenshots

Every web screen in the UI v2 registry (210 of 210), plus light, Tamil, 390 px and logistics-tenant variants of the key screens, 55 mobile app screens and contact sheets. All were taken on 2026-12-04 in **mock mode**: demo data only, with no real cameras, customers or providers. Simulated camera scenes are labelled "Demo footage".

| Set | Count | Where | Format |
|---|---:|---|---|
| Web, every screen | 210 | [`web/<area>/NN-slug.png`](web) | 1440x900 viewport @2x, dark, English. Full page height, capped below 8000 px |
| Web variants | 54 | [`web/variants/`](web/variants) | light theme, Tamil, 390 px phone width (@2x), Kaveri Logistics tenant |
| Mobile (Expo) | 55 | [`mobile/`](mobile) | 390x844 @2x, dark / light / Tamil, customer and technician modes |
| Contact sheets | 10 | [`sheets/`](sheets) | labelled tiles, 4 columns, < 8000 px on both sides |

## How they were made

```bash
cd apps/web && npm run build:mock && PORT=3120 node scripts/start-standalone.mjs &
node scripts/shoot-screens.mjs --base http://127.0.0.1:3120 --out ../../docs/screenshots/v2/web --variants
python3 scripts/contact-sheets.py ../../docs/screenshots/v2
```

`shoot-screens.mjs` reads the screen registry (`apps/web/src/lib/screens/<area>.ts`). It signs in as the right demo user for each area and resolves `[id]` segments from the first row on the parent list page. It writes [`web/index.json`](web/index.json): route, resolved URL, final URL, horizontal overflow and console-error count per screen. The mobile shots come from the Expo web export in mock mode (`docs/ui-rebuild/mobile`, plus 53–58 for face enrolment, the arm schedule and the billing banners).

Demo logins (mock mode only): password `WatchMAN@demo1`, authenticator code `123456`.

The earlier v1 set (`docs/screenshots/{web,mobile,sheets}`, 52 web, 19 mobile and 7 sheets) was removed because this set replaces it: every screen, plus the logistics tenant and phone widths. In `index.json`, five screens record one console error each. Each is an intended mock response: a 503 snapshot for the offline demo camera on `/cameras`, `/cameras/[id]` and `/live/[cameraId]`, and a 404 "clip not in buffer" (the V10 fallback) on `/alerts/[id]` and `/clips/[id]`. No screen has horizontal overflow.

## Contact sheets

- [admin](sheets/admin.png)
- [auth-shared](sheets/auth-shared.png)
- [configure](sheets/configure.png)
- [dealer-tech](sheets/dealer-tech.png)
- [mobile-1](sheets/mobile-1.png)
- [mobile-2](sheets/mobile-2.png)
- [monitor](sheets/monitor.png)
- [org](sheets/org.png)
- [variants-390](sheets/variants-390.png)
- [variants](sheets/variants.png)

## Sign-in, account & public pages (22)

| # | Screen | Route | Signed in as | Image |
|---|---|---|---|---|
| 01 | Sign in | `/login` | signed out | [01-login.png](web/auth-shared/01-login.png) (1970 px) |
| 02 | Sign in with phone OTP | `/login/otp` | signed out | [02-login-otp.png](web/auth-shared/02-login-otp.png) (1800 px) |
| 03 | Two-factor check | `/mfa` | admin (before MFA) | [03-mfa.png](web/auth-shared/03-mfa.png) (1800 px) |
| 04 | Set up two-factor authentication | `/mfa/setup` | admin (before MFA) | [04-mfa-setup.png](web/auth-shared/04-mfa-setup.png) (1800 px) |
| 05 | Forgot password | `/forgot-password` | signed out | [05-forgot-password.png](web/auth-shared/05-forgot-password.png) (1800 px) |
| 06 | Choose a new password | `/reset-password` | signed out | [06-reset-password.png](web/auth-shared/06-reset-password.png) (1800 px) |
| 07 | Accept invitation | `/invite/[token]` | signed out | [07-invite-token.png](web/auth-shared/07-invite-token.png) (1850 px) |
| 08 | Session expired | `/session-expired` | signed out | [08-session-expired.png](web/auth-shared/08-session-expired.png) (1800 px) |
| 09 | Account locked | `/locked` | signed out | [09-locked.png](web/auth-shared/09-locked.png) (1800 px) |
| 10 | First-run setup | `/welcome` | owner@lakshmijewellers.in | [10-welcome.png](web/auth-shared/10-welcome.png) (1804 px) |
| 11 | Notification centre | `/inbox` | owner@lakshmijewellers.in | [11-inbox.png](web/auth-shared/11-inbox.png) (3100 px) |
| 12 | Profile | `/account` | owner@lakshmijewellers.in | [12-account.png](web/auth-shared/12-account.png) (3318 px) |
| 13 | Sessions & devices | `/account/security` | owner@lakshmijewellers.in | [13-account-security.png](web/auth-shared/13-account-security.png) (2358 px) |
| 14 | My notification preferences | `/account/notifications` | owner@lakshmijewellers.in | [14-account-notifications.png](web/auth-shared/14-account-notifications.png) (3202 px) |
| 15 | Help centre | `/help` | owner@lakshmijewellers.in | [15-help.png](web/auth-shared/15-help.png) (2688 px) |
| 16 | Help article | `/help/[slug]` | owner@lakshmijewellers.in | [16-help-slug.png](web/auth-shared/16-help-slug.png) (2176 px) |
| 17 | What's new | `/changelog` | owner@lakshmijewellers.in | [17-changelog.png](web/auth-shared/17-changelog.png) (2428 px) |
| 18 | Service status | `/status` | owner@lakshmijewellers.in | [18-status.png](web/auth-shared/18-status.png) (3624 px) |
| 19 | Verify evidence | `/verify` | signed out | [19-verify.png](web/auth-shared/19-verify.png) (2396 px) |
| 20 | Shared live view | `/share/[token]` | signed out | [20-share-token.png](web/auth-shared/20-share-token.png) (1800 px) |
| 21 | Shipment proof (client view) | `/proof/[token]` | signed out | [21-proof-token.png](web/auth-shared/21-proof-token.png) (1860 px) |
| 22 | Privacy request form | `/privacy-request/[code]` | signed out | [22-privacy-request-code.png](web/auth-shared/22-privacy-request-code.png) (3200 px) |

## Monitor (46)

| # | Screen | Route | Signed in as | Image |
|---|---|---|---|---|
| 01 | Operations dashboard | `/dashboard` | owner@lakshmijewellers.in | [01-dashboard.png](web/monitor/01-dashboard.png) (4210 px) |
| 02 | Live wall | `/live` | owner@lakshmijewellers.in | [02-live.png](web/monitor/02-live.png) (2144 px) |
| 03 | Camera live & playback | `/live/[cameraId]` | owner@lakshmijewellers.in | [03-live-id.png](web/monitor/03-live-id.png) (1800 px) |
| 04 | Alert inbox & triage | `/alerts` | owner@lakshmijewellers.in | [04-alerts.png](web/monitor/04-alerts.png) (1800 px) |
| 05 | Alert detail | `/alerts/[id]` | owner@lakshmijewellers.in | [05-alerts-id.png](web/monitor/05-alerts-id.png) (3276 px) |
| 06 | Incident case files | `/incidents` | owner@lakshmijewellers.in | [06-incidents.png](web/monitor/06-incidents.png) (1800 px) |
| 07 | New incident case | `/incidents/new` | owner@lakshmijewellers.in | [07-incidents-new.png](web/monitor/07-incidents-new.png) (1800 px) |
| 08 | Incident case | `/incidents/[id]` | owner@lakshmijewellers.in | [08-incidents-id.png](web/monitor/08-incidents-id.png) (2452 px) |
| 09 | Event search | `/events` | owner@lakshmijewellers.in | [09-events.png](web/monitor/09-events.png) (2094 px) |
| 10 | Event detail | `/events/[id]` | owner@lakshmijewellers.in | [10-events-id.png](web/monitor/10-events-id.png) (1800 px) |
| 11 | Clip library | `/clips` | owner@lakshmijewellers.in | [11-clips.png](web/monitor/11-clips.png) (1906 px) |
| 12 | Clip | `/clips/[id]` | owner@lakshmijewellers.in | [12-clips-id.png](web/monitor/12-clips-id.png) (1800 px) |
| 13 | Recorded playback | `/playback` | owner@lakshmijewellers.in | [13-playback.png](web/monitor/13-playback.png) (1800 px) |
| 14 | Evidence packs | `/evidence` | owner@lakshmijewellers.in | [14-evidence.png](web/monitor/14-evidence.png) (1800 px) |
| 15 | Evidence-pack builder | `/evidence/new` | owner@lakshmijewellers.in | [15-evidence-new.png](web/monitor/15-evidence-new.png) (1976 px) |
| 16 | Evidence pack | `/evidence/[id]` | owner@lakshmijewellers.in | [16-evidence-id.png](web/monitor/16-evidence-id.png) (1844 px) |
| 17 | Vehicle log | `/vehicles` | owner@kaveri-logistics.in | [17-vehicles.png](web/monitor/17-vehicles.png) (2376 px) |
| 18 | Vehicle visit | `/vehicles/[id]` | owner@kaveri-logistics.in | [18-vehicles-id.png](web/monitor/18-vehicles-id.png) (1940 px) |
| 19 | Attendance | `/attendance` | owner@lakshmijewellers.in | [19-attendance.png](web/monitor/19-attendance.png) (1822 px) |
| 20 | Footfall & conversion | `/footfall` | owner@lakshmijewellers.in | [20-footfall.png](web/monitor/20-footfall.png) (2148 px) |
| 21 | AI assistant | `/assistant` | owner@lakshmijewellers.in | [21-assistant.png](web/monitor/21-assistant.png) (1932 px) |
| 22 | Assistant history | `/assistant/history` | owner@lakshmijewellers.in | [22-assistant-history.png](web/monitor/22-assistant-history.png) (1800 px) |
| 23 | Event timeline | `/timeline` | owner@lakshmijewellers.in | [23-timeline.png](web/monitor/23-timeline.png) (2192 px) |
| 24 | Reports | `/reports` | owner@lakshmijewellers.in | [24-reports.png](web/monitor/24-reports.png) (2656 px) |
| 25 | Report | `/reports/[kind]` | owner@lakshmijewellers.in | [25-reports-kind.png](web/monitor/25-reports-kind.png) (2470 px) |
| 26 | Evidence escrow | `/escrow` | owner@lakshmijewellers.in | [26-escrow.png](web/monitor/26-escrow.png) (2516 px) |
| 27 | Incident thread | `/alerts/threads/[id]` | owner@lakshmijewellers.in | [27-alerts-threads-id.png](web/monitor/27-alerts-threads-id.png) (1800 px) |
| 28 | Opening & closing checklists | `/checklists` | owner@lakshmijewellers.in | [28-checklists.png](web/monitor/28-checklists.png) (7998 px) |
| 29 | Night patrol compliance | `/patrol` | owner@lakshmijewellers.in | [29-patrol.png](web/monitor/29-patrol.png) (5366 px) |
| 30 | Appearance search | `/search/appearance` | owner@lakshmijewellers.in | [30-search-appearance.png](web/monitor/30-search-appearance.png) (1800 px) |
| 31 | Overnight synopsis | `/synopsis` | owner@lakshmijewellers.in | [31-synopsis.png](web/monitor/31-synopsis.png) (1880 px) |
| 32 | Billing exceptions | `/billing-exceptions` | owner@lakshmijewellers.in | [32-billing-exceptions.png](web/monitor/32-billing-exceptions.png) (1850 px) |
| 33 | Billing exception review | `/billing-exceptions/[id]` | owner@lakshmijewellers.in | [33-billing-exceptions-id.png](web/monitor/33-billing-exceptions-id.png) (2276 px) |
| 34 | Load / unload proof | `/shipments` | owner@kaveri-logistics.in | [34-shipments.png](web/monitor/34-shipments.png) (1832 px) |
| 35 | Shipment proof | `/shipments/[id]` | owner@kaveri-logistics.in | [35-shipments-id.png](web/monitor/35-shipments-id.png) (1800 px) |
| 36 | Packing-station video | `/packing` | owner@lakshmijewellers.in | [36-packing.png](web/monitor/36-packing.png) (1800 px) |
| 37 | Weighbridge reconciliation | `/weighbridge` | owner@kaveri-logistics.in | [37-weighbridge.png](web/monitor/37-weighbridge.png) (1876 px) |
| 38 | Headcount by zone & shift | `/headcount` | owner@lakshmijewellers.in | [38-headcount.png](web/monitor/38-headcount.png) (2692 px) |
| 39 | Time to greet | `/service-times` | owner@lakshmijewellers.in | [39-service-times.png](web/monitor/39-service-times.png) (2018 px) |
| 40 | Branch league table | `/branches` | owner@lakshmijewellers.in | [40-branches.png](web/monitor/40-branches.png) (1800 px) |
| 41 | Insurer & ROI certificates | `/reports/certificates` | owner@lakshmijewellers.in | [41-reports-certificates.png](web/monitor/41-reports-certificates.png) (1800 px) |
| 42 | Live share links | `/live/shares` | owner@lakshmijewellers.in | [42-live-shares.png](web/monitor/42-live-shares.png) (1800 px) |
| 43 | Court & insurer certificate | `/evidence/[id]/certificate` | owner@lakshmijewellers.in | [43-evidence-id-certificate.png](web/monitor/43-evidence-id-certificate.png) (1800 px) |
| 44 | Face watch-list | `/watchlist` | owner@lakshmijewellers.in | [44-watchlist.png](web/monitor/44-watchlist.png) (1800 px) |
| 45 | Association crime alerts | `/crime-network` | owner@lakshmijewellers.in | [45-crime-network.png](web/monitor/45-crime-network.png) (1800 px) |
| 46 | Access & alarm events | `/access-events` | owner@lakshmijewellers.in | [46-access-events.png](web/monitor/46-access-events.png) (1950 px) |

## Configure (50)

| # | Screen | Route | Signed in as | Image |
|---|---|---|---|---|
| 01 | Sites | `/sites` | owner@lakshmijewellers.in | [01-sites.png](web/configure/01-sites.png) (1800 px) |
| 02 | Add site | `/sites/new` | owner@lakshmijewellers.in | [02-sites-new.png](web/configure/02-sites-new.png) (3676 px) |
| 03 | Site | `/sites/[id]` | owner@lakshmijewellers.in | [03-sites-id.png](web/configure/03-sites-id.png) (2228 px) |
| 04 | Edit site | `/sites/[id]/edit` | owner@lakshmijewellers.in | [04-sites-id-edit.png](web/configure/04-sites-id-edit.png) (3676 px) |
| 05 | Floor plan & camera map | `/sites/[id]/floor-plan` | owner@lakshmijewellers.in | [05-sites-id-floor-plan.png](web/configure/05-sites-id-floor-plan.png) (1800 px) |
| 06 | Recorders (DVR/NVR) | `/recorders` | owner@lakshmijewellers.in | [06-recorders.png](web/configure/06-recorders.png) (1800 px) |
| 07 | Add recorder | `/recorders/new` | owner@lakshmijewellers.in | [07-recorders-new.png](web/configure/07-recorders-new.png) (1800 px) |
| 08 | Recorder | `/recorders/[id]` | owner@lakshmijewellers.in | [08-recorders-id.png](web/configure/08-recorders-id.png) (1800 px) |
| 09 | Cameras | `/cameras` | owner@lakshmijewellers.in | [09-cameras.png](web/configure/09-cameras.png) (4484 px) |
| 10 | Add camera / DVR wizard | `/cameras/new` | owner@lakshmijewellers.in | [10-cameras-new.png](web/configure/10-cameras-new.png) (1800 px) |
| 11 | Camera | `/cameras/[id]` | owner@lakshmijewellers.in | [11-cameras-id.png](web/configure/11-cameras-id.png) (2140 px) |
| 12 | Connection diagnostics | `/cameras/[id]/diagnostics` | owner@lakshmijewellers.in | [12-cameras-id-diagnostics.png](web/configure/12-cameras-id-diagnostics.png) (1800 px) |
| 13 | Zone editor | `/cameras/[id]/zones` | owner@lakshmijewellers.in | [13-cameras-id-zones.png](web/configure/13-cameras-id-zones.png) (1904 px) |
| 14 | Rule packs for camera | `/cameras/[id]/rules` | owner@lakshmijewellers.in | [14-cameras-id-rules.png](web/configure/14-cameras-id-rules.png) (2688 px) |
| 15 | Rule packs | `/rules` | owner@lakshmijewellers.in | [15-rules.png](web/configure/15-rules.png) (2240 px) |
| 16 | Rule threshold editor | `/rules/[id]` | owner@lakshmijewellers.in | [16-rules-id.png](web/configure/16-rules-id.png) (1950 px) |
| 17 | Test rule on a clip | `/rules/[id]/test` | owner@lakshmijewellers.in | [17-rules-id-test.png](web/configure/17-rules-id-test.png) (1800 px) |
| 18 | Schedules | `/schedules` | owner@lakshmijewellers.in | [18-schedules.png](web/configure/18-schedules.png) (2618 px) |
| 19 | Schedule | `/schedules/[id]` | owner@lakshmijewellers.in | [19-schedules-id.png](web/configure/19-schedules-id.png) (2638 px) |
| 20 | Escalation chains | `/escalation-chains` | owner@lakshmijewellers.in | [20-escalation-chains.png](web/configure/20-escalation-chains.png) (1800 px) |
| 21 | New escalation chain | `/escalation-chains/new` | owner@lakshmijewellers.in | [21-escalation-chains-new.png](web/configure/21-escalation-chains-new.png) (2788 px) |
| 22 | Escalation-chain builder | `/escalation-chains/[id]` | owner@lakshmijewellers.in | [22-escalation-chains-id.png](web/configure/22-escalation-chains-id.png) (3658 px) |
| 23 | Notification settings | `/notifications` | owner@lakshmijewellers.in | [23-notifications.png](web/configure/23-notifications.png) (1934 px) |
| 24 | Quiet hours | `/notifications/quiet-hours` | owner@lakshmijewellers.in | [24-notifications-quiet-hours.png](web/configure/24-notifications-quiet-hours.png) (1800 px) |
| 25 | WhatsApp recipients & opt-ins | `/notifications/recipients` | owner@lakshmijewellers.in | [25-notifications-recipients.png](web/configure/25-notifications-recipients.png) (1922 px) |
| 26 | ERP connectors | `/integrations` | owner@lakshmijewellers.in | [26-integrations.png](web/configure/26-integrations.png) (1976 px) |
| 27 | Add connector | `/integrations/new` | owner@lakshmijewellers.in | [27-integrations-new.png](web/configure/27-integrations-new.png) (2208 px) |
| 28 | Connector & field mapping | `/integrations/[id]` | owner@lakshmijewellers.in | [28-integrations-id.png](web/configure/28-integrations-id.png) (1800 px) |
| 29 | Connector run history | `/integrations/[id]/runs` | owner@lakshmijewellers.in | [29-integrations-id-runs.png](web/configure/29-integrations-id-runs.png) (1864 px) |
| 30 | API keys | `/api-keys` | owner@lakshmijewellers.in | [30-api-keys.png](web/configure/30-api-keys.png) (1814 px) |
| 31 | Create API key | `/api-keys/new` | owner@lakshmijewellers.in | [31-api-keys-new.png](web/configure/31-api-keys-new.png) (5018 px) |
| 32 | Webhooks | `/webhooks` | owner@lakshmijewellers.in | [32-webhooks.png](web/configure/32-webhooks.png) (1800 px) |
| 33 | Webhook | `/webhooks/[id]` | owner@lakshmijewellers.in | [33-webhooks-id.png](web/configure/33-webhooks-id.png) (1936 px) |
| 34 | Emergency controls | `/emergency` | owner@lakshmijewellers.in | [34-emergency.png](web/configure/34-emergency.png) (2786 px) |
| 35 | Recorder health | `/recorders/[id]/health` | owner@lakshmijewellers.in | [35-recorders-id-health.png](web/configure/35-recorders-id-health.png) (1912 px) |
| 36 | Evidence escrow settings | `/sites/[id]/escrow` | owner@lakshmijewellers.in | [36-sites-id-escrow.png](web/configure/36-sites-id-escrow.png) (1800 px) |
| 37 | Shutter & checklists | `/sites/[id]/checklists` | owner@lakshmijewellers.in | [37-sites-id-checklists.png](web/configure/37-sites-id-checklists.png) (2050 px) |
| 38 | Patrol checkpoints | `/sites/[id]/patrol` | owner@lakshmijewellers.in | [38-sites-id-patrol.png](web/configure/38-sites-id-patrol.png) (1800 px) |
| 39 | Bandwidth & budget mode | `/sites/[id]/bandwidth` | owner@lakshmijewellers.in | [39-sites-id-bandwidth.png](web/configure/39-sites-id-bandwidth.png) (1800 px) |
| 40 | Camera placement scores | `/sites/[id]/placement` | owner@lakshmijewellers.in | [40-sites-id-placement.png](web/configure/40-sites-id-placement.png) (1838 px) |
| 41 | Privacy masks | `/cameras/[id]/privacy` | owner@lakshmijewellers.in | [41-cameras-id-privacy.png](web/configure/41-cameras-id-privacy.png) (1800 px) |
| 42 | Image-quality health | `/image-quality` | owner@lakshmijewellers.in | [42-image-quality.png](web/configure/42-image-quality.png) (2034 px) |
| 43 | Snoozes & suppressions | `/suppressions` | owner@lakshmijewellers.in | [43-suppressions.png](web/configure/43-suppressions.png) (1800 px) |
| 44 | New rule from a prompt | `/rules/new` | owner@lakshmijewellers.in | [44-rules-new.png](web/configure/44-rules-new.png) (2114 px) |
| 45 | Sirens & talk-down | `/deterrence` | owner@lakshmijewellers.in | [45-deterrence.png](web/configure/45-deterrence.png) (2302 px) |
| 46 | Robbery mode setup | `/emergency/setup` | owner@lakshmijewellers.in | [46-emergency-setup.png](web/configure/46-emergency-setup.png) (1840 px) |
| 47 | Panic drills | `/emergency/drills` | owner@lakshmijewellers.in | [47-emergency-drills.png](web/configure/47-emergency-drills.png) (1800 px) |
| 48 | Billing exception rules | `/integrations/exception-rules` | owner@lakshmijewellers.in | [48-integrations-exception-rules.png](web/configure/48-integrations-exception-rules.png) (1888 px) |
| 49 | Packing stations | `/packing-stations` | owner@lakshmijewellers.in | [49-packing-stations.png](web/configure/49-packing-stations.png) (1890 px) |
| 50 | Edge boxes | `/edge-boxes` | owner@lakshmijewellers.in | [50-edge-boxes.png](web/configure/50-edge-boxes.png) (1800 px) |

## Organisation (30)

| # | Screen | Route | Signed in as | Image |
|---|---|---|---|---|
| 01 | Users | `/users` | owner@lakshmijewellers.in | [01-users.png](web/org/01-users.png) (2290 px) |
| 02 | Invite user | `/users/invite` | owner@lakshmijewellers.in | [02-users-invite.png](web/org/02-users-invite.png) (1942 px) |
| 03 | User | `/users/[id]` | owner@lakshmijewellers.in | [03-users-id.png](web/org/03-users-id.png) (1800 px) |
| 04 | Roles | `/roles` | owner@lakshmijewellers.in | [04-roles.png](web/org/04-roles.png) (2406 px) |
| 05 | New custom role | `/roles/new` | owner@lakshmijewellers.in | [05-roles-new.png](web/org/05-roles-new.png) (1878 px) |
| 06 | Role permission matrix | `/roles/[id]` | owner@lakshmijewellers.in | [06-roles-id.png](web/org/06-roles-id.png) (6716 px) |
| 07 | Staff | `/staff` | owner@lakshmijewellers.in | [07-staff.png](web/org/07-staff.png) (2056 px) |
| 08 | Add staff member | `/staff/new` | owner@lakshmijewellers.in | [08-staff-new.png](web/org/08-staff-new.png) (1800 px) |
| 09 | Staff member | `/staff/[id]` | owner@lakshmijewellers.in | [09-staff-id.png](web/org/09-staff-id.png) (1826 px) |
| 10 | Staff consent | `/staff/[id]/consent` | owner@lakshmijewellers.in | [10-staff-id-consent.png](web/org/10-staff-id-consent.png) (1800 px) |
| 11 | Face enrolment | `/staff/[id]/face` | owner@lakshmijewellers.in | [11-staff-id-face.png](web/org/11-staff-id-face.png) (1800 px) |
| 12 | Billing overview | `/billing` | owner@lakshmijewellers.in | [12-billing.png](web/org/12-billing.png) (2636 px) |
| 13 | Invoices | `/billing/invoices` | owner@lakshmijewellers.in | [13-billing-invoices.png](web/org/13-billing-invoices.png) (2014 px) |
| 14 | Invoice | `/billing/invoices/[id]` | owner@lakshmijewellers.in | [14-billing-invoices-id.png](web/org/14-billing-invoices-id.png) (2038 px) |
| 15 | Payments | `/billing/payments` | owner@lakshmijewellers.in | [15-billing-payments.png](web/org/15-billing-payments.png) (2040 px) |
| 16 | Change plan | `/billing/plan` | owner@lakshmijewellers.in | [16-billing-plan.png](web/org/16-billing-plan.png) (1800 px) |
| 17 | Video retention | `/billing/retention` | owner@lakshmijewellers.in | [17-billing-retention.png](web/org/17-billing-retention.png) (2570 px) |
| 18 | Privacy (DPDP) requests | `/privacy` | owner@lakshmijewellers.in | [18-privacy.png](web/org/18-privacy.png) (1902 px) |
| 19 | Log privacy request | `/privacy/new` | owner@lakshmijewellers.in | [19-privacy-new.png](web/org/19-privacy-new.png) (1800 px) |
| 20 | Privacy request | `/privacy/[id]` | owner@lakshmijewellers.in | [20-privacy-id.png](web/org/20-privacy-id.png) (1800 px) |
| 21 | Legal holds | `/legal-holds` | owner@lakshmijewellers.in | [21-legal-holds.png](web/org/21-legal-holds.png) (1800 px) |
| 22 | Legal hold | `/legal-holds/[id]` | owner@lakshmijewellers.in | [22-legal-holds-id.png](web/org/22-legal-holds-id.png) (1800 px) |
| 23 | Audit log | `/audit` | owner@lakshmijewellers.in | [23-audit.png](web/org/23-audit.png) (4008 px) |
| 24 | Audit entry | `/audit/[id]` | owner@lakshmijewellers.in | [24-audit-id.png](web/org/24-audit-id.png) (1800 px) |
| 25 | Support tickets | `/support` | owner@lakshmijewellers.in | [25-support.png](web/org/25-support.png) (1872 px) |
| 26 | New support ticket | `/support/new` | owner@lakshmijewellers.in | [26-support-new.png](web/org/26-support-new.png) (1986 px) |
| 27 | Support ticket | `/support/[id]` | owner@lakshmijewellers.in | [27-support-id.png](web/org/27-support-id.png) (1994 px) |
| 28 | CCTV signage generator | `/privacy/signage` | owner@lakshmijewellers.in | [28-privacy-signage.png](web/org/28-privacy-signage.png) (2040 px) |
| 29 | Purpose & retention register | `/privacy/register` | owner@lakshmijewellers.in | [29-privacy-register.png](web/org/29-privacy-register.png) (2468 px) |
| 30 | Single sign-on | `/sso` | owner@lakshmijewellers.in | [30-sso.png](web/org/30-sso.png) (2146 px) |

## Platform admin (40)

| # | Screen | Route | Signed in as | Image |
|---|---|---|---|---|
| 01 | Platform overview | `/admin` | admin@watchman.in | [01-admin.png](web/admin/01-admin.png) (3710 px) |
| 02 | Customers | `/admin/tenants` | admin@watchman.in | [02-admin-tenants.png](web/admin/02-admin-tenants.png) (2704 px) |
| 03 | Create customer | `/admin/tenants/new` | admin@watchman.in | [03-admin-tenants-new.png](web/admin/03-admin-tenants-new.png) (1820 px) |
| 04 | Customer 360 | `/admin/tenants/[id]` | admin@watchman.in | [04-admin-tenants-id.png](web/admin/04-admin-tenants-id.png) (1800 px) |
| 05 | Onboarding pipeline | `/admin/onboarding` | admin@watchman.in | [05-admin-onboarding.png](web/admin/05-admin-onboarding.png) (1800 px) |
| 06 | Dealers | `/admin/dealers` | admin@watchman.in | [06-admin-dealers.png](web/admin/06-admin-dealers.png) (1800 px) |
| 07 | Add dealer | `/admin/dealers/new` | admin@watchman.in | [07-admin-dealers-new.png](web/admin/07-admin-dealers-new.png) (1800 px) |
| 08 | Dealer | `/admin/dealers/[id]` | admin@watchman.in | [08-admin-dealers-id.png](web/admin/08-admin-dealers-id.png) (1800 px) |
| 09 | Dealer commissions | `/admin/commissions` | admin@watchman.in | [09-admin-commissions.png](web/admin/09-admin-commissions.png) (3942 px) |
| 10 | Plans | `/admin/plans` | admin@watchman.in | [10-admin-plans.png](web/admin/10-admin-plans.png) (1800 px) |
| 11 | New plan | `/admin/plans/new` | admin@watchman.in | [11-admin-plans-new.png](web/admin/11-admin-plans-new.png) (2000 px) |
| 12 | Plan | `/admin/plans/[id]` | admin@watchman.in | [12-admin-plans-id.png](web/admin/12-admin-plans-id.png) (1800 px) |
| 13 | Invoicing | `/admin/invoices` | admin@watchman.in | [13-admin-invoices.png](web/admin/13-admin-invoices.png) (2954 px) |
| 14 | Invoice (admin) | `/admin/invoices/[id]` | admin@watchman.in | [14-admin-invoices-id.png](web/admin/14-admin-invoices-id.png) (1800 px) |
| 15 | Dunning | `/admin/dunning` | admin@watchman.in | [15-admin-dunning.png](web/admin/15-admin-dunning.png) (3880 px) |
| 16 | AI providers | `/admin/ai` | admin@watchman.in | [16-admin-ai.png](web/admin/16-admin-ai.png) (3154 px) |
| 17 | AI cost | `/admin/ai/cost` | admin@watchman.in | [17-admin-ai-cost.png](web/admin/17-admin-ai-cost.png) (3146 px) |
| 18 | Model registry | `/admin/models` | admin@watchman.in | [18-admin-models.png](web/admin/18-admin-models.png) (1800 px) |
| 19 | Model rollout & canary | `/admin/models/[id]` | admin@watchman.in | [19-admin-models-id.png](web/admin/19-admin-models-id.png) (1800 px) |
| 20 | Feature flags | `/admin/flags` | admin@watchman.in | [20-admin-flags.png](web/admin/20-admin-flags.png) (1926 px) |
| 21 | Feature flag | `/admin/flags/[id]` | admin@watchman.in | [21-admin-flags-id.png](web/admin/21-admin-flags-id.png) (1800 px) |
| 22 | Rule catalog | `/admin/rule-catalog` | admin@watchman.in | [22-admin-rule-catalog.png](web/admin/22-admin-rule-catalog.png) (2756 px) |
| 23 | Global emergencies | `/admin/emergency` | admin@watchman.in | [23-admin-emergency.png](web/admin/23-admin-emergency.png) (2618 px) |
| 24 | Platform incidents | `/admin/incidents` | admin@watchman.in | [24-admin-incidents.png](web/admin/24-admin-incidents.png) (2164 px) |
| 25 | Declare incident | `/admin/incidents/new` | admin@watchman.in | [25-admin-incidents-new.png](web/admin/25-admin-incidents-new.png) (2242 px) |
| 26 | Incident & post-mortem | `/admin/incidents/[id]` | admin@watchman.in | [26-admin-incidents-id.png](web/admin/26-admin-incidents-id.png) (1800 px) |
| 27 | DLQ replay | `/admin/dlq` | admin@watchman.in | [27-admin-dlq.png](web/admin/27-admin-dlq.png) (1800 px) |
| 28 | Capacity | `/admin/capacity` | admin@watchman.in | [28-admin-capacity.png](web/admin/28-admin-capacity.png) (1888 px) |
| 29 | Stream fleet | `/admin/stream-fleet` | admin@watchman.in | [29-admin-stream-fleet.png](web/admin/29-admin-stream-fleet.png) (4590 px) |
| 30 | WhatsApp template health | `/admin/whatsapp` | admin@watchman.in | [30-admin-whatsapp.png](web/admin/30-admin-whatsapp.png) (1800 px) |
| 31 | Platform audit | `/admin/audit` | admin@watchman.in | [31-admin-audit.png](web/admin/31-admin-audit.png) (6390 px) |
| 32 | Retention policies | `/admin/retention` | admin@watchman.in | [32-admin-retention.png](web/admin/32-admin-retention.png) (2216 px) |
| 33 | View as customer | `/admin/view-as` | admin@watchman.in | [33-admin-view-as.png](web/admin/33-admin-view-as.png) (1800 px) |
| 34 | Maintenance windows | `/admin/maintenance` | admin@watchman.in | [34-admin-maintenance.png](web/admin/34-admin-maintenance.png) (1800 px) |
| 35 | Schedule maintenance | `/admin/maintenance/new` | admin@watchman.in | [35-admin-maintenance-new.png](web/admin/35-admin-maintenance-new.png) (1800 px) |
| 36 | Support desk | `/admin/support` | admin@watchman.in | [36-admin-support.png](web/admin/36-admin-support.png) (2672 px) |
| 37 | Support ticket (desk) | `/admin/support/[id]` | admin@watchman.in | [37-admin-support-id.png](web/admin/37-admin-support-id.png) (2038 px) |
| 38 | System health | `/admin/health` | admin@watchman.in | [38-admin-health.png](web/admin/38-admin-health.png) (2290 px) |
| 39 | Operator console | `/admin/operator-console` | admin@watchman.in | [39-admin-operator-console.png](web/admin/39-admin-operator-console.png) (2346 px) |
| 40 | Crime-alert moderation | `/admin/crime-network` | admin@watchman.in | [40-admin-crime-network.png](web/admin/40-admin-crime-network.png) (1800 px) |

## Dealer & technician (22)

| # | Screen | Route | Signed in as | Image |
|---|---|---|---|---|
| 01 | Dealer overview | `/dealer` | dealer@securetech.in | [01-dealer.png](web/dealer-tech/01-dealer.png) (2238 px) |
| 02 | Customers | `/dealer/customers` | dealer@securetech.in | [02-dealer-customers.png](web/dealer-tech/02-dealer-customers.png) (1800 px) |
| 03 | Customer | `/dealer/customers/[id]` | dealer@securetech.in | [03-dealer-customers-id.png](web/dealer-tech/03-dealer-customers-id.png) (1800 px) |
| 04 | Leads | `/dealer/leads` | dealer@securetech.in | [04-dealer-leads.png](web/dealer-tech/04-dealer-leads.png) (2592 px) |
| 05 | New lead | `/dealer/leads/new` | dealer@securetech.in | [05-dealer-leads-new.png](web/dealer-tech/05-dealer-leads-new.png) (1800 px) |
| 06 | Lead | `/dealer/leads/[id]` | dealer@securetech.in | [06-dealer-leads-id.png](web/dealer-tech/06-dealer-leads-id.png) (1800 px) |
| 07 | Onboard customer | `/dealer/onboard` | dealer@securetech.in | [07-dealer-onboard.png](web/dealer-tech/07-dealer-onboard.png) (1800 px) |
| 08 | Commissions | `/dealer/commissions` | dealer@securetech.in | [08-dealer-commissions.png](web/dealer-tech/08-dealer-commissions.png) (2472 px) |
| 09 | Payouts | `/dealer/payouts` | dealer@securetech.in | [09-dealer-payouts.png](web/dealer-tech/09-dealer-payouts.png) (2292 px) |
| 10 | Devices & stock | `/dealer/devices` | dealer@securetech.in | [10-dealer-devices.png](web/dealer-tech/10-dealer-devices.png) (1856 px) |
| 11 | Dealer support | `/dealer/support` | dealer@securetech.in | [11-dealer-support.png](web/dealer-tech/11-dealer-support.png) (1870 px) |
| 12 | Training | `/dealer/training` | dealer@securetech.in | [12-dealer-training.png](web/dealer-tech/12-dealer-training.png) (2252 px) |
| 13 | Dealer profile | `/dealer/profile` | dealer@securetech.in | [13-dealer-profile.png](web/dealer-tech/13-dealer-profile.png) (1800 px) |
| 14 | Jobs | `/tech` | tech@watchman.in | [14-tech.png](web/dealer-tech/14-tech.png) (1800 px) |
| 15 | Job | `/tech/jobs/[id]` | tech@watchman.in | [15-tech-jobs-id.png](web/dealer-tech/15-tech-jobs-id.png) (2064 px) |
| 16 | Site survey | `/tech/surveys/[id]` | tech@watchman.in | [16-tech-surveys-id.png](web/dealer-tech/16-tech-surveys-id.png) (2028 px) |
| 17 | Install checklist | `/tech/jobs/[id]/checklist` | tech@watchman.in | [17-tech-jobs-id-checklist.png](web/dealer-tech/17-tech-jobs-id-checklist.png) (2268 px) |
| 18 | Camera commissioning | `/tech/jobs/[id]/commissioning` | tech@watchman.in | [18-tech-jobs-id-commissioning.png](web/dealer-tech/18-tech-jobs-id-commissioning.png) (1810 px) |
| 19 | Offline queue | `/tech/offline` | tech@watchman.in | [19-tech-offline.png](web/dealer-tech/19-tech-offline.png) (1800 px) |
| 20 | Parts | `/tech/parts` | tech@watchman.in | [20-tech-parts.png](web/dealer-tech/20-tech-parts.png) (1800 px) |
| 21 | Technician profile | `/tech/profile` | tech@watchman.in | [21-tech-profile.png](web/dealer-tech/21-tech-profile.png) (1800 px) |
| 22 | Camera placement scorer | `/tech/jobs/[id]/placement` | tech@watchman.in | [22-tech-jobs-id-placement.png](web/dealer-tech/22-tech-jobs-id-placement.png) (1800 px) |

## Variants

- [admin-01-admin-390.png](web/variants/admin-01-admin-390.png)
- [admin-01-admin-light.png](web/variants/admin-01-admin-light.png)
- [admin-01-admin-ta.png](web/variants/admin-01-admin-ta.png)
- [auth-shared-01-login-390.png](web/variants/auth-shared-01-login-390.png)
- [auth-shared-01-login-light.png](web/variants/auth-shared-01-login-light.png)
- [auth-shared-01-login-ta.png](web/variants/auth-shared-01-login-ta.png)
- [auth-shared-20-share-token-390.png](web/variants/auth-shared-20-share-token-390.png)
- [auth-shared-20-share-token-light.png](web/variants/auth-shared-20-share-token-light.png)
- [auth-shared-20-share-token-ta.png](web/variants/auth-shared-20-share-token-ta.png)
- [configure-01-sites-logistics.png](web/variants/configure-01-sites-logistics.png)
- [configure-03-sites-id-390.png](web/variants/configure-03-sites-id-390.png)
- [configure-03-sites-id-light.png](web/variants/configure-03-sites-id-light.png)
- [configure-03-sites-id-ta.png](web/variants/configure-03-sites-id-ta.png)
- [configure-09-cameras-390.png](web/variants/configure-09-cameras-390.png)
- [configure-09-cameras-light.png](web/variants/configure-09-cameras-light.png)
- [configure-09-cameras-logistics.png](web/variants/configure-09-cameras-logistics.png)
- [configure-09-cameras-ta.png](web/variants/configure-09-cameras-ta.png)
- [configure-15-rules-390.png](web/variants/configure-15-rules-390.png)
- [configure-15-rules-light.png](web/variants/configure-15-rules-light.png)
- [configure-15-rules-ta.png](web/variants/configure-15-rules-ta.png)
- [dealer-tech-01-dealer-390.png](web/variants/dealer-tech-01-dealer-390.png)
- [dealer-tech-01-dealer-light.png](web/variants/dealer-tech-01-dealer-light.png)
- [dealer-tech-01-dealer-ta.png](web/variants/dealer-tech-01-dealer-ta.png)
- [dealer-tech-14-tech-390.png](web/variants/dealer-tech-14-tech-390.png)
- [dealer-tech-14-tech-light.png](web/variants/dealer-tech-14-tech-light.png)
- [dealer-tech-14-tech-ta.png](web/variants/dealer-tech-14-tech-ta.png)
- [monitor-01-dashboard-390.png](web/variants/monitor-01-dashboard-390.png)
- [monitor-01-dashboard-light.png](web/variants/monitor-01-dashboard-light.png)
- [monitor-01-dashboard-logistics.png](web/variants/monitor-01-dashboard-logistics.png)
- [monitor-01-dashboard-ta.png](web/variants/monitor-01-dashboard-ta.png)
- [monitor-02-live-390.png](web/variants/monitor-02-live-390.png)
- [monitor-02-live-light.png](web/variants/monitor-02-live-light.png)
- [monitor-02-live-logistics.png](web/variants/monitor-02-live-logistics.png)
- [monitor-02-live-ta.png](web/variants/monitor-02-live-ta.png)
- [monitor-03-live-id-390.png](web/variants/monitor-03-live-id-390.png)
- [monitor-03-live-id-light.png](web/variants/monitor-03-live-id-light.png)
- [monitor-03-live-id-ta.png](web/variants/monitor-03-live-id-ta.png)
- [monitor-04-alerts-390.png](web/variants/monitor-04-alerts-390.png)
- [monitor-04-alerts-light.png](web/variants/monitor-04-alerts-light.png)
- [monitor-04-alerts-logistics.png](web/variants/monitor-04-alerts-logistics.png)
- [monitor-04-alerts-ta.png](web/variants/monitor-04-alerts-ta.png)
- [monitor-05-alerts-id-390.png](web/variants/monitor-05-alerts-id-390.png)
- [monitor-05-alerts-id-light.png](web/variants/monitor-05-alerts-id-light.png)
- [monitor-05-alerts-id-ta.png](web/variants/monitor-05-alerts-id-ta.png)
- [monitor-24-reports-390.png](web/variants/monitor-24-reports-390.png)
- [monitor-24-reports-light.png](web/variants/monitor-24-reports-light.png)
- [monitor-24-reports-logistics.png](web/variants/monitor-24-reports-logistics.png)
- [monitor-24-reports-ta.png](web/variants/monitor-24-reports-ta.png)
- [org-11-staff-id-face-390.png](web/variants/org-11-staff-id-face-390.png)
- [org-11-staff-id-face-light.png](web/variants/org-11-staff-id-face-light.png)
- [org-11-staff-id-face-ta.png](web/variants/org-11-staff-id-face-ta.png)
- [org-12-billing-390.png](web/variants/org-12-billing-390.png)
- [org-12-billing-light.png](web/variants/org-12-billing-light.png)
- [org-12-billing-ta.png](web/variants/org-12-billing-ta.png)

## Mobile

- [01-home-dark.png](mobile/01-home-dark.png)
- [02-alerts-dark.png](mobile/02-alerts-dark.png)
- [03-alert-detail-dark.png](mobile/03-alert-detail-dark.png)
- [04-alert-actions-sheet-dark.png](mobile/04-alert-actions-sheet-dark.png)
- [05-live-wall-dark.png](mobile/05-live-wall-dark.png)
- [06-camera-live-dark.png](mobile/06-camera-live-dark.png)
- [07-playback-dark.png](mobile/07-playback-dark.png)
- [08-clip-dark.png](mobile/08-clip-dark.png)
- [09-incident-dark.png](mobile/09-incident-dark.png)
- [10-sos-dark.png](mobile/10-sos-dark.png)
- [11-emergency-controls-dark.png](mobile/11-emergency-controls-dark.png)
- [12-arm-dark.png](mobile/12-arm-dark.png)
- [13-search-dark.png](mobile/13-search-dark.png)
- [14-site-dark.png](mobile/14-site-dark.png)
- [15-recorder-dark.png](mobile/15-recorder-dark.png)
- [16-reports-dark.png](mobile/16-reports-dark.png)
- [17-more-dark.png](mobile/17-more-dark.png)
- [18-evidence-new-dark.png](mobile/18-evidence-new-dark.png)
- [19-assistant-dark.png](mobile/19-assistant-dark.png)
- [20-state-offline-queued-dark.png](mobile/20-state-offline-queued-dark.png)
- [21-state-maintenance-dark.png](mobile/21-state-maintenance-dark.png)
- [22-state-emergency-dark.png](mobile/22-state-emergency-dark.png)
- [23-state-error-retry-dark.png](mobile/23-state-error-retry-dark.png)
- [24-state-empty-dark.png](mobile/24-state-empty-dark.png)
- [25-state-loading-dark.png](mobile/25-state-loading-dark.png)
- [26-state-stale-readonly-dark.png](mobile/26-state-stale-readonly-dark.png)
- [27-home-light.png](mobile/27-home-light.png)
- [28-alert-detail-light.png](mobile/28-alert-detail-light.png)
- [29-live-wall-light.png](mobile/29-live-wall-light.png)
- [30-settings-appearance-light.png](mobile/30-settings-appearance-light.png)
- [31-home-tamil-dark.png](mobile/31-home-tamil-dark.png)
- [32-alerts-tamil-dark.png](mobile/32-alerts-tamil-dark.png)
- [33-alert-detail-tamil-light.png](mobile/33-alert-detail-tamil-light.png)
- [34-sos-tamil-dark.png](mobile/34-sos-tamil-dark.png)
- [35-home-kaveri-dark.png](mobile/35-home-kaveri-dark.png)
- [36-site-kaveri-light.png](mobile/36-site-kaveri-light.png)
- [37-emergency-denied-viewer-dark.png](mobile/37-emergency-denied-viewer-dark.png)
- [40-tech-jobs-dark.png](mobile/40-tech-jobs-dark.png)
- [41-tech-jobs-map-dark.png](mobile/41-tech-jobs-map-dark.png)
- [42-tech-job-detail-dark.png](mobile/42-tech-job-detail-dark.png)
- [43-tech-survey-dark.png](mobile/43-tech-survey-dark.png)
- [44-tech-commission-camera-dark.png](mobile/44-tech-commission-camera-dark.png)
- [45-tech-signature-light.png](mobile/45-tech-signature-light.png)
- [46-tech-sync-dark.png](mobile/46-tech-sync-dark.png)
- [47-tech-jobs-tamil-light.png](mobile/47-tech-jobs-tamil-light.png)
- [48-tech-install-checklist-dark.png](mobile/48-tech-install-checklist-dark.png)
- [50-onboarding-dark.png](mobile/50-onboarding-dark.png)
- [51-sign-in-dark.png](mobile/51-sign-in-dark.png)
- [52-sign-in-tamil-light.png](mobile/52-sign-in-tamil-light.png)
- [53-face-staff-picker-dark.png](mobile/53-face-staff-picker-dark.png)
- [54-face-upload-dark.png](mobile/54-face-upload-dark.png)
- [55-arm-schedule-dark.png](mobile/55-arm-schedule-dark.png)
- [56-state-billing-grace-dark.png](mobile/56-state-billing-grace-dark.png)
- [57-state-billing-paused-dark.png](mobile/57-state-billing-paused-dark.png)
- [58-face-staff-picker-tamil-light.png](mobile/58-face-staff-picker-tamil-light.png)
