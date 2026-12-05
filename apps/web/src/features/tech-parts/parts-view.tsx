'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { PackageCheck } from 'lucide-react';
import { ApiError, get, patch } from '@/lib/api/client';
import type { ResponseOf, SiteSurvey } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { DataGrid, gridColumnHelper } from '@/components/ds/data-grid';
import { Field } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Sheet, SheetContent } from '@/components/ds/sheet';
import { Stat } from '@/components/ds/stat';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { KIND_ICON } from '@/features/dealer-devices/devices-view';
import { SheetBody } from '@/features/dealer-shared/components';
import { ETAG, jobMeta, withMeta } from '@/features/tech-shared/model';
import { useJobs } from '@/features/tech-shared/queries';

export type Part = ResponseOf<'/inventory', 'get'>['items'][number];
const STATUS_TONE = { in_stock: 'neutral', assigned: 'info', installed: 'success', rma: 'warning' } as const;
const col = gridColumnHelper<Part & { job: string | null }>();
const nativeSelect = 'h-9 w-full rounded-md border border-border bg-inset px-2.5 text-[13px] text-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring';

/** Map of part id → job id where a technician recorded it (checklist.parts of each job). */
export function partsOnJobs(surveys: { jobId: string; survey: Pick<SiteSurvey, 'checklist'> | undefined }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of surveys) for (const p of jobMeta(s.survey).parts) out[p.id] = s.jobId;
  return out;
}

export function TechParts() {
  const t = useTranslations('parts');
  const ti = useTranslations('inventory');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const inv = useQuery({ queryKey: ['tech', 'inventory', 'all'], queryFn: () => get('/inventory'), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const jobs = useJobs();
  const open = (jobs.data?.items ?? []).filter((j) => j.status !== 'cancelled');
  const surveys = useQueries({ queries: open.map((j) => ({ queryKey: ['tech', 'survey', j.job_id], queryFn: () => get('/site-surveys/{id}', { params: { id: j.job_id } }), retry: false })) });
  const usedOn = partsOnJobs(open.map((j, i) => ({ jobId: j.job_id, survey: surveys[i]?.data })));
  const jobName = (id: string | null) => open.find((j) => j.job_id === id)?.site_name ?? null;
  const rows = (inv.data?.items ?? []).map((p) => ({ ...p, job: usedOn[p.id ?? ''] ?? null }));
  const [use, setUse] = useState<(typeof rows)[number] | null>(null);
  const [target, setTarget] = useState('');

  const record = useMutation({
    mutationFn: async (v: { part: Part; jobId: string }) => {
      const s = await get('/site-surveys/{id}', { params: { id: v.jobId } });
      const parts = jobMeta(s).parts.filter((p) => p.id !== v.part.id);
      return patch('/site-surveys/{id}', { params: { id: v.jobId }, body: { checklist: withMeta(s, { parts: [...parts, { id: v.part.id ?? '', serial: v.part.serial ?? null, name: v.part.name ?? '' }] }) as never }, headers: { 'If-Match': ETAG(s) } });
    },
    onSuccess: (s, v) => {
      qc.setQueryData(['tech', 'survey', v.jobId], s);
      toast.success(t('recorded', { part: v.part.name ?? '', job: jobName(v.jobId) ?? '' }));
      setUse(null);
    },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 412 ? t('conflict') : e instanceof ApiError && e.status === 409 ? t('locked') : errMsg(e)),
  });

  const columns = [
    col.accessor('name', { id: 'name', cell: (c) => { const I = KIND_ICON[c.row.original.kind as keyof typeof KIND_ICON] ?? KIND_ICON.other; return <span className="flex min-w-0 items-center gap-2"><I className="size-4 shrink-0 text-faint" aria-hidden /><span className="grid min-w-0"><span className="truncate font-medium">{c.getValue()}</span><span className="font-mono text-2xs text-faint">{c.row.original.sku}</span></span></span>; } }),
    col.accessor((r) => r.serial ?? '', { id: 'serial', cell: (c) => (c.getValue() ? <span className="font-mono text-xs">{c.getValue()}</span> : <span className="text-faint">{ti('noSerial')}</span>) }),
    col.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={STATUS_TONE[c.getValue()]}>{ti(`statuses.${c.getValue()}`)}</Badge> }),
    col.accessor((r) => jobName(r.job) ?? '', { id: 'job', cell: (c) => (c.row.original.job ? <Link href={`/tech/jobs/${c.row.original.job}/checklist`} className="text-primary underline-offset-2 hover:underline">{c.getValue() || t('aJob')}</Link> : <span className="text-faint">—</span>) }),
    col.accessor('updated_at', { id: 'updated', cell: (c) => <Time value={c.getValue()} mode="relative" /> }),
    col.display({ id: 'act', cell: (c) => (c.row.original.status === 'assigned' && !c.row.original.job ? <Button size="xs" variant="secondary" data-testid="part-record" onClick={(e) => { e.stopPropagation(); setUse(c.row.original); setTarget(open.find((j) => j.status !== 'completed' && j.status !== 'submitted')?.job_id ?? ''); }}>{t('useOnJob')}</Button> : null) }),
  ];

  const items = rows;
  const assigned = items.filter((p) => p.status === 'assigned').length;
  const recorded = items.filter((p) => p.job).length;
  const targets = open.filter((j) => j.status !== 'completed' && j.status !== 'submitted');
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid grid-cols-3 gap-3">
        <Stat className="overflow-hidden" label={t('kpi.withMe')} value={inv.data ? assigned : '—'} loading={inv.isPending} />
        <Stat className="overflow-hidden" label={t('kpi.recorded')} value={inv.data ? recorded : '—'} loading={inv.isPending} />
        <Stat className="overflow-hidden" label={t('kpi.installed')} value={inv.data ? items.filter((p) => p.status === 'installed').length : '—'} loading={inv.isPending} />
      </div>
      <DataGrid
        data={items}
        columns={columns}
        getRowId={(r) => r.id ?? ''}
        label={t('title')}
        urlKey="parts"
        csvName="parts"
        loading={inv.isPending}
        error={inv.error && !inv.data ? inv.error : undefined}
        onRetry={() => void inv.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        info={{ name: { label: t('cols.item'), pinned: true }, serial: { label: t('cols.serial') }, status: { label: t('cols.status'), csv: (r) => ti(`statuses.${r.status}`) }, job: { label: t('cols.job') }, updated: { label: t('cols.updated') }, act: { label: t('cols.action') } }}
        facets={[{ columnId: 'status', label: t('cols.status'), options: (['assigned', 'installed', 'in_stock', 'rma'] as const).map((s) => ({ value: s, label: ti(`statuses.${s}`) })) }]}
      />
      <Sheet open={!!use} onOpenChange={(o) => !o && setUse(null)}>
        {use ? (
          <SheetContent title={t('useTitle')} description={[use.name, use.serial].filter(Boolean).join(' · ')}>
            <SheetBody><form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (target) record.mutate({ part: use, jobId: target }); }}>
              {targets.length ? (
                <Field label={t('job')}>{(p) => <select {...p} className={nativeSelect} value={target} onChange={(e) => setTarget(e.target.value)} data-testid="part-job">{targets.map((j) => <option key={j.job_id} value={j.job_id}>{j.site_name} · {j.tenant_name}</option>)}</select>}</Field>
              ) : <p className="text-[13px] text-muted-foreground">{t('noOpenJobs')}</p>}
              <p className="text-xs text-muted-foreground">{t('useHint')}</p>
              <Button type="submit" disabled={!target} loading={record.isPending} data-testid="part-confirm"><PackageCheck aria-hidden /> {t('confirm')}</Button>
            </form></SheetBody>
          </SheetContent>
        ) : null}
      </Sheet>
    </>
  );
}
