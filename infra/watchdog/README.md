# WatchMAN external watchdog (Cloudflare Worker)

Covers failure mode **P01** for the case the office cannot report on itself: ISP(s) down,
power gone, cluster dead. Runs on Cloudflare's edge, completely outside the office.

## How it decides
Every minute (cron trigger) it:
1. probes `https://health.<domain>/healthz` → Cloudflare Tunnel → gateway, authenticating with a
   Cloudflare Access **service token** (the health host is not public);
2. checks when Alertmanager's always-firing `Watchdog` alert last hit
   `POST /heartbeat/alertmanager` (dead-man's switch, routed by kube-prometheus-stack values).

The office is declared **down** only when 3 consecutive probes fail **and** the heartbeat is older
than 3 minutes (two independent paths, so one broken path does not page). Then:

| When | Who | Channel |
|---|---|---|
| immediately | founder / on-call (`FOUNDER_PHONES`) | WhatsApp template `watchman_ops_alert`, SMS fallback |
| every 30 min while down | founder / on-call | same |
| after 10 min down | opted-in customer contacts (KV `contacts:customers`) | WhatsApp template `watchman_service_status` (Tamil + English), SMS fallback |
| on recovery | founder, and customers if they were told | same |

Uses a **separate** WhatsApp number from the product so a ban/quality drop on the product
number (runbook whatsapp-number-ban) cannot silence the watchdog.

## Config
| Name | Kind | Purpose |
|---|---|---|
| `HEALTH_URL` | var | office health endpoint via tunnel |
| `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` | secret | Access service token (`terraform output watchdog_service_token`) |
| `HEARTBEAT_TOKEN` | secret | bearer token Alertmanager sends |
| `WA_TOKEN`, `WA_PHONE_NUMBER_ID` | secret | WhatsApp Cloud API (watchdog number) |
| `WA_TEMPLATE_OPS`, `WA_TEMPLATE_STATUS` | var | approved template names (one body parameter) |
| `SMS_URL`, `SMS_TOKEN`, `SMS_SENDER` | secret/var | DLT-registered SMS gateway, JSON `{to,text,sender}` |
| `FOUNDER_PHONES` | secret | comma-separated E.164 |
| `WATCHDOG_KV` | KV binding | state + `contacts:customers` |

Phone numbers are masked to the last 4 digits in logs.

## Run / test / deploy
```
npm test                       # node --test, no dependencies
npx wrangler@3 kv namespace create WATCHDOG_KV   # put the id in wrangler.toml
npx wrangler@3 secret put WA_TOKEN               # ...repeat for each secret
npx wrangler@3 deploy
```

## Failure-mode coverage
| ID | Test |
|---|---|
| P01 | `test/logic.test.js`: office down pages after 3 probes; blips do not page; fresh heartbeat suppresses; customers told after 10 min once; recovery messages; 30-min re-page |

## Limitations
* If Cloudflare itself is down, the tunnel and the watchdog fail together; the founder still
  gets Alertmanager pages via the notifier (and vice versa). A second, non-Cloudflare
  uptime check (e.g. a GCP Cloud Scheduler HTTP probe of a WAN IP ping endpoint) is a v2 item.
* Customer contact list is maintained by ops in KV; syncing it from the tenants table is a
  gateway admin task (not implemented here).
