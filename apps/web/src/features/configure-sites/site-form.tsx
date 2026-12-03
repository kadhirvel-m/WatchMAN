'use client';
/**
 * Add site (/sites/new) and edit site (/sites/[id]/edit): identity, connection mode (port-forward needs a
 * signed risk acknowledgement), timezone, address, business hours (overnight allowed), shadow mode.
 * Edit adds If-Match saves with 412 handling, timezone-change warning and decommission with typed confirm.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm, Controller, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Building2, Cable, Network, ShieldAlert, Trash2, Wifi } from 'lucide-react';
import { ApiError, del, patch, post } from '@/lib/api/client';
import { bodyObject } from '@/lib/api/json';
import { cn } from '@/lib/utils';
import { useCrumb } from '@/components/shell/shell-context';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Checkbox, RadioGroup, Radio, Switch } from '@/components/ds/controls';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { ErrorState, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useSite } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, isConflict, PageSkeleton, Section, useWriteAccess } from '@/features/configure-shared/ui';
import { VersionHistory } from '@/features/configure-shared/versions';
import { PRESETS, validateSlots, WeekEditor, type DaySlot } from '@/features/configure-shared/week-editor';
import { CONNECTION_MODES, readAddress, readHours, SITE_KINDS, TIMEZONES, writeHours, type ConnectionMode, type Site } from './site-model';

const schema = z
  .object({
    name: z.string().trim().min(1, 'required').max(200, 'tooLong'),
    code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/, 'code'),
    kind: z.enum(SITE_KINDS),
    connection_mode: z.enum(CONNECTION_MODES),
    risk_ack: z.boolean(),
    timezone: z.string().min(1),
    line1: z.string().trim().max(200, 'tooLong'),
    line2: z.string().trim().max(200, 'tooLong'),
    city: z.string().trim().min(1, 'required').max(80, 'tooLong'),
    state: z.string().trim().max(80, 'tooLong'),
    pincode: z.string().trim().regex(/^(\d{6})?$/, 'pincode'),
    landmark: z.string().trim().max(120, 'tooLong'),
    latitude: z.string().trim().refine((v) => v === '' || (Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 90), 'latitude'),
    longitude: z.string().trim().refine((v) => v === '' || (Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 180), 'longitude'),
    upload: z.string().trim().refine((v) => v === '' || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 10000), 'upload'),
    shadow: z.boolean(),
  })
  .refine((v) => v.connection_mode !== 'port_forward' || v.risk_ack, { path: ['risk_ack'], message: 'riskAck' });
type FormValues = z.infer<typeof schema>;

const MODE_ICON: Record<ConnectionMode, React.ReactNode> = { connector: <Wifi aria-hidden />, port_forward: <Network aria-hidden />, direct_fibre: <Cable aria-hidden /> };

function defaults(site?: Site): FormValues {
  const a = readAddress(site?.address);
  return {
    name: site?.name ?? '',
    code: site?.code ?? '',
    kind: (SITE_KINDS as readonly string[]).includes(site?.kind ?? '') ? (site!.kind as FormValues['kind']) : 'shop',
    connection_mode: (CONNECTION_MODES as readonly string[]).includes(site?.connection_mode ?? '') ? (site!.connection_mode as ConnectionMode) : 'connector',
    risk_ack: !!site?.risk_ack_signed_at,
    timezone: site?.timezone ?? 'Asia/Kolkata',
    line1: a.line1,
    line2: a.line2,
    city: a.city,
    state: a.state || 'Tamil Nadu',
    pincode: a.pincode,
    landmark: a.landmark,
    latitude: site?.latitude != null ? String(site.latitude) : '',
    longitude: site?.longitude != null ? String(site.longitude) : '',
    upload: site?.upload_mbps_tested != null ? String(site.upload_mbps_tested) : '',
    shadow: site ? !!site.shadow_mode_until && Date.parse(site.shadow_mode_until) > Date.now() : true,
  };
}

export function SiteNewView() {
  const t = useTranslations('siteSetup');
  return (
    <>
      <BackLink href="/sites" label={t('backToSites')} />
      <PageHeader title={t('newTitle')} description={t('newSubtitle')} />
      <SiteForm />
    </>
  );
}

export function SiteEditView({ id }: { id: string }) {
  const t = useTranslations('siteSetup');
  const q = useSite(id);
  useCrumb(q.data?.name ? t('editCrumb') : null);
  if (q.isPending) return <PageSkeleton cards={2} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      <BackLink href={`/sites/${id}`} label={t('backToSite', { name: q.data.name ?? '' })} />
      <PageHeader title={t('editTitle', { name: q.data.name ?? '' })} description={t('editSubtitle')} />
      <SiteForm key={`${q.data.id}-${q.data.config_version}`} site={q.data} reload={() => void q.refetch()} />
    </>
  );
}

function SiteForm({ site, reload }: { site?: Site; reload?: () => void }) {
  const t = useTranslations('siteSetup');
  const tc = useTranslations('cfgCommon');
  const errMsg = useErrorMessage();
  const router = useRouter();
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const editing = !!site;
  const initialHours = useMemo(() => (site ? readHours(site.business_hours) : { slots: PRESETS.shop, holidays: [], arming: { mode: 'auto' as const, arm_after_min: 15, disarm_before_min: 10 } }), [site]);
  const [slots, setSlots] = useState<DaySlot[]>(initialHours.slots);
  const [conflict, setConflict] = useState(false);
  const [planLimit, setPlanLimit] = useState<string | null>(null);
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: defaults(site), mode: 'onBlur' });
  const { register, handleSubmit, control, formState, setError } = form;
  const mode = useWatch({ control, name: 'connection_mode' });
  const tz = useWatch({ control, name: 'timezone' });
  const hoursInvalid = validateSlots(slots).length > 0;
  const err = (k: keyof FormValues) => {
    const m = formState.errors[k]?.message;
    return m ? t(`errors.${m}`) : undefined;
  };

  useEffect(() => {
    if (!formState.isDirty) return;
    const onBefore = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [formState.isDirty]);

  const save = useMutation({
    mutationFn: async (v: FormValues) => {
      const address = bodyObject({ ...(site?.address && typeof site.address === 'object' ? (site.address as object) : {}), line1: v.line1, line2: v.line2, city: v.city, state: v.state, pincode: v.pincode, landmark: v.landmark });
      const common = {
        name: v.name.trim(),
        code: v.code.trim().toUpperCase(),
        kind: v.kind,
        connection_mode: v.connection_mode,
        timezone: v.timezone,
        address,
        business_hours: bodyObject(writeHours({ ...initialHours, slots }, site?.business_hours)),
        ...(v.latitude ? { latitude: Number(v.latitude) } : {}),
        ...(v.longitude ? { longitude: Number(v.longitude) } : {}),
        ...(v.upload ? { upload_mbps_tested: Number(v.upload) } : {}),
        risk_ack_signed_at: v.connection_mode === 'port_forward' ? (site?.risk_ack_signed_at ?? new Date().toISOString()) : null,
        shadow_mode_until: v.shadow ? (site?.shadow_mode_until && Date.parse(site.shadow_mode_until) > Date.now() ? site.shadow_mode_until : new Date(Date.now() + 14 * 86_400_000).toISOString()) : null,
      };
      if (site?.id) return patch('/sites/{id}', { params: { id: site.id }, body: common, headers: site.config_version ? { 'If-Match': String(site.config_version) } : {} });
      return post('/sites', { body: { ...common, status: v.shadow ? 'shadow' : 'onboarding' } });
    },
    onSuccess: async (s) => {
      await qc.invalidateQueries({ queryKey: ['sites'] });
      toast.success(editing ? t('savedToast', { name: s.name ?? '' }) : t('createdToast', { name: s.name ?? '' }));
      form.reset(form.getValues());
      router.push(`/sites/${s.id}${editing ? '' : '?tab=overview&new=1'}`);
    },
    onError: (e) => {
      if (isConflict(e) && editing) return setConflict(true);
      if (e instanceof ApiError && e.status === 422 && (e.problem.code === 'duplicate_code' || /code/i.test(e.problem.detail ?? ''))) return setError('code', { message: 'duplicate' }, { shouldFocus: true });
      if (e instanceof ApiError && (e.status === 402 || (e.status === 409 && /plan|limit/i.test(e.problem.detail ?? '')))) return setPlanLimit(e.problem.detail ?? t('planLimit'));
      toast.error(errMsg(e));
    },
  });

  const decommission = useMutation({
    mutationFn: () => del('/sites/{id}', { params: { id: site!.id! } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['sites'] });
      toast.success(t('decommissioned', { name: site?.name ?? '' }));
      router.push('/sites');
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const disabled = !access.allowed;
  return (
    <form onSubmit={handleSubmit((v) => save.mutate(v))} noValidate className="grid gap-4" aria-label={editing ? t('editTitle', { name: site.name ?? '' }) : t('newTitle')}>
      <AccessBanner reason={access.reason} className="mb-0" />
      {conflict ? <ConflictNotice className="mb-0" onReload={() => { setConflict(false); reload?.(); }} /> : null}
      {planLimit ? (
        <Banner kind="readonly" className="rounded-lg border" action={<Link href="/billing" className="underline">{t('upgrade')}</Link>} data-testid="plan-limit">
          {planLimit}
        </Banner>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 content-start gap-4">
          <Section title={t('identity')} icon={<Building2 />}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('fields.name')} error={err('name')} className="sm:col-span-2">
                {(p) => <Input {...p} {...register('name')} disabled={disabled} placeholder={t('placeholders.name')} autoComplete="off" />}
              </Field>
              <Field label={t('fields.code')} hint={t('hints.code')} error={err('code')}>
                {(p) => <Input {...p} {...register('code')} disabled={disabled} className="font-mono uppercase" maxLength={32} placeholder="TNR" autoComplete="off" />}
              </Field>
              <Field label={t('fields.kind')}>
                {(p) => (
                  <Controller control={control} name="kind" render={({ field }) => (
                    <Select id={p.id} value={field.value} onValueChange={field.onChange} disabled={disabled} options={SITE_KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} className="w-full" />
                  )} />
                )}
              </Field>
            </div>
          </Section>

          <Section title={t('connection')} description={t('connectionHint')} icon={<Network />}>
            <Controller control={control} name="connection_mode" render={({ field }) => (
              <RadioGroup value={field.value} onValueChange={field.onChange} disabled={disabled} aria-label={t('connection')} className="grid gap-2 md:grid-cols-3">
                {CONNECTION_MODES.map((m) => (
                  <label key={m} className={cn('flex cursor-pointer gap-3 rounded-xl border p-3 transition-colors', field.value === m ? 'border-primary bg-accent' : 'border-border hover:border-border-strong')}>
                    <Radio value={m} className="mt-0.5" aria-describedby={`mode-${m}-d`} />
                    <span className="grid gap-1">
                      <span className="flex items-center gap-1.5 text-[13px] font-medium [&_svg]:size-4">{MODE_ICON[m]}{t(`modes.${m}.title`)}</span>
                      <span id={`mode-${m}-d`} className="text-xs text-muted-foreground">{t(`modes.${m}.desc`)}</span>
                      {m === 'connector' ? <span className="text-[11px] font-medium text-success">{t('recommended')}</span> : null}
                    </span>
                  </label>
                ))}
              </RadioGroup>
            )} />
            {mode === 'port_forward' ? (
              <div className="mt-3 grid gap-2 rounded-xl border border-warning/40 bg-warning-bg p-3 text-[13px]" data-testid="risk-ack">
                <p className="flex items-center gap-2 font-medium text-warning"><ShieldAlert className="size-4" aria-hidden />{t('risk.title')}</p>
                <ul className="list-disc ps-5 text-xs text-muted-foreground">
                  <li>{t('risk.p1')}</li>
                  <li>{t('risk.p2')}</li>
                  <li>{t('risk.p3')}</li>
                </ul>
                <Controller control={control} name="risk_ack" render={({ field }) => (
                  <label className="flex items-start gap-2 text-xs">
                    <Checkbox checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} disabled={disabled} aria-invalid={formState.errors.risk_ack ? true : undefined} className="mt-0.5" />
                    {t('risk.ack')}
                  </label>
                )} />
                {err('risk_ack') ? <p role="alert" className="text-xs text-destructive">{err('risk_ack')}</p> : null}
              </div>
            ) : null}
          </Section>

          <Section title={t('address')}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('fields.line1')} error={err('line1')} className="sm:col-span-2">{(p) => <Input {...p} {...register('line1')} disabled={disabled} autoComplete="address-line1" />}</Field>
              <Field label={t('fields.line2')} error={err('line2')} className="sm:col-span-2">{(p) => <Input {...p} {...register('line2')} disabled={disabled} autoComplete="address-line2" />}</Field>
              <Field label={t('fields.city')} error={err('city')}>{(p) => <Input {...p} {...register('city')} disabled={disabled} autoComplete="address-level2" />}</Field>
              <Field label={t('fields.state')} error={err('state')}>{(p) => <Input {...p} {...register('state')} disabled={disabled} autoComplete="address-level1" />}</Field>
              <Field label={t('fields.pincode')} error={err('pincode')}>{(p) => <Input {...p} {...register('pincode')} disabled={disabled} inputMode="numeric" maxLength={6} autoComplete="postal-code" />}</Field>
              <Field label={t('fields.landmark')} error={err('landmark')}>{(p) => <Input {...p} {...register('landmark')} disabled={disabled} />}</Field>
              <Field label={t('fields.latitude')} error={err('latitude')} hint={t('hints.coords')}>{(p) => <Input {...p} {...register('latitude')} disabled={disabled} inputMode="decimal" />}</Field>
              <Field label={t('fields.longitude')} error={err('longitude')}>{(p) => <Input {...p} {...register('longitude')} disabled={disabled} inputMode="decimal" />}</Field>
            </div>
          </Section>

          <Section title={t('hours')} description={t('hoursHint')}>
            <WeekEditor value={slots} onChange={setSlots} disabled={disabled} testId="site-hours" />
          </Section>
        </div>

        <div className="grid content-start gap-4">
          <Section title={t('operations')}>
            <div className="grid gap-4">
              <Field label={t('fields.timezone')}>
                {(p) => (
                  <Controller control={control} name="timezone" render={({ field }) => (
                    <Select id={p.id} value={field.value} onValueChange={field.onChange} disabled={disabled} options={TIMEZONES.map((z) => ({ value: z, label: z }))} className="w-full" />
                  )} />
                )}
              </Field>
              {editing && tz !== (site.timezone ?? 'Asia/Kolkata') ? <p role="status" className="rounded-md bg-warning-bg p-2 text-xs text-warning" data-testid="tz-warning">{t('tzWarning')}</p> : null}
              <Field label={t('fields.upload')} hint={t('hints.upload')} error={err('upload')}>{(p) => <Input {...p} {...register('upload')} disabled={disabled} inputMode="decimal" />}</Field>
              <Controller control={control} name="shadow" render={({ field }) => (
                <label className="flex items-start justify-between gap-3 text-[13px]">
                  <span className="grid gap-0.5">
                    <span className="font-medium">{t('fields.shadow')}</span>
                    <span className="text-xs text-muted-foreground">{t('hints.shadow')}</span>
                  </span>
                  <Switch checked={field.value} onCheckedChange={field.onChange} disabled={disabled} aria-label={t('fields.shadow')} />
                </label>
              )} />
            </div>
          </Section>
          <div className="sticky top-20 grid gap-2 rounded-xl border border-border bg-surface p-3 shadow-card">
            <Button type="submit" loading={save.isPending} disabled={disabled || hoursInvalid} data-testid="site-save">
              {editing ? tc('saveChanges') : t('create')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => router.push(editing ? `/sites/${site.id}` : '/sites')}>{tc('cancel')}</Button>
            {hoursInvalid ? <p role="alert" className="text-xs text-destructive">{t('fixHours')}</p> : null}
          </div>
          {editing ? (
            <>
              <VersionHistory entityType="sites" entityId={site.id ?? undefined} canRollback={access.allowed} limit={8} invalidate={[['sites']]} onRestored={() => reload?.()} />
              <Section title={t('danger.title')} className="border-destructive/30">
                <p className="mb-3 text-xs text-muted-foreground">{t('danger.desc')}</p>
                <ConfirmDialog
                  trigger={<Button type="button" variant="destructive-outline" disabled={disabled} data-testid="decommission"><Trash2 aria-hidden />{t('danger.action')}</Button>}
                  title={t('danger.confirmTitle', { name: site.name ?? '' })}
                  description={t('danger.confirmDesc')}
                  confirmLabel={t('danger.action')}
                  confirmText={site.code ?? 'DELETE'}
                  onConfirm={() => decommission.mutateAsync()}
                />
              </Section>
            </>
          ) : null}
        </div>
      </div>
    </form>
  );
}
