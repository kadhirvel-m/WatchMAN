'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, BellRing, CheckCircle2, Cpu, Download, MessageCircle, Network, Plus, Radar, Router, ShieldCheck, Trash2, Video } from 'lucide-react';
import { ApiError, api, get, post } from '@/lib/api/client';
import { RECORDER_VENDORS, type RecorderVendor } from '@/lib/api/types';
import type * as T from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Checkbox, RadioGroup, Switch } from '@/components/ds/controls';
import { Field, Input } from '@/components/ds/input';
import { Select } from '@/components/ds/select';
import { ErrorState, PermissionDenied, Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { RadioCard } from '@/features/auth-shared-kit/radio-card';
import { FormAlert, KeyValue } from '@/features/auth-shared-kit/widgets';
import { cameraDrafts, recommendedRules, ruleDescription, ruleName, SITE_KINDS, siteCode, toE164, type CameraDraft, type CameraKind, type SiteKind } from './model';
import type { StepProps } from './welcome-view';

/** Footer with Skip (optional steps) and the primary action. */
function Actions({ onSkip, children }: { onSkip?: (() => void) | undefined; children: React.ReactNode }) {
  const t = useTranslations('onboarding');
  return (
    <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-4">
      {onSkip ? (
        <Button variant="ghost" onClick={onSkip} data-testid="welcome-skip">
          {t('skip')}
        </Button>
      ) : (
        <span />
      )}
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function NeedsPermission({ onSkip }: { onSkip?: (() => void) | undefined }) {
  const t = useTranslations('onboarding');
  return (
    <div data-testid="welcome-denied">
      <PermissionDenied compact />
      <p className="mt-2 text-xs text-muted-foreground">{t('askOwner')}</p>
      <Actions onSkip={onSkip}>{null}</Actions>
    </div>
  );
}

// ---------------------------------------------------------------- site
export function SiteStep({ vertical, siteId, writeBlocked, onNext, sites, site, onChoose, onCreated }: StepProps & { sites: T.Site[]; site: T.Site | null; onChoose: (id: string) => void; onCreated: (id: string) => void }) {
  const t = useTranslations('onboarding.site');
  const errMsg = useErrorMessage();
  const [adding, setAdding] = useState(sites.length === 0);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [codeTouched, setCodeTouched] = useState(false);
  const [kind, setKind] = useState<SiteKind>(SITE_KINDS[vertical][0]!);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const effectiveCode = codeTouched ? code : siteCode(name);
  const nameErr = tried && name.trim().length < 2 ? t('nameShort') : undefined;
  const codeErr = tried && !/^[A-Za-z0-9_-]{2,16}$/.test(effectiveCode) ? t('codeInvalid') : undefined;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (name.trim().length < 2 || !/^[A-Za-z0-9_-]{2,16}$/.test(effectiveCode)) return;
    setBusy(true);
    setError(null);
    try {
      const s = await api.createSite({ name: name.trim(), code: effectiveCode.toUpperCase(), kind, timezone: 'Asia/Kolkata', connection_mode: 'connector' });
      toast.success(t('created', { name: s.name ?? name }));
      if (s.id) onCreated(s.id);
      onNext();
    } catch (err) {
      setError(err instanceof ApiError && err.isConflict ? t('codeTaken') : errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (!adding && sites.length) {
    return (
      <div className="grid gap-4">
        <Field label={t('existing')} hint={t('existingHint')}>
          {(p) => <Select id={p.id} label={t('existing')} value={siteId ?? ''} onValueChange={onChoose} options={sites.map((s) => ({ value: s.id ?? '', label: `${s.name} · ${s.code ?? ''}` }))} />}
        </Field>
        {site ? (
          <dl className="grid gap-2 rounded-lg border border-border bg-surface-2/50 p-3 sm:grid-cols-3">
            <KeyValue label={t('kind')}>{t(`kinds.${site.kind ?? 'shop'}`)}</KeyValue>
            <KeyValue label={t('status')}>{site.status ?? '—'}</KeyValue>
            <KeyValue label={t('timezone')}>{site.timezone ?? 'Asia/Kolkata'}</KeyValue>
          </dl>
        ) : null}
        <Actions>
          <Button variant="secondary" onClick={() => setAdding(true)} disabled={writeBlocked}>
            <Plus aria-hidden />
            {t('addAnother')}
          </Button>
          <Button onClick={onNext} data-testid="welcome-next">
            {t('useThis')}
          </Button>
        </Actions>
      </div>
    );
  }
  return (
    <form onSubmit={create} noValidate className="grid gap-4" data-testid="site-form">
      <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
        <Field label={t('name')} hint={vertical === 'jewellery' ? t('nameHintJewellery') : t('nameHintLogistics')} error={nameErr}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" disabled={writeBlocked} maxLength={80} />}
        </Field>
        <Field label={t('code')} hint={t('codeHint')} error={codeErr}>
          {(p) => <Input {...p} value={effectiveCode} onChange={(e) => { setCodeTouched(true); setCode(e.target.value.toUpperCase()); }} className="font-mono uppercase" disabled={writeBlocked} maxLength={16} />}
        </Field>
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-xs font-medium">{t('kind')}</legend>
        <RadioGroup value={kind} onValueChange={(v) => setKind(v as SiteKind)} aria-label={t('kind')} className="grid gap-2 sm:grid-cols-2">
          {SITE_KINDS[vertical].map((k) => (
            <RadioCard key={k} value={k} title={t(`kinds.${k}`)} disabled={writeBlocked} />
          ))}
        </RadioGroup>
      </fieldset>
      <p className="text-xs text-muted-foreground">{t('shadowNote')}</p>
      {error ? <FormAlert>{error}</FormAlert> : null}
      <Actions>
        {sites.length ? (
          <Button type="button" variant="ghost" onClick={() => setAdding(false)}>
            {t('cancel')}
          </Button>
        ) : null}
        <Button type="submit" loading={busy} disabled={writeBlocked} data-testid="create-site">
          {t('create')}
        </Button>
      </Actions>
    </form>
  );
}

// ---------------------------------------------------------------- recorder
type Mode = 'test' | 'discover' | 'connector';
type TestResult = T.ResponseOf<'/recorders/test', 'post'>;
type Found = T.ResponseOf<'/recorders/discover', 'post'>['found'][number];

export function RecorderStep({ siteId, writeBlocked, onNext, onSkip, recorders, onSaved }: StepProps & { recorders: T.Recorder[]; onSaved: () => void }) {
  const t = useTranslations('onboarding.recorder');
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const [mode, setMode] = useState<Mode>('test');
  const [vendor, setVendor] = useState<RecorderVendor>('hikvision');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('554');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const [busy, setBusy] = useState<'test' | 'save' | 'scan' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cidr, setCidr] = useState('192.168.1.0/24');
  const [found, setFound] = useState<Found[] | null>(null);

  if (!can('cameras:write')) return <NeedsPermission onSkip={onSkip} />;
  if (recorders.length) {
    return (
      <div className="grid gap-3" data-testid="recorder-connected">
        {recorders.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-success/30 bg-success-bg/60 p-3">
            <CheckCircle2 className="size-5 text-success" aria-hidden />
            <div className="grid min-w-0 flex-1">
              <span className="text-[13px] font-medium">{r.name}</span>
              <span className="text-xs text-muted-foreground">
                {r.vendor} · {r.host}:{r.rtsp_port} · {t('channels', { count: r.channels ?? 0 })}
              </span>
            </div>
            <Badge tone="success" size="sm">
              {r.status}
            </Badge>
          </div>
        ))}
        <Actions>
          <Button onClick={onNext} data-testid="welcome-next">
            {t('continue')}
          </Button>
        </Actions>
      </div>
    );
  }

  const port0 = Number(port) || 554;
  const test = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!host.trim()) return setError(t('hostRequired'));
    setBusy('test');
    setError(null);
    setResult(null);
    try {
      const r = await api.testRecorder({ site_id: siteId ?? undefined, vendor, host: host.trim(), rtsp_port: port0, username, password });
      setResult(r);
      if (r.ok && !name) setName(t('defaultName'));
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    if (!siteId || !result?.ok) return;
    setBusy('save');
    setError(null);
    try {
      await post('/recorders', { body: { site_id: siteId, name: name.trim() || t('defaultName'), vendor, host: host.trim(), rtsp_port: port0, channels: result.channels_detected ?? 4, credentials: { username, password } } });
      toast.success(t('saved'));
      onSaved();
      onNext();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(null);
    }
  };
  const scan = async () => {
    if (!siteId) return;
    setBusy('scan');
    setError(null);
    setFound(null);
    try {
      const r = await api.discoverRecorders({ site_id: siteId, cidr: cidr.trim() });
      setFound(r.found.filter((f) => f.reachable));
    } catch (err) {
      setError(err instanceof ApiError && err.status === 422 ? t('cidrInvalid') : errMsg(err));
    } finally {
      setBusy(null);
    }
  };
  const failure = result && !result.ok ? (result.error_code ?? 'other') : null;

  return (
    <div className="grid gap-5">
      <RadioGroup value={mode} onValueChange={(v) => { setMode(v as Mode); setError(null); }} aria-label={t('how')} className="grid gap-2 md:grid-cols-3" data-testid="connect-chooser">
        <RadioCard value="test" icon={<Router />} title={t('mode.test')} hint={t('mode.testHint')} />
        <RadioCard value="discover" icon={<Radar />} title={t('mode.discover')} hint={t('mode.discoverHint')} />
        <RadioCard value="connector" icon={<Cpu />} title={t('mode.connector')} hint={t('mode.connectorHint')} badge={<Badge tone="outline" size="sm">{t('mode.recommended')}</Badge>} />
      </RadioGroup>

      {mode === 'discover' ? (
        <div className="grid gap-3 rounded-lg border border-border bg-surface-2/40 p-4">
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('cidr')} hint={t('cidrHint')} className="min-w-48 flex-1">
              {(p) => <Input {...p} value={cidr} onChange={(e) => setCidr(e.target.value)} className="font-mono" disabled={writeBlocked} />}
            </Field>
            <Button variant="secondary" onClick={scan} loading={busy === 'scan'} disabled={writeBlocked} data-testid="scan">
              <Radar aria-hidden />
              {t('scan')}
            </Button>
          </div>
          {found ? (
            found.length ? (
              <ul className="grid gap-2" data-testid="found-list">
                {found.map((f) => (
                  <li key={`${f.host}:${f.port}`} className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-surface p-2.5">
                    <Network className="size-4 text-faint" aria-hidden />
                    <span className="font-mono text-[13px]">
                      {f.host}:{f.port}
                    </span>
                    <span className="text-xs text-muted-foreground">{f.server ?? f.vendor_hint ?? ''}</span>
                    <Button size="sm" variant="outline" className="ms-auto" onClick={() => { setHost(f.host); setPort(String(f.port)); if (f.vendor_hint && (RECORDER_VENDORS as readonly string[]).includes(f.vendor_hint)) setVendor(f.vendor_hint as RecorderVendor); setMode('test'); }}>
                      {t('useThis')}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <FormAlert tone="warning">{t('noneFound')}</FormAlert>
            )
          ) : null}
        </div>
      ) : null}

      {mode === 'test' ? (
        <form onSubmit={test} className="grid gap-4" noValidate data-testid="recorder-form">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('vendor')}>
              {(p) => <Select id={p.id} label={t('vendor')} value={vendor} onValueChange={(v) => setVendor(v)} options={RECORDER_VENDORS.map((v) => ({ value: v, label: t(`vendors.${v}`) }))} disabled={writeBlocked} />}
            </Field>
            <div className="grid grid-cols-[1fr_6rem] gap-2">
              <Field label={t('host')} hint={t('hostHint')}>
                {(p) => <Input {...p} value={host} onChange={(e) => setHost(e.target.value)} inputMode="decimal" className="font-mono" placeholder="192.168.1.64" disabled={writeBlocked} />}
              </Field>
              <Field label={t('port')}>
                {(p) => <Input {...p} value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} inputMode="numeric" className="font-mono" disabled={writeBlocked} />}
              </Field>
            </div>
            <Field label={t('username')}>
              {(p) => <Input {...p} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" disabled={writeBlocked} />}
            </Field>
            <Field label={t('password')} hint={t('passwordHint')}>
              {(p) => <Input {...p} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" disabled={writeBlocked} />}
            </Field>
          </div>
          <div className="flex justify-end">
            <Button type="submit" variant="secondary" loading={busy === 'test'} disabled={writeBlocked} data-testid="test-recorder">
              {t('test')}
            </Button>
          </div>
        </form>
      ) : null}

      {mode === 'connector' ? <ConnectorPath /> : null}

      {result?.ok ? (
        <div className="grid gap-3 rounded-lg border border-success/30 bg-success-bg/50 p-4" data-testid="test-ok">
          <p className="flex items-center gap-2 text-[13px] font-medium text-success">
            <CheckCircle2 className="size-4" aria-hidden />
            {t('ok', { server: result.result.server ?? vendor })}
          </p>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <KeyValue label={t('channelsLabel')}>{result.channels_detected ?? '—'}</KeyValue>
            <KeyValue label={t('resolution')}>{result.resolution ?? '—'}</KeyValue>
            <KeyValue label={t('codec')}>{(result.codec ?? '—').toUpperCase()}</KeyValue>
            <KeyValue label={t('latency')}>{result.latency_ms != null ? `${result.latency_ms} ms` : '—'}</KeyValue>
          </dl>
          <Field label={t('name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} disabled={writeBlocked} />}</Field>
        </div>
      ) : failure ? (
        <FormAlert
          tone="warning"
          data-testid="test-failed"
          action={
            failure === 'unreachable' || failure === 'timeout' ? (
              <Button size="sm" variant="secondary" onClick={() => setMode('connector')} data-testid="use-connector">
                {t('useConnector')}
              </Button>
            ) : undefined
          }
        >
          <p className="font-medium">{t(`fail.${failure}`)}</p>
          <p className="text-xs opacity-90">{t(`failHint.${failure}`)}</p>
        </FormAlert>
      ) : null}
      {error ? <FormAlert>{error}</FormAlert> : null}

      <Actions onSkip={onSkip}>
        {result?.ok ? (
          <Button onClick={save} loading={busy === 'save'} disabled={writeBlocked} data-testid="save-recorder">
            {t('save')}
          </Button>
        ) : null}
      </Actions>
    </div>
  );
}

function ConnectorPath() {
  const t = useTranslations('onboarding.connector');
  return (
    <div className="grid gap-3 rounded-lg border border-brand-line bg-accent/40 p-4" data-testid="connector-path">
      <p className="text-[13px] font-medium">{t('title')}</p>
      <p className="text-xs leading-5 text-muted-foreground">{t('why')}</p>
      <ol className="grid gap-2 text-[13px]">
        {(['one', 'two', 'three'] as const).map((k, i) => (
          <li key={k} className="flex gap-3">
            <span className="tabular grid size-6 shrink-0 place-items-center rounded-full bg-primary text-2xs font-semibold text-primary-foreground">{i + 1}</span>
            <span className="pt-0.5">{t(`steps.${k}`)}</span>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm" variant="secondary">
          <Link href="/help/connector-install">
            <Download aria-hidden />
            {t('guide')}
          </Link>
        </Button>
      </div>
      <p className="text-2xs text-faint">{t('later')}</p>
    </div>
  );
}

// ---------------------------------------------------------------- cameras
export function CamerasStep({ vertical, siteId, writeBlocked, onNext, onSkip, recorder, cameras, onSaved }: StepProps & { recorder: T.Recorder | null; cameras: T.Camera[]; onSaved: () => void }) {
  const t = useTranslations('onboarding.cameras');
  const locale = useLocale();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const [rows, setRows] = useState<CameraDraft[]>(() => cameraDrafts(vertical, recorder?.channels ?? 4, locale));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [rowErr, setRowErr] = useState<Record<number, string>>({});
  if (!can('cameras:write')) return <NeedsPermission onSkip={onSkip} />;
  if (cameras.length) {
    return (
      <div className="grid gap-3" data-testid="cameras-added">
        <ul className="grid gap-2 sm:grid-cols-2">
          {cameras.map((c) => (
            <li key={c.id} className="flex items-center gap-2 rounded-lg border border-border bg-surface-2/50 p-2.5 text-[13px]">
              <Video className="size-4 text-faint" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <Badge tone={c.status === 'online' ? 'success' : 'warning'} size="sm">
                {c.status}
              </Badge>
            </li>
          ))}
        </ul>
        <Actions>
          <Button onClick={onNext} data-testid="welcome-next">
            {t('continue')}
          </Button>
        </Actions>
      </div>
    );
  }
  const chosen = rows.filter((r) => r.include);
  const update = (i: number, patch: Partial<CameraDraft>) => setRows((rs) => rs.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const save = async () => {
    if (!siteId || chosen.length === 0) return;
    setBusy(true);
    setDone(0);
    setRowErr({});
    const errs: Record<number, string> = {};
    for (const r of chosen) {
      try {
        await post('/cameras', { body: { site_id: siteId, recorder_id: recorder?.id ?? null, channel: r.channel, name: r.name.trim() || `Camera ${r.channel}`, kind: r.kind, analysis_enabled: true } });
      } catch (err) {
        errs[r.channel] = err instanceof ApiError && err.isConflict ? t('duplicate') : errMsg(err);
      }
      setDone((d) => d + 1);
    }
    setBusy(false);
    setRowErr(errs);
    onSaved();
    if (Object.keys(errs).length === 0) {
      toast.success(t('saved', { count: chosen.length }));
      onNext();
    }
  };
  const KINDS: CameraKind[] = vertical === 'jewellery' ? ['entrance', 'counter_overhead', 'safe', 'workshop', 'perimeter', 'general'] : ['gate', 'anpr', 'dock', 'perimeter', 'general'];
  return (
    <div className="grid gap-4">
      {recorder ? <p className="text-xs text-muted-foreground">{t('fromRecorder', { name: recorder.name ?? '', count: recorder.channels ?? rows.length })}</p> : <FormAlert tone="info">{t('noRecorder')}</FormAlert>}
      <ul className="grid gap-2" data-testid="camera-rows">
        {rows.map((r, i) => (
          <li key={r.channel} className={cn('grid items-center gap-2 rounded-lg border p-2.5 sm:grid-cols-[auto_3rem_1fr_12rem]', r.include ? 'border-border bg-surface' : 'border-border-subtle bg-surface-2/40 opacity-75')}>
            <Checkbox checked={r.include} onCheckedChange={(v) => update(i, { include: v === true })} aria-label={t('include', { channel: r.channel })} disabled={writeBlocked || busy} />
            <span className="tabular text-xs text-faint">{t('ch', { channel: r.channel })}</span>
            <div className="min-w-0">
              <Input value={r.name} onChange={(e) => update(i, { name: e.target.value })} aria-label={t('nameFor', { channel: r.channel })} disabled={!r.include || writeBlocked || busy} aria-invalid={Boolean(rowErr[r.channel])} />
              {rowErr[r.channel] ? (
                <p role="alert" className="mt-1 text-xs text-destructive">
                  {rowErr[r.channel]}
                </p>
              ) : null}
            </div>
            <Select label={t('kindFor', { channel: r.channel })} value={r.kind} onValueChange={(v) => update(i, { kind: v })} options={KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} disabled={!r.include || writeBlocked || busy} />
          </li>
        ))}
      </ul>
      {busy ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t('progress', { done, total: chosen.length })}
        </p>
      ) : null}
      <Actions onSkip={onSkip}>
        <Button onClick={save} loading={busy} disabled={writeBlocked || chosen.length === 0} data-testid="save-cameras">
          {t('add', { count: chosen.length })}
        </Button>
      </Actions>
    </div>
  );
}

// ---------------------------------------------------------------- rules
export function RulesStep({ vertical, siteId, writeBlocked, onNext, onSkip, site, configured, onSaved }: StepProps & { site: T.Site | null; configured: T.RuleConfig[]; onSaved: () => void }) {
  const t = useTranslations('onboarding.rules');
  const locale = useLocale();
  const f = useFormatter();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const q = useQuery({ queryKey: ['welcome', 'rule-definitions', vertical], queryFn: () => get('/rule-definitions', { query: { vertical, phase: 'v1', limit: 200 } }), enabled: can('rules:write') });
  const recs = recommendedRules(q.data?.items ?? [], vertical);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!can('rules:write')) return <NeedsPermission onSkip={onSkip} />;
  const shadowUntil = site?.shadow_mode_until ? f.dateTime(new Date(site.shadow_mode_until), { day: 'numeric', month: 'long' }) : null;
  const picked = recs.filter((r) => !off.has(r.id ?? ''));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const r of picked) {
        await api.createRuleConfig({ site_id: siteId, rule_id: r.id ?? '', enabled: true, shadow: true, thresholds: (r.default_thresholds ?? {}) as Record<string, never> });
      }
      toast.success(t('saved', { count: picked.length }));
      onSaved();
      onNext();
    } catch (err) {
      setError(errMsg(err));
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-4">
      <div className="flex items-start gap-3 rounded-lg border border-info/30 bg-info-bg p-3 text-info" data-testid="shadow-explainer">
        <ShieldCheck className="mt-0.5 size-5 shrink-0" aria-hidden />
        <div className="grid gap-1 text-[13px] leading-5">
          <p className="font-medium">{t('shadowTitle')}</p>
          <p className="text-xs opacity-90">{shadowUntil ? t('shadowUntil', { date: shadowUntil }) : t('shadowBody')}</p>
        </div>
      </div>
      {configured.length ? (
        <FormAlert tone="success">{t('already', { count: configured.length })}</FormAlert>
      ) : q.isPending ? (
        <div className="grid gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 rounded-lg" />
          ))}
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />
      ) : recs.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('none')}</p>
      ) : (
        <ul className="grid gap-2" data-testid="rule-list">
          {recs.map((r) => {
            const on = !off.has(r.id ?? '');
            return (
              <li key={r.id}>
                <label className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3', on ? 'border-primary/40 bg-accent/40' : 'border-border bg-surface')}>
                  <Checkbox checked={on} onCheckedChange={(v) => setOff((s) => { const n = new Set(s); if (v === true) n.delete(r.id ?? ''); else n.add(r.id ?? ''); return n; })} disabled={writeBlocked || busy} className="mt-0.5" />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
                      {ruleName(r, locale)}
                      <Badge tone={r.default_severity === 'critical' ? 'danger' : r.default_severity === 'high' ? 'warning' : 'outline'} size="sm">
                        {t(`severity.${r.default_severity ?? 'medium'}`)}
                      </Badge>
                    </span>
                    <span className="text-xs text-muted-foreground">{ruleDescription(r, locale)}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {error ? <FormAlert>{error}</FormAlert> : null}
      <Actions onSkip={onSkip}>
        {configured.length ? (
          <Button onClick={onNext} data-testid="welcome-next">
            {t('continue')}
          </Button>
        ) : (
          <Button onClick={save} loading={busy} disabled={writeBlocked || picked.length === 0 || !siteId} data-testid="save-rules">
            {t('turnOn', { count: picked.length })}
          </Button>
        )}
      </Actions>
    </div>
  );
}

// ---------------------------------------------------------------- recipients
interface Person {
  key: number;
  name: string;
  phone: string;
  role: 'site_manager' | 'viewer';
  locale: 'en' | 'ta';
}

export function RecipientsStep({ siteId, writeBlocked, onNext, onSkip }: StepProps) {
  const t = useTranslations('onboarding.recipients');
  const locale = useLocale() === 'ta' ? 'ta' : 'en';
  const errMsg = useErrorMessage();
  const { me, can } = useMe();
  const [toMe, setToMe] = useState(true);
  const [people, setPeople] = useState<Person[]>([{ key: 1, name: '', phone: '', role: 'site_manager', locale }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const canInvite = can('users:write');
  const filled = people.filter((p) => p.name.trim() || p.phone.trim());
  const invalid = filled.filter((p) => p.name.trim().length < 2 || !toE164(p.phone));
  const update = (k: number, patch: Partial<Person>) => setPeople((ps) => ps.map((p) => (p.key === k ? { ...p, ...patch } : p)));
  const send = async () => {
    setTried(true);
    if (invalid.length) return;
    setBusy(true);
    setError(null);
    try {
      if (toMe) await api.saveNotificationSettings({ scope: 'me', channels: ['whatsapp', 'push'], locale });
      for (const p of canInvite ? filled : []) {
        await api.invite({ full_name: p.name.trim(), phone_e164: toE164(p.phone) ?? undefined, role_key: p.role, scope_type: siteId ? 'site' : 'tenant', site_id: siteId ?? undefined, locale: p.locale });
      }
      toast.success(t('sent', { count: (canInvite ? filled.length : 0) + (toMe ? 1 : 0) }));
      onNext();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-4">
      <label className="flex items-start gap-3 rounded-lg border border-border bg-surface-2/40 p-3">
        <MessageCircle className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-[13px] font-medium">{t('me', { name: me.user.full_name })}</span>
          <span className="text-xs text-muted-foreground">{t('meHint')}</span>
        </span>
        <Switch checked={toMe} onCheckedChange={setToMe} aria-label={t('meLabel')} disabled={writeBlocked} data-testid="alerts-to-me" />
      </label>
      {canInvite ? (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-xs font-medium">{t('others')}</legend>
          {people.map((p, i) => {
            const nameErr = tried && (p.name.trim() || p.phone.trim()) && p.name.trim().length < 2 ? t('nameShort') : undefined;
            const phoneErr = tried && (p.name.trim() || p.phone.trim()) && !toE164(p.phone) ? t('phoneInvalid') : undefined;
            return (
              <div key={p.key} className="grid items-start gap-2 rounded-lg border border-border p-3 sm:grid-cols-2 xl:grid-cols-[minmax(9rem,1fr)_minmax(9rem,1fr)_minmax(12rem,15rem)_8rem_auto]" data-testid="recipient-row">
                <Field label={t('name')} error={nameErr}>
                  {(f) => <Input {...f} value={p.name} onChange={(e) => update(p.key, { name: e.target.value })} placeholder={i === 0 ? t('namePlaceholder') : undefined} disabled={writeBlocked} autoComplete="off" />}
                </Field>
                <Field label={t('phone')} error={phoneErr}>
                  {(f) => <Input {...f} value={p.phone} onChange={(e) => update(p.key, { phone: e.target.value })} inputMode="tel" leading={<span className="text-xs text-faint">+91</span>} placeholder="98400 12345" disabled={writeBlocked} autoComplete="off" />}
                </Field>
                <Field label={t('role')}>
                  {(f) => <Select id={f.id} label={t('role')} value={p.role} onValueChange={(v) => update(p.key, { role: v })} options={[{ value: 'site_manager', label: t('roles.site_manager') }, { value: 'viewer', label: t('roles.viewer') }]} disabled={writeBlocked} />}
                </Field>
                <Field label={t('language')}>
                  {(f) => <Select id={f.id} label={t('language')} value={p.locale} onValueChange={(v) => update(p.key, { locale: v })} options={[{ value: 'ta', label: 'தமிழ்' }, { value: 'en', label: 'English' }]} disabled={writeBlocked} />}
                </Field>
                <IconButton variant="ghost" className="sm:mt-6" label={t('remove')} onClick={() => setPeople((ps) => (ps.length > 1 ? ps.filter((x) => x.key !== p.key) : [{ ...ps[0]!, name: '', phone: '' }]))} disabled={writeBlocked}>
                  <Trash2 aria-hidden />
                </IconButton>
              </div>
            );
          })}
          <div>
            <Button variant="outline" size="sm" onClick={() => setPeople((ps) => [...ps, { key: Math.max(...ps.map((x) => x.key)) + 1, name: '', phone: '', role: 'viewer', locale }])} disabled={writeBlocked || people.length >= 5}>
              <Plus aria-hidden />
              {t('addPerson')}
            </Button>
          </div>
          <p className="text-2xs text-faint">{t('inviteNote')}</p>
        </fieldset>
      ) : (
        <FormAlert tone="info" data-testid="cannot-invite">
          {t('cannotInvite')}
        </FormAlert>
      )}
      {error ? <FormAlert>{error}</FormAlert> : null}
      <Actions onSkip={onSkip}>
        <Button onClick={send} loading={busy} disabled={writeBlocked || (!toMe && filled.length === 0)} data-testid="save-recipients">
          {t('save')}
        </Button>
      </Actions>
    </div>
  );
}

// ---------------------------------------------------------------- test alert
export function TestStep({ vertical, onNext, site, cameras }: StepProps & { site: T.Site | null; cameras: T.Camera[] }) {
  const t = useTranslations('onboarding.test');
  const loc = useLocale();
  const [lang, setLang] = useState<'ta' | 'en'>(loc === 'ta' ? 'ta' : 'en');
  const f = useFormatter();
  const cam = cameras[0]?.name ?? (vertical === 'jewellery' ? 'Counter 1' : 'Dock 1');
  const siteName = site?.name ?? (vertical === 'jewellery' ? 'T. Nagar' : 'Coimbatore Hub');
  const msg = t.raw(`message.${vertical}.${lang}`) as string;
  const body = msg.replace('{site}', siteName).replace('{camera}', cam);
  return (
    <div className="grid gap-5 md:grid-cols-[1fr_17rem]">
      <div className="grid content-start gap-4">
        <FormAlert tone="info" data-testid="test-unavailable">
          {t('unavailable')}
        </FormAlert>
        <div className="grid gap-2">
          <p className="text-xs font-medium">{t('preview')}</p>
          <RadioGroup value={lang} onValueChange={(v) => setLang(v as 'ta' | 'en')} aria-label={t('previewLang')} className="grid grid-cols-2 gap-2">
            <RadioCard value="ta" title="தமிழ்" lang="ta" />
            <RadioCard value="en" title="English" lang="en" />
          </RadioGroup>
        </div>
        <ul className="grid gap-2 text-[13px]">
          {(['one', 'two', 'three'] as const).map((k) => (
            <li key={k} className="flex gap-2">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
              {t(`what.${k}`)}
            </li>
          ))}
        </ul>
        <div className="flex items-start gap-2 rounded-lg border border-info/30 bg-info-bg p-3 text-xs text-info">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          {site?.shadow_mode_until ? t('shadow', { date: f.dateTime(new Date(site.shadow_mode_until), { day: 'numeric', month: 'long' }) }) : t('shadowNoDate')}
        </div>
      </div>
      <figure className="mx-auto w-full max-w-[17rem] rounded-[2rem] border-4 border-border-strong bg-[#0b141a] p-3 shadow-card" aria-label={t('phoneLabel')} data-testid="wa-preview">
        <div className="mb-2 flex items-center gap-2 border-b border-white/10 pb-2 text-white">
          <span className="grid size-7 place-items-center rounded-full bg-[#00a884] text-2xs font-bold">W</span>
          <span className="text-xs font-semibold">WatchMAN</span>
        </div>
        <div className="rounded-lg rounded-tl-none bg-[#202c33] p-2.5 text-[12.5px] leading-5 text-[#e9edef]" lang={lang}>
          <p className="flex items-center gap-1.5 font-semibold text-[#ff6b6b]">
            <BellRing className="size-3.5" aria-hidden />
            {t(`title.${lang}`)}
          </p>
          <div aria-hidden className="my-2 grid aspect-video place-items-center rounded bg-gradient-to-br from-slate-600 to-slate-800 text-2xs text-white/70">
            {cam}
          </div>
          <p className="whitespace-pre-line">{body}</p>
          <div className="mt-2 grid grid-cols-2 gap-1 border-t border-white/10 pt-2 text-center text-[11.5px] font-medium text-[#53bdeb]">
            <span>{t(`ack.${lang}`)}</span>
            <span>{t(`call.${lang}`)}</span>
          </div>
        </div>
      </figure>
      <div className="md:col-span-2">
        <Actions>
          <Button asChild variant="secondary">
            <Link href="/help/whatsapp-alerts">{t('learn')}</Link>
          </Button>
          <Button onClick={onNext} data-testid="welcome-finish">
            {t('finish')}
            <ArrowRight className="rtl:rotate-180" aria-hidden />
          </Button>
        </Actions>
      </div>
    </div>
  );
}
