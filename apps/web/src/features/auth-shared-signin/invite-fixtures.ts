/**
 * Invitations of the mock world. The mock gateway serves them as GET /public/invitations/{token}
 * (src/mocks/public.ts, masked exactly like the gateway); accepting signs in as `demoEmail`
 * (src/app/(auth)/invite/[token]/actions.ts). Real invitation links carry the gateway's signed token.
 */
import type { PublicInvitation } from '@/features/auth-shared-public/public-api';

export interface MockInvite {
  token: string;
  state: 'valid' | 'expired' | 'revoked' | 'accepted';
  tenantName: string;
  vertical: 'jewellery' | 'logistics';
  tenantStatus: 'active' | 'grace' | 'suspended';
  roleKey: string;
  scopeName: string | null;
  invitedBy: string;
  /** Hours from now (negative = already expired). */
  expiresInH: number;
  /** Demo account the mock signs in as after accepting. */
  demoEmail: string;
  locale: 'en' | 'ta';
}

export const MOCK_INVITES: MockInvite[] = [
  { token: 'lj-manager-7Q2K', state: 'valid', tenantName: 'Lakshmi Jewellers', vertical: 'jewellery', tenantStatus: 'active', roleKey: 'site_manager', scopeName: 'Mylapore Branch', invitedBy: 'Lakshmi Narayanan', expiresInH: 118, demoEmail: 'manager@lakshmijewellers.in', locale: 'ta' }, // gitleaks:allow -- fake demo invite code
  { token: 'kv-owner-3TXA', state: 'valid', tenantName: 'Kaveri Logistics', vertical: 'logistics', tenantStatus: 'active', roleKey: 'tenant_owner', scopeName: null, invitedBy: 'Murali Kaveri', expiresInH: 30, demoEmail: 'owner@kaveri-logistics.in', locale: 'en' }, // gitleaks:allow -- fake demo invite code
  // Billing on hold (P11): the owner can still join to settle the bill. Demo stand-in account: Lakshmi's owner.
  { token: 'sm-owner-9PLD', state: 'valid', tenantName: 'Sri Murugan Gold House', vertical: 'jewellery', tenantStatus: 'suspended', roleKey: 'tenant_owner', scopeName: null, invitedBy: 'Ganesh SecureTech', expiresInH: 70, demoEmail: 'owner@lakshmijewellers.in', locale: 'ta' }, // gitleaks:allow -- fake demo invite code
  { token: 'expired-demo', state: 'expired', tenantName: 'Lakshmi Jewellers', vertical: 'jewellery', tenantStatus: 'active', roleKey: 'viewer', scopeName: 'T. Nagar Showroom', invitedBy: 'Senthil M', expiresInH: -26, demoEmail: 'viewer@lakshmijewellers.in', locale: 'ta' },
  { token: 'revoked-demo', state: 'revoked', tenantName: 'Kaveri Logistics', vertical: 'logistics', tenantStatus: 'active', roleKey: 'site_manager', scopeName: 'Peelamedu Hub', invitedBy: 'Murali Kaveri', expiresInH: 40, demoEmail: 'owner@kaveri-logistics.in', locale: 'en' },
];

export const findInvite = (token: string) => MOCK_INVITES.find((i) => i.token === token) ?? null;

/** Same masking as the gateway (maskBusiness): every word keeps two characters, then up to six stars. */
export const maskWords = (s: string) =>
  s
    .trim()
    .split(/\s+/)
    .map((w) => {
      const r = [...w];
      return r.length <= 2 ? '***' : r.slice(0, 2).join('') + '*'.repeat(Math.min(r.length - 2, 6));
    })
    .join(' ') || '***';

/** GET /public/invitations/{token} for a mock invitation (null = unknown token, answered 404). */
export function invitationFixture(token: string, now = Date.now()): PublicInvitation | null {
  const f = findInvite(token);
  if (!f) return null;
  return {
    state: f.state,
    tenant_name_masked: maskWords(f.tenantName),
    vertical: f.vertical,
    billing_hold: f.tenantStatus === 'suspended',
    role_key: f.roleKey,
    scope_type: f.scopeName ? 'site' : 'tenant',
    site_name_masked: f.scopeName ? maskWords(f.scopeName) : null,
    inviter_first_name: f.invitedBy.split(/\s+/)[0] || null,
    expires_at: new Date(now + f.expiresInH * 3_600_000).toISOString(),
    locale: f.locale,
  };
}
