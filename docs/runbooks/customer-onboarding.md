# Customer onboarding checklist (site survey → shadow mode → live)

Owner: technician + support agent. Track each box in the onboarding ticket. Failure modes guarded:
V02/V03 (DVR limits/lockout), N05 (wrong numbers/opt-out), A05 (noisy rules), DPDP obligations.

## 1. Commercial & legal (before any visit)
- [ ] Contract signed: assistive monitoring, liability cap, SLA, **Data Processing Agreement** (DPDP; WatchMAN = processor)
- [ ] Connection option chosen: **A connector (recommended)** / B port-forward (signed risk acknowledgement) / C fibre direct
- [ ] Plan & retention tier recorded (30/90/365 d); billing (UPI AutoPay/e-NACH) set up
- [ ] Tenant created in web by WatchMAN support (signup is disabled); tenant owner invited; MFA enforced for owner/admins

## 2. Site survey (technician app, Technician mode)
- [ ] Upload test: 10-min speed + jitter test → ≥ 0.6 Mbps sustained per analysed camera; ISP FUP noted
- [ ] DVR/NVR make, model, firmware, channel count, max concurrent sessions noted
- [ ] RTSP enabled; **substream** configured (D1/720p, 2–5 fps OK, H.264 preferred); main stream for counter/ANPR cameras
- [ ] DVR hardened per [dvr-hardening-checklist.md](dvr-hardening-checklist.md); new strong unique password stored only in WatchMAN (encrypted)
- [ ] Clock: DVR NTP set (V07 clock skew is tolerated but logged)
- [ ] Cameras positioned: counter overhead 4 MP for counter pack; ANPR at 15–30° for gate ledger
- [ ] UPS for DVR + router + connector recommended/installed
- [ ] DPDP signage (Tamil + English) installed at entrances; staff informed; **face-attendance consent forms** signed for enrolled staff only (others: manual/PIN)

## 3. Connectivity
- [ ] Option A: `infra/office/scripts/new-site.sh <n> <slug> <dvr-ips>`; connector provisioned per
      `infra/office/wireguard/glinet-setup.md`; handshake visible on hub; keys deleted from laptop
- [ ] Option B/C: router forwards a non-default port (10000–65535) → DVR RTSP; **source restricted to
      both office static IPs**; customer public IP added to `PORTFWD_CUSTOMERS`; UPnP/P2P disabled if agreed
- [ ] From the office: `ffprobe` each channel substream via the routed address; no 401/453

## 4. Configuration (web onboarding wizard)
- [ ] Cameras added (auto-discover channels), names in Tamil/English as the customer uses them
- [ ] Zones drawn on snapshots; packs + schedules chosen (business hours, after-hours)
- [ ] Recipients: phone numbers verified by a WhatsApp opt-in message (N05); escalation chain
      owner → manager → backup (critical, 2-min ack timer, N03); quiet hours/digest (N04)
- [ ] Maintenance windows (cleaning/renovation) entered (N06)

## 5. Shadow mode (2 weeks)
- [ ] Alerts go only to WatchMAN staff; tune thresholds/zones until **≤ 2 false alerts per camera per day**
- [ ] Verify health alerts: unplug DVR network for > 2 min → "DVR offline" message; cover a camera → tamper alert (V05)
- [ ] Review event→WhatsApp latency for the site (< 30 s p95)

## 6. Go-live
- [ ] Customer training (WhatsApp buttons ✅ / 🚨 / ❌, assistant questions in Tamil/English, SOS keyword)
- [ ] Switch tenant out of shadow mode; first-week daily check by support
- [ ] Site added to the watchdog customer contact list (KV `contacts:customers`) if they opt in to platform status notices
- [ ] Onboarding ticket closed with: site.json (connector), camera list, signed docs references
