'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { CheckCheck, LifeBuoy, Plus } from 'lucide-react';
import { patch } from '@/lib/api/client';
import type { SupportTicket } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { toast } from '@/components/ds/toast';
import { useTickets } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, PageSkeleton, SlaBadge, useEnumLabel } from '@/features/org-shared/ui';
import { CATEGORIES, isDone, PRIORITIES, PriorityBadge, TICKET_STATUSES, ticketNo, TicketStatus } from './shared';

export function TicketsView() {
  const t = useTranslations('supportTickets');
  const nowMs = useNow().getTime();
  const categoryLabel = useEnumLabel('supportTickets.category');
  const statusLabel = useEnumLabel('supportTickets.status');
  const priorityLabel = useEnumLabel('supportTickets.priority');
  const { can } = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const gate = useWriteGate('support:create', { whileFrozen: true });
  const tickets = useTickets();
  const rows = useMemo(() => [...(tickets.data ?? [])].sort((a, b) => Number(isDone(a)) - Number(isDone(b)) || String(b.updated_at).localeCompare(String(a.updated_at))), [tickets.data]);

  const close = useMutation({
    mutationFn: (list: SupportTicket[]) =>
      Promise.allSettled(list.map((tk) => patch('/support-tickets/{id}', { params: { id: tk.id ?? '' }, body: { status: 'closed' }, headers: tk.updated_at ? { 'If-Match': tk.updated_at } : {} }))),
    onSuccess: (res) => {
      const failed = res.filter((r) => r.status === 'rejected');
      void qc.invalidateQueries({ queryKey: ['support-tickets'] });
      if (failed.length) toast.error(t('bulk.partial', { failed: failed.length, total: res.length }), { description: errMsg((failed[0] as PromiseRejectedResult).reason) });
      else toast.success(t('bulk.closed', { count: res.length }));
    },
  });

  const helper = useMemo(() => gridColumnHelper<SupportTicket>(), []);
  const columns = useMemo(
    () => [
      helper.accessor((r) => r.number ?? 0, { id: 'number', cell: (c) => <span className="tabular font-mono text-xs text-muted-foreground">{ticketNo(c.row.original)}</span> }),
      helper.accessor((r) => r.subject ?? '', { id: 'subject', cell: (c) => <span className="line-clamp-2 font-medium">{c.getValue()}</span> }),
      helper.accessor((r) => r.category ?? '', { id: 'category', filterFn: 'inSet', cell: (c) => <span className="text-muted-foreground">{categoryLabel(c.getValue())}</span> }),
      helper.accessor((r) => r.priority ?? '', { id: 'priority', filterFn: 'inSet', cell: (c) => <PriorityBadge priority={c.getValue()} /> }),
      helper.accessor((r) => r.status ?? '', { id: 'status', filterFn: 'inSet', cell: (c) => <TicketStatus status={c.getValue()} /> }),
      helper.accessor((r) => r.sla_due_at ?? '', { id: 'sla', cell: (c) => <SlaBadge due={c.getValue()} done={isDone(c.row.original)} /> }),
      helper.accessor((r) => r.updated_at ?? '', { id: 'updated', cell: (c) => <Time value={c.getValue()} /> }),
    ],
    [helper, categoryLabel],
  );
  const info: Record<string, GridColumnInfo<SupportTicket>> = {
    number: { label: t('col.number') },
    subject: { label: t('col.subject'), pinned: true },
    category: { label: t('col.category') },
    priority: { label: t('col.priority') },
    status: { label: t('col.status') },
    sla: { label: t('col.sla'), csv: (r) => r.sla_due_at ?? '' },
    updated: { label: t('col.updated') },
  };

  if (!tickets.data) return tickets.isPending ? <PageSkeleton /> : <ApiErrorState error={tickets.error} onRetry={() => void tickets.refetch()} />;
  const open = rows.filter((r) => !isDone(r));
  const waiting = open.filter((r) => r.status === 'pending_customer');
  const breached = open.filter((r) => r.sla_due_at && new Date(r.sla_due_at).getTime() < nowMs);

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          can('support:create') ? (
            gate.allowed ? (
              <Link href="/support/new" className={buttonVariants({ variant: 'primary' })} data-testid="new-ticket">
                <Plus aria-hidden />
                {t('newCta')}
              </Link>
            ) : (
              <Button disabled title={gate.reason ?? undefined}><Plus aria-hidden />{t('newCta')}</Button>
            )
          ) : null
        }
      />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.open')} value={open.length} icon={<LifeBuoy />} />
        <Stat label={t('stats.waiting')} value={waiting.length} emphasis={waiting.length ? 'warning' : undefined} hint={t('stats.waitingHint')} />
        <Stat label={t('stats.breached')} value={breached.length} emphasis={breached.length ? 'danger' : 'good'} hint={t('stats.breachedHint')} />
        <Stat label={t('stats.done')} value={rows.length - open.length} />
      </div>
      <Card className="overflow-hidden">
        {rows.length ? (
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id ?? ''}
            label={t('title')}
            urlKey="tk"
            csvName="support-tickets"
            searchPlaceholder={t('search')}
            facets={[
              { columnId: 'status', label: t('col.status'), options: TICKET_STATUSES.map((v) => ({ value: v, label: statusLabel(v) })) },
              { columnId: 'priority', label: t('col.priority'), options: PRIORITIES.map((v) => ({ value: v, label: priorityLabel(v) })) },
              { columnId: 'category', label: t('col.category'), options: CATEGORIES.map((v) => ({ value: v, label: categoryLabel(v) })) },
            ]}
            bulkActions={
              can('support:create') && gate.allowed
                ? (sel, clear) => {
                    const closable = sel.filter((r) => r.status !== 'closed');
                    return (
                      <Button size="sm" variant="secondary" disabled={!closable.length} loading={close.isPending} onClick={() => close.mutate(closable, { onSuccess: clear })}>
                        <CheckCheck aria-hidden />
                        {t('bulk.close', { count: closable.length })}
                      </Button>
                    );
                  }
                : undefined
            }
            onRowClick={(r) => router.push(`/support/${r.id}`)}
          />
        ) : (
          <EmptyState icon={<LifeBuoy />} title={t('empty')} description={t('emptyHint')} />
        )}
      </Card>
    </div>
  );
}
