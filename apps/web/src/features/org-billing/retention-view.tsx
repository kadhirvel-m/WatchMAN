'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Archive, Gavel, Lock } from 'lucide-react';
import { ApiError, api, get } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { ConfirmDialog } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useLegalHolds, useRetention } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, GatedButton, PageSkeleton } from '@/features/org-shared/ui';
import { BillingNav } from './shared';

const TIERS = [30, 90, 365] as const;
type Tier = (typeof TIERS)[number];

export function RetentionView() {
  const t = useTranslations('retention');
  const { me, can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const retention = useRetention(me.active_tenant_id);
  const holds = useLegalHolds(can('legal_hold:read'));
  const register = useQuery({ queryKey: ['privacy-register'], queryFn: () => get('/privacy/register'), select: (r) => r.items, retry: false });
  const gate = useWriteGate('billing:retention');
  const [pending, setPending] = useState<Tier | null>(null);
  const save = useMutation({
    mutationFn: (days: Tier) => api.setRetention(me.active_tenant_id ?? '', { retention_days: days, confirm_data_loss: days < (retention.data?.retention_days ?? 0) }),
    onSuccess: (r) => {
      qc.setQueryData(['retention', me.active_tenant_id], r);
      toast.success(t('saved', { days: r.retention_days }));
    },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 409 ? t('conflict') : errMsg(e)),
  });

  if (!retention.data) return retention.isPending ? <PageSkeleton cards={3} /> : <ApiErrorState error={retention.error} onRetry={() => void retention.refetch()} />;
  const r = retention.data;
  const activeHolds = (holds.data ?? []).filter((h) => !h.released_at).length;
  const lowering = pending !== null && pending < r.retention_days;

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner context="billing" />
      <PageHeader title={t('title')} description={t('subtitle')} />
      <BillingNav />
      <div className="grid gap-3 md:grid-cols-3" role="radiogroup" aria-label={t('tiers')}>
        {TIERS.map((d) => {
          const current = r.retention_days === d;
          const allowed = r.options.includes(d) && d <= r.max_retention_days;
          return (
            <Card key={d} className={cn('flex flex-col', current && 'border-primary bg-accent')} data-testid={`tier-${d}`}>
              <CardContent className="flex flex-1 flex-col gap-2 py-4">
                <div className="flex items-center gap-2">
                  <Archive className="size-4 text-primary" aria-hidden />
                  <span className="text-[15px] font-semibold">{t('days', { days: d })}</span>
                  {current ? <Badge size="sm" tone="brand">{t('current')}</Badge> : null}
                  {!allowed ? <Badge size="sm" tone="neutral"><Lock aria-hidden />{t('abovePlan')}</Badge> : null}
                </div>
                <p className="text-xs text-muted-foreground">{t(`tier.${d}`)}</p>
                <div className="mt-auto pt-2">
                  {current ? null : allowed && r.can_change && can('billing:retention') ? (
                    <GatedButton gate={gate} size="sm" variant={d < r.retention_days ? 'outline' : 'primary'} role="radio" aria-checked={false} onClick={() => setPending(d)}>
                      {d < r.retention_days ? t('lower', { days: d }) : t('raise', { days: d })}
                    </GatedButton>
                  ) : !allowed ? (
                    <Link href="/billing/plan" className="text-xs text-primary hover:underline">{t('upgrade')}</Link>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{t('planLimit', { max: r.max_retention_days })}</p>
      {can('legal_hold:read') ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Gavel className="size-3.5" aria-hidden />
          {t('holds', { count: activeHolds })} <Link href="/legal-holds" className="text-primary hover:underline">{t('holdsLink')}</Link>
        </p>
      ) : null}

      <Card>
        <CardHeader title={t('perCamera')} description={t('perCameraHint')} />
        {register.error ? (
          <ApiErrorState error={register.error} onRetry={() => void register.refetch()} compact />
        ) : (
          <div className="scrollbar-thin overflow-x-auto">
            <table className="w-full min-w-[30rem] text-[13px]">
              <thead>
                <tr className="border-y border-border-subtle text-xs text-faint">
                  <th scope="col" className="px-4 py-2 text-start font-medium">{t('col.camera')}</th>
                  <th scope="col" className="px-4 py-2 text-start font-medium">{t('col.site')}</th>
                  <th scope="col" className="px-4 py-2 text-end font-medium">{t('col.days')}</th>
                </tr>
              </thead>
              <tbody>
                {(register.data ?? []).map((c) => (
                  <tr key={c.camera_id} className="border-b border-border-subtle last:border-0">
                    <td className="px-4 py-2">{c.camera_name}</td>
                    <td className="px-4 py-2 text-muted-foreground">{c.site_name}</td>
                    <td className="px-4 py-2 text-end tabular">{t('days', { days: c.retention_days })}</td>
                  </tr>
                ))}
                {register.isPending ? <tr><td colSpan={3} className="px-4 py-3 text-xs text-faint">{t('loading')}</td></tr> : null}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-border-subtle px-4 py-2 text-xs text-faint">{t('perCameraNote')}</p>
      </Card>

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(o) => !o && setPending(null)}
        title={lowering ? t('lowerTitle', { days: pending ?? 0 }) : t('raiseTitle', { days: pending ?? 0 })}
        description={lowering ? t('lowerBody', { from: r.retention_days, to: pending ?? 0 }) : t('raiseBody')}
        confirmLabel={t('confirm')}
        confirmText={lowering ? t('lowerPhrase', { days: pending ?? 0 }) : undefined}
        tone={lowering ? 'danger' : 'default'}
        onConfirm={async () => {
          if (pending) await save.mutateAsync(pending);
        }}
      />
    </div>
  );
}
