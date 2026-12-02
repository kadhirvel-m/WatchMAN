'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api/client';
import { SEVERITIES, type RuleConfig, type RuleDefinition, type VerificationMode } from '@/lib/api/types';
import { asNumber, asRecord, bodyObject } from '@/lib/api/json';
import { useCameras } from '@/lib/api/hooks';
import { toSeverity } from '@/components/common/badges';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { useErrorMessage } from '@/components/common/states';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { localized } from '@/lib/utils';
import { buildRuleConfigSchema, defaultParams, requiresVerification, ruleParams, type RuleConfigForm, type Thresholds } from './rule-schema';

export function RuleConfigDialog({ def, config, siteId, canWrite, onClose }: { def: RuleDefinition; config: RuleConfig | null; siteId: string; canWrite: boolean; onClose: () => void }) {
  const t = useTranslations('rules');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const ts = useTranslations('severity');
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const cams = useCameras(siteId);
  const schedules = useQuery({ queryKey: ['schedules', siteId], queryFn: () => api.schedules({ site_id: siteId, limit: 100 }), select: (p) => p.items });
  // Each save is versioned by the gateway in config_versions (entity_type=rule_configs).
  const versions = useQuery({
    queryKey: ['rule-versions', config?.id],
    queryFn: () => api.configVersions({ entity_type: 'rule_configs', entity_id: config!.id ?? '', limit: 20 }),
    select: (p) => p.items,
    enabled: Boolean(config?.id),
  });
  const params = ruleParams(def);
  const vp = asRecord(config?.verification_policy);
  const mode = typeof vp.mode === 'string' && ['none', 'classifier', 'vlm'].includes(vp.mode) ? (vp.mode as VerificationMode) : requiresVerification(def) ? 'vlm' : 'none';

  const form = useForm<RuleConfigForm>({
    resolver: zodResolver(buildRuleConfigSchema(def)) as never,
    defaultValues: {
      enabled: config?.enabled ?? true,
      severity: toSeverity(config?.severity ?? def.default_severity),
      params: { ...defaultParams(def), ...(asRecord(config?.thresholds) as Thresholds) },
      schedule_id: config?.schedule_id ?? '',
      cooldown_s: config?.cooldown_s ?? def.default_cooldown_s ?? 600,
      verification: mode,
      camera_id: config?.camera_id ?? '',
      zone_ids: config?.zone_ids ?? [],
    },
  });
  const e = form.formState.errors;

  const save = useMutation({
    mutationFn: (v: RuleConfigForm) => {
      // Keep thresholds the form does not edit (lists, objects) as they are.
      const thresholds = bodyObject({ ...asRecord(def.default_thresholds), ...asRecord(config?.thresholds), ...v.params });
      const common = {
        enabled: v.enabled,
        severity: v.severity,
        thresholds,
        cooldown_s: v.cooldown_s,
        schedule_id: v.schedule_id || null,
        zone_ids: v.zone_ids,
        verification_policy: v.verification === 'none' ? { mode: 'none' as const } : { mode: v.verification, min_score: 0.6, frames: 6 },
      };
      return config?.id
        ? api.updateRuleConfig(config.id, common, config.version)
        : api.createRuleConfig({ ...common, rule_id: def.id ?? '', site_id: siteId, camera_id: v.camera_id || null });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['rule-configs', siteId] });
      toast.success(t('saved'));
      onClose();
    },
    onError: (err) => toast.error(err instanceof ApiError && err.isConflict ? t('conflict') : errMsg(err)),
  });
  const rollback = useMutation({
    mutationFn: (versionId: number) => api.rollbackConfig(versionId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['rule-configs', siteId] });
      toast.success(t('rolledBack'));
      onClose();
    },
    onError: (err) => toast.error(errMsg(err)),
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
                  <option value="classifier">{t('verificationModes.classifier')}</option>
                  <option value="vlm">{t('verificationModes.vlm')}</option>
                </Select>
              </Field>
            </div>

            <fieldset className="grid gap-3 rounded-lg border p-3">
              <legend className="px-1 text-sm font-medium">{t('thresholds')}</legend>
              {params.map(([key, p]) => {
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

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('schedule')} description={t('scheduleHint')}>
                <Select {...form.register('schedule_id')}>
                  <option value="">{t('scheduleModes.always')}</option>
                  {schedules.data?.map((sc) => <option key={sc.id} value={sc.id ?? ''}>{sc.name}</option>)}
                </Select>
              </Field>
              <Field label={t('camera')} description={config ? t('cameraFixed') : undefined}>
                <Select {...form.register('camera_id')} disabled={Boolean(config)}>
                  <option value="">{t('allCameras')}</option>
                  {cams.data?.map((c) => <option key={c.id} value={c.id ?? ''}>{c.name}</option>)}
                </Select>
              </Field>
            </div>

            <Field label={t('cooldown')} error={e.cooldown_s ? tv(e.cooldown_s.message ?? 'number') : undefined} description={t('cooldownHint')}>
              <Input type="number" inputMode="numeric" min={0} max={86400} {...form.register('cooldown_s')} />
            </Field>

          </fieldset>

          {config && versions.data?.length ? (
            <details className="rounded-lg border p-3 text-sm">
              <summary className="cursor-pointer font-medium">{t('history')}</summary>
              <ul className="mt-2 grid gap-2">
                {versions.data.map((v) => {
                  const version = asNumber(asRecord(v.snapshot).version) ?? 1;
                  return (
                    <li key={v.id} className="flex items-center gap-2">
                      <span className="tabular font-medium">v{version}</span>
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                        <Time value={v.created_at ?? null} mode="relative" />
                      </span>
                      {version !== config.version && canWrite ? (
                        <ConfirmDialog trigger={<Button size="sm" variant="outline">{t('rollback')}</Button>} title={t('rollbackTitle', { version })} confirmLabel={t('rollback')} onConfirm={() => rollback.mutateAsync(v.id ?? 0)} />
                      ) : null}
                    </li>
                  );
                })}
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
