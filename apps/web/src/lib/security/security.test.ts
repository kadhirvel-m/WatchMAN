import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp';
import { staticSecurityHeaders } from './headers';
import { isSafePath, isSameOrigin } from '@/lib/server/bff';
import { createLimiter } from '@/lib/server/rate-limit';
import { redact } from '@/lib/server/log';
import { routeLabel } from '@/lib/server/metrics';
import { toCsv } from '@/lib/csv';
import { parseMockSession, serializeMockSession } from '@/lib/cookies';
import { negotiateLocale } from '@/i18n/config';
import { isPublicPath } from '@/proxy';

describe('Content-Security-Policy', () => {
  it('is nonce-based, strict-dynamic and forbids framing/objects in production', () => {
    const csp = buildCsp({ nonce: 'abc', isDev: false, supabaseUrl: 'https://p.supabase.co', upgradeInsecure: true });
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('connect-src \'self\' https://p.supabase.co wss://p.supabase.co');
    expect(csp).toContain('upgrade-insecure-requests');
  });
  it('allows eval only in development', () => {
    expect(buildCsp({ nonce: 'n', isDev: true })).toContain("'unsafe-eval'");
  });
  it('ignores malformed Supabase URLs', () => {
    expect(buildCsp({ nonce: 'n', isDev: false, supabaseUrl: 'not a url' })).toContain("connect-src 'self';");
  });
  it('allows configured media origins in media-src and connect-src, exact https origins only', () => {
    const csp = buildCsp({ nonce: 'n', isDev: false, mediaOrigins: 'https://media.example.in/hls/x.m3u8, http://insecure.example.in, https://*.cdn.example.in javascript:alert(1)' });
    expect(csp).toContain("media-src 'self' blob: https://media.example.in;");
    expect(csp).toContain("connect-src 'self' https://media.example.in;");
    expect(csp).not.toContain('insecure.example.in');
    expect(csp).not.toContain('cdn.example.in');
    expect(csp).not.toContain('javascript');
  });

  it('static headers include HSTS, nosniff, DENY framing and a locked-down Permissions-Policy', () => {
    const h = Object.fromEntries(staticSecurityHeaders().map((x) => [x.key, x.value]));
    expect(h['Strict-Transport-Security']).toMatch(/max-age=\d+/);
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Permissions-Policy']).toContain('camera=()');
  });
});

describe('BFF proxy guards', () => {
  it('CSRF: only same-origin mutations are accepted', () => {
    expect(isSameOrigin(new Request('http://app/api/v1/x', { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } }))).toBe(true);
    expect(isSameOrigin(new Request('http://app/api/v1/x', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }))).toBe(false);
    expect(isSameOrigin(new Request('http://app/api/v1/x', { method: 'POST', headers: { origin: 'https://app.watchman.in', host: 'app.watchman.in' } }))).toBe(true);
    expect(isSameOrigin(new Request('http://app/api/v1/x', { method: 'POST', headers: { origin: 'https://evil.in', host: 'app.watchman.in' } }))).toBe(false);
    expect(isSameOrigin(new Request('http://app/api/v1/x', { method: 'POST' }))).toBe(false);
  });
  it('rejects path traversal and control characters', () => {
    expect(isSafePath(['alerts', 'abc'])).toBe(true);
    expect(isSafePath(['..', 'admin'])).toBe(false);
    expect(isSafePath(['a\\b'])).toBe(false);
    expect(isSafePath(['a\u0000'])).toBe(false);
    expect(isSafePath([])).toBe(false);
  });
  it('bounds metric label cardinality', () => {
    expect(routeLabel('/alerts/00000000-0000-4000-8008-000000000001/ack')).toBe('/alerts/:id/ack');
    expect(routeLabel('/cameras/x/snapshot.jpg')).toBe('/cameras/x/:id');
  });
});

describe('P07: login brute-force limiter', () => {
  it('locks after N failures within the window and recovers after it', () => {
    const l = createLimiter(5, 60_000);
    for (let i = 0; i < 5; i++) expect(l.hit('k', 1000 + i).allowed).toBe(true);
    const blocked = l.hit('k', 2000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterS).toBeGreaterThan(0);
    expect(l.hit('k', 1000 + 61_000).allowed).toBe(true);
    l.reset('k');
    expect(l.hit('k', 2000).remaining).toBe(4);
  });
});

describe('data hygiene', () => {
  it('logs never contain secrets or full phone numbers', () => {
    const out = JSON.stringify(redact({ password: 'x', token: 'y', nested: { Authorization: 'Bearer z' }, msg: 'call +919876543210 now' }));
    expect(out).not.toContain('Bearer z');
    expect(out).not.toContain('"x"');
    expect(out).not.toContain('9876543210');
    expect(out).toContain('3210');
  });
  it('CSV export neutralises formula injection and quotes properly', () => {
    expect(toCsv([['=HYPERLINK("x")', 'a,b', '-1', 'ok']])).toBe(`"'=HYPERLINK(""x"")","a,b",'-1,ok`);
  });
  it('mock session cookie parsing is strict', () => {
    expect(parseMockSession(serializeMockSession({ uid: 'u', aal: 'aal2' }))).toEqual({ uid: 'u', aal: 'aal2' });
    expect(parseMockSession('%7B%22uid%22%3A1%7D')).toBeNull();
    expect(parseMockSession('garbage')).toBeNull();
  });
  it('locale negotiation prefers Tamil when requested', () => {
    expect(negotiateLocale('ta-IN,ta;q=0.9,en;q=0.8')).toBe('ta');
    expect(negotiateLocale('fr-FR,en;q=0.5')).toBe('en');
    expect(negotiateLocale(null)).toBe('en');
  });
  it('only auth/offline pages are public', () => {
    expect(isPublicPath('/login')).toBe(true);
    expect(isPublicPath('/auth/callback')).toBe(true);
    expect(isPublicPath('/loginx')).toBe(false);
    expect(isPublicPath('/dashboard')).toBe(false);
    expect(isPublicPath('/mfa')).toBe(false);
    expect(isPublicPath('/mfa/setup')).toBe(false);
    expect(isPublicPath('/invite/abc')).toBe(true);
    expect(isPublicPath('/verify')).toBe(true);
    expect(isPublicPath('/share/tok')).toBe(true);
    expect(isPublicPath('/sharex')).toBe(false);
    expect(isPublicPath('/proofs')).toBe(false);
  });
});
