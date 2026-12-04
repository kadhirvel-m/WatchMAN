'use client';
/**
 * /search/appearance — BL-15: find the same person or vehicle across cameras by what they look like (clothes colour,
 * bag, helmet, vehicle type/colour) or starting from an event's track. This is NOT face recognition. Results come
 * back in a few seconds; pick the good ones and add them to a case file as a timeline note with links.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation } from '@tanstack/react-query';
import { parseAsString, useQueryStates } from 'nuqs';
import { useNow, useTranslations } from 'next-intl';
import { Car, FolderPlus, Info, PersonStanding, Search } from 'lucide-react';
import { post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useCameras, useNames } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Checkbox } from '@/components/ds/controls';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, Skeleton, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { addTimeline, useCases } from '@/features/monitor-shared/api';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { MonError, WriteGateBanner, gateHint, noteWriteError, useWriteGate } from '@/features/monitor-shared/ui';
import { cn } from '@/lib/utils';

type Result = ResponseOf<'/search/appearance', 'post'>['results'][number];
const COLORS = ['any', 'black', 'white', 'grey', 'red', 'blue', 'green', 'yellow', 'brown'] as const;
const VEHICLES = ['any', 'two_wheeler', 'car', 'auto', 'truck', 'van'] as const;
const WINDOWS = ['24h', '3d', '7d'] as const;
const WIN_DAYS = { '24h': 1, '3d': 3, '7d': 7 } as const;

export function AppearanceSearch() {
  const t = useTranslations('appearance');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const names = useNames();
  const cams = useCameras();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const errMsg = useErrorMessage();
  const gate = useWriteGate('incidents:write');
  const [p] = useQueryStates({ event: parseAsString, clip: parseAsString });
  const [kind, setKind] = useState<'person' | 'vehicle'>('person');
  const [upper, setUpper] = useState<string>('any');
  const [lower, setLower] = useState<string>('any');
  const [bag, setBag] = useState(false);
  const [helmet, setHelmet] = useState(false);
  const [vtype, setVtype] = useState<string>('any');
  const [vcolor, setVcolor] = useState<string>('any');
  const [camera, setCamera] = useState('all');
  const [win, setWin] = useState<(typeof WINDOWS)[number]>('24h');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [toCase, setToCase] = useState(false);
  const search = useMutation({
    mutationFn: () =>
      post('/search/appearance', {
        body: {
          kind,
          from: new Date(now - WIN_DAYS[win] * DAY).toISOString(),
          to: new Date(now).toISOString(),
          limit: 40,
          ...(p.event ? { event_id: p.event } : {}),
          ...(p.clip ? { clip_id: p.clip } : {}),
          ...(camera !== 'all' ? { camera_ids: [camera] } : {}),
          attributes:
            kind === 'person'
              ? { ...(upper !== 'any' ? { upper_color: upper } : {}), ...(lower !== 'any' ? { lower_color: lower } : {}), ...(bag ? { bag: true } : {}), ...(helmet ? { helmet: true } : {}) }
              : { ...(vtype !== 'any' ? { vehicle_type: vtype } : {}), ...(vcolor !== 'any' ? { vehicle_color: vcolor } : {}) },
        },
      }),
    onMutate: () => setPicked(new Set()),
    onError: (e) => toast.error(errMsg(e)),
  });
  const results = search.data?.results ?? [];
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const color = (c: string) => t(`colors.${c as 'any'}`);
  const chosen = results.filter((r) => picked.has(r.track_id));
  return (
    <>
      <WriteGateBanner />
      <PageHeader title={t('title')} description={t('description')} />
      <div className="mb-4 flex items-start gap-3 rounded-lg border border-border bg-surface p-3 text-sm" role="note">
        <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <p className="text-muted-foreground">{t('notFace')}</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <Card className="self-start">
          <CardContent className="pt-4">
            <form
              className="grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                search.mutate();
              }}
            >
              {p.event || p.clip ? <p className="rounded-md bg-accent p-2 text-xs">{p.event ? t('fromEvent') : t('fromClip')}</p> : null}
              <SegmentedControl label={t('kind')} value={kind} onValueChange={setKind} options={[{ value: 'person', label: t('person') }, { value: 'vehicle', label: t('vehicle') }]} />
              {kind === 'person' ? (
                <>
                  <Select label={t('upper')} value={upper} onValueChange={setUpper} options={COLORS.map((c) => ({ value: c, label: color(c) }))} />
                  <Select label={t('lower')} value={lower} onValueChange={setLower} options={COLORS.map((c) => ({ value: c, label: color(c) }))} />
                  <label className="flex items-center gap-2 text-sm"><Checkbox checked={bag} onCheckedChange={(v) => setBag(v === true)} />{t('bag')}</label>
                  <label className="flex items-center gap-2 text-sm"><Checkbox checked={helmet} onCheckedChange={(v) => setHelmet(v === true)} />{t('helmet')}</label>
                </>
              ) : (
                <>
                  <Select label={t('vtype')} value={vtype} onValueChange={setVtype} options={VEHICLES.map((c) => ({ value: c, label: t(`vehicles.${c}`) }))} />
                  <Select label={t('vcolor')} value={vcolor} onValueChange={setVcolor} options={COLORS.map((c) => ({ value: c, label: color(c) }))} />
                </>
              )}
              <Select label={tg('camera')} value={camera} onValueChange={setCamera} options={[{ value: 'all', label: tg('allCameras') }, ...(cams.data ?? []).map((c) => ({ value: c.id ?? '', label: c.name ?? '' }))]} />
              <Select label={t('when')} value={win} onValueChange={(v) => setWin(v as typeof win)} options={WINDOWS.map((w) => ({ value: w, label: t(`windows.${w}`) }))} />
              <Button type="submit" loading={search.isPending} data-testid="appearance-search">
                <Search aria-hidden />
                {tg('search')}
              </Button>
            </form>
          </CardContent>
        </Card>
        <section aria-label={t('results')} aria-busy={search.isPending}>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {search.data ? t('found', { count: results.length, ms: fmt.num(search.data.took_ms / 1000, { maximumFractionDigits: 1 }) }) : t('start')}
            </p>
            <Button size="sm" variant="secondary" disabled={!chosen.length || !gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => setToCase(true)}>
              <FolderPlus aria-hidden />
              {t('addToCase', { count: chosen.length })}
            </Button>
          </div>
          {search.error ? (
            <Card><MonError error={search.error} onRetry={() => search.mutate()} /></Card>
          ) : search.isPending ? (
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <li key={i}><Skeleton className="aspect-[3/4] rounded-lg" /></li>)}</ul>
          ) : !search.data ? (
            <Card><EmptyState icon={kind === 'person' ? <PersonStanding /> : <Car />} title={t('startTitle')} description={t('startHint')} /></Card>
          ) : results.length === 0 ? (
            <Card><EmptyState icon={<Search />} title={t('none')} description={t('noneHint')} /></Card>
          ) : (
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4" data-testid="appearance-results">
              {results.map((r) => (
                <li key={r.track_id}>
                  <ResultCard r={r} picked={picked.has(r.track_id)} onToggle={() => toggle(r.track_id)} camera={names.camera(r.camera_id)} />
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {toCase ? <AddToCase results={chosen} onClose={() => setToCase(false)} onDone={() => { setPicked(new Set()); setToCase(false); }} onError={(e) => { noteWriteError(e); toast.error(errMsg(e)); }} /> : null}
    </>
  );
}

function ResultCard({ r, picked, onToggle, camera }: { r: Result; picked: boolean; onToggle: () => void; camera: string }) {
  const t = useTranslations('appearance');
  const fmt = useFmt();
  return (
    <Card className={cn('overflow-hidden transition-shadow', picked && 'ring-2 ring-primary')}>
      <div className="relative">
        <SignedImg src={r.snapshot_url} alt={t('crop', { camera, time: fmt.time(r.at) })} className="aspect-[4/3] w-full object-cover" />
        <span className="absolute start-2 top-2 rounded bg-black/70 px-1.5 py-0.5 text-2xs font-medium text-white tabular-nums">{fmt.pct(r.score)}</span>
        <label className="absolute end-2 top-2 grid size-7 place-items-center rounded bg-black/60">
          <Checkbox checked={picked} onCheckedChange={onToggle} aria-label={t('pick', { camera, time: fmt.time(r.at) })} />
        </label>
      </div>
      <div className="grid gap-1 p-2.5 text-xs">
        <p className="truncate font-medium">{camera}</p>
        <p className="text-muted-foreground tabular-nums">{fmt.dateTime(r.at)}</p>
        <div className="flex flex-wrap gap-1">
          {Object.entries(r.attributes).slice(0, 3).map(([k, v]) => <Badge key={k} size="sm" tone="outline">{v}</Badge>)}
        </div>
        {r.event_id ? <Link href={`/events/${r.event_id}`} className="font-medium text-primary hover:underline">{t('openEvent')}</Link> : null}
      </div>
    </Card>
  );
}

function AddToCase({ results, onClose, onDone, onError }: { results: Result[]; onClose: () => void; onDone: () => void; onError: (e: unknown) => void }) {
  const t = useTranslations('appearance');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const names = useNames();
  const cases = useCases();
  const open = useMemo(() => (cases.data ?? []).filter((c) => c.status !== 'closed'), [cases.data]);
  const [caseId, setCaseId] = useState<string | undefined>();
  const m = useMutation({
    mutationFn: () =>
      addTimeline({
        incident_id: caseId!,
        kind: 'note',
        internal: true,
        body: [t('noteHeader', { count: results.length }), ...results.map((r) => `• ${names.camera(r.camera_id)} ${fmt.dateTime(r.at)} (${fmt.pct(r.score)})${r.event_id ? ` /events/${r.event_id}` : ''}`)].join('\n'),
      }),
    onSuccess: () => {
      toast.success(t('added'));
      onDone();
    },
    onError,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('addToCase', { count: results.length })} description={t('addHint')} />
        <Select label={t('case')} value={caseId} onValueChange={setCaseId} placeholder={t('pickCase')} options={open.map((c) => ({ value: c.id ?? '', label: c.title ?? '' }))} />
        <Link href="/incidents/new" className="text-xs font-medium text-primary hover:underline">{t('newCase')}</Link>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button loading={m.isPending} disabled={!caseId} onClick={() => m.mutate()}>{t('add')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
