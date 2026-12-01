#!/usr/bin/env bash
# Generate WireGuard material for a new customer site connector (GL.iNet / OpenWrt).
#
#   new-site.sh <site-number 1..4095> <site-slug> <dvr-lan-ip>[,<nvr2-ip>...]
#
# Addressing (infra/office/README.md §WireGuard):
#   tunnel address  10.199.<hi>.<lo>/32           (hi/lo = site number)
#   routed /28      10.200.0.0/16 + 16*site        (what stream-gateway connects to; NetworkPolicy allows it)
#   the connector DNATs  <routed>.1 -> first DVR IP, .2 -> second, ...  so overlapping customer
#   LANs (everyone uses 192.168.1.0/24) never collide, and ONLY the listed DVR IPs are reachable.
#
# Output goes to $WM_SITES_DIR/<slug>/ (default ~/watchman-sites, OUTSIDE the repo, mode 700):
#   site-wg0.conf         client config for the connector  (contains the site private key)
#   site-firewall.sh      OpenWrt firewall include: DNAT + drop everything else from the tunnel
#   hub-peer.conf         [Peer] block to append on the office hub (OPNsense: VPN > WireGuard > Peers)
#   site.json             non-secret registry entry (public key, addresses) for the ops inventory
# Private keys are never printed to stdout and must be transferred to the connector over the
# provisioning USB/console, then deleted from the workstation (runbook customer-onboarding).
set -euo pipefail
umask 077

SITE="${1:?site number}"; SLUG="${2:?site slug}"; DVRS="${3:?comma-separated DVR LAN IPs}"
HUB_ENDPOINT="${WM_WG_HUB_ENDPOINT:-vpn.watchman.example.in:51820}"
HUB_PUBKEY="${WM_WG_HUB_PUBKEY:?set WM_WG_HUB_PUBKEY (office hub public key)}"
OUT_ROOT="${WM_SITES_DIR:-$HOME/watchman-sites}"
HERE="$(cd "$(dirname "$0")" && pwd)"

if ! [[ "$SITE" =~ ^[0-9]+$ ]] || (( SITE < 1 || SITE > 4095 )); then echo "site number must be 1..4095" >&2; exit 2; fi
[[ "$SLUG" =~ ^[a-z0-9][a-z0-9-]{1,40}$ ]] || { echo "slug must be lowercase [a-z0-9-]" >&2; exit 2; }
IFS=',' read -r -a DVR_IPS <<<"$DVRS"
(( ${#DVR_IPS[@]} >= 1 && ${#DVR_IPS[@]} <= 14 )) || { echo "1..14 DVR IPs per site" >&2; exit 2; }
for ip in "${DVR_IPS[@]}"; do
  [[ "$ip" =~ ^(10|172|192)\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || { echo "not a private IPv4: $ip" >&2; exit 2; }
done
case "$OUT_ROOT" in "$(cd "$HERE/../../.." && pwd)"*) echo "refusing to write keys inside the git repo" >&2; exit 2;; esac

if command -v wg >/dev/null 2>&1; then
  genkey() { wg genkey; }; pubkey() { wg pubkey; }; genpsk() { wg genpsk; }
else
  genkey() { python3 "$HERE/wgkey.py" genkey; }; pubkey() { python3 "$HERE/wgkey.py" pubkey; }; genpsk() { python3 "$HERE/wgkey.py" genpsk; }
fi

hi=$(( SITE / 256 )); lo=$(( SITE % 256 ))
TUN_IP="10.199.${hi}.${lo}"
base=$(( SITE * 16 ))
R2=$(( base / 256 )); R3=$(( base % 256 ))
ROUTED="10.200.${R2}.${R3}/28"
OUT="$OUT_ROOT/$SLUG"
[[ -e "$OUT" ]] && { echo "$OUT exists; refusing to overwrite keys (rotate with --force by deleting it first)" >&2; exit 1; }
mkdir -p "$OUT"; chmod 700 "$OUT_ROOT" "$OUT"

PRIV="$(genkey)"; PUB="$(printf '%s' "$PRIV" | pubkey)"; PSK="$(genpsk)"

cat > "$OUT/site-wg0.conf" <<CONF
# WatchMAN connector for site $SITE ($SLUG). Outbound-only: no port forwards at the shop.
[Interface]
PrivateKey = $PRIV
Address = $TUN_IP/32, ${ROUTED%/*}/28
MTU = 1380

[Peer]
PublicKey = $HUB_PUBKEY
PresharedKey = $PSK
Endpoint = $HUB_ENDPOINT
# Only the office servers VLAN may come back through the tunnel.
AllowedIPs = 10.10.10.0/24, 10.42.0.0/16
PersistentKeepalive = 25
CONF

{
  echo "# OpenWrt firewall include for site $SITE ($SLUG): /etc/firewall.watchman (fw4 'include' type script)"
  echo "# Maps $ROUTED host addresses to the listed DVR/NVR LAN IPs; nothing else on the shop LAN is reachable."
  echo "set -e"
  echo "nft add table inet watchman 2>/dev/null || true"
  echo "nft flush table inet watchman"
  echo "nft add chain inet watchman prerouting '{ type nat hook prerouting priority dstnat; }'"
  echo "nft add chain inet watchman postrouting '{ type nat hook postrouting priority srcnat; }'"
  echo "nft add chain inet watchman forward '{ type filter hook forward priority filter - 1; policy accept; }'"
  i=1
  for ip in "${DVR_IPS[@]}"; do
    echo "nft add rule inet watchman prerouting iifname wg0 ip daddr 10.200.${R2}.$(( R3 + i )) tcp dport { 80, 554, 8000-8999, 34567, 37777 } dnat ip to $ip"
    echo "nft add rule inet watchman forward iifname wg0 ip daddr $ip tcp dport { 80, 554, 8000-8999, 34567, 37777 } accept"
    i=$(( i + 1 ))
  done
  echo "nft add rule inet watchman postrouting oifname br-lan ip saddr 10.10.10.0/24 masquerade"
  echo "nft add rule inet watchman postrouting oifname br-lan ip saddr 10.42.0.0/16 masquerade"
  echo "nft add rule inet watchman forward iifname wg0 drop   # default deny from the office side"
} > "$OUT/site-firewall.sh"

cat > "$OUT/hub-peer.conf" <<CONF
# site $SITE ($SLUG) - append to the office hub wg0 (OPNsense: VPN > WireGuard > Peers)
[Peer]
PublicKey = $PUB
PresharedKey = $PSK
AllowedIPs = $TUN_IP/32, $ROUTED
CONF

cat > "$OUT/site.json" <<JSON
{"site": $SITE, "slug": "$SLUG", "public_key": "$PUB", "tunnel_ip": "$TUN_IP", "routed_subnet": "$ROUTED",
 "dvr_map": {$(i=1; sep=""; for ip in "${DVR_IPS[@]}"; do printf '%s"10.200.%s.%s": "%s"' "$sep" "$R2" "$(( R3 + i ))" "$ip"; sep=", "; i=$(( i + 1 )); done)}}
JSON

echo "site $SITE ($SLUG): tunnel $TUN_IP, routed $ROUTED -> $OUT"
echo "camera URLs for stream-gateway use the routed addresses, e.g. rtsp://...@10.200.${R2}.$(( R3 + 1 )):554/..."
