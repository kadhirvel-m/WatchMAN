'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Eye } from 'lucide-react';
import { startViewAs } from '@/app/actions';
import { api } from '@/lib/api/client';
import { Button } from '@/components/ds/button';
import { Field, Textarea } from '@/components/ds/input';
import { useMe } from '@/components/common/me-context';
import { NativeSelect, useOnline } from '@/features/admin-shared/components';
import { useAllTenants } from '@/features/admin-shared/queries';

/** Session length is fixed by the BFF (VIEW_AS_TTL_S); the start action does not take a duration yet. */
export const VIEW_AS_MINUTES = 30;
export const REASON_MIN = 5;

/**
 * Start a read-only view-as session for one customer user (POST /admin/impersonations via the
 * `startViewAs` server action). GET-only, tenant-confined, audited, banner shown, auto-expires.
 */
export function ViewAsForm({ tenantId: fixedTenant, defaultTenant }: { tenantId?: string; defaultTenant?: string }) {
  const t = useTranslations('viewAs');
  const tc = useTranslations('common');
  const ts = useTranslations('shell');
  const router = useRouter();
  const online = useOnline();
  const { can, readOnly } = useMe();
  const tenants = useAllTenants();
  const [tenantId, setTenantId] = useState(fixedTenant ?? defaultTenant ?? '');
  const [userId, setUserId] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ tenant?: string; user?: string; reason?: string; form?: string }>({});
  const [pending, setPending] = useState(false);
  const members = useQuery({ queryKey: ['members', tenantId], queryFn: () => api.admin.tenantMembers(tenantId), enabled: Boolean(tenantId), select: (p) => p.items.filter((m) => !m.expires_at || Date.parse(m.expires_at) > Date.now()) });
  const allowed = can('admin:impersonate') && !readOnly;
  const selectable = (tenants.data ?? []).filter((x) => x.status !== 'cancelled');

  return (
    <form
      noValidate
      className="grid gap-4"
      data-testid="view-as-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const next: typeof errors = {};
        if (!tenantId) next.tenant = t('errors.tenant');
        if (!userId) next.user = t('errors.user');
        if (reason.trim().length < REASON_MIN) next.reason = t('errors.reason', { n: REASON_MIN });
        setErrors(next);
        if (Object.keys(next).length) return;
        setPending(true);
        const r = await startViewAs({ tenantId, userId, reason: reason.trim() });
        setPending(false);
        if (!r.ok) return setErrors({ form: t(`errors.${r.error === 'forbidden' || r.error === 'notFound' || r.error === 'validation' ? r.error : 'server'}`) });
        toast.success(t('started'));
        router.push('/dashboard');
        router.refresh();
      }}
    >
      {fixedTenant ? null : (
        <Field label={t('tenant')} error={errors.tenant}>
          {(p) => (
            <NativeSelect
              {...p}
              value={tenantId}
              onChange={(e) => {
                setTenantId(e.target.value);
                setUserId('');
              }}
            >
              <option value="">{tc('choose')}</option>
              {selectable.map((x) => (
                <option key={x.id} value={x.id ?? ''}>
                  {x.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
      )}
      <Field label={t('user')} hint={t('userHint')} error={errors.user}>
        {(p) => (
          <NativeSelect {...p} value={userId} onChange={(e) => setUserId(e.target.value)} disabled={!tenantId || members.isPending}>
            <option value="">{tc('choose')}</option>
            {members.data?.map((m) => (
              <option key={m.membership_id} value={m.user_id}>
                {m.full_name ?? m.email ?? m.user_id} · {ts.has(`roles.${m.role_key}`) ? ts(`roles.${m.role_key}`) : m.role_key}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      <Field label={t('reason')} hint={t('reasonHint')} error={errors.reason}>
        {(p) => <Textarea {...p} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder={t('reasonPlaceholder')} />}
      </Field>
      <ul className="grid gap-1.5 rounded-lg bg-surface-2 p-3 text-xs text-muted-foreground">
        <li>{t('rule1')}</li>
        <li>{t('rule2', { n: VIEW_AS_MINUTES })}</li>
        <li>{t('rule3')}</li>
      </ul>
      {errors.form ? (
        <p role="alert" className="text-[13px] text-destructive">
          {errors.form}
        </p>
      ) : null}
      <Button type="submit" loading={pending} disabled={!allowed || !online}>
        <Eye aria-hidden />
        {t('start')}
      </Button>
    </form>
  );
}
