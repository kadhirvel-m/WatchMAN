# ADR-0001: Central video processing in the WatchMAN office

**Date**: 2026-12-01 (backfilled from the founder decision log, docs/01-decisions-log.md)
**Status**: accepted
**Deciders**: Founder, platform engineering

## Context
Customers (jewellery shops, logistics hubs) already own DVR/NVRs and refuse new hardware at the
site. GPU edge boxes cost ₹40–80k per site and are hard to service across Tamil Nadu. The founder
wants one place to operate, tune and secure the AI. Upload bandwidth at shops is 4–20 Mbps.

## Decision
All analysis runs on GPU servers in the WatchMAN office k3s cluster. Sites stream **substreams at
2–5 fps** continuously; main-stream (high-res) is fetched only for events (10–20 s clips). Cloud GPU
in India is overflow only (infra/terraform/gcp `gpu_overflow`). Edge inference stays an option for v2.

## Alternatives Considered
### Edge AI box per site
- **Pros**: no upload dependency, lower latency, privacy story.
- **Cons**: capex per site, field servicing, model rollout to hundreds of boxes, theft/tamper.
- **Why not**: violates the "no new hardware at the shop" requirement and the 90-day plan.
### Public cloud GPU only
- **Pros**: elastic, no office power/ISP risk.
- **Cons**: ₹50–360/h GPU cost; 24×7 inference makes it 3–5× the office TCO.
- **Why not**: unit economics (docs/04); kept as overflow/DR.

## Consequences
### Positive
- One fleet to patch, monitor and tune; fast model iteration (shadow/canary per tenant).
- No AI hardware at customer sites; onboarding in 30 minutes.
### Negative
- The office becomes a single failure domain: dual ISP, UPS, watchdog and runbooks are mandatory
  (P01/P02, docs/runbooks/office-down.md, power-cut.md).
- Customer upload quality bounds detection quality (≥ 0.6 Mbps per analysed camera).
### Risks
- Mass outage from an office uplink failure → dual-WAN failover, external watchdog, cloud overflow pool.
