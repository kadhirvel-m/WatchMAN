# 01 — Global AI Video Analytics (CV-on-CCTV) Landscape

*Prepared 2026-12-01 for an India-based founder targeting logistics/warehouses and jewellery retail. Covers the global market only; India-specific work is in separate files.*

**How to read this report**
- **[S]** marks a sourced fact. The numbered source is in the Sources list at the end.
- **[E]** marks an estimate or analyst judgement made in this report. Treat these as hypotheses to test.
- **[V]** marks a vendor claim or a figure from a competitor's blog. These carry bias.
- Founding years and HQs come from public company profiles (Crunchbase, CB Insights, company "About" pages). They are approximate. Funding figures are sourced where possible, and sources often disagree; where they do, both figures are given.
- Most vendors in this space do **not** publish prices. Where a price appears, its provenance is given.

---

## 1. Executive summary

1. **The market is real but badly defined.** Analyst sizes for "AI video analytics" in 2030 run from about **$12B to over $100B**, because each firm draws the boundary differently. The most defensible anchor is Omdia's: the whole video surveillance market was **$27B in 2025, growing 4.3%** [S1]. Within it, software, VSaaS and analytics are the fast-growing layer. Omdia puts combined video software and VSaaS growth at **13.3% in 2025** [S2], against hardware in the low single digits. AI-specific analytics forecasts cluster around a **21–31% CAGR** [S3–S6].
2. **The value is moving from cameras to software.** Hanwha Vision's AI cameras reached **49% of its Q4-2025 network camera revenue** [S7]. Hikvision launched on-device multimodal LLMs (Guanlan) [S8]. Milestone (Canon) shipped a VLM-as-a-service [S9]. Verkada raised money at **$5.8B** on about **$1B in annualized bookings** [S10]. Basic detection of people, vehicles, loitering and line-crossing is now **free inside the camera or VMS**. It is commoditized.
3. **The competitive field has four layers, and the layers are merging:**
   - **(a) camera OEMs with edge AI:** Hikvision, Dahua, Axis, Hanwha, i-PRO, Keenfinity/Bosch.
   - **(b) VMS and cloud platforms:** Genetec, Milestone, Motorola/Avigilon, Verkada, Eagle Eye, Rhombus.
   - **(c) "bring your own camera" AI overlays:** Spot AI, Coram, Lumana, Ambient.ai, Actuate, Conntour, Vaidio, Irisity.
   - **(d) vertical outcome products:** retail loss prevention (Everseen, Veesion, Auror, Solink), EHS/industrial safety (Voxel, Protex, Intenseye, Invisible AI), and fleet (Samsara, Motive, Lytx).

   The money is concentrated in (b) and (d). Samsara alone has about **$1.89B ARR** [S11], and Motive has **more than $600M ARR** [S12].
4. **Pricing has settled into a band.** Cloud VMS and AI platform software costs about **$12–$25 per camera per month** (Rhombus about $149–$199/yr [S13]; Avigilon Alta about $179/yr [S14]; Verkada roughly $160–$250/yr [S15]). Premium AI or vertical analytics cost **$40–$100+ per camera per month**: Intenseye is estimated at about $40 [S16], ZeroEyes at under $60 [S17], and Spot AI's reference figure is about $99 [S18]. Monitored or guarded video costs **$150–$200 per camera per month** [S19]. Retail loss prevention is often priced **per store**: Solink starts at about **$175 per location per month** [S20]. Industrial safety is priced **per site with large setup fees**: Protex AI's AWS listing shows **$45,000 per site to go live plus $2,500 per camera** [S21].
5. **Why customers buy:** shrink and theft, worker-injury cost, insurance, labour savings from fewer guards and less footage review, and operational KPIs. Shrink alone is estimated at **$90B in US retail** (Appriss) [S22].
6. **Why deployments fail:** false alarms and alert fatigue are the leading cause. 93% of firms reporting excess CCTV false alarms tie them to poor installation or maintenance [S23], and vendors themselves admit customers switch analytics off [S23]. Other causes: camera quality and placement, bandwidth and cloud cost, integration with VMS, POS and WMS, and privacy and legal risk. Examples of that risk: the EU AI Act bans on emotion recognition in workplaces since 2-Feb-2025 [S24]; the FTC's five-year facial recognition ban on Rite Aid [S25]; BIPA in Illinois; and FCC Covered List restrictions on Hikvision and Dahua [S26].
7. **Technology shift, 2024–2026.** The industry moved from closed-class detectors (YOLO-style) to **open-vocabulary search and VLM reasoning**: Verkada's CLIP-based search [S27], NVIDIA's VSS blueprint with Cosmos Reason [S28], Milestone's Hafnia VLM [S9], Twelve Labs' video foundation models [S29], and Spot AI's agent builder [S30]. "Search your cameras in plain English" went from a differentiator in 2024 to **table stakes by late 2026**. The new frontier is **agentic workflows**: verify, then act, then file the report.
8. **White space for a new entrant [E]:**
   - **Vertical depth where Western platforms are thin.** Two examples: jewellery counter-level analytics (tray and piece counting, counter-handover verification, gold-weighing station audit, after-hours vault zones); and warehouse dock and inventory-event reconciliation tied to the WMS.
   - **Edge-first, low-bandwidth, works with cheap DVR/analog-HD cameras.** That is the camera estate common in emerging markets and in SMBs.
   - **Outcome-priced, not camera-priced**: per store, per dock or per recovered rupee.
   - **Human-in-the-loop verification** to beat alert fatigue.
   - **Privacy-by-design** (no face ID by default), which makes the product exportable to the EU and US later.

---

## 2. Market size and growth

### 2.1 Analyst estimates (they disagree, by design)

| Publisher | Scope | Base | Forecast | CAGR | Type |
|---|---|---|---|---|---|
| Omdia (Jul 2026) | **Total** video surveillance: hardware, software, services | **$27.0B (2025)**, +4.3% YoY | — | (2024–29 earlier forecast 7.5% to $37.1B) | [S1][S6] |
| Omdia | Video software + VSaaS | — | — | **+13.3% in 2025** | [S2] |
| Omdia via Verkada | VSaaS only | $797M (2024) | — | 25.3% (2024–29) | [S2][V] |
| MarketsandMarkets | AI in video surveillance | $3.90B (2024) | **$12.46B (2030)** | 21.3% | [S3] |
| MarketsandMarkets | Video analytics, broad | $14.65B (2026) | $41.39B (2031) | 23.1% | [S3] |
| MarketsandMarkets | AI video analytics for smart cities | $8.50B (2025) | $28.76B (2030) | 27.6% | [S3] |
| Technavio | AI in video surveillance | — | +$10.9B increment (2024–29) | 22.7% | [S4] |
| Technavio | AI CCTV | — | — | 31% (2024–29) | [S4] |
| Market Glass | "AI-powered video analytics" (broad) | $23.1B (2024) | $106.9B (2030) | 29.1% | [S5] |

**Interpretation [E]:**
- The "pure" software spend on AI analytics, as distinct from cameras that happen to carry an AI chip, is probably **$4–8B in 2025**, growing **20–25% a year**.
- The $100B-class figures fold in AI-capable hardware, smart-city projects and services. They are not a useful serviceable addressable market (SAM) for a startup.
- Omdia is the most credible source, because it tracks vendor revenues rather than surveying.
- Omdia's headline: the total market grows slowly (about 4%), but software and analytics grow 3x faster. North America and Western Europe are driven by "AI-enabled upgrades", while China contracted about 2% [S1].
- Adjacent fleet video telematics is a large, separately counted pool. Samsara's FY26 revenue was $1.62B [S11], and Motive's 9-month 2025 revenue was $327M [S12].

### 2.2 Segments (where analytics money actually goes)

| Segment | Main use cases | Maturity / commentary |
|---|---|---|
| **Retail** (grocery, convenience, specialty, luxury/jewellery) | Self-checkout and POS loss, shoplifting gesture detection, ORC (organized retail crime) intelligence, footfall and conversion, queue management | Most funded vertical: Everseen, Veesion, Auror, Standard AI, Trigo, RetailNext, Solink, Sensormatic. Checkout-free retail has largely failed (Grabango shut down; Standard AI pivoted) [S31]. |
| **Logistics / warehousing** | Forklift–pedestrian near misses, PPE, dock-door utilisation, pallet and parcel tracing, inventory drones, theft and pilferage | Funded mostly through **EHS safety** (Voxel, Protex, Intenseye) and **inventory robotics** (Dexory, Gather AI, Corvus). Event-to-WMS reconciliation is underserved [E]. |
| **Manufacturing** | Assembly-step verification, cycle time, safety | Invisible AI (Toyota across 14 North American plants) [S32]; Intenseye; Protex |
| **Smart city / transport** | Traffic, ANPR, bus-lane enforcement, crowds | Largest single analyst segment ($8.5B by M&M) [S3]; government-procured. Players: Hayden AI, Milestone Hafnia, Hikvision, Dahua [S33] |
| **Fleet / transportation** | Driver distraction and fatigue, collision evidence | Samsara, Motive, Lytx, Nauto. Big, and dominated by incumbents. |
| **Banking / BFSI** | ATM tampering, branch after-hours, cash-handling compliance | Mostly via VMS plugins and integrators |
| **Enterprise / campus / education** | Intrusion, weapons, perimeter, SOC automation | Ambient.ai, Actuate, ZeroEyes, Verkada, Coram |
| **Healthcare** | Patient fall and elopement, workplace violence | Niche: Verkada, Kogniz, specialty vendors |
| **Construction** | PPE, intrusion, progress monitoring | Remote-monitoring players (e.g., Actuate partners) |
| **QSR / hospitality** | Drive-thru timing, hygiene SOPs, staff compliance | Wobot (India-origin, US customers via Interface Systems) [S34], Solink, Agot-type players |

---

## 3. Competitor profiles

### 3.1 Big competitor table

Pricing column: "Quote" means no public price was found. Funding is cumulative unless stated.

#### Tier A — Camera OEMs with built-in (edge) AI

| Name | HQ | Founded | Funding / scale | What they do | Verticals | Model | Pricing | Strengths | Weaknesses / can't do |
|---|---|---|---|---|---|---|---|---|---|
| **Hikvision** | Hangzhou, CN | 2001 | Public. 2025 revenue RMB 92.5B (~$12.95B), flat YoY. "Innovative businesses" RMB 25.45B [S8] | Cameras, NVRs, Guanlan large vision/multimodal models running **on device** (Apr 2025); DeepinView/DeepinViewX AI cameras [S8] | All, esp. city, retail, industrial | Hardware margin; analytics bundled | Hardware only, via distributors | Price, breadth, edge AI at scale, vast channel incl. India | On the **FCC Covered List** (US). Restricted in US government and a growing number of Western procurement rules [S26]. Analytics are generic. Weak cloud and workflow layer. |
| **Dahua** | Hangzhou, CN | 2001 | Public. 2024 revenue RMB 32.2B [S8] | Cameras + Xinghan foundation model (Sep 2025) [S8] | Same | Hardware | Hardware | Price, edge AI | Same geopolitical constraints. FCC proposed a fine in 2025 [S26]. |
| **Axis Communications** (Canon) | Lund, SE | 1984 | 2025 sales SEK 20.8B (~$2.1B), +17% [S35] | Premium IP cameras; ARTPEC-9 SoC with edge AI and AV1 [S35]; ACAP open app platform | Enterprise, critical infrastructure, retail | Hardware; partners run apps on-camera | Hardware (premium) | Quality, cybersecurity trust, open developer platform (ACAP) | Not a vertical-analytics vendor. Relies on partners. Expensive for emerging markets. |
| **Hanwha Vision** | Seongnam, KR | 1977 (as Samsung Techwin lineage) | 2025 revenue KRW 1.79T; security operating profit +52% [S7] | Wisenet 9 AI cameras (P/X series); Jetson multisensor; Lumeo analytics platform support [S7] | Airports, ports, retail | Hardware | Hardware | Non-Chinese alternative. AI cameras are 49% of Q4 revenue [S7]. | Generic analytics. Software platform is thinner. |
| **i-PRO** (ex-Panasonic, Polaris-owned) | Tokyo, JP | 2019 spin-out | Private (PE) | AI cameras with an open edge-app platform (third-party AI apps run on camera) | Enterprise, city, healthcare | Hardware + app licences | Hardware | NDAA-compliant, open edge platform | Small share. Depends on partners for vertical apps. |
| **Keenfinity (ex-Bosch Security)** | Germany | Carved out 2025 | Sold to Triton. About €1B revenue (FY24) across video, access and comms [S36] | IP cameras with built-in IVA (Intelligent Video Analytics) | Critical infrastructure, transport | Hardware | Hardware | Strong edge IVA heritage, enterprise trust | Ownership transition. Not cloud-native. |

#### Tier B — VMS / cloud platforms

| Name | HQ | Founded | Funding / scale | What they do | Verticals | Model | Pricing | Strengths | Weaknesses / can't do |
|---|---|---|---|---|---|---|---|---|---|
| **Genetec** | Montreal, CA | 1997 | Private. #1 video surveillance software vendor (Omdia); about +20% growth in 2025 [S2][S37] | Security Center (VMS + access + ANPR); Security Center SaaS with AI investigation search (Sep 2025) [S37] | Enterprise, city, airports | Perpetual + SaaS licences via integrators | Quote | Unified platform, enterprise lock-in, channel | Not vertical. Heavy and integrator-dependent. AI added late. |
| **Milestone Systems** (Canon; includes BriefCam) | Copenhagen, DK | 1998 | Canon-owned | XProtect open VMS; BriefCam video synopsis and analytics; **Hafnia VLM** (Dec 2025) as a summarisation plug-in and **VLM-as-a-Service** API, with pay-per-prompt [S9][S38] | City, traffic, enterprise | Licences + pay-per-prompt VLM | Summarisation plug-in free; pay per prompt [S9] | Largest open VMS ecosystem. "Compliant" EU/US-trained VLM [V]. | VLM is traffic-focused first. Complex for SMBs. |
| **Motorola Solutions – Avigilon** (Unity on-prem, Alta cloud) | Chicago, US | Avigilon 2004; acquired 2018 | Video & access control segment about $2.1B in 2025, +10% [S39] | Cameras, VMS, appearance search, cloud (Alta growing about 4x faster than video overall) [S39] | Public sector, enterprise | Hardware + licences/SaaS | Alta about $179/yr per camera (1-yr), $799 (5-yr); 90-day retention $389/yr [S14][V] | Public-safety channel; Calipsa false-alarm filtering heritage | Enterprise-priced. Generic. |
| **Verkada** | San Mateo, US | 2016 | About $745–800M raised. **$5.8B** valuation (Dec 2025). About $1B annualised bookings. 30k+ orgs [S10] | Integrated cameras (onboard storage + cloud), access, alarms; CLIP-based natural-language search and NL alerts [S27] | K-12, enterprise, retail, healthcare | **Proprietary hardware + mandatory per-device licence** | CD42 camera about $1,199–2,199 (hardware); licence about $789/5 yr (~$158/yr) to $249/yr [S15][V] | Best UX, fast sales motion, ecosystem breadth | Closed ecosystem (rip and replace). High TCO. Past security breach (2021). Generic, not vertical-deep. |
| **Eagle Eye Networks** | Austin, US | 2012 | Large private rounds (unverified totals) | Open cloud VMS, bridges and CMVRs, analytics marketplace (resells Actuate etc.) [S40] | SMB to enterprise via dealers | Per camera per month SaaS (resolution × retention) | Historically $5 per camera per month (2014 MSRP) [S40]. Competitor estimate $15–45 [S41][V]. Annual plans -10%. | Camera-agnostic, dealer channel, global | Analytics are mostly third-party. Margin squeezed. |
| **Rhombus** | Sacramento, US | 2016 | $101M (Series C $45M, Jul 2024) [S42] | Cloud cameras, sensors, access; AI search | SMB/mid-market, education | Hardware + per-device licence | Professional about $149/yr; Enterprise about $199/yr per camera [S13] | Transparent pricing, Verkada alternative | Closed hardware. Generic analytics. |

#### Tier C — AI overlays on existing cameras (BYO-camera)

| Name | HQ | Founded | Funding | What they do | Verticals | Model | Pricing | Strengths | Weaknesses |
|---|---|---|---|---|---|---|---|---|---|
| **Spot AI** | San Francisco, US | 2018 | About $93M (Series B $40M 2022; $31M Oct 2024) [S42] | Camera-agnostic AI VMS on an on-prem appliance; **Video AI Agents** (Nov 2024); Remote Security Agent (Jan 2025); **Iris universal agent builder** (Apr 2025); moving to 100% channel (2026) [S30] | Warehousing, manufacturing, retail, auto dealers | Appliance + per-camera subscription (feeds × retention × term) [S18] | Quote. About $99 per camera per month is cited as a reference [S18][V] | Works with existing cameras; agent builder; strong industrial focus | Price point high for emerging markets. Accuracy of custom agents is unverified. |
| **Coram AI** | San Francisco, US | 2021 | About $66M (A $13.8M Jan 2025; B $35M Jun 2026) [S43] | NL video search, alerts, "autonomous AI investigator" agents on existing IP cameras; Coram Point appliance [S43] | Schools, warehouses, manufacturing | Appliance + per-camera licence (1/3/5/10-yr) | Quote [S43] | Agentic investigation, fast deployment | Young. Generic horizontal. |
| **Lumana** | Sunnyvale, US / Israel | ~2020 | $64M (A $40M Jul 2025, Wing VC) [S44] | AI video platform: real-time detection, search, works on existing cameras with a hybrid edge/cloud design | Enterprise, retail, QSR, manufacturing | Annual per-camera licence; no feature tiers [S45] | Quote [S45] | All features included; strong AI focus | Pricing opaque. Horizontal. |
| **Ambient.ai** | Palo Alto, US | 2017 | About $88–146M; Apr 2025 round reported ~$74M [S46]; Allegion Ventures strategic; Securitas Technology global reseller (Apr 2026) [S46] | "Agentic physical security": threat detection across existing cameras, alarm triage for the SOC | Enterprise campuses, tech, healthcare | Enterprise SaaS (per camera / per site) | Quote | Fortune-500 SOC focus, alarm reduction, Securitas channel | Enterprise-only. Expensive. Not vertical-operational. |
| **Actuate** | New York, US | 2018 | Modest VC (unverified) | Threat detection (weapons, intruders, loitering) on existing cameras; for monitoring centres; Milestone/EEN integrations [S47] | Construction, remote guarding, schools | Per camera, 4 packages, volume discounts; add-ons [S47] | Quote | Channel via monitoring centres | Narrow (security). |
| **Conntour** | Tel Aviv / Miami | ~2024 | $7M seed (Mar 2026; General Catalyst, YC) [S48] | Open-vocabulary NL search over live and recorded video; fully on-prem; privacy controls [S48] | Enterprise, government | Licence | Quote | On-prem VLM search, no preset classes | Tiny (14 staff), early |
| **Vaidio** (ex-IronYun) | New York / Taipei | ~2014 | Private | Analytics suite (face, LPR, PPE, retail) + VMS plug-ins; Milestone gen-AI demo partner (2025) [S38] | City, retail, enterprise | Per-channel licence via integrators | Quote | Broad analytics catalogue, VMS integration | Generic. Integrator-dependent. |
| **Irisity** (incl. Agent Vi) | Gothenburg, SE | 2006 (Agent Vi acquired 2021) | Listed (Nasdaq First North); 2025 restructuring [S49] | IRIS+ edge/cloud analytics (intrusion, perimeter, forensic) [S49] | Critical infrastructure, schools | Per-camera licence | innoVi was "low double-digit $ per camera per month" at launch [S19] | Perimeter accuracy, Axis on-camera | Financially weak. Restructuring. |
| **BriefCam** (Canon/Milestone) | Israel | 2007 | Canon-owned | Video synopsis, forensic search, rules, dashboards (2025 R1) [S38] | Law enforcement, city | Licence | Quote | Forensic review speed | Legacy approach. Being folded into Milestone. |
| **viisights** | Israel | ~2017 | Small VC | Behavioural recognition (fights, crowds, vandalism) [S50] | City, transport | Licence | Quote | Behaviour-level analytics | Small. VLMs now threaten its differentiation. |
| **Kogniz** | San Francisco Bay Area, US | ~2016 | Small VC | SaaS on existing cameras + own AICam; safety and security incidents [S50] | Healthcare, manufacturing | SaaS | Quote | Simple SaaS | Small. |
| **Twelve Labs** | San Francisco / Seoul | 2021 | ~$150–200M+ (Series B $100M Jul 2026, NEA + NAVER) [S29] | Video foundation models via API: **Marengo** (embeddings/search) and **Pegasus** (video-language) [S29] | Media first, expanding to security and enterprise | Usage API | Published: e.g., Analyze API ~$0.0292/min input + tokens [S29] | Best-in-class video understanding API | Cloud per-minute cost is prohibitive for 24×7 CCTV streams [E]. A component, not a product. |
| **Hayden AI** | San Francisco, US | 2019 | >$193M (Series C $90M) [S33] | Bus-mounted AI cameras for bus-lane and bus-stop enforcement (NYC MTA 300 buses, LA, Chicago) [S33] | Transit / city | Gov contracts, revenue share on citations | Contract | Unique mobile enforcement | About 800 erroneous tickets (MTA "programming error") [S33] |

#### Tier D1 — Retail loss prevention and analytics

| Name | HQ | Founded | Funding | What they do | Model / pricing | Strengths | Weaknesses |
|---|---|---|---|---|---|---|---|
| **Everseen** | Cork, IE | 2007 | €65M (~$71M) Series A, May 2023, Crosspoint [S51] | Self-checkout and POS "missed scan" vision; conversational layer (Jan 2026); Morrisons rollout to 200 stores [S51] | Enterprise contracts; quote | Tier-1 grocery deployments (Walmart and others) | 2020 Walmart worker complaints about false positives; Walmart said Everseen was under 10% of interventions [S52] |
| **Veesion** | Paris, FR | 2018 | €38M Series B (May 2025); €53M total + €15M non-dilutive [S53] | Gesture-based shoplifting detection on existing cameras with phone alerts to staff [S53] | **Per-store subscription with commitment**; an anecdotal Trustpilot review says ">€100/month" [S53] | 5,000+ stores (vendor) [V], SMB-friendly, EU GDPR-compliant positioning | Requires staff to respond. False alerts. Long-commitment complaints. |
| **Auror** | Auckland, NZ | 2012 | NZ$82M (~A$72.6M) Series C, Nov 2024 (Axon co-led); valuation >NZ$500M [S54] | Retail crime **intelligence** (incident reporting, ORC linking, police collaboration) rather than pure CV [S54] | Per-store SaaS | 60%+ of Australian retailers; police network effect | Not detection. Depends on the retailer's footage. |
| **Standard AI** | San Francisco, US | 2017 | Large (~$1.5B valuation at pivot) [S31] | Pivoted from autonomous checkout to shelf/shopper vision analytics; acquired **Pathr.ai** (Jan 2026) [S31][S55] | Enterprise | Strong CV stack | Checkout-free thesis failed. Re-positioning. |
| **Trigo** | Tel Aviv, IL | 2018 | Large (~$200M est.) | Autonomous store → loss prevention and retail intelligence [S31] | Enterprise | Grocery partners (Tesco, REWE) | Same retreat as above |
| **Deep North** | Silicon Valley, US | 2016 | $25.7M Series A (2020) [S56] | Footfall, dwell, conversion analytics from existing CCTV | SaaS | Uses existing cameras | Stalled funding since 2020 |
| **RetailNext** | San Jose, US | 2007 | Battery Ventures majority recap (Jan 2025) [S56] | People counting, traffic, conversion; used by Daniel's Jewelers incl. against smash-and-grab [S57] | Hardware sensors + SaaS | Retail traffic standard; jewellery reference | Analytics, not security response |
| **Sensormatic / ShopperTrak** (Johnson Controls) | US | — | Corporate | EAS tags + ShopperTrak counting + Shrink Visibility | Hardware + services | Installed base at global retailers | Legacy. Slower AI. |
| **Solink** | Ottawa, CA | 2009 | VC-backed | Video + POS transaction exception reporting for QSR and retail | **Per location per month**, from ~$175 including hardware [S20] | POS-linked fraud detection, multi-site dashboards | Not deep CV. Price per site adds up. |
| **Wobot.ai** | Gurugram, IN / New York | 2017 | ~$2.5–5.5M (Sequoia/Peak XV Surge) [S34] | SOP compliance, drive-thru (ThruPut) analytics on existing cameras; Interface Systems partnership [S34] | Quote | Indian cost base serving US QSR | Small funding. Horizontal SOP framing. |

#### Tier D2 — Logistics / warehouse / industrial safety / fleet

| Name | HQ | Founded | Funding | What they do | Model / pricing | Strengths | Weaknesses |
|---|---|---|---|---|---|---|---|
| **Voxel** | San Francisco, US | 2020 | $44M Series B (Jun 2025); $61–80M total [S58] | Hazard and unsafe-act detection on existing warehouse cameras; expanding to ports and factories [S58] | Enterprise SaaS; quote | Insurer backing (Tokio Marine), Rite-Hite channel | Safety only. US-centric. |
| **Protex AI** | Dublin, IE | 2021 | $36M Series B (2025); $54–72M total [S59] | EHS safety CV on existing CCTV; edge device | **AWS listing: $45,000 per site go-live (edge device, setup, onboarding) + $2,500 per camera, 12-month contract** [S21] | Enterprise EHS workflow | Very high entry price |
| **Intenseye** | New York / Istanbul | 2018 | ~$93M [S60] | EHS AI (PPE, vehicle-pedestrian, ergonomics) with EHS workflow | Annual per-camera; all use cases included [S16]; ~$40/camera/month third-party estimate [S16][E] | Breadth of safety rules, global | Safety only |
| **Invisible AI** | Detroit area, US | 2018 | ~$21M (A $15M 2022) [S32] | Edge-camera assembly-line process analytics; Toyota across 14 North American plants [S32] | Edge device + SaaS | Manufacturing process depth | Small funding |
| **Pathr.ai** | Mountain View, US | 2019 | ~$7.3M; **acquired by Standard AI (Jan 2026)** [S55] | Spatial intelligence (movement, dwell) from existing cameras | — | — | Absorbed |
| **Corvus Robotics** | Boston/SF, US | 2017 | ~$13–18M [S61] | Autonomous indoor inventory drones (14 cameras) | Robot-as-a-service | Lights-out and cold-chain | Hardware-heavy; different category from CCTV |
| **Dexory** | London, UK | 2015 | $165M total (Series C $100M, Oct 2025) [S62] | Autonomous scanning robots + digital twin of warehouse inventory | RaaS | Well funded; inventory accuracy | Robots, not CCTV |
| **Gather AI** | Pittsburgh, US | 2017 | $74M (Series B $40M, Feb 2026) [S62] | Drone and camera inventory/pallet digitisation | Subscription | Fast deployment | Robots/drones |
| **Sereact** | Stuttgart, DE | 2021 | €25M A (Jan 2025) + $110M B (2026) [S63] | VLA models for robotic picking | Robotics software | Foundation-model robotics | Adjacent (robotics), not analytics |
| **Vecna Robotics** | Waltham, US | 1998 | VC | Autonomous forklifts / AMRs | RaaS | — | Adjacent |
| **Samsara** | San Francisco, US | 2015 | Public. **FY26 revenue $1.62B; ARR $1.89B (+30%)** [S11] | Fleet AI dashcams, telematics, site visibility (Samsara also sells site cameras) | Hardware + per-device SaaS | Scale, data network effects, AI Safety Coach agent [S11] | Fleets first. Site video is secondary. |
| **Motive** | San Francisco, US | 2013 | **$1.3B growth financing from General Catalyst; IPO filing withdrawn**; ARR >$600M [S12] | AI dashcams (Dashcam Plus stereo), fleet management | Hardware + SaaS | AI dashcam accuracy marketing | Fleet-only |
| **Lytx** | San Diego, US | 1998 | PE-owned | DriveCam video safety | Hardware + SaaS | Largest installed fleet video base | Legacy |
| **Nauto** | Sunnyvale, US | 2015 | VC | AI driver-behaviour dashcam | Hardware + SaaS | Predictive collision AI | Small share vs Samsara and Motive |

### 3.2 Observations across profiles [E]

- **About 30 of the 45 companies above sell into security or EHS, and almost none sells deep "operations analytics" for one vertical.** The exceptions are Invisible AI (assembly), Solink (POS-linked) and Wobot (QSR SOPs).
- **Funding has concentrated in platforms** (Verkada, Motive, Samsara, Dexory) and **agentic or VLM newcomers** (Coram, Lumana, Conntour, Twelve Labs). Point-analytics vendors from the 2015–2020 vintage are struggling: Irisity is restructuring, Deep North has not raised since 2020, and Pathr was absorbed.
- **None has meaningful jewellery-specific product depth.** Jewellery is served by generic retail loss prevention, by remote-guarding firms (Sirix, Deep Sentinel, CHeKT-based dealers) and by small vendors' marketing pages (ArcadianAI, Alpha Vision) [S57]. That is a gap.

---

## 4. Pricing patterns (global)

### 4.1 Observed price points

| Category | Unit | Observed range | Examples (source) |
|---|---|---|---|
| Cloud VMS / "smart camera" licence | per camera per **year** | **$149–$250** (≈$12–21/mo) | Rhombus Pro $149/yr, Ent $199/yr [S13]; Avigilon Alta $179/yr incl. 30-day cloud [S14]; Verkada ~$158/yr (5-yr SKU $789) to $249/yr [S15] |
| Long-term licences | per camera, multi-year | 5-yr ≈ 3.3–4.5× annual; 10-yr ≈ 6–9× | Alta $799/5-yr, $1,599/10-yr [S14]; Rhombus R120 $1,200/5-yr, $2,400/10-yr [S13] |
| Extended retention | per camera per year | +$200–$1,000 | Alta 90-day $389/yr; 365-day $1,189/yr [S14] |
| Basic cloud VMS (dealer) | per camera per month | $5 (2014) → $15–45 (2026 estimate) | Eagle Eye [S40][S41][V] |
| Premium AI / agentic overlay | per camera per month | **$40–$100+** | Intenseye ~$40 [S16][E]; ZeroEyes <$60 per stream [S17]; Spot AI ~$99 reference [S18][V] |
| AI analytics "add-on" (cloud) | per camera per month | "low double digits" | Agent Vi innoVi [S19] |
| Monitored video (human + AI) | per camera per month | **$150–$200** | IPVM benchmark [S19] |
| Retail LP / ops per store | per location per month | **$100–$300+** | Solink from $175 incl. hardware [S20]; Veesion >€100 anecdotal [S53] |
| Industrial EHS | per site + per camera | **$45k per site go-live + $2.5k per camera** (12-month) | Protex AI AWS Marketplace [S21] |
| Proprietary AI camera hardware | per camera | $1,000–$3,500 | Verkada CD42 $1,199–$2,199; 2TB $3,499 [S15] |
| Video foundation-model API | per video-minute | ~$0.03 per minute analysed (+ tokens) | Twelve Labs Analyze API [S29] |
| VLM summarisation in VMS | per prompt | Pay-per-prompt; plug-in free | Milestone Hafnia [S9] |

### 4.2 Pricing structures in use

1. **Hardware + mandatory licence** (Verkada, Rhombus, Avigilon Alta). High upfront cost, then lock-in. The licence typically covers about 30 days of cloud retention.
2. **Appliance + per-camera subscription on existing cameras** (Spot AI, Coram, Lumana, Protex). The appliance is sold or bundled. Price scales with feeds, retention and term [S18][S43][S45].
3. **Per site / per location** (Solink, Veesion, Auror). This suits multi-store retail, where camera counts vary but the buyer budgets per store.
4. **Per use case / package tiers** (Actuate: four packages, with add-ons such as camera-health monitoring) [S47].
5. **Usage-based** (Twelve Labs per minute; Milestone per prompt). This is emerging with VLMs.
6. **Setup and onboarding fees.** Enterprise EHS charges heavy fees (Protex's $45k per site). Most SaaS vendors run a paid pilot of 30–90 days.
7. **Channel economics.** Dealers and integrators typically take 20–40% margin, and Spot AI went 100% channel in 2026 [S30]. **[E]** This is from industry norm, not a source in this report.

### 4.3 Cost-to-serve reality check [E]

- **Cloud VLM on 24×7 streams is uneconomic.** At ~$0.03 per minute, analysing one camera continuously costs about **$1,300 per month**. Even sampling 1 frame per second with a small VLM costs tens of dollars per camera per month on cloud GPUs. Hence the **hybrid pattern**: cheap edge detectors (motion, person, vehicle) trigger a VLM on short clips only, and search uses pre-computed CLIP-style embeddings (Verkada's approach [S27]).
- **Edge-box economics.** A Jetson Orin-class appliance ($500–$2,000) handles roughly 8–32 streams of classic detection. Amortised over 3 years, that is about **$2–6 per camera per month** of hardware. This is the cost floor that lets emerging-market vendors price at $3–10 per camera per month.
- **Bandwidth.** Upstream 1080p H.264/H.265 runs at 1–4 Mbps per camera. Continuous cloud upload is infeasible on many SMB, warehouse and Indian jewellery-store links. Edge processing is mandatory there.

---

## 5. Why companies buy, and why deployments fail

### 5.1 ROI drivers (why they buy)

| Driver | Evidence | Relevance to target verticals |
|---|---|---|
| **Shrink / theft reduction** | US shrink ~$90B (Appriss 2026), of which $66B is "preventable" [S22]. Estimates vary: Capital One $121.6B; Pinkerton $45B [S22]. NRF: shoplifting incidents fell 12.4% in 2025 but fraud and scams rose [S22]. | Jewellery: very high value per incident; smash-and-grab in under 90 seconds; $1M San Ramon robbery [S57]. Warehouses: pilferage, dock theft. |
| **Worker safety / injury cost** | Voxel, Protex and Intenseye raised a combined >$200M on this thesis. Insurers invest (Tokio Marine in Voxel) [S58][S59][S60]. | Warehouses: forklift–pedestrian incidents. |
| **Guard / monitoring labour substitution** | Monitored video costs $150–200 per camera per month vs guards [S19]. Spot AI "Remote Security Agent" [S30]. Ambient.ai sold to SOCs [S46]. | After-hours jewellery and warehouse perimeter. |
| **Investigation time** | NL search and summarisation (Verkada, Milestone, Coram) cut hours of footage review to minutes [S9][S27][S43]. | Jewellery: "who handled tray 3 between 4 and 5 pm". Warehouse: "find the pallet that left dock 4". |
| **Operational KPIs** | Dock utilisation, queue times, cycle time (Invisible AI at Toyota) [S32]; drive-thru timing (Wobot) [S34]. | Warehouses: dock turnaround, loading SLA proof. |
| **Insurance / compliance evidence** | Vendor claims of premium reductions with verified incident reports [S57][V]. | Jewellery insurance (jeweller's block policies) [E]. |
| **Fast ROI** | Omdia survey: >85% of 140 end users saw ROI within 1 year [S23]. This is vendor-adjacent and the sample is small. | — |

### 5.2 Why deployments fail

1. **False positives and alert fatigue.** This is the #1 failure mode.
   - 93% of firms with excess CCTV false alarms link them to poor installation or maintenance. Dirt and insects on lenses are the most common cause, and 27% cite misconfigured analytics [S23].
   - Vendors admit customers turn analytics off after a few months (Oyla claim) [S23].
   - Operators become desensitised [S23].
   - High-profile cases: Walmart workers called Everseen "buggy" [S52]; Rite Aid's facial recognition produced "thousands of false-positive matches", with disparate impact, which led to the FTC ban [S25]; Hayden AI issued about 800 erroneous tickets [S33].
2. **Camera quality, placement and lighting.** Legacy analog or DVR cameras, wide-angle placements, IR night images, glare on jewellery counters, and motion blur all degrade fine-grained tasks such as hand-object interaction [E].
3. **Bandwidth and cloud cost.** See section 4.3. Cloud-only architectures fail in low-bandwidth sites [E].
4. **Integration debt.** Value needs events joined with POS, WMS, access control or ERP. Solink's moat is exactly its POS integration [S20]. Most CV vendors stop at "an alert in our app" [E].
5. **Privacy and legal risk:**
   - **EU AI Act**: prohibited practices in force since 2-Feb-2025, including emotion recognition in the workplace, with medical and safety exceptions. Fatigue detection is not classed as emotion recognition [S24]. Real-time remote biometric identification in public spaces by law enforcement is heavily restricted, and biometric categorisation is restricted.
   - **GDPR**: DPIAs are needed for systematic monitoring.
   - **US**: Illinois BIPA private right of action. The FTC's Rite Aid order (5-year ban, data deletion) [S25].
   - **Procurement / geopolitics**: Hikvision and Dahua on the FCC Covered List, extended in Oct 2025 to products containing their modules. Hikvision is challenging this in the D.C. Circuit [S26].
   - **[E]** The practical effect is that face recognition becomes a liability outside narrow use. Winners default to non-biometric analytics (behaviour, objects, attributes) and keep audit logs, as Verkada's query moderation does [S27].
6. **Process gaps.** An alert without an owner, an SOP and a feedback loop gets ignored. Veesion relies on staff responding [S53].
7. **Pilot purgatory.** Enterprise EHS and retail pilots are long. The checkout-free category (Amazon Go retreat, Grabango shutdown, Standard AI pivot) shows how high cost and low reliability kill a category [S31].

### 5.3 Are they all doing the same thing? Commoditization vs differentiation [E]

**Commoditized (do not build a company on these):**
- Person, vehicle and face detection; line-crossing; loitering; intrusion; people counting. These are free on Hikvision, Hanwha and Axis edge chips [S7][S8][S35].
- Basic NL search ("red shirt man near door"). Verkada, Genetec, Coram, Lumana, Conntour and Milestone all have it, and CLIP-style open models make it cheap [S27].
- Generic PPE (hard hat, vest) detection. It appears in every EHS and AI-VMS product.
- Cloud VMS with 30-day retention. This is a price war around $12–20 per camera per month.

**Real differentiation (still defensible):**
- **Vertical workflow and integrations**: POS/WMS/ERP event joins and case management (Solink, Auror's police network).
- **Proprietary labelled data in a niche**: hand-object interactions, domain-specific objects such as jewellery pieces, trays, pallets and dock doors.
- **Verified precision**: human-in-the-loop verification and published false-alarm metrics. Ambient.ai and Actuate sell on false-alarm reduction.
- **Cost-to-serve**: edge efficiency on cheap hardware.
- **Distribution**: channel lock-ins such as Securitas–Ambient, Axon–Auror, Interface–Wobot, Rite-Hite–Voxel.
- **Compliance posture**: EU/US-trained models with data lineage (Milestone Hafnia's pitch) [S9].

---

## 6. Technology trends, 2024–2026

1. **Edge AI everywhere.**
   - New SoCs make AI a default camera feature: ARTPEC-9 [S35], Wisenet 9 [S7], and Hikvision Guanlan running large models on cameras and NVRs [S8].
   - NVIDIA Jetson Thor, DGX Spark and RTX Pro appear as VSS deployment targets [S28].
   - Implication: detection is free at the edge, and value moves to the reasoning and workflow layers.
2. **VLMs and video foundation models:**
   - NVIDIA Cosmos Reason (7B reasoning VLM), Cosmos Reason 2, with Cosmos 3 coming [S28].
   - Milestone Hafnia was trained on 75k hours of "compliant" video and built on Cosmos Reason [S9].
   - Twelve Labs Marengo/Pegasus offer embeddings and video-to-text, and Pegasus 1.5 handles up to 2-hour videos [S29].
   - Hikvision Guanlan and Dahua Xinghan bring Chinese multimodal stacks [S8].
3. **Natural-language video search and alerts** went from beta (Verkada, May 2024) to standard: NL alerts such as "person not wearing a safety vest" (Sep 2024) [S27]; Genetec SaaS AI investigation (Sep 2025) [S37]; Conntour's open-vocabulary on-prem search (2026) [S48].
4. **Agentic video:**
   - Spot AI Video AI Agents (Nov 2024), Remote Security Agent (Jan 2025) and the Iris agent builder (Apr 2025) [S30].
   - Coram's "autonomous AI investigator", for example compiling every fight on campus last month into a report with faces blurred [S43].
   - Ambient.ai's "agentic physical security" [S46].
   - NVIDIA VSS 3.x adds MCP tools and agent skills [S28].
   - Samsara AI Safety Coach [S11].
   - The pattern: detect, then VLM-verify, then act (notify, lock door, open ticket), then write the report.
5. **Prompt-defined, no-code detectors.** Users describe a new rule in text instead of collecting thousands of labels. Spot AI says agents can be built "in minutes", for example unsafe pallet stacking [S30]. This collapses the long tail of custom analytics, and with it the old model of selling custom models.
6. **Synthetic data and simulation.** NVIDIA Cosmos/Omniverse synthetic video and world models are used to train rare events (accidents, thefts) [S28]. Sereact uses VLA models that "simulate consequences" for robotics [S63]. **[E]** Synthetic data is most useful for rare, dangerous events such as robbery, forklift collision and fire, where real data is scarce.
7. **Cloud VSaaS growth with hybrid architectures:**
   - Avigilon Alta grows about 4x faster than Motorola's overall video business [S39].
   - VSaaS grows about 25% CAGR (Omdia) [S2].
   - The dominant architecture is now hybrid: an edge appliance plus cloud management (Spot AI, Coram, Lumana, Eagle Eye).
8. **Consolidation.** Recent moves:
   - Canon: Axis + Milestone + BriefCam.
   - Motorola: Avigilon, Calipsa, Ava.
   - Bosch carved out its security business to Triton as Keenfinity [S36].
   - Irisity acquired Agent Vi.
   - Standard AI acquired Pathr [S55].
   - RetailNext had a Battery recap [S56].
   - Motive raised $1.3B from General Catalyst and withdrew its IPO filing [S12].
9. **Regulation-shaped design.** The EU AI Act prohibitions are live [S24]. US FTC enforcement [S25] and the FCC Covered List [S26] push buyers toward non-Chinese, privacy-by-design vendors in the West. In India and other emerging markets Hikvision and Dahua still dominate the installed base [E], which favours camera-agnostic overlays.

---

## 7. White space and gaps a new entrant could exploit [E]

1. **Jewellery-specific loss and process analytics.** No global player is deep here. Candidate features:
   - Counter-level **tray and piece reconciliation**: open/close counts, "piece left the tray and didn't return".
   - **Sweethearting and handover verification**: staff-to-customer, staff-to-staff.
   - **Gold-weighing and billing-station audit**: join with POS and billing.
   - **Showroom safe and vault zone**: after-hours, two-person rule.
   - **Pre-robbery pattern detection**: group entry, masks or helmets, loitering outside, crowbar or hammer.
   - **Insurance-grade incident packs.**

   Western vendors treat jewellery as generic retail [S57].
2. **Warehouse event-to-system reconciliation.** Existing logistics CV is either **safety** (Voxel, Protex, Intenseye) or **robotic inventory scanning** (Dexory, Gather, Corvus). The gap is between them: using **existing CCTV** to verify **dock-door events** (truck in/out, seal check, loading count, damaged pallet), match them against **WMS/TMS records** (ASN, e-way bill, LR), and flag **shortages, pilferage and SLA disputes** with clip evidence. Solink proved the "video + transaction" model in QSR [S20]. Nobody has done it well for docks.
3. **Low-bandwidth, legacy-camera-first edge stack.** Western products assume decent IP cameras and uplinks. A stack tuned for **DVR/analog-HD + cheap edge box + intermittent 4G** has a cost floor of about $2–6 per camera per month [E]. It is unattractive to US-priced vendors ($40–100 per camera per month) and fits emerging markets.
4. **Outcome or per-site pricing.** Most AI overlays price per camera, so the buyer pays for coverage, not outcomes. Per-store, per-dock or recovery-share pricing (Solink and Veesion show per-store works [S20][S53]) can undercut and de-risk adoption.
5. **Verified alerts (AI + human-in-the-loop).** Alert fatigue is the #1 killer [S23]. A product that ships **verified** alerts (VLM second opinion plus a low-cost remote verifier) with published precision would differentiate from noisy rule-based analytics.
6. **Privacy-by-design and exportability.** Make non-biometric analytics the default, with on-prem processing, audit logs and face blurring. That keeps you clear of EU AI Act prohibitions, BIPA and FTC exposure [S24][S25]. It also enables later expansion to the Gulf, Southeast Asia and Europe.
7. **Build on, don't compete with, foundation models.** Use open VLMs (Cosmos Reason, Qwen-VL class) and NVIDIA VSS blueprints [S28] for the reasoning layer. Spend R&D on vertical data, edge efficiency and workflow. Twelve Labs-type cloud APIs are too expensive for continuous CCTV (see section 4.3) but useful for offline investigation.
8. **Channel plays.** Incumbents win via channels (Securitas–Ambient, Axon–Auror, Interface–Wobot, Rite-Hite–Voxel). In the target verticals, the analogous channels are jewellery-insurance brokers and underwriters, CCTV installers and dealers, 3PL/warehouse-park operators, and jewellery trade associations. **[E]** None of these is yet "owned" by an AI vendor.

**Risks to the white-space thesis [E]:**
- Camera OEMs could add vertical apps. Hikvision has a retail and jewellery presence in Asia.
- VLM-based agent builders (Spot AI Iris, Coram) could make "jewellery mode" a prompt rather than a product. **Countermeasure:** defensibility must come from integrations (POS/WMS), proprietary fine-grained data, verified precision and distribution, not from detection models alone.

---

## 8. Sources

| # | Source |
|---|---|
| S1 | Omdia, "Global video surveillance market grows 4.3% to $27bn as AI demand intensifies" (Jul 2026): https://omdia.tech.informa.com/pr/2026/july/global-video-surveillance-market-grows-4point3percent-to-27-billion-dollars-as-ai-demand-intensifies-supply-chain-pressures ; https://omdia.tech.informa.com/om146816/global-video-surveillance-market-grows-43-to-27bn-as-ai-demand-intensifies-supply-chain-pressures |
| S2 | SecurityBrief UK (Genetec retains top ranking; Omdia video software + VSaaS +13.3%): https://securitybrief.co.uk/story/genetec-retains-top-global-ranking-in-video-surveillance-software ; Verkada blog citing Omdia VSaaS $797M: https://www.verkada.com/blog/leading-cloud-video-security/ ; Omdia three strategic shifts: https://www.securityworldmarket.com/int/News/Business-News/omdia-three-strategic-shifts-are-shaping-the-surveillance-market |
| S3 | MarketsandMarkets via SecurityWorldMarket: AI in video surveillance $12.46B by 2030: https://www.securityworldmarket.com/na/News/Business-News/ai-in-video-surveillance-worth-1246-billion-by-2030 ; video analytics $33B/2031: https://www.securityworldmarket.com/na/News/Business-News/video-analytics-market-to-see-rapid-expansion-to-33-billion-by-2031 ; smart cities: https://www.marketsandmarkets.com/PressReleases/ai-video-analytics-smart-cities.asp |
| S4 | Technavio AI in video surveillance: https://www.technavio.com/report/ai-in-video-surveillance-market-industry-analysis ; AI CCTV: https://www.technavio.com/report/ai-cctv-market-industry-analysis |
| S5 | Market Glass, AI-Powered Video Analytics (via MarketResearch.com): https://www.marketresearch.com/Market-Glass-Inc-v1039/AI-Powered-Video-Analytics-41349373 |
| S6 | Omdia, divergent growth (7.5% CAGR to $37.1B 2029): https://omdia.tech.informa.com/om128932/the-global-video-surveillance-market-shows-divergent-growth-amid-technological-transformation |
| S7 | Hanwha Vision 2025 results / AI cameras 49% of Q4: https://www.digitaltoday.co.kr/en/view/3114/hanwha-vision-2025-security-unit-operating-profit-182-3-billion-won-up-52-percent ; https://memoori.com/hanwha-vision-ai-camera-growth-49-of-q4-camera-sales/ ; https://www.asiae.co.kr/en/article/2026020511130077633 |
| S8 | Hikvision 2025 results: https://www.hikvision.com/en/newsroom/latest-news/2026/hikvision-2025-full-year-and-2026-first-quarter-financial-results/ ; Memoori Hikvision assessment: https://memoori.com/?p=20376 |
| S9 | Milestone launches VLM (Hafnia, VLMaaS, pay-per-prompt): https://www.milestonesys.com/press-releases/milestone-launches-vision-language-model/ ; https://itbrief.news/story/milestone-unveils-traffic-vlm-xprotect-summarisation |
| S10 | Verkada valuation Dec 2025: https://www.verkada.com/blog/our-new-valuation-dec-2025/ ; https://www.securityinfowatch.com/video-surveillance/press-release/55336118/verkada-verkada-hits-58b-valuation-with-capitalg-investment ; $200M Series E: https://www.verkada.com/blog/verkada-raises-200m-in-funding/ |
| S11 | Samsara FY2026 results: https://www.businesswire.com/news/home/20260305580818/en/Samsara-Reports-Fourth-Quarter-and-Full-Fiscal-Year-2026-Financial-Results/ ; https://www.nasdaq.com/articles/can-multiproduct-adoption-and-large-customers-drive-samsaras-arr |
| S12 | Motive IPO filing: https://www.bloomberg.com/news/articles/2025-12-23/google-backed-fleet-tracking-firm-motive-files-publicly-for-ipo ; https://www.freightwaves.com/news/motive-files-for-ipo-signaling-next-phase-of-fleet-tech-arms-race ; $1.3B General Catalyst / IPO withdrawn: https://thenextweb.com/news/motive-1-3bn-general-catalyst-withdraws-ipo-filing |
| S13 | Rhombus pricing: https://rhombus.com/pricing ; price sheet: https://www.rhombus.com/files/rhombus-price-sheet.pdf ; https://getsafeandsound.com/blog/rhombus-pricing/ ; AWS listing: https://aws.amazon.com/marketplace/pp/prodview-djm4c3ws7psby |
| S14 | Avigilon Alta pricing (competitor/third-party): https://www.spot.ai/blog/avigilon-pricing-2026 ; https://getsafeandsound.com/blog/avigilon-cost/ |
| S15 | Verkada pricing: https://www.verkada.com/pricing ; https://docs.verkada.com/docs/pricing-overview-de.pdf ; CDW 5-yr licence: https://www.cdw.com/product/verkada-video-security-cloud-license-camera-license-5-years-1-license/7808460 ; https://getsafeandsound.com/blog/verkada-cameras-price/ ; https://www.coram.ai/post/verkada-pricing |
| S16 | Intenseye pricing page: https://www.intenseye.com/pricing/ ; third-party estimate: https://www.xpay.sh/saas-pricing/intenseye/ |
| S17 | ZeroEyes pricing (<$60 per camera stream per month): https://zeroeyes.com/?p=21079 |
| S18 | Spot AI pricing: https://www.spot.ai/pricing-information ; https://getsafeandsound.com/blog/spot-ai-pricing/ |
| S19 | IPVM, AgentVi cloud analytics launched (innoVi pricing; monitored video $150–200 per camera per month): https://ipvm.com/reports/agentvi-cloud-analytics-launched |
| S20 | Solink pricing: https://www.capterra.com/p/148731/Solink-Loss-Prevention-System/ ; https://www.g2.com/products/solink/pricing ; https://www.spot.ai/blog/solink-pricing-2026 |
| S21 | Protex AI AWS Marketplace listing: https://aws.amazon.com/marketplace/pp/prodview-673or3sh2ujpe |
| S22 | NRF Impact of Theft & Violence: https://nrf.com/media-center/press-releases/retailers-see-fraud-schemes-evolve-as-shoplifting-declines-nrf-study-finds ; https://www.retaildive.com/news/nrf-shoplifting-stabilizing-online-fraud-grows/826710/ ; Pinkerton: https://pinkerton.com/our-insights/blog/retail-theft-crisis-53b-by-2027 |
| S23 | IFSEC (93% false alarms linked to installation/maintenance): https://www.ifsecglobal.com/video-surveillance/93-of-firms-reporting-excess-of-cctv-false-alarms-linked-to-poor-installation-or-maintenance/amp/ ; Eagle Eye alert fatigue: https://www.een.com/blog/fighting-alert-fatigue/ ; SecurityInformed: https://www.securityinformed.com/news/articles/co-2603-ga-co-2214-ga-co-1880-ga.16636.html ; https://www.securityinformed.com/insights/alerts-time-ai-tackling-control-room-co-1151-ga.1792564071.html |
| S24 | EU AI Act prohibited practices: https://www.dlapiper.com/en-ca/insights/publications/ai-outlook/2025/european-commission-publishes-guidelines-on-prohibited-ai-practices ; https://legalblogs.wolterskluwer.com/global-workplace-law-and-policy/the-prohibition-of-ai-emotion-recognition-technologies-in-the-workplace-under-the-ai-act/ ; https://algorithmwatch.org/en/ai-act-prohibitions-february-2025/ |
| S25 | FTC Rite Aid facial recognition ban: https://www.bloomberg.com/news/articles/2023-12-19/rite-aid-banned-from-ai-facial-recognition-by-ftc-after-misuse ; https://www.hoganlovells.com/en/publications/ai-governance-and-biometric-privacy-takeaways-from-the-ftcs-rite-aid-settlement |
| S26 | FCC National Security Advisory DA 25-927: https://docs.fcc.gov/public/attachments/DA-25-927A1.pdf ; Wiley Covered List roundup: https://www.wiley.law/alert-Covered-List-Roundup-FCC-Takes-Steps-to-Weed-Out-Equipment-with-Prohibited-Components-Grants-First-Robotics-Waiver ; IPVM: https://ipvm.com/reports/new-bipartisan-house-bill-on-fcc-covered-list-impact-on-hikvision-and-dahua-analyzed |
| S27 | Verkada AI-powered search: https://verkada.com/blog/ai-powered-search ; engineering (CLIP + vector DB): https://www.verkada.com/uk/blog/scaling-natural-language-video-search-inside-verkadas-breakthrough/ ; Sept 2024 launches: https://verkada.com/blog/september-2024-launches |
| S28 | NVIDIA VSS blueprint / video analytics AI agents: https://build.nvidia.com/nvidia/video-search-and-summarization/blueprintcard ; https://www.nvidia.com/en-us/use-cases/video-analytics-ai-agents/ ; https://developer.nvidia.com/blog/transform-video-into-instantly-searchable-actionable-intelligence-with-ai-agents-and-skills/ |
| S29 | Twelve Labs $100M Series B: https://siliconangle.com/2026/07/01/twelvelabs-raises-100m-bring-superintelligence-ai-video-models/ ; https://letsdatascience.com/news/twelvelabs-raises-100-million-to-scale-video-ai-88e3db02 ; model/pricing doc: https://www.twelvelabs.io/llms-full.txt |
| S30 | Spot AI agents: https://www.businesswire.com/news/home/20250116769428/en/Spot-AI-Launches-Industrys-First-Remote-Video-AI-Agent-for-Physical-Security ; https://www.artificialintelligence-news.com/news/spot-ai-introduces-the-worlds-first-universal-ai-agent-builder-for-security-cameras/ ; https://www.spot.ai/solutions/industrials ; https://www.cbinsights.com/company/spot-2 |
| S31 | Standard AI pivot: https://venturebeat.com/ai/exclusive-standard-ai-shifts-focus-to-computer-vision-analytics-for-retailers-now-valued-at-1-5-billion ; Grabango ceases operations: https://www.retaildive.com/news/grabango-ceases-operations/729628 ; Standard vs Trigo: https://www.cbinsights.com/compare/standard-cognition-vs-trigo-vision |
| S32 | Invisible AI: https://techcrunch.com/2022/09/28/invisible-ai-raises-15m-to-stick-worker-monitoring-cameras-in-factories ; Toyota: https://www.emarketer.com/content/toyota-invisible-ai-team-up-deploy-ai-computer-vision-system-factories |
| S33 | Hayden AI: https://www.techbrew.com/stories/2024/09/19/hayden-ai-public-transit-mta-nyc ; https://www.npr.org/2024/12/31/nx-s1-5213674/transit-systems-ai-cameras-bus-lanes |
| S34 | Wobot: https://inc42.com/buzz/video-analytics-platform-wobot-bags-2-5-mn-led-by-sequoia ; https://www.securitysales.com/news/interface-systems-unveils-ai-powered-video-analytics-solution-in-partnership-with-wobot/159730/ ; https://www.caplight.com/company/wobotai |
| S35 | Axis 2025 sales: https://www.axis.com/dam/public/permalink/270436/axis-sustainability-report-2025-en-US_270436.pdf ; ARTPEC-9: https://www.euroshop-tradefair.com/en/Home/Company_News/Axis_Communications_launches_six_new_network_cameras_based_on_ARTPEC-9_System-on-Chip |
| S36 | Bosch → Keenfinity/Triton: https://www.securitysales.com/news/bosch-sells-keenfinity-group-security-and-comm-tech-to-triton/613032/ ; https://securitytoday.com/Articles/2025/07/15/Sale-of-KEENFINITY-Group.aspx |
| S37 | Genetec Omdia ranking: https://www.genetec.com/press-center/press-releases/2025/08/genetec-continues-to-dominate-video-surveillance-software-market-according-to-latest-analyst-reports |
| S38 | BriefCam/Canon/Milestone; Vaidio demo: https://www.milestonesys.com/ja/articles/briefcam-2025-r1-smarter-video-analytics-stronger-performance/ ; https://aijourn.com/milestone-systems-to-launch-generative-ai-plug-in-for-xprotect-streamlining-video-review-and-response/ |
| S39 | Motorola Solutions FY2025: https://www.motorolasolutions.com/newsroom/press-releases/motorola-solutions-reports-q4-and-fy-2025-financial-results.html ; Memoori: https://memoori.com/motorola-solutions-video-surveillance-strategy/ |
| S40 | Eagle Eye: https://ipvm.com/reports/cloud-vms-for-$5-per-camera-per-month ; https://een.com/wp-content/uploads/2024/10/EE-AN045-Eagle-Eye-Cloud-VMS-Subscriptions-Explained.pdf |
| S41 | Spot AI on Eagle Eye pricing (competitor): https://www.spot.ai/blog/eagle-eye-networks-pricing-2026 |
| S42 | Spot AI & Rhombus funding: https://www.businesswire.com/news/home/20221116006095/en ; https://www.cbinsights.com/company/spot-2/financials ; https://www.cbinsights.com/company/rhombus-systems/financials |
| S43 | Coram: https://www.businesswire.com/news/home/20250115943800/en ; https://thenextweb.com/news/coram-35m-series-b-ai-physical-security ; https://dealroom.co/news/134464-coram-ai-raises-35m-series-b-to-bring-ai-to-security-cameras/ ; https://www.coram.ai/pricing |
| S44 | Lumana $40M Series A: https://www.lumana.ai/blog/lumana-secures-40-million-to-lead-the-next-era-of-ai-powered-video-intelligence ; https://siliconangle.com/?p=705450 |
| S45 | Lumana pricing: https://lumana.ai/pricing ; TCO guide: https://www.lumana.ai/blog/what-does-ai-video-surveillance-actually-cost-a-total-cost-of-ownership-guide-for-enterprise-deployments |
| S46 | Ambient.ai: https://dealroom.co/companies/ambient-ai/ ; https://www.securityinfowatch.com/ai/news/55415096/allegion-allegion-ventures-makes-second-strategic-investment-in-ambientai ; https://www.securitysales.com/news/securitas-technology-ambient-ai-partnership/617953/ |
| S47 | Actuate pricing page: https://actuate.ai/pricing/ ; Milestone partner listing: https://www.milestonesys.com/technology-partner-finder/actuate/real-time-ai-threat-detection |
| S48 | Conntour $7M seed: https://www.unite.ai/conntour-raises-7m-to-turn-security-cameras-into-search-engines ; https://www.prnewswire.com/il/news-releases/conntour-transforms-video-intelligence-with-limitless-ai-search-launches-with-7m-seed-round-302726063.html ; https://calcalistech.com/ctechnews/article/rk5onjgjbe |
| S49 | Irisity: https://memoori.com/irisitys-2025-restructuring-mixed-results-changes/?amp=1 ; https://www.kmworld.com/Articles/News/News/IRIS--by-Irisity-brings-expansive-enhancements-to-AI-powered-video-analytics-154861.aspx |
| S50 | Kogniz: https://www.securityinfowatch.com/video-surveillance/article/12412847/kogniz-makes-its-industry-debut-with-launch-of-aicam ; https://www.verizon.com/business/5g-edge-portal/partners/kogniz.html ; viisights: https://sourceforge.net/software/product/Enalytix/ |
| S51 | Everseen: https://techcrunch.com/2023/05/11/everseen-raises-over-70m-for-ai-tech-to-spot-potential-retail-theft ; https://siliconangle.com/2026/01/12/everseen-adds-conversational-intelligence-layer-ai-theft-prevention-system/ |
| S52 | Walmart/Everseen false positives: https://retailsystems.org/walmart-digital-eye-cameras-at-checkout-come-under-fire/ ; https://incidentdatabase.ai/cite/364/ |
| S53 | Veesion Series B: https://veesion.io/en/veesion-secures-e38m-series-b-to-expand-ai-powered-theft-prevention-globally/ ; https://thenextweb.com/news/us-shoplifting-epidemic-veesion-french-ai-cameras-startup-funding ; Trustpilot: https://www.trustpilot.com/review/veesion.io?page=2 |
| S54 | Auror Series C: https://auror.co/media-center/auror-continues-global-expansion-raises-82m-to-expand-public-safety-technology-mission ; https://itbrief.com.au/story/auror-raises-aud-72-6m-to-tackle-retail-crime-globally |
| S55 | Pathr.ai (acquired by Standard AI): https://www.cbinsights.com/company/pathr-ai |
| S56 | Deep North: https://techcrunch.com/2020/03/12/deep-north-raises-25-7m-for-ai-that-uses-cctv-to-build-retail-analytics/ ; RetailNext/Battery: https://www.businesswire.com/news/home/20250106217684/en/RetailNext-Announces-Majority-Growth-Investment-from-Battery-Ventures |
| S57 | Jewellery security: https://www.retailtouchpoints.com/features/exclusive-how-daniels-jewelers-is-using-vision-ai-to-better-serve-its-customers/141094/ ; https://sirixmonitoring.com/jewelry-store-security/ ; https://www.arcadian.ai/blogs/blogs/luxury-retail-security-solutions-how-arcadianai-ranger-protects-jewelry-amp-high-end-brands-from-modern-threats ; https://alphavision.ai/blogs/retail-news/how-ai-security-can-stop-smash-and-grab-heists-before-they-start ; https://deepsentinel.com/business/jewelry-store |
| S58 | Voxel Series B: https://www.voxelai.com/press/voxel-raises-44m-in-series-b-funding ; https://www.cbinsights.com/company/voxel-3/financials |
| S59 | Protex AI Series B: https://www.protex.ai/news/protex-ai-secures-36m-series-b-to-power-safer-and-smarter-industrial-workplaces-with-ai ; https://www.thinkbusiness.ie/articles/protex-ai-workplace-safety-funding/ |
| S60 | Intenseye funding: https://www.cbinsights.com/company/intenseye |
| S61 | Corvus Robotics: https://news.mit.edu/2024/corvus-autonomous-drones-precisely-track-warehouse-inventories-1220 ; https://www.cbinsights.com/company/corvus-robotics |
| S62 | Gather AI $40M: https://techcrunch.com/2026/02/09/gather-ai-maker-of-curious-warehouse-drones-lands-40m-led-by-keith-blocks-firm/ ; Dexory $100M: https://www.mmh.com/article/dexory_closes_100_million_funding_round |
| S63 | Sereact: https://tech.eu/2025/01/20/sereact-s-25m-series-a-raise-boosts-ai-robotics-zero-shot-visual-reasoning/ ; https://thenextweb.com/news/sereact-raises-110-million-series-b |

**Gaps and caveats in this research:**
- No primary pricing was found for Verkada licences (only reseller and third-party figures), Ambient.ai, Coram, Lumana, Everseen, Voxel or Wobot.
- Several price comparisons come from competitor blogs (Spot AI, Coram, Lumana) and carry bias.
- Funding totals for Eagle Eye, Actuate, Trigo, Kogniz, viisights, Nauto, Lytx, Vecna and i-PRO were not verified this session.
- Founding years are from public profiles and are approximate.
- Analyst market sizes are paywalled; figures are from press releases and summaries.
