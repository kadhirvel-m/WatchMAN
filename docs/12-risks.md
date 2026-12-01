# 12 — Risk Register

| # | Risk | Likelihood | Impact | Mitigation | Owner |
|---|---|---|---|---|---|
| 1 | False alarms → customers mute WhatsApp → churn | High | High | Two-stage verification, shadow mode, per-site thresholds, digest mode for low-priority alerts, feedback-to-training loop | Founder |
| 2 | GPU capacity per server lower than assumed → margins negative | Medium | High | Week-2 benchmark; substreams at 2–3 fps; analyse only key cameras; price floor | Founder |
| 3 | Customer upload bandwidth / CGNAT / power cuts | High | Medium | Upload test before signing; connector option A works behind CGNAT; offline alerts; recommend UPS | Field |
| 4 | Theft occurs, customer blames WatchMAN | Medium | High | Contract: assistive tool, liability cap; SLA credit only; evidence pack helps police and insurers anyway | Founder / legal |
| 5 | DVR hacked through port-forward → reputation damage | Medium | High | Recommend connector; IP allow-list; password rotation; risk acknowledgement; security checklist | Founder |
| 6 | Office single point of failure | Medium | High | Dual ISP, UPS, cloud watchdog, phase-2 cloud failover, colocation later | Founder |
| 7 | Solo founder overload (two verticals) | High | High | One platform with rule packs; hire full-stack dev month 2–3; AI-assisted coding; strict MVP scope | Founder |
| 8 | Counter features (tray/swap) not accurate on real footage | Medium | Medium | Overhead camera requirement; ship as beta; collect own-shop data first | ML |
| 9 | Licence violation (AGPL/non-commercial weights) | Low (if careful) | High | Approved-model list; licence check in CI | Founder |
| 10 | DPDP / face recognition backlash | Low–Medium | High | Faces only for consented staff; signage; DPA; India hosting | Legal |
| 11 | Free-pilot trap with logistics enterprises | High | Medium | 14-day trials, written success criteria, paid setup | Sales |
| 12 | Competitors move into the niche (Agrex, TRASSIR, CP Plus built-in, Spot AI-style agents) | Medium | Medium | Speed, Tamil-first distribution, ERP integrations, proprietary data, dealer lock-in | Founder |
| 13 | Related-party traction discounted by investors | High | Low | Get 5–30 outside paying customers before raising | Founder |
| 14 | WhatsApp API policy/pricing change | Low–Medium | Medium | Abstract the notify service; SMS/voice-call fallback; dashboard push | Dev |
| 15 | Trademark conflict on "WatchMAN" | Medium | Medium | Search before branding spend; fallback "WatchMAN AI" or a distinct mark | Founder |
