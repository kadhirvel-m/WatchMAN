import { describe, expect, it } from 'vitest';
import { encodeQr, qrPath, QrTooLongError } from './qr';
import { hashBlob, isSha256, sha256Hex } from './sha256';
import { checkPassword, clock, groupSecret, maskPhone, normaliseDigits, passwordAcceptable, passwordScore } from './utils';
import { permissionForPath, safePath } from './hooks';

const hex = (s: string) => sha256Hex(new TextEncoder().encode(s));

describe('sha256', () => {
  it('matches the FIPS test vectors', () => {
    expect(hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });
  it('hashes blobs in chunks with progress and the same result', async () => {
    const data = new Uint8Array(9 * 1024 * 1024).map((_, i) => i % 251);
    const seen: number[] = [];
    const h = await hashBlob(new Blob([data]), (p) => seen.push(p));
    expect(h).toBe(sha256Hex(data));
    expect(seen.at(-1)).toBe(1);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(isSha256(h)).toBe(true);
    expect(isSha256('XYZ')).toBe(false);
  });
  it('can be aborted between chunks', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(hashBlob(new Blob([new Uint8Array(10)]), undefined, ctrl.signal)).rejects.toThrow();
  });
});

describe('qr', () => {
  it('encodes an otpauth URI into a square matrix with finder patterns', () => {
    const m = encodeQr('otpauth://totp/WatchMAN:owner%40lakshmi.in?secret=JBSWY3DPEHPK3PXP&issuer=WatchMAN');
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    // top-left finder: dark 7x7 ring
    expect(m[0]!.slice(0, 7).every(Boolean)).toBe(true);
    expect(m[6]!.slice(0, 7).every(Boolean)).toBe(true);
    expect(qrPath(m)).toMatch(/^M/);
  });
  it('refuses data that does not fit', () => {
    expect(() => encodeQr('x'.repeat(5000))).toThrow(QrTooLongError);
  });
});

describe('utils', () => {
  it('normalises Tamil and Devanagari digits', () => {
    expect(normaliseDigits('௧௨௩ ४५६')).toBe('123456');
    expect(normaliseDigits('98400-12345')).toBe('9840012345');
  });
  it('formats clocks, masks phones and groups secrets', () => {
    expect(clock(905)).toBe('15:05');
    expect(maskPhone('3210')).toBe('+91 ••••• •3210');
    expect(maskPhone(null)).toBe('—');
    expect(groupSecret('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP');
  });
  it('enforces the password policy', () => {
    expect(passwordAcceptable(checkPassword('lakshmi123!A'))).toBe(false); // ggignore gitleaks:allow -- fake password for policy test
    expect(passwordAcceptable(checkPassword('Tq7#vRm2!pLx9zW'))).toBe(true); // ggignore gitleaks:allow -- fake password for policy test
    expect(checkPassword('Senthil#2026x', ['Senthil']).personal).toBe(false); // ggignore gitleaks:allow -- fake password for policy test
    expect(passwordScore(checkPassword('Tq7#vRm2!pLx9zW'))).toBe(4); // ggignore gitleaks:allow -- fake password for policy test
  });
  it('maps in-app paths to registry permissions and rejects external links', () => {
    expect(permissionForPath('/users')).toBeTruthy();
    expect(permissionForPath('/inbox')).toBeNull();
    expect(permissionForPath('/help/whatsapp-alerts?x=1')).toBeNull();
    expect(permissionForPath('/nowhere/at/all')).toBeUndefined();
    expect(safePath('//evil.example')).toBeNull();
    expect(safePath('https://evil.example')).toBeNull();
    expect(safePath('/alerts')).toBe('/alerts');
  });
});
