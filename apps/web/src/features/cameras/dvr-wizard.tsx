'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, ArrowRight, CheckCircle2, PlugZap, Radar, XCircle } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import { RECORDER_VENDORS, type RecorderDiscoverResult, type RecorderTestResult, type RecorderVendor } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { ErrorState, useErrorMessage } from '@/components/common/states';
import { cn } from '@/lib/utils';
import { channelCountSchema, credentialsStep, DEFAULT_PORTS, hostStep, namingStep, subnetSchema } from './dvr-schema';

const STEPS = ['vendor', 'host', 'credentials', 'test', 'discover', 'name'] as const;
type Step = (typeof STEPS)[number];

interface Draft {
  vendor: RecorderVendor;
  site_id: string;
  host: string;
  port: number;
  username: string;
  password: string;
}

function Stepper({ current }: { current: Step }) {
  const t = useTranslations('dvr.steps');
  const idx = STEPS.indexOf(current);
  return (
    <ol className="mb-5 flex flex-wrap gap-2 text-xs sm:text-sm" aria-label={t('label')}>
      {STEPS.map((s, i) => (
        <li
          key={s}
          aria-current={s === current ? 'step' : undefined}
          className={cn(
            'flex items-center gap-1.5 rounded-full border px-3 py-1',
            i < idx && 'border-transparent bg-success-bg text-success',
            s === current && 'border-primary bg-accent font-medium text-primary',
            i > idx && 'text-muted-foreground',
          )}
        >
          <span className="tabular">{i + 1}</span>
          <span>{t(s)}</span>
        </li>
      ))}
    </ol>
  );
}

export function DvrWizard() {
  const t = useTranslations('dvr');
  const tv = useTranslations('validation');
  const tc = useTranslations('common');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>('vendor');
  const [draft, setDraft] = useState<Draft>({ vendor: 'dahua', site_id: '', host: '', port: 554, username: '', password: '' });
  const [test, setTest] = useState<RecorderTestResult | null>(null);
  const [channels, setChannels] = useState<number[] | null>(null);
  const [channelCount, setChannelCount] = useState('4');
  const [subnet, setSubnet] = useState('');
  const [scan, setScan] = useState<RecorderDiscoverResult | null>(null);
  const sites = useSites();

  const hostForm = useForm({ resolver: zodResolver(hostStep), values: { site_id: draft.site_id, host: draft.host, port: draft.port } });
  const credForm = useForm({ resolver: zodResolver(credentialsStep), values: { username: draft.username, password: draft.password } });
  const hostSite = useWatch({ control: hostForm.control, name: 'site_id' });
  const nameForm = useForm<{ cameras: { channel: number; name: string; include: boolean }[] }>({ resolver: zodResolver(namingStep), defaultValues: { cameras: [] } });

  // POST /recorders/test: TCP + RTSP OPTIONS/DESCRIBE with Basic/Digest; credentials are never stored by the test.
  const testMut = useMutation({
    mutationFn: () => api.testRecorder({ site_id: draft.site_id, vendor: draft.vendor, host: draft.host, rtsp_port: draft.port, username: draft.username, password: draft.password }),
    onSuccess: (r) => {
      setTest(r);
      if (r.channels_detected) setChannelCount(String(r.channels_detected));
    },
    onError: () => setTest(null),
  });
  // POST /recorders/discover: RTSP scan of a private subnet (≤ /24) at the site.
  const scanMut = useMutation({ mutationFn: (cidr: string) => api.discoverRecorders({ site_id: draft.site_id || hostForm.getValues('site_id'), cidr }), onSuccess: setScan });
  const confirmChannels = () => {
    const n = channelCountSchema.safeParse(channelCount);
    if (!n.success) return;
    const list = Array.from({ length: n.data }, (_, i) => i + 1);
    setChannels(list);
    nameForm.reset({ cameras: list.map((ch) => ({ channel: ch, name: t('defaultName', { n: ch }), include: true })) });
    setStep('name');
  };
  const createMut = useMutation({
    mutationFn: (cams: { channel: number; name: string; include: boolean }[]) =>
      api.createRecorderWithCameras({
        site_id: draft.site_id,
        name: test?.result.server ? `${test.result.server} (${draft.host})` : `${t(`vendors.${draft.vendor}`)} (${draft.host})`,
        vendor: draft.vendor,
        host: draft.host,
        rtsp_port: draft.port,
        channels: channels?.length ?? cams.length,
        username: draft.username,
        password: draft.password,
        cameras: cams.filter((c) => c.include).map((c) => ({ channel: c.channel, name: c.name.trim(), analysis_enabled: true })),
      }),
    onSuccess: () => {
      setDraft((d) => ({ ...d, password: '' })); // never keep the DVR password in memory longer than needed
      void qc.invalidateQueries({ queryKey: ['cameras'] });
      void qc.invalidateQueries({ queryKey: ['sites'] });
    },
  });

  const hostErr = (k: 'site_id' | 'host' | 'port') => {
    const m = hostForm.formState.errors[k]?.message;
    return m ? tv(m === 'site' ? 'required' : m === 'required' ? 'required' : m) : undefined;
  };

  if (createMut.isSuccess) {
    return (
      <>
        <PageHeader title={t('title')} />
        <Card>
          <CardContent className="grid justify-items-center gap-3 py-10 text-center">
            <CheckCircle2 className="size-10 text-success" aria-hidden />
            <h2 className="text-lg font-semibold" role="status">{t('done', { count: createMut.data.cameras.length })}</h2>
            <p className="max-w-md text-sm text-muted-foreground">{t('doneHint')}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button asChild>
                <Link href="/cameras">{t('viewCameras')}</Link>
              </Button>
              {createMut.data.cameras[0] ? (
                <Button variant="outline" asChild>
                  <Link href={`/cameras/${createMut.data.cameras[0].id}/zones`}>{t('drawZones')}</Link>
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>
      </>
    );
  }

  return (
    <>
      <Link href="/cameras" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <Stepper current={step} />
      <Card>
        <CardContent className="p-4 sm:p-6">
          {step === 'vendor' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setStep('host');
              }}
              className="grid gap-4"
            >
              <fieldset className="grid gap-2">
                <legend className="mb-2 text-sm font-medium">{t('vendorQuestion')}</legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  {RECORDER_VENDORS.map((v) => (
                    <label key={v} className={cn('flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm', draft.vendor === v && 'border-primary bg-accent')}>
                      <input type="radio" name="vendor" value={v} checked={draft.vendor === v} onChange={() => setDraft((d) => ({ ...d, vendor: v, port: DEFAULT_PORTS[v] }))} className="accent-[var(--primary)]" />
                      <span>{t(`vendors.${v}`)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="flex justify-end">
                <Button type="submit">
                  {tc('next')} <ArrowRight aria-hidden />
                </Button>
              </div>
            </form>
          ) : null}

          {step === 'host' ? (
            <form
              noValidate
              className="grid gap-4"
              onSubmit={hostForm.handleSubmit((v) => {
                setDraft((d) => ({ ...d, ...v }));
                setStep('credentials');
              })}
            >
              <Field label={t('site')} required error={hostErr('site_id')}>
                <Select {...hostForm.register('site_id')}>
                  <option value="">{t('chooseSite')}</option>
                  {sites.data?.map((s) => <option key={s.id} value={s.id ?? ''}>{s.name}</option>)}
                </Select>
              </Field>
              <div className="grid gap-4 sm:grid-cols-[3fr_1fr]">
                <Field label={t('host')} required error={hostErr('host')} description={t('hostHint')}>
                  <Input {...hostForm.register('host')} autoComplete="off" spellCheck={false} placeholder="10.8.0.11" />
                </Field>
                <Field label={t('port')} required error={hostErr('port')}>
                  <Input type="number" inputMode="numeric" {...hostForm.register('port')} />
                </Field>
              </div>
              <div className="grid gap-2 rounded-md border p-3">
                <div className="grid gap-2 sm:grid-cols-[1fr_auto] sm:items-end">
                  <Field label={t('scanSubnet')} description={t('scanHint')} error={subnet && !subnetSchema.safeParse(subnet).success ? tv('subnet') : undefined}>
                    <Input value={subnet} onChange={(e) => setSubnet(e.target.value)} placeholder="192.168.1.0/24" spellCheck={false} autoComplete="off" />
                  </Field>
                  <Button
                    variant="outline"
                    loading={scanMut.isPending}
                    disabled={!subnetSchema.safeParse(subnet).success || !hostSite}
                    onClick={() => scanMut.mutate(subnet.trim())}
                    data-testid="scan-subnet"
                  >
                    <Radar aria-hidden /> {t('scan')}
                  </Button>
                </div>
                {scanMut.error ? <ErrorState error={scanMut.error} compact /> : null}
                {scan ? (
                  scan.found.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t('scanNone', { count: scan.scanned })}</p>
                  ) : (
                    <ul className="grid gap-1" aria-label={t('scanFound')}>
                      {scan.found.map((f) => (
                        <li key={`${f.host}:${f.port}`}>
                          <Button size="sm" variant="ghost" onClick={() => hostForm.reset({ ...hostForm.getValues(), host: f.host, port: f.port })}>
                            {f.host}:{f.port}{f.server ? ` · ${f.server}` : ''}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )
                ) : null}
              </div>
              <div className="flex justify-between gap-2">
                <Button variant="outline" onClick={() => setStep('vendor')}><ArrowLeft aria-hidden /> {tc('back')}</Button>
                <Button type="submit">{tc('next')} <ArrowRight aria-hidden /></Button>
              </div>
            </form>
          ) : null}

          {step === 'credentials' ? (
            <form
              noValidate
              className="grid gap-4"
              onSubmit={credForm.handleSubmit((v) => {
                setDraft((d) => ({ ...d, ...v }));
                setTest(null);
                setStep('test');
              })}
            >
              <p className="rounded-md bg-surface-2 p-3 text-sm text-muted-foreground">{t('credentialsNote')}</p>
              <Field label={t('username')} required error={credForm.formState.errors.username ? tv('required') : undefined}>
                <Input {...credForm.register('username')} autoComplete="off" spellCheck={false} />
              </Field>
              <Field label={t('password')} required error={credForm.formState.errors.password ? tv('required') : undefined}>
                <Input type="password" {...credForm.register('password')} autoComplete="new-password" />
              </Field>
              <div className="flex justify-between gap-2">
                <Button variant="outline" onClick={() => setStep('host')}><ArrowLeft aria-hidden /> {tc('back')}</Button>
                <Button type="submit">{tc('next')} <ArrowRight aria-hidden /></Button>
              </div>
            </form>
          ) : null}

          {step === 'test' ? (
            <div className="grid gap-4">
              <p className="text-sm text-muted-foreground">{t('testIntro', { host: `${draft.host}:${draft.port}` })}</p>
              <div>
                <Button onClick={() => testMut.mutate()} loading={testMut.isPending} data-testid="test-connection">
                  <PlugZap aria-hidden /> {t('testConnection')}
                </Button>
              </div>
              <div aria-live="polite">
                {testMut.error ? <ErrorState error={testMut.error} compact onRetry={() => testMut.mutate()} /> : null}
                {test ? (
                  test.ok ? (
                    <p className="flex items-center gap-2 rounded-md bg-success-bg p-3 text-sm text-success" data-testid="test-ok">
                      <CheckCircle2 className="size-4" aria-hidden />
                      {t('testOk', { model: test.result.server ?? test.result.vendor_hint ?? '—', ms: test.latency_ms ?? test.result.latency_ms })}
                    </p>
                  ) : (
                    <div className="grid gap-1 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">
                      <p className="flex items-center gap-2 font-medium">
                        <XCircle className="size-4" aria-hidden />
                        {t(`testErrors.${test.error_code ?? 'other'}`)}
                      </p>
                      <p className="text-foreground/80">{t(`testHelp.${test.error_code ?? 'other'}`)}</p>
                    </div>
                  )
                ) : null}
              </div>
              <div className="flex justify-between gap-2">
                <Button variant="outline" onClick={() => setStep('credentials')}><ArrowLeft aria-hidden /> {tc('back')}</Button>
                <Button disabled={!test?.ok} onClick={() => setStep('discover')}>{tc('next')} <ArrowRight aria-hidden /></Button>
              </div>
            </div>
          ) : null}

          {step === 'discover' ? (
            <form
              noValidate
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                confirmChannels();
              }}
            >
              <p className="text-sm text-muted-foreground">{test?.channels_detected ? t('channelsDetected', { count: test.channels_detected }) : t('channelsUnknown')}</p>
              <Field label={t('channelCount')} error={channelCountSchema.safeParse(channelCount).success ? undefined : tv('channelCount')}>
                <Input type="number" inputMode="numeric" min={1} max={64} value={channelCount} onChange={(e) => setChannelCount(e.target.value)} className="max-w-32" />
              </Field>
              <div className="flex justify-between gap-2">
                <Button variant="outline" onClick={() => setStep('test')}><ArrowLeft aria-hidden /> {tc('back')}</Button>
                <Button type="submit" data-testid="discover">{t('discover')}</Button>
              </div>
            </form>
          ) : null}

          {step === 'name' && channels ? (
            <form noValidate className="grid gap-4" onSubmit={nameForm.handleSubmit((v) => createMut.mutate(v.cameras))}>
              <p className="text-sm text-muted-foreground">{t('nameIntro', { count: channels.length })}</p>
              <ul className="grid gap-3 sm:grid-cols-2">
                {channels.map((ch, i) => {
                  const err = nameForm.formState.errors.cameras?.[i]?.name?.message;
                  return (
                    <li key={ch} className="grid gap-2 rounded-lg border p-3">
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Checkbox id={`inc-${i}`} {...nameForm.register(`cameras.${i}.include`)} />
                        <label htmlFor={`inc-${i}`}>{t('includeChannel', { n: ch })}</label>
                        {test?.resolution ? <span className="ms-auto tabular">{test.resolution}{test.codec ? ` · ${test.codec.toUpperCase()}` : ''}</span> : null}
                      </div>
                      <Field label={t('cameraName')} error={err ? tv(err) : undefined}>
                        <Input {...nameForm.register(`cameras.${i}.name`)} maxLength={80} />
                      </Field>
                    </li>
                  );
                })}
              </ul>
              {nameForm.formState.errors.cameras?.root?.message || nameForm.formState.errors.cameras?.message ? (
                <p role="alert" className="text-sm text-destructive">{tv('noCameras')}</p>
              ) : null}
              {createMut.error ? <p role="alert" className="text-sm text-destructive">{errMsg(createMut.error)}</p> : null}
              <div className="flex justify-between gap-2">
                <Button variant="outline" onClick={() => setStep('discover')}><ArrowLeft aria-hidden /> {tc('back')}</Button>
                <Button type="submit" loading={createMut.isPending} data-testid="create-cameras">{t('create')}</Button>
              </div>
            </form>
          ) : null}
        </CardContent>
      </Card>
    </>
  );
}
