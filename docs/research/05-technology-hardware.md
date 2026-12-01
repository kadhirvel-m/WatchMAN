# 05 — Technology & Hardware: How AI-on-CCTV Works and What to Buy

*Research date: 2026-12-01. Prices are in INR and are the latest listings found online (Amazon.in, Robocraze, Hubtronics, Moglix, Bestomart, Reliance Digital, IndiaMART, GeM, vendor sites). Listing prices in India vary a lot between sellers, so a range is given. Any figure marked **(est.)** is an estimate from experience, not a listing. Exchange rate used: **US$1 ≈ ₹88 (est.)**. Prices are GST-inclusive unless stated otherwise.*

---

## 0. TL;DR for the founder

1. **Run inference at the edge and keep the cloud for evidence.** A small box at each site reads the cameras' low-resolution *sub-streams*, runs detection, tracking and rules, and sends the cloud only events, thumbnails and 10–30 s clips. Streaming every camera to the cloud costs **₹1,500–2,500 per camera per month (est.)** in GPU time alone, which rules out a ₹500–₹1,000 price point. Indian SMB upload links are also too unreliable for it.
2. **Default edge hardware:** NVIDIA **Jetson Orin Nano Super** (8 GB, about ₹50–55k for the dev kit) for 8–12 cameras, and **Orin NX 16 GB** (₹1.0–1.1 lakh as a boxed reComputer) for 16–32 cameras. For larger sites, use an **x86 mini-server with an RTX GPU** or a **Jetson AGX Orin** (₹2.0–3.0 lakh). The budget tier is **Raspberry Pi 5 + AI HAT+ 26 TOPS (Hailo-8)** at about ₹25k all-in, good for 4–8 sub-streams. Its weakness is that the Pi 5 has no hardware H.264 decoder.
3. **Ultralytics YOLOv8/11/26 is a licensing trap.** It is AGPL-3.0, and Ultralytics says that models trained with it are AGPL too. Ship **RF-DETR (N/S/M/L, Apache-2.0)**, **D-FINE / DEIM (Apache-2.0)**, **RT-DETR (Apache-2.0)** or **YOLOX (Apache-2.0)**, or buy an Ultralytics Enterprise licence (price is by quote only). **YOLO-NAS pretrained weights are non-commercial.** **InsightFace pretrained weights (buffalo_l) are non-commercial.**
4. **Estimated gross margin (hybrid design, at scale):** COGS is about **₹285 per camera per month** with leased edge hardware, or about ₹175 if the customer buys the box. That gives a gross margin of about **43% at ₹500, 72% at ₹1,000 and 86% at ₹2,000** per camera per month.
5. **For DPDP compliance, the shop is the Data Fiduciary and you are the Data Processor.** The core obligations under the DPDP Rules apply from **about May 2027**. Build the following in from day one: notices, retention limits, encryption, access logs, breach handling, and face recognition **off by default**.

---

## 1. How it works, end to end

### 1.1 Pipeline

```
 ┌────────────┐  RTSP (H.264/H.265)   ┌───────────┐
 │ IP cameras │──────main stream─────▶│  NVR/DVR  │──▶ 30–90 day continuous recording (unchanged)
 │ (ONVIF)    │──┐                    └───────────┘
 └────────────┘  │ sub-stream (640x360–720p, 5–15 fps) or main stream for counters
                 ▼
 ┌───────────────────────────────── EDGE AI BOX (at site) ─────────────────────────────────┐
 │ RTSP ingest → HW decode (NVDEC/V4L2) → resize/batch → DETECT (person, hand, tray,       │
 │ forklift, box, bag) → TRACK (ByteTrack/BoT-SORT/NvDCF) → POSE (hands/wrists) →          │
 │ optional RE-ID / FACE → RULES ENGINE (zones, dwell, tray-count delta, after-hours,      │
 │ loitering, PPE, unattended counter, tailgating) → EVENT + pre/post-roll CLIP buffer     │
 └──────────────┬─────────────────────────────────────────────────────────┬──────────────┘
                │ MQTT/HTTPS over outbound WireGuard/TLS                   │ local GPIO/relay
                ▼                                                          ▼
 ┌──────────────────────────────── CLOUD (AWS Mumbai / E2E) ───────────┐   siren / strobe
 │ event ingest → dedupe → (optional) VLM verification on keyframes →  │
 │ alert routing (WhatsApp, app push, SMS, IVR call) → clip storage →  │
 │ dashboard, search ("show tray-handling events at counter 3 today"),  │
 │ reports, model telemetry, fleet management/OTA                       │
 └──────────────────────────────────────────────────────────────────────┘
```

```mermaid
flowchart LR
  C[IP Cameras ONVIF/RTSP] -->|main| N[NVR existing]
  C -->|sub-stream| E[Edge box: decode→detect→track→pose→rules]
  N -.->|RTSP re-stream if cams not reachable| E
  E -->|events+thumbs+clips MQTT/HTTPS| CL[Cloud API]
  E -->|relay| S[Siren/Hooter]
  CL --> V[VLM verifier GPU pool]
  V --> CL
  CL --> W[WhatsApp/App/SMS/IVR]
  CL --> D[Dashboard + Search + Reports]
  F[Fleet mgr: balena/Mender] --> E
```

**Steps in detail**

- **Camera discovery.** Use ONVIF WS-Discovery to find cameras, then read the RTSP URIs via ONVIF Media profiles. Most Indian installs are Hikvision/Prama, CP Plus (made by Dahua for the Indian market), Dahua and Godrej. If the cameras are behind an NVR on its own PoE network, take the per-channel RTSP from the NVR instead. For example, Hikvision uses `rtsp://nvr/Streaming/Channels/102` for the sub-stream of channel 1. NVRs often limit how many remote streams they can serve, so connect to cameras directly where possible.
- **Old analogue (HD-TVI/CVI) DVRs** are still common in small shops. Their RTSP output is often limited to a few streams at low quality, which forces a camera upgrade at the counters.
- **Decode** is the hidden bottleneck. Hardware decoder capacity on NVIDIA's published Jetson specs (H.265 at 1080p30) is approximately: **Orin Nano ~11 streams, Orin NX 16 GB ~18, AGX Orin ~22**. H.264 capacity is lower. **The Orin Nano has no hardware encoder**, so clips must be re-encoded on the CPU or, better, copied straight from the RTSP packets. The **Raspberry Pi 5 hardware-decodes only HEVC**, so H.264 is decoded on the CPU, which limits a Pi to about 4–8 low-resolution streams.
- **Detection and tracking.** Run a detector (people, hands, trays, jewellery items, boxes, forklifts, vehicles) at 5–15 fps and a multi-object tracker to give each object an ID. For jewellery work, a **hand/wrist pose** model and a **tray/item counter** are the core components. For warehouses, add zone/line-crossing, dwell, PPE and forklift-proximity rules.
- **Rules and events.** Rules are declarative per camera and per zone, for example: "person in counter zone after 21:00", "tray item count dropped by 1 while customer hand in zone and salesperson looking away", or "loading bay door open more than 10 min with no truck". Each rule produces an event with a confidence score and a clip.
- **Verification.** Optionally send 4–8 keyframes to a VLM (Gemini Flash-class or a self-hosted Qwen3-VL) to cut false alarms before anyone is notified.
- **Alerting.** Use a WhatsApp utility template (about **₹0.115–0.145 per message** in India; from 1 Oct 2026 Meta charges for each delivered template), app push (FCM, free), SMS, an IVR call for high severity, and a local siren via a relay or the camera's alarm-out.
- **Dashboard and search.** Provide an event timeline, a clip player, heatmaps and footfall, natural-language search over VLM captions and CLIP embeddings, and daily WhatsApp summaries.

### 1.2 Edge vs cloud vs hybrid

| Factor | Cloud-only (stream every camera) | Edge-only | **Hybrid (recommended)** |
|---|---|---|---|
| Upload bandwidth | 1080p H.265 at 15 fps ≈ 1.5–2 Mbps continuous per camera, or **~500–650 GB per camera per month**. 32 cameras need ~60 Mbps sustained uplink. Not realistic for most Indian shops, and FUP caps (~3.3 TB) are a problem | ~0 | ~1–5 GB per camera per month (events, clips, thumbnails, health) |
| Latency to alert | 2–10 s, and the alert fails when the link drops | <1 s, works offline | <1 s local siren; 3–8 s for WhatsApp including VLM check |
| Compute cost | L4 GPU (AWS Mumbai g6.xlarge ≈ US$0.97/h ≈ ₹85/h ≈ **₹62k/month**) handles ~30–40 sub-streams → **₹1,500–2,000+ per camera per month (est.)** | Hardware capex ₹2–6k per camera | Edge capex plus about ₹25–80 per camera per month in cloud costs |
| Privacy / DPDP | All video leaves the premises, the hardest position to defend | Best | Only event clips leave; this can be configured |
| Model updates | Easy | Needs OTA fleet management | OTA, with heavier models in the cloud |
| Failure modes | ISP outage blinds the system | Box failure needs a field visit | Box keeps working offline, with store-and-forward |

**Streams per device** for a realistic production workload: detector at 640 px input, 5–10 fps per camera, a tracker, and pose on the counter cameras. These are estimates; benchmark them in the lab.

| Device | INT8 AI perf | Sub-streams (≤720p, 5–10 fps) | 1080p full-res @15 fps |
|---|---|---|---|
| Raspberry Pi 5 + AI HAT+ 26 TOPS (Hailo-8) | 26 TOPS | 4–8 (CPU decode-bound) | 2–4 |
| Jetson Orin Nano Super 8 GB | 67 TOPS (sparse) | 8–16 | 6–10 |
| Jetson Orin NX 16 GB (Super mode) | ~157 TOPS (sparse) | 16–32 | 12–18 |
| Jetson AGX Orin 64 GB | 275 TOPS (sparse) | 48–64 | 22–32 (NVDEC-bound) |
| x86 + RTX 4060 Ti 16 GB / RTX 4000 Ada | — | 48–80 | 32–48 |
| Intel Core Ultra / N305 mini PC (OpenVINO, iGPU/NPU) | 10–35 TOPS | 6–16 | 4–8 |

---

## 2. Customer-site hardware

### 2.1 Cameras: recommendations by use case

**Jewellery counter (top-down over trays).** This is the camera that makes or breaks the product.
- 4 MP (2560×1440) or 5 MP, with a **2.8–4 mm lens** mounted **1.2–1.8 m directly above** the counter glass, covering 1–2 trays. Aim for **≥250–300 px per foot** so that rings and earrings are resolvable.
- **15–25 fps** on the stream used for analytics. Sleight-of-hand swaps take about 0.3–0.5 s, so 5 fps misses them.
- High-CRI lighting, WDR and anti-glare positioning are needed because of the glass and gold reflections. **Turn IR off** over counters and use the shop's own lighting.
- Use a **dedicated main-stream for the counter cameras** (H.265, 3–4 Mbps), and the sub-stream for the general cameras.
- Ideally add a **second, angled camera per counter** facing the customer, to tie hands to faces/persons and for evidence.

**Jewellery shop general areas** (entrance, safe/strongroom, cash, back office): 2–4 MP domes, 10–15 fps. Use a turret camera with a mic at the entrance.

**Warehouse.** Use 2–4 MP bullets with 40–60 m IR for docks and yards, and varifocal 2.8–12 mm for long aisles. 10–15 fps is enough for people/forklift/vehicle analytics. Add ANPR cameras at the gate (6–12 mm lens, 1/1000 s shutter). Aim for IP67 and IK10 where needed.

| Brand (India) | Typical 2 MP IP | 4 MP AI / smart | Notes |
|---|---|---|---|
| **CP Plus** | ₹2,400–3,100 (e.g., CP-UNC-DA21L3C, Moglix/IndiaMART) | ₹4,500–7,000 (est.) | Largest Indian install base; Dahua-OEM RTSP/ONVIF |
| **Hikvision / Prama** | ₹3,000–4,500 (est.) | **₹6,460–7,200** (DS-2CD2043G2-IU / 2143G2-IU AcuSense, Bestomart/Moglix) | Prama Hikvision India is the local entity; very common NVR base |
| **Dahua** | ₹2,500–3,500 (est.) | ₹5,000–8,000 (est.) | WizSense line |
| **Godrej Security** | ₹3,000–5,000 (est.) | ₹6,000–9,000 (est.) | Trusted brand with jewellers (safes) — a channel partner opportunity |
| **Matrix Comsec** (Indian) | ₹5,000–8,000 (est.) | ₹8,000–14,000 (est.) | Made in India, cybersecurity-focused; good for enterprise/government-sensitive buyers |
| **Axis** | — | ₹25,000–60,000 (est.) | Premium, ACAP edge apps; rare in SMB jewellery |

*Regulatory note:* MeitY's Essential Requirements for CCTV, with STQC testing under the Compulsory Registration Order, apply to cameras sold in India from 2025. Prefer certified models, and check each SKU's compliance status before recommending it.

### 2.2 NVR, storage, network, power

| Item | Price (INR) | Source / note |
|---|---|---|
| 8-ch PoE NVR (Hikvision/CP Plus) | ₹7,000–11,000 (est.) | |
| 32-ch NVR Hikvision DS-7732NI-K4 | **₹29,230–32,000** | Bestomart; GeM (MRP ₹45,250) |
| 32-ch 8K NVR DS-7732NI-M4 | ₹1.27 lakh (import listing) | Tanotis |
| WD Purple 4 TB surveillance HDD | **₹8,318–13,850** | Moglix / Micro Center India |
| WD Purple 8 TB | ₹17,000–22,000 (est.) | |
| 8-port PoE switch (unmanaged) | ₹3,000–6,000 (est.) | |
| 16/24-port managed PoE+ switch | ₹15,000–30,000 (est.) | VLAN capable — needed for camera isolation |
| 1 kVA line-interactive UPS | ₹4,000–6,500 (est.) | Covers edge box + router + switch for 30–60 min |
| 3 kVA online UPS | ₹30,000–45,000 (est.) | For showroom/warehouse racks |
| TP-Link TL-MR100 4G router | **₹3,699** | Reliance Digital |
| TP-Link Archer MR200 4G router | **₹5,199** | Reliance Digital / Amazon |
| Dual-WAN failover router (broadband + 4G) | ₹8,000–20,000 (est.) | e.g., Teltonika/Mikrotik/Peplink-class |
| 4G data SIM (backup, 1.5–2 GB/day) | ₹300–400/month (est.) | Events-only traffic fits easily |
| Relay/siren kit (USB relay + 30 W hooter) | ₹1,500–3,000 (est.) | Or use camera alarm-out |

### 2.3 Edge AI boxes

| Option | Price in India (INR) | Strengths | Weaknesses |
|---|---|---|---|
| **Raspberry Pi 5 (8 GB) + AI HAT+ 26 TOPS (Hailo-8)** | Pi 5 ₹8–9.5k (est.) + HAT **₹11,197–11,199** (Robocraze, Atomlab) + NVMe/case/PSU ~₹4k ≈ **₹24–26k** | Cheapest; Hailo-8 is strong; Frigate supports Hailo | No H.264 HW decode; ARM64 ecosystem; SD/NVMe reliability; consumer-grade |
| AI HAT+ 13 TOPS (Hailo-8L) | ~US$70 → ~₹7–8k (est.) | Cheaper | Half the throughput |
| **Hailo-8 M.2 module** (for x86/RK3588) | **₹15,747** (Mouser India) – **₹20,999** (Hubtronics) | Add to any mini PC with M.2 slot | Needs Hailo Dataflow Compiler toolchain |
| Google Coral USB/M.2 (Edge TPU, 4 TOPS) | ₹6,000–10,000 (est.) | Low power | Legacy, little development, model constraints. **Not recommended** for new builds |
| **Rockchip RK3588** (Orange Pi 5 Plus 16 GB, 6 TOPS NPU) | **₹26–43k** (IndiaMART/Ubuy/Cart2India) | HW decode of up to ~32×1080p, cheap | RKNN toolkit is immature; vendor BSP/security updates are weak |
| **Jetson Orin Nano Super Dev Kit 8 GB** | **₹50,000–55,000** (Thinkrobotics, Variety Infotech; IndiaMART ₹30–32.5k unverified); US$249 | DeepStream/TensorRT, best ecosystem | Dev kit is not industrial; no NVENC |
| Industrial Orin Nano box (Seeed/Advantech/Indian ODM) | ₹55,000–75,000 (est.) | Fanless, wide-voltage, eMMC | |
| **Jetson Orin NX 16 GB** | Module ₹59,999–98,000; **reComputer J4012 ₹1,10,999** (Robocraze) | Sweet spot for 16–32 cameras | |
| **Jetson AGX Orin 64 GB Dev Kit** | **₹2.04–3.0 lakh** (Robu tracker, Tanotis ₹2,99,275), US$1,999 | 48–64 cameras, can run small VLMs locally | Expensive, dev kit form factor |
| Intel N100/N305 / Core Ultra mini PC + OpenVINO | ₹15,000–60,000 (est.) | x86, easy IT acceptance, Intel NPU/iGPU | Lower AI throughput per rupee |
| **x86 mini-server + RTX 4060 Ti 16 GB** | ₹1.3–1.7 lakh (est.) | NVDEC lots of streams, x86 tooling, DeepStream dGPU | 200–300 W power, needs UPS & ventilation |
| Ambarella CV2x/CV5 | Not sold retail; inside OEM cameras | Very low power camera-side AI | Requires OEM partnership — consider for phase 3 "AI camera" SKU |

### 2.4 Bill of materials: 3 site profiles × 3 tiers

All figures are estimates, GST-inclusive, with installation by a local CCTV integrator.

#### A. Small jewellery shop: 8 cameras (4 counter + 4 general)

| Line item | Tier 1 "Reuse-Lite" (reuse cams) | Tier 2 "Reuse-Pro" (reuse cams) | Tier 3 "New install" |
|---|---|---|---|
| Counter cameras | Reuse (if ≥2 MP IP top-down) | 2 × new 4 MP AcuSense top-down ₹14,000 | 4 × Hikvision 4 MP AcuSense ₹28,000 |
| General cameras | Reuse | Reuse | 4 × CP Plus 2 MP IP ₹12,000 |
| NVR + HDD | Reuse | Reuse | 8-ch PoE NVR ₹9,000 + 4 TB WD Purple ₹10,000 |
| Edge AI | Pi 5 + AI HAT+ 26T kit ₹25,000 | Orin Nano Super / industrial box ₹60,000 | Orin Nano industrial box ₹65,000 |
| Network | Existing + ₹1,500 cabling | 8-port PoE switch ₹4,000 | PoE in NVR; cabling ₹8,000 |
| 4G backup | TL-MR100 ₹3,699 | MR200 ₹5,199 | MR200 ₹5,199 |
| UPS | 1 kVA ₹5,000 | 1 kVA ₹5,500 | 1 kVA ₹6,000 |
| Siren/relay | ₹2,000 | ₹2,500 | ₹2,500 |
| Install & commissioning | ₹4,000 | ₹8,000 | ₹15,000 |
| **Total (approx.)** | **₹41,000** | **₹1,03,000** | **₹1,61,000** |

#### B. Mid jewellery showroom: 32 cameras (16 counter + 16 general)

| Line item | Tier 1 (reuse cams) | Tier 2 (reuse + upgrade counters) | Tier 3 (all new) |
|---|---|---|---|
| Counter cameras | Reuse | 16 × 4 MP AcuSense ₹1,12,000 | 16 × 4 MP AcuSense ₹1,12,000 |
| General cameras | Reuse | Reuse | 16 × 2 MP IP ₹48,000 |
| NVR + storage | Reuse | Reuse | 32-ch NVR ₹31,000 + 4 × 8 TB ₹80,000 |
| Edge AI | 1 × Orin NX 16 GB (reComputer J4012) ₹1,11,000 | 2 × Orin NX 16 GB ₹2,22,000 (counters on full-res) | x86 + RTX 4060 Ti 16 GB ₹1,60,000 *or* AGX Orin ₹2,50,000 |
| Network | Managed 16-port PoE+ ₹18,000 | 2 × 16-port PoE+ ₹36,000 | 2 × 24-port PoE+ ₹55,000 + cabling ₹40,000 |
| Internet backup | Dual-WAN + 4G ₹15,000 | ₹15,000 | ₹15,000 |
| UPS | 2 kVA ₹15,000 | 3 kVA online ₹35,000 | 3 kVA online ₹40,000 |
| Siren/strobe, panic button | ₹5,000 | ₹6,000 | ₹6,000 |
| Rack, install, commissioning | ₹15,000 | ₹35,000 | ₹80,000 |
| **Total (approx.)** | **₹1,79,000** | **₹4,61,000** | **₹5,49,000–6,39,000** |

#### C. Logistics warehouse: 64 cameras (docks, aisles, yard, gate ANPR)

| Line item | Tier 1 (reuse cams) | Tier 2 (reuse + upgrade docks/gate) | Tier 3 (all new) |
|---|---|---|---|
| Cameras | Reuse | 12 × 4 MP bullets ₹84,000 + 2 ANPR ₹60,000 | 50 × 2–4 MP bullets/domes ₹2,25,000 + 12 dock 4 MP ₹84,000 + 2 ANPR ₹60,000 |
| NVR + storage | Reuse | Reuse | 2 × 32-ch NVR ₹62,000 + 8 × 8 TB ₹1,60,000 |
| Edge AI | x86 + RTX 4060 Ti 16 GB ₹1,60,000 | 2 × AGX Orin 64 GB ₹5,00,000 *or* 1 × RTX 4000 Ada server ₹3,50,000 | 1 server, 2 × RTX 4060 Ti / 1 × L4 ₹3,50,000–4,50,000 |
| Network | Core switch/VLAN ₹25,000 | ₹50,000 + fibre ₹40,000 | 4 × 24-port PoE+ ₹1,10,000 + fibre ₹1,00,000 |
| Connectivity | Dual-WAN + 4G ₹15,000 | ₹20,000 | ₹20,000 |
| UPS | 3 kVA online ₹40,000 | 5 kVA ₹70,000 | 6 kVA ₹90,000 |
| PA/siren, integration with WMS/door sensors | ₹10,000 | ₹30,000 | ₹40,000 |
| Install, mounting poles, commissioning | ₹30,000 | ₹1,00,000 | ₹3,00,000 |
| **Total (approx.)** | **₹2,80,000** | **₹7,94,000–9,44,000** | **₹15,0–16,0 lakh** |

**Commercial recommendation.**
- Sell Tier 1 "reuse" as the default, either as hardware-as-a-service (box included in the subscription, with a 12–24 month lock-in) or for an upfront ₹25–60k.
- Push the **counter camera upgrade** (Tier 2) as a paid add-on, because it is what makes the jewellery-specific detection work.

---

## 3. The founder company's own hardware and software

### 3.1 Compute for development and training

| Option | Cost | When |
|---|---|---|
| **Dev laptops** (32 GB RAM, RTX 4060/4070 laptop GPU) | ₹1.2–1.8 lakh each (est.) | Each engineer; runs TensorRT/ONNX tests locally |
| **Workstation RTX 5090 32 GB** | GPU MSRP ₹2.09–2.14 lakh, but **street ₹3.3–4.8 lakh**; complete workstation ₹5–6.5 lakh (est.) | Once you train most days; 32 GB VRAM also runs 7–8B VLMs |
| RTX 4090 24 GB workstation (used/remaining stock) | ₹3–4 lakh (est.) | Cheaper alternative |
| **E2E Networks** | L4 ≈ **₹50–80/h**, H100 ≈ **₹362/h** on-demand (ex-GST), spot H100 ₹120–180/h | Day-1 default: INR billing, data stays in India |
| **Yotta Shakti Cloud** | H100 ≈ **₹356/h** list | Bigger runs |
| **IndiaAI Compute Portal** (subsidised) | Average ~₹65/GPU-h, H100 cited ~₹92/h, by application | Apply as a startup; approval is not guaranteed |
| **AWS Mumbai** g6.xlarge (1×L4) | **US$0.9664/h ≈ ₹85/h**; spot ~US$0.39/h | If the production backend is on AWS |

**Rule of thumb.** Fine-tuning RF-DETR/D-FINE on 20–50k images takes about 10–40 L4-hours, or **₹1,000–3,000 per run**. Cloud is cheaper until you exceed about 150–200 GPU-hours per month. At that point a ₹5–6 lakh RTX 5090 workstation pays back in about 12 months.

**Recommendation:** buy 1 workstation in the first 6 months and burst to E2E or IndiaAI for larger runs.

### 3.2 Test lab (₹2–3 lakh, est.)

- One camera each from CP Plus, Hikvision/Prama, Dahua, Godrej and Matrix: 2 MP plus 4 MP AcuSense, 10–12 cameras, about ₹55k.
- One Hikvision and one CP Plus NVR, plus one old analogue DVR to test HD-CVI/TVI paths: about ₹25k.
- A **mock jewellery counter**: glass counter, velvet trays, imitation jewellery (about ₹30–50k), and a lighting rig. Use it to record **staged theft scenarios** (swap, palming, tray miscount) with consenting actors. This is your proprietary dataset.
- Edge devices: 2 × Pi5+Hailo, 2 × Orin Nano, 1 × Orin NX, 1 × RK3588. Shelf about ₹3 lakh in total, could be phased.
- Managed PoE switch, a 4G router, a "bad Indian ISP" simulator (Linux `tc netem`), and a UPS.

### 3.3 Data, labelling, MLOps

| Need | Tool | Licence / price |
|---|---|---|
| Labelling | **CVAT** (self-host) | MIT, free; CVAT.ai cloud paid per seat |
| | **Label Studio** Community | Apache-2.0, free; Enterprise paid |
| | **Roboflow** | Free public tier; **Core about US$39–79/month** (pricing changed in 2026; confirm). Self-hosted inference reported free from Sep 2026. Includes Ultralytics commercial licence *only when deployed via Roboflow* |
| Dataset curation / error analysis | FiftyOne (Apache-2.0) | Free |
| Versioning | DVC + S3/E2E object storage | Free + storage |
| Experiment tracking | MLflow (Apache-2.0) / W&B | Free / paid |
| Export & optimisation | ONNX → TensorRT (Jetson/dGPU), Hailo Dataflow Compiler (HEF), OpenVINO, RKNN | Free (vendor licences) |
| Active learning loop | Edge uploads low-confidence and false-positive clips (with consent) → labelling queue | Custom |
| Synthetic data | NVIDIA Isaac Sim/Omniverse Replicator or Cosmos for rare events | Free tiers |

### 3.4 Fleet management, remote access, monitoring

| Tool | Price | Fit |
|---|---|---|
| **balenaCloud** | **US$2/device/month** (Pilot/Production), US$3 Prototype; includes 30–110 devices by plan | Fastest start; containers on Jetson/Pi; delta OTA |
| **Mender** | Open-source server (Apache-2.0) or hosted | Robust A/B OS updates; good for Yocto/Jetson |
| **AWS IoT Greengrass v2** | Low per-device fees + IoT Core messaging (est. US$0.1–0.3/device/month) | If you are AWS-centric |
| NVIDIA Fleet Command | Enterprise pricing | Overkill early |
| Remote access | **Tailscale / Headscale / NetBird / plain WireGuard** | Outbound-only tunnels, no port forwarding |
| Monitoring | Prometheus + Grafana + Loki, node-exporter, jetson-stats; Sentry; Uptime Kuma; PagerDuty/Opsgenie | Camera offline, FPS drop, disk, temperature, model drift |

---

## 4. Software stack

### 4.1 Video and inference frameworks

| Component | Use | Licence |
|---|---|---|
| **NVIDIA DeepStream SDK** (GStreamer-based) | Multi-stream decode → batch → TensorRT inference → NvDCF tracker → message broker; best throughput on Jetson/dGPU | NVIDIA proprietary, free to use and deploy |
| **NVIDIA Metropolis** (incl. TAO pretrained models, e.g., PeopleNet) | Pretrained people/vehicle models, fine-tuning | NVIDIA model licences (commercial use allowed under terms; check each model card) |
| **NVIDIA VSS Blueprint** (Video Search & Summarization, v3.x in 2026) | VLM + LLM + RAG over video, CV microservices, warehouse blueprint | NVIDIA licences; needs A100/H100/RTX 6000 Pro/DGX Spark-class GPUs. Use it as a cloud-side reference, not per site |
| **Savant** | Python framework on top of DeepStream, simpler pipeline config | Apache-2.0 |
| **Frigate NVR** | Open-source NVR with object detection; supports Hailo-8/8L, Coral, OpenVINO, TensorRT | MIT (trademark separate). Good prototype/PoC base, **not** a multi-tenant product |
| **GStreamer** | Media pipelines | LGPL |
| **OpenCV** | Image processing | Apache-2.0 |
| **ONNX Runtime** | Portable inference (CPU, CUDA, TensorRT, OpenVINO EPs) | MIT |
| **TensorRT** | Optimised NVIDIA inference | NVIDIA proprietary, free |
| **Hailo SDK** (HailoRT, TAPPAS, Dataflow Compiler) | Hailo inference | HailoRT MIT-style; DFC under Hailo licence (free via developer zone) |
| **go2rtc / MediaMTX** | RTSP re-streaming, WebRTC live view | MIT |

### 4.2 Model licence table (critical)

| Model family | Code licence | Pretrained weights | Commercial use? |
|---|---|---|---|
| **Ultralytics YOLOv5/v8/11/YOLO26** (detect/pose/seg) | **AGPL-3.0** | AGPL-3.0, and Ultralytics states that models *trained* with it are AGPL | **Only with an Ultralytics Enterprise licence** (quote-based) or via Roboflow deployment. Otherwise you must open-source the whole networked product |
| YOLOv7, YOLOv9 | GPL-3.0 | GPL-3.0 | Copyleft risk; avoid |
| YOLOv10 | AGPL-3.0 | AGPL-3.0 | Avoid |
| **RF-DETR** (Roboflow) | Apache-2.0 | **N/S/M/L: Apache-2.0**; Atto/Femto/Pico/XL/2XL under Roboflow PML 1.0 | **Yes** (Apache sizes) — top pick |
| **D-FINE** | Apache-2.0 | Apache-2.0 | Yes (verify repo) |
| **DEIM / DEIMv2** | Apache-2.0 | Apache-2.0 | Yes (verify repo) |
| **RT-DETR / RT-DETRv2** (Baidu, lyuwenyu repo) | Apache-2.0 | Apache-2.0 | Yes (do *not* use the Ultralytics RT-DETR port, which is AGPL) |
| **YOLOX** (Megvii) | Apache-2.0 | Apache-2.0 | Yes; mature, good Hailo/TensorRT support |
| PP-YOLOE (PaddleDetection) | Apache-2.0 | Apache-2.0 | Yes |
| **YOLO-NAS** (Deci → NVIDIA) | Apache-2.0 code | **Non-commercial without Deci/NVIDIA consent** | **No** for pretrained weights |
| NVIDIA TAO PeopleNet etc. | NVIDIA | NVIDIA model EULA | Generally yes on NVIDIA hardware; read terms |
| **ByteTrack** | MIT | n/a | Yes |
| **BoT-SORT**, OC-SORT, Deep OC-SORT | MIT | ReID weights vary | Yes (check ReID weights) |
| NvDCF / NvSORT (DeepStream) | NVIDIA | n/a | Yes on NVIDIA |
| **RTMPose / RTMO (MMPose)** | Apache-2.0 | Apache-2.0 (dataset terms apply) | Yes — pose for hands/wrists |
| MediaPipe Hands | Apache-2.0 | Apache-2.0 | Yes; light enough for edge |
| **InsightFace** (ArcFace, buffalo_l, antelopev2) | MIT (python lib) | **Non-commercial research only**; commercial licence via recognition-oss-pack@insightface.ai | **No** without a paid licence |
| OpenCV Zoo **YuNet + SFace** | Apache-2.0/MIT | Apache-2.0 | Yes — commercial-friendly face detection/recognition baseline |
| **Qwen3-VL** (2B/4B/8B/32B dense, 30B-A3B, 235B-A22B) | Apache-2.0 | Apache-2.0 (verify per card) | Yes — self-hostable VLM |
| Qwen2.5-VL | 7B Apache-2.0; 3B Qwen Research licence; 72B Qwen licence | mixed | 7B yes; check others |
| Florence-2 (Microsoft) | MIT | MIT | Yes (captioning/grounding) |
| Gemini / GPT-4o-class / Claude vision | API ToS | n/a | Yes, pay-per-token; data leaves the country. Pick in-region endpoints where available |

**Practical stack for the MVP:**
- **RF-DETR-S/M or D-FINE-S** fine-tuned on your data.
- **YOLOX-S** as the fallback for Hailo.
- **ByteTrack**, and **RTMPose-t** for hands.
- **No face recognition by default.**
- **Qwen3-VL-8B** (self-hosted on L4) or **Gemini Flash** for event verification and captions.

### 4.3 VLMs on video: cost

- **Gemini Flash-class pricing:** video is metered at **258 tokens per frame** (1 fps = 258 tokens/s). At about US$0.30 per million input tokens, verifying one event with 8 keyframes plus prompt (~2,500 tokens) costs about **US$0.00075 ≈ ₹0.07**.
- At **30 events per camera per day** that is about ₹60 per camera per month. With pre-filtering and 10 events per camera per day it is about **₹20 per camera per month**.
- **Continuous** VLM watching at 1 fps for 12 h/day is about 11 M tokens/day, roughly **US$100 ≈ ₹8,800 per camera per month**. **Never do continuous VLM watching.** VLMs are only for verification, search captions and summaries.
- **Self-hosted alternative:** Qwen3-VL-8B (INT4/FP8) on 1 × L4 (₹50–85/h) handles roughly 3–8 event-verifications per second (est.), enough for several thousand cameras. It is cheaper at scale and keeps data in India.

### 4.4 Open-source VMS options

- **Frigate** (MIT): best open detector-NVR.
- **ZoneMinder** (GPL-2.0).
- **Shinobi** (custom/commercial licence, check before use).
- **Viseron** (MIT).
- **Agent DVR** (freemium, proprietary).
- **go2rtc/MediaMTX** for restreaming.

**Recommendation:** do not build your own NVR. Keep the customer's existing NVR as the system of record, and store only event clips yourself.

---

## 5. Reference architecture

### 5.1 Startup MVP (1–30 sites)

```mermaid
flowchart TB
  subgraph Site
    CAM[Cameras] --> EB[Edge box: Docker\nGStreamer/DeepStream or Hailo pipeline\nRF-DETR + ByteTrack + RTMPose\nRules engine (YAML)\nRing buffer 60s + local SQLite queue]
    EB --> RL[Relay siren]
  end
  EB -- WireGuard/Tailscale + MQTT over TLS --> API
  subgraph Cloud[AWS Mumbai or E2E, single region]
    API[FastAPI/Go API + EMQX/Mosquitto] --> PG[(Postgres + TimescaleDB)]
    API --> S3[(S3 / object store: clips, thumbs, 30-day TTL)]
    API --> Q[Redis queue]
    Q --> VLM[VLM verifier: Gemini Flash API or Qwen3-VL on 1x L4 spot]
    Q --> NOTIF[Notifier: WhatsApp BSP, FCM, SMS/IVR]
    API --> WEB[Next.js dashboard + React Native app]
  end
  BAL[balenaCloud OTA] --> EB
  MON[Grafana Cloud / Prometheus] --- EB
```

- **Cloud bill at 30 sites (~600 cameras):** 2 small VMs, managed Postgres, S3 and a spot L4 for a few hours per day come to about ₹40–70k/month (est.), plus balena about ₹1 lakh/year. That is roughly **₹70–120 per camera per month** at this stage, because the fixed costs are spread over few cameras.
- **Engineering:** 3–4 engineers (CV/ML, edge/video, backend, app), with a working pilot in 4–6 months.

### 5.2 At scale (1,000 sites ≈ 20,000–25,000 cameras)

```
Edge (1,000–1,300 boxes) ──mTLS/MQTT──▶ EMQX cluster (3 nodes) ──▶ Kafka/Redpanda
                                                         │
     ┌───────────────────────────────────────────────────┼──────────────────────────┐
     ▼                       ▼                            ▼                          ▼
Event service (K8s/EKS)   VLM pool (4–8× L4,          Clip service → S3 (IA tier,   Analytics: ClickHouse
 dedupe, scoring, rules    Triton/vLLM, Qwen3-VL;      per-tenant KMS keys,          (footfall, heatmaps,
 v2, tenant config         Gemini fallback)            TTL lifecycle)                 shrinkage reports)
     │                                                                                 │
     ▼                                                                                 ▼
Notification svc (WhatsApp BSP, push, SMS, IVR)      Search: pgvector/OpenSearch on VLM captions+CLIP
Fleet: Mender/balena + device registry + canary OTA  Observability: Prometheus/Thanos, Loki, Grafana, PagerDuty
Data flywheel: hard-example mining → CVAT → train on E2E/IndiaAI → eval gates → staged rollout (1%→10%→100%)
```

**Cloud cost per camera per month at scale (est., 22,000 cameras, ~20 events/camera/day)**

| Item | ₹/camera/month |
|---|---|
| Ingest + API + DB + Kafka + K8s (reserved instances) | 8–12 |
| Clip storage (2–3 GB/camera/month, 30-day TTL, S3 Mumbai ~US$0.025/GB) + egress for viewing | 5–8 |
| VLM verification (self-hosted L4 pool + Gemini fallback) | 15–30 |
| Notifications (WhatsApp ~₹0.12/msg, ~300 msgs/site/month spread over 22 cams) + SMS/IVR | 10–15 |
| Fleet mgmt (balena US$2/device ÷ ~22 cams) + monitoring | 8–10 |
| **Cloud subtotal** | **~₹45–75** |

### 5.3 Unit economics per camera per month (est.)

| Cost line | Lease model (box included) | Customer-bought box |
|---|---|---|
| Edge hardware amortisation (₹1.0 lakh box + UPS share ÷ 24 cams ÷ 36 months) | 115 | 0 |
| Cloud (from 5.2, midpoint) | 60 | 60 |
| Connectivity share (4G backup SIM) | 15 | 15 |
| Field support, truck rolls, RMA reserve (~5%/yr of HW plus visits) | 60 | 45 |
| Customer success / monitoring desk (allocated) | 35 | 35 |
| Third-party licences (e.g., commercial model licence if any) | 0–20 | 0–20 |
| **COGS** | **~₹285–305** | **~₹155–175** |

| Price/camera/month | Gross margin (lease) | Gross margin (customer-owned HW) |
|---|---|---|
| **₹500** | **~40–43%** | ~65–69% |
| **₹1,000** | **~70–72%** | ~83–85% |
| **₹2,000** | **~85–86%** | ~91–92% |

**Notes on the margin math.**
- At ₹500, use the customer-owned or upfront-paid box model, or a 24-month lock-in with an installation fee of ₹10–25k. Otherwise early churn wipes out the hardware payback.
- Cloud-only inference (§1.2) costs ₹1,500–2,000+ per camera per month in COGS and is **negative margin below ₹2,000**.
- Pricing per **counter camera** at ₹1,000–2,000, with general cameras at ₹200–300, matches value to cost better than a flat per-camera price.

---

## 6. Security of the system itself

**Threat reality.** Indian CCTV estates are full of default credentials (`admin/admin`, `admin/12345`), exposed web/RTSP ports via UPnP or port-forwarding, and unpatched firmware with known RCEs (for example Hikvision CVE-2021-36260 command injection). Your edge box sits on that network and holds credentials to every camera, so it becomes a high-value target.

**Controls to build in**

1. **Onboarding hardening script.**
   - Scan for default and weak passwords and rotate them, with the customer's permission.
   - Disable UPnP, P2P cloud (Hik-Connect/EZVIZ, CP Plus gCMOB) where the customer agrees, and Telnet/SSH on cameras.
   - Check firmware versions against a CVE list.
   - Produce a "security health" report. This is also a sales hook.
2. **Network segmentation.**
   - Put cameras on their own VLAN with no internet access.
   - The edge box is dual-homed (camera VLAN plus WAN) or uses a firewall rule.
   - No inbound ports, ever.
3. **Outbound-only connectivity.** Use WireGuard (Tailscale/Headscale/NetBird) for support access and MQTT over TLS 1.3 with **per-device mTLS certificates** for data. Rotate the certificates, and make revocation possible from the fleet console.
4. **Device hardening.**
   - Jetson secure boot/fuse signing, or at least locked bootloaders.
   - LUKS full-disk encryption with a TPM/keystore-backed key.
   - Read-only rootfs (balenaOS/Mender A/B).
   - Signed container images (cosign) and SBOMs.
   - Turn off the debug UART/HDMI console in production.
5. **Secrets.** Store camera RTSP and ONVIF credentials encrypted on the device (sealed with a device key). Never keep them in plaintext config or the cloud DB, and use per-tenant KMS keys.
6. **Cloud side.**
   - Tenant isolation (row-level security in Postgres) and S3 SSE-KMS per tenant.
   - Signed short-lived clip URLs.
   - MFA for dashboard users and role-based access (owner / manager / guard).
   - **Immutable audit log** of who viewed or exported which clip.
   - WAF, rate limiting and VAPT before launch, then annually. Use CERT-In empanelled auditors for enterprise customers. Report incidents to CERT-In within **6 hours** under the 2022 directions.
7. **Supply chain.** Some enterprise and government-adjacent customers ask for non-Chinese hardware or STQC/ER-compliant cameras. Offer Matrix, Godrej or Axis options, and document camera-to-cloud data flows.

---

## 7. DPDP Act 2023 and DPDP Rules 2025: compliance by design

**Timeline:**
- The Rules were notified on **13/14 Nov 2025**.
- Consent Manager provisions apply after about 12 months (~Nov 2026).
- **Core obligations (notice, security safeguards, breach intimation, retention, Data Principal rights) apply from ~13 May 2027.**
- Penalties go up to **₹250 crore** for security-safeguard failures.

**Roles.** The **jewellery shop or warehouse is the Data Fiduciary**. Your company is a **Data Processor** acting under a written contract (DPA). If you reuse customer footage to train your own models, you risk becoming a fiduciary for that purpose. Get explicit contractual rights, and anonymise where possible.

**Design choices**

| Area | Design |
|---|---|
| Lawful basis | CCTV for security and theft prevention. Shops typically rely on notice plus "legitimate uses"/consent by entering. **Get legal confirmation of the basis per use-case**; employee monitoring may rely on employment-related legitimate uses |
| **Notice signage** | Bilingual (English + local language) at entrances: "AI-enabled CCTV in operation for security & theft prevention; footage retained X days; contact: [grievance officer]; QR to full notice." Provide sign templates in the onboarding kit |
| Purpose limitation | Configurable per tenant. No marketing use of customer video without separate consent |
| **Retention** | Default: continuous video on the customer's NVR **30 days** (common police/insurer expectation; confirm state rules). Event clips in the cloud **30–90 days**, auto-deleted by S3 lifecycle. Metadata (counts, heatmaps) kept aggregated or anonymous. "Legal hold" flag for incidents under investigation |
| **Face data** | **OFF by default.** Treat face templates as high-risk biometric data. If enabled (e.g., staff attendance, VIP recognition), use explicit opt-in consent, store embeddings only (not face crops), encrypt them, hold them on the edge where possible, and allow deletion within days. Avoid "shoplifter blacklists" shared across shops: these carry high defamation and DPDP risk and should be lawyer-reviewed |
| Data minimisation | Edge processing; only events go to the cloud. Optional face/body blurring in exported clips and dashboards for non-incident views |
| Security safeguards | Section 6 controls: encryption at rest and in transit, access control, audit logs, **logs retained ≥1 year** as the Rules require |
| Breach handling | Runbook to notify the fiduciary (customer) promptly so they can inform the Data Protection Board and affected people. The Rules expect detailed reporting within **72 hours** |
| Data Principal rights | Tooling for customers to find, export and delete clips of a person on request (time and camera search) |
| Data residency | Keep all data in India (AWS Mumbai/Hyderabad, E2E, Yotta). Not strictly required, but a strong selling point. If you use foreign VLM APIs, disclose it, and offer an "India-only" mode with self-hosted Qwen3-VL |
| Children | Jewellery shops see families. Avoid profiling or analytics on identifiable individuals; footfall counts stay aggregated |

---

## 8. Recommendations (what to do in the next 90 days)

1. **Lock the model licence position now.**
   - Standardise on RF-DETR (Apache sizes), D-FINE/DEIM, YOLOX, ByteTrack and RTMPose.
   - Ban Ultralytics and InsightFace weights from the production repo with a CI licence check.
   - If you prototype with Ultralytics, budget for an Enterprise licence quote.
2. **Two edge SKUs.**
   - "Lite": Pi 5 + AI HAT+ 26 TOPS, about ₹25k, for 4–8 cameras.
   - "Pro": Orin NX 16 GB, about ₹1.1 lakh, for 16–32 cameras.
   - One codebase: GStreamer + ONNX/TensorRT/HailoRT back-ends.
   - Add an x86+RTX "Max" SKU for warehouses.
3. **Build the counter-camera kit.** Specify one tested 4 MP top-down camera and a mounting bracket per counter. Jewellery accuracy depends on this more than on the model.
4. **Build the lab and the staged-theft dataset** (₹2–3 lakh). This is your moat.
5. **Hybrid cloud on AWS Mumbai or E2E,** with VLM verification (Gemini Flash to start, then Qwen3-VL self-hosted past ~200 sites).
6. **Fleet:** balenaCloud for the first 100 devices, then evaluate Mender. Tailscale for support access.
7. **Pricing:** use the customer-owned box plus ₹500–800 per camera per month for SMB, or HaaS at ₹1,000–2,000 per counter camera. Target 70%+ gross margin.
8. **DPDP pack:** a DPA template, signage, retention defaults, face recognition off by default, and an audit log. Ready before the first paid pilot, well ahead of May 2027.

---

## Sources

- Jetson Orin Nano Super India prices: [Robu.in](https://robu.in/product/nvidia-jetson-orin-nano-super-developer-kit), [Thinkrobotics](https://thinkrobotics.com/products/nvidia%C2%AE-jetson-orin%E2%84%A2-nano-developer-kit), [Variety Infotech](https://varietyinfotech.com/product/nvidia-jetson-orin-nano-super-developer-kit/), [IndiaMART](https://m.indiamart.com/proddetail/nvidia-jetson-orin-nano-super-ipc-2200-on-computers-2855704346562.html), [SparkFun US$249](https://www.sparkfun.com:443/products/22098)
- Jetson Orin NX 16 GB: [PCKumar](https://pckumar.in/datacenters/product/nvidia-jetson-orin-nx-16gb-lpddr5-india/), [Robocraze reComputer J4012](https://robocraze.com/products/recomputer-j4012-edge-ai-device-with-nvidia-jetson-orin%E2%84%A2-nx-16gb-module), [Thinkrobotics review](https://thinkrobotics.com/blogs/product-reviews-buying-guides/nvidia-jetson-orin-nx-module-review-specs-use-cases-price-and-how-it-compares)
- Jetson AGX Orin 64 GB: [NVIDIA forum – buying in India](https://forums.developer.nvidia.com/t/nvidia-jetson-agx-orin-64gb-developer-kit-where-to-buy-in-india/378390), [Tanotis](https://tanotis.com/products/sparkfun-nvidia-jetson-agx-orin-64gb-developer-kit), [CheapestInIndia tracker](https://www.cheapestinindia.com/price-history/nvidia-jetson-agx-orin-64gb-developer-kit-smallest-and-most-powerful-ai-edge-computer--66843ac581e145da10bd47aa)
- Raspberry Pi AI HAT+: [Robocraze](https://robocraze.com/products/official-raspberry-pi-ai-hat-26-tops), [Atomlab India](https://atomlabindia.com/product/official-raspberry-pi-ai-hat-26-tops), [Raspberry Pi](https://www.raspberrypi.com/products/ai-hat/), [Tom's Hardware](https://tomshardware.com/raspberry-pi/raspberry-pi-release-higher-performance-ai-hat-13-and-26-tops-variants)
- Hailo-8 M.2: [Hubtronics](https://hubtronics.in/hailo-8-m.2-ai-accelerator-module?tag=Hailo), [Mouser India](https://www.mouser.in/en/c/embedded-solutions/accelerator-cards/?m=Hailo)
- Orange Pi 5 Plus RK3588: [IndiaMART](https://m.indiamart.com/proddetail/orange-pi-5-plus-single-board-computer-2855512731097.html), [Cart2India](https://www.cart2india.com/single-board-computers/orange-pi-5-plus-16gb-lpddr44x-rockchip-rk3588-8core-64bit-single-board-computer-with-emmc-socket-development-board-run-orange-piubuntudebianandroid-12-os-pi-5-plus-16gtypec-power-supply/00000000004399316414)
- CP Plus cameras: [IndiaMART](https://m.indiamart.com/proddetail/cp-plus-2mp-network-ip-ir-dome-camera-with-built-in-mic-cp-unc-da21l3c-q-2857080664630.html), [Moglix](https://www.moglix.com/cp-plus-2-mp-full-hd-ir-dome-camera-cp-unc-da21pl3-0360/mp/msnq94pgr17nk0), [FG Techstore](https://fgtechstore.com/?p=77935)
- Hikvision AcuSense: [Moglix](https://www.moglix.com/hikvision-4mp-acusense-smart-hybrid-light-fixed-bullet-network-camera-ds-2cd2043g2-li/mp/msnz5262xz4w9x), [Bestomart](https://bestomart.com/products/hikvision-pro-series-acusense-fixed-dome-network-camera-4mp-ds-2cd2143g2-iu-1000095130), [Bajaj Finserv guide](https://www.bajajfinserv.in/best-hikvision-camera-in-india)
- Hikvision 32-ch NVR: [Bestomart](https://www.bestomart.com/products/hikvision-k4-series-nvr-32-channel-ds-7732ni-k4-1000114489), [GeM](https://org.gem.gov.in/cart/cart_global/directBuy/1065832), [Tanotis](https://www.tanotis.com/products/hikvision-m-series-ds-7732ni-m4-24p-32-channel-8k-nvr-no-hdd), [IndustryBuying](https://www.industrybuying.com/digital-video-recorder-hikvision-SEC.DIG.624266661/?True)
- WD Purple: [Moglix](https://www.moglix.com/western-digital-wd40purz-4tb-purple-surveillance-hard-disk-drive/mp/msn39yrzm8y25q), [Micro Center India](https://microcenterindia.com/products/western-digital-purple-4tb-5400rpm-surveillance-internal-hard-drive), [MDComputers](https://mdcomputers.in/product/wd-purple-4tb-hard-drive-wd44purz)
- 4G routers: [Reliance Digital MR200](https://www.reliancedigital.in/product/tp-link-archer-mr200-v5-ac750-wireless-dual-band-4g-lte-router-black-kuzsme), [Reliance Digital MR100](https://reliancedigital.in/product/tp-link-tl-mr100-v120-300-mbps-wireless-n-4g-lte-router-black-kuzsm8), [MySmartPrice](https://www.mysmartprice.com/computer/tp-link-archer-mr200-wireless-dual-band-4g-lte-router-msf416752)
- RTX 5090 India: [GPUPrix](https://gpuprix.com/india/gpus/geforce-rtx-5090), [GetPC](https://getpc.co.in/parts/nvidia-rtx-5090), [Digit](https://www.digit.in/?p=711129), [Gaurav Tiwari guide](https://gauravtiwari.org/best-graphics-cards-for-gaming-in-india/)
- Cloud GPUs: [E2E H100](https://www.e2enetworks.com/gpus/nvidia-h100.md), [E2E pricing](https://www.e2enetworks.com/pricing.md), [E2E GPU rental](https://e2enetworks.com/cloud-terms/gpu/gpu-rental-india), [dev.to India GPU pricing 2026](https://dev.to/mr_manushukla/gpu-cloud-pricing-in-india-2026-h100-h200-and-b200-rates-compared-bo7), [HF blog H100 India](https://huggingface.co/blog/daya-shankar/nvidia-h100-price-india), [IndiaAI Ready Reckoner](https://compute.indiaai.gov.in/files/Ready-Reckoner.pdf), [GetDeploying Yotta](https://getdeploying.com/yotta-shakti-cloud), [DoiT g6.xlarge ap-south-1](https://www.doit.com/compute/spot/ap-south-1/g6.xlarge), [aws-pricing.com g6.xlarge](https://aws-pricing.com/g6.xlarge.html)
- Ultralytics licensing: [Ultralytics License](https://www.ultralytics.com/license), [Request licence](https://www.ultralytics.com/request-license), [Roboflow as Ultralytics licensor](https://roboflow.com/ultralytics)
- RF-DETR / D-FINE / YOLO-NAS: [RF-DETR licensing](https://roboflow.com/model-licenses/rf-detr), [RF-DETR Apache blog](https://blog.roboflow.com/rf-detr-is-free-to-use-commercially/), [D-FINE vs YOLO-NAS](https://playground.roboflow.com/models/compare/d-fine-vs-yolo-nas), [YOLO-NAS licence](https://roboflow.com/model-licenses/yolo-nas), [NVIDIA forum YOLO-NAS licence](https://forums.developer.nvidia.com/t/licensing-and-usage-terms-for-yolo-nas-model/326342)
- InsightFace: [InsightFace README](https://raw.githubusercontent.com/deepinsight/insightface/HEAD/README.md), [Model zoo README](https://github.com/deepinsight/insightface/blob/e68b8b076fb11e9f75c87244d234385f0f318181/model_zoo/README.md), [Hailo community – alternatives](https://community.hailo.ai/t/face-recognition-without-using-insightface-models/2504)
- Qwen3-VL: [Technical report arXiv 2511.21631](https://arxiv.org/abs/2511.21631v1), [Simon Willison](https://simonwillison.net/2025/Sep/23/qwen3-vl/), [Roboflow playground Qwen3-VL-8B](https://playground.roboflow.com/models/qwen/qwen3-vl-8b-instruct)
- Gemini video tokens/pricing: [Vertex AI pricing](https://cloud.google.com/vertex-ai/generative-ai/pricing), [Gemini 2.5 Flash docs](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/models/gemini/2-5-flash), [Google AI forum](https://discuss.ai.google.dev/t/gemini-live-2-5-token-counting-what-is-the-expected-cost-of-long-running-video-session/99245)
- NVIDIA VSS / DeepStream: [VSS GTC 2026](https://forums.developer.nvidia.com/t/nvidia-vision-ai-at-nvidia-gtc-san-jose-2026-announcements/363762), [VSS release notes](https://docs.nvidia.com/vss/latest/release-notes.html), [NVIDIA blog VSS](https://blogs.nvidia.com/?p=80495), [DeepStream performance](https://docs.nvidia.com/metropolis/deepstream/dev-guide/text/DS_Performance.html)
- Frigate: [Frigate README](https://raw.githubusercontent.com/blakeblackshear/frigate/dev/README.md), [Hailo + Frigate](https://hailo.ai/blog/plug-and-play-ai-hailo-frigate-and-home-assistant-integration/), [Hailo-10H discussion](https://github.com/blakeblackshear/frigate/discussions/21667)
- Roboflow pricing: [Roboflow plans docs](https://docs.roboflow.com/billing/plans), [UsagePricing Oct 2026 change](https://www.usagepricing.com/blueprint/activity/roboflow-2026-10-04-core-price-cut-free-credits), [PricingSaaS](https://pricingsaas.com/companies/roboflow)
- balena: [balena pricing](https://balena.io/pricing), [balena billing docs](https://docs.balena.io/learn/accounts/billing/)
- WhatsApp pricing: [Meta pricing docs](https://developers.facebook.com/docs/whatsapp/pricing), [AiSensy 2026](https://m.aisensy.com/blog/whatsapp-api-new-pricing/), [TeleCRM](https://telecrm.in/blog/whatsapp-business-api-pricing/), [MyOperator](https://myoperator.com/blog/whatsapp-business-api-pricing-india-2026), [SleekFlow](https://help.sleekflow.io/en_US/pricing)
- DPDP Rules: [PIB document](https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf), [YourStory](https://yourstory.com/2025/11/digital-personal-data-protection-dpdp-rules-2025-rollout-over-18-months), [Chambers](https://chambers.com/articles/s-r-data-india-s-digital-personal-data-protection-regime-takes-effect), [Legal500](https://www.legal500.com/firms/237811-saga-legal/c-india/news-and-developments/the-privacy-timer-starts-now-analysing-the-dpdp-rules-and-its-18-month-countdown), [Storyboard18](https://www.storyboard18.com/amp/digital/breaking-govt-notifies-final-dpdp-rules-sets-staggered-rollout-with-key-obligations-for-data-fiduciaries-84201.htm)

*Not independently verified (marked est. in text): Jetson NVDEC stream counts (from NVIDIA module datasheets as recalled; docs.nvidia.com was unreachable from this research session), Dahua/Godrej/Matrix/Axis camera prices, UPS/switch prices, CVAT/Label Studio commercial tiers, Greengrass per-device cost, MeitY CCTV Essential Requirements scope, CERT-In 6-hour rule details, and all per-camera throughput and unit-economics figures. Benchmark in the lab before committing to customer SLAs.*
