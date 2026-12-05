/**
 * The invitation card's view model, built from GET /public/invitations/{token} (contract v1.2.2). The business
 * and site names arrive masked from the gateway; the inviter shows by first name only.
 */
import type { PublicInvitation } from '@/features/auth-shared-public/public-api';

export interface InvitePreview {
  token: string;
  state: 'valid' | 'expired' | 'revoked' | 'accepted';
  tenantName: string;
  vertical: 'jewellery' | 'logistics' | 'both' | null;
  /** The tenant is on a billing hold (read-only / paused): joining is allowed to settle the bill. */
  billingHold: boolean;
  roleKey: string;
  scopeName: string | null;
  invitedBy: string | null;
  expiresAt: string;
  locale: 'en' | 'ta' | null;
}

export function toInvitePreview(token: string, p: PublicInvitation): InvitePreview {
  return {
    token,
    state: p.state,
    tenantName: p.tenant_name_masked,
    vertical: p.vertical ?? null,
    billingHold: p.billing_hold,
    roleKey: p.role_key,
    scopeName: p.scope_type === 'site' ? (p.site_name_masked ?? null) : null,
    invitedBy: p.inviter_first_name ?? null,
    expiresAt: p.expires_at,
    locale: p.locale ?? null,
  };
}

/** Unknown, tampered or deleted links (404): shown as an invalid (expired) invitation without details. */
export function unknownInvitePreview(token: string, now = Date.now()): InvitePreview {
  return { token, state: 'expired', tenantName: 'WatchMAN', vertical: null, billingHold: false, roleKey: 'viewer', scopeName: null, invitedBy: null, expiresAt: new Date(now).toISOString(), locale: null };
}
