# DVR / NVR hardening checklist

XMEye/XiongMai-class DVRs are routinely compromised (default passwords, P2P cloud, UPnP, old
firmware). WatchMAN only connects to devices that pass this list. Option B (port-forward) customers
must pass **all** items and sign the risk acknowledgement. Failure modes: V02 (lockouts), P05 (pivot
into our network), evidence integrity.

## Device
- [ ] Firmware updated to the vendor's latest for the exact model (record version); no "unknown" vendor firmware
- [ ] Default `admin` password changed to a unique random password (≥ 12 chars); stored only in WatchMAN (encrypted, P08/P12)
- [ ] Separate low-privilege **viewer** user for WatchMAN where the DVR supports it (live + playback only, no config)
- [ ] Customer's own app login uses a different user than WatchMAN (so our sessions never lock their account)
- [ ] Account lockout on the DVR understood (WatchMAN stops after 3 auth failures, V02)
- [ ] Max RTSP sessions known; WatchMAN uses 1 per channel substream (+1 transient for clips) (V03)
- [ ] Telnet/SSH/FTP/unused services disabled; ONVIF on only if used (with auth)
- [ ] UPnP **off**; P2P/cloud (XMEye cloud, DMSS P2P) **off** if the customer agrees (otherwise new password + note risk)
- [ ] NTP enabled with Asia/Kolkata timezone (V07)
- [ ] HDD health OK; recording schedule unchanged (WatchMAN does not replace DVR recording)

## Network
- Option A (connector): DVR has no internet exposure at all; connector DNAT exposes only RTSP/ONVIF/SDK ports to the office
- Option B/C (port-forward):
  - [ ] External port is non-default (10000–65535), maps only to RTSP (and HTTP/ONVIF only if required)
  - [ ] **Source IP restricted to both office static IPs** on the customer router/firewall; tested from a non-office IP (must fail)
  - [ ] Router admin not exposed to WAN; router firmware updated; router password changed
  - [ ] CGNAT checked (if CGNAT → option A only)
- [ ] DVR not on the same flat network as POS/billing PCs where avoidable (customer advised)

## Verification
- [ ] `nmap -Pn -p 1-65535 <customer public IP>` from a non-office host shows nothing open (option A) or nothing reachable (option B with source restriction)
- [ ] WatchMAN stream-gateway connects, substream fps/bitrate within plan, camera status `online`

## Periodic
- Quarterly: firmware check per model (ops inventory), port scan of option B customers, credential rotation on suspicion
