# GL.iNet connector provisioning (option A, recommended)

Hardware: GL.iNet GL-MT3000 / GL-AXT1800 class (OpenWrt 23.05 based firmware 4.x).

1. Factory reset; set a unique admin password (stored in the ops vault, not in the repo).
2. Update firmware to the version pinned in the ops inventory; disable cloud management
   (GoodCloud), UPnP, remote SSH/Web from WAN.
3. `VPN > WireGuard Client > Add manually`: paste `site-wg0.conf` produced by
   `infra/office/scripts/new-site.sh`. Enable "Auto start", disable "Allow access to local
   network" (the nft include below decides exactly what is reachable).
4. Copy `site-firewall.sh` to `/etc/firewall.watchman`, add to `/etc/config/firewall`:
   ```
   config include 'watchman'
       option type 'script'
       option path '/etc/firewall.watchman'
       option fw4_compatible '1'
   ```
   `fw4 reload`. Only the listed DVR/NVR IPs and RTSP/ONVIF/vendor ports are reachable from
   the office; everything else from the tunnel is dropped.
5. LAN side: plug into the shop switch; give the connector a DHCP reservation on the shop
   router. The connector only ever dials OUT (works behind CGNAT/4G).
6. Verify from the office: `ping 10.199.x.y`, `ffprobe rtsp://...@10.200.a.b:554/...`.
7. Delete the generated private key from the provisioning laptop; keep `site.json` in the ops
   inventory. Record the handover in the onboarding checklist (docs/runbooks/customer-onboarding.md).

Rotation / revocation: remove the `[Peer]` on the hub (instant revocation), run new-site.sh
with the same site number after deleting the old directory, re-provision.
