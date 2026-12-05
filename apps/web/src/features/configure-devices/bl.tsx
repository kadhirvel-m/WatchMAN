'use client';
/**
 * Backlog device screens: BL-13 sirens & talk-down (outputs grid, verified test trigger with cooldown,
 * bilingual message library), BL-25 packing stations (editable station list with clip window chart) and
 * BL-40 edge boxes (fleet health, offline queue, SMS fallback).
 */
import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { z } from 'zod';
import { Cpu, HardDriveUpload, Megaphone, PackageCheck, Play, Plus, Radio as RadioIcon, Siren, Trash2, Volume2, Wifi } from 'lucide-react';
import { post, put } from '@/lib/api/client';
import { isPlayableStream } from '@/features/monitor-shared/format';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { StackedBarChart } from '@/components/ds/charts';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useCameraList, useDeterrenceMessages, useDeterrenceOutputs, useEdgeBoxes, usePackingStations, useSiteList, type DeterrenceMessage, type DeterrenceOutput, type PackingStations } from '@/features/configure-shared/queries';
import { AccessBanner, formatBytes, isNotImplemented, Notice, PageSkeleton, SaveBar, Section, StatusBadge, useWriteAccess } from '@/features/configure-shared/ui';

// ---------------------------------------------------------------------------------------------------
// BL-13 deterrence
// ---------------------------------------------------------------------------------------------------
interface OutRow { id: string; name: string; kind: DeterrenceOutput['kind']; site: string; status: string; auto: boolean; cooldown: number; last: string | null; out: DeterrenceOutput }

export function Deterrence() {
  const t = useTranslations('deterrence');
  const tc = useTranslations('cfgCommon');
  const locale = useLocale();
  const access = useWriteAccess('emergency:trigger');
  const outputs = useDeterrenceOutputs();
  const messages = useDeterrenceMessages();
  const sites = useSiteList();
  const [testing, setTesting] = useState<DeterrenceOutput | null>(null);
  const [lang, setLang] = useState<'all' | 'en' | 'ta'>('all');
  const rows = useMemo<OutRow[]>(() => (outputs.data ?? []).map((o) => ({ id: o.id, name: o.name, kind: o.kind, site: sites.data?.find((s) => s.id === o.site_id)?.name ?? '—', status: o.status, auto: o.auto_trigger, cooldown: o.cooldown_s, last: o.last_triggered_at ?? null, out: o })), [outputs.data, sites.data]);
  const h = useMemo(() => gridColumnHelper<OutRow>(), []);
  const columns = useMemo(() => [
    h.accessor('name', { id: 'name', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
    h.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => <span className="text-xs">{t(`kinds.${c.getValue()}`)}</span> }),
    h.accessor('site', { id: 'site', filterFn: 'inSet' }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue() === 'ok' ? 'online' : c.getValue()} label={t(`status.${c.getValue()}`)} size="sm" /> }),
    h.accessor('auto', { id: 'auto', cell: (c) => (c.getValue() ? <Badge tone="info" size="sm">{t('autoOn')}</Badge> : <span className="text-xs text-faint">{t('manualOnly')}</span>) }),
    h.accessor('cooldown', { id: 'cooldown', cell: (c) => <span className="tabular text-xs">{tc('dur.s', { n: c.getValue() })}</span> }),
    h.accessor('last', { id: 'last', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="relative" className="text-xs" /> : <span className="text-xs text-faint">{tc('never')}</span>) }),
    h.display({ id: 'actions', cell: (c) => (access.allowed ? <Button size="xs" variant="secondary" onClick={(e) => { e.stopPropagation(); setTesting(c.row.original.out); }} disabled={c.row.original.status === 'offline'} aria-label={t('testNamed', { name: c.row.original.name })} data-testid="deterrence-test"><Play aria-hidden />{tc('test')}</Button> : null) }),
  ], [h, t, tc, access.allowed]);
  const info: Record<string, GridColumnInfo<OutRow>> = { name: { label: tc('name'), pinned: true }, kind: { label: t('kind') }, site: { label: tc('site') }, status: { label: tc('status') }, auto: { label: t('auto') }, cooldown: { label: t('cooldown'), align: 'end' }, last: { label: t('last'), align: 'end' }, actions: { label: tc('actions'), align: 'end', csv: () => '' } };
  const msgs = (messages.data ?? []).filter((m) => lang === 'all' || m.language === lang);
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <AccessBanner reason={access.reason} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.outputs')} value={rows.length} icon={<Siren />} loading={outputs.isPending} />
        <Stat label={t('kpi.online')} value={rows.filter((r) => r.status === 'ok').length} icon={<Wifi />} loading={outputs.isPending} emphasis={rows.some((r) => r.status === 'offline') ? 'warning' : 'good'} />
        <Stat label={t('kpi.auto')} value={rows.filter((r) => r.auto).length} hint={t('kpi.autoHint')} loading={outputs.isPending} />
        <Stat label={t('kpi.messages')} value={messages.data?.length ?? 0} icon={<Megaphone />} loading={messages.isPending} />
      </div>
      <Notice tone="info" className="mb-4">{t('verifiedNote')}</Notice>
      <DataGrid data={rows} columns={columns} info={info} getRowId={(r) => r.id} label={t('outputs')} urlKey="det" csvName="deterrence-outputs" loading={outputs.isPending} error={outputs.error} onRetry={() => void outputs.refetch()} emptyTitle={t('empty')} emptyDescription={t('emptyHint')}
        facets={[{ columnId: 'kind', label: t('kind'), options: (['dvr_alarm_out', 'ip_speaker', 'sip_horn', 'strobe'] as const).map((k) => ({ value: k, label: t(`kinds.${k}`) })) }, { columnId: 'status', label: tc('status'), options: (['ok', 'offline', 'unknown'] as const).map((k) => ({ value: k, label: t(`status.${k}`) })) }]} />
      <Section title={t('library')} description={t('libraryHint')} className="mt-4" actions={
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl value={lang} onValueChange={(v) => setLang(v as 'all' | 'en' | 'ta')} label={t('language')} options={[{ value: 'all', label: tc('all') }, { value: 'en', label: 'English' }, { value: 'ta', label: 'தமிழ்' }]} />
          <Button size="xs" variant="secondary" disabled title={t('uploadUnavailable')} aria-describedby="upload-note"><HardDriveUpload aria-hidden />{t('upload')}</Button>
        </div>
      }>
        <p id="upload-note" className="mb-3 text-xs text-muted-foreground">{t('uploadUnavailable')}</p>
        {messages.isPending ? <PageSkeleton cards={1} /> : messages.error ? <ErrorState compact error={messages.error} onRetry={() => void messages.refetch()} /> : !msgs.length ? <EmptyState compact title={t('noMessages')} /> : (
          <ul className="grid gap-2 sm:grid-cols-2" data-testid="talkdown-messages">
            {msgs.map((m) => <MessageItem key={m.id} m={m} locale={locale} />)}
          </ul>
        )}
      </Section>
      {testing ? <TriggerDialog output={testing} messages={messages.data ?? []} onClose={() => setTesting(null)} /> : null}
    </>
  );
}

function MessageItem({ m, locale }: { m: DeterrenceMessage; locale: string }) {
  const t = useTranslations('deterrence');
  const label = (locale === 'ta' && m.name.ta) || m.name.en;
  return (
    <li className="flex items-center gap-3 rounded-lg border border-border p-3">
      <Volume2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm" lang={m.language}>{label}</p>
        <p className="text-xs text-muted-foreground">{m.language === 'ta' ? 'தமிழ்' : 'English'} · {t('seconds', { s: m.duration_s.toFixed(1) })}{m.builtin ? ` · ${t('builtin')}` : ''}</p>
      </div>
      {/* Only signed https media (never the demo placeholders, which the CSP media-src rightly refuses). */}
      {isPlayableStream(m.audio_url) ? <audio controls preload="none" src={m.audio_url ?? undefined} className="h-8 w-36 max-w-full" aria-label={t('play', { name: label })} /> : null}
    </li>
  );
}

const triggerSchema = z.object({ reason: z.string().trim().min(5, 'reason'), duration_s: z.number().int().min(3, 'duration').max(60, 'duration') });

function TriggerDialog({ output, messages, onClose }: { output: DeterrenceOutput; messages: DeterrenceMessage[]; onClose: () => void }) {
  const t = useTranslations('deterrence');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const speaker = output.kind === 'ip_speaker' || output.kind === 'sip_horn';
  const [msg, setMsg] = useState(messages[0]?.id ?? '');
  const [reason, setReason] = useState('');
  const [dur, setDur] = useState(10);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ status: string; until?: string | null } | null>(null);
  const fire = useMutation({
    mutationFn: () => post('/deterrence/outputs/{id}/trigger', { params: { id: output.id }, body: { reason: reason.trim(), duration_s: dur, ...(speaker && msg ? { message_id: msg } : {}) } }),
    onSuccess: (r) => { setResult({ status: r.status, until: r.cooldown_until ?? null }); void qc.invalidateQueries({ queryKey: ['deterrence'] }); },
    onError: (e) => (isNotImplemented(e) ? setResult({ status: 'unavailable' }) : toast.error(errMsg(e))),
  });
  const submit = () => {
    const p = triggerSchema.safeParse({ reason, duration_s: dur });
    if (!p.success) return setErrors(Object.fromEntries(p.error.issues.map((i) => [String(i.path[0]), t(`errors.${i.message}`)])));
    setErrors({});
    fire.mutate();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('testTitle', { name: output.name })} description={t('testHint')} />
        {result ? (
          <div className="grid gap-3" data-testid="trigger-result">
            {result.status === 'sent' ? <Notice tone="success">{t('sent')}{result.until ? <> {t('cooldownUntil')} <Time value={result.until} mode="time" /></> : null}</Notice>
              : result.status === 'cooldown' ? <Notice tone="warning">{t('inCooldown')}</Notice>
              : result.status === 'unavailable' ? <Notice tone="info">{tc('notImplemented')}</Notice>
              : <Notice tone="danger">{t('failed')}</Notice>}
            <DialogFooter><Button onClick={onClose}>{tc('close')}</Button></DialogFooter>
          </div>
        ) : (
          <form noValidate className="grid gap-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            {speaker ? <Field label={t('message')}>{(p) => <Select id={p.id} value={msg} onValueChange={setMsg} options={messages.map((m) => ({ value: m.id, label: `${m.name.en}${m.language === 'ta' ? ' (தமிழ்)' : ''}` }))} className="w-full" />}</Field> : null}
            <Field label={t('duration')} error={errors.duration_s}>{(p) => <Input {...p} type="number" min={3} max={60} value={dur} onChange={(e) => setDur(Number(e.target.value))} trailing="s" />}</Field>
            <Field label={tc('reasonLabel')} hint={tc('reasonHint')} error={errors.reason}>{(p) => <Textarea {...p} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} data-testid="trigger-reason" />}</Field>
            <DialogFooter><Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button><Button type="submit" variant="destructive" loading={fire.isPending} data-testid="trigger-confirm"><Siren aria-hidden />{t('fire')}</Button></DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------
// BL-25 packing stations
// ---------------------------------------------------------------------------------------------------
type Station = PackingStations['stations'][number];
export function stationIssues(rows: readonly Station[]): Record<string, 'name' | 'camera' | 'dupCamera' | 'pre' | 'post'> {
  const out: Record<string, 'name' | 'camera' | 'dupCamera' | 'pre' | 'post'> = {};
  rows.forEach((r, i) => {
    if (r.name.trim().length < 2) out[r.id] = 'name';
    else if (!r.camera_id) out[r.id] = 'camera';
    else if (rows.some((o, j) => j < i && o.camera_id === r.camera_id)) out[r.id] = 'dupCamera';
    else if (!(r.pre_s >= 0 && r.pre_s <= 60)) out[r.id] = 'pre';
    else if (!(r.post_s >= 5 && r.post_s <= 300)) out[r.id] = 'post';
  });
  return out;
}

export function PackingStationsView() {
  const q = usePackingStations();
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return <PackingEditor key={q.data.updated_at ?? ''} data={q.data} />;
}

function PackingEditor({ data }: { data: PackingStations }) {
  const t = useTranslations('packing');
  const tc = useTranslations('cfgCommon');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const access = useWriteAccess('cameras:write');
  const sites = useSiteList();
  const cams = useCameraList();
  const [rows, setRows] = useState<Station[]>(data.stations);
  const issues = stationIssues(rows);
  const dirty = JSON.stringify(rows) !== JSON.stringify(data.stations);
  const save = useMutation({
    mutationFn: () => put('/packing-stations', { body: { stations: rows.map(({ scanner_agent_status: _s, ...r }) => ({ ...r, name: r.name.trim() })) } }),
    onSuccess: () => { toast.success(t('saved')); void qc.invalidateQueries({ queryKey: ['packing-stations'] }); },
    onError: (e) => toast.error(isNotImplemented(e) ? tc('notImplemented') : errMsg(e)),
  });
  const upd = (id: string, p: Partial<Station>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));
  const dis = !access.allowed;
  const chart = rows.map((r) => ({ label: r.name || '—', pre: r.pre_s, post: r.post_s }));
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={!dis ? <Button onClick={() => setRows((rs) => [...rs, { id: crypto.randomUUID(), name: '', site_id: sites.data?.[0]?.id ?? '', camera_id: '', pre_s: 10, post_s: 120, scanner_agent_status: 'unknown' }])} data-testid="add-station"><Plus aria-hidden />{t('add')}</Button> : undefined} />
      <AccessBanner reason={access.reason} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Stat label={t('kpi.stations')} value={rows.length} icon={<PackageCheck />} />
        <Stat label={t('kpi.scannerOffline')} value={rows.filter((r) => r.scanner_agent_status === 'offline').length} icon={<RadioIcon />} emphasis={rows.some((r) => r.scanner_agent_status === 'offline') ? 'danger' : undefined} />
        <Stat label={t('kpi.avgClip')} value={rows.length ? tc('dur.s', { n: Math.round(rows.reduce((a, r) => a + r.pre_s + r.post_s, 0) / rows.length) }) : '—'} />
      </div>
      {rows.some((r) => r.scanner_agent_status === 'offline') ? <Notice tone="warning" className="mb-4">{t('offlineNote')}</Notice> : null}
      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_320px]">
        <Section title={t('stations')} description={t('stationsHint')} testId="packing-stations">
          {!rows.length ? <EmptyState compact title={t('empty')} description={t('emptyHint')} /> : (
            <ul className="grid gap-3">
              {rows.map((r) => {
                const siteCams = (cams.data ?? []).filter((c) => c.site_id === r.site_id);
                const issue = issues[r.id];
                return (
                  <li key={r.id} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-[1.2fr_1fr_1.2fr_90px_90px_auto] xl:items-end">
                    <Field label={tc('name')} error={issue === 'name' ? t('errors.name') : undefined}>{(p) => <Input {...p} value={r.name} onChange={(e) => upd(r.id, { name: e.target.value })} disabled={dis} placeholder={t('namePlaceholder')} />}</Field>
                    <Field label={tc('site')}>{(p) => <Select id={p.id} value={r.site_id} onValueChange={(s) => upd(r.id, { site_id: s, camera_id: '' })} disabled={dis} options={(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))} className="w-full" />}</Field>
                    <Field label={tc('camera')} error={issue === 'camera' || issue === 'dupCamera' ? t(`errors.${issue}`) : undefined}>{(p) => <Select id={p.id} value={r.camera_id || '__none'} onValueChange={(c) => upd(r.id, { camera_id: c === '__none' ? '' : c })} disabled={dis} options={[{ value: '__none', label: t('pickCamera') }, ...siteCams.map((c) => ({ value: c.id ?? '', label: c.name ?? '' }))]} className="w-full" />}</Field>
                    <Field label={t('pre')} error={issue === 'pre' ? t('errors.pre') : undefined}>{(p) => <Input {...p} type="number" min={0} max={60} value={r.pre_s} onChange={(e) => upd(r.id, { pre_s: Number(e.target.value) })} disabled={dis} />}</Field>
                    <Field label={t('post')} error={issue === 'post' ? t('errors.post') : undefined}>{(p) => <Input {...p} type="number" min={5} max={300} value={r.post_s} onChange={(e) => upd(r.id, { post_s: Number(e.target.value) })} disabled={dis} />}</Field>
                    <div className="flex items-center gap-2 xl:pb-1">
                      <StatusBadge status={r.scanner_agent_status === 'online' ? 'online' : r.scanner_agent_status} label={t(`scanner.${r.scanner_agent_status}`)} size="sm" />
                      {!dis ? <Button size="xs" variant="ghost" aria-label={t('remove', { name: r.name || '—' })} onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}><Trash2 aria-hidden /></Button> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
        <Section title={t('clipWindow')} description={t('clipWindowHint')}>
          <StackedBarChart data={chart} label={t('clipWindow')} height={200} emptyText={t('empty')} series={[{ key: 'pre', label: t('pre'), color: 'var(--chart-2)' }, { key: 'post', label: t('post'), color: 'var(--chart-1)' }]} />
        </Section>
      </div>
      <SaveBar dirty={dirty} saving={save.isPending} disabled={dis || Object.keys(issues).length > 0} onReset={() => setRows(data.stations)} onSave={() => save.mutate()} />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// BL-40 edge boxes
// ---------------------------------------------------------------------------------------------------
interface BoxRow { id: string; serial: string; model: string; site: string; status: string; version: string; seen: string | null; queueEvents: number; queueBytes: number; gpu: number | null; sms: boolean }

export function EdgeBoxes() {
  const t = useTranslations('edgeBoxes');
  const tc = useTranslations('cfgCommon');
  const q = useEdgeBoxes();
  const sites = useSiteList();
  const rows = useMemo<BoxRow[]>(() => (q.data ?? []).map((b) => ({ id: b.id, serial: b.serial, model: b.model, site: sites.data?.find((s) => s.id === b.site_id)?.name ?? '—', status: b.status, version: b.version ?? '—', seen: b.last_seen_at ?? null, queueEvents: b.queue_events, queueBytes: b.queue_bytes, gpu: b.gpu_util_pct ?? null, sms: b.sms_fallback })), [q.data, sites.data]);
  const versions = [...new Set(rows.map((r) => r.version))].sort();
  const latest = versions.at(-1);
  const h = useMemo(() => gridColumnHelper<BoxRow>(), []);
  const columns = useMemo(() => [
    h.accessor('serial', { id: 'serial', cell: (c) => <span className="grid"><span className="font-medium" dir="ltr">{c.getValue()}</span><span className="text-xs text-muted-foreground">{c.row.original.model}</span></span> }),
    h.accessor('site', { id: 'site', filterFn: 'inSet' }),
    h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue()} label={t(`status.${c.getValue()}`)} size="sm" /> }),
    h.accessor('queueEvents', { id: 'queueEvents', cell: (c) => <span className={`tabular ${c.getValue() ? 'text-warning' : ''}`}>{c.getValue()} · {formatBytes(c.row.original.queueBytes)}</span> }),
    h.accessor('gpu', { id: 'gpu', cell: (c) => <span className="tabular text-xs">{c.getValue() == null ? '—' : `${Math.round(c.getValue()!)}%`}</span> }),
    h.accessor('version', { id: 'version', filterFn: 'inSet', cell: (c) => <span className="flex items-center gap-1 text-xs" dir="ltr">{c.getValue()}{latest && c.getValue() !== latest && c.getValue() !== '—' ? <Badge tone="warning" size="sm">{t('update')}</Badge> : null}</span> }),
    h.accessor('sms', { id: 'sms', cell: (c) => <span className="text-xs">{c.getValue() ? t('smsOn') : t('smsOff')}</span> }),
    h.accessor('seen', { id: 'seen', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="relative" className="text-xs" /> : <span className="text-xs text-faint">{tc('never')}</span>) }),
  ], [h, t, tc, latest]);
  const info: Record<string, GridColumnInfo<BoxRow>> = { serial: { label: t('serial'), pinned: true }, site: { label: tc('site') }, status: { label: tc('status') }, queueEvents: { label: t('queue'), align: 'end' }, gpu: { label: t('gpu'), align: 'end' }, version: { label: t('version') }, sms: { label: t('sms') }, seen: { label: t('seen'), align: 'end' } };
  const chart = rows.map((r) => ({ label: r.serial.slice(-6), events: r.queueEvents }));
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.boxes')} value={rows.length} icon={<Cpu />} loading={q.isPending} />
        <Stat label={t('kpi.offline')} value={rows.filter((r) => r.status === 'offline').length} loading={q.isPending} emphasis={rows.some((r) => r.status === 'offline') ? 'danger' : undefined} />
        <Stat label={t('kpi.queued')} value={rows.reduce((a, r) => a + r.queueEvents, 0)} hint={formatBytes(rows.reduce((a, r) => a + r.queueBytes, 0))} loading={q.isPending} />
        <Stat label={t('kpi.sms')} value={`${rows.filter((r) => r.sms).length}/${rows.length}`} hint={t('kpi.smsHint')} loading={q.isPending} />
      </div>
      {rows.some((r) => r.status === 'offline' && r.queueEvents) ? <Notice tone="warning" className="mb-4">{t('offlineQueue')}</Notice> : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <DataGrid data={rows} columns={columns} info={info} getRowId={(r) => r.id} label={t('title')} urlKey="edge" csvName="edge-boxes" loading={q.isPending} error={q.error} onRetry={() => void q.refetch()} emptyTitle={t('empty')} emptyDescription={t('emptyHint')}
          facets={[{ columnId: 'status', label: tc('status'), options: (['online', 'syncing', 'offline'] as const).map((s) => ({ value: s, label: t(`status.${s}`) })) }]} />
        <Section title={t('queueChart')} description={t('queueChartHint')}>
          <StackedBarChart data={chart} label={t('queueChart')} height={200} loading={q.isPending} emptyText={t('noQueue')} series={[{ key: 'events', label: t('events'), color: 'var(--chart-high)' }]} />
        </Section>
      </div>
    </>
  );
}
