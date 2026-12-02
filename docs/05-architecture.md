# 05 — System Architecture (central processing in the office)

> **Superseded in part (Dec 2026).** This is the original MVP planning document and is kept as history. The built
> platform follows [`docs/enterprise/00-blueprint.md`](enterprise/00-blueprint.md) and [`contracts/README.md`](../contracts/README.md).
> Where they differ, the blueprint wins. In particular: the backend is **not** all Python/FastAPI — it is a Rust
> stream-gateway, Python vision-worker and ai-brain, and Go gateway and notifier; the bus is **NATS JetStream** (no Redis
> Streams); storage is **Supabase** (Postgres + pgvector, Auth, Storage with RLS) rather than standalone Postgres + MinIO;
> production runs on **k3s with Argo CD** behind Cloudflare Tunnel; and the repository layout in §5 "Services (repo layout, to scaffold)" below is
> replaced by `services/`, `apps/`, `supabase/`, `infra/`, `ml/` (see the root README).

**Founder decision:** no AI box at customer sites. All processing runs on GPU servers in the WatchMAN office first, with Indian cloud as overflow later.

## 1. End-to-end flow

```mermaid
flowchart LR
  subgraph SHOP[Customer site: no AI hardware]
    CAM[Existing cameras<br/>analog or IP] --> DVR[DVR / NVR<br/>XMEye, Dahua, Hik, CP Plus]
    OVH[Optional overhead<br/>counter IP cam] --> DVR
    DVR --> LINK{Connection option}
  end
  LINK -- A: secure connector --> VPN[(WireGuard VPN)]
  LINK -- B: port forward + IP allow-list --> FW
  LINK -- C: fibre-only direct --> FW
  VPN --> FW[Office firewall<br/>dual ISP]
  subgraph OFFICE[WatchMAN office]
    FW --> ING[Stream ingest<br/>RTSP pull, substream 2–5 fps]
    ING --> DEC[GPU decode NVDEC]
    DEC --> DET[Detect + track<br/>RF-DETR / D-FINE + ByteTrack]
    DET --> RULES[Vertical rule engine<br/>jewellery / logistics packs]
    RULES --> VER[Verify stage<br/>2nd model / VLM on 4–8 frames]
    VER --> EVT[(Postgres events<br/>+ MinIO clips)]
    RULES -- on event --> CLIP[Fetch hi-res main-stream clip]
    CLIP --> EVT
    EVT --> WA[WhatsApp Business API<br/>Tamil / English template]
    EVT --> DASH[Web dashboard<br/>search, reports, settings]
    EVT --> INT[Integrations<br/>billing ERP, logistics ERP, e-way bill]
    HB[Health monitor] --> WA
  end
  WA --> OWNER[Owner / manager phone]
  OVF[Cloud overflow GPU<br/>E2E / Yotta / AWS Mumbai] -.-> ING
```

## 2. Connecting shops to the office: three options (customer chooses)

| | A. Secure connector (**recommended**) | B. Port forward DVR/NVR | C. Fibre broadband direct |
|---|---|---|---|
| What's at the shop | Small travel router (e.g. GL.iNet-class, ₹3–8k) running a WireGuard client, plugged into the shop LAN | Nothing new; ISP router forwards RTSP port | Nothing new; requires FTTH with a static/public IP or DDNS |
| Security | **Best**: DVR never exposed to the internet; outbound-only tunnel | **Weak**: XMEye-class DVRs are often hacked. Allowed only with: non-default port, strong unique password, **source IP restricted to the office static IP**, firmware update, signed risk acknowledgement | Medium: same as B but a more stable line |
| Setup time | 30 min | 15–60 min (ISP routers vary; CGNAT blocks it) | 15–60 min |
| Works behind CGNAT / 4G? | **Yes** | No | Needs public IP |
| Price | ₹0 on annual plan / ₹3,500 | ₹0 | ₹0 |

**Minimum upload check before signing (all options):** run a 10-minute speed and jitter test from the shop. Require ≥ **0.6 Mbps sustained per analysed camera** (e.g. 6 cameras → ≥ 4 Mbps upload). Monthly upload is about 1.3 TB for 6 cameras; confirm the ISP plan's fair-usage limit (many TN fibre plans are 3.3 TB).

### Stream URLs (for the ingest service)
- **XMEye / XiongMai DVR:** `rtsp://<ip>:554/user=<u>&password=<p>&channel=<n>&stream=1.sdp` (stream=1 is the substream)
- **Dahua NVR (DMSS):** `rtsp://<u>:<p>@<ip>:554/cam/realmonitor?channel=<n>&subtype=1`
- **Hikvision / Prama:** `rtsp://<u>:<p>@<ip>:554/Streaming/Channels/<n>02`
- **CP Plus:** mostly Dahua-style URLs
- Verify each model in the lab; also support ONVIF discovery.

## 3. Bandwidth strategy (the key to central processing)

1. **Always-on:** the **substream** (D1/720p, H.264/H.265, ~256–768 kbps), decoded on the GPU, analysed at 2–5 fps.
2. **On event:** pull a 10–20 s **main-stream** (high-res) clip from the DVR's playback or live main stream, then send it to the verify stage and WhatsApp.
3. **Counter and number-plate cameras:** main stream at 5–10 fps (these need detail). Budget 2–4 Mbps each.
4. **Adaptive:** if upload drops, switch to keyframe-only mode and send a "degraded" status to the dashboard.
5. **Never** upload 24×7 high-res from all cameras.

## 4. Software stack (all permissive licences)

| Layer | Choice | Licence note |
|---|---|---|
| Ingest / decode | GStreamer + NVIDIA DeepStream (or PyNvVideoCodec), FFmpeg fallback | DeepStream free to use; FFmpeg LGPL build |
| Detection | **RF-DETR** (Apache-2.0), **D-FINE / DEIM**, RT-DETR (original repo), YOLOX | ✗ **No Ultralytics YOLOv5/8/11** (AGPL, which would force the product's code open), ✗ YOLO-NAS weights (non-commercial) |
| Tracking | ByteTrack, BoT-SORT | MIT |
| Pose (staff phone-use, hand-over-tray) | RTMPose | Apache-2.0 |
| Faces (staff attendance, consented) | YuNet + SFace (OpenCV) | ✗ InsightFace weights (non-commercial) |
| Number plates | Plate detector + PaddleOCR (Apache-2.0) fine-tuned on Indian plates | |
| Optimisation | TensorRT, ONNX Runtime | |
| Verify / search | Qwen3-VL (Apache-2.0, self-hosted) or Gemini API for verifying events only | VLM is never run on continuous video |
| Backend | Python (FastAPI) services + Redis Streams / NATS + PostgreSQL + MinIO (S3-compatible) | |
| Frontend | Next.js dashboard (Tamil + English) | |
| Alerts | WhatsApp Business Platform (Meta Cloud API, or a BSP like Gupshup/Interakt/AiSensy) | Approved utility templates |
| Ops | Docker Compose → k3s; Prometheus + Grafana; Tailscale/WireGuard for admin access | |
| Labelling | CVAT (self-hosted) | |

## 5. Services (repo layout, to scaffold)

```
watchman/
  services/
    ingest/        # RTSP pull, reconnect, health, substream/main-stream switching
    inference/     # GPU batching, detector + tracker, per-camera zones
    rules/         # rule packs: jewellery/{security,counter,staff,sales}, logistics/{gate,dock,claims,safety}
    verify/        # second-stage check (classifier / VLM)
    clips/         # clip fetch, transcode, MinIO storage, retention by tier
    notify/        # WhatsApp templates (ta/en), escalation, quiet hours
    api/           # FastAPI: sites, cameras, zones, events, search, billing
    integrations/  # jewellery ERP, logistics ERP, e-way bill, Vahan
  web/             # Next.js dashboard
  infra/           # docker-compose, firewall, wireguard, monitoring
  ml/              # datasets (DVC), training, eval, export to TensorRT
  docs/
```

## 6. Reliability (founder decision: dual ISP + UPS + offline alert)
- **Office:** 2 ISPs from different providers (fibre + a second fibre/RF), online UPS sized for 30–60 min, generator or inverter for longer cuts, OPNsense firewall with failover.
- **Per-site heartbeat:** if a camera or DVR stream is lost for more than 2 min, send WhatsApp: *"⚠️ WatchMAN cannot see Camera 3 / your DVR is offline."* (This also catches tampering.)
- **If the office itself goes down:** a cloud watchdog (small VM) detects it and sends a WhatsApp to all customers plus the founder.
- **Phase 2:** hot standby on an Indian cloud GPU (E2E/Yotta) with automatic failover of the most critical sites.

## 7. Security of the system
- Per-site WireGuard keys; DVR credentials encrypted at rest (KMS / age).
- The DVR is only reachable from the office IP; no public exposure in option A.
- Change DVR default passwords, disable UPnP/P2P where the customer agrees (note: this disables the XMEye app, so offer the WatchMAN dashboard instead, or keep P2P with a new password).
- Role-based access, audit log of who viewed which clip, signed and expiring clip links on WhatsApp.
- CERT-In: report cyber incidents within 6 hours.
- Data stays in India.
