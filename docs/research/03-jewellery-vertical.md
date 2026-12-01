# Vertical Deep-Dive: AI Video Analytics for Jewellery Shops (India first, then global)

*Research date: 2026-12-01. Facts carry a source number. Anything marked **[EST]** is my own estimate or inference, not a sourced figure. Vendor claims are marketing and have not been independently verified.*

---

## 1. Executive summary

- **The niche is real and almost empty.** I found no company in India or abroad that ships a mature, jewellery-native computer-vision product for the core counter problems: tray/item counting, sleight-of-hand ("switching") detection, tray-out timers, and reconciling those counts with billing. All the vendors that market to jewellers are generic retail or security video-analytics platforms with a jewellery landing page. They sell footfall, heatmaps, intrusion, face blacklists and staff attendance [1][2][3][9][27].
- **Honest count.** About **20 named companies** market video AI or CCTV analytics to jewellers worldwide: about 11 Indian or India-active and about 9 global. **None is jewellery-only.** I would call **about 4 "jewellery-focused" in messaging** (Agrex AI, LaneakTech, AIVZN, ArcadianAI/Surveillant-type US pages) and **0 jewellery-specialised in product depth**. RFID smart-tray vendors (2CQR, Haritha, Omunim, Jewelsteps, Chainway) solve inventory without video. The ERP vendors (Marg, Tally, Omunim, WinGold, etc.) have no visible CCTV integration [13][24][25].
- **The pain is acute and well documented.** In 2025–26 there were daily press reports of fake-for-real switching (Delhi, Mumbai, Hyderabad, MP), 14–50-second helmeted armed robberies (Bihar, Delhi, Navi Mumbai, Mysuru), after-hours burglaries (the Tanishq Madurai outlet, Nov 2026, reportedly ₹15–50 cr), and staff/karigar theft (Bengaluru, Mumbai Zaveri Bazaar) [5][6][14][15][16][17][18][19][20][21].
- **Regulation pushes CCTV but not AI.** Police in Ahmedabad, Kolkata, Ludhiana, Mysuru, Jammu and Balasore have mandated or advised CCTV for jewellers, with 15–30-day retention and remote monitoring [10]. Jewellers-block insurers list CCTV as an expected safeguard, and missing footage has appeared in claim disputes [11]. Jewellers' associations in Bihar, UP, Chhattisgarh, MP and Jharkhand adopted "show your face" rules in January 2026 [22]. A masked-face entry alert maps directly onto that existing behaviour.
- **Market.** India has roughly **3.85–5+ lakh jewellers** [8][23]. About **2.08 lakh are BIS-registered for gold hallmarking** [26], which is a good proxy for the formal, addressable base. The organised share is about **36–38%** (FY25/CY25) and rising [7].
- **Sizing [EST].** India TAM is **about ₹475–700 cr/yr** for AI software on existing CCTV. SAM is **about ₹200–250 cr/yr** (chains, regional chains, and formal mid-size shops in the 8–10 big jewellery states). A realistic 3-year SOM is **₹12–20 cr ARR** (4,000–6,000 stores).
- **Willingness to pay [EST].** Small single shop: ₹999–1,999/month. Regional showroom: ₹3,000–6,000/month. Chain flagship: ₹8,000–15,000/month. For comparison, one guard costs ₹16–35k/month [29] and an 8-camera CP Plus kit costs about ₹15–33k one-time [28].
- **Recommendation.** Lead with a **"Counter Guard" wedge**: tray-out timer, customer-left-alone alert, items-on-mat count at open vs close, masked/helmet entry alert, after-hours intrusion, and safe-open logging. Deliver alerts on WhatsApp, run on the shop's existing Hikvision/CP Plus/Dahua NVR, and price per store. Add POS/ERP reconciliation (billing vs counter events) as the moat. Skip face blacklists in v1 because of DPDP risk.

---

## 2. Competitive landscape: who offers video AI to jewellers?

### 2.1 India / India-active

| # | Company | What they offer jewellers | Evidence | Specialisation (honest) |
|---|---|---|---|---|
| 1 | **TRASSIR** (Russia-origin VMS, strong India presence) | Case studies: a Mumbai jewellery showroom (intrusion, after-hours alerts, face blacklist, staff attendance, heatmaps); a Mysore premium jeweller (60 IP cameras, NeuroStation, centralised monitoring of branches). Lists Kalyan Jewellers as a retail customer. | [1][27] | **Generic VMS + analytics.** Strongest documented jewellery footprint in India, but no counter/tray logic. |
| 2 | **Agrex AI (AIVIS)** | Dedicated "Jewellery Chains" landing pages: footfall, dwell, zones, queue depth on existing CCTV. Claims 30–40% shrink reduction (unverified). | [2] | **Jewellery-marketed, generic product.** Store-analytics-led, light on loss prevention. |
| 3 | **Staqu (JARVIS / Jarvis GPT)** | Retail video + audio analytics (Raymond 1,400 stores, Sylcon). Lists Titan as a client in some coverage; no jewellery-specific case found. | [12] | Generic retail/security. |
| 4 | **wesense.ai** (Bengaluru) | CaratLane (Tanishq partnership) footfall/customer analytics in 80+ stores (2020). | [30] | Generic retail footfall; the CaratLane logo is a reference point. |
| 5 | **Quantum Sharq (Quantum Vision X)** (Vellore, TN, est. 2023) | Box that turns existing cameras into analytics: head-count, age/gender, camera-health alerts. Says it is live in "a leading Indian jewellery group" and TN jewellery stores. | [31] | Generic, small; jewellery is an early customer segment. |
| 6 | **LaneakTech** | Showroom page: display-case monitoring, "customer left unattended with high-value items" alert. | [32] | **Closest to the counter use-case in messaging**; maturity unknown. |
| 7 | **AIVZN** | "AI camera analytics for retail, jewellery & workforce": security alerts on existing cameras. | [32] | Jewellery-marketed SMB tool; unverified depth. |
| 8 | **StorePulse AI (Transline Technologies)** | Real-time staff-absence-from-counter detection on existing CCTV. | [32] | Generic retail; relevant feature. |
| 9 | **Heptagon (Focus Sentinel)** | Pitched AI video analytics after a ₹13 cr TN jewellery robbery; no confirmed jewellery deployments. | [3] | Generic security analytics. |
| 10 | **Hikvision / Dahua / CP Plus** (hardware OEMs) | Hikvision DeepinView conversion counting is "especially useful for jewellery and luxury stores". It also offers heatmaps, queue analytics, and a Saudi jewellery-retailer case. CP Plus and Qualcomm are pushing on-camera AI in India. | [9][33][31] | Generic edge analytics bundled with cameras; the default incumbent in shops. |
| 11 | **Tango Eye, Slinai, Enalytix, Videonetics, Mokṣa.ai** | Generic retail/CCTV AI; jewellery not a documented focus. | [32][34] | Generic. |

**Adjacent, not video:** RFID smart-tray and stock-take vendors (2CQR Chennai, Haritha Hyderabad, Omunim, Jewelsteps, Chainway) [24], plus jewellery ERPs (Marg, Tally, Auric Suite, Sage, WinGold, Joolet, GoldMCX) [13]. **None publicly advertises CCTV/video event integration** [13][24]. Large chains invest in "smart inventory"; Tanishq cut inventory age from 125 to 75 days [30]. One unnamed retailer embeds IoT tags to know how often a piece is *tried on* [35], a signal that chains want try-on analytics.

### 2.2 Global

| # | Company | Offer | Specialisation |
|---|---|---|---|
| 12 | **Deep Sentinel** (US) | "Jewelry store security cameras with guards included": AI detection plus live remote guard intervention; business plan about $699 upfront + $100/month, ~$350/month for 6 cameras (reported) [4][36]. | Security-monitoring service; jewellery is a vertical page. |
| 13 | **Sirix Monitoring** (US) | Remote video monitoring for "high-value inventory environments": gun, mask, loiter, intrusion analytics + live response [4]. | Monitoring service; jewellery-marketed. |
| 14 | **ArcadianAI (Ranger)** | Camera-agnostic AI "security guard"; jewellery/luxury blog content on smash-and-grab and insider theft; from ~$10/camera/month; 6-camera store $199/month example [37]. | Generic retail, jewellery content marketing. |
| 15 | **Surveillant.ai** | "Jewelry store security cameras": AI alerts at display cases and counters [32]. | Jewellery-marketed; depth unknown. |
| 16 | **RetailNext** | Traffic/conversion analytics at Daniel's Jewelers (107 stores) [4]. | Generic people-counting. |
| 17 | **Eagle Eye Networks / Verkada** | Cloud VMS with AI search; a national designer-jewellery chain on EEN in 25 stores [4]. | Generic. |
| 18 | **IDIS** (Korea) | Al Sulaiman Jewellers Qatar (18 branches, MOI-SSD compliance); Konyalı Saat Türkiye (40 stores, video analytics) [38]. | Generic hardware/VMS; compliance-led. |
| 19 | **Veesion** (France) | Gesture-based theft detection (concealment); ~"a couple hundred dollars/month" per store (unofficial) [39]. | Generic (grocery/pharmacy). Its gesture-recognition approach is the closest technical analogue to switch detection. |
| 20 | **Everseen** | Checkout/shrink CV for big-box retail [39]. | Generic, not relevant to jewellers. |

### 2.3 Honest verdict on count

- **Total found: about 20 vendors** that market video AI to jewellers, or have jewellery references. Add 5+ RFID-tray vendors and 7+ ERPs that touch the problem without video.
- **Jewellery-only companies: 0.**
- **Jewellery-specific CV features shipped and documented** (tray count, switch detection, tray-out timer, POS-reconciled counter events): **0 verified**. LaneakTech and Surveillant mention a "left unattended with high-value item" or "counter alert" capability, and nothing beyond that is documented.
- The incumbents are **(a) camera OEMs** (Hikvision, CP Plus, Dahua), already installed in nearly every shop, and **(b) TRASSIR** at the premium/chain end.

---

## 3. Pain points and theft methods (India)

### 3.1 Theft taxonomy, with evidence

| Method | How it works | Recent Indian evidence | Frequency/impact [EST] |
|---|---|---|---|
| **Switching / "replacement" fraud** | A customer, often a couple or group, asks to see many rings or chains. A salesperson is distracted and a lookalike (rolled gold, brass, fake stone) is put back on the tray. Discovered hours or days later at stock count. | Borivali, Mumbai: ₹19.43 lakh gold swap (Jun 2025). Dwarka, Delhi: two men swapping fake rings, caught via CCTV + facial recognition (Nov 2025). Laxmi Nagar, Delhi: two women swap a ring on video (Oct 2025). Kukatpally, Hyderabad: rolled-gold swap. Shivpuri, MP: brass earring swap. Interstate gang at Jubilee Hills, ₹10 lakh (Jan 2026). Delhi: diamonds replaced with fake stones [5]. Singapore: S$235k diamond swap, 2026 [5]. | **Most frequent, highest-ROI target for AI.** Losses are small to mid-sized per incident (₹0.5–20 lakh), happen across thousands of shops, and are often discovered late. |
| **Distraction gangs** | Multiple "customers" occupy staff while one pockets items. Often women's groups or families. | Same cases as above; interstate gangs [5]. | Common; same detection primitives. |
| **Masked / helmet armed robbery** | 3–6 men in helmets or masks with firearms, 14–70 seconds, sweep the counters. | Arrah Tanishq ₹25 cr (customers held hostage). Patna ₹20 lakh on Akshaya Tritiya ("50-second heist"). Kochas/Rohtas ₹3 cr (Oct 2026). Darbhanga ₹1.8 cr (Apr 2026). Chandni Chowk ₹60 lakh in 14 seconds (Feb 2026). Kharghar ₹11.8 lakh. Hunsur/Mysuru ₹4.5–10 cr (Dec 2025) [6]. | Lower frequency, catastrophic loss. Prevention value = early door alert + panic + police dispatch. |
| **After-hours burglary** | Wall, roof or shutter break-in; drilling; insider help. | Tanishq Madurai, Nov 2026: entry via rear wall/lift shaft during construction, lockers not ready, alarm reportedly off, 11–30 kg reported [14]. Delhi ₹20 cr drilling heist; Bengaluru ₹1 cr silver; Coimbatore Jos Alukkas 200 sovereigns [6][14]. | Medium frequency, very high loss. AI intrusion + camera-tamper/offline alerts directly relevant. |
| **Staff pilferage** | Salespeople or assistants take items from the locker or tray; ex-employees burgle. | Bengaluru Muthyalanagar: shop assistant + aide, 429 g from locker (Oct 2025). Chennai ex-staffer, 42.5 sovereigns. "8 hours robbing jewellery shop" by a former employee [15]. | Widespread, under-reported. Safe-open logging and locker-zone monitoring help. |
| **Karigar / workshop gold loss** | Artisans given gold to fabricate abscond or skim; process loss is padded. | Zaveri Bazaar: two artisans flee with ₹98.07 lakh, flagged by reviewing workshop CCTV (Jan 2026). Bengaluru Rajajinagar workshop employee, ₹36 lakh. Kandivali/Dahisar: four ex-employees, ₹47 lakh, 264 g shortfall found at audit [15]. | Big pain for manufacturer-retailers; harder CV problem. |
| **Weighing fraud** | Manipulated scales; old-gold exchange under-weighing (by the shop or by staff colluding with a customer). | No good news data found; a known industry concern. | Niche; CV could OCR the scale display at the old-gold counter. |
| **Staged / insurance fraud** | Owner fakes a burglary. | Karnataka jeweller arrested for staging burglary at own shop [5]. | Matters to insurers. Tamper-evident cloud video evidence has value. |
| **Impersonation raids** | Fake IT/police "raids" seize gold. | Karol Bagh fake IT raid; Delhi gang posing as officials [15]. | Rare. |

**Statistics gap:** NCRB does not publish jewellery-shop-specific crime data. I could not find a national Indian jewellery crime database comparable to the US **Jewelers Security Alliance** report. JSA's 2025 report counted 1,233 crimes and **$144.7M** in losses against US jewellery firms: incidents fell, losses rose, and the crimes were more violent [40]. **An India equivalent (a GJC/AIJGF crime-data partnership) is a go-to-market opportunity** for a startup: publish an "India Jewellery Crime Index" built from news scraping.

### 3.2 Regulatory and institutional drivers

- **Police orders and advisories** (city/district level, no national mandate):
  - Ahmedabad: CCTV mandatory by Commissioner's notification.
  - Kolkata: 12-point advisory with inside/outside CCTV, armed guards, and off-site monitoring teams.
  - Ludhiana: 15–30 days' storage and 360° coverage.
  - Mysuru: 24×7 cameras inside and outside.
  - Jammu: district CCTV order covering jewellery shops.
  - Balasore: SOP including staff character verification.
  - Haryana: asked jewellers to make visitors remove masks once [10].
- **Association rules (Jan 2026):** Bihar, UP (Varanasi, Jhansi), Chhattisgarh, Indore and Jharkhand jewellers' bodies adopted "no covered faces / helmets" entry rules [22]. These were politically contentious because they affect burqa-wearing women. **Product implication:** a "face covered at entry" alert must be framed as a *helmet/mask/door prompt*, not a religious-attire classifier, to avoid both bias and reputational risk.
- **Insurance (jewellers' block):** New India's policy guidance lists watchman, burglar alarm and CCTV as expected security measures. Policy warranties include staff presence with goods at all times. A Universal Sompo dispute cited **non-production of CCTV footage from camera no. 3** [11]. Premiums are underwritten case-by-case. Historical rates are about 0.3–0.5% of sum insured on tiered slabs [41]. **[EST]** On ₹2 cr of stock, that implies roughly ₹60k–1 lakh/year in premium. An "AI-verified security" certificate that earns a 5–10% premium discount is a plausible insurer partnership, but it is **not yet offered by any Indian insurer that I found**.
- **BIS hallmarking / HUID:** Gold HUID is mandatory (in ~373 districts). About **2.08 lakh jewellers are registered** with BIS. Silver HUID started 1 Sept 2025, with 25,000+ silver jewellers registered and 77 lakh+ pieces hallmarked [26]. **Relevance:** every hallmarked piece carries a 6-digit HUID, so piece-level digital identity already exists. A future product could link counter video events to HUID/barcode scans in the ERP ("which HUID was on the tray when the swap happened").
- **Data protection:** The DPDP Rules were notified in November 2025 with phased (~18-month) compliance [42]. Facial recognition of customers (blacklists, repeat-visitor ID) is personal-data processing that needs notice/consent or a defensible legitimate-use basis, and no FRT-specific law exists [42]. **Treat face blacklisting as opt-in and per-store, store embeddings rather than images, offer retention controls, and avoid any shared cross-store "criminal database" in v1.**

---

## 4. Use-case catalogue

Ratings: **Value** (to the jeweller), **CV difficulty** (1 = easy, 5 = research-grade), and **v1 feasibility** on existing 2–4 MP shop cameras.

| # | Use case | Description | Value | Difficulty | v1? | Notes |
|---|---|---|---|---|---|---|
| U1 | **Tray-out timer** | Detect a tray/velvet pad taken out of the showcase onto the counter; time how long it stays out; alert at > N min or at closing. | High | 2 | **Yes** | Object detection of trays/pads on the counter ROI. Needs a top-down or angled counter camera. |
| U2 | **Customer-left-alone at open tray** | Tray on counter + customer present + no staff within ROI for > X seconds → alert. | **Very high** | 2 | **Yes** | Person detection + zone logic. The most direct switch-prevention trigger. |
| U3 | **Trays out vs trays returned (open/close reconciliation)** | Count trays out of showcase vs returned; end-of-day mismatch report. | High | 3 | Yes (counter cam) | Tray tracking across showcase→counter; occlusion issues. |
| U4 | **Item count on tray/mat** | Count rings, chains or pendants on a tray at "out" vs "in"; flag delta. | **Very high** | 4 | Pilot only | Small, shiny, reflective items; needs ≥4 MP overhead camera per counter, ideally a dedicated ₹3–6k camera. Ring slots in fixed trays make counting easier (empty-slot detection). |
| U5 | **Sleight-of-hand / switch gesture detection** | Hand-to-pocket/bag/sleeve/mouth after handling an item; palming; second item appearing from a bag. | **Very high** | 5 | No (v2+) | Veesion-style action recognition; high false positives. Use as "review clip" flagging, not an alarm. |
| U6 | **Masked/helmet/face-covered entry alert** | Detect helmet or full face cover at the door; chime/voice prompt; alert owner. | High (esp. Bihar/UP/North) | 2 | **Yes** | Avoid religious-attire classes; "face not visible" + helmet class only. Pair with door-lock interlock. |
| U7 | **Armed robbery / weapon / rush detection** | Group rush, weapon (gun/knife), counter jump; panic workflow to owner/police. | High (catastrophic risk) | 4 | Partial | Weapon detection on CCTV is noisy; rush/crowd + helmet at entry is a better proxy. |
| U8 | **After-hours intrusion** | Any person/motion after closing; arm/disarm schedule; wall/ceiling/shutter zones. | **Very high** | 1 | **Yes** | Commodity, but most shops don't have it configured. The Madurai and Delhi drilling cases show the value. |
| U9 | **Camera health / tamper / NVR offline** | Camera covered, moved, defocused; NVR/HDD failure; power loss. | High (insurance, police) | 1 | **Yes** | Solves the "footage missing from camera 3" claim problem [11]. Cheap to build. |
| U10 | **Safe/locker/strong-room open log** | Log every safe-door open/close with person snapshot and duration; alert outside hours or when single-person. | High | 2 | **Yes** | Two-person-rule compliance for chains. |
| U11 | **Staff at counter / absence** | Counter unmanned while showcase unlocked; staff phone use; sleeping guard. | Medium | 2 | Yes | Already offered by StorePulse etc. [32]. Phone-use detection is moderately noisy. |
| U12 | **Guard presence & door discipline** | Guard at post, door kept closed, entry one-at-a-time. | Medium | 2 | Yes | Kolkata/Ludhiana advisories emphasise guards [10]. |
| U13 | **Footfall, dwell, walk-in conversion** | Count unique visitors (excluding staff), dwell per counter, groups. | Medium-high (chains) | 2 | Yes | Commodity (Agrex, wesense, Hikvision). Needed for chain sales, not a differentiator. |
| U14 | **POS/ERP reconciliation** | Tie counter sessions (tray-out → customer → bill) to invoices from Marg/Tally/Omunim/Logic ERP/GoldERP; flag "long session + no bill + tray mismatch". | **Very high (moat)** | 3 (integration) | v1.5 | No ERP vendor offers this today [13]. Start with CSV/Tally export, then APIs. |
| U15 | **Old-gold / weighing counter audit** | OCR the weighing-scale display, link to bill weight; flag mismatches. | Medium | 3 | v2 | Needs a scale-facing camera. Addresses weighing fraud. |
| U16 | **Karigar/workshop gold handling** | Issue/return events at the workshop counter; person leaving the workshop zone with objects; bathroom/exit dwell. | High (manufacturer-retailers) | 4 | v2 | Zaveri Bazaar case shows CCTV review already used [15]. |
| U17 | **Cash counter monitoring** | Drawer open without bill; cash handover events. | Medium | 3 | v2 | Generic retail feature. |
| U18 | **Face blacklist / repeat offender** | Match against the store's own list of prior offenders. | High demand, **high legal risk** | 2 | Opt-in only | DPDP exposure; communal-bias optics. Keep per-store; no shared DB without legal review [42]. |
| U19 | **Try-on analytics** | Which trays/pieces are shown most vs sold; mirror-zone dwell. | Medium (chains) | 4 | v2 | Chains are already experimenting with IoT tags for this [35]. |
| U20 | **Smart forensic search / "what happened at counter 3 at 4:15"** | VLM-based natural-language search over clips. | Medium-high | 3 | v1.5 | Large time saver after a stock mismatch is discovered. |

**v1 bundle (high value, low difficulty):** U1, U2, U6, U8, U9, U10 + daily WhatsApp summary. **v1.5:** U3, U13, U14, U20. **v2:** U4, U5, U15, U16, U19.

---

## 5. Indian jewellery market structure

- **Market size:** India jewellery was about US$80–85B in FY24 (Deloitte) and is projected at US$145B by FY28 at a 16% CAGR [7][43]. Organised revenue grew 17–23% in FY26 on gold prices while volumes fell [43].
- **Number of jewellers:** 3.85–4.1 lakh (Justdial-listing count) [8]; "500,000+ local goldsmiths and jewellers" in the unorganised segment (Motilal Oswal via Deccan Herald) [23]; ~2.08 lakh BIS-registered gold jewellers [26]; 9.9 lakh G&J units and 42.9 lakh workers across the whole industry (NCAER/GJEPC) [8]. **Working assumption [EST]:** about 4.5 lakh retail points of sale, of which about 2 lakh are formal, hallmark-registered shops.
- **Organised vs unorganised:** organised 36.7% of retail gold jewellery in CY25, 36–38% in FY25; unorganised about 62%, expected to fall to about 57% by FY28 [7].
- **Top chains (approx. store counts):**
  - Tanishq: 500+ [44]
  - Malabar Gold & Diamonds: 445 showrooms across 14 countries (Mar 2026) [44]
  - Kalyan Jewellers: third-party locators show 833–945 locations including Candere and franchise; the company guides 80–90 new KJ India stores a year [44]
  - Also Joyalukkas, Senco, PNG, Reliance Jewels, CaratLane, BlueStone, Jos Alukkas, GRT, Lalithaa, Khazana, P.C. Chandra, Bhima.
  - **[EST]** Total organised chain stores in India: about 4,000–5,000.
- **Typical shop & cameras [EST]:**

  | Segment | Shop size | Cameras | NVR | Who decides |
  |---|---|---|---|---|
  | Micro / unorganised | 100–300 sq ft | 2–4 | DVR | Owner |
  | Small formal (BIS-registered) | 200–800 sq ft | 4–8 | DVR/NVR, CP Plus/Hikvision | Owner (often father/son) |
  | Mid regional showroom | 1,000–5,000 sq ft | 16–32 | NVR | Owner + local integrator |
  | Chain flagship | 3,000–20,000+ sq ft | 32–100 | VMS (TRASSIR etc.) | Head of security/IT + COO |

  (The TRASSIR Mysore jeweller integrated 60 IP cameras [27].)
- **Existing CCTV vendors:** CP Plus, Hikvision (Prama in India) and Dahua dominate SMB installs via local integrators. TRASSIR, Honeywell and Bosch appear at chains [1][27][28].
- **IT/security budget [EST]:**
  - Small shop: one-off CCTV ₹20–60k, then about ₹500–1,000/month AMC; jewellers-block premium ₹30k–1.5 lakh/year; often a guard at ₹16–25k/month [29][41].
  - Mid showroom: security ₹50k–1.5 lakh/month (guards, alarm, insurance amortised).
  - Chains: central security teams with per-store budgets.
- **Decision maker:** in independents, the **owner** (family business), heavily influenced by the **local CCTV installer** and the **jewellers' association** (city or state bodies that issue advisories). In chains, the **Head of Loss Prevention/Security**, with Retail Ops for footfall analytics.
- **Willingness to pay:** high in principle, because one switch incident (₹1–20 lakh) exceeds years of subscription. The friction is skepticism of software subscriptions, preference for one-time purchases, and fear of false alarms. **[EST]** Expect better conversion with an annual prepaid plan sold through the installer at the Dhanteras/Akshaya Tritiya security-upgrade season.

---

## 6. Pricing

### 6.1 What jewellers pay today (India)

| Item | Cost | Source |
|---|---|---|
| 8-channel CP Plus kit (8 cams, 2 TB) | ₹18k–28k + GST (≈₹21–33k) | [28] |
| Installation, cabling, AMC | ₹5–15k install; ₹500–1,500/month AMC | **[EST]** |
| Security guard | ₹15.7k–31k/month net entry level; agency billing typically higher | [29] |
| Jewellers-block insurance | Historically ~0.3–0.5% of sum insured on tiered slabs; case-by-case underwriting | [41] |
| Burglar alarm + monitoring | ₹10–40k one-time + ₹500–2,000/month | **[EST]** |

### 6.2 Global comparables

| Vendor | Price |
|---|---|
| ArcadianAI | From ~$10/camera/month; a 6-camera store example at $199/month [37] |
| Deep Sentinel | About $699 upfront + $100/month; ~$350/month for 6 cameras with live guards [36] |
| Veesion | "A couple hundred $/month" per store (unofficial) [39] |

### 6.3 Plausible India price points **[EST]**

| Tier | Target | Features | Price (INR/month/store, billed annually) |
|---|---|---|---|
| **Suraksha** (Basic) | Small single shop, 4–8 cams | After-hours intrusion, camera-tamper/NVR-offline, masked/helmet entry, safe-open log, WhatsApp alerts | **₹999–1,499** |
| **Counter Guard** | Mid showroom, 8–32 cams | + tray-out timer, customer-left-alone, staff absence, daily counter report, forensic search | **₹2,500–5,000** |
| **Enterprise** | Chains | + footfall/conversion, ERP reconciliation, multi-store dashboard, SOC integration, item counting pilots | **₹6,000–15,000** + setup |
| **Edge box** (if no GPU/cloud bandwidth) | Any | Jetson/Hailo/RK3588-class box | ₹15–40k one-time, or rented in the subscription |

**ROI anchor:** one prevented switching incident (median ₹2–5 lakh **[EST]**) pays for 15–40 store-years of the basic tier. One guard costs ₹16–35k/month, so an AI "virtual supervisor" at ₹3k/month is easy to justify.

---

## 7. Market sizing (India) **[EST]: all assumptions explicit**

**Assumptions:** ~4.5 lakh jewellery points of sale; ~2.08 lakh BIS-registered (formal) [26]; ~4,500 organised chain stores; ~25,000 mid-size independent/regional showrooms (≥1,000 sq ft, ≥12 cameras); the rest small. Software-only ARPU on existing cameras.

| Segment | Stores | ARPU (₹/month) | Annual value |
|---|---|---|---|
| Organised chain stores | 4,500 | 8,000 | ₹43 cr |
| Mid regional/independent showrooms | 25,000 | 4,000 | ₹120 cr |
| Small formal (BIS-registered) shops | 1,78,000 | 1,500 | ₹320 cr |
| Micro/unorganised (not near-term) | ~2,40,000 | 700 | ₹200 cr |
| **TAM (all)** | ~4.5 lakh | | **≈ ₹685 cr/yr (~US$80M)** |
| **TAM (formal only)** | ~2.08 lakh | | **≈ ₹485 cr/yr** |

Add hardware (edge boxes, counter cameras) at a ₹20–40k one-time average for about 30% of buyers, which gives a further ₹100–200 cr one-time opportunity.

**SAM (reachable in 3–4 years):** chains + mid-size + about 25% of small formal shops in the 8 densest jewellery states (TN, Kerala, Karnataka, AP/TS, Maharashtra, Gujarat, WB, Delhi-NCR/UP/Bihar). That is about 4,500 + 25,000 + 45,000 stores, or **≈ ₹245 cr/yr**.

**SOM (36 months):** 1–2 chain logos (300–800 stores) + 1,500–2,500 mid showrooms + 2,000–3,000 small shops, about **4,000–6,000 stores**. At a blended ₹2,500–3,000/month that is **₹12–20 cr ARR**.

**Global [EST]:** The US has roughly 20,000+ jewellery retail locations (industry estimates; not verified this session). Add UAE/GCC gold souks (Dubai Gold Souk alone has hundreds of shops), the UK, SE Asia (Singapore, Malaysia, Thailand Chinese-gold chains) and Hong Kong/China (Chow Tai Fook, ~7,000 stores). At US ARPU of $150–300/month, 20,000 US stores is a ~$36–72M/yr segment. GCC and SE Asia are culturally closest to India: gold-weight retail, tray-based counters, and Indian diaspora chains (Malabar, Kalyan, Joyalukkas) that already operate there. **Recommended "world second" path: follow Indian chains into the GCC.**

---

## 8. Global notes

- **US:** JSA reported $144.7M in losses in 2025 across 1,233 crimes; incidents fell, losses and violence rose; 262 burglaries [40]. The market is served by monitoring services (Deep Sentinel, Sirix), cloud VMS (Verkada, EEN), AI layers (ArcadianAI), and people counting (RetailNext at Daniel's Jewelers) [4][36][37]. Insurers such as Jewelers Mutual drive security requirements. The buyer is used to paying $100–350/month.
- **Middle East:** Regulator-led. Dubai SIRA requires accredited installers and registration, with stricter coverage and retention rules for gold and jewellery traders. Dubai also has "Tawash", an AI gold-transport platform. Qatar MOI-SSD approves IP-CCTV for gold retailers (IDIS, Al Sulaiman 18 branches) [45][38]. **Entry route:** become SIRA/SSD-compliant via a local accredited integrator and sell the analytics layer on top.
- **Singapore/SE Asia:** Diamond-swap thefts (S$235k, June 2026) show that switching is a global modus operandi [5].

---

## 9. Why this niche is under-served

1. **Wrong abstraction in incumbents.** Generic retail CV is built around shelves, checkouts and footfall. Jewellery loss happens **across a counter, with staff present, during an assisted sale**, which no generic model covers.
2. **Hard small-object CV.** Tiny, reflective items on velvet under strong showroom lighting, plus occlusion by hands. That deters generalists, and it is exactly where a focused team can build a data moat (labelled counter footage).
3. **Fragmented, owner-run buyers.** Over 60% of the market is unorganised, family-run, WhatsApp-first and installer-influenced. Enterprise SaaS sales motions don't reach them.
4. **No system of record for video.** ERPs (Marg, Tally, Omunim, GoldERP etc.) and RFID trays track stock, not *events*. Nobody joins "tray out → customer → bill → tray back".
5. **Privacy and politics.** Face recognition and "face covering" debates make big brands cautious, so a product that delivers value without biometrics has room.
6. **Theft is discovered late.** Switching is found at the evening or monthly stock count. Video review is manual and slow, which is a clear wedge for "find the moment" forensic search.

## 10. What a winning product looks like (recommendations)

1. **Positioning:** "AI supervisor for every jewellery counter". It prevents switching and catches after-hours threats, runs on your existing CCTV, and delivers alerts on WhatsApp in Hindi, Tamil, Malayalam, Gujarati and English.
2. **Wedge features (v1, 90 days):** tray-out timer, customer-left-alone alert, masked/helmet entry prompt (voice + owner alert), after-hours intrusion with arm schedule, camera/NVR health and tamper, safe-open log, daily counter report, and clip search.
3. **Hardware strategy:** an RTSP/ONVIF pull from the existing Hikvision/CP Plus/Dahua NVR to a **small edge box** (low upstream bandwidth in tier-2/3). Offer an optional **₹3–5k overhead "counter cam"** per counter for item counting later.
4. **Moat:** (a) a proprietary labelled dataset of Indian jewellery counter interactions; (b) **ERP/POS connectors** (Tally/Marg exports first, then Omunim, Logic ERP, GoldERP, WinGold, Jewel Soft, Ornate APIs) for bill-vs-session reconciliation; (c) **HUID/barcode linkage** to piece-level identity.
5. **Channel:** (a) **CCTV installers** as resellers with 20–30% recurring margin; (b) **jewellers' associations** (AIJGF/GJC chapters, city Sarafa associations) for co-branded security programmes and an "India Jewellery Crime Index"; (c) **insurers and brokers** for an "AI-verified security" premium-discount pilot; (d) **police** liaison, piggybacking on their CCTV advisories; (e) direct sales to 10–20 regional chains (Kerala, TN, Gujarat, Bengal) before Tanishq/Kalyan-class enterprises.
6. **Pricing:** per-store tiers (₹999 / ₹2,999 / ₹7,999+), annual prepaid, a 30-day pilot with a "loss-found" guarantee, and launch campaigns timed to Dhanteras, Akshaya Tritiya and the wedding season.
7. **Trust & compliance:** no face ID by default; opt-in per-store watchlists with DPDP notices, signage and retention controls; avoid any attire/religion classifier; an alert-precision dashboard; human-in-the-loop clip review for switch flags.
8. **Global:** follow Indian chains to the GCC (Malabar, Kalyan, Joyalukkas). Partner with SIRA/SSD-accredited integrators. US later, via monitoring-company partnerships (Deep Sentinel/Sirix-style) rather than direct.

**Key risks:** high false-positive rates on counter gestures; reluctance to pay subscriptions; installer channel conflict; camera angles in small shops that don't see the counter top (mitigate with the add-on counter cam); and chains building in-house with TRASSIR or Hikvision.

---

## Sources

1. TRASSIR jewellery case studies (Mumbai): https://trassir.com/cases/ai-powered-security-for-a-leading-jewellery-retailer/ ; https://in.trassir.com/news/leading_jewellery_retailer_enhances_security_and_analytics_with_trassir/ ; TRASSIR India retail: https://solution.trassir.com/india/retail
2. Agrex AI jewellery pages: https://www.agrexai.com/ai-video-analytics-for-jewelry-stores/ ; https://www.agrexai.com/retail-video-analytics/jewellery-store-video-analytics/ ; https://www.agrexai.com/retail-video-analytics-india-shrinkage/
3. Heptagon Focus Sentinel (aitopics): https://aitopics.org/doc/news:5BA036F8
4. US jewellery security vendors: https://deepsentinel.com/business/jewelry-store ; https://sirixmonitoring.com/jewelry-store-security/ ; https://www.retailtouchpoints.com/features/exclusive-how-daniels-jewelers-is-using-vision-ai-to-better-serve-its-customers/141094/ ; https://www.een.com/de/blog/jewelry/ ; https://verkada.com/solutions/retail
5. Switching cases: https://www.freepressjournal.in/mumbai/mumbai-fraud-news-borivali-jeweller-duped-of-1943-lakh-in-gold-swap-scam-accused-arrested-using-cctv-footage ; https://www.freepressjournal.in/india/replaced-gold-ring-with-fake-cctv-captures-women-stealing-at-jewellery-shop-in-delhi ; https://thepatriot.in/crime/delhi-two-held-for-swapping-fake-gold-rings-with-real-ones-at-jewellery-shops-in-dwarka-84040/amp ; https://telanganatoday.com/interstate-gang-held-for-swapping-fake-gold-at-jubilee-hills-jewellery-store ; https://www.freepressjournal.in/bhopal/posing-as-customers-two-men-steal-gold-earring-replace-it-with-brass-in-mps-shivpuri-cctv-clip-goes-viral ; https://www.deccanherald.com/amp/story/india%2Fdelhi%2Ftwo-arrested-for-replacing-diamonds-with-fake-stones-in-delhi-3064024 ; https://www.police.gov.sg/Media-Hub/News/2026/06/20260620_two_men_arrested_for_theft_of_diamond_valued_at_more_than_$235000 ; https://www.khaleejtimes.com/world/asia/karnataka-jeweller-arrested-staging-burglary-own-shop
6. Armed robberies: https://www.republicworld.com/india/caught-on-cctv-armed-robbers-hold-customers-hostage-loot-tanishq-showroom-in-arrah-in-broad-daylight ; https://gulfnews.com/world/asia/india/india-masked-robbers-steal-25-crore-in-daylight-heist-at-tanishq-showroom-in-bihar-1.500056768 ; https://www.deccanherald.com/india/bihar/helmets-threats-and-a-50-second-heist-cctv-captures-daylight-jewellery-robbery-in-patna-3974172 ; https://www.uniindia.com/east-india/crime-bihar-jewellery-looted/227389 ; https://www.lokmattimes.com/national/daylight-robbery-in-darbhanga-armed-gang-loots-jewellery-worth-rs-18-crore/amp ; https://theprint.in/india/armed-men-rob-jewellery-shop-in-delhis-chandni-chowk/2863840 ; https://www.freepressjournal.in/amp/mumbai/navi-mumbai-3-helmet-clad-robbers-with-gun-loot-jewellery-worth-1180-lakh-from-kharghar-shop-visuals-surface ; https://www.freepressjournal.in/india/daylight-robbery-caught-on-camera-5-armed-men-loot-jewellery-worth-over-45-crore-from-gold-shop-in-karnatakas-mysuru ; https://www.tribuneindia.com/news/delhi/rs-20-crore-jewellery-heist-burglars-drills-into-shop-in-delhi-flee-with-ornaments-547980/amp ; https://newsable.asianetnews.com/amp/karnataka-news/bengaluru-thieves-break-into-jewellery-shop-steal-only-silver-worth-1-crore-articleshow-mtew1q2
7. Organised share: https://www.multibagg.ai/market-pulse/articles/ipo/organised-retailers-held-market-share-rhp-cmvp34e00001k0hpqm633zi24 ; https://www.multibagg.ai/market-pulse/articles/ipo/indian-jewellery-industry-organised-retail-drhp-cmupak5oe000bb7p0l77wkdu5 ; https://timesofoman.com/article/156850-indias-domestic-jewellery-market-to-surge-to-145bn-by-fy28-amid-shift-from-unorganised-to-organised-players-report
8. Jeweller counts / industry units: https://www.gold.org/goldhub/research/indias-gold-jewellery-market-structure ; https://gjepc.org/pdf/Cluster-Mapping-Study-of-the-Gems-&-Jewellery-Sector-in-India.pdf
9. Hikvision retail/jewellery analytics: https://www.hikvision.com/en/products/IP-Products/industrial-products ; https://www.hikvision.com/us-en/solution/solutions-by-scenario/store
10. Police advisories: https://www.dnaindia.com/india/report-install-cctvs-or-face-music-jewellers-told-in-ahmedabad-1721002/amp ; https://www.latestly.com/agency-news/india-news-kolkata-police-stresses-on-cctv-cameras-armed-guards-in-advisory-for-jewellery-stores-5381846.html ; https://www.tribuneindia.com/news/ludhiana/cops-check-security-arrangements-at-ludhiana-jewellery-shops ; https://starofmysore.com/e-surveillance-at-jewellery-shops-a-must/amp ; https://www.lokmattimes.com/national/installation-of-cctv-cameras-must-in-jammu-official ; https://www.orissapost.com/guidelines-issued-for-jewellery-shop-owners-to-prevent-dacoity ; https://www.businessinsider.in/india/news/to-prevent-robberies-ensure-visitors-remove-mask-once-hry-police-to-jewellers-banks/amp_articleshow/76092064.cms
11. Jewellers block insurance: https://www.newindia.co.in/assets/docs/know-more/miscellaneous/jewellers-block-insurance/Jewellers_Block_Policy.pdf ; https://content.sbigeneral.in/uploads/Jeweller_s_Block_Insurance_Policy_Prospectus_e3c540b437.pdf ; https://future.indiankanoon.org/doc/76223391/
12. Staqu JARVIS: https://cxotoday.com/media-coverage/raymond-integrates-staqus-jarvis-for-real-time-customer-analytics-and-better-crm-in-1400-stores/ ; https://theprint.in/ani-press-releases/intin-announces-jarvis-by-staqu-an-ai-complement-to-convert-your-existing-cctvs-into-sales-revenue/2744972
13. Jewellery ERP landscape: https://www.pkcindia.com/blog/erp-for-jewellery-industry/ ; https://tallysolutions.com/inventory-management-software/jewellery/ ; https://m.indiamart.com/impcat/jewellery-software.html
14. Tanishq Madurai burglary (Nov 2026): https://theprint.in/india/gold-worth-crores-stolen-from-newly-opened-jewellery-outlet-in-tns-madurai/3096941/ ; https://www.dtnext.in/news/tamilnadu/30-kg-gold-jewellery-stolen-from-newly-opened-tanishq-showroom-in-madurai ; https://thefederal.com/category/states/south/tamil-nadu/tanishq-gold-heist-madurai-kalavasal-262678 ; https://www.thenewsminute.com/tamil-nadu/burglary-in-coimbatore-jos-alukkas-jewellery-worth-200-sovereigns-missing
15. Staff/karigar theft: https://www.deccanherald.com/india/karnataka/bengaluru/rajajinagar-police-nab-jewellery-workshop-employee-ornaments-worth-rs-36-lakh-recovered-3740736 ; https://www.freepressjournal.in/mumbai/mumbai-crime-2-zaveri-bazaar-gold-artisans-flee-with-jewellery-worth-9807-lakh-case-registered ; https://www.deccanherald.com/amp/story/india%2Fkarnataka%2Fbengaluru%2Fjewellery-store-employee-aide-held-for-rs-45-lakh-gold-theft-in-bengalurus-muthyalanagar-3759042 ; https://www.freepressjournal.in/mumbai/mumbai-crime-news-police-arrest-4-accused-of-stealing-gold-jewellery-worth-47-lakh-from-manufacturing-units ; https://gulfnews.com/amp/story/world%2Fasia%2Findia%2Fhe-spent-8-hours-robbing-jewellery-shop-police-say-he-was-a-former-employee-1.500676893 ; https://newsable.asianetnews.com/india/delhi-crime-karol-bagh-jewellery-workshop-targeted-in-fake-it-raid-accused-held-articleshow-o9utf5w
16–21. (Covered within 5, 6, 14, 15 above.)
22. Face-cover entry rules: https://theprint.in/india/jewellery-market-in-up-adopts-rule-to-stop-thefts-no-entry-if-wearing-mask-burqa-or-ghunghat/2819390 ; https://thelogicalindian.com/wearing-face-mask-hijab-or-niqab-bihar-restricts-entry-to-jewellery-shops-with-covered-faces ; https://www.thestatesman.com/india/bihar-jewellery-shops-bar-on-entry-with-hijab-niqab-helmets-sparks-political-row-1503537119.html ; https://kashmirreader.com/2026/01/11/no-jewellery-to-customers-wearing-burqa-mask-veil-in-varanasi-traders-body/
23. 500,000+ local jewellers (Motilal Oswal via Deccan Herald): https://www.deccanherald.com/business/economy/indias-jewellery-retail-sector-surges-by-30-billion-in-6-years-report-3073959
24. RFID smart trays: https://m.indiamart.com/2cqr/rfid-reader.html ; https://m.indiamart.com/harithatechnologies-hyderabad/iot-solutions.html ; https://m.indiamart.com/omuniumsoftware/rfid-system.html ; https://jewelsteps.com/?p=1218 ; https://chainway.net/blog/Info/137 ; https://rfidjournal.com/?p=77088
25. (ERP, see 13.)
26. BIS HUID / registered jewellers: https://www.deccanherald.com/india/over-77-lakh-silver-jewellery-pieces-get-huid-hallmarking-since-september-2025-4127526 ; https://upstox.com/news/business-news/commodities/over-40-core-gold-jewellery-items-now-hallmarked-with-unique-i-ds-how-to-check-purity-date/article-128649 ; https://gjepc.org/solitaire/bis-reports-strong-early-response-to-mandatory-silver-huid-rollout/
27. TRASSIR Mysore jeweller (60 cameras): https://in.trassir.com/cases/centralized-surveillance-management-for-a-premium-jewellery-retail-chain/
28. CCTV kit prices: https://www.industrybuying.com/cctv-kit-cp-plus-ITS.CCT.734192764 ; https://www.flipkart.com/cp-plus-security-camera/p/itm61b5f371b27dd ; https://m.indiamart.com/city/krishna/cctv-system.html
29. Guard wages: https://wageindicator.org/en-in/work-in-india/role-and-pay/india-security-guards ; https://www.salary.com/research/in/private-security-guard-salary
30. CaratLane × wesense.ai; Tanishq inventory: https://www.retail4growth.com/news/caratlane-partners-with-wesenseai-to-enhance-customer-experience-4848 ; https://indianjeweller.in/Indian-Jewellery-News/12295/index.php ; https://cxotoday.com/daily-news/reversing-the-deadstocking-norm-in-luxury-jewellery-retail/
31. Quantum Sharq; CP Plus × Qualcomm: https://www.electronicsforu.com/news/existing-cctv-networks-got-an-ai-upgrade ; https://www.electronicsforyou.biz/startups/our-system-converts-existing-cctv-cameras-into-recognition-systems-without-additional-hardware-m-saravanan-quantum-sharqs/ ; https://india.entrepreneur.com/en-in/technology/cp-plus-and-qualcomm-team-up-to-bring-ai-enabled-video/500747
32. Other Indian/US jewellery-marketed CV vendors: https://www.laneaktech.com/ ; https://aivzn.in/ ; https://community.startuptalky.com/discussions/post/a-jewellery-store-FVg14luS8COmzJa ; https://slinai.com/industries/retail-video-analytics ; https://surveillant.ai/solutions/jewelry-store-security-cameras ; https://tracxn.com/d/artificial-intelligence/ai-startups-in-in-store-retail-tech-in-india/__j3gY8OAEIn-jhTH0rd7aMzKlEApLXZdxC7d46L1yR7E/companies
33. Hikvision Saudi jewellery: https://www.hikvision.com/uk/newsroom/success-stories/building/hikvision-secures-valuable-jewellery-for-saudi-arabia-s-leading-retailer
34. Enalytix / Mokṣa: https://yourstory.com/2025/06/smart-eyes-cctv-startup-enalytix-camera-passive-video-alerts ; https://americanbazaaronline.com/2025/05/16/moksa-ai-revolutionizing-retail-surveillance-with-ai/
35. Retailer IoT try-on tags: https://retailjewellerindia.com/how-155-year-old-brand-is-redefining-jewellery-retail-using-technology
36. Deep Sentinel pricing: https://deepsentinel.com/business-configure ; https://www.security.org/?p=10220
37. ArcadianAI: https://arcadian.ai/pages/pricing ; https://www.arcadian.ai/blogs/blogs/jewelry-store-security-in-north-america-the-hidden-crisis-behind-luxury-retail
38. IDIS Qatar/Türkiye: https://securitybuyer.com/idis-surveillance-technology-ensures-standards-compliance-qatari-jewellery-leader ; https://www.securitymiddleeastmag.com/?p=15563
39. Veesion/Everseen: https://unanswered.io/guide/veesion-ai-pricing ; https://thenextweb.com/news/us-shoplifting-epidemic-veesion-french-ai-cameras-startup-funding ; https://techcrunch.com/2023/05/11/everseen-raises-over-70m-for-ai-tech-to-spot-potential-retail-theft
40. JSA 2025 crime report coverage: https://www.jckonline.com/editorial-article/report-2025-jewelry-crimes/ ; https://nationaljeweler.com/articles/14966-jsa-s-2025-crime-report-shows-concerning-rise-in-violence
41. Insurance rates: https://uiic.co.in/en/product/miscellaneous/Jewellers-Block-Policy ; https://www.business-standard.com/article/pf/accurate-valuation-is-the-key-110082600002_1.html
42. DPDP Rules & FRT: https://www.biometricupdate.com/202511/india-notifies-its-sweeping-digital-personal-data-protection-rules ; https://theleaflet.in/explainer/indias-new-digital-personal-data-protection-rules-2025-a-detailed-reading ; https://m.thewire.in/article/rights/facial-recognition-technology-has-come-to-india-but-a-law-to-regulate-it-has-not
43. Market size/growth: https://www.deloitte.com/in/en/Industries/consumer/research/sparkling-success.html ; https://www.outlookindia.com/business/jewellery-sales-volume-to-dip-4-6-pc-revenue-to-rise-21-23-pc-in-fy27-crisil-ratings ; https://www.outlookbusiness.com/economy-and-policy/organised-jewellery-industry-to-likely-see-17-revenue-growth-in-fy26-india-ratings
44. Chain store counts: https://www.jmfinancialservices.in/blogs-and-articles/malabar-gold-opens-20-stores-in-20-days ; https://www.scrapehero.com/location-reports/Kalyan%20Jewellers-India/ ; https://www.zerodha.com/markets/stocks/NSE/KALYANKJIL/ ; https://gjepc.org/solitaire/ramesh-kalyanaraman-eyes-speedy-expansion-in-2026/
45. Dubai SIRA / Tawash: https://gulfnews.com/uae/dubai-a-new-era-in-gold-transport-safety-begins-with-ai-driven-tawash-1.500043581 ; https://dlp.dubai.gov.ae/Legislation%20Reference/2018/Resolution%20No.%20(1)%20of%202018.html ; https://www.onrec.com/node/129513

*Method note: research used web search only. Direct page fetches of gold.org and agrexai.com were blocked by the session's network allowlist, so their figures come from search snippets. Vendor capability claims are self-reported. Store counts from third-party locators conflict.*
