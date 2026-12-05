'use client';
/**
 * Recorders (DVR/NVR): list with health facets, add wizard (connection chooser A connector / B port-forward
 * with risk acknowledgement / C fibre, LAN discovery, step-checked test, channel import with partial
 * failures, resumable draft), detail (status, credentials rotation, settings with If-Match, cameras, escrow
 * BL-01, delete with typed confirm) and recorder health (BL-02: HDDs, recording gaps, clock drift).
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations, useFormatter } from 'next-intl';
import {
  Cable, Check, CircleAlert, CircleCheck, Clock, HardDrive, KeyRound, Loader2, Network, Plus, Radar, RefreshCw, ShieldAlert, Trash2, Vault, Wifi, X,
} from 'lucide-react';
import { ApiError, del, patch, post } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import { RECORDER_VENDORS, type RecorderVendor } from '@/lib/api/types';
import { cn, formatPaise } from '@/lib/utils';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Checkbox, Radio, RadioGroup } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Progress, Stepper } from '@/components/ds/progress';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { useCameraList, useEscrow, useRecorder, useRecorderHealth, useRecorders, useSiteList } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, ifMatch, isConflict, KeyValues, LinkButton, PageSkeleton, Section, StatusBadge, useNowMs, useUrlTab, useWriteAccess, WriteGuard } from '@/features/configure-shared/ui';

type Recorder = NonNullable<ReturnType<typeof useRecorder>['data']>;

function useStatusLabel() {
  const t = useTranslations('recorders');
  return (s: string | null | undefined) => (t.has(`status.${s}`) ? t(`status.${s}`) : (s ?? t('status.unknown')));
}

// ---------------------------------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------------------------------
interface Row {
  id: string;
  name: string;
  site: string;
  vendor: string;
  model: string;
  host: string;
  channels: number;
  cameras: number;
  status: string;
  drift: number;
  seen: string | null;
  authFailures: number;
}

export function RecordersList() {
  const t = useTranslations('recorders');
  const tc = useTranslations('cfgCommon');
  const tv = useTranslations('dvr.vendors');
  const router = useRouter();
  const label = useStatusLabel();
  const access = useWriteAccess('cameras:write');
  const recs = useRecorders();
  const sites = useSiteList();
  const cams = useCameraList();
  const rows = useMemo<Row[]>(
    () =>
      (recs.data ?? []).map((r) => ({
        id: r.id ?? '', name: r.name ?? '', site: sites.data?.find((s) => s.id === r.site_id)?.name ?? '—', vendor: r.vendor ?? 'generic', model: r.model ?? '', host: r.host ?? '',
        channels: r.channels ?? 0, cameras: (cams.data ?? []).filter((c) => c.recorder_id === r.id).length, status: r.status ?? 'unknown', drift: Math.round((r.clock_offset_ms ?? 0) / 1000),
        seen: r.last_seen_at ?? null, authFailures: r.auth_failures ?? 0,
      })),
    [recs.data, sites.data, cams.data],
  );
  const helper = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      helper.accessor('name', { id: 'name', cell: (c) => (
        <Link href={`/recorders/${c.row.original.id}`} className="grid min-w-0 hover:underline" onClick={(e) => e.stopPropagation()}>
          <span className="truncate font-medium">{c.getValue()}</span>
          <span className="truncate text-[11px] text-muted-foreground">{tv.has(c.row.original.vendor) ? tv(c.row.original.vendor) : c.row.original.vendor} {c.row.original.model}</span>
        </Link>
      ) }),
      helper.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue()} label={label(c.getValue())} size="sm" /> }),
      helper.accessor('site', { id: 'site', filterFn: 'inSet' }),
      helper.accessor('cameras', { id: 'cameras', cell: (c) => <span className="tabular text-xs">{t('channelsUsed', { used: c.getValue(), total: c.row.original.channels })}</span> }),
      helper.accessor('drift', { id: 'drift', cell: (c) => (Math.abs(c.getValue()) >= 60 ? <Badge tone="warning" size="sm"><Clock aria-hidden className="size-3" />{t('driftS', { s: c.getValue() })}</Badge> : <span className="text-xs text-muted-foreground tabular">{t('driftS', { s: c.getValue() })}</span>) }),
      helper.accessor('host', { id: 'host', cell: (c) => <span className="font-mono text-xs">{c.getValue()}</span> }),
      helper.accessor('seen', { id: 'seen', cell: (c) => <Time value={c.getValue()} mode="relative" className="text-xs text-muted-foreground" /> }),
    ],
    [helper, t, tv, label],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    name: { label: tc('name'), pinned: true },
    status: { label: tc('status') },
    site: { label: tc('site') },
    cameras: { label: t('cols.channels'), csv: (r) => `${r.cameras}/${r.channels}` },
    drift: { label: t('cols.drift'), align: 'end' },
    host: { label: t('cols.host') },
    seen: { label: t('cols.seen'), align: 'end' },
  };
  const attention = rows.filter((r) => r.status !== 'online').length;
  return (
    <>
      <PageHeader
        title={t('listTitle')}
        description={t('listSubtitle')}
        actions={<WriteGuard reason={access.reason}>{(d) => (d ? <Button disabled><Plus aria-hidden />{t('add')}</Button> : <LinkButton href="/recorders/new" variant="primary" size="md" data-testid="add-recorder"><Plus aria-hidden />{t('add')}</LinkButton>)}</WriteGuard>}
      />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.total')} value={rows.length} icon={<HardDrive />} loading={recs.isPending} />
        <Stat label={t('kpi.attention')} value={attention} icon={<CircleAlert />} loading={recs.isPending} emphasis={attention ? 'warning' : undefined} />
        <Stat label={t('kpi.channels')} value={`${rows.reduce((a, r) => a + r.cameras, 0)}/${rows.reduce((a, r) => a + r.channels, 0)}`} icon={<Cable />} loading={recs.isPending} />
        <Stat label={t('kpi.drift')} value={rows.filter((r) => Math.abs(r.drift) >= 60).length} icon={<Clock />} loading={recs.isPending} />
      </div>
      {rows.some((r) => r.status === 'auth_failed') ? <Banner kind="readonly" className="mb-4 rounded-lg border" data-testid="auth-failed-banner">{t('authFailedBanner')}</Banner> : null}
      <DataGrid
        data={rows}
        columns={columns}
        info={info}
        getRowId={(r) => r.id}
        label={t('listTitle')}
        urlKey="rec"
        csvName="recorders"
        loading={recs.isPending}
        error={recs.error}
        onRetry={() => void recs.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        searchPlaceholder={t('search')}
        onRowClick={(r) => router.push(`/recorders/${r.id}`)}
        facets={[
          { columnId: 'status', label: tc('status'), options: [...new Set(rows.map((r) => r.status))].map((s) => ({ value: s, label: label(s) })) },
          { columnId: 'site', label: tc('site'), options: [...new Set(rows.map((r) => r.site))].map((s) => ({ value: s, label: s })) },
        ]}
      />
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Add wizard
// ---------------------------------------------------------------------------------------------------
type Conn = 'connector' | 'port_forward' | 'direct_fibre';
interface Draft {
  site_id: string;
  conn: Conn;
  risk: boolean;
  vendor: RecorderVendor;
  name: string;
  host: string;
  rtsp_port: number;
  http_port: number;
  channels: number;
  username: string;
}
const DRAFT_KEY = 'wm.recorder-draft';
const STEPS = ['connection', 'details', 'test', 'channels'] as const;
type TestResult = { ok?: boolean; error_code?: string | null; message?: string | null; latency_ms?: number | null; channels_detected?: number | null; codec?: string | null; resolution?: string | null; result?: { server?: string; reachable?: boolean; auth_ok?: boolean } };

function loadDraft(): Partial<Draft> {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '{}') as Partial<Draft>;
  } catch {
    return {};
  }
}

export function RecorderNew() {
  const t = useTranslations('recorders');
  const td = useTranslations('dvr');
  const tc = useTranslations('cfgCommon');
  const errMsg = useErrorMessage();
  const router = useRouter();
  const qc = useQueryClient();
  const params = useSearchParams();
  const sites = useSiteList();
  const access = useWriteAccess('cameras:write');
  const [step, setStep] = useState(0);
  const [d, setD] = useState<Draft>({ site_id: params.get('site') ?? '', conn: 'connector', risk: false, vendor: 'dahua', name: '', host: '', rtsp_port: 554, http_port: 80, channels: 8, username: 'admin' });
  const [password, setPassword] = useState('');
  const [resumed, setResumed] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [cidr, setCidr] = useState('');
  const [created, setCreated] = useState<Recorder | null>(null);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [importResult, setImportResult] = useState<{ ok: number; failed: { ch: number; msg: string }[] } | null>(null);

  useEffect(() => {
    const saved = loadDraft();
    if (saved.host || saved.site_id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore the wizard draft after mount (sessionStorage is client-only)
      setD((x) => ({ ...x, ...saved }));
      setResumed(true);
    }
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    } catch {
      /* storage blocked */
    }
  }, [d]);
  useEffect(() => {
    const s = sites.data?.find((x) => x.id === d.site_id);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- default the connection method from the site once its data arrives
    if (s?.connection_mode && !resumed) setD((x) => ({ ...x, conn: s.connection_mode as Conn }));
  }, [d.site_id, sites.data, resumed]);

  const set = (p: Partial<Draft>) => {
    setD((x) => ({ ...x, ...p }));
    setTest(null);
  };
  const hostOk = /^[A-Za-z0-9.:-]{1,253}$/.test(d.host);
  const step0Ok = !!d.site_id && (d.conn !== 'port_forward' || d.risk);
  const step1Ok = hostOk && d.name.trim().length > 0 && d.username.length > 0 && password.length > 0 && d.channels >= 1 && d.channels <= 256;

  const runTest = useMutation({
    mutationFn: () => post('/recorders/test', { body: { site_id: d.site_id, vendor: d.vendor, host: d.host, rtsp_port: d.rtsp_port, credentials: { username: d.username, password } } }) as Promise<TestResult>,
    onSuccess: (r) => {
      setTest(r);
      if (r.channels_detected) setD((x) => ({ ...x, channels: r.channels_detected ?? x.channels }));
    },
    onError: (e) => setTest({ ok: false, error_code: e instanceof ApiError && e.status === 422 ? 'refused' : 'other', message: errMsg(e) }),
  });
  const discover = useMutation({
    mutationFn: () => post('/recorders/discover', { body: { site_id: d.site_id, ...(cidr ? { cidr } : { hosts: [d.host || '10.8.0.30'] }) } }),
    onError: (e) => toast.error(errMsg(e)),
  });
  const create = useMutation({
    mutationFn: () => post('/recorders', { body: { site_id: d.site_id, name: d.name.trim(), vendor: d.vendor, host: d.host, rtsp_port: d.rtsp_port, http_port: d.http_port, channels: d.channels, credentials: { username: d.username, password }, ...(test?.result?.server ? { model: test.result.server } : {}) } }),
    onSuccess: (r) => {
      setCreated(r);
      setPassword('');
      setPicked(Object.fromEntries(Array.from({ length: Math.min(d.channels, 16) }, (_, i) => [i + 1, td('defaultName', { n: i + 1 })])));
      setStep(3);
      try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
      void qc.invalidateQueries({ queryKey: ['recorders'] });
    },
    onError: (e) => toast.error(e instanceof ApiError && e.status === 422 ? (e.problem.detail ?? errMsg(e)) : errMsg(e)),
  });
  const importCams = useMutation({
    mutationFn: async () => {
      const failed: { ch: number; msg: string }[] = [];
      let ok = 0;
      for (const [ch, name] of Object.entries(picked)) {
        try {
          await post('/cameras', { body: { site_id: d.site_id, recorder_id: created?.id ?? null, channel: Number(ch), name: name.trim() || td('defaultName', { n: ch }), analysis_enabled: true } });
          ok++;
        } catch (e) {
          failed.push({ ch: Number(ch), msg: errMsg(e) });
        }
      }
      return { ok, failed };
    },
    onSuccess: (r) => {
      setImportResult(r);
      void qc.invalidateQueries({ queryKey: ['cameras'] });
      if (!r.failed.length) toast.success(t('imported', { count: r.ok }));
    },
  });

  const steps = STEPS.map((s) => ({ id: s, label: t(`steps.${s}`) }));
  const checks: { key: string; ok: boolean | null }[] = test
    ? [
        { key: 'reach', ok: test.result?.reachable ?? (test.error_code === 'unreachable' || test.error_code === 'timeout' ? false : !!test.ok) },
        { key: 'auth', ok: test.error_code === 'unreachable' || test.error_code === 'timeout' ? null : (test.result?.auth_ok ?? !!test.ok) },
        { key: 'stream', ok: test.ok ? true : test.error_code === 'auth_failed' ? null : false },
        { key: 'channels', ok: test.ok ? !!test.channels_detected : null },
      ]
    : [];

  return (
    <>
      <BackLink href="/recorders" label={t('back')} />
      <PageHeader title={t('newTitle')} description={t('newSubtitle')} />
      <AccessBanner reason={access.reason} />
      {resumed && step === 0 ? (
        <Banner kind="info" className="mb-4 rounded-lg border" action={<Button size="xs" variant="ghost" onClick={() => { setResumed(false); setD({ site_id: '', conn: 'connector', risk: false, vendor: 'dahua', name: '', host: '', rtsp_port: 554, http_port: 80, channels: 8, username: 'admin' }); }}>{t('startOver')}</Button>}>
          {t('resumed')}
        </Banner>
      ) : null}
      <div className="mb-5"><Stepper steps={steps} current={step} label={t('stepsLabel')} /></div>

      {step === 0 ? (
        <Section title={t('connTitle')} description={t('connHint')}>
          <div className="grid gap-4">
            <Field label={tc('site')}>
              {(p) => <Select id={p.id} value={d.site_id || undefined} placeholder={t('chooseSite')} onValueChange={(v) => set({ site_id: v })} options={(sites.data ?? []).filter((s) => s.status !== 'decommissioned').map((s) => ({ value: s.id!, label: s.name ?? '' }))} className="w-full max-w-md" />}
            </Field>
            <RadioGroup value={d.conn} onValueChange={(v) => set({ conn: v as Conn })} aria-label={t('connTitle')} className="grid gap-2 md:grid-cols-3">
              {(['connector', 'port_forward', 'direct_fibre'] as const).map((m, i) => (
                <label key={m} className={cn('flex cursor-pointer gap-3 rounded-xl border p-3', d.conn === m ? 'border-primary bg-accent' : 'border-border hover:border-border-strong')}>
                  <Radio value={m} className="mt-0.5" />
                  <span className="grid gap-1">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium">
                      <Badge tone="outline" size="sm">{String.fromCharCode(65 + i)}</Badge>
                      {m === 'connector' ? <Wifi className="size-4" aria-hidden /> : m === 'port_forward' ? <Network className="size-4" aria-hidden /> : <Cable className="size-4" aria-hidden />}
                      {t(`conn.${m}.title`)}
                    </span>
                    <span className="text-xs text-muted-foreground">{t(`conn.${m}.desc`)}</span>
                  </span>
                </label>
              ))}
            </RadioGroup>
            {d.conn === 'port_forward' ? (
              <div className="grid gap-2 rounded-xl border border-warning/40 bg-warning-bg p-3 text-[13px]" data-testid="recorder-risk">
                <p className="flex items-center gap-2 font-medium text-warning"><ShieldAlert className="size-4" aria-hidden />{t('risk.title')}</p>
                <p className="text-xs text-muted-foreground">{t('risk.body')}</p>
                <label className="flex items-start gap-2 text-xs"><Checkbox checked={d.risk} onCheckedChange={(v) => set({ risk: v === true })} className="mt-0.5" />{t('risk.ack')}</label>
              </div>
            ) : null}
            {d.conn === 'connector' ? <p className="text-xs text-muted-foreground">{t('conn.connectorNote')}</p> : null}
            {d.conn === 'direct_fibre' ? <p className="text-xs text-muted-foreground">{t('conn.fibreNote')}</p> : null}
            <div className="flex justify-end"><Button onClick={() => setStep(1)} disabled={!step0Ok || !access.allowed} data-testid="rec-next-1">{tc('next')}</Button></div>
          </div>
        </Section>
      ) : null}

      {step === 1 ? (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <Section title={t('detailsTitle')}>
            <div className="grid gap-4">
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-[13px] font-medium">{td('vendorQuestion')}</legend>
                <RadioGroup value={d.vendor} onValueChange={(v) => set({ vendor: v as RecorderVendor })} className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label={td('vendorQuestion')}>
                  {RECORDER_VENDORS.map((v) => (
                    <label key={v} className={cn('flex cursor-pointer items-center gap-2 rounded-lg border p-2.5 text-[13px]', d.vendor === v ? 'border-primary bg-accent' : 'border-border')}>
                      <Radio value={v} />{td(`vendors.${v}`)}
                    </label>
                  ))}
                </RadioGroup>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('fields.name')}>{(p) => <Input {...p} value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={t('placeholders.name')} maxLength={200} />}</Field>
                <Field label={td('host')} hint={d.conn === 'connector' ? t('hostHintConnector') : td('hostHint')} error={d.host && !hostOk ? t('errors.host') : undefined}>{(p) => <Input {...p} value={d.host} onChange={(e) => set({ host: e.target.value.trim() })} className="font-mono" placeholder="10.8.0.11" />}</Field>
                <Field label={td('port')}>{(p) => <Input {...p} type="number" min={1} max={65535} value={d.rtsp_port} onChange={(e) => set({ rtsp_port: Number(e.target.value) || 554 })} />}</Field>
                <Field label={t('fields.httpPort')}>{(p) => <Input {...p} type="number" min={1} max={65535} value={d.http_port} onChange={(e) => set({ http_port: Number(e.target.value) || 80 })} />}</Field>
                <Field label={t('fields.channels')}>{(p) => <Input {...p} type="number" min={1} max={256} value={d.channels} onChange={(e) => set({ channels: Math.max(1, Math.min(256, Number(e.target.value) || 1)) })} />}</Field>
                <div />
                <Field label={td('username')}>{(p) => <Input {...p} value={d.username} onChange={(e) => set({ username: e.target.value })} autoComplete="off" />}</Field>
                <Field label={td('password')} hint={td('credentialsNote')}>{(p) => <Input {...p} type="password" value={password} onChange={(e) => { setPassword(e.target.value); setTest(null); }} autoComplete="new-password" />}</Field>
              </div>
              <div className="flex justify-between gap-2">
                <Button variant="ghost" onClick={() => setStep(0)}>{tc('back')}</Button>
                <Button onClick={() => { setStep(2); runTest.mutate(); }} disabled={!step1Ok} data-testid="rec-next-2">{t('testAndContinue')}</Button>
              </div>
            </div>
          </Section>
          <Section title={t('discoverTitle')} description={t('discoverHint')} icon={<Radar />}>
            <div className="grid gap-2">
              <Field label={t('cidr')} hint={t('cidrHint')} error={cidr && !/^[0-9.]{7,15}\/(2[4-9]|3[0-2])$/.test(cidr) ? t('errors.cidr') : undefined}>{(p) => <Input {...p} value={cidr} onChange={(e) => setCidr(e.target.value.trim())} placeholder="192.168.1.0/24" className="font-mono" />}</Field>
              <Button variant="secondary" onClick={() => discover.mutate()} loading={discover.isPending} disabled={!d.site_id || (!!cidr && !/^[0-9.]{7,15}\/(2[4-9]|3[0-2])$/.test(cidr))} data-testid="rec-discover"><Radar aria-hidden />{t('scan')}</Button>
              {discover.data ? (
                <ul className="grid gap-1.5" aria-live="polite">
                  <li className="text-xs text-muted-foreground">{t('scanned', { scanned: discover.data.scanned, found: discover.data.found.length })}</li>
                  {discover.data.found.map((f) => (
                    <li key={`${f.host}:${f.port}`}>
                      <button type="button" onClick={() => set({ host: f.host, rtsp_port: f.port, ...(f.vendor_hint && (RECORDER_VENDORS as readonly string[]).includes(f.vendor_hint) ? { vendor: f.vendor_hint as RecorderVendor } : {}) })} className="flex w-full items-center gap-2 rounded-md border border-border p-2 text-start text-xs hover:bg-surface-2">
                        <span className="font-mono">{f.host}:{f.port}</span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground">{f.server ?? f.vendor_hint}</span>
                        <span className="tabular text-muted-foreground">{f.latency_ms} ms</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </Section>
        </div>
      ) : null}

      {step === 2 ? (
        <Section title={t('testTitle')} description={td('testIntro', { host: d.host })}>
          <ol className="grid gap-2" data-testid="rec-checks">
            {(runTest.isPending ? ['reach', 'auth', 'stream', 'channels'].map((key) => ({ key, ok: null as boolean | null })) : checks).map((c) => (
              <li key={c.key} className="flex items-center gap-2 text-[13px]">
                {runTest.isPending ? <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden /> : c.ok === true ? <CircleCheck className="size-4 text-success" aria-hidden /> : c.ok === false ? <X className="size-4 text-destructive" aria-hidden /> : <span className="size-4 rounded-full border border-border" aria-hidden />}
                <span>{t(`checks.${c.key}`)}</span>
                <span className="sr-only">{runTest.isPending ? tc('loading') : c.ok === true ? t('checkOk') : c.ok === false ? t('checkFail') : t('checkSkipped')}</span>
              </li>
            ))}
          </ol>
          {test && !runTest.isPending ? (
            test.ok ? (
              <p role="status" className="mt-4 rounded-lg bg-success-bg p-3 text-[13px] text-success" data-testid="rec-test-ok">{t('testOk', { model: test.result?.server ?? d.vendor, ms: test.latency_ms ?? 0, channels: test.channels_detected ?? d.channels })}</p>
            ) : (
              <div role="alert" className="mt-4 grid gap-1 rounded-lg border border-destructive/30 bg-destructive-muted p-3 text-[13px]">
                <p className="font-medium text-destructive">{td.has(`testErrors.${test.error_code}`) ? td(`testErrors.${test.error_code}`) : t('refused')}</p>
                <p>{td.has(`testHelp.${test.error_code}`) ? td(`testHelp.${test.error_code}`) : (test.message ?? '')}</p>
              </div>
            )
          ) : null}
          <div className="mt-4 flex flex-wrap justify-between gap-2">
            <Button variant="ghost" onClick={() => setStep(1)}>{tc('back')}</Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => runTest.mutate()} loading={runTest.isPending} disabled={!password}><RefreshCw aria-hidden />{t('retest')}</Button>
              <Button onClick={() => create.mutate()} loading={create.isPending} disabled={!test?.ok || !access.allowed} data-testid="rec-create">{t('create')}</Button>
            </div>
          </div>
          {!password ? <p className="mt-2 text-xs text-muted-foreground">{t('passwordAgain')}</p> : null}
        </Section>
      ) : null}

      {step === 3 && created ? (
        <Section title={t('channelsTitle', { name: created.name ?? '' })} description={t('channelsHint')}>
          {importResult ? (
            <div className="grid gap-3" role="status" data-testid="rec-import-result">
              <p className="text-[13px]">{t('imported', { count: importResult.ok })}</p>
              {importResult.failed.length ? (
                <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive-muted p-3 text-xs text-destructive">
                  <p className="font-medium">{t('importPartial', { count: importResult.failed.length })}</p>
                  <ul className="mt-1 list-disc ps-4">{importResult.failed.map((f) => <li key={f.ch}>{t('channelN', { n: f.ch })}: {f.msg}</li>)}</ul>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <LinkButton href={`/recorders/${created.id}`} variant="primary">{t('openRecorder')}</LinkButton>
                <LinkButton href="/cameras">{td('viewCameras')}</LinkButton>
              </div>
            </div>
          ) : (
            <>
              <ul className="grid gap-1.5 sm:grid-cols-2">
                {Array.from({ length: d.channels }, (_, i) => i + 1).map((ch) => (
                  <li key={ch} className="flex items-center gap-2 rounded-lg border border-border p-2">
                    <Checkbox checked={ch in picked} aria-label={td('includeChannel', { n: ch })} onCheckedChange={(v) => setPicked((p) => { const n = { ...p }; if (v) n[ch] = td('defaultName', { n: ch }); else delete n[ch]; return n; })} />
                    <span className="w-10 text-xs tabular text-muted-foreground">CH{ch}</span>
                    <Input aria-label={`${td('cameraName')} ${ch}`} value={picked[ch] ?? ''} disabled={!(ch in picked)} onChange={(e) => setPicked((p) => ({ ...p, [ch]: e.target.value }))} className="h-8" />
                  </li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap justify-between gap-2">
                <Button variant="ghost" onClick={() => router.push(`/recorders/${created.id}`)}>{t('skipImport')}</Button>
                <Button onClick={() => importCams.mutate()} loading={importCams.isPending} disabled={!Object.keys(picked).length} data-testid="rec-import">{t('importN', { count: Object.keys(picked).length })}</Button>
              </div>
            </>
          )}
        </Section>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------------------------------
const DTABS = ['overview', 'cameras', 'settings'] as const;

export function RecorderDetail({ id }: { id: string }) {
  const t = useTranslations('recorders');
  const tv = useTranslations('dvr.vendors');
  const label = useStatusLabel();
  const q = useRecorder(id);
  const [tab, setTab] = useUrlTab(DTABS, 'overview');
  useCrumb(q.data?.name ?? null);
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  const driftS = Math.round((r.clock_offset_ms ?? 0) / 1000);
  return (
    <>
      <BackLink href="/recorders" label={t('back')} />
      <PageHeader
        title={r.name ?? ''}
        description={`${tv.has(r.vendor ?? '') ? tv(r.vendor ?? '') : r.vendor} ${r.model ?? ''} · ${r.host}`}
        meta={<StatusBadge status={r.status} label={label(r.status)} size="sm" />}
        actions={<LinkButton href={`/recorders/${id}/health`}><HardDrive aria-hidden />{t('healthLink')}</LinkButton>}
      />
      {r.status === 'auth_failed' ? <Banner kind="readonly" className="mb-4 rounded-lg border" data-testid="auth-failed">{t('authFailed', { n: r.auth_failures ?? 0 })}</Banner> : null}
      {Math.abs(driftS) >= 60 ? <Banner kind="info" className="mb-4 rounded-lg border">{t('driftBanner', { s: driftS })}</Banner> : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
          <TabsTrigger value="cameras">{t('tabs.cameras')}</TabsTrigger>
          <TabsTrigger value="settings">{t('tabs.settings')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><RecOverview r={r} /></TabsContent>
        <TabsContent value="cameras"><RecCameras r={r} /></TabsContent>
        <TabsContent value="settings"><RecSettings key={r.config_version ?? 0} r={r} reload={() => void q.refetch()} /></TabsContent>
      </Tabs>
    </>
  );
}

function RecOverview({ r }: { r: Recorder }) {
  const fmtDate = useFormatter();
  const t = useTranslations('recorders');
  const tc = useTranslations('cfgCommon');
  const sites = useSiteList();
  const health = useRecorderHealth(r.id ?? '');
  const escrow = useEscrow(r.site_id ?? undefined);
  const esc = escrow.data?.find((e) => e.site_id === r.site_id);
  const testNow = useMutation({ mutationFn: () => post('/recorders/test', { body: { recorder_id: r.id ?? '' } }) as Promise<TestResult> });
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Section title={t('details')} className="xl:col-span-2">
        <KeyValues items={[
          { label: tc('site'), value: sites.data?.find((s) => s.id === r.site_id)?.name ?? '—' },
          { label: t('cols.host'), value: `${r.host}:${r.rtsp_port ?? 554}`, mono: true },
          { label: t('fields.httpPort'), value: r.http_port ?? '—' },
          { label: t('fields.channels'), value: r.channels ?? '—' },
          { label: t('fields.maxSessions'), value: r.max_sessions ?? '—' },
          { label: t('fields.firmware'), value: r.firmware ?? '—' },
          { label: t('cols.drift'), value: t('driftS', { s: Math.round((r.clock_offset_ms ?? 0) / 1000) }) },
          { label: t('cols.seen'), value: <Time value={r.last_seen_at ?? null} mode="relative" /> },
          { label: t('credentials'), value: r.has_credentials ? t('credentialsSet', { when: r.credentials_updated_at ? fmtDate.dateTime(new Date(r.credentials_updated_at), { day: 'numeric', month: 'short', year: 'numeric' }) : '—' }) : t('credentialsMissing') },
        ]} />
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => testNow.mutate()} loading={testNow.isPending} data-testid="rec-test-now"><RefreshCw aria-hidden />{t('testNow')}</Button>
          {testNow.data ? <span role="status" className={cn('text-xs', testNow.data.ok ? 'text-success' : 'text-destructive')}>{testNow.data.ok ? t('testOkShort', { ms: testNow.data.latency_ms ?? 0 }) : (testNow.data.message ?? t('refused'))}</span> : null}
          {testNow.error ? <span role="alert" className="text-xs text-destructive">{String((testNow.error as Error).message)}</span> : null}
        </div>
      </Section>
      <div className="grid content-start gap-4">
        <Section title={t('healthLink')} icon={<HardDrive />} actions={<LinkButton href={`/recorders/${r.id}/health`} variant="ghost" size="xs">{tc('open')}</LinkButton>}>
          {health.isPending ? <SkeletonRows rows={2} /> : health.data ? (
            <div className="grid gap-2 text-[13px]">
              <StatusBadge status={health.data.status} label={t(`healthStatus.${health.data.status}`)} />
              <span className="text-xs text-muted-foreground">{t('issuesCount', { count: health.data.issues.length })}</span>
            </div>
          ) : <p className="text-xs text-muted-foreground">{tc('notAvailable')}</p>}
        </Section>
        <Section title={t('escrowTitle')} icon={<Vault />} actions={r.site_id ? <LinkButton href={`/sites/${r.site_id}/escrow`} variant="ghost" size="xs">{tc('open')}</LinkButton> : undefined}>
          {escrow.isPending ? <SkeletonRows rows={2} /> : esc ? (
            <KeyValues items={[
              { label: tc('status'), value: <StatusBadge status={esc.status} label={t(`escrow.${esc.status}`)} size="sm" /> },
              { label: t('escrowBuffer'), value: t('hours', { n: esc.buffer_hours }) },
              { label: t('escrowKeyframe'), value: <Time value={esc.last_keyframe_at ?? null} mode="relative" /> },
              { label: t('escrowCost'), value: formatPaise(esc.cost_month_paise) },
            ]} />
          ) : <p className="text-xs text-muted-foreground">{t('escrowOff')}</p>}
        </Section>
      </div>
    </div>
  );
}

function RecCameras({ r }: { r: Recorder }) {
  const t = useTranslations('recorders');
  const tcs = useTranslations('cameraStatus');
  const cams = useCameraList(r.site_id ?? undefined);
  const mine = (cams.data ?? []).filter((c) => c.recorder_id === r.id);
  if (cams.isPending) return <SkeletonRows rows={4} />;
  return (
    <Section title={t('channelMap')} description={t('channelMapHint', { used: mine.length, total: r.channels ?? 0 })}>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
        {Array.from({ length: r.channels ?? 0 }, (_, i) => i + 1).map((ch) => {
          const c = mine.find((x) => x.channel === ch);
          return (
            <li key={ch}>
              {c ? (
                <Link href={`/cameras/${c.id}`} className="grid gap-1 rounded-lg border border-border bg-surface-2 p-2 text-xs hover:border-border-strong">
                  <span className="tabular text-muted-foreground">CH{ch}</span>
                  <span className="truncate font-medium">{c.name}</span>
                  <StatusBadge status={c.status} label={tcs.has(c.status ?? '') ? tcs(c.status ?? '') : (c.status ?? '')} size="sm" />
                </Link>
              ) : (
                <div className="grid gap-1 rounded-lg border border-dashed border-border p-2 text-xs text-faint">
                  <span className="tabular">CH{ch}</span>
                  <span>{t('unused')}</span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function RecSettings({ r, reload }: { r: Recorder; reload: () => void }) {
  const t = useTranslations('recorders');
  const tc = useTranslations('cfgCommon');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const router = useRouter();
  const access = useWriteAccess('cameras:write');
  const cams = useCameraList(r.site_id ?? undefined);
  const attached = (cams.data ?? []).filter((c) => c.recorder_id === r.id).length;
  const [f, setF] = useState({ name: r.name ?? '', host: r.host ?? '', rtsp_port: r.rtsp_port ?? 554, http_port: r.http_port ?? 80, channels: r.channels ?? 8, max_sessions: r.max_sessions ?? 4, firmware: r.firmware ?? '' });
  const [cred, setCred] = useState({ username: '', password: '' });
  const [conflict, setConflict] = useState(false);
  const dirty = f.name !== (r.name ?? '') || f.host !== (r.host ?? '') || f.rtsp_port !== (r.rtsp_port ?? 554) || f.http_port !== (r.http_port ?? 80) || f.channels !== (r.channels ?? 8) || f.max_sessions !== (r.max_sessions ?? 4) || f.firmware !== (r.firmware ?? '');
  const hostOk = /^[A-Za-z0-9.:-]{1,253}$/.test(f.host);
  const headers = ifMatch(r.config_version);
  const save = useMutation({
    mutationFn: () => patch('/recorders/{id}', { params: { id: r.id! }, body: { ...f, firmware: f.firmware || undefined }, headers }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['recorders'] }); toast.success(t('saved')); },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(e instanceof ApiError && e.status === 422 ? (e.problem.detail ?? errMsg(e)) : errMsg(e))),
  });
  const rotate = useMutation({
    mutationFn: () => patch('/recorders/{id}', { params: { id: r.id! }, body: { credentials: cred }, headers }),
    onSuccess: () => { setCred({ username: '', password: '' }); void qc.invalidateQueries({ queryKey: ['recorders'] }); toast.success(t('rotated')); },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const remove = useMutation({
    mutationFn: () => del('/recorders/{id}', { params: { id: r.id! } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['recorders'] }); void qc.invalidateQueries({ queryKey: ['cameras'] }); toast.success(t('deleted', { name: r.name ?? '' })); router.push('/recorders'); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const dis = !access.allowed;
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="grid content-start gap-4">
        <AccessBanner reason={access.reason} className="mb-0" />
        {conflict ? <ConflictNotice className="mb-0" onReload={() => { setConflict(false); reload(); }} /> : null}
        <Section title={t('settings')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('fields.name')} error={!f.name.trim() ? t('errors.required') : undefined}>{(p) => <Input {...p} value={f.name} disabled={dis} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
            <Field label={t('cols.host')} error={!hostOk ? t('errors.host') : undefined}>{(p) => <Input {...p} value={f.host} disabled={dis} className="font-mono" onChange={(e) => setF({ ...f, host: e.target.value.trim() })} />}</Field>
            <Field label={t('fields.rtspPort')}>{(p) => <Input {...p} type="number" value={f.rtsp_port} disabled={dis} onChange={(e) => setF({ ...f, rtsp_port: Number(e.target.value) || 554 })} />}</Field>
            <Field label={t('fields.httpPort')}>{(p) => <Input {...p} type="number" value={f.http_port} disabled={dis} onChange={(e) => setF({ ...f, http_port: Number(e.target.value) || 80 })} />}</Field>
            <Field label={t('fields.channels')}>{(p) => <Input {...p} type="number" min={1} max={256} value={f.channels} disabled={dis} onChange={(e) => setF({ ...f, channels: Math.max(1, Math.min(256, Number(e.target.value) || 1)) })} />}</Field>
            <Field label={t('fields.maxSessions')} hint={t('hints.maxSessions')}>{(p) => <Input {...p} type="number" min={1} max={64} value={f.max_sessions} disabled={dis} onChange={(e) => setF({ ...f, max_sessions: Math.max(1, Math.min(64, Number(e.target.value) || 1)) })} />}</Field>
            <Field label={t('fields.firmware')}>{(p) => <Input {...p} value={f.firmware} disabled={dis} onChange={(e) => setF({ ...f, firmware: e.target.value })} />}</Field>
          </div>
          <div className="mt-4 flex justify-end"><Button onClick={() => save.mutate()} loading={save.isPending} disabled={dis || !dirty || !hostOk || !f.name.trim()} data-testid="rec-save">{tc('saveChanges')}</Button></div>
        </Section>
      </div>
      <div className="grid content-start gap-4">
        <Section title={t('rotateTitle')} description={t('rotateHint')} icon={<KeyRound />}>
          <div className="grid gap-3">
            <Field label={t('newUsername')}>{(p) => <Input {...p} value={cred.username} disabled={dis} autoComplete="off" onChange={(e) => setCred({ ...cred, username: e.target.value })} />}</Field>
            <Field label={t('newPassword')}>{(p) => <Input {...p} type="password" value={cred.password} disabled={dis} autoComplete="new-password" onChange={(e) => setCred({ ...cred, password: e.target.value })} />}</Field>
            <Button variant="secondary" onClick={() => rotate.mutate()} loading={rotate.isPending} disabled={dis || !cred.username || !cred.password} data-testid="rec-rotate"><KeyRound aria-hidden />{t('rotate')}</Button>
          </div>
        </Section>
        <Section title={t('deleteTitle')} className="border-destructive/30">
          <p className="mb-3 text-xs text-muted-foreground">{attached ? t('deleteAttached', { count: attached }) : t('deleteHint')}</p>
          <ConfirmDialog
            trigger={<Button variant="destructive-outline" disabled={dis} data-testid="rec-delete"><Trash2 aria-hidden />{t('delete')}</Button>}
            title={t('deleteConfirm', { name: r.name ?? '' })}
            description={attached ? t('deleteAttached', { count: attached }) : t('deleteHint')}
            confirmLabel={t('delete')}
            {...(attached ? { confirmText: 'DELETE' } : {})}
            onConfirm={() => remove.mutateAsync()}
          />
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------
// Health (BL-02)
// ---------------------------------------------------------------------------------------------------
export function RecorderHealthView({ id }: { id: string }) {
  const t = useTranslations('recorders');
  const tc = useTranslations('cfgCommon');
  const locale = useLocale();
  const rec = useRecorder(id);
  const h = useRecorderHealth(id);
  const cams = useCameraList(rec.data?.site_id ?? undefined);
  useCrumb(rec.data?.name ? t('healthCrumb') : null);
  if (h.isPending || rec.isPending) return <PageSkeleton />;
  if (h.error || rec.error) return <ErrorState error={h.error ?? rec.error} onRetry={() => void h.refetch()} />;
  const d = h.data;
  const avgCoverage = d.channels.length ? d.channels.reduce((a, c) => a + (c.coverage_pct_24h ?? 0), 0) / d.channels.length : null;
  return (
    <>
      <BackLink href={`/recorders/${id}`} label={rec.data.name ?? t('back')} />
      <PageHeader title={t('healthTitle', { name: rec.data.name ?? '' })} description={t('healthSubtitle')} meta={<StatusBadge status={d.status} label={t(`healthStatus.${d.status}`)} size="sm" />} actions={<Button size="sm" variant="secondary" onClick={() => void h.refetch()} loading={h.isFetching}><RefreshCw aria-hidden />{tc('retry')}</Button>} />
      <p className="mb-4 text-xs text-muted-foreground">{t('checkedAt')} <Time value={d.checked_at ?? null} mode="relative" /></p>
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.coverage')} value={avgCoverage == null ? '—' : `${avgCoverage.toFixed(1)}%`} icon={<Check />} emphasis={avgCoverage != null && avgCoverage < 95 ? 'warning' : undefined} />
        <Stat label={t('kpi.recording')} value={`${d.channels.filter((c) => c.recording).length}/${d.channels.length}`} icon={<Cable />} />
        <Stat label={t('kpi.disks')} value={`${d.hdds.filter((x) => x.status === 'ok').length}/${d.hdds.length}`} icon={<HardDrive />} emphasis={d.hdds.some((x) => x.status !== 'ok') ? 'danger' : undefined} />
        <Stat label={t('kpi.clock')} value={d.clock_drift_s == null ? '—' : t('driftS', { s: Math.round(d.clock_drift_s) })} icon={<Clock />} emphasis={Math.abs(d.clock_drift_s ?? 0) >= 60 ? 'warning' : undefined} />
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="grid content-start gap-4 xl:col-span-2">
          <Section title={t('coverageTitle')} description={t('coverageHint')}>
            {!d.channels.length ? <EmptyState compact title={tc('notAvailable')} /> : (
              <ul className="grid gap-2" data-testid="coverage">
                {d.channels.map((c) => {
                  const cam = cams.data?.find((x) => x.id === c.camera_id);
                  const pctv = c.coverage_pct_24h ?? 0;
                  return (
                    <li key={c.channel} className="grid gap-1.5 sm:grid-cols-[10rem_1fr_6rem] sm:items-center">
                      <span className="truncate text-[13px]"><span className="tabular text-muted-foreground">CH{c.channel}</span> {cam?.name ?? ''}</span>
                      <GapBar gaps={c.gaps} label={t('gapsLabel', { n: c.gaps.length })} />
                      <span className={cn('text-end text-xs tabular', pctv < 95 ? 'text-warning' : 'text-muted-foreground', !c.recording && 'text-destructive')}>{c.recording ? `${pctv.toFixed(1)}%` : t('notRecording')}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>
          <Section title={t('disksTitle')} icon={<HardDrive />}>
            {!d.hdds.length ? <EmptyState compact title={t('noDisks')} /> : (
              <ul className="grid gap-3">
                {d.hdds.map((x) => (
                  <li key={x.slot} className="grid gap-1.5">
                    <div className="flex items-center justify-between gap-2 text-[13px]"><span>{t('disk', { n: x.slot })} · {Math.round(x.capacity_gb)} GB</span><StatusBadge status={x.status === 'ok' ? 'ok' : 'error'} label={t(`hdd.${x.status}`)} size="sm" /></div>
                    <Progress value={x.capacity_gb - x.free_gb} max={x.capacity_gb || 1} label={t('diskUsed', { free: Math.round(x.free_gb) })} tone={x.status !== 'ok' ? 'danger' : x.free_gb / (x.capacity_gb || 1) < 0.05 ? 'warning' : 'brand'} />
                    <span className="text-xs text-muted-foreground">{t('diskUsed', { free: Math.round(x.free_gb) })}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
        <Section title={t('issuesTitle')} icon={<CircleAlert />}>
          {!d.issues.length ? <EmptyState compact icon={<CircleCheck />} title={t('noHealthIssues')} /> : (
            <ul className="grid gap-2">
              {d.issues.map((i, k) => (
                <li key={k} className="grid gap-1 rounded-lg border border-border p-2.5 text-[13px]">
                  <span className="flex flex-wrap items-center gap-2"><SeverityBadge severity={i.severity} size="sm" /><span className="font-medium">{t(`issue.${i.code}`)}</span></span>
                  <span className="text-xs">{pickLocale(i.fix, locale)}</span>
                  <span className="text-xs text-muted-foreground">{t('since')} <Time value={i.since} mode="relative" />{i.ticket_id ? <> · <Link href={`/tickets/${i.ticket_id}`} className="underline">{t('ticket')}</Link></> : null}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}

function GapBar({ gaps, label }: { gaps: { start: string; end: string }[]; label: string }) {
  const end = useNowMs();
  const start = end - 86_400_000;
  return (
    <div className="relative h-3 overflow-hidden rounded bg-success/60" role="img" aria-label={label}>
      {gaps.map((g, i) => {
        const a = Math.max(start, Date.parse(g.start));
        const b = Math.min(end, Date.parse(g.end));
        if (!(b > a)) return null;
        return <span key={i} className="absolute inset-y-0 bg-destructive" style={{ insetInlineStart: `${((a - start) / 86_400_000) * 100}%`, width: `${Math.max(0.5, ((b - a) / 86_400_000) * 100)}%` }} />;
      })}
    </div>
  );
}
