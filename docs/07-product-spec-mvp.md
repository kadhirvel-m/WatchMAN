# 07 — MVP Product Spec

Global acceptance targets (founder's success criteria):
- **≤ 2 false alerts per analysed camera per day** (measured over 7 days after tuning)
- **Event-to-WhatsApp ≤ 30 s** at p95
- Stream uptime ≥ 98% per site (excluding the customer's own power or internet loss, which triggers an "offline" alert)
- Every alert includes: site, camera name, Tamil + English text, thumbnail, 10–20 s clip link (expiring), "✅ OK / 🚨 Real issue / ❌ False" buttons (feedback goes into training data)

Difficulty: 🟢 easy · 🟡 medium · 🔴 hard. Phase: v1 = within 90 days; v1.5 = months 4–6.

## Jewellery

### Security pack
| Feature | Logic | Diff | Phase |
|---|---|---|---|
| Helmet / mask / covered face at entry | Head detector + helmet/mask classifier at the door zone during business hours | 🟡 | v1 |
| After-hours intrusion | Person in any zone outside the configured hours | 🟢 | v1 |
| Camera tamper / DVR offline | Black, blurred, covered or moved view; stream loss | 🟢 | v1 |
| Safe / locker opening log | Person in the safe zone plus door-state change; log with clip; alert if outside the allowed hours or staff | 🟡 | v1 |
| Crowd / distraction pattern | ≥3 people at one counter with one staff member, plus rapid movement | 🔴 | v1.5 |

### Counter pack (needs an overhead counter camera)
| Feature | Logic | Diff | Phase |
|---|---|---|---|
| Tray out too long | Tray detected on the counter longer than N minutes (configurable) | 🟡 | v1 |
| Customer alone with an open tray | Tray present + customer side occupied + staff zone empty for more than X seconds | 🟡 | v1 |
| Counter unattended | Staff zone empty during business hours for more than X minutes | 🟢 | v1 |
| Tray count in vs out | Count trays taken out versus returned per session | 🔴 | v1.5 |
| Item-swap / sleight-of-hand suspicion | Hand-pose and item tracking; VLM verify | 🔴 | v2 (research) |

### Staff pack
| Feature | Logic | Diff | Phase |
|---|---|---|---|
| Phone use at counter | Pose + phone detector in staff zone, more than X seconds | 🟡 | v1 |
| Staff absence from counter | (same as counter unattended, staff-level) | 🟢 | v1 |
| **Consented face attendance** | Enrolled staff only (signed consent), YuNet + SFace, in/out times | 🟡 | v1 |
| Workshop/karigar gold handling | Zone rules in the workshop | 🔴 | v2 |

### Sales pack
| Feature | Logic | Diff | Phase |
|---|---|---|---|
| Footfall (in/out count, by hour) | Line-crossing at the door | 🟢 | v1 |
| Dwell time per counter | Track customers in counter zones | 🟡 | v1 |
| Walk-outs without buying | Visitor sessions vs bills from the ERP for that time window | 🟡 | v1 (needs ERP export) |
| Conversion % per counter / staff | Sessions joined to bills | 🔴 | v1.5 |

## Logistics

### Gate ledger
| Feature | Logic | Diff | Phase |
|---|---|---|---|
| Number-plate reading for truck in/out | Plate detection + OCR (Indian plates), entry/exit pairing | 🟡 | v1 |
| Time on site / detention | Exit minus entry; alert if over N hours | 🟢 | v1 |
| Match against expected vehicles | Compare with the logistics ERP / e-way bill vehicle number; flag unknown trucks | 🟡 | v1 (CSV/API) |
| Vahan (vehicle registry) check | Registration / fitness / insurance validity via an approved API provider | 🟡 | v1.5 |

### Dock & loading
| Feature | Logic | Diff | Phase |
|---|---|---|---|
| Dock occupied / idle | Truck present in the dock zone | 🟢 | v1 |
| Turnaround time per truck | Dock-in to dock-out, joined to plate | 🟡 | v1 |
| Idle dock with truck waiting | Truck present but no loading activity for X min | 🟡 | v1 |
| Carton / bag counting during loading | Track items crossing the truck-door line | 🔴 | v1.5 |

### Claims evidence
| Feature | Logic | Diff | Phase |
|---|---|---|---|
| Search video by time/camera/vehicle | Event index + clip retrieval | 🟢 | v1 |
| Search by waybill / LR number | ERP scan timestamp + location used to pull the matching clips | 🟡 | v1 |
| One-click evidence pack (PDF + clips + hash) | For client disputes, insurance, police | 🟡 | v1 |
| Plain-English / Tamil search ("red truck at dock 2 yesterday evening") | VLM embedding search | 🔴 | v1.5 |

### Safety & security
| Feature | Logic | Diff | Phase |
|---|---|---|---|
| Fire / smoke | Fire/smoke detector + VLM verify (always a high-priority alert) | 🟡 | v1 |
| Intrusion / after-hours | Person in zones outside allowed hours | 🟢 | v1 |
| PPE (vest, helmet) in zones | Detector + classifier | 🟡 | v1 |
| Idle labour / unauthorised zone | Zone dwell rules | 🟢 | v1 |
| Forklift-pedestrian near-miss | Proximity of tracked objects | 🔴 | v2 |

## Platform features (both verticals)
- Site onboarding wizard: add DVR → auto-discover channels → draw zones on a snapshot → choose packs and schedules.
- Shadow mode (2 weeks): alerts go only to WatchMAN staff for tuning before the customer sees them.
- Escalation: owner → manager → second contact if not acknowledged in 2 min (for critical alerts).
- Quiet hours and digest mode (non-critical alerts as a daily summary).
- Reports: daily WhatsApp summary; weekly/monthly PDF.
- Multi-user roles: Owner, Manager, Viewer, WatchMAN-Support.
- Billing: plan, retention tier, UPI AutoPay status.
- Privacy: retention tiers enforced automatically, export/delete requests, audit log.

## Integrations (v1 = CSV/Excel import or scheduled export; v1.5 = API)
- Jewellery billing ERP: invoice timestamp, counter, salesperson, amount.
- Logistics ERP: trip/LR/waybill, vehicle number, scheduled dock/time.
- E-way bill: vehicle number + document reconciliation (via a GSP/API partner).
