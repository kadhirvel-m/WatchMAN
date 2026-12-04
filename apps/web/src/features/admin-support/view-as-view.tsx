'use client';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Eye, History, ShieldCheck } from 'lucide-react';
import { get } from '@/lib/api/client';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { PanelCard, NotInApi } from '@/features/admin-shared/components';
import { useLookups } from '@/features/admin-shared/queries';
import { ViewAsForm } from './view-as-form';

/** Read-only view-as: start form + recent sessions from the platform audit log. */
export function ViewAsView() {
  const t = useTranslations('viewAs');
  const sp = useSearchParams();
  const pre = sp.get('tenant') ?? '';
  const look = useLookups();
  const recent = useQuery({
    queryKey: ['audit-logs', 'impersonation'],
    queryFn: () => get('/audit-logs', { query: { action: 'support.impersonation.start', limit: 20 } }),
    select: (p) => p.items,
  });
  return (
    <div data-testid="view-as">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,34rem)_1fr]">
        <Card>
          <CardHeader title={t('startTitle')} icon={<Eye />} />
          <CardContent><ViewAsForm defaultTenant={pre} /></CardContent>
        </Card>
        <div className="grid content-start gap-4">
          <Card>
            <CardHeader title={t('guardrails')} icon={<ShieldCheck />} />
            <CardContent>
              <ul className="grid gap-2 text-[13px] text-muted-foreground">
                <li>{t('g1')}</li>
                <li>{t('g2')}</li>
                <li>{t('g3')}</li>
                <li>{t('g4')}</li>
              </ul>
            </CardContent>
          </Card>
          <PanelCard title={t('recent')} description={t('recentHint')} icon={<History />} query={recent}>
            {(recent.data ?? []).length === 0 ? (
              <EmptyState compact title={t('noRecent')} />
            ) : (
              <ul className="grid divide-y divide-border-subtle text-xs">
                {(recent.data ?? []).map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-2 py-2 first:pt-0">
                    <span className="font-medium text-foreground">{look.tenantName(a.tenant_id) || '—'}</span>
                    <span className="font-mono text-faint">{a.action}</span>
                    <Time value={a.occurred_at ?? null} mode="relative" className="ms-auto text-faint" />
                  </li>
                ))}
              </ul>
            )}
            <NotInApi className="mt-3">{t('noActiveList')}</NotInApi>
          </PanelCard>
        </div>
      </div>
    </div>
  );
}
