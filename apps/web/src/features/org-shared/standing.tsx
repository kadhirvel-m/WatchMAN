'use client';
/**
 * Tenant standing for non-payment (failure mode P11): grace → read-only → paused. The shell does not show a
 * non-payment banner yet (BUILDER-GUIDE §5), so organisation screens render <StandingBanner> themselves and
 * gate writes through `useWriteGate`. Billing (pay an invoice) and support stay usable while frozen.
 *
 * In mock mode `?standing=grace|read_only|paused` previews a state for the founder demo (kept for the tab).
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useNow, useTranslations } from 'next-intl';
import { useQueryState } from 'nuqs';
import { isMockMode } from '@/lib/env';
import type { PermissionRequirement } from '@/lib/rbac/check';
import { useMe } from '@/components/common/me-context';
import { Banner } from '@/components/ds/banner';
import { buttonVariants } from '@/components/ds/button';
import { Time } from '@/components/common/time';
import { useSubscriptions, useTenant } from './queries';

export type Standing = 'active' | 'grace' | 'read_only' | 'paused';
export const STANDINGS: readonly Standing[] = ['active', 'grace', 'read_only', 'paused'];

export interface TenantStanding {
  standing: Standing;
  /** When grace ends (grace) or since when the account is frozen. */
  at: string | null;
  writesBlocked: boolean;
  preview: boolean;
}

const KEY = 'wm.org.standing';

function asStanding(s: string | null | undefined): Standing {
  if (s === 'grace' || s === 'past_due') return 'grace';
  if (s === 'read_only') return 'read_only';
  if (s === 'paused' || s === 'suspended') return 'paused';
  return 'active';
}

export function useTenantStanding(): TenantStanding {
  const { me, can } = useMe();
  const nowMs = useNow().getTime();
  const tenantId = me.active_tenant_id;
  // GET /tenants/{id} needs tenant:read (owners/admins). Everyone with billing:read also sees the subscription.
  const tenant = useTenant(tenantId, can('users:read') || can('billing:read'));
  const subs = useSubscriptions(can('billing:read'));
  const [param] = useQueryState('standing');
  const [stored, setStored] = useState<string | null>(null);
  useEffect(() => {
    if (!isMockMode) return;
    try {
      if (param) window.sessionStorage.setItem(KEY, param);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage is client-only; read it after mount
      setStored(window.sessionStorage.getItem(KEY));
    } catch {
      /* storage blocked: the URL parameter alone still works */
    }
  }, [param]);
  const forced = isMockMode ? (param ?? stored) : null;
  if (forced && STANDINGS.includes(forced as Standing)) {
    const s = forced as Standing;
    const day = 86_400_000;
    const at = s === 'grace' ? new Date(nowMs + 4 * day).toISOString() : s === 'active' ? null : new Date(nowMs - 3 * day).toISOString();
    return { standing: s, at, writesBlocked: s === 'read_only' || s === 'paused', preview: true };
  }
  const t = tenant.data;
  let standing = asStanding(t?.status);
  if (standing === 'active') standing = asStanding((subs.data ?? []).find((x) => x.status === 'past_due')?.status);
  const sub = (subs.data ?? []).find((x) => x.grace_until);
  const at = standing === 'grace' ? (t?.grace_until ?? sub?.grace_until ?? null) : standing === 'read_only' ? (t?.read_only_since ?? null) : standing === 'paused' ? (t?.paused_since ?? null) : null;
  return { standing, at, writesBlocked: standing === 'read_only' || standing === 'paused', preview: false };
}

/** In-page strip for grace / read-only / paused. `context="billing"` words it for the billing screens. */
export function StandingBanner({ context = 'default' }: { context?: 'default' | 'billing' }) {
  const t = useTranslations('orgShared.standing');
  const s = useTenantStanding();
  if (s.standing === 'active') return null;
  const when = s.at ? <Time value={s.at} mode="date" /> : '—';
  const action =
    context === 'billing' ? null : (
      <Link href="/billing/invoices" className={buttonVariants({ variant: 'outline', size: 'xs' })}>
        {t('payNow')}
      </Link>
    );
  return (
    <Banner kind="readonly" className="mb-4 rounded-lg border sm:px-4" action={action} data-testid="standing-banner">
      <span className="font-semibold">{t(`${s.standing}.title`)}</span> {t.rich(`${s.standing}.${context}`, { when: () => when })}
      {s.preview ? <span className="ms-2 rounded bg-surface-3 px-1 text-2xs text-muted-foreground">{t('preview')}</span> : null}
    </Banner>
  );
}

export interface WriteGate {
  allowed: boolean;
  /** Why the action is disabled (shown as a tooltip / hint); null when allowed. */
  reason: string | null;
}

/**
 * Can the user perform this write now? Combines the permission, the read-only view-as session and the
 * non-payment freeze. `whileFrozen` marks actions P11 keeps open (pay an invoice, raise a ticket).
 */
export function useWriteGate(perm: PermissionRequirement, opts: { whileFrozen?: boolean } = {}): WriteGate {
  const t = useTranslations('orgShared.gate');
  const { can, readOnly } = useMe();
  const s = useTenantStanding();
  if (readOnly) return { allowed: false, reason: t('viewAs') };
  if (!can(perm)) return { allowed: false, reason: t('noPermission') };
  if (s.writesBlocked && !opts.whileFrozen) return { allowed: false, reason: t('frozen') };
  return { allowed: true, reason: null };
}
