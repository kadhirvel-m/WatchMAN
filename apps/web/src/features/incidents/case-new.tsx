'use client';
/**
 * /incidents/new — open a case file. Prefills from ?alert_id= (promote an alert to a case). One Idempotency-Key
 * per form mount so a double click (or a retry after a flaky network) never creates two cases.
 */
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { parseAsString, useQueryState } from 'nuqs';
import { useForm, useWatch, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BriefcaseBusiness } from 'lucide-react';
import { post } from '@/lib/api/client';
import { useNames, useSites } from '@/lib/api/hooks';
import { Time } from '@/components/common/time';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Checkbox, Switch } from '@/components/ds/controls';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { SeverityBadge } from '@/components/common/badges';
import { useAlertList } from '@/features/monitor-shared/api';
import { BackLink, WriteGateBanner, gateHint, noteWriteError, useRuleNames, useWriteGate } from '@/features/monitor-shared/ui';
import { PRIORITIES } from './case-meta';

export const caseSchema = z.object({
  title: z.string().trim().min(4, 'short').max(160, 'long'),
  description: z.string().trim().max(4000, 'long'),
  priority: z.enum(PRIORITIES),
  site_id: z.string(),
  legal_hold: z.boolean(),
  alert_ids: z.array(z.string()).max(50),
});
type V = z.infer<typeof caseSchema>;

const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `case-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function CaseNew() {
  const t = useTranslations('incidentCases.new');
  const tc = useTranslations('incidentCases');
  const tg = useTranslations('monShared');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const gate = useWriteGate('incidents:write');
  const names = useNames();
  const rule = useRuleNames();
  const sites = useSites();
  const [alertId] = useQueryState('alert_id', parseAsString.withDefault(''));
  const [idemKey] = useState(newKey);
  const recent = useAlertList({ status: 'open', limit: 50 });
  const seedAlert = (recent.data ?? []).find((a) => a.id === alertId);
  const form = useForm<V>({
    resolver: zodResolver(caseSchema) as never,
    defaultValues: { title: '', description: '', priority: 'p2', site_id: '', legal_hold: false, alert_ids: alertId ? [alertId] : [] },
  });
  // Prefill title/site from the promoted alert once it loads (only while the fields are untouched).
  const prefill = useMemo(() => (seedAlert ? { title: t('fromAlert', { rule: rule(seedAlert.rule_id), camera: names.camera(seedAlert.camera_id) }), site: seedAlert.site_id ?? '' } : null), [seedAlert, t, rule, names]);
  const m = useMutation({
    mutationFn: (v: V) =>
      post('/incidents', {
        headers: { 'Idempotency-Key': idemKey },
        body: {
          kind: 'security_case',
          title: v.title || prefill?.title || '',
          description: v.description,
          priority: v.priority,
          site_id: v.site_id || prefill?.site || null,
          legal_hold: v.legal_hold,
          alert_ids: v.alert_ids,
          status: 'open',
        },
      }),
    onSuccess: (inc) => {
      toast.success(t('created'));
      void qc.invalidateQueries({ queryKey: ['incidents'] });
      router.push(`/incidents/${inc.id}`);
    },
    onError: (e) => {
      noteWriteError(e);
      toast.error(errMsg(e));
    },
  });
  const e = form.formState.errors;
  const titleNow = useWatch({ control: form.control, name: 'title' });
  const siteNow = useWatch({ control: form.control, name: 'site_id' });
  const msg = (k?: string) => (k ? t(`errors.${k as 'short'}`) : undefined);
  const siteOptions = [{ value: '', label: tg('noValue') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))];
  return (
    <>
      <WriteGateBanner />
      <BackLink href="/incidents" label={tc('back')} />
      <PageHeader title={t('title')} description={t('description')} />
      <form
        noValidate
        className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]"
        onSubmit={form.handleSubmit((v) => {
          if (!v.title && prefill) v.title = prefill.title;
          m.mutate(v);
        })}
      >
        <Card>
          <CardContent className="grid gap-4 pt-4">
            <Field label={t('fields.title')} hint={prefill && !titleNow ? t('titleHint', { title: prefill.title }) : undefined} error={msg(e.title?.message)}>
              {(p) => <Input {...p} {...form.register('title')} placeholder={prefill?.title ?? t('titlePlaceholder')} maxLength={160} />}
            </Field>
            <Field label={t('fields.description')} hint={t('descriptionHint')} error={msg(e.description?.message)}>
              {(p) => <Textarea {...p} rows={5} {...form.register('description')} />}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={tg('priority')}>
                {(p) => (
                  <Controller
                    control={form.control}
                    name="priority"
                    render={({ field }) => <Select id={p.id} label={tg('priority')} value={field.value} onValueChange={field.onChange} options={PRIORITIES.map((x) => ({ value: x, label: tc(`priority.${x}`) }))} />}
                  />
                )}
              </Field>
              <Field label={tg('site')} hint={prefill?.site && !siteNow ? names.site(prefill.site) : undefined}>
                {(p) => <Controller control={form.control} name="site_id" render={({ field }) => <Select id={p.id} label={tg('site')} value={field.value} onValueChange={field.onChange} options={siteOptions} />} />}
              </Field>
            </div>
            <label className="flex items-start gap-3 rounded-lg border border-border p-3">
              <Controller control={form.control} name="legal_hold" render={({ field }) => <Switch checked={field.value} onCheckedChange={field.onChange} aria-describedby="hold-hint" />} />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">{t('fields.hold')}</span>
                <span id="hold-hint" className="text-xs text-muted-foreground">{t('holdHint')}</span>
              </span>
            </label>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="grid gap-2 pt-4">
            <p className="text-sm font-medium">{t('attach')}</p>
            <p className="text-xs text-muted-foreground">{t('attachHint')}</p>
            {recent.isPending ? (
              <SkeletonRows rows={4} />
            ) : (
              <Controller
                control={form.control}
                name="alert_ids"
                render={({ field }) => (
                  <ul className="grid max-h-96 gap-1 overflow-y-auto" aria-label={t('attach')}>
                    {(recent.data ?? []).slice(0, 30).map((a) => {
                      const checked = field.value.includes(a.id ?? '');
                      return (
                        <li key={a.id}>
                          <label className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-surface-2">
                            <Checkbox className="mt-0.5" checked={checked} onCheckedChange={() => field.onChange(checked ? field.value.filter((x) => x !== a.id) : [...field.value, a.id ?? ''])} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px]">{rule(a.rule_id)}</span>
                              <span className="block truncate text-xs text-muted-foreground">
                                {names.camera(a.camera_id)} · <Time value={a.created_at} mode="relative" />
                              </span>
                            </span>
                            <SeverityBadge severity={a.severity} />
                          </label>
                        </li>
                      );
                    })}
                    {!recent.data?.length ? <li className="px-2 py-1 text-xs text-muted-foreground">{t('noAlerts')}</li> : null}
                  </ul>
                )}
              />
            )}
          </CardContent>
        </Card>
        <div className="flex flex-wrap justify-end gap-2 lg:col-span-2">
          <Button type="button" variant="ghost" onClick={() => router.push('/incidents')}>
            {tg('cancel')}
          </Button>
          <Button type="submit" loading={m.isPending} disabled={!gate.allowed || m.isPending} title={gateHint(tg, gate.reason)} data-testid="create-case">
            <BriefcaseBusiness aria-hidden /> {t('submit')}
          </Button>
        </div>
      </form>
    </>
  );
}
