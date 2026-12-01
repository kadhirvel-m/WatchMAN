# 06 — Business Models for an AI-on-CCTV Company (Jewellery + Logistics, India-first)

*Prepared 2026-12-01. Audience: solo founder, Tamil Nadu; ₹10–50 lakh budget; owns one jewellery shop and one logistics company (two captive pilot sites).*

> **Read this first: how far to trust the facts.** Live web verification failed while this note was being written. The session's web-search quota was already used up, and every direct fetch of a vendor page (Deep Sentinel, Intercom, Rhombus, Eagle Eye, Wobot, Locus) was blocked by the network. So the vendor prices, funding rounds and market facts below come from the analyst's knowledge up to mid-2026, **not** from pages checked today. They are labelled:
> - **[K]**: well-established public fact, high confidence.
> - **[K-verify]**: recalled figure, likely right in direction but should be checked before it goes in a pitch deck.
> - **[Est]**: the analyst's own estimate or assumption.
>
> The Sources section lists the URLs to check. Every INR price point, revenue figure and unit-economics number in this note is **[Est]**.

---

## 1. Executive summary

**Recommendation: sell a hybrid I'll call "Managed Outcome Subscription".** It combines:

1. **A fixed monthly subscription per site**, priced in rupees the buyer can relate to (for example "less than one security guard"). This is the main revenue line and the line investors will value as ARR.
2. **A small one-time setup and onboarding fee.** It covers installation cost and filters out tyre-kickers.
3. **An optional edge box, leased into the subscription** rather than sold. The founder should not finance cameras; work on the customer's existing DVR/NVR wherever possible.
4. **A capped, measurable kicker**, used only where the outcome can be audited:
   - for logistics, a share of reduction in damage/pilferage claims against an agreed baseline, or a per-shipment evidence fee;
   - for jewellery, **not** a theft-prevented fee, but a service-level credit ("if we miss a verified event, you get the month free").
5. **An optional human-verification layer** (a remote night-watch desk) as an add-on tier, introduced once there is enough density to staff it.

**Do not run pure RaaS or pure outcome pricing at launch.** "Theft prevented" cannot be proven, so it invites disputes. Revenue arrives late and lumpy, so it strains working capital. It can also pull the founder into liability conversations when theft happens anyway. Pure per-use pricing fails differently: Indian MSME buyers, jewellers most of all, dislike bills that change month to month and will throttle usage.

**Why this hybrid works:**
- It keeps 75–85% of revenue as predictable recurring subscription, which investors pay SaaS-like multiples for.
- It uses outcomes as a sales story and as an upsell, not as the billing basis.
- It fits the founder's cash: a ₹10–50L budget cannot fund hardware for hundreds of sites.

**Pricing anchors [Est], before 18% GST:**

| Segment | Setup | Base subscription per month | Kicker |
|---|---|---|---|
| Small jewellery shop | ₹9,999 | ₹4,999 | none |
| Jewellery chain | — | ₹3,999 per store + ₹9,999 HQ | none |
| Warehouse | ₹49,999 | ₹1,100 per camera (minimum ₹17,600) | claims-reduction share, capped |
| Logistics hub | — | ₹14,999 per hub | ₹0.25 per evidence-tagged shipment above an included quota |

**3-year base case [Est]:** about 375 sites, exit MRR about **₹33L** (ARR about ₹4 crore), blended ARPU about ₹8,850 per site per month, target gross margin 62–70%.

---

## 2. The models: definitions and real-world examples

### 2.1 Classic SaaS (per camera, per site, or tiers)
**What it is:** a recurring licence fee per camera or per site per month or year, usually in feature tiers.

**Examples:**
- **Eagle Eye Networks** sells cloud VMS per camera per month, almost entirely through dealers [K].
- **Spot AI** gives cameras free or cheaply and charges a per-camera software subscription [K-verify].
- **Wobot.ai** (Gurugram) sells per-camera/per-location SaaS on existing CCTV for QSR and retail SOP compliance [K].
- **Voxel** (workplace safety AI on existing cameras) sells per-site enterprise subscriptions [K].

**Where it fits:** this is the model VCs understand best, and the default for "AI on existing CCTV".

### 2.2 Hardware + licence bundle
**What it is:** the customer buys proprietary cameras or gateways **and** a mandatory per-device licence term (1, 3, 5 or 10 years). Without the licence the hardware stops being useful.

**Examples:**
- **Verkada**: hardware plus per-device licences; the company has passed roughly US$1B ARR according to 2025 reports [K-verify].
- **Rhombus**: the same pattern [K].

**Strength:** high upfront cash, lock-in.

**Weakness for an Indian MSME:** a CAPEX shock, and a direct clash with the commodity Hikvision/CP Plus/Dahua cameras already installed in almost every Indian shop.

### 2.3 Video Surveillance as a Service (VSaaS)
**What it is:** cloud recording, storage and viewing billed per camera per month, often by retention tier (7, 30 or 90 days). AI is bundled or charged as an add-on.

**Examples:**
- Eagle Eye Networks is the archetype [K].
- In India, telcos and ISPs (for example Airtel and Jio cloud-camera offers) and CP Plus cloud plans sell low-priced consumer and SMB VSaaS [K-verify].

**Economics:** margin depends on bandwidth and storage, and upload bandwidth at Indian shops is a real constraint. VSaaS is a commodity layer. Use it as a feature, not the business.

### 2.4 Managed service / remote video monitoring (human in the loop)
**What it is:** AI flags events, and trained operators in a monitoring centre verify them and act (talk-down siren, call the owner, call police). Billing is per site or per camera per month and includes the human labour.

**US examples:**
- **Deep Sentinel**: its own camera kit plus "live guard" plans, historically about US$50–100+/month depending on residential or business plan [K-verify].
- **Pro-Vigil**: remote video monitoring plus mobile surveillance trailers, quote-based [K].
- **Actuate**: AI threat detection sold per camera to monitoring centres and integrators. It is B2B2B, so the monitoring company owns the end customer [K].

**India examples:** ATM/bank "e-surveillance" is a mature RBI-driven category. Providers include **Securens Systems** and **Integrated Active Monitoring (IAM)**, which run central monitoring of tens of thousands of ATMs and branches with two-way audio, typically on per-site monthly contracts [K-verify].

**On "SecureEye":** the brief named SecureEye as a possible Indian remote-monitoring firm. That could not be verified. "SecurEye" is best known as an Indian CCTV hardware brand, not a remote-monitoring company [K-verify]. Do not cite it as a monitoring competitor without checking.

**The guard-replacement angle:** large guarding firms such as **SIS Group** have added "e-surveillance / remote monitoring" lines to replace or augment guards [K-verify]. A TN security guard costs an agency client roughly **₹18,000–28,000 per guard per month**, and covering one post 24×7 takes about 3 guards [Est]. That gives a strong price anchor.

### 2.5 Pay-per-use / usage-based
**What it is:** billing per alert, per camera-hour processed, per event, per forensic search, or per API call.

**Examples:**
- Cloud vision APIs (AWS Rekognition Video, Google Video Intelligence) bill per minute of video analysed [K].
- Some integrators' AI search tools charge per query or per hour of footage [K-verify].
- Logistics has a natural unit: **per shipment / per AWB** (for example a "proof-of-handling" clip attached to each parcel scan).

**Problems:**
- Customers cannot predict the bill.
- "Per alert" creates a perverse incentive: more alerts means more revenue, even though false positives are what customers hate most.

### 2.6 Outcome-based pricing
**What it is:** the customer pays only when a defined result is achieved. Examples are a share of loss prevented, of claims reduced, or of shrink reduction, or a fee per resolved incident.

**The 2024–2026 trend in AI software:**
- **Intercom Fin**: US$0.99 per AI resolution [K].
- **Zendesk**: announced outcome-based pricing for its AI agents (pay per automated resolution) in 2024 [K].
- **Sierra** (Bret Taylor): charges on outcomes such as resolved conversations or saved cancellations [K].
- **Salesforce Agentforce**: started at about US$2 per conversation, then moved toward "Flex Credits" (per action) in 2025 [K-verify].

**The lesson:** outcome pricing works where the outcome is **logged by the software itself** (a ticket marked resolved). It works badly where the outcome is a **counterfactual** ("theft that would have happened").

**In loss prevention:** gain-share contracts exist in large retail shrink programmes and in insurance-linked telematics, but they are rare for SMB CCTV.

### 2.7 RaaS ("Results/Robots-as-a-Service")
**What it is:** the vendor owns the assets (hardware, software, operations) and the customer pays per unit of delivered work or result.

**Robotics origin:**
- **Locus Robotics** charges warehouses a subscription per robot instead of a capital sale [K].
- **Formic** charges per hour of robot work, with no upfront cost [K].

**In video AI:** RaaS would mean the vendor installs cameras, edge compute and AI, and bills per "secured site-night" or per verified incident handled. The capital burden sits on the vendor. Robotics RaaS firms financed fleets with venture debt and equipment financing, which a ₹10–50L founder cannot match at scale.

### 2.8 Dealer / white-label licensing
**What it is:** a wholesale software licence to CCTV installers, system integrators, alarm companies or monitoring centres. They resell it under their brand or co-branded.

**Examples:**
- Eagle Eye and Actuate are channel-first [K].
- In India, Eagle Eye **acquired Bengaluru-based Uncanny Vision** (2021–22) to bring AI analytics into its channel [K-verify].
- Videonetics (Kolkata) sells VMS and analytics through SIs into government and enterprise [K].

**Trade-off:** fast reach through the hundreds of CCTV dealers in TN, at about 40–60% lower price per camera to the vendor and with less control of the customer.

### 2.9 Hybrids (what most winners actually run)
- **Verkada:** hardware + licence + an optional monitoring/guard add-on [K-verify].
- **Deep Sentinel:** hardware + monitoring subscription.
- **Intercom:** seats + per-resolution.
- **Locus:** RaaS subscription + professional services.

The pattern is a **predictable base plus a variable kicker tied to value**.

---

## 3. Comparison across criteria

### 3.1 Scoring matrix (1 = poor, 5 = excellent, for this founder and market) [Est]

| Model | Revenue predictability | Valuation multiple | Cash flow (early) | Sales cycle speed | Attribution ease | Dispute risk (5 = low) | Gross margin | Scalability (solo) | Fit: jewellers | Fit: logistics | **Total /50** |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Classic SaaS (per camera/site) | 5 | 5 | 3 | 4 | 5 | 5 | 5 | 5 | 4 | 4 | **45** |
| Hardware + licence bundle | 4 | 3 | 4 | 2 | 5 | 4 | 3 | 3 | 2 | 3 | **33** |
| VSaaS (cloud recording) | 5 | 3 | 3 | 3 | 5 | 5 | 2 | 3 | 3 | 3 | **35** |
| Managed monitoring (human-in-loop) | 4 | 2 | 3 | 3 | 4 | 3 | 2 | 1 | 5 | 3 | **30** |
| Pay-per-use (alert/hour/search) | 2 | 3 | 2 | 4 | 4 | 3 | 4 | 4 | 1 | 3 | **30** |
| Outcome-based (share of loss prevented) | 1 | 2 | 1 | 2 | 1 | 1 | 4 | 2 | 1 | 3 | **18** |
| Pure RaaS (vendor owns assets) | 4 | 2 | 1 | 3 | 3 | 3 | 2 | 1 | 3 | 3 | **25** |
| Dealer / white-label | 3 | 3 | 4 | 4 | 5 | 4 | 4 | 5 | 3 | 2 | **37** |
| **Recommended hybrid** (sub + setup + leased edge + capped kicker + optional monitoring) | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 5 | 5 | **42** |

**Why the hybrid scores slightly below pure SaaS on paper, and still wins in practice:**
- Pure SaaS scores highest on paper, but SMB buyers in India rarely buy "software for cameras". They buy a reassurance service.
- The hybrid wraps SaaS economics in a service story that closes deals.

### 3.2 Criteria detail

**Revenue predictability**
- Subscriptions with annual prepay are the most predictable.
- Usage and outcome revenue is volatile and seasonal. Logistics volumes spike in the Diwali/festive season and the end-of-quarter push; jewellery spikes at Akshaya Tritiya, Diwali and wedding season.
- Outcome revenue can fall to zero precisely *because* the product works: theft drops, so there are no "saves" to bill.

**Valuation multiples (directional, [K-verify] / [Est])**

| Revenue type | Typical multiple |
|---|---|
| Public SaaS, 2025–26 | ~5–8× forward revenue |
| Private early-stage AI-native SaaS with strong growth and net retention above 110% | often 10–20×+ ARR at seed/Series A |
| Indian vertical SaaS at Series A | 6–12× ARR |
| Hardware-heavy revenue | 1–3× |
| Services / manned monitoring | 0.8–2× revenue, or 6–10× EBITDA |
| Usage-based revenue | SaaS-like multiples **if** it is recurring and committed (minimums); discounted if transactional |
| Outcome revenue | typically haircut until 2+ years of history prove repeatability |

The implication: label and report **committed subscription ARR** separately from kicker revenue.

**Cash flow**
- Hardware sale and setup fees bring cash in early.
- Annual prepay (with a 10–15% discount) is the best cash lever for a bootstrapped founder.
- RaaS and outcome models defer cash for 3–12 months while the founder carries hardware and operating cost.

**Sales cycle [Est]**

| Buyer | Typical cycle | Decision-maker |
|---|---|---|
| Small jeweller | 1–4 weeks | owner |
| Jewellery chain | 1–3 months | promoter + IT/security head |
| 3PL / warehouse | 1–4 months | ops + finance + sometimes the client brand |
| Enterprise logistics | 3–9 months | procurement, InfoSec review |

Outcome contracts add 1–2 months, because baselines must be negotiated.

**Attribution: how do you prove "theft prevented"?** You cannot directly. Options, from weakest to strongest:
1. Count of alerts. Weak, and it rewards noise.
2. **Verified incidents caught** (a human-confirmed clip). Moderate, and auditable.
3. Before/after **shrink or stock-variance rate** against a baseline period. Moderate, but confounded by season, staff changes and stock mix.
4. **Claims / damage-claim rate per 10,000 shipments** against a baseline, with the client's own claim ledger as the source of truth. Strong in logistics.
5. Holdout or A/B: some docks or counters covered, some not, for N weeks. Strongest, but hard to sell.

Jewellery shrink is rare, high-value and lumpy (one ₹3L chain lost in a sleight-of-hand swap), so statistical attribution is nearly impossible at single-shop scale. Logistics claims are frequent, low-value and logged, so attribution is feasible.

**Disputes:** outcome and per-alert models generate billing disputes ("that wasn't a real theft"; "volume dropped because of a client loss, not your AI"). MSME buyers often delay or short-pay. The 45-day MSME payment rule (Section 43B(h) of the Income-tax Act, effective FY2023-24) helps only if the founder is Udyam-registered *and* the buyer is not itself a micro/small enterprise that ignores it [K-verify].

**Gross margin [Est]**

| Model | Gross margin |
|---|---|
| Pure software on the customer's DVR, inference on a leased edge box | 65–80% |
| Cloud inference per camera | 50–70% (GPU and bandwidth cost) |
| Human monitoring | 30–50% |
| Hardware resale | 10–25% |

**GST and tax (India) [K / K-verify]**
- SaaS and IT services carry **18% GST** (SAC 9983 / 998314-998316 family).
- CCTV cameras and NVRs are also generally 18%.
- **Leasing** of equipment is taxed at the same rate as the goods: 18%.
- **Most B2B buyers can claim input tax credit (ITC)**, so 18% is cost-neutral for GST-registered jewellers and logistics firms. Jewellery itself is 3% GST, but the shop's purchases of services remain creditable.
- Composition-scheme or unregistered tiny shops cannot claim ITC, so for them 18% is a real 18% price increase. Quote "+GST" clearly.
- Buyers may deduct **TDS** under section 194J (2% technical services) or 194C (contracts). Plan for it in cash flow.
- **Outcome/gain-share fees are still taxable supplies at 18%.** Invoice them as "performance-linked service fee", never as "commission" or "insurance-like compensation".

**Contracts**
- SaaS: a 12-month MSA plus order form, auto-renewal, 30-day termination after the lock-in, a liability cap equal to 12 months' fees, explicit exclusion of guarantee against loss, and DPDP-compliant data processing terms.
- Outcome kicker: a separate **Performance Schedule** with baseline, measurement method, data source, cap, floor and dispute-resolution steps (a joint review of clips, then escalation).

**DPDP Act 2023:** the DPDP Rules were notified in **November 2025**, with phased compliance through about 2027 [K-verify]. CCTV footage of identifiable people is personal data. You need signage/notice, purpose limitation, retention limits, and processor obligations to the shop (the data fiduciary). Face recognition raises the bar further; avoid it at launch.

---

## 4. What Indian VCs fund in this category

Funding facts below are **[K-verify]**; confirm round sizes before quoting them.

| Company | HQ | Model | Funding signal |
|---|---|---|---|
| **Wobot.ai** | Gurugram | SaaS per camera/location on existing CCTV (QSR, retail ops, compliance); US-heavy revenue | Series A (~US$10M range, 2022–23) [K-verify] |
| **Staqu** (JARVIS) | Gurugram | Enterprise/government licences and projects; retail and law-enforcement video AI | Multiple smaller rounds; known for UP Police work [K-verify] |
| **Uncanny Vision** | Bengaluru | Edge AI (ANPR, people analytics) licensed via SIs | Acquired by Eagle Eye Networks [K-verify] |
| **Videonetics** | Kolkata | VMS + analytics, SI/government-led | Strategic/PE-type capital [K-verify] |
| **Agrex.ai, Gram Vaani-era CV startups, others** | various | Retail/enterprise video analytics SaaS | Seed / angel [K-verify] |
| **Veesion** (France; benchmark) | Paris | Per-store monthly SaaS for gesture-based shoplifting detection, on existing cameras | Series B ~€38M (2024) [K-verify] |
| **Voxel** (US; benchmark) | San Francisco | Per-site safety SaaS on existing cameras | Series B ~US$44M (2024) [K-verify] |
| **Spot AI** (US; benchmark) | San Francisco | Low-cost hardware + per-camera software subscription | Series B [K-verify] |
| **Everseen** (Ireland; benchmark) | Cork | Enterprise licences to big-box retailers (self-checkout loss) | Large growth round [K-verify] |

**Pattern:** every funded player in the comparable set sells **recurring software subscriptions on existing cameras**, sometimes with low-cost proprietary hardware. None is funded on pure outcome-share or manned-monitoring economics; manned monitoring is funded as a services/PE business.

**Indian investors who back vertical SaaS / deep-tech at seed and Series A include:** Blume Ventures, Stellaris, Elevation, Accel India, Kalaari, Speciale Invest, Inflection Point, Indian Angel Network, 100X.VC, and Chennai-based funds/angels such as the Chennai Angels [K-verify].

**What they will diligence:**
- committed ARR and net revenue retention;
- gross margin above 60%;
- hardware share of revenue below about 20%;
- logo concentration (your own two companies will be **excluded** from traction metrics, or discounted as related-party revenue);
- a channel strategy beyond the founder's network.

---

## 5. Recommended hybrid: "Managed Outcome Subscription"

### 5.1 Design principles
1. **Bring your own camera (BYOC) first.** Plug into the customer's existing DVR/NVR (RTSP/ONVIF). Replace or add cameras only where coverage is bad, at pass-through cost plus 10–15%.
2. **Edge box leased, never financed at scale.** A small edge device (Jetson/Hailo/Intel class) of roughly ₹22,000–40,000 [Est] is bundled into the subscription and stays the founder's asset. Where the customer prefers CAPEX, sell it with a 3-year subscription commitment.
3. **Price against the guard, not against software.** One 24×7 guard post costs about ₹55,000–80,000 a month [Est]. A ₹5,000–20,000 a month AI service is an easy comparison.
4. **Outcome is a kicker or credit, capped, and only where the data source belongs to the client** (claims ledger, stock audit).
5. **Annual prepay discount of 10–15%** to fund growth.

### 5.2 Jewellery pricing [Est] (all prices exclude 18% GST)

| Item | **Small shop "Kavalan Lite"** (1 counter area, ≤8 cams) | **Mid shop "Kavalan Pro"** (≤16 cams) | **Chain** (per store, 5+ stores) |
|---|---|---|---|
| Setup / onboarding (zone mapping, counter calibration, WhatsApp alert set-up, staff briefing) | ₹9,999 (waived on annual prepay) | ₹19,999 | ₹14,999 per store + ₹25,000 HQ integration |
| Edge box | Leased, included | Leased, included | Leased, included; outright ₹35,000 optional |
| Base subscription per month | **₹4,999** | **₹8,999** | **₹3,999 per store + ₹9,999 HQ dashboard** |
| Core features | Counter tray-count / sleight-of-hand swap alerts, after-hours intrusion, cash-drawer and safe-room access, staff-absent-from-counter, 30-day event clip vault | + customer dwell/footfall, gold-loan counter monitoring, POS/billing video sync | + cross-store analytics, central loss-prevention reviewer access, audit reports |
| Night human-verification add-on (once the monitoring desk exists) | +₹2,499 per month | +₹3,999 per month | +₹2,499 per store per month |
| Outcome element | **SLA credit:** if a verified theft occurs in a monitored zone during armed hours and no alert fired, the next month is free (capped at 1 month per year) | Same | Same + quarterly shrink review |
| Annual prepay | ₹53,990 per year (10% off) | ₹97,190 per year | negotiated |

**Why no theft-share for jewellers:**
- The events are rare and high-value.
- Owners think in "fixed monthly expense + trust".
- A percentage of "loss prevented" would feel like the vendor profiting from the shop's fear, and would trigger disputes.
- The SLA credit gives the confidence of outcome pricing without exposing the founder to uncapped liability.

### 5.3 Logistics pricing [Est]

| Item | **Warehouse** (16–64 cams, FC/3PL) | **Hub / cross-dock** (8–16 cams, parcel sortation) |
|---|---|---|
| Setup | ₹49,999 (site survey, dock mapping, WMS/scan integration) | ₹24,999 |
| Edge box | Leased (1 per ~16 cams), included | Leased, included |
| Base subscription | **₹1,100 per camera per month, minimum 16 cams (₹17,600)** | **₹14,999 per hub per month** (up to 16 cams) |
| Core features | Dock-door activity, loading/unloading counts, rough handling, pilferage gestures, PPE/forklift zone safety, after-hours intrusion, idle-dock time | Scan-to-video linkage (AWB → clip), mis-sort, package throw/drop detection, tamper alerts |
| Usage kicker | Video evidence pack per disputed claim: ₹199 per pack beyond 20 per month | **₹0.25 per shipment** evidence-tagged above an included 30,000 per month |
| Outcome kicker (optional, contract year 2 or after a 90-day baseline) | **15% of verified reduction in damage/pilferage claim payouts vs baseline**, capped at 100% of annual base subscription, floor 0 (the base is never at risk) | Same structure, or ₹X per 10,000-shipment reduction in claim rate |
| SLA | 99% uptime of analytics per month; alert latency under 60 seconds; credit of 5% of the monthly fee per 1% shortfall | Same |
| Annual prepay | 12% off | 12% off |

**Example warehouse, 32 cameras:**
- Base: 32 × ₹1,100 = ₹35,200 a month.
- If baseline claims are ₹6L a year and the AI-linked process reduces them by 40% (₹2.4L), the kicker is 15% × ₹2.4L = ₹36,000 a year (about ₹3,000 a month).

The kicker is deliberately small. It is a **trust signal**, not the business.

### 5.4 How to measure outcomes (baselines, KPIs, SLAs)

**Baseline protocol (mandatory before any outcome clause):**
1. **Shadow period, 30–90 days.** The AI runs and logs, but alerts don't go to the client (or go only to the founder). This measures the "natural" event rate and tunes false positives.
2. **Historical data, 6–12 months.** Use the client's records: stock-audit variance (jewellery: gross weight variance per audit cycle); claim ledger, RTO/damage rates, shortage complaints (logistics).
3. **Normalisation.** Use rates, not totals: claims per 10,000 shipments, variance per ₹1 crore of stock turnover. Adjust for season using the same months of the prior year.
4. **Joint sign-off.** Both parties sign the baseline document, which becomes an annex to the contract.

**KPIs to report monthly:**

| Area | KPIs |
|---|---|
| Both | Verified incidents (human-confirmed); false-positive rate (target under 1 per camera per week after tuning); mean alert latency; uptime |
| Jewellery | Counter-tray mismatch events; after-hours access events; time-to-review; stock-audit variance trend |
| Logistics | Claims per 10k shipments; damage-at-dock incidents; evidence-pack hit rate (share of disputed claims where the clip was found); dock idle time; safety violations |

**SLA design:** commit only to what you control (uptime, latency, report delivery, clip retrieval time). **Never commit to "zero theft".**

### 5.5 Three-year revenue model [Est]

**Assumptions:**
- Blended effective MRR per site including add-ons and amortised kickers: small jeweller ₹5,500; chain store ₹4,500; warehouse ₹28,000; hub ₹15,000.
- Setup fees as in the tables: average ₹10k / ₹15k / ₹50k / ₹25k.
- Revenue assumes a **linear ramp** within each year. Year 1 will likely land at about 60–70% of the figure shown, because the first 3–4 months go to pilots on the founder's own sites, which are **excluded** from the counts.
- No price increases are assumed.

**Sites at year end (small jewellers / chain stores / warehouses / hubs):**

| Case | Y1 | Y2 | Y3 |
|---|---|---|---|
| Conservative | 15 / 0 / 3 / 4 = **22** | 40 / 10 / 8 / 12 = **70** | 80 / 30 / 15 / 25 = **150** |
| Base | 25 / 10 / 5 / 6 = **46** | 80 / 40 / 15 / 25 = **160** | 180 / 100 / 35 / 60 = **375** |
| Aggressive | 40 / 20 / 8 / 10 = **78** | 150 / 100 / 30 / 50 = **330** | 350 / 250 / 70 / 120 = **790** |

**Outputs:**

| Case | Year | Exit MRR | Exit ARR | Revenue in year (subs + setup) | Blended ARPU per site per month |
|---|---|---|---|---|---|
| Conservative | Y1 | ₹2.3L | ₹27L | ₹18L | ₹10,300 |
| | Y2 | ₹6.7L | ₹80L | ₹62L | ₹9,560 |
| | Y3 | ₹13.7L | ₹1.64 Cr | ₹1.36 Cr | ₹9,130 |
| **Base** | Y1 | ₹4.1L | ₹50L | ₹33L | ₹8,970 |
| | Y2 | ₹14.2L | ₹1.70 Cr | ₹1.29 Cr | ₹8,840 |
| | Y3 | **₹33.2L** | **₹3.98 Cr** | ₹3.22 Cr | ₹8,850 |
| Aggressive | Y1 | ₹6.8L | ₹82L | ₹55L | ₹8,770 |
| | Y2 | ₹28.7L | ₹3.44 Cr | ₹2.57 Cr | ₹8,680 |
| | Y3 | ₹68.1L | ₹8.17 Cr | ₹6.61 Cr | ₹8,620 |

**Revenue mix:** in the base case, logistics is about 13% of sites but about 50% of MRR. Jewellery gives logo count, references and fast cycles; logistics gives ARPU.

**What each case requires:**
- **Aggressive:** dealer/white-label channel partners from Y2, and at least 1–2 hires (installer/support + sales).
- **Base:** about 3–5 people by Y3.
- **Conservative:** reachable solo plus 1 field technician.

### 5.6 Unit economics [Est]

**Cost to serve per site per month (COGS):**

| Cost line | Jewellery shop | Warehouse |
|---|---|---|
| Edge box amortisation (36 months) | ~₹900 | ~₹2,000–3,000 |
| Cloud (event clips, dashboard, model updates) | ~₹300 | ~₹1,500 |
| WhatsApp/SMS alerts | ~₹100 | — |
| Field support | ~₹500 | ~₹4,000+ |
| Payment/bank and other | ~₹100 | — |
| **Total** | **~₹1,900** | **~₹10,600** |

The warehouse total includes the larger box count and more support.

| Metric | Small jeweller | Chain store | Warehouse | Hub |
|---|---|---|---|---|
| ARPU (per month) | ₹5,500 | ₹4,500 | ₹28,000 | ₹15,000 |
| Gross margin | 65% | 70% | 62% | 65% |
| Gross profit per month | ₹3,575 | ₹3,150 | ₹17,360 | ₹9,750 |
| CAC (blended field visits, demo, association events, referral fee; excludes founder salary) | ₹20,000 | ₹15,000 | ₹1,50,000 | ₹75,000 |
| CAC payback | **5.6 months** | **4.8 months** | **8.6 months** | **7.7 months** |
| Monthly logo churn assumed | 2.0% | 1.2% | 1.5% | 2.0% |
| LTV (GP ÷ churn) | ₹1.8L | ₹2.6L | ₹11.6L | ₹4.9L |
| LTV : CAC | 8.9× | 17.5× | 7.7× | 6.5× |

**Caveats:**
- These ratios flatter, because CAC excludes the founder's time and churn is unproven.
- With fully loaded CAC (double the figures) and doubled churn, LTV:CAC falls to about 2–4×. That is still viable.
- Setup fees (₹10k–50k) offset 50–100% of CAC, which is the main reason to keep them.

**Funding implication:** at ₹10–50L, the binding constraint is **edge hardware float** (about ₹30k per site deployed before cash returns). 100 sites therefore tie up about ₹30L. Mitigations:
- annual prepay;
- the setup fee;
- a "customer buys box" option for larger buyers;
- equipment financing / NBFC leasing once there are 50+ sites;
- SIDBI/CGTMSE-backed working-capital loans [K-verify].

---

## 6. Risks of RaaS and outcome pricing for a solo founder, with mitigations

| Risk | Why it bites | Mitigation |
|---|---|---|
| **Working capital** | Vendor-owned hardware plus revenue paid in arrears. 50 sites × ₹30–60k = ₹15–30L locked, which is most of the budget | BYOC; lease only the edge box; setup fee; annual prepay; customer-owned box for chains and warehouses; NBFC equipment lease later |
| **Liability when theft happens anyway** | A customer may claim "you were supposed to stop it". Jewellery losses can be ₹lakhs to crores in one incident (armed robbery, tunnel burglary) | MSA: no guarantee against loss; the service is "detection and notification"; liability cap = 12 months' fees; no consequential losses; the customer stays responsible for guards, safes, insurance; SLA credits are the **sole remedy** for missed alerts |
| **Insurance** | Indian jewellers' block policies (for example jewellers' block insurance from PSU and private insurers) are what pay out for losses; you are not an insurer | Carry **Professional Indemnity / Technology E&O** and **Cyber** cover (each in the low ₹lakh premium range for small limits [Est]). Explore partnering with insurers/brokers for **premium discounts** on AI-monitored shops; that is a strong sales hook and a future distribution channel |
| **Attribution disputes / non-payment** | Gain-share invoices are contested; MSMEs delay | Outcome kicker only in logistics, only after a signed baseline, capped, invoiced quarterly with the clip evidence attached; base subscription never at risk; e-mandate/UPI AutoPay or NACH for subscriptions |
| **False-alarm fatigue → churn** | Alert spam makes owners mute WhatsApp | Shadow-mode tuning; per-customer thresholds; KPI: under 1 false positive per camera per week; human verification for night alerts |
| **Operational load (24×7)** | A manned monitoring desk is a people business: shifts, attrition, quality | Don't run a 24×7 desk until about 80–100 sites justify 5+ operators; before that, AI → owner WhatsApp; or partner with an existing ATM e-surveillance centre on white-label terms |
| **Related-party traction** | Investors discount revenue from the founder's own companies | Treat own sites as design partners and case studies; get at least 10 arm's-length paying customers before fundraising |
| **Privacy / DPDP / labour** | Staff monitoring and customer imagery; face recognition is sensitive | No face recognition at launch; notice signage; 30-day retention default; DPA in contracts; role-based access; data in India |
| **Hardware obsolescence** | Edge boxes become outdated in 3–4 years | 36-month amortisation; model compression; hardware refresh priced into year-4 renewals |
| **Price compression** | CP Plus/Hikvision bundle "AI" features on NVRs cheaply | Compete on vertical workflows (tray-count, AWB-to-clip), service and outcomes reporting, not on generic detection |

---

## 7. Go-to-market sequencing for the model

1. **Months 0–4: pilots on own sites.** The jewellery shop and the logistics hubs/warehouse run in shadow mode, then live. Produce baseline documents and two case studies with measured KPIs.
2. **Months 3–9: first 20–40 paying sites.**
   - Jewellery: the founder sells directly through TN jewellers' associations (Chennai, Coimbatore, Madurai, Tiruchirappalli, Salem) and gold-loan/pawn shops (a similar risk profile).
   - Logistics: sell to the founder's peers and to customers' 3PLs.
   - Fixed subscription plus SLA credit only.
3. **Months 9–18: add the logistics outcome kicker** for customers with 90+ days of baseline. Recruit 3–5 CCTV dealers on 20–30% recurring revenue share (dealer model, co-branded).
4. **Months 18–36: night human-verification tier and insurer partnership.** A white-label licence for monitoring centres is optional. Fundraise on committed ARR.

---

## 8. Bottom line

- **Bill like SaaS, sell like a guard service, and prove value like an outcome vendor, without being paid only on outcomes.**
- Jewellers get a fixed monthly fee with an SLA credit.
- Logistics customers get a per-camera/per-hub fee plus a small, capped, baseline-verified claims-reduction share and per-shipment evidence fees.
- Keep hardware light (BYOC + leased edge), collect setup and annual prepay, and report committed ARR separately from variable revenue.

This positions the company for Indian seed/Series A investors, who in this category fund recurring software on existing cameras, not outcome-share or manned-service businesses.

---

## Sources (to verify; live fetch failed during preparation)

None of these pages could be opened while this note was written. Each entry says what to check there.

**Deep Sentinel: plans and live-guard pricing**
- https://www.deepsentinel.com/pricing
- https://www.deepsentinel.com/business

**Pro-Vigil: remote video monitoring and mobile units**
- https://www.pro-vigil.com

**Actuate: AI threat detection via monitoring centres**
- https://actuate.ai

**Verkada: hardware + licence model; licensing FAQ**
- https://www.verkada.com
- https://www.verkada.com/pricing/

**Rhombus: hardware + licence**
- https://www.rhombus.com/pricing/

**Eagle Eye Networks: VSaaS, dealer model**
- https://www.een.com
- Uncanny Vision acquisition: https://www.een.com/news/

**Spot AI**
- https://www.spot.ai

**Veesion: gesture-based theft detection; funding news**
- https://veesion.io

**Everseen**
- https://everseen.ai

**Voxel: safety AI; Series B news**
- https://www.voxelai.com

**Intercom Fin: US$0.99 per resolution**
- https://www.intercom.com/pricing
- https://fin.ai/pricing

**Zendesk: outcome-based pricing for AI agents (2024 announcement)**
- https://www.zendesk.com/newsroom/

**Sierra: outcome-based pricing**
- https://sierra.ai/blog

**Salesforce Agentforce pricing**
- https://www.salesforce.com/agentforce/pricing/

**Locus Robotics RaaS**
- https://locusrobotics.com

**Formic: pay-per-hour robots**
- https://formic.co

**Wobot.ai**
- https://wobot.ai

**Staqu (JARVIS)**
- https://www.staqu.com

**Videonetics**
- https://www.videonetics.com

**Securens Systems: e-surveillance, India**
- https://www.securens.in

**Integrated Active Monitoring: e-surveillance, India**
- https://www.iamsecurity.in *(domain to verify)*

**SIS Group: guarding and e-surveillance**
- https://www.sisindia.com

**GST rates on services (SAC 9983) and on leasing**
- https://cbic-gst.gov.in

**Income-tax section 43B(h): MSME 45-day payments**
- https://incometaxindia.gov.in

**DPDP Act 2023 and DPDP Rules 2025**
- https://www.meity.gov.in/data-protection-framework

**Indian startup funding databases (to confirm the rounds in section 4)**
- https://inc42.com
- https://entrackr.com
- https://www.vccircle.com
- https://tracxn.com

*Every INR price, revenue projection and unit-economics figure in this document is an analyst estimate **[Est]**. It should be validated through the founder's own pilots and 15–20 customer price-discovery interviews before it is committed to.*
