/**
 * Expo config plugin: certificate pinning + cleartext ban.
 *  - Android: res/xml/network_security_config.xml with <pin-set> per host.
 *  - iOS: NSAppTransportSecurity.NSPinnedDomains (iOS 14+).
 * Enabled only when pins are provided (WM_CERT_PINS at build time).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { AndroidConfig, withAndroidManifest, withDangerousMod, withInfoPlist } = require('expo/config-plugins');

const { androidNetworkSecurityXml, iosPinnedDomains, parsePins } = require('./certPinning');

module.exports = function withCertificatePinning(config, props = {}) {
  const entries = parsePins(props.pins || '');
  if (entries.length === 0) return config;

  config = withDangerousMod(config, [
    'android',
    async (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, 'app/src/main/res/xml');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'network_security_config.xml'), androidNetworkSecurityXml(entries, props.expiration));
      return c;
    },
  ]);
  config = withAndroidManifest(config, (c) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    app.$['android:networkSecurityConfig'] = '@xml/network_security_config';
    app.$['android:usesCleartextTraffic'] = 'false';
    return c;
  });
  config = withInfoPlist(config, (c) => {
    const ats = c.modResults.NSAppTransportSecurity || {};
    ats.NSAllowsArbitraryLoads = false;
    ats.NSPinnedDomains = { ...(ats.NSPinnedDomains || {}), ...iosPinnedDomains(entries) };
    c.modResults.NSAppTransportSecurity = ats;
    return c;
  });
  return config;
};
