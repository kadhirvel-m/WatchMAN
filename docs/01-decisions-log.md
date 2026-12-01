# 01 — Decisions Log (founder Q&A, 1 Dec 2026)

Every answer the founder gave during the planning interview. This is the source of truth for the plan.

## Founder & company
| Question | Answer |
|---|---|
| Location | Tamil Nadu (Chennai / Coimbatore / Madurai) |
| Background | Software developer + AI/ML/CV + sales/business |
| Budget, first 12 months | ₹10–50 lakh |
| Team today | Solo founder |
| Time commitment | Full-time now |
| Ambition / model | Wants RaaS / pay-per-use / VC-scale SaaS evaluated → **decision: subscription core + capped outcome kicker later** (see doc 04) |
| Brand | **WatchMAN** |
| Legal entity | Needs to register a company |
| First hire | Full-stack developer |
| GitHub | Repo `kadhirvel-m/WatchMAN`; founder to make it **private** |

## Pilot sites (founder-owned)
| Question | Answer |
|---|---|
| Customer access | Owns **a jewellery shop and a logistics company** |
| Jewellery shop | Small (1–3 counters, <10 staff); gold retail + diamond/silver |
| Jewellery CCTV | **Analog cameras + DVR**, viewed on the **XMEye** app (XiongMai-type DVR) |
| Jewellery pains | Theft/item switching, staff pilferage, staff productivity, customer analytics: **all four** |
| Logistics business | Transport/trucking (FTL/PTL) + warehouse/3PL + courier/parcel hub |
| Logistics size | Small (<20 cameras, <20,000 sq ft) |
| Logistics CCTV | **IP cameras + NVR**, viewed on **DMSS** (Dahua) |
| Logistics pains | Theft/short delivery, damage-claim proof, truck in/out and dock delays, labour productivity and safety: **all four** |
| Software in use | Jewellery billing ERP + logistics ERP (names TBD, see open questions) |

## Product
| Question | Answer |
|---|---|
| Verticals | **Both in parallel** on one platform |
| Alerts | **WhatsApp** |
| Languages | **English + Tamil** |
| Face recognition | **Staff attendance only, with consent** |
| Pilot timeline | **60–90 days** |
| Jewellery MVP | Security + Counter + Staff + Sales packs (all four) |
| Logistics MVP | Gate ledger + Dock and loading + Claims evidence + Safety and security (all four) |
| Pilot success criteria | ≤2 false alerts per camera per day; WhatsApp alert ≤30 s; ≥1 real incident caught or time saved; **5 paying outside customers** |

## Architecture
| Question | Answer |
|---|---|
| Where processing happens | **Everything in the WatchMAN office; no AI system installed in shops** |
| Shop-to-office connection | **Build all three, customer chooses:** port-forward DVR/NVR, small secure connector, or fibre-broadband-only |
| Server location | **Office first, Indian cloud overflow later** |
| Camera quality | Use existing cameras; **add 1 IP camera per counter if needed** |
| Office downtime | **Dual ISP + UPS + "stream offline" WhatsApp alert to customer** |
| Retention | **Customer chooses (priced tiers)** |

## Commercial
| Question | Answer |
|---|---|
| Jewellery price (small shop) | **₹1,999–2,999/month** |
| Logistics price | **Per-site flat ₹5k–25k/month** |
| Hardware at shop | None; office-centric (above) |
| Sales channels | Direct door-to-door in TN, CCTV dealers/installers, jewellers' associations, insurers and digital marketing: **all** |
| Next step | Scaffold code after plan approval |
