/**
 * Pure helpers for certificate (SPKI) pinning configuration. Kept separate from
 * the config plugin so they can be unit-tested without a native project.
 *
 * Pins are SHA-256 hashes of the Subject Public Key Info, base64 encoded
 * (`openssl x509 -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`).
 * Always ship at least two pins per host (current + backup key) to avoid
 * bricking the app on certificate rotation.
 */
'use strict';

const HOST = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;
const PIN = /^[A-Za-z0-9+/]{43}=$/;

/** Parses "api.example.com=PIN1|PIN2;media.example.com=PIN3|PIN4". */
function parsePins(spec) {
  if (!spec || !spec.trim()) return [];
  return spec
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const eq = entry.indexOf('='); // pins themselves end in '=' (base64 padding)
      const h = (eq === -1 ? entry : entry.slice(0, eq)).trim().toLowerCase();
      const list = (eq === -1 ? '' : entry.slice(eq + 1)).split('|').map((p) => p.trim()).filter(Boolean);
      if (!HOST.test(h)) throw new Error(`Invalid pinned host: ${h}`);
      if (list.length < 2) throw new Error(`Host ${h} needs at least 2 pins (primary + backup)`);
      for (const p of list) if (!PIN.test(p)) throw new Error(`Invalid SPKI pin for ${h}`);
      return { host: h, pins: list };
    });
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function androidNetworkSecurityXml(entries, expiration) {
  const domains = entries
    .map(
      (e) => `  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="false">${esc(e.host)}</domain>
    <pin-set${expiration ? ` expiration="${esc(expiration)}"` : ''}>
${e.pins.map((p) => `      <pin digest="SHA-256">${esc(p)}</pin>`).join('\n')}
    </pin-set>
  </domain-config>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
${domains}
</network-security-config>
`;
}

function iosPinnedDomains(entries) {
  const out = {};
  for (const e of entries) {
    out[e.host] = {
      NSIncludesSubdomains: false,
      NSPinnedLeafIdentities: e.pins.map((p) => ({ 'SPKI-SHA256-BASE64': p })),
    };
  }
  return out;
}

module.exports = { parsePins, androidNetworkSecurityXml, iosPinnedDomains };
