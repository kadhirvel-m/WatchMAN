'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useNow, useTranslations } from 'next-intl';
import { Inbox, Plus, QrCode } from 'lucide-react';
import type { DataRequest } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { useDataRequests } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, Countdown, PageSkeleton, useEnumLabel } from '@/features/org-shared/ui';
import { isOpen, PrivacyNav, RequestStatus } from './shared';

export function PrivacyRequestsView() {
  const t = useTranslations('dataRequests');
  const nowMs = useNow().getTime();
  const typeLabel = useEnumLabel('dataRequests.type');
  const viaLabel = useEnumLabel('dataRequests.via');
  const statusLabel = useEnumLabel('dataRequests.status');
  const { can } = useMe();
  const router = useRouter();
  const gate = useWriteGate('privacy:manage');
  const requests = useDataRequests();
  const rows = useMemo(() => [...(requests.data ?? [])].sort((a, b) => Number(isOpen(b.status)) - Number(isOpen(a.status)) || String(a.due_at).localeCompare(String(b.due_at))), [requests.data]);

  const helper = useMemo(() => gridColumnHelper<DataRequest>(), []);
  const columns = useMemo(
    () => [
      helper.accessor((r) => r.subject_name ?? '', { id: 'subject', cell: (c) => <span className="grid"><span className="font-medium">{c.getValue() || '—'}</span><span className="text-xs text-faint">{c.row.original.subject_phone_masked ?? ''}</span></span> }),
      helper.accessor((r) => r.request_type ?? '', { id: 'type', filterFn: 'inSet', cell: (c) => typeLabel(c.getValue()) }),
      helper.accessor((r) => r.received_via ?? '', { id: 'via', filterFn: 'inSet', cell: (c) => <span className="text-muted-foreground">{viaLabel(c.getValue())}</span> }),
      helper.accessor((r) => r.status ?? '', { id: 'status', filterFn: 'inSet', cell: (c) => <RequestStatus status={c.getValue()} /> }),
      helper.accessor((r) => r.due_at ?? '', { id: 'due', cell: (c) => (isOpen(c.row.original.status) ? <Countdown to={c.getValue()} warnHours={7 * 24} className="h-[18px] px-1.5 text-2xs" /> : <Time value={c.row.original.completed_at} mode="date" />) }),
      helper.accessor((r) => r.created_at ?? '', { id: 'received', cell: (c) => <Time value={c.getValue()} mode="date" /> }),
    ],
    [helper, typeLabel, viaLabel],
  );
  const info: Record<string, GridColumnInfo<DataRequest>> = {
    subject: { label: t('col.subject'), pinned: true },
    type: { label: t('col.type') },
    via: { label: t('col.via') },
    status: { label: t('col.status') },
    due: { label: t('col.due') },
    received: { label: t('col.received') },
  };

  if (!requests.data) return requests.isPending ? <PageSkeleton /> : <ApiErrorState error={requests.error} onRetry={() => void requests.refetch()} />;
  const open = rows.filter((r) => isOpen(r.status));
  const overdue = open.filter((r) => r.due_at && new Date(r.due_at).getTime() < nowMs);
  const dueSoon = open.filter((r) => r.due_at && new Date(r.due_at).getTime() >= nowMs && new Date(r.due_at).getTime() < nowMs + 7 * 86_400_000);

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <>
            <Link href="/privacy/signage" className={buttonVariants({ variant: 'secondary' })}>
              <QrCode aria-hidden />
              {t('kit')}
            </Link>
            {can('privacy:manage') ? (
              gate.allowed ? (
                <Link href="/privacy/new" className={buttonVariants({ variant: 'primary' })} data-testid="new-request">
                  <Plus aria-hidden />
                  {t('log')}
                </Link>
              ) : (
                <Button disabled title={gate.reason ?? undefined}><Plus aria-hidden />{t('log')}</Button>
              )
            ) : null}
          </>
        }
      />
      <PrivacyNav />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.open')} value={open.length} icon={<Inbox />} />
        <Stat label={t('stats.overdue')} value={overdue.length} emphasis={overdue.length ? 'danger' : 'good'} hint={t('stats.overdueHint')} />
        <Stat label={t('stats.dueSoon')} value={dueSoon.length} emphasis={dueSoon.length ? 'warning' : undefined} hint={t('stats.dueSoonHint')} />
        <Stat label={t('stats.closed')} value={rows.length - open.length} />
      </div>
      <Card className="overflow-hidden">
        {rows.length ? (
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id ?? ''}
            label={t('title')}
            urlKey="dpdp"
            csvName="dpdp-requests"
            searchPlaceholder={t('search')}
            facets={[
              { columnId: 'status', label: t('col.status'), options: ['received', 'verified', 'completed', 'rejected'].map((v) => ({ value: v, label: statusLabel(v) })) },
              { columnId: 'type', label: t('col.type'), options: [...new Set(rows.map((r) => r.request_type ?? ''))].map((v) => ({ value: v, label: typeLabel(v) })) },
              { columnId: 'via', label: t('col.via'), options: [...new Set(rows.map((r) => r.received_via ?? ''))].map((v) => ({ value: v, label: viaLabel(v) })) },
            ]}
            onRowClick={(r) => router.push(`/privacy/${r.id}`)}
          />
        ) : (
          <EmptyState icon={<Inbox />} title={t('empty')} description={t('emptyHint')} />
        )}
      </Card>
    </div>
  );
}
