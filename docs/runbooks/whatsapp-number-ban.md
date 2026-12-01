# WhatsApp delivery failures, quality drop or number ban

**Covers:** N01 (API down/template rejected), N02 (24 h session window), quality rating drop, number
restriction/ban. **Severity:** SEV1 if critical alerts are not reaching anyone; SEV2 quality RED/ban
with SMS/voice fallback working; SEV3 YELLOW.
**Detect:** `WhatsAppDeliveryFailing`, `WhatsAppQualityDropped`, `NotifierDeadLetters`,
`AlertLatencyP95Above30s`, Meta Business Manager emails.

## Stabilise
1. Confirm fallback: notifier sends SMS → voice for **critical** alerts when WhatsApp fails (N01).
   Grafana *Alert pipeline*: deliveries by channel/status.
2. Meta status: developers.facebook.com/status; Graph API error codes in notifier logs
   (`131026` undeliverable, `131047` re-engagement/outside 24 h → template needed, `130429` rate limit,
   `131031` account locked, `368` temporarily blocked for policy violations).
3. If the product number is restricted: switch notifier to the **standby number** (pre-registered,
   templates pre-approved, warmed with low volume): update `WM_WHATSAPP_PHONE_NUMBER_ID` /
   `WM_WHATSAPP_ACCESS_TOKEN` in the sealed secret ([secret-rotation.md](secret-rotation.md)), sync,
   restart notifier. The watchdog uses a third number and is unaffected.

## Quality drop (YELLOW/RED)
Causes: too many low-value alerts, users blocking/reporting, marketing-like template wording.
1. Find noisy tenants/rules: *Per-tenant usage* (alerts raised, false-alarm feedback). Enable digest
   mode (N04) for low/medium severities, tighten cooldowns (A05), stop shadow-mode leaks.
2. Messaging tier drops when quality is RED: prioritise critical alerts only (notifier priority queue);
   send non-critical as daily digest.
3. Review template text (utility category, clear opt-out, Tamil + English).

## Template rejected / paused
Use the previous approved template version (notifier keeps a fallback map); resubmit the fixed
template; never send free-form messages outside the 24 h window (N02).

## Verify
Delivery success > 98%, quality GREEN for 7 days, p95 latency < 30 s, DLQ empty.

## Communicate
Tenants affected by delayed alerts get a note; if SLA breached, service credit per contract.
