# 07 — Competitor Features, User Voice and Gaps → WatchMAN Build Backlog

Research date: 3 Dec 2026. Scope: **features and user needs**, not company profiles or pricing. Those are in
research/01–04 and docs/02. Companion file for builders: [`07-backlog.json`](07-backlog.json).

**How to read this document**
- Inline links are the evidence. **[K-verify]** marks a claim taken from general knowledge, or from a vendor that only
  states it, which someone should check before quoting it externally.
- **Method and limits.** I used web search for every vendor. Direct page fetches to vendor sites (verkada.com,
  spot.ai, …) were blocked in this session, so feature facts come from search-result extracts of vendor pages,
  partner pages, trade press, G2/App Store/Trustpilot pages and forums. Most feature claims are **vendor marketing**.
  Independent tests of AI accuracy are rare (IPVM is paywalled).
- **Matrix cells** come from cited sources plus general product knowledge. **Treat any single cell without a citation
  in sections 2–4 as [K-verify].** The WatchMAN column is checked against `docs/07-product-spec-mvp.md`,
  `docs/ui-rebuild/PLAN.md`, `docs/08-roadmap.md`, `docs/enterprise/*` and the rule classes in
  `services/vision-worker/src/vision_worker/rules/`. `docs/ui-rebuild/SCREENS.md` did not exist on the research date.

---

## 1. Feature matrix (121 features × 18 competitors + WatchMAN planned)

**Columns:** VK Verkada · RH Rhombus · EEN Eagle Eye Networks (incl. Uncanny Vision) · AV Avigilon (Motorola: Unity/Alta) ·
GN Genetec Security Center (SaaS) · MS Milestone XProtect + BriefCam + Arcules · HK Hikvision (AcuSense, HikCentral,
Hik-Connect) · DH Dahua (WizSense, DSS, DMSS) · SP Spot AI · CO Coram AI · LU Lumana · AM Ambient.ai · AC Actuate ·
SL Solink · VE Veesion · ST Staqu JARVIS · WB Wobot.ai · CN consumer AI cameras (Ring / Google Nest / Arlo / Wyze, for the UX bar) ·
**WM WatchMAN as planned** (spec + PLAN.md + code).

**Legend:** ✓ offered · ◐ partial (add-on, beta, specific hardware only, or limited) · ✗ not offered · ? unknown.
In the WM column, ✗ or ◐ with a **Backlog** ID means a backlog item in section 5 closes the gap.

Also studied but not given a column (their features feed the backlog): Cloudastructure (remote guarding plus talk-down),
Arcules (cloud VMS, now part of Milestone), Camio (NL/vector search, from $4.99/camera/month, H.264 only:
https://www.techbloat.com/software/camio/), IronYun Vaidio 9.1 (NL search in under 2 s, people counting, heatmaps, vehicle
make/model: https://www.securityinfowatch.com/video-surveillance/video-analytics/product/55313416/ironyun-vaidio-91-ai-video-platform),
Agent Vi innoVi (little public feature data), Everseen (self-checkout: "detect, nudge, then alert", 30+ loss patterns:
https://everseen.com/solutions/evercheck), Videonetics (Intelligent VMS 3.0, DeeperLook, FRS, traffic, women-safety
analytics: https://internationalsecurityjournal.com/?p=25244), Terminal Industries (yard OS: gate OCR of plates, IDs and
containers, damage, live yard map: https://www.terminal-industries.com/terminal-at-the-gate), Gather AI (drone and
lift-camera inventory, NL "Copilot" over WMS: https://www.scmr.com/article/gather-ais-next-chapter-from-drone-vision-to-warehouse-intelligence),
Roboflow/Lexmark dock tools (door status, dwell, trailer fill: https://roboflow.com/blog/dock-utilization-tracking-with-vision-ai),
Samsara and Lytx (fleet: 100+ risk indicators, in-cab alerts, human-validated coaching: https://www.lytx.com/drivecam),
UniCapture (packing-video claims: https://unicommerce.com/products/unicapture-video-management-solution/), Deep Sentinel
and Sirix (jewellery live guards), Quantum Sharq, Agrex AI and Trassir (India jewellery).


**A. Cameras, deployment and commercial model**

| # | Feature | VK | RH | EEN | AV | GN | MS | HK | DH | SP | CO | LU | AM | AC | SL | VE | ST | WB | CN | WM | Backlog |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| 1 | Works with existing third-party IP cameras (RTSP/ONVIF) | ◐ | ◐ | ✓ | ◐ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | **✓** |  |
| 2 | Works with analog/HD-TVI/CVI cameras through the customer's existing DVR | ✗ | ✗ | ◐ | ✗ | ◐ | ◐ | ✓ | ✓ | ◐ | ? | ? | ? | ◐ | ◐ | ◐ | ✓ | ✓ | ✗ | **✓** |  |
| 3 | No new box needed at site (cloud pulls from DVR/NVR) | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | ✓ | ✗ | ✗ | ? | ✓ | ✗ | **◐** |  |
| 4 | Central/cloud AI processing | ◐ | ◐ | ✓ | ◐ | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ✗ | ◐ | ✓ | ✓ | **✓** |  |
| 5 | Edge processing keeps working when internet is down | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ◐ | ✓ | ◐ | ✗ | ◐ | **✗** | BL-40 |
| 6 | Cloud backup of continuous video | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ✓ | ✗ | ? | ✗ | ✓ | **✗** |  |
| 7 | Evidence survives theft/destruction of the on-site recorder | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ◐ | ✗ | ✗ | ◐ | ✗ | ? | ✗ | ✓ | **◐** | BL-01 |
| 8 | Bandwidth-aware / low-uplink mode and usage meter | ✓ | ✓ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ✓ | ◐ | ◐ | ◐ | ✓ | ? | ? | ◐ | **◐** | BL-21 |
| 9 | Cameras keep working if the subscription lapses (no lock-out) | ✗ | ✗ | ✓ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | **✓** |  |
| 10 | Price per camera within Indian SMB range (≤ ₹1,000/month) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ? | ? | ✓ | ✓ | **✓** |  |

**B. Live view and playback**

| # | Feature | VK | RH | EEN | AV | GN | MS | HK | DH | SP | CO | LU | AM | AC | SL | VE | ST | WB | CN | WM | Backlog |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| 11 | Live view in browser | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ◐ | ✓ | ◐ | ✓ | **✓** |  |
| 12 | Mobile app live view | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | **✓** |  |
| 13 | Timeline playback with event markers | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ◐ | ? | ? | ✓ | **✓** |  |
| 14 | Clip opens at the event moment straight from the notification | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ? | ? | ✓ | **✓** |  |
| 15 | Video clip delivered inside the chat message (no app/login) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ? | ✗ | **◐** | BL-03 |
| 16 | Video wall / multi-site live wall | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ◐ | ✗ | ✓ | ✗ | ✗ | **✓** |  |
| 17 | Floor-plan / map view of cameras | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ✓ | ✗ | ✗ | ✗ | ? | ✗ | ✗ | **✓** |  |
| 18 | Two-way audio / talk through camera | ✓ | ✓ | ◐ | ✓ | ◐ | ◐ | ✓ | ✓ | ◐ | ◐ | ? | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✓ | **✗** | BL-13 |
| 19 | Time-boxed shareable live link (police, owner's family) | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ✗ | ✗ | ✓ | ✓ | ? | ◐ | ✗ | ✓ | ✗ | ? | ✗ | ✗ | **✗** | BL-35 |

**C. Search, investigation and evidence**

| # | Feature | VK | RH | EEN | AV | GN | MS | HK | DH | SP | CO | LU | AM | AC | SL | VE | ST | WB | CN | WM | Backlog |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| 20 | Search by time / camera / event type | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ◐ | ✓ | ✓ | ✓ | **✓** |  |
| 21 | Attribute search (person/vehicle, clothing or vehicle colour) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ◐ | ✗ | ✓ | ✗ | ◐ | **◐** | BL-15 |
| 22 | Natural-language search (English) | ✓ | ✓ | ◐ | ◐ | ✓ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✗ | ◐ | ✗ | ◐ | ✗ | ✓ | **✓** |  |
| 23 | Natural-language or voice search in Indian languages (Tamil) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✓** |  |
| 24 | Appearance search / re-identification across cameras | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | **✗** | BL-15 |
| 25 | Search by uploaded photo | ✓ | ◐ | ◐ | ✓ | ◐ | ◐ | ✓ | ✓ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | **✗** | BL-15 |
| 26 | Video synopsis / condensed overnight review | ◐ | ◐ | ✗ | ✗ | ✗ | ✓ | ◐ | ◐ | ◐ | ? | ? | ✗ | ✗ | ✗ | ✗ | ? | ✗ | ◐ | **✗** | BL-14 |
| 27 | Search by business record (bill no., LR, waybill) | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ? | ? | ✗ | **✓** |  |
| 28 | Case / incident file management | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ◐ | ◐ | ✓ | ✗ | ✓ | ✗ | ? | ✓ | ✗ | **✓** |  |
| 29 | Evidence export with hash + public authenticity check | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ◐ | ✗ | ? | ✗ | ✗ | **◐** | BL-08 |
| 30 | India court-ready electronic-evidence certificate (BSA 2023 s.63) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✗** | BL-08 |
| 31 | Secure external sharing of clips (expiring link) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✗ | ✓ | ◐ | ? | ? | ✓ | **✓** |  |
| 32 | AI-written incident report / clip summary | ✓ | ◐ | ◐ | ◐ | ✓ | ◐ | ✗ | ✗ | ✓ | ◐ | ◐ | ✓ | ✗ | ◐ | ✗ | ◐ | ◐ | ✓ | **◐** | BL-08 |

**D. Alerts and notifications**

| # | Feature | VK | RH | EEN | AV | GN | MS | HK | DH | SP | CO | LU | AM | AC | SL | VE | ST | WB | CN | WM | Backlog |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| 33 | Person/vehicle classification to filter raw motion | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | **✓** |  |
| 34 | Push alert with thumbnail | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | **✓** |  |
| 35 | WhatsApp as the primary alert channel | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ? | ✗ | **✓** |  |
| 36 | SMS / voice-call fallback | ◐ | ◐ | ? | ◐ | ◐ | ◐ | ✗ | ✗ | ✓ | ✓ | ? | ◐ | ◐ | ◐ | ✗ | ? | ? | ✗ | **✓** |  |
| 37 | Escalation chain with acknowledgement | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✗ | ? | ✓ | ✗ | **✓** |  |
| 38 | Arming schedules / business hours | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | **✓** |  |
| 39 | Snooze / mute a camera or alert type from the notification | ✓ | ✓ | ◐ | ◐ | ◐ | ◐ | ✗ | ◐ | ✓ | ✓ | ? | ✓ | ◐ | ◐ | ◐ | ? | ? | ✓ | **◐** | BL-04 |
| 40 | Arm/disarm and holiday/late-closing mode from chat | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | **✗** | BL-04 |
| 41 | Related alerts merged into one incident thread | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ✗ | ✗ | ✓ | ◐ | ◐ | ✓ | ◐ | ✗ | ✗ | ? | ? | ✓ | **◐** | BL-06 |
| 42 | Second-stage AI (VLM) or human verification before alerting | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ✓ | ✓ | ✓ | ✗ | ◐ | ? | ? | ✗ | **✓** |  |
| 43 | Plain-language descriptive alert text (GenAI caption) | ✓ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ◐ | ✗ | ✓ | **✓** |  |
| 44 | Feedback buttons on alerts feed model tuning | ◐ | ◐ | ? | ◐ | ◐ | ✗ | ✗ | ✗ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✓ | ? | ? | ◐ | **✓** |  |
| 45 | Per-camera learned suppression ('ignore this thing here') | ? | ? | ? | ◐ | ? | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ✓ | ✗ | ◐ | ? | ? | ◐ | **✗** | BL-05 |
| 46 | Custom alert rule written as a plain-language prompt | ✓ | ◐ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ◐ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | **✗** | BL-11 |
| 47 | Learns normal activity and flags unusual activity | ◐ | ◐ | ✗ | ✓ | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ✓ | ✓ | ✗ | ✗ | ✗ | ? | ✗ | ✓ | **✓** |  |
| 48 | Daily / periodic AI digest | ◐ | ◐ | ✗ | ✗ | ◐ | ✗ | ✗ | ✗ | ✓ | ◐ | ◐ | ◐ | ✗ | ✓ | ✗ | ✓ | ✓ | ✓ | **✓** |  |

**E. Security detections**

| # | Feature | VK | RH | EEN | AV | GN | MS | HK | DH | SP | CO | LU | AM | AC | SL | VE | ST | WB | CN | WM | Backlog |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| 49 | Intrusion / after-hours person | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✗ | ✓ | ◐ | ✓ | **✓** |  |
| 50 | Line crossing / tripwire | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✗ | ✓ | ◐ | ◐ | **✓** |  |
| 51 | Loitering | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✗ | ✓ | ◐ | ✗ | **✗** | BL-12 |
| 52 | Covered face / helmet / mask at entry | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | **✓** |  |
| 53 | Weapon detection | ◐ | ◐ | ✗ | ◐ | ◐ | ◐ | ◐ | ✗ | ◐ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ | ✗ | ✗ | **✗** | BL-45 |
| 54 | Fight / violence / aggression | ◐ | ◐ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ✗ | ◐ | ✓ | ✗ | ✗ | **✗** | BL-28 |
| 55 | Crowd / gathering | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ | ◐ | ✗ | **✓** |  |
| 56 | Tailgating / forced or held door (with access control) | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ? | ✗ | ✗ | **✗** | BL-41 |
| 57 | Object left behind / object removed | ◐ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ✓ | ✗ | ✗ | ✗ | ✓ | ✗ | ◐ | **✗** | BL-44 |
| 58 | Camera tamper (covered, blurred, moved) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ? | ✓ | ✓ | ✗ | **✓** |  |
| 59 | Fire / smoke (visual) | ◐ | ◐ | ◐ | ✗ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✗ | ✗ | ✓ | ◐ | ◐ | **✓** |  |
| 60 | Shoplifting / concealment gestures | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ✓ | ◐ | ✗ | ✗ | **◐** |  |
| 61 | Face recognition watch-list (non-staff) | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ◐ | **✗** | BL-38 |
| 62 | Number-plate recognition (ANPR/LPR) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | **✓** |  |
| 63 | Tuned for Indian plates (two-line, non-standard fonts, Tamil-script plates) | ? | ? | ◐ | ? | ? | ? | ◐ | ◐ | ? | ? | ? | ? | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | **✓** |  |
| 64 | Audio analytics (glass-break, scream, gunshot) | ✓ | ◐ | ✗ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ◐ | ? | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✓ | **✗** | BL-39 |
| 65 | Active deterrence: siren/strobe/recorded voice on detection | ✓ | ✓ | ◐ | ✓ | ◐ | ◐ | ✓ | ✓ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ? | ✗ | ✓ | **✗** | BL-13 |
| 66 | Live guard monitoring / talk-down service | ✓ | ✓ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ✓ | ◐ | ✗ | ✗ | ✗ | ✓ | **✗** | BL-42 |
| 67 | Panic / duress button linked to video | ✓ | ✓ | ✗ | ◐ | ✓ | ◐ | ✓ | ◐ | ◐ | ◐ | ? | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | **◐** | BL-10 |

**F. Retail and jewellery operations**

| # | Feature | VK | RH | EEN | AV | GN | MS | HK | DH | SP | CO | LU | AM | AC | SL | VE | ST | WB | CN | WM | Backlog |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| 68 | People counting / footfall | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✓ | ✗ | ✓ | ✓ | ✗ | **✓** |  |
| 69 | Footfall heatmap | ✓ | ✓ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✗ | ✗ | ◐ | ✗ | ✓ | ✓ | ✗ | **✗** | BL-19 |
| 70 | Dwell time per zone | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✗ | ✗ | ◐ | ✗ | ✓ | ✓ | ✗ | **✓** |  |
| 71 | Queue length / wait time | ✓ | ◐ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✗ | ✗ | ◐ | ✗ | ✓ | ✓ | ✗ | **✗** | BL-26 |
| 72 | Conversion (visits vs bills) | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✓ | ◐ | ✗ | **✓** |  |
| 73 | Age / gender demographics | ◐ | ✗ | ✗ | ✗ | ◐ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | **✗** |  |
| 74 | POS / billing exceptions linked to video (voids, discounts, returns) | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ◐ | ✗ | ✗ | ✓ | ✗ | ◐ | ◐ | ✗ | **◐** | BL-16 |
| 75 | Customer waiting unattended / time-to-greet | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ✗ | **◐** | BL-17 |
| 76 | Assisted-counter tray logic (tray out, alone with tray, tray count) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✓** |  |
| 77 | Safe / strongroom opening log | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ? | ✗ | ✗ | **✓** |  |
| 78 | Two-person rule at safe / strongroom | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✗** | BL-18 |
| 79 | Staff phone use at counter | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ✗ | **✓** |  |
| 80 | SOP / opening-closing checklist checks by camera | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ◐ | ◐ | ✗ | ✗ | ◐ | ✗ | ◐ | ✓ | ✗ | **✗** | BL-07 |
| 81 | Shutter / main door left open or opened in armed hours | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ? | ◐ | ◐ | **✗** | BL-07 |
| 82 | Staff attendance by face (consented) | ◐ | ✗ | ✗ | ✗ | ◐ | ◐ | ✓ | ✓ | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ◐ | ✗ | **✓** |  |

**G. Logistics, warehouse and safety**

| # | Feature | VK | RH | EEN | AV | GN | MS | HK | DH | SP | CO | LU | AM | AC | SL | VE | ST | WB | CN | WM | Backlog |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| 83 | Dock occupied / idle | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✓ | ✗ | ✗ | **✓** |  |
| 84 | Truck turnaround / detention joined to plate | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | **✓** |  |
| 85 | Carton / bag counting at truck door | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | **✓** |  |
| 86 | PPE (helmet, vest) | ◐ | ✓ | ◐ | ◐ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✗ | ✗ | ✓ | ✓ | ✗ | **✓** |  |
| 87 | Forklift / vehicle–pedestrian proximity | ✗ | ◐ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ✓ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | **✓** |  |
| 88 | Idle labour / vehicle absent / zone empty | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ✗ | **✓** |  |
| 89 | Smoking detection | ✗ | ◐ | ✗ | ✗ | ◐ | ◐ | ✓ | ◐ | ✓ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ | **✗** | BL-27 |
| 90 | Fall / slip / man-down | ◐ | ◐ | ✗ | ◐ | ◐ | ◐ | ✓ | ◐ | ✓ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ | **✗** | BL-28 |
| 91 | Gate photo set + damage / seal capture per truck | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✗** | BL-23 |
| 92 | Proactive load/unload proof video per shipment (LR/invoice) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **◐** | BL-24 |
| 93 | Packing-station video per order (scanner-triggered) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✗** | BL-25 |
| 94 | Headcount per zone / shift (contract labour) | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ◐ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ✗ | **✗** | BL-29 |
| 95 | Night watchman presence / sleeping / patrol check | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✗** | BL-22 |
| 96 | Dock door open with no truck | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | **✗** | BL-30 |
| 97 | Weighbridge ticket ↔ plate match | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | **✗** | BL-31 |

**H. Platform, health, privacy and channel**

| # | Feature | VK | RH | EEN | AV | GN | MS | HK | DH | SP | CO | LU | AM | AC | SL | VE | ST | WB | CN | WM | Backlog |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|---|
| 98 | Camera / stream / site offline alert | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ? | ✓ | ✓ | ✓ | **✓** |  |
| 99 | Recorder HDD / recording-gap / clock-drift monitoring | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ◐ | ✗ | ✓ | ? | ? | ? | ✗ | **✗** | BL-02 |
| 100 | Image-quality health (dirty lens, IR failure, cobwebs, low light) | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ✗ | ◐ | ? | ? | ? | ✗ | **◐** | BL-20 |
| 101 | Multi-site / chain dashboard | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ✓ | ◐ | **✓** |  |
| 102 | Branch league table (alerts, compliance, response time) | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ✗ | ✓ | ✗ | ◐ | ✓ | ✗ | **✗** | BL-33 |
| 103 | Custom roles / permissions | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ? | ✓ | ✓ | ◐ | **✓** |  |
| 104 | SSO (SAML / Google / Microsoft) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✗ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ? | ? | ? | ✗ | **◐** | BL-46 |
| 105 | Audit log | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ? | ? | ? | ✗ | **✓** |  |
| 106 | Open API / webhooks | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ◐ | ◐ | ✓ | ? | ? | ◐ | ◐ | **✓** |  |
| 107 | Access-control integration | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ✓ | ✗ | ✗ | ✗ | ◐ | ✗ | ✗ | **✗** | BL-41 |
| 108 | Alarm panel / intrusion sensor integration | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ✓ | ◐ | ◐ | ✗ | ✗ | ✗ | ✓ | **✗** | BL-41 |
| 109 | Privacy masking zones | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ? | ✗ | ◐ | ? | ? | ? | ✓ | **✗** | BL-09 |
| 110 | Face blur / redaction on exported evidence | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ◐ | ◐ | ? | ✗ | ◐ | ? | ? | ? | ✗ | **✗** | BL-09 |
| 111 | Retention enforcement + legal hold | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ✓ | ✓ | ◐ | ◐ | ✓ | ? | ? | ? | ◐ | **✓** |  |
| 112 | Privacy request intake for people on camera (QR / chat) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **◐** | BL-09 |
| 113 | Data hosted in India | ? | ? | ◐ | ? | ◐ | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | ✗ | **✓** |  |
| 114 | Dealer / installer partner portal | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ◐ | ✓ | ✓ | ◐ | ◐ | ◐ | ✗ | **✓** |  |
| 115 | Technician / installer app | ◐ | ◐ | ◐ | ◐ | ◐ | ◐ | ✓ | ✓ | ◐ | ◐ | ◐ | ✗ | ✗ | ◐ | ◐ | ? | ? | ✗ | **✓** |  |
| 116 | Camera placement / view-quality scorer for installers | ◐ | ✗ | ✗ | ◐ | ✗ | ✗ | ◐ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ? | ? | ✗ | **◐** | BL-36 |
| 117 | UI and alerts in Tamil | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✓** |  |
| 118 | INR billing, UPI AutoPay, GST invoice | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✓ | ✓ | ◐ | **✓** |  |
| 119 | Conversational AI assistant over chat | ◐ | ◐ | ✗ | ◐ | ◐ | ◐ | ✗ | ✗ | ✓ | ◐ | ◐ | ✗ | ✗ | ✗ | ✗ | ◐ | ✗ | ✓ | **✓** |  |
| 120 | API for third-party AI agents (MCP / read-only AI integration) | ◐ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ | **✓** |  |
| 121 | ROI / value dashboard and insurer compliance report | ◐ | ◐ | ✗ | ✗ | ◐ | ✗ | ✗ | ✗ | ◐ | ◐ | ◐ | ◐ | ✗ | ✓ | ✗ | ◐ | ✓ | ✗ | **✗** | BL-32 |

**What the matrix shows**
1. **WatchMAN is the only column with ✓ for Tamil, WhatsApp-first, analog DVR, India price and assisted-counter tray
   logic together.** No competitor has more than two of those five.
2. **WatchMAN's ✗ cells cluster in three areas:** (a) *evidence resilience* (recorder theft, recorder health, court
   certificate); (b) *alert ergonomics* (snooze, grouping, learned suppression, inline clip); (c) *standard detections
   every competitor ships* (loitering, heatmap, queue, smoking, falls, object left/removed, active deterrence).
   (a) and (b) are cheap and decide retention. (c) is table stakes in demos.
3. Enterprise cloud VMSs (VK, RH, EEN, AV, GN, MS) are nearly all ✓ on platform features (SSO, API, masking, case
   management), but ✗ on India fit. AI-overlay players (SP, CO, LU, AM, AC) win on genAI search and prompt rules. Vertical
   players (SL, VE, WB, ST) win by doing one workflow well, which is WatchMAN's model.

---

## 2. Table stakes vs differentiators

### 2.1 Table stakes: buyers expect these in the first demo

| Feature | Evidence that it is expected | WatchMAN status |
|---|---|---|
| Person/vehicle classification instead of raw motion | Hikvision AcuSense claims it filters out more than 90% of false alarms (https://www.hikvision.com/content/dam/hikvision/usa/marketing/materials/brochures/36-acusense-brochure.pdf). Even ₹999/yr Airtel Xsafe has AI person detection (https://www.airtel.in/press-release/09-2022/airtel-launches-xsafe-an-advanced-home-surveillance-solution) | ✓ |
| Mobile live view + playback from the alert | Playback from a notification is the top Hik-Connect complaint when it fails (https://apps.apple.com/gb/app/hik-connect/id1087803190) | ✓ (PLAN) + inline clip BL-03 |
| Snooze / per-camera notification control | Hik-Connect users ask for it (same source). Ring, Verkada and Spot AI have it | ✗ → BL-04 |
| Plain-English search | Verkada, Rhombus, Genetec (Standard plan includes NL search: https://www.genetec.com/press-center/press-releases/2025/09/genetec-delivers-faster-smarter-investigations-in-security-center-saas), Coram, Spot AI, Google "Ask Home" (https://support.google.com/googlehome/answer/15542305) | ✓ v1.5 |
| GenAI descriptive alerts and daily brief | Ring Video Descriptions (https://www.aboutamazon.com/news/devices/ring-video-descriptions-gen-ai), Google Home Brief (https://support.google.com/googlehome/answer/15542305) | ✓ |
| ANPR, people counting, heatmap, queue, loitering, tamper, PPE | Bundled "free" in HikCentral/DSS (https://www.hikvision.com/content/dam/hikvision/au/marketing-portal/retail/brochure/Retail-brochure.pdf) and in every cloud VMS | ANPR/counting/tamper/PPE ✓. Heatmap, queue, loitering ✗ → BL-19/26/12 |
| Case files + secure share + audit | Verkada incident management + external links + audit (https://docs.verkada.com/docs/traditional-vs-aI-powered-investigations.pdf) | ✓ |
| Privacy masking / blur | Every VMS. Verkada archive face blur (https://www.verkada.com/blog/face-blur-surveillance-footage/) | ✗ → BL-09 |
| Health / offline alerts | Universal. Milestone added Remote Manager in 2025 (https://www.milestonesys.com/press-releases/press-release-r3-2025/) | stream offline ✓. Recorder/HDD ✗ → BL-02 |
| Multi-site, roles, API | Universal | ✓ |

### 2.2 Differentiators: where vendors actually compete

| Differentiator | Who leads | Evidence | WatchMAN |
|---|---|---|---|
| **Custom rules by prompt** ("AI agents") | Coram, Lumana, Verkada, Spot AI | Coram: "create new ones instantly using natural language" (https://www.g2.com/products/coram-ai). Lumana NL alerts + API/GPIO actions (https://lumana.ai/products/platform-overview) | ✗ → BL-11 |
| **Verified alerts** (AI second pass or human) | Ambient (PACS alarm auto-clearing, claims -95%), Actuate (Genesis: 96k→37k alerts/day), Deep Sentinel (guards ≤ 30 s) | https://www.sdmmag.com/articles/105457-ambientai-expands-ambient-access-intelligence-with-new-agentic-capabilities, https://www.milestonesys.com/customer-stories/public-safety-or-ai-analytics/, https://deepsentinel.com/business/jewelry-store | ✓ VLM verify. This is WatchMAN's main quality lever |
| **Active deterrence / talk-down** | Hikvision/Dahua cameras, Verkada (AI deterrence beta, Feb 2026), Cloudastructure guards | https://www.dahuasecurity.com/products/keytechnologies/922/72, https://www.verkada.com/updates/february-2026-product-updates/, https://www.cloudastructure.com/products/remote-guarding | ✗ → BL-13 |
| **Business-record join** (POS/ERP exceptions) | Solink (POS exceptions), UniCapture (order ID to video) | https://solink.com/resources/exception-based-reporting/, https://unicommerce.com/blog/video-claims-management-solution-ecommerce/ | ◐ (walk-outs, LR search) → BL-16/24/25 |
| **Appearance search / re-ID** | Avigilon, Verkada, Eagle Eye (Re-ID enterprise) | https://www.motorolasolutions.com/en_xl/video-security-access-control/video-analysis-artificial-intelligence.html | ✗ → BL-15 |
| **Unusual-activity learning** | Avigilon UMD (no rules needed), Ring Unusual Event Alerts (CES 2026) | https://ipvm.com/reports/avigilon-search-umd, https://www.techradar.com/tech-events/your-ring-doorbell-and-cameras-are-getting-a-huge-upgrade-with-ai-powered-warnings-when-something-looks-unusual | ✓ (ai-brain anomaly highlights) |
| **Shrink gestures** | Veesion (10+ theft gestures, no face recognition, short mobile video alert) | https://veesion.io/en/our-solution/ | ◐ item-swap research (v2) |
| **SOP / checklist compliance** | Wobot (AI checklists, tickets), Spot AI SOP agents | https://wobot.ai/blog/7-ways-to-improve-customer-experience-in-restaurants-using-artificial-intelligence, https://www.g2.com/products/wobot-intelligence/discuss | ✗ → BL-07 |
| **Open/agent APIs** | Verkada read-only NL integration for third-party AI (VerkadaOne 2026) | https://www.securityinfowatch.com/video-surveillance/news/55406017/verkada-verkada-broadens-security-platform-with-fleet-audio-and-ai-capabilities | ✓ (MCP server) |
| **India fit** (Tamil, WhatsApp, analog DVR, ₹ pricing, dealer channel) | Nobody fully. Partial: Quantum Sharq (TN; WhatsApp + analog DVR), Agrex (WhatsApp alerts), Staqu (WhatsApp reports) | https://www.electronicsforu.com/news/existing-cctv-networks-got-an-ai-upgrade, https://www.agrexai.com/ai-video-analytics-for-jewelry-stores/, https://analyticsindiamag.com/ai-news-updates/staqu-unveils-jarvis-gpt-a-powerful-genai-model-for-retail-analytics/ | ✓ core positioning |

**Most used features, by evidence (not survey data, [K-verify] ranking).** Reviews talk mostly about: (1) mobile alert
→ clip playback, (2) live view on phone, (3) search/scrub to find an incident, (4) person-detection alerts at night, (5)
sharing a clip with police or the boss. Analytics dashboards (heatmaps, demographics) feature in sales decks but rarely in
reviews. G2's top-rated Rhombus/Spot AI features are ease of use, alerts and remote access (https://www.g2.com/compare/rhombus-systems-vs-spot-ai).

---

## 3. What competitors miss and what users complain about

### 3.1 Complaint themes (with evidence)

| # | Complaint | Evidence | Who suffers most | WatchMAN answer |
|---|---|---|---|---|
| 1 | **False alarms / alert noise.** Spiders, moths, rain, headlights, shadows | TP-Link camera labelled moths and spiders as people (https://community.tp-link.com/en/home/forum/topic/841270). Wyze user: 8 months of feedback, "no improvements" (https://forums.wyze.com/t/spider-webs-are-wyze-ai-s-biggest-enemy/238798). Headlights and shadows (https://www.uniview.com/News/Blog/202606/1108293_169683_0.htm). Police alarm calls are about 98% false (https://securitytoday.com/articles/2014/07/01/making-the-case.aspx) | All. Consumer and DVR built-in AI worst | VLM verify ✓ + BL-05 learned suppression + BL-06 grouping + BL-20 cobweb/lens health |
| 2 | **Can't play the clip from the alert / slow playback** | Hik-Connect: "can never playback the videos"; app loads the day from midnight (https://apps.apple.com/gb/app/hik-connect/id1087803190). Wyze: "Finally loads and the person is gone" | DVR-app users (most Indian shops) | BL-03 inline WhatsApp video |
| 3 | **Subscription lock-in / cameras bricked when licence lapses** | IPVM: Verkada cameras lock out when licence lapses (https://ipvm.com/reports/13347). G2: "if you do not pay … cameras basically just don't work". Rhombus: "no free operation mode" (https://getsafeandsound.com/blog/rhombus-pricing/). Verkada list-price rise in June 2026 (https://checkthat.ai/brands/verkada/reviews) | Cloud-camera buyers | WatchMAN never touches DVR recording; cancelling keeps the CCTV working. **Use this in marketing** |
| 4 | **Price per camera** | Verkada licence ~$219–249/camera/yr; Rhombus licence $149+/camera (https://rhombus.com/pricing). G2 cons for Rhombus: "expensive" in 11–15 reviews (https://www.g2.com/compare/coram-ai-vs-rhombus-systems-vs-spot-ai) | SMBs | India price ✓ |
| 5 | **Paywalled basics** (consumer) | Wyze: can't rewatch events without Cam Plus. Arlo pushes subscriptions (https://uk.trustpilot.com/review/my.arlo.com). Nest glass-break needs the $10/mo plan | Consumers / micro-SMB | Keep alert + clip in every plan; sell analytics packs |
| 6 | **App instability / remote view breaks** (mobile data vs Wi-Fi, updates, ads) | XMEye reviews: works only on Wi-Fi, "device offline" after update, forced ads (https://apps.apple.com/au/app/xmeye/id884006786). Hik-Connect crashes after updates | Indian DVR users | WhatsApp needs no app; BL-21 bandwidth modes |
| 7 | **Camera freezes / lag in cloud UIs** | Coram G2 cons: Camera Issues (13), Lagging Performance (9) (https://www.g2.com/compare/coram-ai-vs-spot-ai) | AI-overlay platforms | Stream-gateway SLOs; health screens |
| 8 | **Short retention** | Coram reviewers wish they could go back further than a few weeks (https://g2.com/products/coram-ai/reviews?page=3). UniCapture case: footage not available long enough | Cloud-recording users | Retention tiers ✓ + BL-01 escrow of what matters |
| 9 | **Evidence lost when the recorder is stolen or broken** | Repeated in Indian jewellery heists (Mumbai, Delhi, Pune, Mathura, Bengaluru: see BL-01) | DVR-based shops (all of WatchMAN's market) | BL-01, BL-02 |
| 10 | **Weak support / no phone support** | Spot AI: "no direct telephone support" (https://www.g2.com/compare/rhombus-systems-vs-spot-ai). Hikvision Trustpilot 1.5/5 across 349 reviews, mostly about support (https://ca.trustpilot.com/review/hikvision.com) | All | Dealer + technician app + WhatsApp support |
| 11 | **Privacy / regulation limits** | Ring AI features "not available in Illinois" (https://ring.com/au/en/support/articles/97l0i/Ring-Video-Descriptions-Beta). Genetec blocks "suggestive queries" such as "search for a thief" (https://itbrief.com.au/story/genetec-adds-case-investigation-tools-to-security-centre-saas) | Anyone doing face/biometrics | DPDP-first: consented staff face only; BL-09 kit; BL-38 gated |
| 12 | **Setup complexity / learning curve** | Lumana reviewers note a learning curve for workflows ([K-verify] G2 snippet). Camio needs H.264 RTSP only | AI-overlay platforms | Onboarding wizard ✓; BL-36 placement scorer |
| 13 | **Hardware lock-in to the vendor's cameras or boxes** | Verkada/Rhombus require their cameras or a Relay; Spot AI, Lumana and Veesion need an on-site appliance (https://www.spot.ai/pricing-information, https://www.lumana.ai/products/cloud, https://techcentral.co.za/ai-helping-nab-shoplifters-south-africa/246390/feed) | All BYO-camera buyers | WatchMAN: existing DVR, central processing; at most a small WireGuard router |

### 3.2 Structural gaps WatchMAN can own (Indian jewellery and logistics SMBs)

1. **"Evidence that survives the robbery."** Indian thieves take the DVR. Cloud-camera vendors solve this only by
   replacing every camera. WatchMAN can escrow just what matters, off-site, on the existing DVR (BL-01), and warn when
   the DVR stops recording or its clock is wrong (BL-02). Then it can produce a pack the police, court and insurer
   accept (BL-08). **No competitor in India does all three.**
2. **Assisted-counter loss prevention.** Every shrink product (Veesion, Everseen, Solink) assumes self-service shelves
   or tills. WatchMAN's tray rules plus BL-16 billing exceptions, BL-17 time-to-greet and BL-18 two-person safe rule
   form a **jewellery counter control system** that none of them have.
3. **WhatsApp as the full control surface, not just a notification pipe.** Competitors make you install an app. WatchMAN
   can let owners ack, snooze, arm/disarm, set holiday mode, trigger the siren, get the clip and ask questions in Tamil,
   all inside WhatsApp (BL-03, BL-04, BL-06, BL-13).
4. **No lock-in, no rip-and-replace.** Users hate cameras that brick when the licence lapses. WatchMAN never takes over
   recording. Say "Cancel any time, your CCTV keeps recording" on the pricing page.
5. **Business-record reconciliation for logistics.** Dock video tied to LR/e-way bill/weighbridge/seal and sent to the
   client before they complain (BL-23, BL-24, BL-25, BL-31). Yard players (Terminal) need their own cameras and US
   enterprise budgets. UniCapture has no AI and covers only packing.
6. **India-specific operations:** night watchman checks (BL-22), shutter-based arming (BL-07), festival/holiday modes
   (BL-04), power and internet-cut awareness (already planned), low-uplink modes (BL-21), installer quality scoring
   (BL-36), and Tamil voice everywhere.
7. **DPDP-ready by design** (BL-09): masking before inference, signage generator and QR request intake. The deadline is
   about May 2027 (https://www.khaitanco.com/sites/default/files/2025-11/ERGO%20-%20Digital%20Personal%20%20Data%20Protection%20Rules%20-%2015%20November%202025.pdf).
   Global vendors don't localise this, and Indian vendors push face analytics.

---

## 4. What users want (top requests, ranked by how often they recur in the evidence)

1. **Fewer, truer alerts.** A real event or nothing, and one message per incident (complaints #1, Ring Single Event
   Alert, Ambient/Actuate pitch). → VLM verify, BL-05, BL-06
2. **Instant clip on the phone, no app wrestling** (Hik-Connect, Wyze, XMEye reviews). → BL-03
3. **Control over notifications:** per camera, per time, snooze (Hik-Connect reviews). → BL-04
4. **Search like Google, by voice, in my language** (Verkada voice search in Command, Feb 2026; Nest Ask Home; Rhombus AI
   Search). → planned NL search, BL-15
5. **Make my own rule without calling the installer** (Coram/Lumana/Verkada NL alerts). → BL-11
6. **Something that *stops* the intruder, not just records** (deterrence cameras, talk-down guards). → BL-13, BL-10
7. **Proof that holds up** with police, insurer or a client dispute (Verkada Verify, UniCapture claims). → BL-08, BL-24
8. **No subscription trap / my cameras keep working** (Verkada and Rhombus lock-out complaints). → positioning
9. **A morning summary instead of watching footage** (Nest Home Brief, BriefCam synopsis). → planned daily summary, BL-14
10. **Tell me when my CCTV itself is broken** (Indian cases with dead cameras; Quantum Sharq health demand). → BL-02, BL-20

**India-specific needs (collected from research/02–04 plus this study):** analog/HD DVRs (XMEye, Hik, Dahua, CP Plus) as
the installed base; 2–10 Mbps uplinks, often 4G, sometimes capped; power cuts (UPS recommended in docs/06-hardware-bom.md);
WhatsApp-first owners and staff; Tamil plus Tanglish voice notes; price anchors from ₹999/yr Airtel Xsafe
(https://www.dnaindia.com/business/report-airtel-launches-advanced-home-surveillance-in-india-at-subscription-of-rs-999-per-year-2988603/amp)
and ₹250–650/camera/yr AMC; the dealer/installer channel (they are the "support" users rate); GST invoices and UPI AutoPay;
DPDP Act notices, retention and grievance handling; police and insurer evidence formats; festival-season hours and
holiday closures; night watchmen.

---

## 5. Prioritised BUILD BACKLOG (items not already in PLAN.md / product spec)

Already planned, so **not** repeated here: all rule packs in `07-product-spec-mvp.md`, VLM verification, shadow mode,
escalation, quiet hours/digest, daily/weekly reports, anomaly highlights, NL/Tamil search, evidence pack (PDF + clips +
hash), live wall, timeline player, zone editor, floor-plan map, case files, clip library, connection diagnostics, ERP
CSV connectors, API keys/webhooks, roles/permission matrix, staff consent and face enrolment, billing/invoices/UPI,
retention tiers, privacy requests, legal holds, audit log, dealer/technician portals, SMS/voice fallback in the notifier,
the WhatsApp assistant with voice notes, the MCP server, and the emergency controls (panic button / WhatsApp "SOS"/"உதவி" with call chain and 2-min clips, lockdown, mute, force-escalate: docs/enterprise/failure-modes.md). Several backlog items **extend** one of these; the item says so.

Sizes: **S** ≤ 1 dev-week · **M** 2–4 dev-weeks · **L** 1–2 dev-months · **XL** > 2 dev-months (rough, one experienced dev).
Priority: **P0** = before or with the 90-day pilot gate (retention/trust-critical, cheap) · **P1** = months 4–9 ·
**P2** = later, research, or blocked on legal/hardware.

### 5.1 Summary (44 items)

| ID | Feature | Priority | Size | Vertical | Components | HW | Legal |
|---|---|---|---|---|---|---|---|
| BL-01 | Evidence escrow when the DVR is stolen | P0 | M | both | stream-gateway, gateway, notifier, web screen | — | — |
| BL-02 | Recorder health: HDD, recording gaps and clock drift | P0 | M | both | stream-gateway, vision-worker rule pack, gateway, notifier, web screen, mobile | — | — |
| BL-03 | Video clip inside the WhatsApp message | P0 | S | both | notifier, stream-gateway | — | — |
| BL-04 | Snooze, arm/disarm and holiday mode from WhatsApp | P0 | S | both | notifier, ai-brain, gateway, mobile | — | — |
| BL-05 | Learned suppression: 'not a threat here' | P0 | M | both | vision-worker rule pack, gateway, web screen, ai-brain | — | — |
| BL-06 | Group related alerts into one incident thread | P0 | M | both | notifier, gateway, web screen | — | — |
| BL-07 | Shutter state and closing/opening checklist | P0 | M | jewellery | vision-worker rule pack, ai-brain, notifier, web screen | — | — |
| BL-08 | Police and insurer evidence pack with court certificate | P0 | M | both | gateway, web screen, ai-brain, stream-gateway | — | ⚠ yes |
| BL-09 | DPDP privacy kit: masking, signage, request intake | P0 | M | both | vision-worker rule pack, stream-gateway, web screen, gateway, notifier | — | ⚠ yes |
| BL-10 | Robbery mode v2: silent hardware panic, police contact, drills | P1 | M | both | stream-gateway, gateway, notifier, mobile | ⚠ yes | — |
| BL-11 | Custom rules by plain-language prompt | P1 | L | both | ai-brain, vision-worker rule pack, web screen, gateway | — | — |
| BL-12 | Loitering and recce detection outside the shop | P1 | S | both | vision-worker rule pack, notifier | — | — |
| BL-13 | Active deterrence and talk-down | P1 | M | both | stream-gateway, notifier, gateway, mobile, web screen | ⚠ yes | — |
| BL-14 | Overnight synopsis reel | P1 | M | both | stream-gateway, ai-brain, notifier | — | — |
| BL-15 | Appearance search across cameras (no face ID) | P1 | L | both | vision-worker rule pack, ai-brain, web screen, mobile | — | ⚠ yes |
| BL-16 | Billing exception video report | P1 | M | jewellery | gateway, web screen, ai-brain, notifier | — | — |
| BL-17 | Customer waiting unattended / time-to-greet | P1 | S | jewellery | vision-worker rule pack, web screen | — | — |
| BL-18 | Two-person rule at safe/strongroom | P1 | S | jewellery | vision-worker rule pack | — | — |
| BL-19 | Footfall heatmap and counter popularity | P1 | M | jewellery | vision-worker rule pack, web screen | — | — |
| BL-20 | Image-quality health (lens, IR, cobweb, low light) | P1 | S | both | vision-worker rule pack, web screen, mobile, notifier | — | — |
| BL-21 | Bandwidth meter and budget mode | P1 | M | both | stream-gateway, web screen, gateway, notifier | — | — |
| BL-22 | Night watchman presence, sleeping and patrol check | P1 | M | both | vision-worker rule pack, notifier, web screen | — | ⚠ yes |
| BL-23 | Gate photo set and damage/seal capture per truck | P1 | M | logistics | vision-worker rule pack, stream-gateway, web screen | — | — |
| BL-24 | Proactive load/unload proof per shipment | P1 | M | logistics | gateway, stream-gateway, notifier, web screen | — | — |
| BL-25 | Packing-station video per order | P1 | M | logistics | gateway, stream-gateway, web screen | ⚠ yes | — |
| BL-26 | Truck queue at gate / billing queue | P1 | S | logistics | vision-worker rule pack, web screen | — | — |
| BL-27 | Smoking detection in godown/warehouse | P1 | M | logistics | vision-worker rule pack, ai-brain | — | — |
| BL-28 | Fall / man-down and fight detection | P1 | M | both | vision-worker rule pack, ai-brain | — | — |
| BL-29 | Headcount per zone and shift | P1 | S | logistics | vision-worker rule pack, web screen | — | — |
| BL-30 | Dock door open without a truck | P1 | S | logistics | vision-worker rule pack | — | — |
| BL-31 | Weighbridge ↔ plate reconciliation | P1 | M | logistics | gateway, vision-worker rule pack, web screen | — | — |
| BL-32 | ROI dashboard and monthly insurer certificate | P1 | S | both | ai-brain, web screen, gateway | — | — |
| BL-33 | Branch league table for chains | P1 | S | both | web screen, gateway | — | — |
| BL-35 | Time-boxed live share link | P1 | S | both | gateway, stream-gateway, mobile, web screen | — | — |
| BL-36 | Camera placement scorer for installers | P1 | M | both | mobile, ai-brain, vision-worker rule pack | — | — |
| BL-38 | Opt-in face watch-list (banned / repeat offenders) | P2 | L | both | vision-worker rule pack, web screen, gateway | — | ⚠ yes |
| BL-39 | Audio event detection (no speech recording) | P2 | M | both | stream-gateway, vision-worker rule pack | ⚠ yes | ⚠ yes |
| BL-40 | Optional edge box for poor-connectivity sites | P2 | XL | both | stream-gateway, vision-worker rule pack | ⚠ yes | — |
| BL-41 | Access-control, biometric attendance and alarm-panel integration | P2 | M | both | gateway, vision-worker rule pack, web screen | — | — |
| BL-42 | Monitoring-centre operator console (Night Watch tier) | P2 | L | both | web screen, notifier, gateway, stream-gateway | — | ⚠ yes |
| BL-43 | Association crime-alert network (no faces) | P2 | M | jewellery | gateway, notifier, web screen | — | ⚠ yes |
| BL-44 | Object left / removed | P2 | M | both | vision-worker rule pack | — | — |
| BL-45 | Weapon detection (knife/sickle/gun) research | P2 | L | jewellery | vision-worker rule pack, ai-brain | — | — |
| BL-46 | SSO for chains and 3PLs | P2 | S | both | gateway, web screen | — | — |

### 5.2 Item details

### P0

#### BL-01 — Evidence escrow when the DVR is stolen  (P0, size M, both)
- **User story:** As a jeweller, I want key footage copied off-site the moment something happens after hours, so robbers who take the DVR cannot destroy the evidence.
- **Why (evidence):** In Indian jewellery burglaries the thieves often take the DVR: Mumbai Kalachowki 2021, Delhi Pandav Nagar 2018, Pune Manik Jewellers, Mathura (https://www.pressreader.com/india/hindustan-times-st-mumbai/20210218/281754157029945, https://www.freepressjournal.in/pune/massive-heist-at-manik-jewellers-in-pune-60-kg-silver-ornaments-5-lakh-cash-stolen). Cloud VMS vendors (Verkada, Rhombus, Eagle Eye) get this for free from cloud recording. WatchMAN pulls clips from the DVR on demand, so a stolen DVR means no clip.
- **Touches:** stream-gateway, gateway, notifier, web screen
- **Acceptance criteria:**
  - On any critical alert (intrusion, safe opening outside hours, tamper, fire), a clip from 30 s before to 60 s after is pulled and stored in WatchMAN storage within 90 s, without needing the DVR again
  - While the site is armed, a keyframe from each armed camera is kept off-site every 10 s on a 72 h rolling buffer (configurable; it counts toward the retention tier)
  - If the DVR or stream drops while armed, a critical 'Recorder offline during armed hours – possible removal' alert goes out with the last 60 s of escrowed frames attached
  - Escrowed objects are write-once (object lock) and listed in the incident case file with their SHA-256 hash
  - Monthly bandwidth cost is shown per site; escrow can be limited to chosen cameras
- **Notes:** Extends what exists today: the panic button already pulls 2-min clips from all cameras (docs/enterprise/failure-modes.md). This item makes escrow automatic for every critical alert and armed period, adds the keyframe trail and the recorder-removed alert. Uses the existing clip pipeline plus object-lock storage.

#### BL-02 — Recorder health: HDD, recording gaps and clock drift  (P0, size M, both)
- **User story:** As an owner, I want to know at once if my DVR stops recording, its hard disk fails or its clock is wrong, so I don't find out only after a theft.
- **Why (evidence):** Investigators often find the shop's own cameras were not working (Bengaluru Havanur case: https://www.tribuneindia.com/news/india/70-kg-silver-heist-at-jewellery-shop-in-bengaluru/). Quantum Sharq (TN) says health/tamper/power alerts are 'highly sought after' by jewellers (https://www.electronicsforyou.biz/startups/our-system-converts-existing-cctv-cameras-into-recognition-systems-without-additional-hardware-m-saravanan-quantum-sharqs/). An XMEye app reviewer in India saw a DVR clock 30 min off (https://apps.apple.com/in/app/xmeye/id884006786). Milestone added XProtect Remote Manager for health (https://www.milestonesys.com/press-releases/press-release-r3-2025/). Today WatchMAN only has a manual checklist (docs/runbooks/dvr-hardening-checklist.md).
- **Touches:** stream-gateway, vision-worker rule pack, gateway, notifier, web screen, mobile
- **Acceptance criteria:**
  - Polls Hikvision ISAPI, Dahua CGI, XM/ONVIF where available: HDD status, free space, recording on/off per channel; falls back to 'stream alive' only
  - Raises platform.health.recording_stopped, hdd_error and clock_drift (> 120 s from NTP) alerts with the fix steps in Tamil/English
  - Daily recording-coverage % per channel is shown on the site health screen and in the weekly report
  - Health issues open a technician ticket for the linked dealer automatically
  - Unit tests use recorded API fixtures for at least 3 DVR brand families

#### BL-03 — Video clip inside the WhatsApp message  (P0, size S, both)
- **User story:** As a busy shop owner, I want the alert video to play inside WhatsApp, so I don't have to open an app, log in and wait for it to load.
- **Why (evidence):** Hik-Connect reviewers say they 'can never playback the videos' from notifications and that the app loads the whole day instead of the clip (https://apps.apple.com/gb/app/hik-connect/id1087803190). Wyze users say that by the time the event loads 'the person is gone' (https://forums.wyze.com/t/sick-and-tired-about-being-nickel-and-dimed/335312.md). Veesion's selling point is a short mobile video alert (https://veesion.io/en/our-solution/). The current spec sends an expiring link.
- **Touches:** notifier, stream-gateway
- **Acceptance criteria:**
  - Critical and high alerts carry an H.264 MP4 (10–20 s, ≤ 720p, under WhatsApp's media size limit [K-verify current limit]) as a native video message, with the clip link as fallback
  - If the clip isn't ready within the 30 s alert SLA, the thumbnail alert is sent first and the video follows in the same thread
  - Clip burns in site, camera, IST timestamp and alert ref
  - Delivery and play metrics are recorded per tenant

#### BL-04 — Snooze, arm/disarm and holiday mode from WhatsApp  (P0, size S, both)
- **User story:** As an owner, I want to reply 'snooze cam 3 for 1 hour', 'shop open till 10 pm today' or 'closed for Deepavali' on WhatsApp, so alerts follow my real schedule without opening the web panel.
- **Why (evidence):** Hik-Connect users complain they can't set notifications per camera (https://apps.apple.com/gb/app/hik-connect/id1087803190). Ring, Verkada and Spot AI all offer snooze. Indian shops change hours for festivals, weddings and late closing. This is the main way an owner keeps alerts from turning into noise.
- **Touches:** notifier, ai-brain, gateway, mobile
- **Acceptance criteria:**
  - Every alert has quick-reply buttons: Snooze this camera 30 min / 2 h; Snooze this rule today
  - The assistant understands Tamil/English/Tanglish commands for arm, disarm, extend hours and holiday dates; it confirms before changing anything and writes an audit entry
  - Snoozes expire automatically and are listed on the camera screen with who set them
  - Critical rules (fire, safe outside hours, tamper while armed) cannot be snoozed by Viewer roles
- **Notes:** Extends the existing emergency 'Mute alerts' / 'Lockdown' controls (docs/enterprise/failure-modes.md), which are admin actions, not one-tap replies on each alert. Holiday/late-closing schedule edits by chat are new.

#### BL-05 — Learned suppression: 'not a threat here'  (P0, size M, both)
- **User story:** As an owner, when I press ❌ False on an alert, I want WatchMAN to stop alerting on that same thing (mannequin, poster, reflection, swaying cloth, cobweb) at that spot, so the same false alarm never comes back.
- **Why (evidence):** False alarms are the main complaint across products: spiders and moths read as people (https://community.tp-link.com/en/home/forum/topic/841270), headlights and shadows (https://www.uniview.com/News/Blog/202606/1108293_169683_0.htm), and a Wyze user who sent feedback for '8 months' with 'no improvements' (https://forums.wyze.com/t/spider-webs-are-wyze-ai-s-biggest-enemy/238798). Actuate sells 'configurable false positive reduction' (https://www.milestonesys.com/technology-partner-finder/actuate/real-time-ai-threat-detection). WatchMAN's target is ≤ 2 false alerts per camera per day.
- **Touches:** vision-worker rule pack, gateway, web screen, ai-brain
- **Acceptance criteria:**
  - A ❌ on an alert proposes a suppression (region + class + optional appearance embedding) shown on the snapshot; the owner or technician accepts it in one tap
  - Suppressions have expiry (default 30 days), can be undone, and are listed per camera
  - A matching future detection is dropped before VLM verification and counted in a 'suppressed' metric
  - Per-camera false-alert rate trend shows the effect; the shadow-mode tuner can bulk-apply suppressions
  - Safety rule classes (fire, smoke) can never be suppressed this way

#### BL-06 — Group related alerts into one incident thread  (P0, size M, both)
- **User story:** As an owner, I want one WhatsApp thread per incident that updates ('person now at counter 2') instead of 8 separate alerts from 8 cameras.
- **Why (evidence):** Ring's 'Single Event Alert' merges notifications (https://blog.ring.com/products-innovation/ring-and-alexa-smarter-protection-working-together/). Ambient.ai sends 'only real threats ... with context' (https://www.sdmmag.com/articles/105457-ambientai-expands-ambient-access-intelligence-with-new-agentic-capabilities). Genesis Security cut operator alerts from 96k to 37k a day (https://www.milestonesys.com/customer-stories/public-safety-or-ai-analytics/). Too many notifications is a common app complaint (Hik-Connect, Arlo).
- **Touches:** notifier, gateway, web screen
- **Acceptance criteria:**
  - Alerts at the same site within a configurable window (default 3 min) that share a track, zone or rule family join one incident
  - The first message is sent within the SLA; later ones are threaded replies with updated thumbnails, sent at most 1 per 60 s
  - One acknowledgement closes the escalation for the whole incident
  - The alert inbox shows incidents with expandable child alerts

#### BL-07 — Shutter state and closing/opening checklist  (P0, size M, jewellery)
- **User story:** As a jeweller, I want WatchMAN to see when the shutter goes down, arm itself, check that all trays went back to the safe and the strongroom is shut, and tell me in the evening summary. If the shutter is left open or opened at night, I want to know at once.
- **Why (evidence):** SOP checklists by camera are the core of Wobot (https://wobot.ai/blog/7-ways-to-improve-customer-experience-in-restaurants-using-artificial-intelligence) and of Spot AI's SOP agents (https://www.spot.ai). Delhi's ₹20 Cr heist happened through a wall breach when the shop was closed (https://theprint.in/india/meticulous-entry-disabled-cctv-cameras-how-thieves-stole-over-rs-20-cr-in-delhi-jewellery-heist/1778900). Fixed after-hours schedules break when shops close late.
- **Touches:** vision-worker rule pack, ai-brain, notifier, web screen
- **Acceptance criteria:**
  - A shutter/door state classifier per entrance camera (open/closed/partly open) reaches ≥ 95% accuracy on a pilot set of ≥ 10 shops, day and night
  - Optional auto-arm when the shutter closes after business start + N hours; the owner confirms on WhatsApp ('Armed at 21:42 ✅')
  - Alert if the shutter stays open after configured closing + 30 min, or opens while armed
  - Closing checklist (trays off counters, safe door closed, lights) runs as a VLM check on keyframes and posts a pass/fail list with thumbnails
  - The opening checklist ('opened at 10:07 by …') appears in the daily report

#### BL-08 — Police and insurer evidence pack with court certificate  (P0, size M, both) — ⚠ legally sensitive (DPDP)
- **User story:** As a robbed jeweller or a logistics manager with a claim, I want a pack the police, court and insurer will accept: summary, clips, hashes, chain of custody and the electronic-evidence certificate already filled in.
- **Why (evidence):** Verkada offers one-click incident reports and 'Verkada Verify' for authenticity (https://docs.verkada.com/docs/traditional-vs-aI-powered-investigations.pdf). No vendor found produces an Indian Bharatiya Sakshya Adhiniyam 2023 s.63 certificate (successor to Evidence Act s.65B) [K-verify with counsel]. The current spec has 'PDF + clips + hash' but no certificate, verification page or FIR draft.
- **Touches:** gateway, web screen, ai-brain, stream-gateway
- **Acceptance criteria:**
  - The pack has: Tamil + English incident summary (AI draft, editable), timeline, clips, stills, SHA-256 per file, chain-of-custody log (who exported, when), device/DVR details and clock offset
  - BSA s.63 certificate template pre-filled with system details, for the owner to sign [legal review before release]
  - A public verification page (no login) checks an uploaded file's hash against the record
  - Insurer variant uses the claim form's field order (template per insurer)
  - Export is logged in the audit log, and the pack is placed under legal hold automatically
- **Notes:** Needs a lawyer to validate the certificate wording and the hash/chain-of-custody process.

#### BL-09 — DPDP privacy kit: masking, signage, request intake  (P0, size M, both) — ⚠ legally sensitive (DPDP)
- **User story:** As a shop owner who must comply with the DPDP Act, I want masking of areas I must not film, signage I can print, and a QR code for people to send privacy requests, so I am compliant without a lawyer.
- **Why (evidence):** The DPDP Rules were notified in Nov 2025; notice, retention and rights obligations apply about 18 months later (~May 2027) (https://www.khaitanco.com/sites/default/files/2025-11/ERGO%20-%20Digital%20Personal%20%20Data%20Protection%20Rules%20-%2015%20November%202025.pdf, https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf). Every enterprise VMS has privacy masks, and Verkada blurs faces on export (https://www.verkada.com/blog/face-blur-surveillance-footage/). WatchMAN plans privacy requests and retention, but not masking, signage generation or public intake (a signage kit appears only as a business item in docs/00-executive-summary.md).
- **Touches:** vision-worker rule pack, stream-gateway, web screen, gateway, notifier
- **Acceptance criteria:**
  - Polygon privacy masks per camera are applied before inference, clip storage and live view (a neighbour's window, washroom door, changing area)
  - Optional face blur on exported clips for bystanders (all faces except selected tracks)
  - Signage generator: A4/A3 Tamil + English PDF with purpose, retention, grievance contact and a QR code
  - The QR code opens a WhatsApp flow or a web form that creates a privacy request in the existing queue with SLA timers
  - A per-camera purpose and retention register exports to PDF for audits
- **Notes:** Masking before inference keeps WatchMAN in the data-minimisation spirit of DPDP. Have counsel confirm the signage text.


### P1

#### BL-10 — Robbery mode v2: silent hardware panic, police contact, drills  (P1, size M, both) — ⚠ needs new hardware
- **User story:** As jewellery staff during a hold-up, I want a hidden physical button (not only the phone) that silently alerts the owner, family and the police contact with live video, and I want to rehearse it monthly.
- **Why (evidence):** Armed daylight robberies keep happening (Kalaburagi ₹60 L 2025: https://www.indiatvnews.com/karnataka/cctv-captures-rs-60-lakh-jewellery-heist-in-broad-daylight-karnataka-s-kalaburagi-area-video-2025-07-12-998539; Delhi gunpoint robbery: https://scroll.in/video/1056779/scroll_in). Staff often cannot reach a phone. Verkada, Rhombus, Genetec and Ring integrate hardware panic and alarm panels. Deep Sentinel promises guard intervention in ≤ 30 s (https://deepsentinel.com/business/jewelry-store). Already built: WhatsApp 'SOS'/'உதவி' and an app panic button that triggers a call chain and 2-min clips (docs/enterprise/failure-modes.md).
- **Touches:** stream-gateway, gateway, notifier, mobile
- **Acceptance criteria:**
  - A hardware button wired to the DVR/NVR alarm input (or a supported wireless panic button) raises the existing panic action within 5 s
  - Silent mode: no on-screen or audible feedback at the shop; owner-only confirmation
  - Adds a time-boxed live link (BL-35) and a pre-registered police-station contact to the call chain, with a typed-confirmation setting
  - Drill mode tests the full chain monthly without alarming contacts, and logs the result
- **Notes:** Extends the existing panic/SOS feature. The hardware button costs ₹1–3k, wired to the DVR alarm-in or wireless.

#### BL-11 — Custom rules by plain-language prompt  (P1, size L, both)
- **User story:** As an owner, I want to type or say 'alert me if anyone sits on the gold counter' or 'tell me if a truck is parked at gate 2 for more than 20 minutes' and get a working rule I can test on past clips.
- **Why (evidence):** Verkada (alerts from NL queries, https://verkada.com/blog/september-2024-launches), Coram ('create new ones instantly using natural language', https://www.g2.com/products/coram-ai), Lumana (https://lumana.ai/products/platform-overview) and Spot AI agents all offer this. The research flags it as the top long-term threat (docs/02-market-and-competitors.md tier 3).
- **Touches:** ai-brain, vision-worker rule pack, web screen, gateway
- **Acceptance criteria:**
  - The prompt (Tamil/English) compiles to a structured rule: trigger detector/zone/duration + VLM question + schedule
  - Test-on-clip runs it over the last 24 h and shows matches before it is enabled
  - Runtime cost cap per tenant per day; the VLM runs only on detector-gated keyframes (≤ 1 per 10 s per camera)
  - Prompt rules start in shadow mode for 48 h and report precision from feedback buttons

#### BL-12 — Loitering and recce detection outside the shop  (P1, size S, both)
- **User story:** As a jeweller, I want to know when someone hangs around my entrance or a two-wheeler keeps circling, because robbers often scout first.
- **Why (evidence):** Loitering is a standard detection at Actuate (https://www.milestonesys.com/technology-partner-finder/actuate/real-time-ai-threat-detection), Hikvision, Dahua, Verkada and others, but it is missing from the WatchMAN spec.
- **Touches:** vision-worker rule pack, notifier
- **Acceptance criteria:**
  - Per-zone dwell threshold (default 3 min business hours, 60 s armed) with re-entry counting (same track or appearance seen ≥ 3 times in 30 min)
  - Vehicle variant: a two-wheeler/car stopped in the entrance zone > N min
  - Goes through VLM verification; the default severity is 'info' in business hours and 'high' when armed

#### BL-13 — Active deterrence and talk-down  (P1, size M, both) — ⚠ needs new hardware
- **User story:** As an owner, when someone is detected inside at night, I want a siren/strobe or a recorded Tamil warning to play automatically, and a button to trigger it myself from WhatsApp.
- **Why (evidence):** Built into Hikvision AcuSense and Dahua active-deterrence cameras (https://www.hikvision.com/us-en/newsroom/blog/2022/01/New-Audio-&-Strobe-Light-Camera-Featuring-AcuSense-Technology-Vastly-Reduces-False-Alarms, https://www.dahuasecurity.com/products/keytechnologies/922/72). Verkada has AI deterrence in beta (https://www.verkada.com/updates/february-2026-product-updates/). Cloudastructure claims 70–90% deterrence with talk-down (vendor claim, https://www.cloudastructure.com/products/remote-guarding).
- **Touches:** stream-gateway, notifier, gateway, mobile, web screen
- **Acceptance criteria:**
  - Triggers DVR/NVR alarm outputs (ISAPI/CGI) or an IP speaker / SIP horn; works with the customer's existing active-deterrence cameras when present
  - A library of recorded Tamil + English warnings, plus custom recording
  - Auto-trigger only after VLM verification, with a per-site cooldown; a manual trigger button in the WhatsApp alert and in the app
  - Every trigger is logged on the incident timeline
- **Notes:** Needs a siren relay, IP speaker or deterrence camera (about ₹2–6k) if the site has none. It only plays audio and records none, so DPDP risk is low.

#### BL-14 — Overnight synopsis reel  (P1, size M, both)
- **User story:** As an owner, I want one 30–60 s video each morning that shows everything that moved in my shop overnight, or a clear 'nothing happened' message.
- **Why (evidence):** BriefCam's patented Video Synopsis (https://www.milestonesys.com/products/briefcam/) and Google's daily Home Brief (https://support.google.com/googlehome/answer/15542305) show demand for condensed review.
- **Touches:** stream-gateway, ai-brain, notifier
- **Acceptance criteria:**
  - Built from escrowed keyframes and clips (BL-01) of armed hours; objects are overlaid with timestamps
  - Delivered with the morning WhatsApp summary; a 'Nothing detected 21:40–09:55 ✅' line when empty
  - Tap-through to the full clip for any object

#### BL-15 — Appearance search across cameras (no face ID)  (P1, size L, both) — ⚠ legally sensitive (DPDP)
- **User story:** As an investigator, I want to click a person or vehicle and find them on every other camera and day, or search 'man in red shirt with backpack', without face recognition.
- **Why (evidence):** This is standard in enterprise products: Avigilon Appearance Search (https://www.motorolasolutions.com/en_xl/video-security-access-control/video-analysis-artificial-intelligence.html), Eagle Eye Smart Video Search (https://www.een.com/wp-content/uploads/2022/07/Eagle-Eye-Smart-Video-Search-Feature-Sheet-20231103.pdf), Verkada photo/partial-plate search (https://docs.verkada.com/docs/ai-powered-search-alerts-overview.pdf). The WatchMAN spec has NL search, but not similarity search or cross-camera tracking.
- **Touches:** vision-worker rule pack, ai-brain, web screen, mobile
- **Acceptance criteria:**
  - Body/vehicle appearance embeddings stored per track (no face templates)
  - 'Find similar' from any clip returns ranked matches across the site's cameras and date range in < 5 s for a 30-day, 16-camera site
  - Attribute filters: upper/lower clothing colour, bag, helmet, vehicle type/colour
  - Results can go straight into a case file
- **Notes:** Not biometric, but still personal data: covered by the retention tier and audit log.

#### BL-16 — Billing exception video report  (P1, size M, jewellery)
- **User story:** As a chain owner, I want every cancelled invoice, big discount, return/exchange, old-gold purchase and large cash sale linked to the counter video, so I can check suspicious bills in minutes.
- **Why (evidence):** POS exception reporting is Solink's signature feature (https://solink.com/resources/exception-based-reporting/). Solink cites NRF: 72.5% of retailers use POS data monitoring (https://solink.com/resources/pos-monitoring). Sirix says internal theft is a large share of jewellery shrink (https://sirixmonitoring.com/?p=100205). WatchMAN joins ERP data only for walk-outs and conversion today.
- **Touches:** gateway, web screen, ai-brain, notifier
- **Acceptance criteria:**
  - Configurable exception rules on imported ERP rows (type, amount, discount %, staff, counter)
  - Each exception gets a clip from the counter camera, ±2 min around the bill timestamp (with clock-offset correction)
  - Daily exception digest on WhatsApp; review queue on web with reviewed/flagged status
  - Works with CSV import first, API connectors later

#### BL-17 — Customer waiting unattended / time-to-greet  (P1, size S, jewellery)
- **User story:** As a sales manager, I want an alert when a customer has stood at the entrance or a counter for more than 60 s with no staff, and a daily average time-to-greet.
- **Why (evidence):** Retail analytics vendors sell queue and service metrics (Staqu queue times: https://www.electronicsforu.com/electronics-startups/traditional-cctv-cameras-turning-into-intelligent-eyes; Wobot service KPIs). Lost sales from unattended customers are a jewellery pain point (docs/research/03).
- **Touches:** vision-worker rule pack, web screen
- **Acceptance criteria:**
  - Customer-vs-staff classification by zone (staff zone behind the counter, or optional staff uniform colour)
  - Alert threshold per counter; time-to-greet and abandonment metrics on the sales dashboard

#### BL-18 — Two-person rule at safe/strongroom  (P1, size S, jewellery)
- **User story:** As an owner, I want an alert if the strongroom is opened or occupied by only one person when my policy requires two.
- **Why (evidence):** Dual control is common jewellery and bank practice. No vendor offers it as a camera rule. It extends the existing SafeOpening rule.
- **Touches:** vision-worker rule pack
- **Acceptance criteria:**
  - Counts people in the safe zone while the door is open; alerts if < N (configurable) for > 10 s
  - Logged in the safe-opening register with a clip

#### BL-19 — Footfall heatmap and counter popularity  (P1, size M, jewellery)
- **User story:** As an owner, I want a heatmap of where customers go and which counters attract them, by hour and day.
- **Why (evidence):** Heatmaps are table stakes for retail analytics: HikCentral heat analysis (https://enpinfo.hikvision.com/hkwsen/unzip/20230830144955_12918_doc/GUID-E4A70E13-5262-4B1F-A58A-A7F7DFE609D4.html), BriefCam Research hotspots, Agrex, Staqu. PLAN.md has only a severity heat-map.
- **Touches:** vision-worker rule pack, web screen
- **Acceptance criteria:**
  - Track positions aggregated into a grid per camera per hour (no identities kept)
  - Heatmap overlay on the snapshot and floor plan; compare two date ranges
  - Export PNG/CSV

#### BL-20 — Image-quality health (lens, IR, cobweb, low light)  (P1, size S, both)
- **User story:** As a technician or dealer, I want to be told when a camera is dirty, out of focus, has failed IR at night or has a cobweb, before it ruins detections.
- **Why (evidence):** Cobwebs are named as AI's 'biggest enemy' by Wyze users (https://forums.wyze.com/t/spider-webs-are-wyze-ai-s-biggest-enemy/238798). Ambient.ai added infrastructure diagnostics (https://drj.com/industry_news/ambient-ai-expands-ambient-access-intelligence-with-new-agentic-capabilities-infrastructure-diagnostics-and-real-time-perimeter-visibility/). The existing tamper rule only catches covered, blurred or moved views.
- **Touches:** vision-worker rule pack, web screen, mobile, notifier
- **Acceptance criteria:**
  - Nightly quality score per camera (sharpness, exposure, IR-on check, noise, persistent near-lens blobs)
  - A drop below threshold opens a technician ticket with before/after snapshots
  - Low-quality cameras are flagged in the rule-pack screen ('Counter pack accuracy will be poor')

#### BL-21 — Bandwidth meter and budget mode  (P1, size M, both)
- **User story:** As an owner on a 4G or capped broadband line, I want to see how much data WatchMAN uses and set a limit, and have it keep working on a weak line.
- **Why (evidence):** Indian SMB uplinks are thin and often capped. Remote-view failures on mobile data are a top XMEye complaint (https://apps.apple.com/au/app/xmeye/id884006786). Lumana sends only metadata and thumbnails to the cloud (https://www.lumana.ai/products/cloud).
- **Touches:** stream-gateway, web screen, gateway, notifier
- **Acceptance criteria:**
  - Per-site live uplink usage and a monthly projection
  - Budget modes: Normal / Saver (lower fps, analysis-only substream) / Event-only (keyframes plus on-demand clips)
  - Alert at 80% of the monthly cap; automatic step-down with a notice to the owner
  - The onboarding wizard runs a speed test and recommends a mode

#### BL-22 — Night watchman presence, sleeping and patrol check  (P1, size M, both) — ⚠ legally sensitive (DPDP)
- **User story:** As a warehouse or shop owner who pays a night watchman, I want to know he is at his post, not asleep, and making rounds.
- **Why (evidence):** Night watchmen are common at Indian shops and godowns. No vendor offers a 'watchman' rule. Guard-tour features exist only in enterprise PSIMs [K-verify].
- **Touches:** vision-worker rule pack, notifier, web screen
- **Acceptance criteria:**
  - Define checkpoints (zones) and a round interval; alert if no person visits a checkpoint within the interval
  - Post-empty alert if no one is in the guard zone for > N min while armed
  - Possible-sleeping alert: person lying down or still > 20 min in the guard zone, VLM-verified, sent to the owner only
  - Nightly patrol compliance % in the morning report
- **Notes:** This is worker monitoring: needs a notice to the guard, and no face ID.

#### BL-23 — Gate photo set and damage/seal capture per truck  (P1, size M, logistics)
- **User story:** As a logistics manager, I want every truck's front/rear/side photos and seal shot saved against its plate and time, so damage and seal disputes are settled with proof.
- **Why (evidence):** Terminal Industries auto-captures plates, IDs, containers and damage at the gate (https://www.terminal-industries.com/terminal-at-the-gate). Freight damage and pilferage claims are a top Indian logistics pain point (docs/research/04).
- **Touches:** vision-worker rule pack, stream-gateway, web screen
- **Acceptance criteria:**
  - On each plate_seen event, the best frames from all gate cameras are stored as a set on the vehicle log row
  - Optional seal-number OCR from a close-up camera; mismatch with the ERP seal number raises an alert
  - The set is exportable in the evidence pack

#### BL-24 — Proactive load/unload proof per shipment  (P1, size M, logistics)
- **User story:** As a 3PL, I want an automatic loading/unloading video pack per LR/invoice that I can send to my client on WhatsApp before they complain.
- **Why (evidence):** Unicommerce's UniCapture sells packing/return video proof per order and claims a client's claim rejection fell from 8% to 1.2% (vendor claim, https://unicommerce.com/blog/video-claims-management-solution-ecommerce/). WatchMAN plans search by LR, but nothing proactive.
- **Touches:** gateway, stream-gateway, notifier, web screen
- **Acceptance criteria:**
  - When a dock session closes and is matched to an LR (ERP or manual), a 60–120 s summary clip plus stills and carton count is built
  - One-tap share to a client contact as an expiring link; client opens are logged
  - Configurable per client: auto-send or on request

#### BL-25 — Packing-station video per order  (P1, size M, logistics) — ⚠ needs new hardware
- **User story:** As an e-commerce fulfilment operator, I want each order's packing recorded and tagged with its order ID when the barcode is scanned, to fight fake marketplace returns.
- **Why (evidence):** Unicommerce built a product around this for Amazon/Flipkart/Myntra claims (https://unicommerce.com/products/unicapture-video-management-solution/). WatchMAN can do it on the customer's existing cameras.
- **Touches:** gateway, stream-gateway, web screen
- **Acceptance criteria:**
  - Scan input via USB keyboard-wedge agent, ERP webhook or CSV; order ID + station + timestamp creates a clip bookmark
  - Search by order ID returns the clip within 5 s; exports in a marketplace-friendly format
  - Per-station camera mapping in configuration
- **Notes:** Uses the barcode scanners usually already at the station; may need one overhead camera per station.

#### BL-26 — Truck queue at gate / billing queue  (P1, size S, logistics)
- **User story:** As a gate supervisor, I want to know when trucks are queuing outside the gate beyond a threshold, and the average wait.
- **Why (evidence):** Queue analytics are table stakes (HikCentral, Staqu, Wobot). Terminal Industries' gate check-in cuts waiting time (Ryder pilot, https://www.freightwaves.com/news/ryder-and-terminal-tout-success-of-ai-based-yard-traffic-monitoring-pilot).
- **Touches:** vision-worker rule pack, web screen
- **Acceptance criteria:**
  - Counts vehicles in the queue zone; alert when count ≥ N for > M min
  - Average queue wait joined to plate entry time

#### BL-27 — Smoking detection in godown/warehouse  (P1, size M, logistics)
- **User story:** As a warehouse manager, I want alerts when someone smokes near stock, because one cigarette can burn the godown.
- **Why (evidence):** Offered by Hikvision, Staqu, Wobot and Spot AI. Fire risk in Indian godowns is high (docs/research/04).
- **Touches:** vision-worker rule pack, ai-brain
- **Acceptance criteria:**
  - Hand-to-mouth pose + cigarette detector, VLM-verified; ≤ 1 false alert per camera per week in pilot
  - Zone and schedule-limited

#### BL-28 — Fall / man-down and fight detection  (P1, size M, both)
- **User story:** As a manager, I want to know immediately if a worker collapses or falls from a height, or if a fight breaks out.
- **Why (evidence):** Coram lists falls (https://www.g2.com/products/coram-ai). Hikvision retail lists slips and trips (https://www.hikvision.com/content/dam/hikvision/au/marketing-portal/retail/brochure/Retail-brochure.pdf). Ambient, Lumana and Spot AI offer violence detection.
- **Touches:** vision-worker rule pack, ai-brain
- **Acceptance criteria:**
  - Pose-based fall detection plus a 'no motion for 30 s after fall' check, VLM-verified, critical severity
  - Fight detection runs as a VLM check on detector-gated clips (multiple people with rapid motion)

#### BL-29 — Headcount per zone and shift  (P1, size S, logistics)
- **User story:** As a 3PL, I want headcount per zone per hour so I can check contract-labour bills and plan shifts.
- **Why (evidence):** Contract-labour billing disputes are common in Indian warehousing (docs/research/04). Occupancy counting is offered by Hikvision and Spot AI.
- **Touches:** vision-worker rule pack, web screen
- **Acceptance criteria:**
  - Peak and average occupancy per zone per 15 min; shift report CSV
  - Compare against the contractor's claimed headcount (CSV import)

#### BL-30 — Dock door open without a truck  (P1, size S, logistics)
- **User story:** As a warehouse manager, I want an alert when a dock shutter is open but no truck is docked, especially after hours (theft and cold-chain loss).
- **Why (evidence):** Roboflow, Lexmark and similar dock tools track door status and dwell (https://roboflow.com/blog/dock-utilization-tracking-with-vision-ai, https://www.lexmark.com/en_us/industries/retail/dock-visibility.html). The current DockOccupancy rule looks at the truck, not the door.
- **Touches:** vision-worker rule pack
- **Acceptance criteria:**
  - Door-state classifier per dock; alert if open with no truck for > N min, or open in armed hours

#### BL-31 — Weighbridge ↔ plate reconciliation  (P1, size M, logistics)
- **User story:** As a plant/logistics manager, I want each weighbridge ticket matched to the plate seen at the gate and on the weighbridge camera, to stop vehicle swaps and tare fraud.
- **Why (evidence):** Staqu did loading/unloading checks for JK Cement (docs/research/02). Weighbridge fraud is a known Indian pattern [K-verify].
- **Touches:** gateway, vision-worker rule pack, web screen
- **Acceptance criteria:**
  - Import weighbridge tickets (CSV/API); match by time ±5 min and plate
  - Alert on mismatch, or on a vehicle that is weighed twice without exiting

#### BL-32 — ROI dashboard and monthly insurer certificate  (P1, size S, both)
- **User story:** As an owner, I want a monthly page that shows what WatchMAN did for me (incidents caught, hours saved, uptime, armed coverage) and a certificate I can send my insurer.
- **Why (evidence):** Proving ROI drives renewals (docs/research/01 §5). The roadmap plans insurer premium-discount talks (docs/08-roadmap.md M6–9), but no artefact supports it.
- **Touches:** ai-brain, web screen, gateway
- **Acceptance criteria:**
  - Monthly PDF: uptime per camera, armed-hours coverage %, alerts by type, real incidents, response time, false-alert rate
  - Signed certificate page with a verification QR code (reuses BL-08 verification)
  - ROI tiles on the dashboard

#### BL-33 — Branch league table for chains  (P1, size S, both)
- **User story:** As a chain owner, I want branches ranked on alert response time, false-alert rate, checklist compliance and conversion.
- **Why (evidence):** Solink and Wobot sell multi-location comparison. Chains are a target in the roadmap.
- **Touches:** web screen, gateway
- **Acceptance criteria:**
  - Sortable table plus trend sparkline per branch; WhatsApp weekly ranking to the owner

#### BL-35 — Time-boxed live share link  (P1, size S, both)
- **User story:** As an owner, I want to send a police officer or my son a live view link that works for 30 minutes without an account.
- **Why (evidence):** Verkada, Rhombus and Eagle Eye all offer external live sharing. Needed for robbery mode (BL-10).
- **Touches:** gateway, stream-gateway, mobile, web screen
- **Acceptance criteria:**
  - Link scoped to chosen cameras, with expiry (5–120 min), revocable, and audit-logged with viewer IP
  - Opens in the mobile browser with low-latency HLS/WebRTC; no download

#### BL-36 — Camera placement scorer for installers  (P1, size M, both)
- **User story:** As a technician, I want the app to check from a snapshot whether a camera's height, angle and resolution will work for the chosen rule pack before I leave the site.
- **Why (evidence):** Wrong placement is a top reason deployments fail (docs/research/01 §5.2). The technician site survey exists, but no automatic scoring has been found.
- **Touches:** mobile, ai-brain, vision-worker rule pack
- **Acceptance criteria:**
  - For each camera + pack: pass/warn/fail with reasons (face size at door, plate pixel width, counter fully visible, glare)
  - The score is stored on the site record; packs that fail cannot be enabled without an override
- **Notes:** May partly overlap with the planned technician site-survey screen. Treat this as an extension.


### P2

#### BL-38 — Opt-in face watch-list (banned / repeat offenders)  (P2, size L, both) — ⚠ legally sensitive (DPDP)
- **User story:** As a jeweller, I want an alert when a person I have barred, or a known repeat offender from my association, walks in.
- **Why (evidence):** Offered by Trassir (jewellery case, docs/research/03), Verkada, Coram, Hikvision and Dahua. It is a strong pull feature, but it is high-risk under DPDP (biometric data, no consent from the watch-listed person).
- **Touches:** vision-worker rule pack, web screen, gateway
- **Acceptance criteria:**
  - Off by default; enabled per tenant only after a legal DPIA and a signed undertaking
  - Entries need an incident reference; auto-expiry; no cross-tenant sharing without a legal basis
  - Match = human review before any action; audit of every match and view
- **Notes:** Do not build before legal advice on DPDP legitimate uses / state exemptions.

#### BL-39 — Audio event detection (no speech recording)  (P2, size M, both) — ⚠ needs new hardware; ⚠ legally sensitive (DPDP)
- **User story:** As an owner, I want alerts for glass-break, screams or loud bangs from cameras with microphones.
- **Why (evidence):** Staqu does audio analytics (https://www.electronicsforu.com/electronics-startups/traditional-cctv-cameras-turning-into-intelligent-eyes). Nest detects glass-break and alarms (https://www.techradar.com/home/smart-home/is-that-a-burglar-in-your-home-or-just-the-dog-your-ring-camera-can-now-tell-you-instantly-heres-how).
- **Touches:** stream-gateway, vision-worker rule pack
- **Acceptance criteria:**
  - On-the-fly sound-event classification; audio is not stored or transcribed by default
  - Consent notice and signage updated when enabled
- **Notes:** Needs cameras with microphones. Recording conversations raises DPDP and IT Act risk.

#### BL-40 — Optional edge box for poor-connectivity sites  (P2, size XL, both) — ⚠ needs new hardware
- **User story:** As a site with unreliable internet, I want detection and evidence to continue locally and sync later.
- **Why (evidence):** Lumana and Spot AI keep working during outages (https://www.lumana.ai/products/cloud). WatchMAN is central-only.
- **Touches:** stream-gateway, vision-worker rule pack
- **Acceptance criteria:**
  - Small GPU/NPU box runs the security pack locally, queues events and escrow, syncs when online
  - Sends local alerts by SMS over a 4G dongle when broadband is down

#### BL-41 — Access-control, biometric attendance and alarm-panel integration  (P2, size M, both)
- **User story:** As a chain or warehouse, I want door, biometric-punch and alarm-panel events tied to video (forced door, tailgating, attendance cross-check).
- **Why (evidence):** Ambient.ai's PACS correlation claims a 95% cut in alarm volume (vendor claim, https://www.sdmmag.com/articles/105457-ambientai-expands-ambient-access-intelligence-with-new-agentic-capabilities). eSSL/ZKTeco biometric devices are everywhere in Indian SMBs [K-verify].
- **Touches:** gateway, vision-worker rule pack, web screen
- **Acceptance criteria:**
  - Ingest via vendor SDK/CSV/webhook; every door/punch event links to a clip
  - Rules: door forced/held, tailgating (people count > badge count), buddy punching (face attendance vs biometric)

#### BL-42 — Monitoring-centre operator console (Night Watch tier)  (P2, size L, both) — ⚠ legally sensitive (DPDP)
- **User story:** As a WatchMAN Night Watch operator, I want an alarm queue with SOPs, live view, talk-down and call scripts, to verify and respond for many sites.
- **Why (evidence):** Live-guard plans are a big upsell (Deep Sentinel, Sirix, Cloudastructure, Hikvision AcuSense Live Guard: https://www.hikvision.com/content/dam/hikvision/au/acusense-live-guard-01/AcuSense-Live-Guard-Solution-V1.0.pdf). The roadmap has Night Watch in year 2, but there are no screens in PLAN.md.
- **Touches:** web screen, notifier, gateway, stream-gateway
- **Acceptance criteria:**
  - Prioritised queue, one-click live, talk-down (BL-13), customer call with recording consent, disposition codes, SLA timers
  - Operator actions in the audit log; per-site SOP cards
- **Notes:** Recording customer phone calls needs consent.

#### BL-43 — Association crime-alert network (no faces)  (P2, size M, jewellery) — ⚠ legally sensitive (DPDP)
- **User story:** As a member of a jewellers' association, I want to receive and share alerts about suspicious vehicles or modus operandi seen at other members' shops.
- **Why (evidence):** docs/09-go-to-market.md proposes a crime-alert sharing group without faces. No vendor offers this. It builds a network effect.
- **Touches:** gateway, notifier, web screen
- **Acceptance criteria:**
  - Members opt in; shared items are text plus plate plus redacted stills (faces blurred by BL-09)
  - Admin moderation; auto-expiry of 30 days

#### BL-44 — Object left / removed  (P2, size M, both)
- **User story:** As an owner, I want alerts for an unattended bag at the entrance or an item removed from a display area after hours.
- **Why (evidence):** Standard in Genetec, Milestone, Hikvision and Dahua analytics.
- **Touches:** vision-worker rule pack
- **Acceptance criteria:**
  - Background-difference + detector rule per zone; VLM verify; configurable minimum duration

#### BL-45 — Weapon detection (knife/sickle/gun) research  (P2, size L, jewellery)
- **User story:** As a jeweller, I want an alert if someone enters carrying a visible weapon.
- **Why (evidence):** Coram, Actuate, Ambient and Lumana sell gun detection (https://www.coram.ai/weapon-detection). In India the threat is more often knives and sickles than guns. False-alarm risk is high.
- **Touches:** vision-worker rule pack, ai-brain
- **Acceptance criteria:**
  - Research spike: dataset of Indian edged weapons; precision ≥ 90% at the door zone before release

#### BL-46 — SSO for chains and 3PLs  (P2, size S, both)
- **User story:** As an enterprise IT admin, I want staff to sign in with Google Workspace or Microsoft.
- **Why (evidence):** Standard in every enterprise VMS (Verkada, Rhombus, Genetec).
- **Touches:** gateway, web screen
- **Acceptance criteria:**
  - OIDC/SAML per tenant; enforced-SSO option; SCIM optional


### 5.3 Deliberately **not** recommended (now)
- **Age/gender demographics and repeat-customer face recognition.** Low value for jewellers, high DPDP risk (biometric
  data of customers without consent). Footfall plus conversion covers the business need.
- **Speech/conversation recording at counters.** Staqu offers audio analytics, but recording conversations raises DPDP
  and IT Act risk. Only sound-event detection (BL-39) is suggested.
- **Selling own cameras.** Lock-in is a top complaint (section 3 #3, #13). Recommend partner cameras only where a pack
  needs one (overhead counter camera, ANPR camera).

---

## 6. Sources (beyond the inline links)
- Verkada: AI search/alerts overview (https://docs.verkada.com/docs/ai-powered-search-alerts-overview.pdf); Feb 2026 updates
  (https://www.verkada.com/updates/february-2026-product-updates/); Sept 2024 launches (https://verkada.com/blog/september-2024-launches);
  live face blur (https://www.verkada.com/blog/announcing-live-face-blur/).
- Rhombus: AI Search launch (https://natlawreview.com/press-releases/rhombus-launches-ai-search-power-instant-security-footage-investigation-and);
  Relay (https://rhombus.com/blog/introducing-rhombus-relay-cloud-connector-physical-security/).
- Eagle Eye: Smart Video Search sheet (https://www.een.com/wp-content/uploads/2022/07/Eagle-Eye-Smart-Video-Search-Feature-Sheet-20231103.pdf);
  Uncanny Vision acquisition (https://www.een.com/blog/eagle-eye-networks-acquires-indian-ai-specialist); Uncanny ANPR
  (https://indiaai.gov.in/startup/uncanny-vision-solutions).
- Avigilon: Appearance Search and UMD (https://ipvm.com/reports/avigilon-search-umd; https://www.avigilon.com/fs/documents/AvigilonUnity-camera-analytics-comparison-chart-EN-PDF.pdf).
- Genetec SaaS intelligent search (https://www.genetec.com/product-releases/security-center-saas-intelligent-search).
- Milestone: 2025 R1–R3 releases (https://www.milestonesys.com/press-releases/2025-r1-cloud-integration/,
  https://www.milestonesys.com/press-releases/press-release-r3-2025/); BriefCam (https://www.milestonesys.com/products/briefcam/);
  Arcules (https://www.milestonesys.com/products/arcules/).
- Hikvision: AcuSense (https://www.hikvision.com/ph/core-technologies/deep-learning/acusense); HikCentral people counting
  (https://www.hikvision.com/ro/products/software/HikCentral-Professional-series/HikCentral-people-counting/).
- Dahua: WizSense (https://www.dahuasecurity.com/products/key-technologies/wizsense); active deterrence (https://www.dahuasecurity.com/products/keytechnologies/922/72).
- Spot AI (https://www.spot.ai; https://www.spot.ai/blog/forklift-absent-alerts-bottlenecks-logistics); Coram (https://www.coram.ai/weapon-detection);
  Lumana (https://www.lumana.ai/products/cloud; HiveWatch GSOC integration: https://www.webull.com/news/15944958672749568);
  Ambient.ai (https://drj.com/industry_news/ambient-ai-expands-ambient-access-intelligence-with-new-agentic-capabilities-infrastructure-diagnostics-and-real-time-perimeter-visibility/);
  Actuate (https://www.milestonesys.com/technology-partner-finder/actuate/real-time-ai-threat-detection).
- Solink (https://solink.com/solutions/loss-prevention/); Veesion (https://veesion.io/en/); Everseen (https://www.thegrocer.co.uk/news/morrisons-rolling-out-self-checkout-ai-tech-to-detect-mis-scans/722169.article).
- Staqu (https://analyticsindiamag.com/ai-news-updates/staqu-unveils-jarvis-gpt-a-powerful-genai-model-for-retail-analytics/);
  Wobot (https://www.securitysales.com/news/interface-systems-unveils-ai-powered-video-analytics-solution-in-partnership-with-wobot/159730/);
  Videonetics (https://www.intel.com/content/www/us/en/partner/showcase/offering/a5b3b000000krYIAAY/videonetics-video-management-system.html).
- Cloudastructure (https://www.cloudastructure.com/post/cloudastructure-announces-global-remote-guarding-services); Camio
  vector search (https://help.camio.com/hc/en-us/articles/39322237767956).
- Ring/Nest: Ring CES 2026 (https://blog.ring.com/?p=7755); Ring Video Descriptions (https://techcrunch.com/2025/06/25/ring-cameras-and-doorbells-now-use-ai-to-provide-specific-descriptions-of-motion-activity);
  Gemini for Home (https://blog.google/products-and-platforms/devices/google-nest/new-nest-cams-home-speaker-walmart/).
- Fleet: Samsara dash cam (https://samsara.com/products/safety/dash-cam); Lytx (https://www.lytx.com/drivecam).
- India news on DVR theft and disabled CCTV: https://theprint.in/india/meticulous-entry-disabled-cctv-cameras-how-thieves-stole-over-rs-20-cr-in-delhi-jewellery-heist/1778900,
  https://gulfnews.com/world/asia/india/he-spent-8-hours-robbing-jewellery-shop-police-say-he-was-a-former-employee-1.500676893.
- DPDP Rules 2025 (https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf;
  https://www.scconline.com/blog/post/2025/12/26/digital-personal-data-protection-rules-2025-key-highlights/).
