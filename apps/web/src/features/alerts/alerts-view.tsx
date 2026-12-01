'use client';
import { useState, useDeferredValue } from 'react';
import Link from 'next/link';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Search, ThumbsDown, Siren } from 'lucide-react';
import { api } from '@/lib/api/client';
import { SEVERITIES, type AlertFilters, type AlertStatus } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, LoadingState } from '@/components/common/states';
import { AlertStatusBadge, SeverityBadge, SEV_BAR } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { Input, Select } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useMe } from '@/components/common/me-context';
import { localized, cn } from '@/lib/utils';
import { useAckAlert } from './use-ack';

const STATUSES: (AlertStatus | 'all')[] = ['all', 'open', 'acknowledged', 'escalated', 'real_incident', 'false_alarm', 'resolved'];

export function AlertsView() {
  const t = useTranslations('alerts');
  const tc = useTranslations('common');
  const ts = useTranslations('severity');
  const tst = useTranslations('alertStatus');
  const locale = useLocale();
  const { can } = useMe();
  const [filters, setFilters] = useState<AlertFilters>({ status: 'open', severity: 'all', site_id: 'all', q: '' });
  const q = useDeferredValue(filters.q);
  const sites = useQuery({ queryKey: ['sites'], queryFn: api.sites });
  const ack = useAckAlert();
  const list = useInfiniteQuery({
    queryKey: ['alerts', { ...filters, q }],
    queryFn: ({ pageParam }) => api.alerts({ ...filters, q, ...(pageParam ? { cursor: pageParam } : {}), limit: 20 }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const canAck = can('alerts:ack');

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid gap-3 rounded-lg border bg-surface p-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr]" role="search">
        <div className="relative">
          <Label htmlFor="alert-q" className="sr-only">
            {tc('search')}
          </Label>
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input id="alert-q" className="ps-9" placeholder={t('searchPlaceholder')} value={filters.q} onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))} />
        </div>
        <div>
          <Label htmlFor="alert-status" className="sr-only">{tc('status')}</Label>
          <Select id="alert-status" value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value as AlertFilters['status'] }))}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{s === 'all' ? t('allStatuses') : tst(s)}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="alert-sev" className="sr-only">{t('severity')}</Label>
          <Select id="alert-sev" value={filters.severity} onChange={(e) => setFilters((f) => ({ ...f, severity: e.target.value as AlertFilters['severity'] }))}>
            <option value="all">{t('allSeverities')}</option>
            {SEVERITIES.map((s) => (
              <option key={s} value={s}>{ts(s)}</option>
            ))}
          </Select>
        </div>
        <div>
          <Label htmlFor="alert-site" className="sr-only">{t('site')}</Label>
          <Select id="alert-site" value={filters.site_id} onChange={(e) => setFilters((f) => ({ ...f, site_id: e.target.value }))}>
            <option value="all">{t('allSites')}</option>
            {sites.data?.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </Select>
        </div>
      </div>

      {list.isPending ? (
        <LoadingState rows={6} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title={t('empty')} description={t('emptyHint')} />
      ) : (
        <ul className="grid gap-2" aria-label={t('title')} data-testid="alert-list">
          {items.map((a) => (
            <li key={a.id} className="animate-enter flex flex-col gap-2 rounded-lg border bg-surface p-3 shadow-card sm:flex-row sm:items-center" data-testid="alert-row">
              <span aria-hidden className={cn('hidden w-1 self-stretch rounded-full sm:block', SEV_BAR[a.severity])} />
              <div className="grid min-w-0 flex-1 gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <SeverityBadge severity={a.severity} />
                  <AlertStatusBadge status={a.status} />
                  {a.verification.status === 'unverified' ? <span className="text-xs font-medium text-warning">{t('unverified')}</span> : null}
                </div>
                <Link href={`/alerts/${a.id}`} className="truncate font-medium hover:underline">
                  {localized(a.title, locale)}
                </Link>
                <p className="truncate text-xs text-muted-foreground">
                  {a.site_name} · {a.camera_name} · <Time value={a.created_at} mode="relative" />
                </p>
              </div>
              {canAck && a.status === 'open' ? (
                <div className="flex flex-wrap gap-2" role="group" aria-label={localized(a.title, locale)}>
                  <Button size="sm" onClick={() => ack.mutate({ id: a.id, action: 'ack' })}>
                    <Check aria-hidden /> {t('actions.ack')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => ack.mutate({ id: a.id, action: 'false_alarm' })}>
                    <ThumbsDown aria-hidden /> {t('actions.false_alarm')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => ack.mutate({ id: a.id, action: 'real_incident' })}>
                    <Siren aria-hidden /> {t('actions.real_incident')}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage ? (
        <div className="mt-4 flex justify-center">
          <Button variant="outline" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
            {tc('loadMore')}
          </Button>
        </div>
      ) : null}
    </>
  );
}
