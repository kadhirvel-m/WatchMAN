'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api/client';
import { SEVERITIES, type RuleConfig, type RuleDefinition } from '@/lib/api/types';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { useErrorMessage } from '@/components/common/states';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { localized } from '@/lib/utils';
import { buildRuleConfigSchema, defaultParams } from './rule-schema';

const DAYS = [1, 2, 3, 4, 5, 6, 0];

export function RuleConfigDialog({ def, config, siteId, canWrite, onClose }: { def: RuleDefinition; config: RuleConfig | null; siteId: string; canWrite: boolean; onClose: () => void }) {
  const t = useTranslations('rules');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const ts = useTranslations('severity');
  const td = useTranslations('days');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const cams = useQuery({ queryKey: ['cameras', { site: siteId, status: '' }], queryFn: () => api.cameras({ site_id: siteId }) });
  const versions = useQuery({ queryKey: ['rule-versions', config?.id], queryFn: () => api.ruleConfigVersions(config!.id), enabled: Boolean(config) });

  type FormValues = Pick<RuleConfig, 'enabled' | 'severity' | 'params' | 'schedule' | 'cooldown_s' | 'verification' | 'camera_ids'>;
  const form = useForm<FormValues>({
    resolver: zodResolver(buildRuleConfigSchema(def)) as never,
    defaultValues: config
      ? { enabled: config.enabled, severity: config.severity, params: { ...defaultParams(def), ...config.params }, schedule: config.schedule, cooldown_s: config.cooldown_s, verification: config.verification, camera_ids: config.camera_ids }
      : { enabled: true, severity: def.default_severity, params: defaultParams(def), schedule: { mode: 'always', days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '23:59' }, cooldown_s: 600, verification: def.requires_verification ? 'ai' : 'none', camera_ids: [] },
  });
  const e = form.formState.errors;
  const mode = useWatch({ control: form.control, name: 'schedule.mode' });

  const save = useMutation({
    mutationFn: (v: FormValues) =>
      api.saveRuleConfig({ ...v, rule_id: def.id, site_id: siteId, zone_ids: config?.zone_ids ?? [], ...(config ? { id: config.id, base_version: config.version } : {}) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['rule-configs', siteId] });
      toast.success(t('saved'));
      onClose();
    },
    onError: (err) => toast.error(err instanceof ApiError && err.isConflict ? t('conflict') : errMsg(err)),
  });
  const rollback = useMutation({
    mutationFn: (v: number) => api.rollbackRuleConfig(config!.id, v),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['rule-configs', siteId] });
      toast.success(t('rolledBack'));
      onClose();
    },
  });

  const paramErr = (k: string) => {
    const m = (e.params as Record<string, { message?: string }> | undefined)?.[k]?.message;
    return m ? tv(m) : undefined;
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={localized(def.name, locale)} description={localized(def.description, locale)} closeLabel={tc('close')} className="max-w-2xl">
        <form noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="grid gap-5">
          <fieldset disabled={!canWrite} className="grid gap-5">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="rc-enabled">{t('enabled')}</Label>
              <Controller control={form.control} name="enabled" render={({ field }) => <Switch id="rc-enabled" checked={field.value} onCheckedChange={field.onChange} />} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('severity')}>
                <Select {...form.register('severity')}>
                  {SEVERITIES.map((s) => <option key={s} value={s}>{ts(s)}</option>)}
                </Select>
              </Field>
              <Field label={t('verification')} error={e.verification ? tv(e.verification.message ?? 'required') : undefined} description={t('verificationHint')}>
                <Select {...form.register('verification')}>
                  <option value="none">{t('verificationModes.none')}</option>
                  <option value="ai">{t('verificationModes.ai')}</option>
                  <option value="ai_required">{t('verificationModes.ai_required')}</option>
                </Select>
              </Field>
            </div>

            <fieldset className="grid gap-3 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">{t('thresholds')}</legend>
              {Object.entries(def.params_schema.properties).map(([key, p]) => {
                const label = `${localized(p.title, locale)}${p.unit ? ` (${t(`units.${p.unit}`)})` : ''}`;
                if (p.type === 'boolean')
                  return (
                    <div key={key} className="flex items-center justify-between gap-3">
                      <Label htmlFor={`p-${key}`}>{label}</Label>
                      <Controller control={form.control} name={`params.${key}`} render={({ field }) => <Switch id={`p-${key}`} checked={Boolean(field.value)} onCheckedChange={field.onChange} />} />
                    </div>
                  );
                if (p.enum)
                  return (
                    <Field key={key} label={label} error={paramErr(key)}>
                      <Select {...form.register(`params.${key}`)}>
                        {p.enum.map((v) => <option key={v} value={v}>{t.has(`enumValues.${v}`) ? t(`enumValues.${v}`) : v}</option>)}
                      </Select>
                    </Field>
                  );
                return (
                  <Field key={key} label={label} error={paramErr(key)} description={p.minimum !== undefined && p.maximum !== undefined ? t('range', { min: p.minimum, max: p.maximum }) : undefined}>
                    <Input type="number" inputMode="decimal" step={p.type === 'integer' ? 1 : 'any'} min={p.minimum} max={p.maximum} {...form.register(`params.${key}`)} />
                  </Field>
                );
              })}
            </fieldset>

            <fieldset className="grid gap-3 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">{t('schedule')}</legend>
              <Field label={t('scheduleMode')}>
                <Select {...form.register('schedule.mode')}>
                  {(['always', 'business_hours', 'after_hours', 'custom'] as const).map((m) => <option key={m} value={m}>{t(`scheduleModes.${m}`)}</option>)}
                </Select>
              </Field>
              {mode === 'custom' ? (
                <>
                  <Controller
                    control={form.control}
                    name="schedule.days"
                    render={({ field }) => (
                      <fieldset>
                        <legend className="mb-2 text-sm">{t('days')}</legend>
                        <div className="flex flex-wrap gap-3">
                          {DAYS.map((d) => (
                            <label key={d} className="flex min-h-8 items-center gap-1.5 text-sm">
                              <Checkbox checked={field.value.includes(d)} onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, d] : field.value.filter((x) => x !== d))} />
                              {td(String(d))}
                            </label>
                          ))}
                        </div>
                        {e.schedule?.days ? <p role="alert" className="mt-1 text-xs text-destructive">{tv('days')}</p> : null}
                      </fieldset>
                    )}
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={t('start')} error={e.schedule?.start ? tv('time') : undefined}>
                      <Input type="time" {...form.register('schedule.start')} />
                    </Field>
                    <Field label={t('end')} error={e.schedule?.end ? tv(e.schedule.end.message === 'sameTime' ? 'sameTime' : 'time') : undefined}>
                      <Input type="time" {...form.register('schedule.end')} />
                    </Field>
                  </div>
                </>
              ) : null}
            </fieldset>

            <Field label={t('cooldown')} error={e.cooldown_s ? tv(e.cooldown_s.message ?? 'number') : undefined} description={t('cooldownHint')}>
              <Input type="number" inputMode="numeric" min={0} max={86400} {...form.register('cooldown_s')} />
            </Field>

            <Controller
              control={form.control}
              name="camera_ids"
              render={({ field }) => (
                <fieldset>
                  <legend className="mb-2 text-sm font-medium">{t('cameras')}</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {cams.data?.map((c) => (
                      <label key={c.id} className="flex min-h-8 items-center gap-2 text-sm">
                        <Checkbox checked={field.value.includes(c.id)} onChange={(ev) => field.onChange(ev.target.checked ? [...field.value, c.id] : field.value.filter((x) => x !== c.id))} />
                        {c.name}
                      </label>
                    ))}
                  </div>
                  {e.camera_ids ? <p role="alert" className="mt-1 text-xs text-destructive">{tv('cameras')}</p> : null}
                </fieldset>
              )}
            />
          </fieldset>

          {config && versions.data?.length ? (
            <details className="rounded-lg border p-3 text-sm">
              <summary className="cursor-pointer font-medium">{t('history')}</summary>
              <ul className="mt-2 grid gap-2">
                {versions.data.map((v) => (
                  <li key={v.version} className="flex items-center gap-2">
                    <span className="tabular font-medium">v{v.version}</span>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {v.updated_by} · <Time value={v.updated_at} mode="relative" />
                    </span>
                    {v.version !== config.version && canWrite ? (
                      <ConfirmDialog trigger={<Button size="sm" variant="outline">{t('rollback')}</Button>} title={t('rollbackTitle', { version: v.version })} confirmLabel={t('rollback')} onConfirm={() => rollback.mutateAsync(v.version)} />
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{tc('cancel')}</Button>
            {canWrite ? <Button type="submit" loading={save.isPending}>{tc('save')}</Button> : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
