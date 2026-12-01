# 06 — Hardware: What to Buy (INR, Dec 2026, *[Est]* unless listed in research/05)

## A. WatchMAN office (central processing)

### Phase 1: pilot (own 2 sites + first ~30 customer sites, up to ~150 cameras)
| Item | Spec | Qty | Approx ₹ |
|---|---|---|---|
| GPU inference server | Ryzen 9 / Core i9, 64–128 GB RAM, **1× RTX 5090 32 GB** (or RTX 4090 24 GB), 2 TB NVMe, 1000 W PSU | 1 | 4.0–5.5L (5090 street price ₹3.3–4.8L alone) |
| Dev / training | Use the same server off-peak, plus cloud GPU bursts (E2E L4 ₹50–80/h, H100 ~₹356–362/h) | — | ₹5–10k/mo |
| Storage (clips) | NAS 4-bay + 4× 8 TB NAS/Purple drives (RAID 5/6) | 1 | 1.2–1.6L |
| Firewall / router | Mini PC running OPNsense, 2.5 GbE ×4, dual-WAN failover | 1 | 25–40k |
| Switch | 8–16 port gigabit managed | 1 | 8–15k |
| Internet | ISP 1: business fibre 300 Mbps–1 Gbps **with static IP**; ISP 2: another provider | 2 | 6–12k/mo |
| Online UPS | 3 kVA online + batteries (30–60 min) | 1 | 60–90k |
| Power backup | Inverter/generator access for long cuts | — | existing / 50k |
| Lab test kit | 1 XMEye-type analog DVR + 2 analog cams; 1 Dahua NVR + 2 IP cams; 1 overhead 4 MP cam; 1 GL.iNet connector; a dummy jewellery tray setup | 1 set | 35–50k |
| Laptop (founder + dev) | Existing / 1 new for the hire | 1 | 70–90k |
| **Phase 1 total** | | | **≈ ₹8–11 lakh one-time + ₹15–25k/mo** |

### Phase 2: scale (150–1,000 cameras)
- Add 1 GPU server per ~150–250 cameras (the real number comes from the week-2 lab test), or move overflow to Indian cloud (E2E/Yotta/AWS Mumbai).
- Decision rule: buy rather than rent once a GPU is used for more than ~150–200 hours a month.
- Consider a **colocation rack** in a Chennai data centre (e.g. Sify, STT, Yotta) once you have more than 3 servers (better power and bandwidth than an office).

## B. Customer site (no AI hardware, by founder decision)

### Jewellery shop (small, 4–8 cameras, analog DVR, like the founder's)
| Item | Needed? | ₹ |
|---|---|---|
| Existing DVR + cameras | Reused | 0 |
| Internet ≥ 4 Mbps sustained upload (fibre) | Required | existing / ₹600–1,000/mo |
| Secure connector (option A) | Recommended | 3–8k (bundled in annual plan) |
| **Overhead 4–5 MP IP camera per counter** (for the Counter pack) | Pro plan only | 3–7k each + install. Note: an analog DVR may not accept IP cameras, so either use a hybrid (XVR) DVR or record the IP camera straight into the pipeline |
| UPS for DVR + router (so alerts keep working in a power cut) | Strongly recommended | 3–6k |
| DPDP signage (Tamil/English) | Required | included |

**Typical extra customer spend: ₹0 (Basic) to ₹10–20k (Pro with 2 counter cameras).**

### Logistics site (warehouse / hub, 16–64 IP cameras)
| Item | Needed? | ₹ |
|---|---|---|
| Existing NVR + IP cameras | Reused | 0 |
| **Number-plate camera per gate lane** (2–4 MP, varifocal, IR, mounted at 15–30°) | For Gate ledger | 6–15k per lane |
| Dock cameras (1 per 1–2 docks, top-down / side) | For Dock pack, if not already covered | 3–7k each |
| Internet ≥ 10–25 Mbps upload | Required | existing / business plan |
| Secure connector | Recommended | 3–8k |
| UPS for NVR / switch / router | Recommended | 5–10k |

## C. The founder's own sites (pilot)
| Site | Action |
|---|---|
| Jewellery shop (analog + XMEye DVR) | Find the DVR model, enable RTSP and test the substream; add 1–2 overhead 4 MP counter cameras; GL.iNet connector; check fibre upload |
| Logistics (Dahua NVR + IP, viewed on DMSS) | Enable RTSP substreams; add 1 number-plate camera at the gate; position dock cameras; connector |
