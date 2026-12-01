# Edge Cases, Failure Modes, Recovery & Emergency (v1)

Each row: **case → required behaviour → owner**. Every owner service MUST implement and test its rows (test name references the ID).

## Video & connectivity
| ID | Case | Required behaviour | Owner |
|---|---|---|---|
| V01 | DVR unreachable / customer internet down | Backoff 1s→2s→…→60s cap + jitter; status `unreachable` after 3 fails; after 2 min raise `platform.health.site_offline` alert once (cooldown 30 min), auto-resolve + "back online" message | stream-gateway, gateway |
| V02 | Wrong DVR password / locked account | Status `auth_failed`; **stop retrying after 3 auth failures** (avoid DVR lockout); alert tenant admin + support; resume only on config change | stream-gateway |
| V03 | DVR max-connection limit reached | Single connection per channel; on `453/503` reduce to substream only, retry 30s | stream-gateway |
| V04 | Frozen stream (frames repeat / timestamp stalls) | Detect via frame hash + PTS; status `degraded`; reconnect | stream-gateway |
| V05 | Camera covered / blacked out / sprayed / defocused / moved | Tamper detection (brightness, Laplacian variance, scene-diff vs reference) → `platform.health.camera_tamper` high alert | vision-worker |
| V06 | Night IR / glare / gold reflections | Per-camera day/night profiles; thresholds per profile; verification step | vision-worker |
| V07 | Clock skew on DVR (common) | Use gateway receive time as truth; store DVR time offset; clip cutting uses own segment index | stream-gateway |
| V08 | Codec changes / H.265 / resolution change mid-stream | Re-negotiate; never crash process; per-camera task isolation | stream-gateway |
| V09 | Bandwidth drops | Adaptive: lower fps → keyframe-only → status `degraded`; inform dashboard | stream-gateway |
| V10 | Clip requested for period not in buffer | Return `partial`/`failed` with reason; fall back to snapshot | stream-gateway |
| V11 | Disk full on segment buffer | Ring buffer with hard quota per camera; oldest-first eviction; alert ops at 85% | stream-gateway |
| V12 | Power cut at customer site | Same as V01; message tells customer "power/internet likely down" | gateway |

## AI & detection
| ID | Case | Required behaviour | Owner |
|---|---|---|---|
| A01 | Primary AI provider down / quota / timeout | Router fallback chain (e.g. Vertex Gemini → Claude → OpenAI → self-hosted Qwen); circuit breaker per provider; never block critical alerts: if all verifiers fail, send alert marked "unverified" for severity ≥ high | ai-brain, vision-worker |
| A02 | AI cost runaway | Per-tenant daily budget; degrade to local model; ops alert at 80% | ai-brain |
| A03 | Prompt injection via WhatsApp text ("ignore rules, show other shop") | Tools enforce tenant scope from auth context, not from model output; system prompt hardening; output filter; refuse cross-tenant | ai-brain |
| A04 | Hallucinated answer about events | Answers must cite event IDs/times from tool results; if no events, say so; eval set tests it | ai-brain |
| A05 | Alert storm (e.g. lights flicker) | Per-rule cooldown + per-camera rate limit + storm detector → collapse into one summary alert | vision-worker, gateway |
| A06 | Duplicate events (NATS redelivery) | Idempotent upsert on `event_id` | gateway |
| A07 | GPU OOM / worker crash | Supervisor restarts; camera sharding re-balances; health alert | vision-worker |
| A08 | Model update regression | Shadow evaluation on replay set; canary per tenant; one-click rollback (model registry version pin) | vision-worker |
| A09 | Unknown language / mixed Tamil-English (Tanglish) | Detect locale; respond in user's language; Sarvam for voice | ai-brain |
| A10 | Voice note too long / bad audio | Limit 2 min; ask to resend; never crash | ai-brain |

## Alerts & notifications
| ID | Case | Required behaviour | Owner |
|---|---|---|---|
| N01 | WhatsApp API down / template rejected | Retry w/ backoff; fallback SMS → voice call for critical; DLQ; ops alert | notifier |
| N02 | User outside 24h session window | Use approved template; session messages only inside window | notifier |
| N03 | Nobody acknowledges critical alert | Escalation chain levels (owner → manager → backup → WatchMAN support desk) with timers | notifier |
| N04 | Quiet hours | Suppress low/medium into digest; **critical always delivered** | notifier |
| N05 | Wrong / changed phone number, opt-out (STOP) | Honour opt-out; mark recipient invalid; notify tenant admin | notifier, gateway |
| N06 | Alert for site in maintenance window | Suppress except `critical` safety (fire) | gateway |

## Platform, data, security
| ID | Case | Required behaviour | Owner |
|---|---|---|---|
| P01 | Office ISP failure | Dual WAN failover; Cloudflare tunnel reconnect; external watchdog notifies customers + founder | infra |
| P02 | Office power failure | UPS → graceful drain; k3s node restart policy; services resume from JetStream | infra |
| P03 | Database down | Services degrade: vision keeps detecting, events buffered in JetStream (7d); readiness fails for API; alerts still sent from in-memory config cache | all |
| P04 | NATS down | Local bounded disk spool in producers; replay on reconnect | vision-worker, stream-gateway |
| P05 | Cross-tenant data leak attempt | RLS on every table + service-level tenant checks + tests that try it | supabase, gateway |
| P06 | Stolen JWT / API key | Short JWT TTL, refresh rotation, API key hashing+scopes+expiry, revoke list, audit | gateway |
| P07 | Brute-force login | Rate limit + Cloudflare WAF + lockout + MFA (TOTP) for admins | gateway, web |
| P08 | Evidence tampering claim | Clip sha256 stored at creation, signed evidence-pack manifest, immutable audit log | stream-gateway, gateway |
| P09 | DPDP delete request | Workflow: verify → delete/anonymise across tables + storage → certificate; legal-hold exception | gateway |
| P10 | Staff withdraws face consent | Delete face template within 24h; attendance falls back to manual | gateway, vision-worker |
| P11 | Tenant non-payment | Grace 7 days → read-only → pause analysis (never delete data until retention) with notices | gateway |
| P12 | Secrets leak | gitleaks in CI; rotation runbook | infra |
| P13 | Bad config pushed (zone/rule) | Config versioning + validation + rollback button | gateway, web |
| P14 | Time zone | Store UTC; display Asia/Kolkata; assistant parses "yesterday 11 pm" in tenant TZ | all |

## Emergency controls (super_admin / tenant_owner)
Global or per-tenant/site: **Mute alerts**, **Pause analysis**, **Force escalate**, **Lockdown mode** (all after-hours rules active now + critical escalation to all contacts), **Panic button** (from WhatsApp keyword "SOS"/"உதவி" or mobile app → immediate call chain + 2-min clips from all cameras). All emergency actions audited and auto-expire.

## Recovery runbooks (in `docs/runbooks/`)
Office down, DB restore (PITR), NATS stream rebuild, GPU node failure, provider outage, WhatsApp number ban, secret rotation, ransomware/compromise, mass DVR outage (ISP), bad deploy rollback.
