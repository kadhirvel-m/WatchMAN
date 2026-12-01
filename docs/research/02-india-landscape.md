# 02 — India AI Video Analytics Landscape

*Prepared 2026-12-01 for an India-based "AI on existing CCTV" startup. First verticals: logistics/warehouses and jewellery retail.*

**How to read this document**

- **[S]** means the claim comes from a source in the Sources list. Many are third-party aggregators or vendor press releases; where sources conflict, the range is given.
- **[E]** means our own estimate or inference. Treat it as a hypothesis to test in customer interviews.
- **[K]** means background knowledge that we could not re-check in this research pass. Verify before quoting it externally.
- FX assumption: **US$1 ≈ ₹88** [E]. Convert again at the current rate before use.
- Research limits: some publisher sites (inc42, Counterpoint, fgtechstore, agrexai) were outside this session's network allowlist, so they are cited from search-result summaries rather than full-page reads. The session's web-search budget also ran out before every gap was closed. Gaps are marked.

---

## 1. Executive summary

1. **The market is real but smaller than headlines suggest, and the numbers vary a lot by scope.** India video surveillance in 2025 is estimated at **US$1.7B (MarketsandMarkets) to US$7.5B (IMARC)**, growing about 8–11% a year [S]. *Video analytics* specifically is estimated at **US$0.3–1.0B in 2025**, growing 13–25% a year [S]. For planning, a reasonable working figure is **about US$4–4.5B surveillance with about US$0.3–0.5B of analytics software in 2025** [E].
2. **Hardware is commoditised and the analytics layer is thin.** Dahua-sourced CP PLUS has about **20–21% share** [S]. Most of the installed base is low-cost analog/HD-TVI or basic IP gear, sold through tens of thousands of small dealers [E].
3. **The 2024–26 security certification regime is the biggest structural shift in a decade.** MeitY's Essential Requirements (ER) for CCTV were notified in April 2024 under the Compulsory Registration Order. Testing runs under STQC, and the deadlines slipped from Oct 2024 to Apr 2025 to an enforcement point widely reported as **1 April 2026** [S]. Hikvision-, Dahua- and TP-Link-branded networked cameras are reported as effectively unable to certify. **Prama (Hikvision JV), CP PLUS, Sparsh and Matrix lead the STQC model counts** [S]. Hardware prices may rise **about 15–20%** (single source) [S].
4. **Willingness to pay is roughly 1/5 to 1/10 of US levels.** Wobot lists **US$40/location/month (≈₹3,500) for up to 4 cameras** and US$9.99/camera/month [S]. Indian VSaaS with analytics runs about **₹800–850/camera/month**, and basic cloud recording about **₹150–300/camera/month** [S]. Airtel sells consumer cloud cameras at **₹999/year** [S]. An SMB jeweller or warehouse owner will compare any subscription with a **₹15k–55k one-time CCTV install** [S].
5. **The competition clusters in four places:**
   - **Enterprise and government VMS/analytics:** Videonetics, AllGoVision, Vehant, Innefu, Staqu, Awiros, Graymatics.
   - **Retail chains:** Wobot, Tangoeye (now Lenskart-owned), Agrex.ai, Staqu JARVIS.
   - **Industrial safety and quality:** Detect, Ripik, Frinks, Pixuate, Assert AI.
   - **OEMs bundling "free" AI into cameras:** CP PLUS + Qualcomm, Matrix + Yotta, Sparsh, Honeywell, Godrej.

   **Nobody clearly owns "SMB jeweller security plus ops on existing CCTV, sold through dealers, with WhatsApp alerts in Hindi or regional languages."** Agrex.ai has a jewellery landing page and is the closest [S].
6. **Regulation is a tailwind if you are on-prem or edge, Indian-hosted and avoid face recognition by default.** The DPDP Act 2023 and DPDP Rules 2025 (notified Nov 2025) phase in. Most notice and consent duties apply from **13 May 2027** [S]. Penalties go up to **₹250 crore** per instance [S]. CCTV footage of identifiable people is personal data. Employers can lean on the "employment / safeguarding from loss" legitimate use [S], but customers in a shop need notice, so signage plus a privacy notice is the practical answer [E].
7. **Jewellers have a compliance pull.** Police in Ahmedabad, Hyderabad (Nov 2025), Jammu and Karnataka have mandated or pushed CCTV for jewellery shops. Some order 24×7 coverage of counters, safes and trial rooms, and Odisha police urged **cloud-backed** CCTV [S]. Jewellers' block insurance policies expect CCTV and alarms [S]. India has roughly **3.5–5 lakh jewellery retailers** [S].
8. **Warehousing is a growing, professionalising target.** Stock is about **610M sq ft (2025)**, Grade A is about 47–53% of stock and takes about 80% of leasing, and leasing hit a record 72.5M sq ft in 2025 [S]. Buyers are 3PLs, e-commerce companies, manufacturers and developers who already run CCTV and need safety, dock-utilisation and pilferage analytics.
9. **Indian players struggle because of:**
   - unpaid proofs of concept (PoCs); fewer than 20% of Indian AI startups move from pilot to production [S];
   - government-tender dependence and long payment cycles;
   - low price ceilings for SMBs;
   - camera-quality variance, power and internet instability;
   - no dealer-channel economics;
   - competition from "free" OEM AI.

   The survivors either went global (Wobot, Uncanny Vision → Eagle Eye) or went government and enterprise (Videonetics, Vehant, Staqu, Innefu).

---

## 2. Market data

### 2.1 Market size: surveillance vs analytics

| Scope | 2025 base | Growth | Source |
|---|---|---|---|
| Video surveillance (MarketsandMarkets) | US$1.74B → US$2.75B (2030) | 8.0% CAGR | [S] |
| Video surveillance (Mordor) | US$4.40B | 9.9% CAGR 2026–31 | [S] |
| CCTV (Credence) | US$4.39B | 9.7% | [S] |
| CCTV (IMARC) | US$4.22B (2024) | — | [S] |
| Video surveillance systems (IMARC) | US$7.45B (2025) → US$8.29B (2026) | 11.25% 2026–34 | [S] |
| Electronic security, broad (Ken Research) | US$3.05B | 11.0% to 2032 | [S] |
| Outliers (Research&Markets; Spherical; MRFR) | US$4.8B; —; US$12.5B (2024) | 20%+ / 8.3% | [S] — treat as outliers |
| **Video analytics** (MarketsandMarkets) | US$221M (2023) → US$778M (2028) | ~28% | [S] |
| Video analytics (IMARC) | US$316M (2025) → US$1,005M (2034) | ~13.7% | [S] |
| Video analytics (Mobility Foresights) | US$982M (2025) → US$2.21B (2031) | ~14.5% | [S] |
| Video analytics (Bonafide) | — | >24.6% 2025–30 | [S] |
| "AI CCTV" (Next Move) | US$827M (2023) → US$3,665M (2030) | ~24% | [S] |

**Working view [E]:**
- Hardware-dominated surveillance spend is about **₹35–40k crore (≈US$4–4.5B)**.
- Analytics software and services are about **₹2.5–4k crore (≈US$0.3–0.45B)** and growing more than 20% a year. Growth comes from smart-city and police projects, retail chains, and the shift to certified IP cameras forced by the ER rules.
- The serviceable market for *retrofit SaaS on existing cameras* in SMB retail and warehousing is a small slice today, maybe **₹200–500 crore** [E]. Its main constraint is willingness to pay, not demand for security.

### 2.2 Installed base of CCTV

- **No credible nationwide count exists** [S]. BPR&D counted about **4.27 lakh cameras available to police** (Jan 2019), with about 64% in Telangana [S]. Delhi is estimated at about **5.5 lakh** cameras across government, police and private (2021). Delhi and Chennai rank among the world's most surveilled cities per Comparitech [S].
- CP PLUS alone produces about **82 lakh cameras a year** (founder, 2025) and holds about 20–25% share [S]. That implies **about 3–4 crore cameras sold a year in India** [E].
- With a 5–7 year life, the **installed base is likely 10–20 crore cameras**, mostly private and commercial, and the majority analog/HD-TVI on DVRs in SMB settings [E]. This matters because **analog DVR systems in shops are the hardest base to retrofit**. Many DVRs do expose RTSP, but quality, frame rate and access vary [E].

### 2.3 Key buyer segments

| Segment | What they buy | Analytics maturity | Notes |
|---|---|---|---|
| **Smart cities / police / government** | Integrated Command & Control Centres, ANPR, face recognition (FRS), traffic enforcement | High spend, tender-driven | Videonetics, Vehant, Staqu (UP Police Trinetra), Innefu (Delhi Police) [S]. Low margins, long payment cycles [E]. |
| **BFSI (banks, ATMs, NBFC gold loan)** | Centralised e-surveillance of ATMs and branches, tamper alerts | Medium–high | Large managed e-surveillance operators [K]. Assert AI lists banks/ATMs [S]. Godrej targets financial institutions and jewellers [S]. |
| **Organised retail / QSR** | Footfall, SOP compliance, hygiene, queue, conversion | Medium | Wobot (Rebel Foods, Cult.fit), Staqu JARVIS (Raymond, 1,400 stores), Tangoeye (≈2,000 stores; acquired by Lenskart 2023) [S]. |
| **Jewellery** | Security (counter, safe, trial area), staff-theft, footfall/conversion | Low; compliance-driven | Police mandates/advisories in several cities; insurance expectations [S]. About 3.5–5 lakh retailers [S]. Top 100 chains are the early adopters [E]. |
| **Logistics / warehousing** | Perimeter, dock utilisation, PPE, forklift safety, pilferage, vehicle in/out | Low–medium | 610M sq ft stock; 3PLs about 27% of H1-2025 leasing [S]. Vendors: Agrex, Mikshi, Assert, Pixuate, Controlytics [S]. |
| **Manufacturing / heavy industry** | EHS/PPE, process monitoring, quality inspection | Medium–high, ROI-driven | Detect (T-Pulse, Vedanta), Ripik (steel/cement), Frinks (quality) [S]. |
| **Education, healthcare, residential** | Basic safety, attendance, intrusion | Low | Mikshi and others market here [S]. Very price-sensitive [E]. |

---

## 3. Company landscape

We profiled 33 companies. Funding totals conflict across aggregators, so ranges are shown. "Pricing" is only filled in where we found it; most enterprise vendors are quote-only.

### 3.1 Summary table

| # | Company | HQ / founded | Funding / scale | What they do | Target verticals | Model & pricing (INR) | Known customers | Strengths | Weaknesses |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **Wobot.ai** (Wobot Intelligence) | Gurugram / New York; ~2017 [K] | US$2.5–5.8M (Sequoia/Peak XV Surge led) [S]; est. ~US$11.6M revenue, ~110 staff (3rd-party) [S] | Cloud SaaS turning existing CCTV into SOP/ops checklists | QSR, retail, fitness, hospitality, facilities | SaaS: **US$40/location/month (≈₹3,500) incl. up to 4 cameras; US$9.99/camera/month (≈₹880)** [S] | Rebel Foods, Cult.fit, Kitopi, IRCTC, Max Estates; US chains [S] | Strong productised SaaS, global revenue, camera-agnostic | Priced in USD for the global market; ops focus, not security; little dealer channel in India |
| 2 | **Staqu Technologies (JARVIS)** | Gurugram; ~2015 [K] | ~US$1.5–2.1M; ₹11 Cr pre-Series A 2022 (Mount Judi, SIS, IAN) [S]; **FY25 revenue ₹19.6 Cr (+41%), loss ₹1.1 Cr** [S] | JARVIS video + audio analytics; Trinetra / Crime GPT for UP Police; Jarvis GPT for retail | Police / government, retail, security services | Enterprise licence / SaaS; quote-based | UP Police (9 state departments), Raymond (1,400 stores), distributed via INTIN [S] | Government credibility, GenAI search, SIS (guarding giant) as investor | Modest revenue; government dependence; no jewellery-specific proof found |
| 3 | **Videonetics** | Kolkata; 2008 [K] | Florintree PE stake 2023; est. ~US$11.6M revenue 2024 (Latka, unverified) [S] | VMS + AI analytics (ITMS, ANPR, FRS); Videonetics-on-Cloud | Smart cities, police, airports, rail, BFSI, enterprise | Perpetual licence via system integrators (SIs); cloud subscription [S] | Many Indian smart cities [K]; "#1 VMS in India" per Omdia 2025 (company claim) [S] | Indigenous VMS, deep integrations, government trust | Government/tender-heavy; heavyweight for SMB |
| 4 | **Uncanny Vision → Eagle Eye Networks** | Bengaluru (Kerala roots) | **Acquired Sept 2021** by Eagle Eye (Austin) [S] | ANPR, edge AI; now EEN's India R&D | Parking, traffic, global cloud VMS | Sold via EEN global cloud VMS | EEN global base | Best-in-class ANPR (EEN benchmark) [S] | Mostly serves global EEN rather than Indian SMB |
| 5 | **AllGoVision** | Bengaluru; since 2009 [S] | Undisclosed | Video analytics software (50+ analytics), VMS plug-ins (Milestone etc.) | Traffic, city, buildings, enterprise | Licence per channel via SIs / VMS partners | Global SI channel [S] | Mature, VMS-integrated, export-oriented | Older brand; analytics-as-plugin, not SMB SaaS |
| 6 | **Graymatics** | Singapore HQ, Bengaluru office; 2011 | US$0.4–8M (conflicting) [S] | Cloud/edge video analytics, predictive events | Smart city, telco, enterprise | Licence / platform; SG distribution via YY Group (Dec 2025) [S] | Quantela (strategic investor) [S] | Broad model library | Unclear traction; funding ambiguity |
| 7 | **Vehant Technologies** | Noida; 2005 [S] | **US$9M NCDs from True North (Jan 2025)**; IPO targeted 2026; FY23 rev ₹73–74 Cr; FY24 ₹166 Cr (unverified) [S] | Under-vehicle scanners, X-ray, TrafficMon, OKEAN AI video platform | Aviation/security screening (60%), traffic (30%), enterprise analytics (10%) [S] | Hardware + software projects | Airports, city traffic police [S] | Profitable, hardware moat, government trust | Enterprise analytics only about 10% of revenue; not an SMB player |
| 8 | **Agrex.ai (AIVIS)** | New Delhi | ~US$110K / bootstrapped [S] | Retrofit retail & logistics video analytics; **dedicated jewellery-store pages** | Retail, **jewellery chains**, supermarkets, logistics | Quote-only; "live in 3–5 days, no long-term contract" [S] | Supermart case study; unnamed pan-India logistics provider [S] | Closest to our wedge (jewellery + logistics); fast deployment | Small, thin funding; marketing-led; unclear scale |
| 9 | **Pixuate** (Cocoslabs) | Bengaluru | US$1M seed 2021 (SucSEED; Mumbai Angels, CIIE) + TDB debt [S] | Video analytics + face recognition | Pharma, **logistics**, oil & gas, food | Enterprise licence | L&T, Unilever, ITC, BigBasket [S] | Blue-chip logos, logistics experience | No funding news since 2021–22; scale unclear |
| 10 | **Detect Technologies (T-Pulse)** | Chennai; ~2016 (IIT-M) [K] | US$12M (2021, Accel) + **US$28M Series B (2022, Prosus)** [S] | T-Pulse: industrial HSE video AI + drones/sensors | Oil & gas, metals, chemicals, ports | Enterprise SaaS per site | Vedanta (global deployment 2025) [S] | Large-enterprise HSE leader | Heavy-industry focus; expensive for SMB |
| 11 | **Ripik.ai** | Noida [K]; 2021 [S] | Accel + Venture Highway (2022); **FY25 revenue ₹23.5 Cr (+92%)** [S] | Computer-vision "agents" for process/quality | Steel, cement, chemicals | Enterprise outcome-based SaaS | Large steel/cement plants [K] | Strong ROI story, growing fast | Adjacent (process industry), not CCTV security |
| 12 | **Frinks AI** | Bengaluru; 2020 | **US$5.4M pre-Series A (May 2025, Prime VP)**; total US$6.25M [S] | No-code vision AI for quality inspection; >1,000 lines claimed | Auto, consumer goods, building materials, med devices | Per-line licence / SaaS | — | Well-funded, manufacturing depth | Adjacent; dedicated cameras, not CCTV retrofit |
| 13 | **Awiros** | Gurugram | **US$7M Series A (2022, Inflexor, Exfinity)**; Panasonic accelerator 2025 [S] | Video intelligence OS + app marketplace | Smart city, enterprise, industrial | Platform licence / app store | Government/smart-city [K] | "Android for CCTV" marketplace concept | Platform play; long sales cycles |
| 14 | **Assert AI** | Mumbai | US$2M + **US$4M Series A (Apr 2024)**; **FY25 revenue ₹8.2 Cr (+46%)**; 18 new enterprise clients in 2025 [S] | Video analytics platform (Pratham); Falcon warehouse inventory tool | **Ports, logistics, manufacturing**, banks/ATMs, retail | Enterprise SaaS | Leading Indian ports [S] | Logistics/ports focus; growing | Small revenue; enterprise only |
| 15 | **Tangoeye** | Chennai; 2017–18 | ~US$0.7–1.3M; **acquired by Lenskart (Oct 2023)** [S] | Retail video analytics, SOP compliance | Retail chains | SaaS per store | Lenskart; ~2,000 stores [S] | Proven multi-store retail | Now captive to Lenskart |
| 16 | **Innefu Labs (AI Vision)** | Delhi; 2010 [S] | Claims **US$30M Series B** (self-reported) [S] | Face recognition and video analytics, OSINT | Law enforcement, defence, enterprise | Government projects | Delhi Police [S] | Deep government/defence relationships | Reputational/privacy controversy (Amnesty, Pulitzer reporting) [S] |
| 17 | **Mikshi AI (Mantra Softech)** | Ahmedabad (inferred) [S/E]; Mantra est. 2006 | Part of biometric firm Mantra | AI analytics over existing IP cams/NVRs; edge or cloud; **logistics dock monitoring**, shoplifting detection [S] | Retail, logistics, manufacturing, education, smart city | VSaaS; pricing not published | — | Biometric-channel reach, broad use-case catalogue | Broad and generic; unclear depth |
| 18 | **Enalytix** | India (2025 profile) | Not disclosed | AI layer on CCTV "giving cameras a voice" | Healthcare, retail, logistics (in development) [S] | — | — | Early mover in alerts-first UX | Very early |
| 19 | **VOGIC AI** | India | Not disclosed | Index and search CCTV/drone footage [S] | Corporates, government | — | — | Video search niche | Early |
| 20 | **Quantum Sharq** | Vellore, TN; 2023 | Not disclosed | Quantum Vision X retrofit for existing CCTV (faces, intrusion, tamper) [S] | SMB / institutions | — | — | Regional, low-cost | Tiny |
| 21 | **LogicLens** | Bengaluru | Qi Ventures seed [S] | Video AI for predictive maintenance | Manufacturing, logistics, infra | — | — | — | Early |
| 22 | **Controlytics AI** | India | — | Forklift collision avoidance, pedestrian detection [S] | Warehouses, factories | Hardware + software | — | Warehouse safety niche | Hardware-bound |
| 23 | **Slinai** | Bengaluru | — | Cloud AI camera analytics | SMB/enterprise | **₹1,499 / ₹2,999 / ₹5,999 per camera/month; free 1-camera trial** [S] | — | Public INR price list (rare) | High price relative to SMB willingness to pay |
| 24 | **Visu.ai** | Chennai [K] | Founded by TenderCuts founder [S] | Real-time retail theft detection [S] | Retail | — | — | Operator-founder | Early |
| 25 | **CP PLUS (Aditya Infotech)** | Noida/Delhi; listed Aug 2025 | ₹1,300 Cr IPO; **~20–21% market share** (25% brand) [S] | Cameras/NVRs; **CP PLUS AI** (ANPR, people count, heat-map, face) from FY25; **Qualcomm edge-AI alliance (Dec 2025, rollout 2026)** [S] | Everything (massive dealer network) | Hardware margin; AI bundled | Mass market | Distribution reach, brand trust, certified models (45 STQC models) [S] | **>80% supply from Dahua** (pre-rule) [S]; AI features generic; dealer-first UX |
| 26 | **Prama (Prama Hikvision India)** | Mumbai (Vasai plant) | JV 42:58 Prama:Hikvision (2018) [S] | Indian-branded Hikvision-lineage cameras; **most STQC models (58)** [S] | All | Hardware | — | Hikvision tech under an Indian brand; certified | Political and regulatory risk from Hikvision linkage |
| 27 | **Matrix Comsec** | Vadodara; ~1991 [K] | Est. ₹150 Cr revenue FY22 (Craft, unverified) [S] | SATATYA cameras + SAMAS VMS; STQC/IoTSCS-ER certified; **Yotta partnership for AI cloud surveillance (Jul 2026)** [S] | Enterprise, government (GeM) | Hardware + VMS licence | NSE IT (case study) [S] | Fully Indian R&D, GeM-listed | Enterprise-centric; analytics generic |
| 28 | **Sparsh (Samriddhi Automations)** | Noida; 2002 | Revenue n/a [S] | Indian CCTV maker, "first" STQC full-range; Securi-Tech AI stack [S] | Government, enterprise, retail expansion | Hardware + software | — | Made in India, certified (43 models) [S] | Smaller dealer reach than CP PLUS |
| 29 | **Honeywell India** | Bengaluru/Gurugram ops | MNC | Made-in-India 50 Series cameras with AI analytics (2025); Advanced Analytics (FRS/LPR) [S] | Enterprise, smart city (Bengaluru Safe City) [S] | Project pricing | Bengaluru Safe City [S] | Brand, enterprise integration | Premium; not SMB |
| 30 | **Godrej Security Solutions (Godrej Enterprises)** | Mumbai | Conglomerate | Safes, vaults, **SmartFog, AccuGold (jewellers)**; BIS-ER certified smart cameras (2026) [S] | **Jewellers**, BFSI, homes | Hardware sale + AMC | Jewellers/BFSI (brand) | **Trusted brand with jewellers** (safes, gold testing) | Analytics not a core strength; potential partner |
| 31 | **TRASSIR** (foreign, active in India) | Operates in India (Russian origin) [K] | — | VMS + AI; **Mumbai jewellery showroom case study (2026)** [S] | Retail, jewellery | Licence + hardware | Leading jewellery retailer (unnamed) [S] | Jewellery reference in India | Foreign; dealer depth unknown |
| 32 | **Airtel Xsafe** | Telco | — | Consumer/SOHO cloud cameras, AI person detection, 7-day cloud [S] | Homes, small shops | **₹999/yr first camera, ₹699/yr add-on; cameras ₹2,499–4,499** [S] | — | Telco distribution, price anchor | Basic; not business analytics |
| 33 | **Yotta (Drishticam)** | Mumbai (data centres) | Hiranandani group [K] | Cloud AI surveillance platform-as-a-service; partner of Matrix [S] | Enterprise, government | VSaaS | — | Indian data-residency hosting | Infra player, not vertical apps |

**Dropped or not verified:**
- Tiger Analytics, Infinite Uptime, Lenskart (except as Tangoeye's owner), Gnani, Sensegrass, Ultrahuman, Tvarit: not CCTV video analytics.
- Paravision, IntelliSee, Zippin: foreign, with no material India CCTV-SaaS presence found.
- Faceopen, Cogniphy, Vizzbee, Spotr: not verified within this pass; search returned nothing reliable.

**Distribution layer [E]:** system integrators and dealers (local CP PLUS/Prama/Hikvision dealers, e.g. those listing on IndiaMART) increasingly resell "AI" as NVR features or as white-labelled VSaaS (several IndiaMART listings sell "video analytics" as a service [S]). They are channel partners or competitors depending on how you price.

### 3.2 Competitive map [E]

```
                     Enterprise / Govt
                          ▲
   Videonetics, Vehant,   │   Detect, Ripik, Frinks
   Innefu, Staqu-Govt,    │   (industrial ROI)
   Awiros, AllGoVision,   │
   Honeywell              │   Assert AI (ports/logistics)
 Security ◄───────────────┼───────────────► Operations / ROI
   CP PLUS AI, Prama,     │   Wobot, Tangoeye, Staqu JARVIS
   Matrix, Sparsh, Godrej │   Agrex AIVIS, Mikshi
   (bundled "free" AI)    │
   Airtel Xsafe           │   ← WHITE SPACE: SMB jeweller +
                          ▼     mid-size warehouse, dealer-sold,
                       SMB / MSME   WhatsApp-native, ₹-priced
```

---

## 4. Pricing in India (INR)

### 4.1 What a shop or warehouse already spent on CCTV

| Item | Typical range | Source |
|---|---|---|
| 4-camera analog/HD kit incl. DVR, HDD, cabling, install | **₹8,000–16,500** (CP PLUS 4-cam kit on IndiaMART ₹13,500–16,500, Oct 2025) | [S] |
| 4-camera IP kit incl. NVR | **₹15,000–30,000** | [S] |
| 8-camera system (8-ch DVR, 2TB, SMPS, cable, labour) | **₹25,000–55,000** | [S] |
| Analog camera unit / HD-TVI unit | ₹1,200–2,500 / ₹2,500–4,000 | [S] |
| Installation labour | **₹300–600/camera** (IndiaMART), ₹400–1,500/camera (guide) | [S] |
| Typical jewellery shop (12–24 cameras incl. counters, safe, entrance, outdoor; 30-day retention) | **₹80,000–3,00,000** | [E] |
| Mid-size warehouse (50k–200k sq ft, 32–96 IP cameras, PoE switches, NVRs, poles) | **₹6–25 lakh** | [E] |
| Post-ER price effect | **+15–20%** on certified cameras (single source) | [S] |

### 4.2 Annual maintenance contracts (AMC)

- Listed AMC rates: **₹350/unit (HD/DVR) and ₹500/unit (IP/NVR) per year**. Other listings run from **₹250–650/camera/year**, with parts often extra [S].
- One vendor claims AMC is **20–45% of invoice value** [S]. That is high; **8–15% of hardware value a year** is a more typical comprehensive AMC in our estimate [E].
- **Implication [E]:** the jeweller already pays an AMC of **₹5k–20k a year** to a dealer. An AI subscription framed as an "AMC upgrade" (health monitoring plus alerts) fits an existing budget line.

### 4.3 Cloud and AI analytics subscriptions observed

| Offer | Price | Notes | Source |
|---|---|---|---|
| Airtel Xsafe (consumer cloud cam) | ₹999/yr first camera, ₹699/yr add-on (≈₹58–83/month) | 7-day cloud, person detection | [S] |
| Basic cloud recording (VSaaS) | **₹150–300/camera/month**; annual plans ≈₹3,500/camera | — | [S] |
| Analytics-enabled VSaaS (India) | **₹800–850/camera/month** | Integrator estimate (asmag) | [S] |
| Slinai | ₹1,499 / ₹2,999 / ₹5,999 per camera/month | List price | [S] |
| Wobot | US$40/location/month (≈₹3,500, up to 4 cams); US$9.99/camera/month (≈₹880) | Global list price | [S] |
| Agrex, Assert, Mikshi, Staqu, Videonetics | Quote-only | Enterprise | [S] |

### 4.4 India vs global willingness to pay [E]

- US retrofit-AI vendors (Spot AI, Coram, Verkada-type) typically charge about **US$20–60/camera/month**, or US$200–600/camera/year in licences. Wobot's US$9.99 is already a "cheap" global price.
- In India:
  - **Enterprise chains** will pay **₹300–900/camera/month** (≈US$3.5–10) for proven ops ROI.
  - **SMBs (single jeweller, local warehouse)** anchor on **₹500–2,500 per site per month** total, roughly what they pay for a broadband line, a security guard's daily wage, or a Tally/Vyapar subscription.
  - **Government** pays per project, often through bundled hardware.
- So **per-camera pricing fails in SMB India**. Per-site flat pricing with tiers by cameras (e.g. "up to 8 / 16 / 32 cameras") and annual prepaid discounts works better.

**Suggested test price points [E]:**

| Customer | Price | Why |
|---|---|---|
| Single jewellery shop, ≤16 cameras | **₹1,499–2,999/month**, or **₹14,999–29,999/year** prepaid | — |
| Jewellery chain, per store | **₹2,500–5,000/month** + one-time onboarding of ₹5k–15k | — |
| Warehouse, per site | **₹5,000–25,000/month** depending on cameras and use cases (safety, dock, pilferage) | Can justify on a single prevented incident |
| Edge box (if needed for analog/offline sites) | **₹15k–40k one-time**, or bundled into a 24–36-month contract | — |

Monthly payments stay under the **₹15,000 UPI AutoPay no-extra-authentication limit**, so recurring collection is frictionless [S].

### 4.5 Channel economics [E]

- No authoritative data on dealer margins was found [S]. One brand's franchise pitch claims **40% distributor margin** [S].
- **Market practice [E]:**
  - distributor about 5–10%;
  - dealer/installer about **15–30% on hardware**;
  - installers earn their real money on labour, cabling and AMC.
- To motivate dealers, an AI SaaS likely needs **20–30% recurring revenue share for year 1** (some vendors give 30–40%) plus a one-time install/activation fee the dealer keeps (₹1k–5k/site).

---

## 5. Regulation

### 5.1 CCTV Essential Requirements (ER) and STQC certification

- **What it is:**
  - MeitY's 6 March 2024 notification set security requirements under the Public Procurement (Make in India) order.
  - A **9 April 2024 amendment to the Compulsory Registration Order (CRO)** applied the **Essential Requirements (ER:01)** to CCTV cameras registered under **IS 13252 (Part 1):2010** with BIS [S].
- **Testing:**
  - Done by STQC-supervised labs against ER [S].
  - Covers secure boot, no hard-coded credentials, encrypted communication, vulnerability testing, and supply-chain disclosure of component/chipset/firmware origin [S/K].
  - **Source code must be submitted and verified where proprietary network protocols are used** [S].
  - Series guidelines apply to both CRO and PPO routes. STQC is pushing applicants to do IoTSCS PPO certification together with CRO testing (letter of 18 Dec 2025) [S].
- **Timeline:** first effective 9 Oct 2024; extended to **9 April 2025**. Widely reported enforcement against uncertified internet-connected cameras from **1 April 2026** [S]. Analog / non-networked cameras are generally out of scope [S].
- **Effect on Chinese brands:**
  - Reports say certification has not been granted for products with Chinese-origin chipsets/firmware. This is a de facto exclusion of **Hikvision, Dahua and TP-Link brands** [S].
  - Chinese brands held about **one-third** of the market before [S].
  - An Aug 2026 snapshot of the STQC portal reportedly lists **196 certified models across 7 brands**: Prama 58, CP PLUS 45, Sparsh 43, Matrix 36 [S].
  - **CP PLUS's historical >80% Dahua supply dependence** is a risk flagged in its IPO [S].
  - Price impact is estimated at +15–20% [S].
- **What it means for us [E]:**
  1. A retrofit software layer is **not** a "CCTV camera" and does not itself need ER/BIS registration. **If you ship an edge box with a camera module, or sell cameras, you do.** Verify with a certification consultant.
  2. Customers moving to certified IP cameras (2025–2028 replacement cycle) is a natural trigger for adding analytics.
  3. A "made-in-India, Indian-hosted, ER-aligned" security posture (no Chinese cloud, no P2P) is a selling point to enterprises and government-adjacent buyers.
  4. The installed base of Hikvision/Dahua DVRs and NVRs keeps running in shops. Your product should still support it via RTSP/ONVIF.

### 5.2 DPDP Act 2023 and DPDP Rules 2025

- **Status:**
  - Rules notified **13/14 November 2025** [S].
  - Data Protection Board provisions took effect immediately.
  - **Consent Managers from 13 Nov 2026.**
  - **Most obligations (notice, consent, security safeguards, breach reporting, retention, rights) from 13 May 2027** [S].
  - The older SPDI Rules (2011) continue in the interim [S].
- **Penalties:** up to **₹250 crore** for security-safeguard failures; ₹200 crore for breach-notification or children's-data violations; ₹50 crore for others. Penalties apply per instance [S].
- **CCTV implications [E unless marked]:**
  - Video of identifiable people is "digital personal data" once digitised and processed. The DPDP Act has **no separate "sensitive/biometric" category**, unlike GDPR [K]. Facial templates are still personal data, and higher-risk processing invites scrutiny.
  - **Employees:** Section 7(i) allows processing "for the purposes of employment or those related to safeguarding the employer from loss or liability" **without consent** [S]. That covers staff-theft monitoring in jewellery shops and safety monitoring in warehouses. Whether a notice is still required is debated [S]; best practice is a written CCTV policy given to staff.
  - **Customers / visitors:**
    - Theft prevention could arguably fit other legitimate uses only narrowly.
    - **Practical route: conspicuous multilingual signage + short privacy notice (QR) + purpose limitation + defined retention (e.g. 30–90 days).**
    - **Avoid default face recognition of customers.** Make it opt-in, limited to staff or a watch-list, with documented purpose.
    - Jewellers often want "repeat suspicious visitor" alerts. That is the highest-risk feature legally and reputationally (see the Innefu controversy) [S].
  - **Role of the startup:** the shop or warehouse is the **Data Fiduciary**; the SaaS vendor is a **Data Processor**. You need a data-processing agreement, security safeguards (encryption, access logs), breach notification support, and deletion on contract end.
  - **Cross-border:** the DPDP Act allows transfers except to blacklisted countries [K]. Sectoral rules (RBI for BFSI) and government buyers expect **India-hosted data**. Host video and metadata in Indian regions (AWS Mumbai/Hyderabad, Azure Pune, Yotta, etc.) as a default selling point.
  - **Constitutional backdrop:** Puttaswamy (2017) recognises privacy as a fundamental right, with a proportionality test for state surveillance [K]. It mainly affects government deployments.

### 5.3 BIS and other rules

- **BIS CRS registration (IS 13252)** applies to CCTV cameras and recorders [S]. Software is not covered. Any hardware you ship (edge box) may need BIS/CRS for its power supply or IT-equipment category, and WPC approval if it has Wi-Fi/4G [K].
- **GeM listing** requires Make-in-India content and certification for government sales; Matrix is GeM-listed [S].

### 5.4 Jewellery-specific police and insurance requirements

- **Police orders and advisories:**
  - **Ahmedabad:** commissioner's notification made CCTV mandatory for jewellers [S].
  - **Hyderabad (Nov 2025):** 24×7 CCTV on entrances, counters, safes, storage, trial rooms, cash counters and periphery; staff background checks; police intimation before festive sales [S].
  - **Kolkata:** high-quality CCTV, armed guards, two-tier entry [S].
  - **Balasore, Odisha (2024):** **cloud-storage CCTV**, staff verification [S].
  - **Jammu (2025):** mandatory after a 1.5 kg gold robbery [S].
  - **Karnataka:** guidelines covering gold/diamond stores [S].
- **Insurance:** New India Assurance's **Jewellers' Block Policy** expects watchmen, burglary alarms and CCTV, plus proper books to substantiate losses [S].
- **Opportunity [E]:**
  - An insurer-recognised "monitored" status (off-site backup, tamper/offline alerts, after-hours intrusion) could support premium discounts. That is worth a partnership conversation with insurers and jewellers' associations such as the GJC and city associations.
  - **Footage that survives a robbery (cloud/off-site backup) is a concrete compliance and claims feature.** Robbers routinely take the DVR [K].

---

## 6. Go-to-market realities in India

1. **The dealer/installer channel owns the customer.** SMB CCTV is bought from a local dealer who installs, does AMC, and is called when "camera band hai". Fragmented installers dominate, at roughly **20,000–50,000+ across India** [E]. OEMs (CP PLUS, Prama, Matrix, Sparsh) reach them via distributors, dealer meets and loyalty schemes [K]. **Implications [E]:**
   - give dealers a recurring share and an install fee;
   - make activation a 15-minute phone-app flow that works with CP PLUS/Hikvision/Dahua/Prama DVRs (RTSP/ONVIF/P2P quirks);
   - provide co-branded "AI-protected" door stickers.
2. **How MSMEs buy [E]:**
   - The owner decides, often with a son or nephew who is the tech user.
   - The decision is often triggered by an incident (theft nearby, police notice, festive season) or by peers in the trade association.
   - Owners want a free trial and visible "proof" in the first week (e.g. a WhatsApp clip of the shutter opening at night).
   - They prefer annual payment at Diwali/Akshaya Tritiya for jewellers, negotiate hard, and distrust long contracts. Agrex markets "no long-term contract" for this reason [S].
3. **WhatsApp is the interface.**
   - India has 500M+ WhatsApp users and an estimated **15M+ active WhatsApp Business users**, with MSMEs the fastest-growing segment [S].
   - Meta added payments, calling and business AI to WhatsApp Business in India (Sept 2025) [S].
   - **Alerts should arrive as WhatsApp messages with a 5–10s clip/snapshot and one-tap actions** ("Call guard", "Mark false alarm") [E].
   - WhatsApp Business API costs (utility/authentication template pricing) must be modelled into COGS [E].
4. **Language.** Alert text and voice notes should be in Hindi, Gujarati, Marathi, Tamil, Telugu, Kannada, Bengali and Malayalam. These match the jewellery clusters: Gujarat, Maharashtra, Tamil Nadu, Kerala, West Bengal, Rajasthan, UP, Telangana [E]. A simple daily "kal ka summary" voice note is differentiating [E].
5. **Power and internet reliability [E]:**
   - Shops lose power and broadband, and DVRs reboot.
   - Design for **edge-first inference with store-and-forward**; a 4G fallback (a ₹200–400/month SIM) for critical alerts; **"camera offline / tamper / HDD full / time-drift" alerts**. These often deliver the first value, because dealers' AMC rarely catches them.
   - Cloud-only analytics of 16 streams is unaffordable on SMB uplinks. Send events, not video.
6. **Payments.**
   - UPI AutoPay works for monthly SaaS up to **₹15,000 per debit without re-authentication** [S].
   - Larger annual invoices need AFA or bank transfer.
   - Enterprises (3PLs, chains) pay by invoice, with **45–120 day terms** and GST at 18% [E/K].
   - Offer a GST invoice from day one; SMBs want input credit [E].
7. **Trust [E]:**
   - Owners fear footage leaking to staff or competitors, "Chinese cloud", and vendors disappearing.
   - Counter this with India hosting, local support numbers, dealer presence, references from the local association, and a clear "your data stays yours" privacy page.
   - Post-ER, "Indian & certified-compatible" messaging helps.
8. **False alarms kill adoption [E].** Night-time intrusion alerts triggered by cats, lights or headlights get muted within a week. Tuned, per-site thresholds and a human-review option (a small Indian monitoring-centre partner) can be a premium tier.
9. **Logistics GTM differs [E].** Buyers are 3PL ops heads, EHS managers and the security vendor (often a guarding company such as SIS/G4S/Securitas, the type of firm that invested in Staqu [S]). Sell per-site pilots tied to KPIs: dock turnaround, PPE violations, incidents, pilferage. Expect 3–9 month cycles and paid pilots of ₹50k–2 lakh. Developers of Grade A parks are a partner channel.

---

## 7. Why Indian players struggle or fail, and the gaps

### 7.1 Failure patterns

1. **Unpaid PoC treadmill.** Risk-averse procurement forces free pilots; fewer than 20% of Indian AI startups go from pilot to production [S]. CCTV analytics is especially pilot-prone because "accuracy on our cameras" must be proven site by site [E].
2. **Government dependence.** Tenders are lumpy, payments slow, there are L1 price wars, and SI middlemen take margin. Videonetics, Vehant, Staqu and Innefu have done well here, but revenues stay modest (Staqu ₹19.6 Cr FY25) [S].
3. **Thin SMB price ceiling and no channel.** Direct sales to single shops cost more than they earn; dealer-channel incentives are rarely designed in [E].
4. **OEM bundling.** CP PLUS AI, Matrix + Yotta, Sparsh Securi-Tech and Honeywell 50 Series ship "free" line-crossing, intrusion, face and ANPR on the camera/NVR [S]. That sets a reference price near zero for generic analytics [E].
5. **Camera heterogeneity and poor footage.** Low-resolution analog, bad angles, IR at night and DVR codec quirks lead to model drift and high support cost [E].
6. **Going global early.** The best teams sold out or exported: Uncanny Vision to Eagle Eye, Tangoeye to Lenskart, and Wobot is US-priced [S]. That leaves the Indian SMB market under-served [E].
7. **Funding drought for "CCTV AI".** Most players raised under US$10M, and many have no rounds since 2021–22 (Pixuate, Ripik's last disclosed round, Graymatics) [S]. Only industrial (Detect, Frinks) and hardware-heavy (Vehant) players attracted larger cheques [S].
8. **Privacy and reputation risk** around face recognition (Innefu, police FRS deployments) makes enterprise legal teams wary [S].

### 7.2 White space for this startup [E]

1. **Jewellery security-plus-ops for the 3.5–5 lakh-store long tail and the top 500 chains.** Use cases:
   - counter "tray-out" and dwell monitoring and staff-handling SOP;
   - safe/strongroom access outside hours;
   - shutter/after-hours intrusion;
   - DVR-tamper and camera-offline alerts;
   - off-site encrypted event backup (police and insurance requirement);
   - festive-season crowd alerts;
   - footfall-to-bill conversion for chains.

   Price it per store, sell it through dealers and jeweller associations, and alert via WhatsApp in local languages. Agrex and TRASSIR show demand, but nobody owns the channel [S/E].
2. **Mid-market warehouses (50k–300k sq ft) run by 3PLs and manufacturers.** Use cases: dock utilisation, vehicle in/out and turnaround, PPE and forklift proximity, perimeter and after-hours intrusion, pilferage at loading. Detect and Ripik are too heavy and expensive, and Wobot is ops/QSR-focused. Assert, Agrex and Mikshi are present but small [S].
3. **"Works with what you have."** The base is mixed: legacy Hikvision/Dahua DVRs plus newly certified CP PLUS/Prama/Matrix/Sparsh NVRs. Being vendor-neutral is a moat against OEM-locked AI [E].
4. **Edge-first, India-hosted, DPDP-ready by design.** Ship notice templates, signage kits, retention controls, staff-policy templates and DPAs as part of the product. Compliance becomes a feature before the May 2027 deadline [E].
5. **System-health monitoring as the free hook.** Most SMB systems silently fail (HDD dead, camera offline). A free "CCTV health on WhatsApp" tier sold via dealers creates the install base for paid AI [E].
6. **Insurance and police partnerships.** Insurers (jewellers' block policies) and city police with cloud-CCTV advisories could validate, refer or subsidise the product [E].

### 7.3 Open questions to validate in interviews [E]

- Will a single-store jeweller pay ₹1,500–3,000/month, and who in the shop acts on alerts?
- What share of jeweller and warehouse DVRs expose usable RTSP streams at acceptable resolution?
- Will dealers accept a 20–30% recurring share versus a one-time margin?
- Will insurers give premium credit for monitored or off-site-backed CCTV?
- Which jewellery-specific behaviours (tray swaps, sleight-of-hand) can current models detect reliably from typical overhead counter cameras?

---

## 8. Sources

**Market size**
- MarketsandMarkets — India Video Surveillance: https://www.marketsandmarkets.com/Market-Reports/geography/video-surveillance-market/India
- MarketsandMarkets — India Video Analytics: https://www.marketsandmarkets.com/Market-Reports/geography/intelligent-video-analytics-market/India
- Mordor Intelligence — India Video Surveillance: https://www.mordorintelligence.com/industry-reports/india-video-surveillance-market
- Credence Research — India CCTV: https://www.credenceresearch.com/report/india-cctv-market
- IMARC — India Video Surveillance Systems: https://www.imarcgroup.com/india-video-surveillance-systems-market
- IMARC — India CCTV: https://www.imarcgroup.com/india-cctv-market
- IMARC — India Video Analytics: https://imarcgroup.com/india-video-analytics-market
- Ken Research — India Electronic Security: https://www.kenresearch.com/industry-reports/india-electronic-security-market.md
- Research and Markets — India CCTV: https://www.researchandmarkets.com/reports/5239602/india-cctv-market-growth-trends-covid-19
- Market Research Future — India Video Surveillance Systems: https://www.marketresearchfuture.com/reports/india-video-surveillance-systems-market-20720
- Mobility Foresights — India Video Analytics: https://mobilityforesights.com/product/india-video-analytics-market
- Bonafide Research — India Video Analytics: https://www.bonafideresearch.com/product/6507490406/india-video-analytics-market
- Next Move Strategy Consulting — India AI CCTV: https://www.nextmsc.com/report/india-ai-cctv-market
- US ITA — India Security & Video Surveillance: https://www.trade.gov/market-intelligence/india-security-video-surveillance-systems

**Installed base**
- Factly — police CCTV (BPR&D): https://factly.in/of-all-the-cctv-cameras-available-to-the-police-in-india-64-in-telangana
- Wikipedia — Mass surveillance in India: https://en.wikipedia.org/wiki/Mass_surveillance_in_India
- Comparitech — Most surveilled cities: https://www.comparitech.com/vpn-privacy/the-worlds-most-surveilled-cities/
- Inc42 — Delhi, Chennai most surveilled: https://inc42.com/buzz/delhi-has-most-cctv-cameras-per-square-mile-in-world

**Verticals**
- Knight Frank — India Warehousing H1 2026: https://content.knightfrank.com/research/3131/documents/en/india-warehousing-market-report-h1-2026-12992.pdf
- JLL — India's Industrial Real Estate Evolution: https://www.jll.com/en-in/insights/indias-industrial-real-estate-evolution
- IANS — Warehousing stock 610M sq ft: https://ianslive.in/indias-warehousing-stock-reaches-610-million-sq-ft-in-2025-tier-2-cities-witness-boom--20260205114255
- Upstox — India's warehouse economy: https://upstox.com/news/upstox-originals/latest-updates/beyond-homes-and-offices-decoding-the-rise-of-india-s-warehouse-economy/article-202020/
- World Gold Council — India jewellery market structure: https://www.gold.org/goldhub/research/jewellery-market-structure-india-gold-market-series
- Editorji / Art of Jewellery — Top 100 retailers (3.5 lakh+): https://www.editorji.com/business-news/indias-top-100-jewellery-retailers-1779690467503
- Deccan Herald — jewellery retail sector: https://www.deccanherald.com/business/economy/indias-jewellery-retail-sector-surges-by-30-billion-in-6-years-report-3073959

**Companies**
- Wobot pricing: https://wobot.ai/pricing
- Wobot — Business Standard (Sequoia round): https://business-standard.com/article/companies/ai-powered-video-analytics-platform-wobot-raises-2-5-mn-from-sequoia-120080401581_1.html
- Wobot — CB Insights: https://www.cbinsights.com/company/wobot-intelligence/financials
- Wobot — YesPress: https://yespress.io/wobot-ai
- Staqu — Entrepreneur (₹11 Cr): https://india.entrepreneur.com/news-and-trends/staqu-raises-inr-11-crore-in-pre-series-a-funding-led-by/425700
- Staqu — Raymond 1,400 stores: https://cxotoday.com/media-coverage/raymond-integrates-staqus-jarvis-for-real-time-customer-analytics-and-better-crm-in-1400-stores/
- Staqu — FY25 financials: https://inc42.com/company/staqu/financials/
- Staqu — FY25 financials: https://www.indianstartuptimes.com/?p=27849
- Staqu — Trinetra 2.0 / UP Police: https://analyticsindiamag.com/staqu-unveils-trinetra-2-crime-gpt-tool-with-up-police/
- Staqu — INTIN distribution: https://www.tribuneindia.com/news/business/intin-announces-jarvis-by-staqu-an-ai-complement-to-convert-your-existing-cctvs-into-sales-revenue
- Videonetics — Florintree stake: https://inc42.com/?p=415757
- Videonetics — #1 VMS (company claim): https://www.securityinformed.com/news/videonetics-1-vms-india-top-10-co-4403-ga-co-1589438370-ga.1762848563.html
- Videonetics — Latka: https://getlatka.com/companies/videonetics.com
- Videonetics — Dealroom: https://app.dealroom.co/companies/videonetics_technologies
- Uncanny Vision — YourStory (Eagle Eye acquisition): https://yourstory.com/2021/09/global-cloud-surveillance-company-eagle-eye-networks-acquire-ai-startup-uncanny-vision
- Uncanny Vision — Security Sales: https://www.securitysales.com/business/eagle-eye-networks-acquires-uncanny-vision/
- AllGoVision — Intel partner page: https://www.intel.com/content/www/us/en/partner/showcase/storefront/a5S3b0000016NcTEAU/allgovision-technologies-pvt-ltd.html
- AllGoVision — Milestone datasheet: https://www.milestonesys.com/globalassets/marketplace/uploaded-assets/0012000000oyqu8aad/allgovision_datasheet_videoanalytics_v4.0.pdf
- Graymatics — Entrepreneur: https://india.entrepreneur.com/en-in/technology/this-singapore-based-startup-is-unlocking-true-potential-of/373150
- Graymatics — Free Press Journal: https://www.freepressjournal.in/amp/business/graymatics-mulls-raising-20-mn-by-2022-end-to-scale-up-biz-growth
- Graymatics — CB Insights: https://www.cbinsights.com/company/graymatics/financials
- Vehant — YourStory (US$9M True North): https://yourstory.com/2025/01/security-solutions-vehant-technologies-raises-funding-true-north
- Vehant — Goodreturns: https://www.goodreturns.in/news/vehant-technologies-raises-usd-9-mn-from-true-north-through-ncds-plans-ipo-by-2026-1397843.html
- Vehant — evolution (YourStory): https://yourstory.com/smbstory/vehant-technologies-evolution-security-tech-ai-scanning-systems
- Agrex.ai — jewellery page: https://www.agrexai.com/retail-video-analytics/jewellery-store-video-analytics/
- Agrex.ai — logistics page: https://www.agrexai.com/logistics-video-analytics/
- Agrex.ai — CB Insights: https://www.cbinsights.com/company/agrex-ai
- Agrex.ai — TechJockey: https://www.techjockey.com/detail/agrex-ai
- Pixuate — YourStory (US$1M seed): https://yourstory.com/2021/08/funding-alert-deeptech-video-analytics-platform-pixuate-sucseed-indovation-fund
- Detect Technologies — Business Standard (US$12M): https://business-standard.com/article/international/detect-technologies-raises-12mn-from-accel-elevation-capital-others-121063001839_1.html
- Detect Technologies — US$28M Series B: https://www.newswit.com/en/ig1nu2t8a0uy7qk1ka3barqeqmfgfaha
- Ripik.ai — FY25 revenue: https://www.indianstartuptimes.com/?p=27390
- Ripik.ai — Inc42 funding: https://inc42.com/company/ripikai/funding/
- Frinks AI — Entrepreneur: https://india.entrepreneur.com/news-and-trends/deep-tech-startup-frinks-ai-closes-usd-54-mn-round-led-by/492251
- Frinks AI — YourStory: https://yourstory.com/ai-story/manufacturing-ai-startup-frinks-ai-54-million-prime-ventures-partners/
- Awiros — YourStory (US$7M): https://yourstory.com/2022/09/funding-deeptech-startup-awiros-7m-inflexor-exfinity
- Assert AI — YourStory (US$4M Series A): https://yourstory.com/2024/04/assert-ai-secures-4-million-series-a-funding
- Assert AI — 2025 growth (Zawya): https://www.zawya.com/en/press-release/companies-news/assert-ai-reports-strong-growth-product-expansion-and-global-momentum-in-2025-b4dffed8
- Assert AI — Inc42: https://inc42.com/company/assert-ai/
- Tangoeye — Lenskart investment: https://yourstory.com/2020/10/funding-alert-lenskart-ai-video-analytics-startup-tango-eye
- Tangoeye — Lenskart acquisition: https://ts.yourstory.com/2023/10/lenskart-acquires-ai-driven-computer-vision-startup-tango-eye
- Innefu — AI Vision: https://innefu.com/ai-vision
- Innefu — Pulitzer Center: https://pulitzercenter.org/node/34994
- Innefu — Biometric Update: https://www.biometricupdate.com/202011/project-panoptic-launches-as-facial-recognition-use-by-delhi-police-expands
- Mikshi AI — home: https://mikshi.mantratec.com/
- Mikshi AI — logistics: https://mikshi.mantratec.com/Solutions/Logistics
- Mikshi AI — retail: https://mikshi.mantratec.com/Solutions/Retail
- Enalytix — YourStory: https://yourstory.com/2025/06/smart-eyes-cctv-startup-enalytix-camera-passive-video-alerts
- VOGIC AI — YourStory: https://yourstory.com/2025/02/video-intelligence-startup-vogic-ai-raw-cctv-drone-footage-searchable-actionable-insights
- Quantum Sharq / CCTV AI upgrade — ElectronicsForU: https://www.electronicsforu.com/news/existing-cctv-networks-got-an-ai-upgrade
- LogicLens — Tribune: https://www.tribuneindia.com/news/business/logiclens-a-video-analytics-ai-start-up-secures-funding-from-qi-ventures
- Controlytics AI — IndiaMART: https://m.indiamart.com/controlyticsai
- Slinai pricing: https://www.itechguides.com/products/slinai/
- Visu.ai — SiliconIndia: https://www.siliconindia.com/news/startups/nishanth-ravichandran-founder-of-tendercuts-launches-aidriven-analytics-startup-nid-235106-cid-19.html
- CP PLUS / Aditya Infotech — Chittorgarh IPO: https://www.chittorgarh.com/ipo/aditya-infotech-ipo/2036/
- CP PLUS / Aditya Infotech — Zerodha IPO: https://zerodha.com/ipo/415059/aditya-infotech/
- CP PLUS / Aditya Infotech — Business Today: https://www.businesstoday.in/markets/ipo-corner/story/aditya-khemka-of-cp-plus-makes-82-lakh-cameras-per-annum-now-aims-to-launch-rs-1300-crore-ipo-482925-2025-07-03
- CP PLUS / Aditya Infotech — ICICI Direct: https://www.icicidirect.com/stocks/aditya-infotech-ltd-share-price
- CP PLUS + Qualcomm — Qualcomm release: https://www.qualcomm.com/news/releases/2025/12/qualcomm-and-cp-plus-announce-first-of-its-kind-collaboration-to
- CP PLUS + Qualcomm — FoneArena: https://www.fonearena.com/blog/470896/cp-plus-qualcomm-ai-video-security-india.html
- Prama Hikvision JV — Business Standard: https://business-standard.com/article/companies/hikvision-bets-on-indian-security-systems-market-to-expand-mfg-footprint-118061900644_1.html
- Prama Hikvision JV — SecurityInformed: https://securityinformed.com/news/co-3425-ga-co-4122-ga.2620.html
- Matrix Comsec — STQC certification: https://www.matrixcomsec.com/news/matrix-network-cameras-achieve-iotscs-er-compliance-with-stqc-certification/
- Matrix Comsec — Yotta partnership: https://yotta.com/press-releases/matrix-and-yotta-partner-to-deliver-ai-powered-cloud-video-surveillance-for-modern-enterprises/
- Matrix Comsec — Craft: https://craft.co/matrix-comsec
- Sparsh — CXOToday: https://cxotoday.com/media-coverage/sparsh-becomes-the-first-indian-company-to-receive-stqc-certification-across-cctv-products/
- Sparsh — PR Newswire: https://www.prnewswire.com/in/news-releases/sparsh-cctv-leads-the-way-as-india-mandates-stqc-certification-for-all-cctv-products-302438276.html
- Sparsh — STQC certificate: https://stqc.gov.in/sites/default/files/2025-12/SAMRIDDHI%20005%20Certificate.pdf
- Honeywell — Made-in-India cameras: https://www.honeywell.com/in/en/press/2025/06/honeywell-launches-its-first-ever-cctv-camera-portfolio-made-in-india
- Honeywell — Bangalore Safe City: https://www.honeywell.com/in/en/press/2023/03/honeywell-successfully-launches-phase-one-of-bangalore-safe-city-project
- Godrej — SmartFog / AccuGold: https://www.deccanchronicle.com/business/in-other-news/090423/godrej-security-solutions-launches-smartfog-accugold-to-help-protect.html
- Godrej — BIS-ER certified cameras: https://www.godrejenterprises.com/newsroom/press-releases/godrej-enterprises-group-strengthens-customer-centric-security-with-bis-er-certified-range-of-smart-security-cameras-and-compliant-security-experiences
- TRASSIR — jewellery retailer case: https://in.trassir.com/cases/ai-powered-security-for-a-leading-jewellery-retailer/
- Airtel Xsafe — Airtel press release: https://www.airtel.in/press-release/09-2022/airtel-launches-xsafe-an-advanced-home-surveillance-solution
- Airtel Xsafe — DNA India: https://www.dnaindia.com/business/report-airtel-launches-advanced-home-surveillance-in-india-at-subscription-of-rs-999-per-year-2988603/amp
- Yotta Drishticam: https://yotta.com/?p=10478

**Pricing**
- asmag — India VSaaS pricing: https://www.asmag.com/showpost/35464.aspx
- Studiomatrx — Cloud CCTV cost India: https://www.studiomatrx.org/guides/cloud-cctv-cost-india
- Studiomatrx — CCTV installation cost India: https://www.studiomatrx.org/guides/cctv-installation-cost-india
- fgtechstore — CCTV installation cost 2026: https://fgtechstore.com/blog/cctv-camera-installation-cost-india/
- IndiaMART — CP PLUS 4-camera kit: https://m.indiamart.com/omcomputers/cctv-camera.html
- IndiaMART — installation services: https://m.indiamart.com/impcat/cctv-installation-services.html
- IndiaMART — AMC services: https://m.indiamart.com/impcat/cctv-amc-services.html
- NoBroker forum: https://www.nobroker.in/forum/how-much-does-it-cost-to-install-cctv-cameras
- Franchise India — RTECH distributor margin claim: https://www.franchiseindia.com/brands/rtech-security-solutions.106438
- UPI AutoPay limits — Zoho: https://www.zoho.com/payments/academy/payment-processing/upi-autopay-mandates-and-recurring-debits.html
- UPI AutoPay limits — PhonePe: https://business.phonepe.com/articles/how-to-accept-subscription-payments-in-india-upi-auto-pay-vs-e-nach-vs-cards
- UPI AutoPay limits — Paytm: https://paytm.com/blog/bill-payments/upi-autopay/upi-autopay-maximum-limit-complete-guide-2025

**CCTV regulation (ER / STQC / BIS)**
- Khaitan & Co — MeitY CCTV security requirements: https://khaitanco.com/thought-leaderships/MEITY-Introduces-Enhanced-Security-Requirements-for-CCTV-systems
- TaxGuru — ER notification: https://taxguru.in/corporate-law/govt-notifies-essential-requirements-security-cctv.html
- STQC — Supply chain guidance: https://stqc.gov.in/sites/default/files/2024-08/Guidance%20on%20Supply%20Chain%20Security%20Aspects%20-%20CCTV%20certification.pdf
- STQC — CCTV testing procedure: https://www.stqc.gov.in/sites/default/files/2024-05/IoTSCS-P01-Procedure-for-CCTV-Testing-Evaluation-and-Certification.pdf
- STQC — Letter of 18 Dec 2025: https://www.stqc.gov.in/sites/default/files/2025-12/Letter%20dated%2018.12.2025.pdf
- Digital Terminal — CRO amendment: https://digitalterminal.in/association-news/meity-announces-amendment-to-cro-for-cctv-includes-essential-security-parameters
- 91mobiles — Chinese CCTV restriction: https://www.91mobiles.com/hub/india-bans-chinese-cctv-brands-april-1st-security-rules/
- The News Minute — explainer: https://www.thenewsminute.com/news/explained-why-india-is-restricting-chinese-cctv-cameras-from-april-1
- Counterpoint — CCTV firms brace for disruption: https://www.counterpointresearch.com/insight/cctv-firms-brace-for-disruption-as-india-tightens-regulations
- Inc42 — The CCTV Gold Rush: https://inc42.com/features/the-cctv-gold-rush-indian-startups-oems-race-to-fill-surveillance-vacuum/
- Organiser — certification refusals: https://organiser.org/2026/03/30/346376/world/india-rejects-chinese-cctv-brands-under-new-rules-opportunity-opens-for-indigenous-firms-to-consolidate-supply-chain/amp/
- ElectronicsForU — security-first rules: https://www.electronicsforu.com/market-verticals/indias-security-first-rules-reset-surveillance-systems-risk
- fgtechstore — STQC certified camera list: https://fgtechstore.com/blog/bis-stqc-certified-cctv-camera/
- Free Press Journal — component norms: https://www.freepressjournal.in/business/indias-new-cctv-component-norms-may-end-chinese-presence-from-market-paving-way-for-local-brands

**DPDP**
- PIB — DPDP Rules 2025: https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf
- YourStory — 18-month rollout: https://yourstory.com/2025/11/digital-personal-data-protection-dpdp-rules-2025-rollout-over-18-months
- Mondaq — key changes in DPDP Rules: https://www.mondaq.com/india/data-protection/1775140/from-draft-to-reality-key-changes-in-indias-dpdp-rules-2025
- Legal500 — Saga Legal 18-month countdown: https://www.legal500.com/firms/237811-saga-legal/c-india/news-and-developments/the-privacy-timer-starts-now-analysing-the-dpdp-rules-and-its-18-month-countdown
- BDO — DPDP Rules provisions and penalties: https://www.bdo.in/en-gb/news/2025/digital-personal-data-protection-rules-2025-%E2%80%94-check-provisions,-implementation-plan,-penalties
- Khaitan — DPDP at the workplace: https://compass.khaitanco.com/how-indias-new-data-protection-law-works-at-the-workplace
- DLA Piper — employer obligations: https://knowledge.dlapiper.com/dlapiperknowledge/globalemploymentlatestdevelopments/india-key-employer-obligations-under-indias-new-data-protection-regime
- Mondaq — employee consent under DPDP: https://www.mondaq.com/india/data-protection/1755320/is-consent-required-to-process-employees-personal-data-under-the-dpdp-act
- EY — DPDP POV: https://www.ey.com/content/dam/ey-unified-site/ey-com/en-in/pdf/2025/11/ey-india-dpdp-act-2023-and-rules-2025-pov.pdf

**Jewellers: police and insurance**
- DNA — Ahmedabad: https://www.dnaindia.com/india/report-install-cctvs-or-face-music-jewellers-told-in-ahmedabad-1721002/amp
- Hyderabad police (Nov 2025): https://hyderabadnewshunt.com/hyderabad-police-jewellery-electronics-security-meeting
- OrissaPOST — Balasore guidelines: https://www.orissapost.com/guidelines-issued-for-jewellery-shop-owners-to-prevent-dacoity
- LatestLY — Kolkata advisory: https://www.latestly.com/agency-news/india-news-kolkata-police-stresses-on-cctv-cameras-armed-guards-in-advisory-for-jewellery-stores-5381846.html
- Lokmat Times — Jammu: https://www.lokmattimes.com/national/installation-of-cctv-cameras-must-in-jammu-official
- Deccan Herald — Karnataka guidelines: https://www.deccanherald.com/india/karnataka/security-guidelines-business-centres-2441403
- New India Assurance — Jewellers' Block Policy: https://www.newindia.co.in/assets/docs/know-more/miscellaneous/jewellers-block-insurance/Jewellers_Block_Policy.pdf

**GTM and adoption**
- Stocktwits — WhatsApp Business MSME growth: https://stocktwits.com/news-articles/markets/equity/whatsapp-business-msme-digital-economy-india-growth-challenges-19696491/chDuJ9YR3Jk
- Meta — WhatsApp Business tools (Sept 2025): https://about.fb.com/news/2025/09/bringing-new-tools-to-help-businesses-boost-engagement-customer-support-and-discoverability/
- Entrepreneur — Why most AI startups in India don't succeed: https://india.entrepreneur.com/news-and-trends/why-most-ai-startups-in-india-dont-succeed/493257
- AIM — Edge inference trend: https://analyticsindiamag.com/ai-features/ai-security-cameras-are-ditching-the-cloud-its-now-all-about-edge-inference
