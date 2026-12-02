/* eslint-disable @typescript-eslint/no-require-imports */
const { parsePins, androidNetworkSecurityXml, iosPinnedDomains } = require('../plugins/certPinning');

const A = `${'A'.repeat(43)}=`;
const B = `${'B'.repeat(43)}=`;

describe('certificate pinning config', () => {
  it('parses host pin sets (pins contain "=" padding)', () => {
    expect(parsePins(`api.watchman.in=${A}|${B}`)).toEqual([{ host: 'api.watchman.in', pins: [A, B] }]);
    expect(parsePins('')).toEqual([]);
  });

  it('requires a backup pin and valid input', () => {
    expect(() => parsePins(`api.watchman.in=${A}`)).toThrow(/at least 2 pins/);
    expect(() => parsePins(`bad host=${A}|${B}`)).toThrow(/Invalid pinned host/);
    expect(() => parsePins('api.watchman.in=short|pins')).toThrow(/Invalid SPKI pin/);
  });

  it('renders Android network security config with cleartext disabled', () => {
    const xml = androidNetworkSecurityXml(parsePins(`api.watchman.in=${A}|${B}`), '2027-12-31');
    expect(xml).toContain('cleartextTrafficPermitted="false"');
    expect(xml).toContain('<domain includeSubdomains="false">api.watchman.in</domain>');
    expect(xml).toContain('expiration="2027-12-31"');
    expect(xml.match(/<pin digest="SHA-256">/g)).toHaveLength(2);
  });

  it('renders iOS NSPinnedDomains', () => {
    expect(iosPinnedDomains(parsePins(`api.watchman.in=${A}|${B}`))).toEqual({
      'api.watchman.in': { NSIncludesSubdomains: false, NSPinnedLeafIdentities: [{ 'SPKI-SHA256-BASE64': A }, { 'SPKI-SHA256-BASE64': B }] },
    });
  });
});
