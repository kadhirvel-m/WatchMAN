# 00 — Executive Summary

*WatchMAN. Prepared 1 Dec 2026. Estimates are marked [Est].*

## 1. The decision in one line

**Build WatchMAN as a Tamil-Nadu-first, WhatsApp-first "AI guard" service for jewellery shops and small-to-mid logistics companies.** It runs on their existing CCTV and is processed centrally in the WatchMAN office. It is sold as a **flat monthly subscription per site** (₹1,999–2,999 per jewellery shop, ₹5k–25k per logistics site), with **paid retention tiers**. Outcome-based or RaaS pricing is added later as a capped bonus once there is baseline data.

## 2. Why this can work

1. **The niche is empty.** About 20 vendors worldwide market video AI to jewellers (about 11 in India), and **none is jewellery-only**. None has verified counter features: tray counting, spotting a real piece swapped for a fake, tray-out timers, or matching counter activity to bills. (research/03)
2. **Logistics is under-served below the top companies.** 30–50 Indian vendors claim warehouse video analytics, and fewer than 10 are logistics-specific. Agrex.ai is the closest. Mid-size transporters, 3PLs and courier hubs are not served by the large global players (Voxel, Protex, Intenseye), which charge enterprise prices. (research/04)
3. **Basic detection is becoming free, but outcomes are not.** Hikvision, Dahua and CP Plus ship person and intrusion detection inside the camera. Nobody turns those signals into a verified WhatsApp alert in Tamil, linked to the billing system or the e-way bill. Value is shifting to **vertical workflows, integrations, verified precision and distribution**. (research/01)
4. **An unfair advantage.** The founder owns a jewellery shop **and** a logistics company. These give two production pilot sites from day one, real footage, real pain, credibility with other jewellers, and an honest "I use it myself" pitch.
5. **The pain is real and visible.** India saw many fake-for-real swap thefts, helmeted robberies and workshop thefts in 2025–26 (e.g. Chandni Chowk ₹60L in 14 s, Zaveri Bazaar ₹98L staff theft). Police in several cities push jewellers to install CCTV. Logistics has pilferage, damage-claim disputes, truck detention at ₹200–500/hr and recurring warehouse fires.

## 3. What is hard (be honest)

| Challenge | What we do about it |
|-----------|---------------------|
| False alarms are the #1 reason video AI fails globally | Two-stage checking (detector, then a vision-language model or rule check before WhatsApp); target ≤2 false alerts per camera per day; "shadow mode" for 2 weeks per new site |
| Central processing in the office needs every shop to stream out (about 0.5 Mbps per camera substream) | Analyse **substreams at 2–5 fps**, fetch high-res clips only on events; three connection options (connector / port forward / fibre-only); offline alert if a stream drops |
| Analog DVR video is too blurry for tray-level jewellery features | Security, staff and sales packs run on existing cameras; Counter pack needs **one overhead 4 MP IP camera per counter** (₹3–7k) |
| Indian small and mid businesses pay 1/5–1/10 of US prices | Price per site, run on the customer's existing cameras, keep cost per camera ≤ ₹150 at scale |
| Strong YOLO models are AGPL, which risks having to open-source the product | Use Apache/MIT models (RF-DETR, D-FINE, RT-DETR, YOLOX, ByteTrack) |
| DPDP Act penalties up to ₹250 Cr; face recognition is risky | Face recognition only for consented staff attendance; shop = data owner, WatchMAN = processor; India hosting; signage kit |
| Solo founder building two verticals | One shared platform (ingest, detection, events, WhatsApp); verticals are just "rule packs"; hire a full-stack developer by month 2–3 |

## 4. Product (MVP in 60–90 days)

**Jewellery (4 packs):** Security (mask or helmet at entry, after-hours intrusion, camera tamper or DVR offline, safe-opening log) · Counter (tray out too long, customer alone with an open tray, counter unattended) · Staff (phone use at counter, absence, consented face attendance) · Sales (footfall, dwell time, walk-outs, matching to billing ERP).

**Logistics (4 packs):** Gate ledger (number-plate reading in/out, time on site, match against ERP and e-way bill) · Dock and loading (dock occupied or idle, turnaround, carton or bag counting) · Claims evidence (search by waybill or time, auto clips) · Safety and security (fire or smoke, intrusion, PPE, idle zones).

**Delivery:** WhatsApp alerts with clip (Tamil and English), plus a web dashboard for search, reports and settings.

## 5. Money

| | Jewellery | Logistics |
|---|---|---|
| Price | Basic ₹1,999/mo · Pro ₹2,999/mo | S ₹5,000 · M ₹12,000 · L ₹25,000 per site per month |
| Setup | ₹4,999 (waived for annual prepay) | ₹15,000–25,000 |
| Retention tiers | 30 days included · 90 d +₹499 · 365 d +₹1,499 | 30 d included · 90 d +₹1,500 · 365 d +₹5,000 |
| GST | +18% | +18% |

**Base case [Est]:** 5 paying customers by day 120, about ₹2.6L MRR at month 12 (60 jewellers + 10 logistics sites), about **₹5 Cr ARR by end of year 3**. 12-month spend about ₹22–30L, inside the ₹10–50L budget. Details are in docs 04 and 11.

## 6. First 90 days

1. **Weeks 0–2:** register a Pvt Ltd, buy the office GPU server, set up a dual ISP and UPS, connect your own shop's XMEye DVR and logistics Dahua NVR.
2. **Weeks 2–6:** build ingest, detection and WhatsApp alerts. Security pack and Gate ledger go live in **shadow mode** at your own sites.
3. **Weeks 6–10:** Counter pack (install overhead camera), Dock pack, Claims search, Tamil templates, dashboard v1.
4. **Weeks 10–13:** tune to ≤2 false alerts per camera per day. Record 3 real-incident case studies. Pitch 30 jewellers and 15 logistics firms in TN and **sign 5 paying customers**.

## 7. Top 5 risks

1. Alert fatigue → two-stage checks, shadow mode, per-site tuning.
2. Customer internet too weak for streaming → minimum upload check before signing, low-fps substreams.
3. A theft happens anyway and the customer blames WatchMAN → contract: "assistive tool, not guaranteed prevention", liability capped at 12 months of fees.
4. Copying by camera brands or Spot AI-style "prompt agents" → moat = vertical workflows, ERP/e-way bill integration, Tamil-first distribution, proprietary labelled data.
5. Solo-founder bandwidth → hire a full-stack developer by month 2–3, one shared codebase, AI-assisted development.
