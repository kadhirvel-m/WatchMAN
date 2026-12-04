'use client';
import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Eye, FilterX, ScrollText } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState } from '@/components/ds/states';
import { useMembers } from '@/features/org-shared/queries';
import { ApiErrorState, PageSkeleton, useEnumLabel } from '@/features/org-shared/ui';
import { KNOWN_ACTIONS, useActionLabel } from './action-labels';
import { RESOURCE_TYPES, viaViewAs, type AuditEntry } from './shared';

const ALL = '__all';
interface Filters { action: string; actor: string; resource: string; from: string; to: string }
const EMPTY: Filters = { action: ALL, actor: ALL, resource: ALL, from: '', to: '' };

export function AuditLogView() {
  const t = useTranslations('auditLog');
  const actionLabel = useActionLabel();
  const resourceLabel = useEnumLabel('auditLog.resource');
  const { can } = useMe();
  const router = useRouter();
  const [f, setF] = useState<Filters>(EMPTY);
  const members = useMembers(can('users:read'));
  const names = useMemo(() => new Map((members.data ?? []).map((m) => [m.user_id, m.full_name || m.email || m.phone_e164])), [members.data]);
  const actorName = useCallback(
    (r: AuditEntry) => {
      if (!r.actor_id) return r.actor_type === 'system' || !r.actor_type ? t('system') : r.actor_type;
      // Platform staff are never tenant members; label them instead of showing a bare id.
      return names.get(r.actor_id) || (viaViewAs(r) || (r.action ?? '').startsWith('support.') ? t('supportActor') : t('unknownActor', { id: r.actor_id.slice(0, 8) }));
    },
    [names, t],
  );

  const query = {
    ...(f.action !== ALL ? { action: f.action } : {}),
    ...(f.actor !== ALL ? { actor_id: f.actor } : {}),
    ...(f.resource !== ALL ? { resource_type: f.resource } : {}),
    ...(f.from ? { from: new Date(`${f.from}T00:00:00+05:30`).toISOString() } : {}),
    ...(f.to ? { to: new Date(`${f.to}T23:59:59+05:30`).toISOString() } : {}),
  };
  const list = useInfiniteQuery({
    queryKey: ['audit-logs', 'list', query],
    queryFn: ({ pageParam }) => api.audit({ ...query, limit: 100, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (p) => p.next_cursor ?? undefined,
  });
  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);

  const helper = useMemo(() => gridColumnHelper<AuditEntry>(), []);
  const columns = useMemo(
    () => [
      helper.accessor((r) => r.occurred_at ?? '', { id: 'when', cell: (c) => <span className="whitespace-nowrap"><Time value={c.getValue()} /></span> }),
      helper.accessor((r) => actorName(r), {
        id: 'actor',
        cell: (c) => (
          <span className="grid gap-0.5">
            <span className="font-medium">{c.getValue()}</span>
            {viaViewAs(c.row.original) ? <Badge size="sm" tone="info" className="w-fit"><Eye aria-hidden />{t('viaViewAs')}</Badge> : null}
          </span>
        ),
      }),
      helper.accessor((r) => actionLabel(r.action), { id: 'action' }),
      helper.accessor((r) => r.action ?? '', { id: 'code', cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue()}</span> }),
      helper.accessor((r) => r.resource_type ?? '', { id: 'resource', filterFn: 'inSet', cell: (c) => resourceLabel(c.getValue()) }),
      helper.accessor((r) => r.actor_ip ?? '', { id: 'ip', cell: (c) => <span className="tabular text-xs text-muted-foreground">{c.getValue() || '—'}</span> }),
    ],
    [helper, actionLabel, actorName, resourceLabel, t],
  );
  const info: Record<string, GridColumnInfo<AuditEntry>> = {
    when: { label: t('col.when'), csv: (r) => r.occurred_at ?? '' },
    actor: { label: t('col.actor'), pinned: true },
    action: { label: t('col.action') },
    code: { label: t('col.code') },
    resource: { label: t('col.resource'), csv: (r) => `${r.resource_type ?? ''}:${r.resource_id ?? ''}` },
    ip: { label: t('col.ip') },
  };
  const set = (k: keyof Filters) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const filtered = JSON.stringify(f) !== JSON.stringify(EMPTY);

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Card>
        <CardContent className="grid gap-3 py-4 sm:grid-cols-2 lg:grid-cols-[repeat(5,minmax(0,1fr))_auto] lg:items-end" role="search" aria-label={t('filters')}>
          <Field label={t('filter.action')}>
            {(p) => <Select id={p.id} value={f.action} onValueChange={set('action')} options={[{ value: ALL, label: t('filter.all') }, ...[...KNOWN_ACTIONS].sort().map((a) => ({ value: a, label: actionLabel(a) }))]} />}
          </Field>
          <Field label={t('filter.actor')}>
            {(p) => <Select id={p.id} value={f.actor} onValueChange={set('actor')} options={[{ value: ALL, label: t('filter.all') }, ...(members.data ?? []).map((m) => ({ value: m.user_id, label: m.full_name || m.phone_e164 || m.user_id.slice(0, 8) }))]} />}
          </Field>
          <Field label={t('filter.resource')}>
            {(p) => <Select id={p.id} value={f.resource} onValueChange={set('resource')} options={[{ value: ALL, label: t('filter.all') }, ...RESOURCE_TYPES.map((r) => ({ value: r, label: resourceLabel(r) }))]} />}
          </Field>
          <Field label={t('filter.from')}>{(p) => <Input type="date" {...p} value={f.from} max={f.to || undefined} onChange={(e) => set('from')(e.target.value)} />}</Field>
          <Field label={t('filter.to')}>{(p) => <Input type="date" {...p} value={f.to} min={f.from || undefined} onChange={(e) => set('to')(e.target.value)} />}</Field>
          <Button variant="ghost" onClick={() => setF(EMPTY)} disabled={!filtered}>
            <FilterX aria-hidden />
            {t('filter.clear')}
          </Button>
        </CardContent>
      </Card>
      {list.isPending ? (
        <PageSkeleton cards={0} />
      ) : list.error && !rows.length ? (
        <Card><ApiErrorState error={list.error} onRetry={() => void list.refetch()} /></Card>
      ) : (
        <Card className="overflow-hidden">
          {rows.length ? (
            <DataGrid
              data={rows}
              columns={columns}
              info={info}
              getRowId={(r) => r.id ?? ''}
              label={t('title')}
              csvName="audit-log"
              searchPlaceholder={t('search')}
              defaultDensity="compact"
              pageSize={50}
              onRowClick={(r) => router.push(`/audit/${r.id}`)}
            />
          ) : (
            <EmptyState icon={<ScrollText />} title={filtered ? t('emptyFiltered') : t('empty')} description={t('emptyHint')} />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
            <span>{t('loaded', { count: rows.length })}</span>
            {list.hasNextPage ? (
              <Button size="sm" variant="outline" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>{t('loadMore')}</Button>
            ) : rows.length ? (
              <span>{t('end')}</span>
            ) : null}
          </div>
        </Card>
      )}
    </div>
  );
}
