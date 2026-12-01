# 04 — Business Model & Pricing

Full analysis: research/06-business-models.md (note: that report's vendor facts are from prior knowledge and are marked *[K-verify]*).

## 1. RaaS vs pay-per-use vs SaaS: which one?

The founder asked for RaaS (Results-as-a-Service), pay-per-use, VC-scale, or SaaS. Scores from research/06 (10 criteria, out of 50):

| Model | Score | Verdict for WatchMAN |
|---|---|---|
| Classic SaaS (flat per site or camera per month) | 45 | **Core revenue**: predictable, valued highest by VCs (6–12× ARR at Series A) |
| Hybrid "managed outcome subscription" | 42 | **Chosen**: SaaS core + setup fee + retention tiers + capped outcome kicker later |
| Dealer / white-label | 37 | Channel, year 1+ |
| Video surveillance as a service (cloud recording) | 35 | Retention tiers cover this |
| Hardware + licence | 33 | Not our business (office-centric) |
| Pay-per-use | 30 | Only as add-ons (e.g. extra evidence exports, VLM searches) |
| Managed monitoring (human watchers) | 30 | Optional "Night Watch" tier in year 2 |
| Pure RaaS | 25 | ✗ at launch |
| Pure outcome share | 18 | ✗: "theft prevented" can't be proven, so it leads to disputes and late cash |

**Why not pure RaaS now:** you can't prove a theft that *didn't* happen. Payment depends on disputed baselines. Cash comes late and lumpy. And if a theft happens anyway, the customer feels entitled to a refund *and* damages. **RaaS works once you have 6–12 months of baseline data per customer**, so we add it as a **capped kicker** for logistics in year 2 (e.g. 15% of the verified fall in damage claims against a signed baseline, capped at the annual fee).

**VC-scale?** Yes, the path exists: recurring software revenue across thousands of small sites, India then the Gulf. VCs will treat the founder's own two businesses as related-party traction, so **5–20 paying outside customers are needed before raising.**

## 2. Final price list (ex-GST; +18% GST)

### Jewellery
| Plan | Price | Includes |
|---|---|---|
| **Basic** | **₹1,999/mo** | Up to 8 cameras analysed. Security pack + Staff pack, WhatsApp alerts (Tamil/English), 30-day event clips, monthly report |
| **Pro** | **₹2,999/mo** | Up to 16 cameras. All 4 packs (Security, Counter, Staff, Sales), billing ERP link, daily report, priority support |
| Chain | ₹2,499/store/mo + ₹4,999/mo HQ dashboard (5+ stores) | Multi-store dashboard, cross-store reports |
| Setup | ₹4,999 one-time (**waived for annual prepay**) | Connection setup, camera audit, zone drawing, staff briefing, signage kit |
| Counter camera add-on | At cost + ₹1,000 installation | 4–5 MP overhead IP camera per counter (needed for Counter pack accuracy) |
| Secure connector | ₹0 deposit on annual plan / ₹3,500 otherwise | Small VPN router (connection option B) |

Anchor: **one security guard costs ₹16–35k/month. WatchMAN Pro costs about ₹100/day.**

### Logistics
| Plan | Price | Includes |
|---|---|---|
| **S** | **₹5,000/mo** | ≤16 cameras, 1 gate lane, Gate ledger + Safety, 30-day clips |
| **M** | **₹12,000/mo** | ≤32 cameras, 2 gate lanes, ≤6 docks, all 4 packs, ERP/e-way bill link |
| **L** | **₹25,000/mo** | ≤64 cameras, multiple gates and docks, claims-evidence API, monthly review |
| Enterprise | Custom | >64 cameras / multi-site |
| Setup | ₹15,000 (S) / ₹25,000 (M, L) | Camera survey, number-plate camera positioning, integration |
| Add-ons (pay-per-use) | ₹2 per evidence pack export beyond 200/mo; extra gate lane ₹2,000/mo | |

### Retention tiers (founder decision: customer chooses)
| Tier | Jewellery | Logistics |
|---|---|---|
| 30 days of event clips | included | included |
| 90 days | +₹499/mo | +₹1,500/mo |
| 365 days | +₹1,499/mo | +₹5,000/mo |
| Full 24×7 backup recording | not offered in v1 (DVR keeps full recording) | quoted separately |

### Payment
- **UPI AutoPay / e-NACH** monthly (keep under ₹15k for no re-authentication), or annual prepay with **2 months free**.
- 12-month minimum term for logistics M and L; month-to-month allowed for jewellery after a 3-month minimum.
- **SLA credit instead of a theft guarantee:** if WatchMAN was online and a verified incident in a covered zone produced no alert, the next month is free.

## 3. Unit economics (office-centric; *[Est]*, validate in lab)

Cost per **analysed camera** per month:

| Item | Early (≤100 cams on 1 server) | At scale (~200 cams/server, cloud overflow) |
|---|---|---|
| GPU server (₹4.5L over 36 mo) | ₹125 | ₹60 |
| Power (office) | ₹50 | ₹30 |
| Office internet ×2 | ₹80 | ₹10 |
| WhatsApp messages (utility templates) | ₹30 | ₹25 |
| VLM verification (self-hosted Qwen-VL on spare GPU, or Gemini API) | ₹20–60 | ₹15 |
| Clip storage + backup | ₹15 | ₹10 |
| **Total** | **~₹320–360** | **~₹150** |

Gross margin by plan (assuming 6 of 8 jewellery cameras analysed, logistics at the plan's camera cap):

| Plan | Revenue/mo | Cost early | GM early | Cost at scale | GM at scale |
|---|---|---|---|---|---|
| Jewellery Basic (6 cams) | ₹1,999 | ₹2,040 | ~0% | ₹900 | **55%** |
| Jewellery Pro (12 cams) | ₹2,999 | ₹4,080 | <0% | ₹1,800 | **40%** |
| Logistics S (16) | ₹5,000 | ₹5,400 | ~0% | ₹2,400 | **52%** |
| Logistics M (32) | ₹12,000 | ₹10,900 | 9% | ₹4,800 | **60%** |

**Takeaway:** margins are thin until a server is well used. Three levers:
1. **Only analyse cameras that matter** (door, counters, safe, gate, docks). Typical: 4–6 per jewellery shop, not all 8–16.
2. **2–3 fps on substreams** for most rules; 5–10 fps only on counter and number-plate cameras.
3. **Fill each server to 150–250 cameras** before buying the next one. Lab-test the true camera-per-GPU number in week 2 (*the single most important unknown*).

## 4. Three-year revenue model (*[Est]*, base case)

| | Month 4 | Month 12 | Month 24 | Month 36 |
|---|---|---|---|---|
| Jewellery shops (paying) | 4 | 60 | 300 | 900 |
| Logistics sites | 1 | 10 | 50 | 150 |
| Jewellery ARPU | ₹2,400 | ₹2,400 | ₹2,500 | ₹2,500 |
| Logistics ARPU | ₹8,000 | ₹12,000 | ₹13,000 | ₹13,000 |
| **MRR** | ₹17.6k | **₹2.64L** | **₹14.0L** | **₹42.0L** |
| **ARR run-rate** | ₹2.1L | ₹31.7L | ₹1.68 Cr | **₹5.0 Cr** |

Scenarios at month 36: conservative ₹1.6 Cr ARR, base ₹5.0 Cr, aggressive ₹8–9 Cr (with a dealer network plus Gulf pilots).

Assumptions: churn 2–3%/month for jewellery and 1.5% for logistics. CAC: direct ₹6–10k per jeweller and ₹25–40k per logistics site; through dealers, a 20% recurring commission instead. Payback 5–9 months. LTV:CAC about 4–10× (falls to 2–4× if founder time is counted).
