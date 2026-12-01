# 13 — Open Questions (to close before or during build)

## Founder to answer
1. Exact **DVR model** in the jewellery shop (XMEye app → XiongMai-based; check the label) and number of channels.
2. Exact **Dahua NVR model** and camera count at the logistics site.
3. Names of the **jewellery billing ERP** and **logistics ERP**: do they export CSV/Excel or have an API?
4. Internet at both sites: ISP, plan speed, **upload speed**, static IP or CGNAT?
5. Office location for the GPU server: space, power (single/three-phase), which ISPs are available?
6. Counters in your shop: how many need the overhead camera?
7. Logistics gate: how many lanes, and is the gate lit at night?
8. Do you use e-way bills for every trip (would the reconciliation matter)?
9. Second director/shareholder for the Pvt Ltd (family member?).
10. Trademark: are you OK with "WatchMAN AI" if "WatchMAN" is taken?

## To verify in the lab (weeks 1–2)
- Streams per GPU at 2 / 5 / 10 fps (substream and main stream).
- XMEye DVR RTSP stability over 24 h through a WireGuard tunnel.
- Main-stream clip pull latency from DVR playback (target <10 s).
- WhatsApp end-to-end latency (target p95 ≤ 30 s).

## To verify online (research gaps)
- Current Roboflow, WhatsApp BSP and Meta India utility-template prices.
- StartupTN TANSEED and Seed Fund current amounts.
- CCTV certification enforcement date and scope.
- Competitor prices not published (Agrex.ai, TRASSIR India, Staqu).
