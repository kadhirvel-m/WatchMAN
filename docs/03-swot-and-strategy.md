# 03 — SWOT, Five Forces & Strategy

## 1. SWOT

| **Strengths** | **Weaknesses** |
|---|---|
| Founder owns a jewellery shop **and** a logistics company: 2 production pilots, real footage, domain insight, credibility with peers | Solo founder covering two verticals |
| Founder covers software, CV/ML and sales | No brand, no case studies yet |
| Tamil Nadu base: major jewellery hubs (T Nagar, Coimbatore, Madurai) and logistics corridors (Chennai port, Sriperumbudur, Hosur) | Central processing depends on customer internet uplink |
| Central processing in the office: no on-site boxes, so faster onboarding, easier updates, lower customer capex | Concentration risk: one office = single point of failure until cloud overflow |
| Tamil + WhatsApp-first; low price | Analog DVRs limit counter-level accuracy until an overhead camera is added |
| Built on permissive model licences (no AGPL) | ₹10–50L budget limits hardware subsidies and runway |

| **Opportunities** | **Threats** |
|---|---|
| Jewellery niche has **zero** specialised players | Camera makers bundle "free AI" |
| Rising theft (switching, helmeted robbery) and police pressure on jewellers to have CCTV | US "AI agent" platforms (Spot AI, Coram) entering India or making vertical features a prompt |
| New CCTV certification rules (enforced around Apr 2026) push upgrades, so many shops are buying new IP cameras | Agrex.ai / TRASSIR / Staqu moving down-market |
| Logistics: e-way bill and number-plate data enable reconciliation that nobody does | DPDP Act enforcement (May 2027) and backlash against face recognition |
| Insurance partnerships: lower premiums for monitored shops | Customer blames vendor after a theft |
| Gulf expansion following Indian jewellery chains (Malabar, Kalyan, Joyalukkas) | Price war with local integrators bundling cheap analytics |
| Publishing an "India Jewellery Crime Index" for PR and SEO (no national stats exist) | Internet outages and power cuts at customer sites |
| Startup grants: StartupTN TANSEED, Startup India Seed Fund, MeitY schemes *[K-verify amounts]* | Hacked DVRs (XMEye-class devices are often exploited) causing reputation damage |

## 2. Five forces

| Force | Strength | Why |
|---|---|---|
| Rivalry | Medium | Crowded horizontally, empty in jewellery and mid-market logistics |
| Threat of new entrants | High | Detection models are open-source; the barrier is workflows, data and distribution |
| Buyer power | High | Price-sensitive small and mid businesses; easy to churn → build stickiness through ERP integration and retention history |
| Supplier power | Low–medium | GPUs (NVIDIA) and WhatsApp Business API pricing; cloud GPUs are commoditising in India |
| Substitutes | High | Security guards (₹16–35k/month), owner watching the XMEye app, RFID trays, insurance → **position as "cheaper than one guard shift, never sleeps"** |

## 3. Positioning

> **"WatchMAN: your shop's AI guard on WhatsApp. ₹66 a day. In Tamil. Works with your existing cameras."**

- **Jewellery:** protects the counter and the stock, not just the door.
- **Logistics:** every truck, dock and parcel recorded and reconciled, with evidence ready when a client raises a claim.

Positioning map (X = vertical depth, Y = price affordable to Indian small and mid businesses):

```
 affordable ▲
            │  Airtel Xsafe            ★ WatchMAN (deep vertical + affordable)
            │  (cheap, generic)        Agrex.ai (some depth, mid price)
            │  Wobot
            │
            │  CP Plus/Hik built-in    TRASSIR
            │
  expensive │  Verkada, Rhombus        Voxel, Protex, Spot AI, Deep Sentinel
            └──────────────────────────────────────────────▶ vertical depth
              generic                                     specialised
```

## 4. Moat (in order of build)
1. **Proprietary labelled data:** jewellery counter interactions, Indian docks and trucks (from own sites first).
2. **Integrations:** jewellery billing ERPs, logistics ERP, e-way bill, Vahan (vehicle registry), WhatsApp. High switching cost.
3. **Verified precision:** published false-alert rate per site; a second verification step.
4. **Distribution:** dealer network in TN, association endorsements, insurer partnerships.
5. **Cost to serve:** central GPU batching on substreams brings cost per camera to ≤ ₹150 at scale.
6. **Brand:** "used by jewellers, built by a jeweller".

## 5. Strategic choices (explicitly NOT doing)
- Not selling cameras or NVRs as a business (only one overhead counter camera where needed).
- No blacklist face recognition of customers.
- Not chasing government tenders or smart-city projects.
- No continuous VLM viewing of video (too costly). The VLM only verifies events.
- No pure RaaS at launch (outcomes can't be proven yet). See doc 04.
