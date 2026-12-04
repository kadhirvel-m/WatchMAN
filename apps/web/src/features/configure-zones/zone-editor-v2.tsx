'use client';
/**
 * v2 zone editor (cameras/[id]/zones): polygons, rectangles and tripwire lines over the camera snapshot;
 * counter / tray / safe / shutter-ROI templates; copy zones from or to other cameras; undo/redo, snapping,
 * grid and full keyboard control; per-zone validation; If-Match saves with 409/412 handling; P13 version
 * history with diff and restore.
 */
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations, useFormatter } from 'next-intl';
import {
  Copy, CopyPlus, Grid3x3, Keyboard, LayoutTemplate, Magnet, MousePointer2, PenLine, Redo2, Save, Spline, Square, Trash2, Undo2, Shapes, CircleAlert, RefreshCw,
} from 'lucide-react';
import { ZONE_KINDS, type Point, type ZoneKind } from '@/lib/api/types';
import { asRecord, asString } from '@/lib/api/json';
import { cn } from '@/lib/utils';
import { useCrumb } from '@/components/shell/shell-context';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Checkbox, Switch } from '@/components/ds/controls';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Input, Label } from '@/components/ds/input';
import { Kbd } from '@/components/ds/kbd';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ds/menu';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, ErrorState, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { Tooltip } from '@/components/ds/tooltip';
import { useCamera, useCameraList, useSnapshot, useZones } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, isConflict, PageSkeleton, Section, useWriteAccess } from '@/features/configure-shared/ui';
import { VersionHistory } from '@/features/configure-shared/versions';
import { ShapeCanvas } from './shape-canvas';
import { useShapeEditor, type Tool } from './shape-editor';
import { copyZonesTo, countChanges, KIND_COLORS, LINE_KINDS, makeZone, PURPOSES, saveZones, TEMPLATES, toShapes, validateShapes, type Direction, type Purpose, type ZoneShape } from './zone-model';

function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^data:image\/(jpeg|png|webp|svg\+xml)[;,]/i.test(url)) return url;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

const nativeSelect = 'h-8 min-w-0 flex-1 rounded-md border border-input bg-inset px-2 text-[13px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:opacity-50';

export function ZoneEditorV2({ id: cameraId }: { id: string }) {
  const t = useTranslations('zoneEditor');
  const tz = useTranslations('zones');
  const cam = useCamera(cameraId);
  const zones = useZones({ camera_id: cameraId });
  useCrumb(cam.data?.name ? tz('title', { camera: cam.data.name }) : null);

  if (cam.isPending || zones.isPending) return <PageSkeleton cards={2} />;
  if (cam.error || zones.error) return <ErrorState error={cam.error ?? zones.error} onRetry={() => void (cam.error ? cam.refetch() : zones.refetch())} />;
  const camera = cam.data!;
  return (
    <>
      <BackLink href={`/cameras/${cameraId}`} label={tz('back')} />
      <PageHeader title={tz('title', { camera: camera.name ?? '' })} description={t('subtitle')} />
      <Editor key={cameraId} cameraId={cameraId} siteId={camera.site_id ?? ''} cameraName={camera.name ?? ''} initial={toShapes(zones.data ?? [])} refetch={async () => toShapes((await zones.refetch()).data ?? [])} />
    </>
  );
}

function Editor({ cameraId, siteId, cameraName, initial, refetch }: { cameraId: string; siteId: string; cameraName: string; initial: ZoneShape[]; refetch: () => Promise<ZoneShape[]> }) {
  const fmtDate = useFormatter();
  const t = useTranslations('zoneEditor');
  const tz = useTranslations('zones');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const access = useWriteAccess('zones:write');
  const canWrite = access.allowed;
  const ed = useShapeEditor<ZoneShape>(initial);
  const [saved, setSaved] = useState(initial);
  const [conflict, setConflict] = useState(false);
  const [help, setHelp] = useState(false);
  const [copyFrom, setCopyFrom] = useState(false);
  const [copyTo, setCopyTo] = useState(false);
  const snap = useSnapshot(cameraId);
  const snapshotUrl = safeUrl(snap.data?.url);
  const { shapes, selected, setSelected, tool, setTool, commit } = ed;
  const issues = useMemo(() => validateShapes(shapes), [shapes]);
  const changes = useMemo(() => countChanges(saved, shapes), [saved, shapes]);
  const dirty = changes > 0;
  const valid = Object.keys(issues).length === 0;

  // Warn before leaving with unsaved zones.
  useEffect(() => {
    if (!dirty) return;
    const onBefore = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [dirty]);

  const reload = useCallback(async () => {
    const next = await refetch();
    setSaved(next);
    ed.reset(next);
    setConflict(false);
    void qc.invalidateQueries({ queryKey: ['config-versions'] });
  }, [refetch, ed, qc]);

  const save = useMutation({
    mutationFn: () => saveZones({ id: cameraId, siteId }, saved, shapes),
    onSuccess: async () => {
      await reload();
      toast.success(tz('saved'));
    },
    onError: (e) => {
      if (isConflict(e)) setConflict(true);
      else toast.error(errMsg(e));
    },
  });

  const nextName = useCallback(() => {
    const used = new Set(shapes.map((s) => s.name.toLowerCase()));
    let n = shapes.length + 1;
    while (used.has(tz('defaultName', { n }).toLowerCase())) n++;
    return tz('defaultName', { n });
  }, [shapes, tz]);

  const onCreate = (shape: 'polygon' | 'line', points: Point[]) => {
    const kind: ZoneKind = shape === 'line' ? 'door_line' : 'counter_surface';
    const z = makeZone(kind, shape, points, shape === 'line' ? t('defaultLine', { n: shapes.filter((s) => s.shape === 'line').length + 1 }) : nextName(), shape === 'line' ? { direction: 'in' } : {});
    commit([...shapes, z]);
    setSelected(z.id);
    setTool('select');
  };

  const duplicate = useCallback(
    (id: string) => {
      const s = shapes.find((x) => x.id === id);
      if (!s) return;
      const copy = makeZone(s.kind, s.shape, s.points.map(([x, y]) => [Math.min(1, x + 0.03), Math.min(1, y + 0.03)] as Point), t('copyName', { name: s.name }), { direction: s.direction, purpose: s.purpose, enabled: s.enabled });
      commit([...shapes, copy]);
      setSelected(copy.id);
    },
    [shapes, commit, setSelected, t],
  );

  const applyTemplate = (key: string) => {
    const tpl = TEMPLATES.find((x) => x.key === key);
    if (!tpl) return;
    const added = tpl.parts.map((p) => makeZone(p.kind, p.shape, p.points, t(`tpl.parts.${p.nameKey}`), { direction: p.direction ?? 'both', purpose: p.purpose ?? 'none' }));
    commit([...shapes, ...added]);
    setSelected(added[0]?.id ?? null);
    setTool('select');
    toast.success(t('templateAdded', { count: added.length }));
  };

  // Keyboard shortcuts (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (typing || e.defaultPrevented) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) ed.redo();
        else ed.undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        ed.redo();
      } else if (mod && k === 's') {
        e.preventDefault();
        if (canWrite && dirty && valid) save.mutate();
      } else if (mod && k === 'd' && selected && canWrite) {
        e.preventDefault();
        duplicate(selected);
      } else if (mod || e.altKey) {
        return;
      } else if (e.key === '?') {
        setHelp(true);
      } else if (!canWrite) {
        return;
      } else if (k === 'v') setTool('select');
      else if (k === 'p') setTool('polygon');
      else if (k === 'r') setTool('rect');
      else if (k === 'l') setTool('line');
      else if (k === 'g') ed.setGrid(!ed.grid);
      else if (k === 's') ed.setSnap(!ed.snap);
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected && tool === 'select') {
        e.preventDefault();
        ed.remove(selected);
      } else if (e.key === 'Escape' && selected) setSelected(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [ed, canWrite, dirty, valid, save, selected, duplicate, tool, setTool, setSelected]);

  const tools: { value: Tool; label: string; icon: React.ReactNode; kbd: string; testId?: string }[] = [
    { value: 'select', label: tz('select'), icon: <MousePointer2 aria-hidden />, kbd: 'V' },
    { value: 'polygon', label: tz('draw'), icon: <PenLine aria-hidden />, kbd: 'P', testId: 'draw-mode' },
    { value: 'rect', label: t('rect'), icon: <Square aria-hidden />, kbd: 'R' },
    { value: 'line', label: t('line'), icon: <Spline aria-hidden />, kbd: 'L' },
  ];
  const hint = tool === 'polygon' ? tz('drawHint') : tool === 'rect' ? t('rectHint') : tool === 'line' ? t('lineHint') : tz('selectHint');
  const issueText = (id: string) => (issues[id] ?? []).map((i) => (i === 'lineTooShort' ? t('lineTooShort') : tz(`issues.${i}`))).join(' · ');
  const update = (id: string, patch: Partial<ZoneShape>) => ed.update(id, patch);

  return (
    <>
      <AccessBanner reason={access.reason} />
      {conflict ? <ConflictNotice onReload={() => void reload()} /> : null}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 content-start gap-3">
          <div role="toolbar" aria-label={tz('toolbar')} className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-surface p-1.5 shadow-card">
            {canWrite ? (
              <>
                <div className="flex items-center gap-0.5 rounded-lg bg-inset p-0.5">
                  {tools.map((x) => (
                    <Tooltip key={x.value} content={<span className="flex items-center gap-1.5">{x.label} <Kbd>{x.kbd}</Kbd></span>}>
                      <Button size="sm" variant={tool === x.value ? 'secondary' : 'ghost'} aria-pressed={tool === x.value} onClick={() => setTool(x.value)} data-testid={x.testId}>
                        {x.icon}
                        <span className="hidden md:inline">{x.label}</span>
                      </Button>
                    </Tooltip>
                  ))}
                </div>
                <span className="mx-0.5 h-6 w-px bg-border" aria-hidden />
                <IconButton size="sm" variant="ghost" label={tz('undo')} onClick={ed.undo} disabled={!ed.canUndo}><Undo2 /></IconButton>
                <IconButton size="sm" variant="ghost" label={tz('redo')} onClick={ed.redo} disabled={!ed.canRedo}><Redo2 /></IconButton>
                <span className="mx-0.5 h-6 w-px bg-border" aria-hidden />
                <IconButton size="sm" variant={ed.snap ? 'secondary' : 'ghost'} aria-pressed={ed.snap} label={t('snap')} onClick={() => ed.setSnap(!ed.snap)}><Magnet /></IconButton>
                <IconButton size="sm" variant={ed.grid ? 'secondary' : 'ghost'} aria-pressed={ed.grid} label={t('grid')} onClick={() => ed.setGrid(!ed.grid)}><Grid3x3 /></IconButton>
                <IconButton size="sm" variant="ghost" label={t('duplicate')} onClick={() => selected && duplicate(selected)} disabled={!selected}><CopyPlus /></IconButton>
                <IconButton size="sm" variant="ghost" label={t('deleteSelected')} onClick={() => selected && ed.remove(selected)} disabled={!selected}><Trash2 /></IconButton>
                <span className="mx-0.5 h-6 w-px bg-border" aria-hidden />
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="ghost">
                      <LayoutTemplate aria-hidden />
                      <span className="hidden lg:inline">{t('templates')}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-72">
                    {(['jewellery', 'logistics', 'any'] as const).map((v, i) => (
                      <div key={v}>
                        {i > 0 ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuLabel>{t(`tpl.vertical.${v}`)}</DropdownMenuLabel>
                        {TEMPLATES.filter((x) => x.vertical === v).map((x) => (
                          <DropdownMenuItem key={x.key} onSelect={() => applyTemplate(x.key)} data-testid={`template-${x.key}`}>
                            <div className="grid">
                              <span>{t(`tpl.names.${x.key}`)}</span>
                              <span className="text-[11px] text-muted-foreground">{t(`tpl.desc.${x.key}`)}</span>
                            </div>
                          </DropdownMenuItem>
                        ))}
                      </div>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="ghost">
                      <Copy aria-hidden />
                      <span className="hidden lg:inline">{t('copy')}</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem onSelect={() => setCopyFrom(true)}>{t('copyFrom')}</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setCopyTo(true)} disabled={dirty || !shapes.length}>{t('copyTo')}</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : (
              <span className="flex items-center gap-2 px-2 text-xs text-muted-foreground"><Shapes className="size-4" aria-hidden />{t('viewOnly')}</span>
            )}
            <div className="ms-auto flex items-center gap-1.5">
              <IconButton size="sm" variant="ghost" label={t('shortcuts')} onClick={() => setHelp(true)}><Keyboard /></IconButton>
              {canWrite ? (
                <Button size="sm" onClick={() => save.mutate()} disabled={!dirty || !valid} loading={save.isPending} data-testid="save-zones">
                  <Save aria-hidden />
                  {tz('save')}
                  {dirty ? <Badge tone="gold" size="sm" className="tabular">{changes}</Badge> : null}
                </Button>
              ) : null}
            </div>
          </div>
          <p className="min-h-4 text-xs text-muted-foreground" aria-live="polite">{canWrite ? hint : t('viewOnlyHint')}</p>
          <ShapeCanvas
            ed={ed}
            readOnly={!canWrite}
            snapshotUrl={snapshotUrl}
            snapshotAlt={tz('snapshotAlt')}
            canvasLabel={tz('canvasLabel')}
            colorOf={(s) => KIND_COLORS[s.kind]}
            labelOf={(s) => s.name}
            directionOf={(s) => s.direction}
            dimmedOf={(s) => !s.enabled}
            vertexLabel={(s, i, p) => tz('vertexLabel', { zone: s.name, n: i + 1, x: Math.round(p[0] * 100), y: Math.round(p[1] * 100) })}
            onCreate={onCreate}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              {snap.error ? <CircleAlert className="size-3.5 text-warning" aria-hidden /> : null}
              {snap.error ? t('noSnapshot') : snap.data?.captured_at ? t('snapshotAt', { time: fmtDate.dateTime(new Date(snap.data.captured_at), { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) }) : t('snapshotLive')}
            </span>
            <Button size="xs" variant="ghost" onClick={() => void snap.refetch()} loading={snap.isFetching}>
              <RefreshCw aria-hidden />
              {t('refreshSnapshot')}
            </Button>
          </div>
          <Legend shapes={shapes} />
        </div>

        <div className="grid min-w-0 content-start gap-4">
          <Section title={tz('zonesTitle', { count: shapes.length })} icon={<Shapes />} contentClassName="p-2">
            {shapes.length === 0 ? (
              <EmptyState
                compact
                icon={<Shapes />}
                title={t('emptyTitle')}
                description={canWrite ? tz('noZones') : t('emptyReadOnly')}
                action={canWrite ? <Button size="sm" variant="secondary" onClick={() => applyTemplate(cameraName.toLowerCase().includes('dock') ? 'dock' : 'counter')}><LayoutTemplate aria-hidden />{t('startFromTemplate')}</Button> : undefined}
              />
            ) : (
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5" data-testid="zone-list">
                {shapes.map((z) => (
                  <ZoneRow key={z.id} z={z} selected={z.id === selected} canWrite={canWrite} issue={issueText(z.id)} onSelect={() => setSelected(z.id)} onChange={(p) => update(z.id, p)} onDelete={() => ed.remove(z.id)} />
                ))}
              </ul>
            )}
          </Section>
          <VersionHistory
            entityType="zones"
            siteId={siteId}
            filter={(v) => asString(asRecord(v.snapshot).camera_id) === cameraId}
            canRollback={canWrite}
            rowTestId="zone-version"
            title={tz('versions')}
            restoredMessage={(name) => tz('rolledBack', { name })}
            onRestored={reload}
          />
        </div>
      </div>

      <ShortcutsDialog open={help} onOpenChange={setHelp} />
      {copyFrom ? (
        <CopyFromDialog
          cameraId={cameraId}
          siteId={siteId}
          onClose={() => setCopyFrom(false)}
          onAdd={(rows) => {
            const added = rows.map((r) => makeZone(r.kind, r.shape, r.points, shapes.some((s) => s.name === r.name) ? t('copyName', { name: r.name }) : r.name, { direction: r.direction, purpose: r.purpose, enabled: r.enabled }));
            commit([...shapes, ...added]);
            setCopyFrom(false);
            toast.success(t('copiedIn', { count: added.length }));
          }}
        />
      ) : null}
      {copyTo ? <CopyToDialog cameraId={cameraId} zones={shapes} onClose={() => setCopyTo(false)} /> : null}
    </>
  );
}

function ZoneRow({ z, selected, canWrite, issue, onSelect, onChange, onDelete }: { z: ZoneShape; selected: boolean; canWrite: boolean; issue: string; onSelect: () => void; onChange: (p: Partial<ZoneShape>) => void; onDelete: () => void }) {
  const t = useTranslations('zoneEditor');
  const tz = useTranslations('zones');
  // Unique per row: fixture/zone UUIDs share their first segment, so a prefix would collide.
  const id = useId().replace(/:/g, '');
  const kinds = z.shape === 'line' ? LINE_KINDS : ZONE_KINDS;
  return (
    <li className={cn('grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 rounded-lg border p-2.5 transition-colors', selected ? 'border-primary/60 bg-accent' : 'border-border bg-surface-2/40', !z.enabled && 'opacity-70')} onFocus={onSelect} onClick={onSelect}>
      <div className="flex items-center gap-2">
        <span aria-hidden className={cn('size-3 shrink-0', z.shape === 'line' ? 'h-0.5 w-4 rounded-full' : 'rounded-sm')} style={{ background: KIND_COLORS[z.kind] }} />
        <Label htmlFor={`zn-${id}`} className="sr-only">{tz('name')}</Label>
        <Input id={`zn-${id}`} value={z.name} maxLength={120} disabled={!canWrite} onChange={(e) => onChange({ name: e.target.value })} className="h-8" aria-invalid={issue ? true : undefined} aria-describedby={issue ? `zi-${id}` : undefined} />
        {canWrite ? <IconButton size="sm" variant="ghost" label={tz('deleteZone', { name: z.name })} onClick={onDelete}><Trash2 /></IconButton> : null}
      </div>
      <div className="flex items-center gap-2">
        <Label htmlFor={`zk-${id}`} className="w-16 shrink-0 text-xs text-muted-foreground">{tz('kind')}</Label>
        <select id={`zk-${id}`} value={z.kind} disabled={!canWrite} onChange={(e) => onChange({ kind: e.target.value as ZoneKind })} className={nativeSelect}>
          {(kinds.includes(z.kind) ? kinds : [...kinds, z.kind]).map((k) => <option key={k} value={k}>{tz(`kinds.${k}`)}</option>)}
        </select>
      </div>
      {z.shape === 'line' ? (
        <div className="flex items-center gap-2">
          <Label htmlFor={`zd-${id}`} className="w-16 shrink-0 text-xs text-muted-foreground">{t('direction')}</Label>
          <select id={`zd-${id}`} value={z.direction} disabled={!canWrite} onChange={(e) => onChange({ direction: e.target.value as Direction })} className={nativeSelect}>
            {(['in', 'out', 'both'] as const).map((d) => <option key={d} value={d}>{t(`dir.${d}`)}</option>)}
          </select>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Label htmlFor={`zp-${id}`} className="w-16 shrink-0 text-xs text-muted-foreground">{t('purpose')}</Label>
          <select id={`zp-${id}`} value={z.purpose} disabled={!canWrite} onChange={(e) => onChange({ purpose: e.target.value as Purpose })} className={nativeSelect}>
            {PURPOSES.map((p) => <option key={p} value={p}>{t(`purposes.${p}`)}</option>)}
          </select>
        </div>
      )}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <label className="flex items-center gap-2">
          <Switch checked={z.enabled} disabled={!canWrite} onCheckedChange={(v) => onChange({ enabled: v })} aria-label={t('enabledFor', { name: z.name })} />
          {z.enabled ? t('enabled') : t('disabled')}
        </label>
        <span className="tabular">
          {z.shape === 'line' ? t('lineShape') : tz('points', { n: z.points.length })}
          {!z.persisted ? <Badge tone="gold" size="sm" className="ms-1.5">{t('new')}</Badge> : null}
        </span>
      </div>
      {issue ? <p id={`zi-${id}`} role="alert" className="text-xs text-destructive">{issue}</p> : null}
    </li>
  );
}

function Legend({ shapes }: { shapes: ZoneShape[] }) {
  const tz = useTranslations('zones');
  const t = useTranslations('zoneEditor');
  const kinds = [...new Set(shapes.map((s) => s.kind))];
  if (!kinds.length) return null;
  return (
    <ul aria-label={t('legend')} className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {kinds.map((k) => (
        <li key={k} className="flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-sm" style={{ background: KIND_COLORS[k] }} />
          {tz(`kinds.${k}`)}
        </li>
      ))}
    </ul>
  );
}

function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('zoneEditor');
  const rows: [string[], string][] = [
    [['V'], t('keys.select')], [['P'], t('keys.polygon')], [['R'], t('keys.rect')], [['L'], t('keys.line')],
    [['Enter'], t('keys.finish')], [['Esc'], t('keys.cancel')], [['Backspace'], t('keys.removePoint')],
    [['←', '↑', '→', '↓'], t('keys.nudge')], [['Shift', '←'], t('keys.nudgeBig')], [['Delete'], t('keys.delete')],
    [['Ctrl', 'D'], t('keys.duplicate')], [['Ctrl', 'Z'], t('keys.undo')], [['Ctrl', 'Shift', 'Z'], t('keys.redo')],
    [['S'], t('keys.snap')], [['G'], t('keys.grid')], [['Ctrl', 'S'], t('keys.save')], [['?'], t('keys.help')],
  ];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader title={t('shortcuts')} description={t('shortcutsHint')} />
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
          {rows.map(([keys, label]) => (
            <div key={label} className="contents">
              <dt className="flex flex-wrap gap-1">{keys.map((k) => <Kbd key={k}>{k}</Kbd>)}</dt>
              <dd className="text-muted-foreground">{label}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}

function CopyFromDialog({ cameraId, siteId, onClose, onAdd }: { cameraId: string; siteId: string; onClose: () => void; onAdd: (rows: ZoneShape[]) => void }) {
  const t = useTranslations('zoneEditor');
  const tz = useTranslations('zones');
  const cams = useCameraList();
  const options = (cams.data ?? []).filter((c) => c.id && c.id !== cameraId).sort((a, b) => Number(b.site_id === siteId) - Number(a.site_id === siteId));
  const [source, setSource] = useState<string | undefined>(undefined);
  const src = useZones({ camera_id: source ?? '' }, !!source);
  const rows = useMemo(() => toShapes(src.data ?? []), [src.data]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // eslint-disable-next-line react-hooks/set-state-in-effect -- pre-select every shape of the newly chosen source camera
  useEffect(() => setPicked(new Set(rows.map((r) => r.id))), [rows]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('copyFrom')} description={t('copyFromHint')} />
        <Select label={t('sourceCamera')} placeholder={t('sourceCamera')} value={source} onValueChange={setSource} options={options.map((c) => ({ value: c.id!, label: c.name ?? '' }))} className="w-full" />
        {source ? (
          src.isPending ? (
            <p className="text-[13px] text-muted-foreground">{t('loadingZones')}</p>
          ) : !rows.length ? (
            <EmptyState compact title={t('sourceEmpty')} />
          ) : (
            <ul className="grid max-h-72 gap-1 overflow-auto">
              {rows.map((r) => (
                <li key={r.id}>
                  <label className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-surface-2">
                    <Checkbox checked={picked.has(r.id)} onCheckedChange={(v) => setPicked((p) => { const n = new Set(p); if (v) n.add(r.id); else n.delete(r.id); return n; })} />
                    <span aria-hidden className="size-2.5 rounded-sm" style={{ background: KIND_COLORS[r.kind] }} />
                    <span className="min-w-0 flex-1 truncate">{r.name}</span>
                    <span className="text-xs text-muted-foreground">{tz(`kinds.${r.kind}`)}</span>
                  </label>
                </li>
              ))}
            </ul>
          )
        ) : null}
        <p className="text-xs text-muted-foreground">{t('copyFromNote')}</p>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t('cancel')}</Button>
          <Button disabled={!picked.size} onClick={() => onAdd(rows.filter((r) => picked.has(r.id)))}>{t('addZones', { count: picked.size })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CopyToDialog({ cameraId, zones, onClose }: { cameraId: string; zones: ZoneShape[]; onClose: () => void }) {
  const t = useTranslations('zoneEditor');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const cams = useCameraList();
  const options = (cams.data ?? []).filter((c) => c.id && c.id !== cameraId);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<{ done: number; failed: string[] } | null>(null);
  const run = useMutation({
    mutationFn: async () => {
      const failed: string[] = [];
      let done = 0;
      for (const c of options.filter((x) => picked.has(x.id!))) {
        try {
          await copyZonesTo({ id: c.id!, siteId: c.site_id ?? '' }, zones);
        } catch (e) {
          failed.push(`${c.name}: ${errMsg(e)}`);
        }
        done++;
        setProgress({ done, failed: [...failed] });
      }
      return { done, failed };
    },
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['zones'] });
      if (!r.failed.length) {
        toast.success(t('copiedOut', { zones: zones.length, cameras: r.done }));
        onClose();
      }
    },
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !run.isPending && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('copyTo')} description={t('copyToHint', { count: zones.length })} />
        <ul className="grid max-h-72 gap-1 overflow-auto">
          {options.map((c) => (
            <li key={c.id}>
              <label className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[13px] hover:bg-surface-2">
                <Checkbox checked={picked.has(c.id!)} disabled={run.isPending} onCheckedChange={(v) => setPicked((p) => { const n = new Set(p); if (v) n.add(c.id!); else n.delete(c.id!); return n; })} />
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
              </label>
            </li>
          ))}
        </ul>
        {progress?.failed.length ? (
          <div role="alert" className="rounded-md border border-destructive/30 bg-destructive-muted p-2 text-xs text-destructive">
            <p className="font-medium">{t('copyPartial', { failed: progress.failed.length, total: progress.done })}</p>
            <ul className="mt-1 list-disc ps-4">{progress.failed.map((f) => <li key={f}>{f}</li>)}</ul>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={run.isPending}>{t('cancel')}</Button>
          <Button disabled={!picked.size} loading={run.isPending} onClick={() => run.mutate()}>{t('copyToCount', { count: picked.size })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
