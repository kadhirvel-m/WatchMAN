'use client';
/**
 * /incidents — security case files (incidents kind=security_case): one place per investigation that collects
 * alerts, notes, clips and evidence packs. Filters by status / priority / site; legal-hold cases are flagged.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { BriefcaseBusiness, FolderLock, Plus, Siren } from 'lucide-react';
import { useNames } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { useCases, type Incident } from '@/features/monitor-shared/api';
import { MonError, StatGrid, useMemberNames } from '@/features/monitor-shared/ui';
import { SavedViews } from '@/features/monitor-shared/saved-views';
import { CASE_STATUSES, PRIORITIES, priorityTone, statusTone } from './case-meta';

type Row = Incident & { siteName: string; alerts: number; owner: string };

export function CasesView() {
  const t = useTranslations('incidentCases');
  const tg = useTranslations('monShared');
  const names = useNames();
  const who = useMemberNames();
  const { can } = useMe();
  const q = useCases();
  const rows: Row[] = useMemo(() => (q.data ?? []).map((i) => ({ ...i, siteName: names.site(i.site_id), alerts: i.alert_ids?.length ?? 0, owner: who(i.commander_id) })), [q.data, names, who]);
  const open = rows.filter((r) => r.status !== 'resolved' && r.status !== 'closed');
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('title', {
        id: 'title',
        cell: (c) => (
          <span className="flex min-w-0 items-center gap-2">
            {c.row.original.legal_hold ? <FolderLock className="size-3.5 shrink-0 text-gold" aria-label={tg('legalHold')} /> : null}
            <Link href={`/incidents/${c.row.original.id}`} className="line-clamp-2 font-medium hover:underline" data-testid="case-link">
              {c.getValue()}
            </Link>
          </span>
        ),
      }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge tone={statusTone(c.getValue())} size="sm">{t(`status.${(c.getValue() ?? 'open') as 'open'}`)}</Badge> }),
      h.accessor('priority', { id: 'priority', filterFn: 'inSet', cell: (c) => <Badge tone={priorityTone(c.getValue())} size="sm">{t(`priority.${(c.getValue() ?? 'p3') as 'p1'}`)}</Badge> }),
      h.accessor('siteName', { id: 'site', filterFn: 'inSet' }),
      h.accessor('alerts', { id: 'alerts' }),
      h.accessor('owner', { id: 'owner' }),
      h.accessor('updated_at', { id: 'updated', sortFn: 'datetime', cell: (c) => <Time value={c.getValue()} mode="relative" /> }),
    ],
    [h, t, tg],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    title: { label: t('cols.title'), pinned: true },
    status: { label: tg('status'), csv: (r) => r.status },
    priority: { label: tg('priority'), csv: (r) => r.priority },
    site: { label: tg('site') },
    alerts: { label: t('cols.alerts'), align: 'end' },
    owner: { label: t('cols.owner') },
    updated: { label: tg('updated'), csv: (r) => r.updated_at },
  };
  const sites = [...new Set(rows.map((r) => r.siteName))].sort();
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          can('incidents:write') ? (
            <Button asChild size="sm" data-testid="new-case">
              <Link href="/incidents/new">
                <Plus aria-hidden /> {t('newCase')}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.open')} value={open.length} loading={q.isPending} icon={<BriefcaseBusiness />} />
        <Stat label={t('stats.p1')} value={open.filter((r) => r.priority === 'p1').length} loading={q.isPending} icon={<Siren />} />
        <Stat label={t('stats.investigating')} value={rows.filter((r) => r.status === 'investigating').length} loading={q.isPending} />
        <Stat label={t('stats.hold')} value={rows.filter((r) => r.legal_hold).length} loading={q.isPending} icon={<FolderLock />} />
      </StatGrid>
      {q.error && !q.data ? (
        <Card>
          <MonError error={q.error} onRetry={() => void q.refetch()} />
        </Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id ?? ''}
          label={t('title')}
          loading={q.isPending}
          urlKey="cases"
          csvName="case-files"
          defaultSort="-updated"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          toolbar={<SavedViews scope="cases" presets={[{ name: t('views.active'), query: 'cases.f=status:open|investigating|identified|monitoring' }, { name: t('views.p1'), query: 'cases.f=priority:p1' }]} />}
          facets={[
            { columnId: 'status', label: tg('status'), options: CASE_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })) },
            { columnId: 'priority', label: tg('priority'), options: PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) })) },
            { columnId: 'site', label: tg('site'), options: sites.map((s) => ({ value: s, label: s })) },
          ]}
        />
      )}
    </>
  );
}
