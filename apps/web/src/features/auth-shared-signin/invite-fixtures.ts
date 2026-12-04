/**
 * Invitation previews for mock mode. The real invitation link carries a Supabase token hash that is only
 * redeemed with supabase:auth.verifyOtp({ type: 'invite' }); there is no public "preview invitation"
 * operation in contracts/openapi.yaml yet, so in real mode the page shows a generic invitation card.
 */
export interface InvitePreview {
  token: string;
  state: 'valid' | 'expired' | 'revoked';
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

export const MOCK_INVITES: InvitePreview[] = [
  { token: 'lj-manager-7Q2K', state: 'valid', tenantName: 'Lakshmi Jewellers', vertical: 'jewellery', tenantStatus: 'active', roleKey: 'site_manager', scopeName: 'Mylapore Branch', invitedBy: 'Lakshmi Narayanan', expiresInH: 118, demoEmail: 'manager@lakshmijewellers.in', locale: 'ta' },
  { token: 'kv-owner-3TXA', state: 'valid', tenantName: 'Kaveri Logistics', vertical: 'logistics', tenantStatus: 'active', roleKey: 'tenant_owner', scopeName: null, invitedBy: 'Murali Kaveri', expiresInH: 30, demoEmail: 'owner@kaveri-logistics.in', locale: 'en' },
  // Billing on hold (P11): the owner can still join to settle the bill. Demo stand-in account: Lakshmi's owner.
  { token: 'sm-owner-9PLD', state: 'valid', tenantName: 'Sri Murugan Gold House', vertical: 'jewellery', tenantStatus: 'suspended', roleKey: 'tenant_owner', scopeName: null, invitedBy: 'Ganesh SecureTech', expiresInH: 70, demoEmail: 'owner@lakshmijewellers.in', locale: 'ta' },
  { token: 'expired-demo', state: 'expired', tenantName: 'Lakshmi Jewellers', vertical: 'jewellery', tenantStatus: 'active', roleKey: 'viewer', scopeName: 'T. Nagar Showroom', invitedBy: 'Senthil M', expiresInH: -26, demoEmail: 'viewer@lakshmijewellers.in', locale: 'ta' },
  { token: 'revoked-demo', state: 'revoked', tenantName: 'Kaveri Logistics', vertical: 'logistics', tenantStatus: 'active', roleKey: 'site_manager', scopeName: 'Peelamedu Hub', invitedBy: 'Murali Kaveri', expiresInH: 40, demoEmail: 'owner@kaveri-logistics.in', locale: 'en' },
];

export const findInvite = (token: string) => MOCK_INVITES.find((i) => i.token === token) ?? null;

/** The mock preview as the page renders it, with an absolute expiry; unknown tokens read as expired. */
export function invitePreviewFor(token: string): InvitePreview & { expiresAt: string } {
  const fixture = findInvite(token);
  const now = Date.now();
  if (!fixture) {
    return { token, state: 'expired', tenantName: 'WatchMAN', vertical: 'jewellery', tenantStatus: 'active', roleKey: 'viewer', scopeName: null, invitedBy: '—', expiresInH: -1, demoEmail: '', locale: 'en', expiresAt: new Date(now).toISOString() };
  }
  return { ...fixture, expiresAt: new Date(now + fixture.expiresInH * 3_600_000).toISOString() };
}
