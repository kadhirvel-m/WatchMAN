'use client';
/**
 * BL-09 privacy masks (cameras/[id]/privacy): opaque polygons drawn on the shared ShapeCanvas in masks
 * mode — masked areas are blacked out before recording/analysis — plus face-blur on exports. Saved as one
 * PUT with If-Match (412 → conflict notice). BL-20 image-quality health (/image-quality): fleet scores,
 * issues, trend vs previous check and a score distribution chart.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Eye, EyeOff, MousePointer2, Pentagon, Redo2, ScanEye, Square, Trash2, Undo2 } from 'lucide-react';
import type { Point } from '@/lib/api/types';
import { put } from '@/lib/api/client';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { DonutChart } from '@/components/ds/charts';
import { Switch } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useCamera, usePrivacyMasks, useQuality, useSiteList, useSnapshot } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, ifMatch, isConflict, isNotImplemented, PageSkeleton, SaveBar, Section, StatusBadge, useWriteAccess } from '@/features/configure-shared/ui';
import { ShapeCanvas } from '@/features/configure-zones/shape-canvas';
import { newShapeId, useShapeEditor, type BaseShape, type Tool } from '@/features/configure-zones/shape-editor';

interface MaskShape extends BaseShape { label: string }

function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^data:image\/(jpeg|png|webp|svg\+xml)[;,]/i.test(url)) return url;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function PrivacyMasks({ id }: { id: string }) {
  const t = useTranslations('privacyMasks');
  const cam = useCamera(id);
  const q = usePrivacyMasks(id);
  useCrumb(cam.data?.name ? t('crumb') : null);
  if (cam.isPending || q.isPending) return <PageSkeleton />;
  if (cam.error) return <ErrorState error={cam.error} onRetry={() => void cam.refetch()} />;
  if (q.error && !isNotImplemented(q.error)) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data ?? { camera_id: id, face_blur_exports: false, masks: [], version: 0 };
  return <MaskEditor key={`${data.version}`} cameraId={id} cameraName={cam.data.name ?? ''} data={data} notImplemented={!!q.error} reload={() => void q.refetch()} />;
}

function MaskEditor({ cameraId, cameraName, data, notImplemented, reload }: { cameraId: string; cameraName: string; data: { face_blur_exports: boolean; masks: { id: string; label?: string | null; polygon: number[][] }[]; version: number; updated_at?: string | null }; notImplemented: boolean; reload: () => void }) {
  const t = useTranslations('privacyMasks');
  const tc = useTranslations('cfgCommon');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const access = useWriteAccess('zones:write');
  const canWrite = access.allowed && !notImplemented;
  const initial = useMemo<MaskShape[]>(() => data.masks.map((m) => ({ id: m.id, shape: 'polygon', label: m.label ?? '', points: m.polygon.map((p) => [p[0] ?? 0, p[1] ?? 0] as Point) })), [data.masks]);
  const ed = useShapeEditor<MaskShape>(initial);
  const [faceBlur, setFaceBlur] = useState(data.face_blur_exports);
  const [conflict, setConflict] = useState(false);
  const [preview, setPreview] = useState(false);
  const snap = useSnapshot(cameraId);
  const snapshotUrl = safeUrl(snap.data?.url);
  const dirty = JSON.stringify(ed.shapes.map((s) => [s.label, s.points])) !== JSON.stringify(initial.map((s) => [s.label, s.points])) || faceBlur !== data.face_blur_exports;
  const tooSmall = ed.shapes.filter((s) => area(s.points) < 0.0004);

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const save = useMutation({
    mutationFn: () => put('/cameras/{id}/privacy-masks', { params: { id: cameraId }, headers: ifMatch(data.version), body: { face_blur_exports: faceBlur, masks: ed.shapes.map((s, i) => ({ id: s.id.slice(0, 64), label: s.label.trim() || t('maskN', { n: i + 1 }), polygon: s.points.map((p) => [round(p[0]), round(p[1])]) })) } }),
    onSuccess: () => {
      toast.success(t('saved'));
      void qc.invalidateQueries({ queryKey: ['cameras', 'one', cameraId, 'privacy-masks'] });
    },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });

  const tools: { v: Tool; icon: React.ReactNode; k: string }[] = [
    { v: 'select', icon: <MousePointer2 />, k: 'select' },
    { v: 'polygon', icon: <Pentagon />, k: 'polygon' },
    { v: 'rect', icon: <Square />, k: 'rect' },
  ];
  return (
    <>
      <BackLink href={`/cameras/${cameraId}`} label={cameraName} />
      <PageHeader title={t('title', { name: cameraName })} description={t('subtitle')} />
      {notImplemented ? <div role="status" className="mb-4 rounded-lg border border-border bg-surface-2 px-4 py-2.5 text-[13px] text-muted-foreground" data-testid="not-implemented">{tc('notImplemented')}</div> : null}
      <AccessBanner reason={access.reason} />
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); reload(); }} /> : null}
      <div className="grid gap-4 xl:grid-cols-[1fr_20rem]">
        <div className="grid content-start gap-2">
          <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label={t('toolbar')}>
            {tools.map((x) => (
              <Button key={x.v} size="sm" variant={ed.tool === x.v ? 'secondary' : 'ghost'} aria-pressed={ed.tool === x.v} disabled={!canWrite && x.v !== 'select'} onClick={() => ed.setTool(x.v)} data-testid={`mask-tool-${x.v}`}>{x.icon}{t(`tools.${x.k}`)}</Button>
            ))}
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
            <IconButton label={tc('undo')} size="sm" variant="ghost" disabled={!ed.canUndo} onClick={ed.undo}><Undo2 /></IconButton>
            <IconButton label={t('redo')} size="sm" variant="ghost" disabled={!ed.canRedo} onClick={ed.redo}><Redo2 /></IconButton>
            <span className="ms-auto" />
            <Button size="sm" variant="ghost" aria-pressed={preview} onClick={() => setPreview((v) => !v)}>{preview ? <Eye aria-hidden /> : <EyeOff aria-hidden />}{t('preview')}</Button>
          </div>
          <ShapeCanvas
            ed={ed}
            masks
            readOnly={!canWrite || preview}
            snapshotUrl={snapshotUrl}
            snapshotAlt={t('snapshotAlt', { name: cameraName })}
            canvasLabel={t('canvasLabel')}
            colorOf={() => '#0b0b0f'}
            labelOf={(s) => (preview ? '' : s.label || t('unnamed'))}
            vertexLabel={(s, i, p) => t('vertexLabel', { mask: s.label || t('unnamed'), n: i + 1, x: Math.round(p[0] * 100), y: Math.round(p[1] * 100) })}
            onCreate={(_k, pts) => {
              const m: MaskShape = { id: newShapeId(), shape: 'polygon', points: pts, label: t('maskN', { n: ed.shapes.length + 1 }) };
              ed.commit([...ed.shapes, m]);
              ed.setSelected(m.id);
              ed.setTool('select');
            }}
            testId="mask-canvas"
          />
          <p className="text-xs text-muted-foreground">{t('hint')}</p>
        </div>
        <div className="grid content-start gap-4">
          <Section title={t('listTitle', { count: ed.shapes.length })} icon={<EyeOff />}>
            {!ed.shapes.length ? (
              <EmptyState compact icon={<EyeOff />} title={t('empty')} description={t('emptyHint')} action={canWrite ? <Button size="sm" onClick={() => ed.setTool('rect')}>{t('drawFirst')}</Button> : undefined} />
            ) : (
              <ul className="grid gap-2" data-testid="mask-list">
                {ed.shapes.map((s) => (
                  <li key={s.id} className={`flex items-center gap-2 rounded-lg border p-2 ${ed.selected === s.id ? 'border-primary' : 'border-border'}`}>
                    <button type="button" className="size-4 shrink-0 rounded-sm bg-black ring-1 ring-border" aria-label={t('selectMask', { name: s.label || t('unnamed') })} onClick={() => ed.setSelected(s.id)} />
                    <Input aria-label={t('maskLabel')} value={s.label} maxLength={80} disabled={!canWrite} onChange={(e) => ed.update(s.id, { label: e.target.value })} className="h-8 flex-1" />
                    {canWrite ? <IconButton label={t('removeMask', { name: s.label || t('unnamed') })} size="sm" variant="ghost" onClick={() => ed.remove(s.id)}><Trash2 /></IconButton> : null}
                  </li>
                ))}
              </ul>
            )}
            {tooSmall.length ? <p role="alert" className="mt-2 text-xs text-warning">{t('tooSmall')}</p> : null}
          </Section>
          <Section title={t('exports')}>
            <label className="flex items-start justify-between gap-3 text-[13px]">
              <span className="grid"><span className="font-medium">{t('faceBlur')}</span><span className="text-xs text-muted-foreground">{t('faceBlurHint')}</span></span>
              <Switch checked={faceBlur} disabled={!canWrite} onCheckedChange={setFaceBlur} aria-label={t('faceBlur')} data-testid="face-blur" />
            </label>
          </Section>
          <Section title={t('whatMasks')}>
            <ul className="list-disc ps-5 text-xs text-muted-foreground"><li>{t('rule1')}</li><li>{t('rule2')}</li><li>{t('rule3')}</li></ul>
            {data.updated_at ? <p className="mt-2 text-[11px] text-faint">{tc('updated')} <Time value={data.updated_at} mode="relative" /></p> : null}
          </Section>
        </div>
      </div>
      <SaveBar dirty={dirty} saving={save.isPending} disabled={!canWrite} onSave={() => save.mutate()} onReset={() => { ed.reset(initial); setFaceBlur(data.face_blur_exports); }} saveLabel={t('save')} />
    </>
  );
}

const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;
function area(pts: readonly Point[]) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a / 2);
}

// ---------------------------------------------------------------------------------------------------
// Image quality (BL-20)
// ---------------------------------------------------------------------------------------------------
interface QRow { id: string; name: string; site: string; score: number | null; prev: number | null; status: string; issues: string[]; sharpness: number | null; exposure: number | null; noise: number | null; ir: boolean | null }

export function ImageQualityView() {
  const t = useTranslations('cameraSetup');
  const tq = useTranslations('privacyMasks.iq');
  const tc = useTranslations('cfgCommon');
  const router = useRouter();
  const sites = useSiteList();
  const [site, setSite] = useState('all');
  const q = useQuality(site === 'all' ? undefined : site);
  const rows = useMemo<QRow[]>(() => (q.data?.cameras ?? []).map((c) => ({ id: c.camera_id, name: c.name, site: sites.data?.find((s) => s.id === c.site_id)?.name ?? '—', score: c.score ?? null, prev: c.previous_score ?? null, status: c.status, issues: c.issues, sharpness: c.sharpness ?? null, exposure: c.exposure ?? null, noise: c.noise ?? null, ir: c.ir_ok ?? null })), [q.data, sites.data]);
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  const avg = rows.filter((r) => r.score != null).reduce((a, r, _i, arr) => a + (r.score ?? 0) / arr.length, 0);
  const h = useMemo(() => gridColumnHelper<QRow>(), []);
  const issueLabel = (i: string) => (t.has(`quality.issues.${i}`) ? t(`quality.issues.${i}`) : i);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <Link className="font-medium hover:underline" href={`/cameras/${c.row.original.id}/diagnostics`} onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link> }),
    h.accessor('site', { id: 'site', filterFn: 'inSet' }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'good' ? 'ok' : c.getValue() === 'fair' ? 'warning' : c.getValue() === 'poor' ? 'failed' : 'unknown'} label={t(`quality.status.${c.getValue()}`)} size="sm" /> }),
    h.accessor('score', { id: 'score', cell: (c) => {
      const v = c.getValue();
      const p = c.row.original.prev;
      const d = v != null && p != null ? Math.round(v - p) : null;
      return <span className="tabular">{v != null ? Math.round(v) : '—'}{d ? <span className={d < 0 ? 'ms-1 text-xs text-destructive' : 'ms-1 text-xs text-success'}>{d > 0 ? `+${d}` : d}</span> : null}</span>;
    } }),
    h.accessor((r) => r.issues.join(', '), { id: 'issues', cell: (c) => <span className="flex flex-wrap gap-1">{c.row.original.issues.map((i) => <Badge key={i} tone="warning" size="sm">{issueLabel(i)}</Badge>)}</span> }),
    h.accessor('ir', { id: 'ir', cell: (c) => (c.getValue() === false ? <Badge tone="danger" size="sm">{tq('irBad')}</Badge> : c.getValue() ? <Badge tone="success" size="sm">{tq('irOk')}</Badge> : '—') }),
  ], [h, t, tq]); // eslint-disable-line react-hooks/exhaustive-deps
  const info: Record<string, GridColumnInfo<QRow>> = { name: { label: tc('camera'), pinned: true }, site: { label: tc('site') }, status: { label: tc('status') }, score: { label: tq('score'), align: 'end' }, issues: { label: tq('issues') }, ir: { label: tq('ir') } };
  return (
    <>
      <PageHeader title={tq('title')} description={tq('subtitle')} actions={<Select label={tc('site')} value={site} onValueChange={setSite} size="sm" className="min-w-40" options={[{ value: 'all', label: tc('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))]} />} />
      <div className="mb-4 grid gap-3 lg:grid-cols-[1fr_auto]">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label={tq('avg')} value={rows.length ? Math.round(avg) : '—'} icon={<ScanEye />} loading={q.isPending} />
          <Stat label={t('quality.status.good')} value={count('good')} loading={q.isPending} emphasis="good" />
          <Stat label={t('quality.status.fair')} value={count('fair')} loading={q.isPending} emphasis={count('fair') ? 'warning' : undefined} />
          <Stat label={t('quality.status.poor')} value={count('poor')} loading={q.isPending} emphasis={count('poor') ? 'danger' : undefined} />
        </div>
        <div className="rounded-xl border border-border bg-surface p-3">
          <DonutChart
            label={tq('chartLabel', { good: count('good'), total: rows.length })}
            loading={q.isPending}
            emptyText={tq('empty')}
            centerValue={rows.length ? `${Math.round((count('good') / rows.length) * 100)}%` : '—'}
            centerLabel={t('quality.status.good')}
            data={[
              { key: 'good', label: t('quality.status.good'), value: count('good'), color: 'var(--success)' },
              { key: 'fair', label: t('quality.status.fair'), value: count('fair'), color: 'var(--chart-high)' },
              { key: 'poor', label: t('quality.status.poor'), value: count('poor'), color: 'var(--chart-critical)' },
              { key: 'unknown', label: t('quality.status.unknown'), value: count('unknown'), color: 'var(--chart-info)' },
            ]}
          />
        </div>
      </div>
      {q.data?.checked_at ? <p className="mb-2 text-xs text-muted-foreground">{tq('checked')} <Time value={q.data.checked_at} mode="relative" /></p> : null}
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={tq('title')}
        urlKey="iq"
        csvName="image-quality"
        loading={q.isPending}
        error={q.error}
        onRetry={() => void q.refetch()}
        emptyTitle={tq('empty')}
        emptyDescription={tq('emptyHint')}
        searchPlaceholder={tc('search')}
        onRowClick={(r) => router.push(`/cameras/${r.id}/diagnostics`)}
        facets={[
          { columnId: 'status', label: tc('status'), options: ['good', 'fair', 'poor', 'unknown'].map((s) => ({ value: s, label: t(`quality.status.${s}`) })) },
          { columnId: 'site', label: tc('site'), options: [...new Set(rows.map((r) => r.site))].map((s) => ({ value: s, label: s })) },
        ]}
      />
    </>
  );
}
