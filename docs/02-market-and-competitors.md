# 02 — Market & Competitor Analysis

Condensed from research/01–04. Full tables, profiles and source URLs are in those files.

## 1. Market size (estimates disagree; use ranges)

| Market | Size | Growth | Note |
|---|---|---|---|
| Global video surveillance (Omdia) | ~$27B (2025) | +4.3% | Most credible anchor |
| Global video software + VSaaS | (part of above) | +13% / ~25% | Fastest-growing slice |
| Global pure AI video analytics software | $4–8B [Est] | 20–25%/yr | Analyst 2030 forecasts range from $12B to $107B, depending on how each draws the boundary |
| India video surveillance | $1.7–7.5B (2025); working figure ~$4–4.5B | 8–11% | No national CCTV count; 10–20 crore cameras installed [Est], mostly analog/HD on DVRs |
| India video analytics | $0.3–1.0B | 13–25% | |
| **India jewellery TAM for WatchMAN** | ~₹485 Cr/yr (formal) – ₹685 Cr (incl. unorganised) [Est] | | 3.85–5 lakh jewellers; ~2.08 lakh registered with BIS for hallmarking |
| **India logistics TAM for WatchMAN** | ~₹1,040 Cr/yr [Est] | | ~865k cameras that could be analysed × ₹12k/camera/yr; 610M sq ft of warehouses |

## 2. What companies do: the 6 tiers

| Tier | Examples | What they sell | Why it matters to us |
|---|---|---|---|
| 1. Camera giants with AI built in | Hikvision, Dahua, Axis, Hanwha, Bosch, i-PRO, CP Plus, Prama, Matrix | Person, vehicle and line-crossing detection *inside* the camera or NVR, "free" | Basic detection is a commodity. **Do not sell "person detection".** |
| 2. Cloud video platforms | Verkada ($5.8B valuation), Rhombus, Eagle Eye (bought Uncanny Vision), Avigilon Alta | Cameras plus a cloud licence, $12–21/camera/month | Too expensive and too hardware-locked for Indian shops |
| 3. "AI on your existing cameras" | Spot AI (~$93M raised), Coram ($66M), Lumana ($64M), Ambient.ai, Actuate, Conntour | Add AI to existing cameras, plain-English search, "AI agents" | **Closest architecture to WatchMAN, but US-only, $40–100/camera.** Prompt-based agent builders are a long-term threat |
| 4. Retail loss prevention | Everseen, Veesion, Auror, RetailNext, Solink, Wobot (India), Standard AI | Checkout and shelf theft, shopper analytics | Built for self-service shelves, not assisted jewellery counters |
| 5. Industrial and warehouse safety | Voxel ($61M), Intenseye (~$93M), Protex AI, Invisible AI, Detect (India) | PPE, forklift, ergonomics, near-misses | Enterprise pricing (Protex: $45k per site + $2.5k/camera) |
| 6. Logistics-specific | Terminal Industries (yards), Outpost, Dexory / Gather AI / Corvus (inventory robots and drones), Vimaan, Samsara / Motive / Lytx / Netradyne (fleet dashcams) | Yard, inventory, in-truck cameras | Different hardware; **dock-to-WMS event matching is unserved** |
| 7. VLM / video search | Twelve Labs, NVIDIA video search blueprint (VSS), Milestone Hafnia | Natural-language search and summaries | A component we use (to verify alerts), not a competitor |

## 3. India-specific players (33 profiled in research/02)

| Company | Focus | Threat to WatchMAN |
|---|---|---|
| **Agrex.ai** | Retail/warehouse analytics, sells footfall analytics to jewellery chains | **High: closest direct competitor in both verticals** (small) |
| **TRASSIR** | VMS with jewellery case studies (Mumbai, Mysore 60 cameras, Kalyan) | High in jewellery chains |
| Staqu (JARVIS) | Video AI; ₹19.6 Cr revenue in FY25; loading/unloading checks (JK Cement) | Medium |
| Wobot.ai | QSR/retail checklist compliance; $40 per location per month | Medium (horizontal) |
| Videonetics, AllGoVision, Vehant | Smart city, number-plate reading, government | Low (could be ANPR partners) |
| Pixuate, Ripik, Detect, Frinks, Assert AI, Awiros, Mikshi | Industrial / horizontal | Low–medium |
| wesense.ai, Quantum Sharq (TN), LaneakTech, AIVZN, StorePulse, Heptagon | Small retail/jewellery analytics claims | Watch Quantum Sharq (TN) |
| CP Plus, Prama, Matrix, Sparsh, Godrej, Honeywell | Hardware with built-in AI | Channel partners *and* "free AI" substitutes |
| Unicommerce (UniCapture), EasyEcom | Packing-video evidence for e-commerce claims; no AI | Integration partners |
| Airtel Xsafe | Consumer/SMB cloud cameras (₹999/yr) | Price anchor |

## 4. How many companies serve **jewellery** specifically?

- **About 20 vendors** market video AI to jewellers: **~11 in India, ~9 abroad.**
- **0 are jewellery-only.** All are generic retail or security tools with a jewellery landing page.
- **0 verified** features for tray-item counting, spotting a real piece swapped for a fake, tray-out timers, or matching counter sessions to bills.
- **Adjacent:** RFID smart-tray sellers (2CQR, Haritha, Omunim, Jewelsteps) track stock without video. Jewellery ERPs (Marg, Tally, WinGold) have no public CCTV link.
- **Abroad:** Deep Sentinel and Sirix (AI plus live guards, ~$100–350/mo), ArcadianAI (from $10/camera), RetailNext (Daniel's Jewelers, 107 stores), IDIS (Qatar, Türkiye).

## 5. How many companies serve **logistics** specifically?

- **Worldwide:** 150–250 claim logistics computer vision [Est]; **40–60 have real depth.**
- **India:** 30–50 claim warehouse video analytics; **fewer than 10 are logistics-specific** (Agrex.ai, Staqu, Mikshi/Mantra are the most relevant).
- **In-house builders:** Delhivery (likely builds its own), Flipkart (robotic sortation), Amazon (damage detection piloted in the EU and US).
- **No public computer-vision deployments** found at Shadowfax, Xpressbees, DTDC or Blue Dart, so they are possible buyers, but enterprise sales are slow.
- **Unserved:** mid-size transporters, 3PLs and courier franchise hubs (WatchMAN's target).

## 6. What competitors **can't** do (the gaps)

1. **Assisted-counter retail.** Shelf and checkout theft models don't understand a jeweller placing trays in front of a customer.
2. **Reconciliation with business records.** Almost nobody matches video events with the bill, the stock tray, the e-way bill or the warehouse-system scan.
3. **Old analog DVRs.** Most products need modern IP cameras or their own hardware.
4. **Local language and WhatsApp.** Global players use apps and email in English.
5. **Indian price points.** $40–100/camera/month is 10× what a Tamil Nadu jeweller will pay.
6. **Verified alerts.** False alarms are the #1 failure cause globally; few have a second verification step.
7. **Evidence packs for insurers and police.** Nobody produces ready-made claim or FIR evidence bundles for Indian insurers and police.
8. **Distribution to small and mid businesses.** Indian startups depend on government tenders and enterprise pilots, and fewer than 20% of pilots convert.

## 7. Are they all doing the same thing?

**Mostly yes at the bottom, no at the top.** Detection (person, vehicle, intrusion, PPE, line crossing) is identical everywhere and is now free in cameras. The money and differentiation sit in:
- vertical workflows (what to do with the detection),
- integrations (POS/ERP/WMS/e-way bill),
- verified precision (low false-alarm rate),
- distribution (installers, associations, insurers),
- cost to serve (needed for emerging-market pricing).

**WatchMAN competes on all five, not on detection.**

## 8. Pricing landscape (per camera per month unless noted)

| Segment | Global | India |
|---|---|---|
| Cloud recording only | $12–21 | ₹150–300 |
| Recording + AI | $40–100+ | ₹800–850 (integrators); Wobot ~$9.99/camera or $40/location |
| Monitored by live guards | $150–200 (per site, $100–350/mo for Deep Sentinel-style) | Securens/IAM (ATM e-surveillance) |
| Enterprise safety | $45k/site + $2.5k/camera/yr (Protex) | — |
| Fleet dashcams | $39–55/vehicle | ₹750–1,900/vehicle (Cautio) |
| Small-shop CCTV hardware | — | 8-camera kit ₹21–55k; maintenance contract ₹250–650/camera/yr |
