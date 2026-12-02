'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useFieldArray, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { BellRing, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api/client';
import { asArray, asNumber, asRecord, asString } from '@/lib/api/json';
import { SEVERITIES, type EscalationPolicy, type NotificationSettings } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { enablePush, pushSupported } from '@/lib/push';
import { escalationSchema, NOTIFY_CHANNELS, notificationSchema, type EscalationForm, type NotificationForm } from './schema';

type Policy = NotificationSettings['my_policy'];

function formFrom(s: NotificationSettings, policy: Policy): NotificationForm {
  const qh = asRecord(policy?.quiet_hours);
  const channels = (policy?.channels ?? s.channels ?? ['whatsapp']).filter((c): c is (typeof NOTIFY_CHANNELS)[number] => (NOTIFY_CHANNELS as readonly string[]).includes(c));
  return {
    channels: channels.length ? channels : ['whatsapp'],
    locale: (policy?.locale ?? s.locale) === 'ta' ? 'ta' : 'en',
    quiet_hours: policy ? { enabled: Boolean(qh.enabled), start: asString(qh.start, '22:00'), end: asString(qh.end, '07:00') } : { enabled: s.quiet_hours.enabled, start: s.quiet_hours.start, end: s.quiet_hours.end },
    quiet_min_severity_passthrough: policy?.quiet_min_severity_passthrough === 'high' ? 'high' : 'critical',
    push_enabled: s.push_enabled,
    min_push_severity: s.min_push_severity,
    digest_enabled: Boolean(policy?.digest_enabled),
    daily_summary: Boolean(policy?.daily_summary),
  };
}

function PolicyForm({ settings, scope, canWrite }: { settings: NotificationSettings; scope: 'me' | 'tenant'; canWrite: boolean }) {
  const t = useTranslations('notifications');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const ts = useTranslations('severity');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const initial = formFrom(settings, scope === 'me' ? settings.my_policy : settings.tenant_policy);
  const form = useForm<NotificationForm>({ resolver: zodResolver(notificationSchema), defaultValues: initial });
  const e = form.formState.errors;
  const quiet = useWatch({ control: form.control, name: 'quiet_hours.enabled' });
  const save = useMutation({
    mutationFn: (v: NotificationForm) =>
      api.saveNotificationSettings({
        scope,
        channels: v.channels,
        locale: v.locale,
        quiet_hours: { enabled: v.quiet_hours.enabled, start: v.quiet_hours.start, end: v.quiet_hours.end, timezone: 'Asia/Kolkata' },
        quiet_min_severity_passthrough: v.quiet_min_severity_passthrough,
        digest_enabled: v.digest_enabled,
        daily_summary: v.daily_summary,
        ...(scope === 'me' ? { push_enabled: v.push_enabled, min_push_severity: v.min_push_severity } : {}),
      }),
    onSuccess: (s) => {
      qc.setQueryData(['notification-settings'], s);
      form.reset(formFrom(s, scope === 'me' ? s.my_policy : s.tenant_policy));
      toast.success(t('saved'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const id = (k: string) => `${scope}-${k}`;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{scope === 'me' ? t('mine') : t('tenantDefaults')}</CardTitle>
          <CardDescription>{scope === 'me' ? t('mineHint') : t('tenantDefaultsHint')}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="grid gap-4" data-testid={`policy-${scope}`}>
          <fieldset disabled={!canWrite} className="grid gap-4">
            <Controller
              control={form.control}
              name="channels"
              render={({ field }) => (
                <fieldset>
                  <legend className="mb-2 text-sm font-medium">{t('channels')}</legend>
                  <div className="flex flex-wrap gap-4">
                    {NOTIFY_CHANNELS.map((c) => (
                      <label key={c} className="flex min-h-8 items-center gap-2 text-sm">
                        <Checkbox
                          checked={field.value.includes(c)}
                          disabled={c === 'whatsapp' && scope === 'me' && Boolean(settings.user.whatsapp_opted_out)}
                          onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, c] : field.value.filter((x) => x !== c))}
                        />
                        {tc(`channels.${c}`)}
                      </label>
                    ))}
                  </div>
                  {e.channels ? <p role="alert" className="mt-1 text-xs text-destructive">{tv('channels')}</p> : null}
                </fieldset>
              )}
            />
            <Field label={t('language')}>
              <Select {...form.register('locale')}>
                <option value="ta">தமிழ்</option>
                <option value="en">English</option>
              </Select>
            </Field>
            <div className="flex items-center gap-3">
              <Controller control={form.control} name="quiet_hours.enabled" render={({ field }) => <Switch id={id('qh')} checked={field.value} onCheckedChange={field.onChange} />} />
              <Label htmlFor={id('qh')}>{t('quietEnabled')}</Label>
            </div>
            {quiet ? (
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('start')} error={e.quiet_hours?.start ? tv('time') : undefined}><Input type="time" {...form.register('quiet_hours.start')} /></Field>
                <Field label={t('end')} error={e.quiet_hours?.end ? tv(e.quiet_hours.end.message === 'sameTime' ? 'sameTime' : 'time') : undefined}><Input type="time" {...form.register('quiet_hours.end')} /></Field>
                <Field label={t('passthrough')} className="col-span-2">
                  <Select {...form.register('quiet_min_severity_passthrough')}>
                    <option value="critical">{ts('critical')}</option>
                    <option value="high">{ts('high')}</option>
                  </Select>
                </Field>
              </div>
            ) : null}
            {scope === 'me' ? (
              <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
                <div className="flex items-center gap-3">
                  <Controller control={form.control} name="push_enabled" render={({ field }) => <Switch id={id('push')} checked={field.value} onCheckedChange={field.onChange} />} />
                  <Label htmlFor={id('push')}>{t('pushEnabled')}</Label>
                </div>
                <Field label={t('minPushSeverity')}>
                  <Select {...form.register('min_push_severity')}>
                    {SEVERITIES.map((s) => <option key={s} value={s}>{ts(s)}</option>)}
                  </Select>
                </Field>
              </div>
            ) : null}
            <div className="flex flex-wrap gap-5">
              <div className="flex items-center gap-3">
                <Controller control={form.control} name="digest_enabled" render={({ field }) => <Switch id={id('digest')} checked={field.value} onCheckedChange={field.onChange} />} />
                <Label htmlFor={id('digest')}>{t('digest')}</Label>
              </div>
              <div className="flex items-center gap-3">
                <Controller control={form.control} name="daily_summary" render={({ field }) => <Switch id={id('daily')} checked={field.value} onCheckedChange={field.onChange} />} />
                <Label htmlFor={id('daily')}>{t('dailySummary')}</Label>
              </div>
            </div>
          </fieldset>
          {canWrite ? (
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => form.reset(initial)} disabled={!form.formState.isDirty}>{tc('reset')}</Button>
              <Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>{tc('save')}</Button>
            </div>
          ) : null}
        </form>
      </CardContent>
    </Card>
  );
}

function levelsOf(p: EscalationPolicy): EscalationForm['levels'] {
  return asArray(p.levels).map((raw) => {
    const l = asRecord(raw);
    const channels = asArray(l.channels).filter((c): c is (typeof NOTIFY_CHANNELS)[number] => (NOTIFY_CHANNELS as readonly unknown[]).includes(c));
    const fromTargets = asArray(l.targets).map((x) => asString(asRecord(x).user_id)).filter(Boolean);
    return { after_s: asNumber(l.after_s) ?? 0, user_ids: fromTargets, channels: channels.length ? channels : ['whatsapp'] };
  });
}

function EscalationEditor({ policy, canWrite }: { policy: EscalationPolicy; canWrite: boolean }) {
  const t = useTranslations('notifications');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, select: (p) => p.items });
  const people = [...new Map((members.data ?? []).map((m) => [m.user_id, m.full_name ?? m.email ?? m.user_id])).entries()];
  const form = useForm<EscalationForm>({ resolver: zodResolver(escalationSchema) as never, defaultValues: { levels: levelsOf(policy) } });
  const levels = useFieldArray({ control: form.control, name: 'levels' });
  const e = form.formState.errors;
  const save = useMutation({
    mutationFn: (v: EscalationForm) =>
      api.updateEscalationPolicy(policy.id ?? '', {
        levels: v.levels.map((l, i) => ({ level: i + 1, after_s: l.after_s, channels: l.channels, targets: l.user_ids.length ? l.user_ids.map((user_id) => ({ user_id })) : [{ watchman_support: true }] })),
      }),
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['escalation-policies'] });
      form.reset({ levels: levelsOf(p) });
      toast.success(t('saved'));
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>{t('escalation')} · {policy.name}</CardTitle><CardDescription>{t('escalationHint')}</CardDescription></div>
        {canWrite ? (
          <Button size="sm" variant="outline" disabled={levels.fields.length >= 5} onClick={() => levels.append({ after_s: (form.getValues('levels').at(-1)?.after_s ?? 0) + 120, user_ids: [], channels: ['whatsapp'] })}>
            <Plus aria-hidden /> {t('addLevel')}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <form noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="grid gap-3">
          <fieldset disabled={!canWrite}>
            <ol className="grid gap-3">
              {levels.fields.map((lvl, i) => {
                const le = e.levels?.[i];
                return (
                  <li key={lvl.id} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[auto_10rem_1fr_auto] sm:items-start">
                    <span className="tabular grid size-8 place-items-center rounded-full bg-accent font-semibold text-primary">{i + 1}</span>
                    <Field label={t('afterSeconds')} error={le?.after_s ? tv(le.after_s.message ?? 'number') : undefined}>
                      <Input type="number" inputMode="numeric" min={0} max={3600} {...form.register(`levels.${i}.after_s`)} />
                    </Field>
                    <div className="grid gap-3">
                      <Controller
                        control={form.control}
                        name={`levels.${i}.user_ids`}
                        render={({ field }) => (
                          <fieldset>
                            <legend className="mb-2 text-sm font-medium">{t('notify')}</legend>
                            <div className="flex flex-wrap gap-3">
                              {people.map(([uid, name]) => (
                                <label key={uid} className="flex min-h-8 items-center gap-2 text-sm">
                                  <Checkbox checked={field.value.includes(uid)} onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, uid] : field.value.filter((x) => x !== uid))} />
                                  {name}
                                </label>
                              ))}
                            </div>
                            {i === levels.fields.length - 1 && field.value.length === 0 ? <p className="mt-1 text-xs text-muted-foreground">{t('supportDesk')}</p> : null}
                            {le?.user_ids ? <p role="alert" className="mt-1 text-xs text-destructive">{tv('recipients')}</p> : null}
                          </fieldset>
                        )}
                      />
                      <Controller
                        control={form.control}
                        name={`levels.${i}.channels`}
                        render={({ field }) => (
                          <fieldset>
                            <legend className="mb-2 text-sm font-medium">{t('channels')}</legend>
                            <div className="flex flex-wrap gap-3">
                              {NOTIFY_CHANNELS.map((c) => (
                                <label key={c} className="flex min-h-8 items-center gap-2 text-sm">
                                  <Checkbox checked={field.value.includes(c)} onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, c] : field.value.filter((x) => x !== c))} />
                                  {tc(`channels.${c}`)}
                                </label>
                              ))}
                            </div>
                          </fieldset>
                        )}
                      />
                    </div>
                    {canWrite && levels.fields.length > 1 ? (
                      <Button size="icon" variant="ghost" onClick={() => levels.remove(i)} aria-label={t('removeLevel', { n: i + 1 })}><Trash2 aria-hidden /></Button>
                    ) : <span />}
                  </li>
                );
              })}
            </ol>
          </fieldset>
          {canWrite ? (
            <div className="flex justify-end">
              <Button type="submit" loading={save.isPending} disabled={!form.formState.isDirty}>{tc('save')}</Button>
            </div>
          ) : null}
        </form>
      </CardContent>
    </Card>
  );
}

function Devices({ settings }: { settings: NotificationSettings }) {
  const t = useTranslations('notifications');
  const qc = useQueryClient();
  const { me } = useMe();
  const [pending, setPending] = useState(false);
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>{t('devices')}</CardTitle><CardDescription>{t('devicesHint')}</CardDescription></div>
        {pushSupported() ? (
          <Button
            size="sm"
            variant="outline"
            loading={pending}
            onClick={async () => {
              setPending(true);
              const r = await enablePush(me.user.locale).catch(() => 'denied' as const);
              setPending(false);
              if (r === 'granted') {
                toast.success(t('pushOn'));
                void qc.invalidateQueries({ queryKey: ['notification-settings'] });
              } else toast.error(t(`pushResult.${r}`));
            }}
          >
            <BellRing aria-hidden /> {t('enableBrowserPush')}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        {settings.push_devices.length === 0 ? <p className="text-sm text-muted-foreground">{t('noDevices')}</p> : (
          <ul className="grid gap-2 text-sm">
            {settings.push_devices.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2">
                <Badge>{d.platform}</Badge>
                <span>{d.device_label ?? d.token_hint}</span>
                {d.last_seen_at ? <span className="text-xs text-muted-foreground"><Time value={d.last_seen_at} mode="relative" /></span> : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function NotificationsView() {
  const t = useTranslations('notifications');
  const { can } = useMe();
  const q = useQuery({ queryKey: ['notification-settings'], queryFn: api.notificationSettings });
  const policies = useQuery({ queryKey: ['escalation-policies'], queryFn: api.escalationPolicies, select: (p) => p.items });
  const canWrite = can('notifications:write');
  const defaultPolicy = policies.data?.find((p) => p.is_default) ?? policies.data?.[0];
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={q} rows={6}>
        {(s) => (
          <div className="grid gap-5">
            {s.user.whatsapp_opted_out ? <p role="status" className="rounded-md bg-warning-bg p-3 text-sm text-warning">{t('optedOutNotice')}</p> : null}
            <div className="grid gap-5 lg:grid-cols-2">
              <PolicyForm settings={s} scope="me" canWrite={can('notifications:read')} />
              {s.can_edit_tenant ? <PolicyForm settings={s} scope="tenant" canWrite={canWrite} /> : <Devices settings={s} />}
            </div>
            {defaultPolicy ? <EscalationEditor key={`${defaultPolicy.id}-${defaultPolicy.version}`} policy={defaultPolicy} canWrite={canWrite} /> : null}
            {s.can_edit_tenant ? <Devices settings={s} /> : null}
          </div>
        )}
      </QueryView>
    </>
  );
}
