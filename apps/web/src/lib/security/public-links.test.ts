/**
 * Gateway short links (/p, /l, /verify/<sha>, /privacy/<code>) land on the right pages, never shadow console
 * routes, and the public BFF only forwards the contract's public operations.
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_LINK_REDIRECTS } from './public-links';

// Same matcher Next uses for `redirects()` sources.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { pathToRegexp, compile } = require('next/dist/compiled/path-to-regexp') as {
  pathToRegexp: (p: string, keys: { name: string }[]) => RegExp;
  compile: (p: string) => (params: Record<string, string>) => string;
};

function resolve(path: string): string | null {
  for (const r of PUBLIC_LINK_REDIRECTS) {
    const keys: { name: string }[] = [];
    const m = pathToRegexp(r.source, keys).exec(path);
    if (!m) continue;
    const params = Object.fromEntries(keys.map((k, i) => [k.name, m[i + 1]!]));
    const [p, q] = r.destination.split('?');
    const out = compile(p!)(params);
    return q ? `${out}?${q.replace(/:(\w+)/g, (_s, k: string) => params[k] ?? '')}` : out;
  }
  return null;
}

describe('public short-link redirects', () => {
  const sha = 'a'.repeat(64);
  it.each([
    ['/p/AbC_d-12345678', '/proof/AbC_d-12345678'],
    ['/l/live.Tok-en_123', '/share/live.Tok-en_123'],
    [`/verify/${sha}`, `/verify?h=${sha}`],
    ['/privacy/abcdefgh234567ab', '/privacy-request/abcdefgh234567ab'],
  ])('%s -> %s', (from, to) => {
    expect(resolve(from)).toBe(to);
  });
  it.each(['/privacy', '/privacy/signage', '/privacy/new', '/privacy/0b8f2c1e-6a4d-4f7e-9d2a-3c5b7e9f1a20', '/verify', '/verify/abc', '/p/short', '/proof/x'])('leaves %s alone', (path) => {
    expect(resolve(path)).toBeNull();
  });
});

describe('public BFF allow-list', async () => {
  const { isAllowedPublic } = await import('@/lib/server/public-bff');
  it.each([
    ['GET', `/verify/${'b'.repeat(64)}`],
    ['GET', '/proof/abc_DEF-123'],
    ['POST', '/live-shares/tok_123/session'],
    ['POST', '/privacy-requests'],
    ['GET', '/signage/LJ-TNR-01'],
    ['GET', '/invitations/eyJhbGciOi.payload_part-1.sig~x'],
  ])('forwards %s %s', (m, p) => {
    expect(isAllowedPublic(m, p)).toBe(true);
  });
  it.each([
    ['POST', `/verify/${'b'.repeat(64)}`],
    ['GET', '/privacy-requests'],
    ['GET', '/signage/../../admin'],
    ['GET', '/signage/a'],
    ['GET', '/invitations/'],
    ['DELETE', '/invitations/abcdefgh'],
    ['GET', '/tenants'],
    ['GET', '/invitations/abc/../../me'],
  ])('refuses %s %s', (m, p) => {
    expect(isAllowedPublic(m, p)).toBe(false);
  });
});
