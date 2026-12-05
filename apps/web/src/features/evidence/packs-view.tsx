'use client';
/**
 * /evidence — evidence packs: sealed (hashed + signed, tamper-evident) vs draft, case reference, legal hold, and a
 * one-click integrity check per pack (GET /evidence-packs/{id}/verify).
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { FileArchive, FolderLock, Plus, ShieldAlert, ShieldCheck, Stamp } from 'lucide-react';
import { get } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { usePacks, type Pack } from '@/features/monitor-shared/api';
import { MonError, StatGrid, useMemberNames } from '@/features/monitor-shared/ui';

type Row = Pack & { site: string; items: number; by: string };

export function PacksView() {
  const t = useTranslations('evidencePacks');
  const tg = useTranslations('monShared');
  const names = useNames();
  const who = useMemberNames();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const q = usePacks();
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const verify = useMutation({
    mutationFn: (id: string) => get('/evidence-packs/{id}/verify', { params: { id } }).then((r) => ({ id, r })),
    onSuccess: ({ id, r }) => {
      setChecked((c) => ({ ...c, [id]: r.valid }));
      if (r.valid) toast.success(t('verifyOk'));
      else toast.error(t('verifyBad'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const rows: Row[] = useMemo(() => (q.data ?? []).map((p) => ({ ...p, site: names.site(p.site_id), items: (p.clip_ids?.length ?? 0) + (p.event_ids?.length ?? 0), by: who(p.created_by) })), [q.data, names, who]);
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('title', {
        id: 'title',
        cell: (c) => (
          <span className="flex min-w-0 items-center gap-2">
            {c.row.original.legal_hold ? <FolderLock className="size-3.5 shrink-0 text-gold" aria-label={tg('legalHold')} /> : null}
            <Link href={`/evidence/${c.row.original.id}`} className="line-clamp-2 font-medium hover:underline" data-testid="pack-link">{c.getValue()}</Link>
          </span>
        ),
      }),
      h.accessor('case_ref', { id: 'case', cell: (c) => <span className="font-mono text-xs">{c.getValue() ?? tg('noValue')}</span> }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={c.getValue() === 'sealed' ? 'success' : 'neutral'}>{c.getValue() === 'sealed' ? <Stamp aria-hidden /> : null}{t(`status.${c.getValue() === 'sealed' ? 'sealed' : 'draft'}`)}</Badge> }),
      h.accessor('items', { id: 'items' }),
      h.accessor('site', { id: 'site', filterFn: 'inSet' }),
      h.accessor('by', { id: 'by' }),
      h.accessor('sealed_at', { id: 'sealed', sortFn: 'datetime', cell: (c) => (c.getValue() ? <Time value={c.getValue()} /> : tg('noValue')) }),
      h.display({
        id: 'verify',
        cell: (c) => {
          const r = c.row.original;
          if (r.status !== 'sealed') return null;
          const res = checked[r.id ?? ''];
          return res === undefined ? (
            <Button size="xs" variant="outline" loading={verify.isPending && verify.variables === r.id} onClick={() => verify.mutate(r.id ?? '')}>
              <ShieldCheck aria-hidden /> {t('verify')}
            </Button>
          ) : res ? (
            <Badge size="sm" tone="success"><ShieldCheck aria-hidden />{t('intact')}</Badge>
          ) : (
            <Badge size="sm" tone="danger"><ShieldAlert aria-hidden />{t('tampered')}</Badge>
          );
        },
      }),
    ],
    [h, t, tg, checked, verify],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    title: { label: t('cols.title'), pinned: true }, case: { label: t('cols.case'), csv: (r) => r.case_ref }, status: { label: tg('status'), csv: (r) => r.status },
    items: { label: t('cols.items'), align: 'end' }, site: { label: tg('site') }, by: { label: t('cols.by') }, sealed: { label: t('cols.sealed'), csv: (r) => r.sealed_at }, verify: { label: t('cols.integrity'), csv: () => '' },
  };
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={can('evidence:export') ? (
          <Button asChild size="sm" data-testid="new-pack"><Link href="/evidence/new"><Plus aria-hidden /> {t('new')}</Link></Button>
        ) : undefined}
      />
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.sealed')} value={rows.filter((r) => r.status === 'sealed').length} loading={q.isPending} icon={<Stamp />} />
        <Stat label={t('stats.draft')} value={rows.filter((r) => r.status !== 'sealed').length} loading={q.isPending} icon={<FileArchive />} />
        <Stat label={t('stats.hold')} value={rows.filter((r) => r.legal_hold).length} loading={q.isPending} icon={<FolderLock />} />
        <Stat label={t('stats.items')} value={rows.reduce((n, r) => n + r.items, 0)} loading={q.isPending} />
      </StatGrid>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id ?? ''}
          label={t('title')}
          loading={q.isPending}
          urlKey="packs"
          csvName="evidence-packs"
          defaultSort="-sealed"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          facets={[
            { columnId: 'status', label: tg('status'), options: [{ value: 'sealed', label: t('status.sealed') }, { value: 'draft', label: t('status.draft') }] },
            { columnId: 'site', label: tg('site'), options: [...new Set(rows.map((r) => r.site))].map((s) => ({ value: s, label: s })) },
          ]}
        />
      )}
    </>
  );
}
