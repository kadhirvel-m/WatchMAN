'use client';
/**
 * /cameras/new — chooser between the DVR/NVR wizard (kept as-is: its flow is covered by e2e), the full
 * recorder set-up with ONVIF discovery and connection choice, and a single IP camera form (RTSP).
 */
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Camera, HardDrive, Network } from 'lucide-react';
import { ApiError, post } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { DvrWizard } from '@/features/cameras/dvr-wizard';
import { useSiteList } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, LinkButton, Section, useWriteAccess } from '@/features/configure-shared/ui';

const KINDS = ['general', 'entrance', 'counter_overhead', 'safe', 'anpr', 'dock', 'gate', 'perimeter', 'workshop', 'ptz'] as const;
type Mode = 'dvr' | 'ip';

export function CameraNewV2() {
  const t = useTranslations('cameraSetup');
  const [mode, setMode] = useState<Mode>('dvr');
  const opts = [
    { v: 'dvr' as const, icon: <HardDrive />, href: undefined },
    { v: 'recorder' as const, icon: <Network />, href: '/recorders/new' },
    { v: 'ip' as const, icon: <Camera />, href: undefined },
  ];
  return (
    <>
      <BackLink href="/cameras" label={t('kpi.total')} />
      <div role="radiogroup" aria-label={t('modeLabel')} className="mb-4 grid gap-2 sm:grid-cols-3" data-testid="camera-new-mode">
        {opts.map((o) => {
          const body = (
            <>
              <span className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-primary [&_svg]:size-4" aria-hidden>{o.icon}</span>
              <span className="grid min-w-0 text-start"><span className="text-[13px] font-medium">{t(`mode.${o.v}.title`)}</span><span className="text-xs text-muted-foreground">{t(`mode.${o.v}.desc`)}</span></span>
            </>
          );
          const cls = 'flex items-start gap-3 rounded-lg border p-3 outline-none focus-visible:outline-2 focus-visible:outline-ring';
          if (o.href) return <Link key={o.v} href={o.href} className={cn(cls, 'border-border bg-surface hover:border-border-strong')}>{body}</Link>;
          const on = mode === o.v;
          return (
            <button key={o.v} type="button" role="radio" aria-checked={on} onClick={() => setMode(o.v as Mode)} className={cn(cls, on ? 'border-primary bg-accent' : 'border-border bg-surface hover:border-border-strong')}>
              {body}
            </button>
          );
        })}
      </div>
      {mode === 'dvr' ? <DvrWizard /> : <IpCameraForm />}
    </>
  );
}

function IpCameraForm() {
  const t = useTranslations('cameraSetup');
  const tc = useTranslations('cfgCommon');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const sites = useSiteList();
  const access = useWriteAccess('cameras:write');
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);
  const schema = z.object({
    site_id: z.string().min(1, t('required')),
    name: z.string().trim().min(1, t('required')).max(120),
    kind: z.enum(KINDS),
    rtsp: z.string().trim().regex(/^rtsps?:\/\/[^@\s]+$/, t('rtspInvalid')),
    username: z.string().max(128),
    password: z.string().max(256),
  });
  type F = z.infer<typeof schema>;
  const form = useForm<F>({ resolver: zodResolver(schema), defaultValues: { site_id: '', name: '', kind: 'general', rtsp: '', username: '', password: '' } });
  const siteId = useWatch({ control: form.control, name: 'site_id' });
  const kindV = useWatch({ control: form.control, name: 'kind' });
  const save = useMutation({
    mutationFn: (v: F) => post('/cameras', { body: { site_id: v.site_id, name: v.name, kind: v.kind, rtsp_url_main: v.rtsp, analysis_enabled: true, ...(v.username && v.password ? { credentials: { username: v.username, password: v.password } } : {}) } }),
    onSuccess: (c, v) => {
      void qc.invalidateQueries({ queryKey: ['cameras'] });
      setCreated({ id: c.id ?? '', name: v.name });
      toast.success(t('ipCreated', { name: v.name }));
      form.reset();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) form.setError('name', { message: t('nameTaken') });
      else toast.error(errMsg(e));
    },
  });
  const e = form.formState.errors;
  return (
    <>
      <PageHeader title={t('ipTitle')} description={t('newSubtitle')} />
      <AccessBanner reason={access.reason} />
      {created ? <Banner kind="info" className="mb-4 rounded-lg border" action={<LinkButton href={`/cameras/${created.id}`} size="xs" variant="secondary">{t('openCamera')}</LinkButton>}>{t('ipCreated', { name: created.name })}</Banner> : null}
      <form className="grid max-w-2xl gap-4" noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))}>
        <Section title={t('ipTitle')}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tc('site')} error={e.site_id?.message}>{(p) => <Select id={p.id} value={siteId} onValueChange={(v) => form.setValue('site_id', v, { shouldValidate: true })} options={(sites.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))} placeholder={tc('site')} className="w-full" />}</Field>
            <Field label={tc('name')} error={e.name?.message}>{(p) => <Input {...p} {...form.register('name')} />}</Field>
            <Field label={t('cols.kind')}>{(p) => <Select id={p.id} value={kindV} onValueChange={(v) => form.setValue('kind', v as F['kind'])} options={KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} className="w-full" />}</Field>
            <Field label={t('rtsp')} hint={t('rtspHint')} error={e.rtsp?.message} className="sm:col-span-2">{(p) => <Input {...p} {...form.register('rtsp')} dir="ltr" inputMode="url" placeholder="rtsp://192.168.1.80:554/stream1" />}</Field>
            <Field label={t('username')}>{(p) => <Input {...p} {...form.register('username')} autoComplete="off" dir="ltr" />}</Field>
            <Field label={t('password')}>{(p) => <Input {...p} {...form.register('password')} type="password" autoComplete="new-password" dir="ltr" />}</Field>
          </div>
        </Section>
        <div className="flex justify-end"><Button type="submit" loading={save.isPending} disabled={!access.allowed} data-testid="ip-create">{t('createIp')}</Button></div>
      </form>
    </>
  );
}
