'use client';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, Check, History as HistoryIcon, MousePointer2, PenLine, Redo2, Save, Trash2, Undo2, X } from 'lucide-react';
import { api, ApiError } from '@/lib/api/client';
import { ZONE_KINDS, type Camera, type ConfigVersion, type EditorZone as Zone, type Point, type ZoneKind } from '@/lib/api/types';
import { asPolygon, asRecord, asString } from '@/lib/api/json';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Time } from '@/components/common/time';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { ErrorBoundary } from '@/components/common/error-boundary';
import { useMe } from '@/components/common/me-context';
import { LiveSnapshot } from '@/features/cameras/live-snapshot';
import { cn } from '@/lib/utils';
import { distance, MAX_POINTS, movePoint, normalisePoint, toSvgPoints, translatePolygon, validateZones } from './geometry';
import { historyReducer, initHistory } from './history';

const KIND_COLORS: Record<ZoneKind, string> = {
  entrance: '#a855f7',
  door_line: '#c084fc',
  counter_staff: '#22c55e',
  counter_customer: '#3b82f6',
  counter_surface: '#f59e0b',
  safe: '#ef4444',
  workshop: '#f97316',
  restricted: '#dc2626',
  staff_area: '#16a34a',
  gate_lane: '#eab308',
  gate_line: '#facc15',
  dock: '#14b8a6',
  dock_door_line: '#2dd4bf',
  yard: '#84cc16',
  parking: '#64748b',
  walkway: '#38bdf8',
  perimeter: '#f43f5e',
  custom: '#94a3b8',
};
const isZoneKind = (k: unknown): k is ZoneKind => (ZONE_KINDS as readonly unknown[]).includes(k);

/** Gateway `Zones` rows → canvas model. */
export function toEditorZones(rows: { id?: string | null; name?: string | null; kind?: string | null; polygon?: unknown; shape_type?: string | null }[]): Zone[] {
  return rows
    .filter((z) => z.id && (z.shape_type ?? 'polygon') === 'polygon')
    .map((z) => ({ id: z.id!, name: z.name ?? '', kind: isZoneKind(z.kind) ? z.kind : 'custom', polygon: asPolygon(z.polygon), persisted: true }));
}

const CLOSE_RADIUS = 0.025;

type Drag = { kind: 'vertex'; zoneId: string; index: number; base: Zone[] } | { kind: 'zone'; zoneId: string; start: Point; base: Zone[]; original: Point[] } | null;

function newId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `z-${Date.now()}`;
}

function Editor({ camera, initial, canWrite }: { camera: Camera; initial: Zone[]; canWrite: boolean }) {
  const cameraId = camera.id ?? '';
  const t = useTranslations('zones');
  const tc = useTranslations('common');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const svgRef = useRef<SVGSVGElement>(null);
  const [hist, dispatch] = useReducer(historyReducer, initial, initHistory);
  const [saved, setSaved] = useState(initial);
  const [mode, setMode] = useState<'select' | 'draw'>('select');
  const [drawing, setDrawing] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag>(null);
  const zones = hist.present;
  const issues = useMemo(() => validateZones(zones), [zones]);
  const dirty = hist.past.length > 0;
  const valid = Object.keys(issues).length === 0;

  const toPoint = useCallback((e: { clientX: number; clientY: number }): Point => {
    const r = svgRef.current!.getBoundingClientRect();
    return normalisePoint((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  }, []);

  const commit = useCallback((next: Zone[]) => dispatch({ type: 'commit', zones: next }), []);

  const finishDrawing = useCallback(() => {
    if (drawing.length < 3) return;
    const kind: ZoneKind = 'counter_surface';
    const z: Zone = { id: newId(), name: t('defaultName', { n: zones.length + 1 }), kind, polygon: drawing, persisted: false };
    commit([...zones, z]);
    setDrawing([]);
    setSelected(z.id);
    setMode('select');
  }, [drawing, zones, commit, t]);

  const deleteZone = useCallback(
    (id: string) => {
      commit(zones.filter((z) => z.id !== id));
      setSelected(null);
    },
    [zones, commit],
  );

  // global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (typing) return;
        e.preventDefault();
        dispatch({ type: e.shiftKey ? 'redo' : 'undo' });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (typing) return;
        e.preventDefault();
        dispatch({ type: 'redo' });
      } else if (e.key === 'Escape' && drawing.length) {
        setDrawing([]);
      } else if (e.key === 'Enter' && mode === 'draw' && drawing.length >= 3 && !typing) {
        e.preventDefault();
        finishDrawing();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected && !typing && canWrite) {
        e.preventDefault();
        deleteZone(selected);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawing, mode, selected, finishDrawing, deleteZone, canWrite]);

  const onSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!canWrite) return;
    if (mode === 'draw') {
      const p = toPoint(e);
      if (drawing.length >= 3 && distance(p, drawing[0]!) < CLOSE_RADIUS) return finishDrawing();
      if (drawing.length >= MAX_POINTS) return;
      setDrawing((d) => [...d, p]);
    } else if (e.target === svgRef.current) {
      setSelected(null);
    }
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const p = toPoint(e);
    if (mode === 'draw') setCursor(p);
    if (!drag) return;
    if (drag.kind === 'vertex') {
      dispatch({ type: 'preview', zones: zones.map((z) => (z.id === drag.zoneId ? { ...z, polygon: movePoint(z.polygon, drag.index, p) } : z)) });
    } else {
      dispatch({ type: 'preview', zones: zones.map((z) => (z.id === drag.zoneId ? { ...z, polygon: translatePolygon(drag.original, p[0] - drag.start[0], p[1] - drag.start[1]) } : z)) });
    }
  };
  const endDrag = () => {
    if (drag) dispatch({ type: 'settle', base: drag.base });
    setDrag(null);
  };

  const onVertexKey = (e: ReactKeyboardEvent, zoneId: string, index: number) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d: Record<string, Point> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const delta = d[e.key];
    if (!delta || !canWrite) return;
    e.preventDefault();
    commit(zones.map((z) => (z.id === zoneId ? { ...z, polygon: movePoint(z.polygon, index, [z.polygon[index]![0] + delta[0], z.polygon[index]![1] + delta[1]]) } : z)));
  };

  const updateZone = (id: string, patch: Partial<Zone>) => commit(zones.map((z) => (z.id === id ? { ...z, ...patch } : z)));

  const reload = async () => {
    const page = await api.zones(cameraId);
    const next = toEditorZones(page.items);
    qc.setQueryData(['zones', cameraId], page);
    void qc.invalidateQueries({ queryKey: ['zone-versions', cameraId] });
    setSaved(next);
    dispatch({ type: 'reset', zones: next });
  };
  const save = useMutation({
    mutationFn: () => api.saveCameraZones(camera, saved, zones),
    onSuccess: async () => {
      await reload();
      toast.success(t('saved'));
    },
    onError: async (e) => {
      if (e instanceof ApiError && e.isConflict) {
        toast.error(t('conflict'));
        await reload();
      } else toast.error(errMsg(e));
    },
  });

  // Every zone change is versioned by the gateway in config_versions (entity_type=zones).
  const versions = useQuery({
    queryKey: ['zone-versions', cameraId],
    queryFn: () => api.configVersions({ entity_type: 'zones', site_id: camera.site_id ?? undefined, limit: 100 }),
    select: (p) => p.items.filter((v) => asString(asRecord(v.snapshot).camera_id) === cameraId).slice(0, 20),
  });
  const rollback = useMutation({
    mutationFn: (v: ConfigVersion) => api.rollbackConfig(v.id ?? 0),
    onSuccess: async (_r, v) => {
      await reload();
      toast.success(t('rolledBack', { name: asString(asRecord(v.snapshot).name) }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const issueText = (id: string) => (issues[id] ?? []).map((i) => t(`issues.${i}`)).join(' · ');

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(18rem,1fr)]">
      <div className="grid content-start gap-3">
        {canWrite ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-surface p-2" role="toolbar" aria-label={t('toolbar')}>
            <Button size="sm" variant={mode === 'select' ? 'default' : 'outline'} aria-pressed={mode === 'select'} onClick={() => { setMode('select'); setDrawing([]); }}>
              <MousePointer2 aria-hidden /> {t('select')}
            </Button>
            <Button size="sm" variant={mode === 'draw' ? 'default' : 'outline'} aria-pressed={mode === 'draw'} onClick={() => { setMode('draw'); setSelected(null); }} data-testid="draw-mode">
              <PenLine aria-hidden /> {t('draw')}
            </Button>
            {mode === 'draw' && drawing.length > 0 ? (
              <>
                <Button size="sm" variant="outline" onClick={finishDrawing} disabled={drawing.length < 3} data-testid="finish-zone">
                  <Check aria-hidden /> {t('finish', { n: drawing.length })}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDrawing([])}>
                  <X aria-hidden /> {tc('cancel')}
                </Button>
              </>
            ) : null}
            <span className="mx-1 h-6 w-px bg-border" aria-hidden />
            <Button size="icon" variant="ghost" onClick={() => dispatch({ type: 'undo' })} disabled={!hist.past.length} aria-label={t('undo')} title={t('undo')}>
              <Undo2 aria-hidden />
            </Button>
            <Button size="icon" variant="ghost" onClick={() => dispatch({ type: 'redo' })} disabled={!hist.future.length} aria-label={t('redo')} title={t('redo')}>
              <Redo2 aria-hidden />
            </Button>
            <Button size="sm" className="ms-auto" onClick={() => save.mutate()} disabled={!dirty || !valid} loading={save.isPending} data-testid="save-zones">
              <Save aria-hidden /> {t('save')}
            </Button>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {mode === 'draw' ? t('drawHint') : t('selectHint')}
        </p>
        <div className="relative select-none overflow-hidden rounded-lg border bg-black">
          <LiveSnapshot cameraId={cameraId} alt={t('snapshotAlt')} intervalMs={60_000} className="rounded-none" />
          <svg
            ref={svgRef}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className={cn('absolute inset-0 size-full touch-none', mode === 'draw' && canWrite ? 'cursor-crosshair' : 'cursor-default')}
            onPointerDown={onSvgPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerLeave={() => setCursor(null)}
            role="application"
            aria-label={t('canvasLabel')}
            data-testid="zone-canvas"
          >
            {zones.map((z) => {
              const color = KIND_COLORS[z.kind];
              const isSel = z.id === selected;
              const bad = Boolean(issues[z.id]);
              return (
                <g key={z.id}>
                  <polygon
                    points={toSvgPoints(z.polygon)}
                    fill={color}
                    fillOpacity={isSel ? 0.35 : 0.2}
                    stroke={bad ? '#ef4444' : color}
                    strokeWidth={isSel ? 3 : 2}
                    strokeDasharray={bad ? '6 4' : undefined}
                    vectorEffect="non-scaling-stroke"
                    className={canWrite && mode === 'select' ? 'cursor-move' : undefined}
                    onPointerDown={(e) => {
                      if (mode !== 'select') return;
                      e.stopPropagation();
                      setSelected(z.id);
                      if (!canWrite) return;
                      (e.currentTarget.ownerSVGElement ?? e.currentTarget).setPointerCapture?.(e.pointerId);
                      setDrag({ kind: 'zone', zoneId: z.id, start: toPoint(e), base: zones, original: z.polygon });
                    }}
                  />
                  {isSel && canWrite
                    ? z.polygon.map((p, i) => (
                        <circle
                          key={i}
                          cx={p[0] * 100}
                          cy={p[1] * 100}
                          r={1.4}
                          fill="#fff"
                          stroke={color}
                          strokeWidth={2}
                          vectorEffect="non-scaling-stroke"
                          tabIndex={0}
                          role="button"
                          aria-label={t('vertexLabel', { zone: z.name, n: i + 1, x: Math.round(p[0] * 100), y: Math.round(p[1] * 100) })}
                          className="cursor-grab focus:outline-none focus-visible:stroke-[#2dd4bf]"
                          onKeyDown={(e) => onVertexKey(e, z.id, i)}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            (e.currentTarget.ownerSVGElement ?? e.currentTarget).setPointerCapture?.(e.pointerId);
                            setDrag({ kind: 'vertex', zoneId: z.id, index: i, base: zones });
                          }}
                        />
                      ))
                    : null}
                </g>
              );
            })}
            {drawing.length > 0 ? (
              <>
                <polyline points={toSvgPoints(cursor ? [...drawing, cursor] : drawing)} fill="none" stroke="#2dd4bf" strokeWidth={2} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
                {drawing.map((p, i) => (
                  <circle key={i} cx={p[0] * 100} cy={p[1] * 100} r={i === 0 ? 1.8 : 1.1} fill={i === 0 ? '#2dd4bf' : '#fff'} vectorEffect="non-scaling-stroke" />
                ))}
              </>
            ) : null}
          </svg>
        </div>
      </div>

      <div className="grid content-start gap-5">
        <Card>
          <CardHeader>
            <CardTitle>{t('zonesTitle', { count: zones.length })}</CardTitle>
          </CardHeader>
          <CardContent>
            {zones.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noZones')}</p>
            ) : (
              <ul className="grid gap-3" data-testid="zone-list">
                {zones.map((z) => (
                  <li key={z.id} className={cn('grid gap-2 rounded-lg border p-3', z.id === selected && 'border-primary')} onFocus={() => setSelected(z.id)}>
                    <div className="flex items-center gap-2">
                      <span aria-hidden className="size-3 shrink-0 rounded-sm" style={{ background: KIND_COLORS[z.kind] }} />
                      <Label htmlFor={`zn-${z.id}`} className="sr-only">{t('name')}</Label>
                      <Input id={`zn-${z.id}`} value={z.name} maxLength={60} disabled={!canWrite} onChange={(e) => updateZone(z.id, { name: e.target.value })} className="h-9" aria-invalid={issues[z.id] ? true : undefined} aria-describedby={issues[z.id] ? `zi-${z.id}` : undefined} />
                      {canWrite ? (
                        <Button size="icon" variant="ghost" onClick={() => deleteZone(z.id)} aria-label={t('deleteZone', { name: z.name })}>
                          <Trash2 aria-hidden />
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <Label htmlFor={`zk-${z.id}`} className="text-xs text-muted-foreground">{t('kind')}</Label>
                      <Select id={`zk-${z.id}`} value={z.kind} disabled={!canWrite} onChange={(e) => updateZone(z.id, { kind: e.target.value as ZoneKind })} className="h-9">
                        {ZONE_KINDS.map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}
                      </Select>
                      <span className="tabular ms-auto whitespace-nowrap text-xs text-muted-foreground">{t('points', { n: z.polygon.length })}</span>
                    </div>
                    {issues[z.id] ? <p id={`zi-${z.id}`} role="alert" className="text-xs text-destructive">{issueText(z.id)}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><HistoryIcon className="size-4" aria-hidden /> {t('versions')}</CardTitle>
          </CardHeader>
          <CardContent>
            <QueryView query={versions} rows={2} empty={<p className="text-sm text-muted-foreground">{t('noVersions')}</p>}>
              {(vs) => (
                <ul className="grid gap-2 text-sm">
                  {vs.map((v, i) => {
                    const snap = asRecord(v.snapshot);
                    const isCurrent = v.operation !== 'DELETE' && vs.findIndex((x) => x.entity_id === v.entity_id) === i;
                    return (
                      <li key={v.id} className="flex items-center gap-2" data-testid="zone-version">
                        <span className="tabular font-medium">v{asString(snap.version) || '1'}</span>
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                          {asString(snap.name)} · {t(`operations.${v.operation === 'INSERT' || v.operation === 'DELETE' ? v.operation : 'UPDATE'}`)} · <Time value={v.created_at ?? null} mode="relative" />
                        </span>
                        {isCurrent ? (
                          <span className="text-xs text-success">{t('current')}</span>
                        ) : canWrite ? (
                          <ConfirmDialog
                            trigger={<Button size="sm" variant="outline">{t('rollback')}</Button>}
                            title={t('rollbackTitle', { name: asString(snap.name), version: asString(snap.version) || '1' })}
                            description={t('rollbackDescription')}
                            confirmLabel={t('rollback')}
                            onConfirm={() => rollback.mutateAsync(v)}
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </QueryView>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function ZoneEditorPage({ cameraId }: { cameraId: string }) {
  const t = useTranslations('zones');
  const { can } = useMe();
  const cam = useQuery({ queryKey: ['cameras', cameraId], queryFn: () => api.camera(cameraId) });
  const zs = useQuery({ queryKey: ['zones', cameraId], queryFn: () => api.zones(cameraId), staleTime: Infinity });
  const ready = cam.data && zs.data ? { camera: cam.data, zones: toEditorZones(zs.data.items) } : undefined;
  return (
    <>
      <Link href={`/cameras/${cameraId}`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <PageHeader title={t('title', { camera: cam.data?.name ?? '…' })} description={t('subtitle')} />
      <ErrorBoundary fallback={(_e, reset) => <Button onClick={reset}>{t('editorCrashed')}</Button>}>
        <QueryView query={{ ...zs, data: ready, isPending: zs.isPending || cam.isPending, error: zs.error ?? cam.error }} rows={6}>
          {(r) => <Editor camera={r.camera} initial={r.zones} canWrite={can('zones:write')} />}
        </QueryView>
      </ErrorBoundary>
    </>
  );
}
