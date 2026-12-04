'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ApiError, patch, post } from '@/lib/api/client';
import { asRecord, asString } from '@/lib/api/json';
import type { Plan } from '@/lib/api/types';
import { formatPaise } from '@/lib/utils';
import { Button, buttonVariants } from '@/components/ds/button';
import { Switch } from '@/components/ds/controls';
import { Field, Input, Label, Textarea } from '@/components/ds/input';
import { useErrorMessage } from '@/components/ds/states';
import { useMe } from '@/components/common/me-context';
import { ConflictNotice, NativeSelect, WriteGuard, useOnline } from '@/features/admin-shared/components';

export const PLAN_KINDS = ['base', 'addon', 'setup', 'usage', 'deposit'] as const;
export const PLAN_UNITS = ['camera', 'site', 'store', 'hq', 'lane', 'export', 'unit'] as const;
export const PLAN_VERTICALS = ['jewellery', 'logistics', 'any'] as const;
export const PERIODS = ['month', 'one_time', 'usage'] as const;

export const planSchema = z.object({
  code: z.string().trim().regex(/^[a-z0-9][a-z0-9_.-]{1,39}$/, 'code'),
  name_en: z.string().trim().min(2, 'required').max(80, 'tooLong'),
  name_ta: z.string().trim().max(80, 'tooLong'),
  description: z.string().trim().max(500, 'tooLong'),
  vertical: z.enum(PLAN_VERTICALS),
  kind: z.enum(PLAN_KINDS),
  billing_period: z.enum(PERIODS),
  unit: z.enum(PLAN_UNITS),
  price_rupees: z.coerce.number<string | number>().min(0, 'price').max(1_000_000, 'price'),
  retention_days: z.enum(['', '30', '90', '365']),
  max_cameras: z.coerce.number<string | number>().int('int').min(0, 'int').max(1000, 'int'),
  min_term_months: z.coerce.number<string | number>().int('int').min(0, 'int').max(60, 'int'),
  active: z.boolean(),
});
export type PlanFormValues = z.input<typeof planSchema>;

const defaults = (p?: Plan): PlanFormValues => ({
  code: p?.code ?? '',
  name_en: asString(asRecord(p?.name).en) || (typeof p?.name === 'string' ? p.name : ''),
  name_ta: asString(asRecord(p?.name).ta),
  description: p?.description ?? '',
  vertical: (PLAN_VERTICALS as readonly string[]).includes(p?.vertical ?? '') ? (p?.vertical as 'any') : 'any',
  kind: (PLAN_KINDS as readonly string[]).includes(p?.kind ?? '') ? (p?.kind as 'base') : 'base',
  billing_period: (PERIODS as readonly string[]).includes(p?.billing_period ?? '') ? (p?.billing_period as 'month') : 'month',
  unit: (PLAN_UNITS as readonly string[]).includes(p?.unit ?? '') ? (p?.unit as 'camera') : 'camera',
  price_rupees: (p?.price_paise ?? 0) / 100,
  retention_days: p?.retention_days ? (String(p.retention_days) as '30') : '',
  max_cameras: p?.max_cameras ?? 0,
  min_term_months: p?.min_term_months ?? 0,
  active: p?.active ?? true,
});

/** Create or edit a plan. Edits send If-Match: <updated_at>; price changes apply from the next billing cycle. */
export function PlanForm({ plan, subscribers = 0, onDone }: { plan?: Plan; subscribers?: number; onDone?: () => void }) {
  const t = useTranslations('plansAdmin.form');
  const tc = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const { can } = useMe();
  const form = useForm<PlanFormValues, unknown, z.output<typeof planSchema>>({ resolver: zodResolver(planSchema), defaultValues: defaults(plan) });
  const active = useWatch({ control: form.control, name: 'active' });
  const price = Number(useWatch({ control: form.control, name: 'price_rupees' })) || 0;
  const priceChanged = plan && Math.round(price * 100) !== (plan.price_paise ?? 0);
  const m = useMutation({
    mutationFn: (v: z.output<typeof planSchema>) => {
      const name = { en: v.name_en, ...(v.name_ta ? { ta: v.name_ta } : {}) };
      const common = {
        name,
        description: v.description,
        price_paise: Math.round(v.price_rupees * 100),
        max_cameras: v.max_cameras || undefined,
        active: v.active,
        ...(v.retention_days ? { retention_days: Number(v.retention_days) as 30 | 90 | 365 } : {}),
      };
      if (plan?.id) return patch('/plans/{id}', { params: { id: plan.id }, body: common, headers: { 'If-Match': plan.updated_at ?? '' } });
      return post('/plans', { body: { ...common, code: v.code, vertical: v.vertical, kind: v.kind, billing_period: v.billing_period, unit: v.unit, min_term_months: v.min_term_months } });
    },
    onSuccess: (x) => {
      void qc.invalidateQueries({ queryKey: ['plans'] });
      toast.success(plan ? t('saved') : t('created'));
      if (plan) onDone?.();
      else router.push(`/admin/plans/${x.id}`);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) form.setError('code', { message: 'codeTaken' });
      else if (!(e instanceof ApiError && e.isConflict)) toast.error(errMsg(e));
    },
  });
  const err = (k: keyof PlanFormValues) => {
    const msg = form.formState.errors[k]?.message;
    return msg ? t(`errors.${msg}`) : undefined;
  };
  const r = form.register;
  const editing = Boolean(plan);
  const canWrite = can('admin:plans');
  return (
    <form noValidate onSubmit={form.handleSubmit((v) => m.mutate(v))} className="grid gap-4" data-testid="plan-form">
      <WriteGuard canWrite={canWrite} />
      {m.error instanceof ApiError && m.error.status === 412 ? (
        <ConflictNotice
          onReload={() => {
            m.reset();
            void qc.invalidateQueries({ queryKey: ['plans'] });
          }}
        />
      ) : null}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('nameEn')} error={err('name_en')}>
          {(p) => <Input {...p} {...r('name_en')} />}
        </Field>
        <Field label={t('nameTa')} hint={t('nameTaHint')} error={err('name_ta')}>
          {(p) => <Input {...p} lang="ta" {...r('name_ta')} />}
        </Field>
        <Field label={t('code')} hint={editing ? t('codeLocked') : t('codeHint')} error={err('code')}>
          {(p) => <Input {...p} {...r('code')} disabled={editing} className="font-mono" />}
        </Field>
        <Field label={t('vertical')}>
          {(p) => (
            <NativeSelect {...p} {...r('vertical')} disabled={editing}>
              {PLAN_VERTICALS.map((v) => (
                <option key={v} value={v}>
                  {t(`verticals.${v}`)}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label={t('kind')}>
          {(p) => (
            <NativeSelect {...p} {...r('kind')} disabled={editing}>
              {PLAN_KINDS.map((v) => (
                <option key={v} value={v}>
                  {t(`kinds.${v}`)}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label={t('period')}>
          {(p) => (
            <NativeSelect {...p} {...r('billing_period')} disabled={editing}>
              {PERIODS.map((v) => (
                <option key={v} value={v}>
                  {t(`periods.${v}`)}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label={t('price')} hint={priceChanged ? t('priceNextCycle', { n: subscribers }) : t('priceHint')} error={err('price_rupees')}>
          {(p) => <Input {...p} type="number" min={0} step="1" inputMode="decimal" {...r('price_rupees')} leading={<span className="text-xs text-faint">₹</span>} />}
        </Field>
        <Field label={t('unit')}>
          {(p) => (
            <NativeSelect {...p} {...r('unit')} disabled={editing}>
              {PLAN_UNITS.map((v) => (
                <option key={v} value={v}>
                  {t(`units.${v}`)}
                </option>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field label={t('retention')}>
          {(p) => (
            <NativeSelect {...p} {...r('retention_days')}>
              <option value="">{t('retentionNone')}</option>
              <option value="30">{t('days', { n: 30 })}</option>
              <option value="90">{t('days', { n: 90 })}</option>
              <option value="365">{t('days', { n: 365 })}</option>
            </NativeSelect>
          )}
        </Field>
        <Field label={t('maxCameras')} hint={t('maxCamerasHint')} error={err('max_cameras')}>
          {(p) => <Input {...p} type="number" min={0} inputMode="numeric" {...r('max_cameras')} />}
        </Field>
        <Field label={t('minTerm')} error={err('min_term_months')}>
          {(p) => <Input {...p} type="number" min={0} max={60} inputMode="numeric" {...r('min_term_months')} disabled={editing} />}
        </Field>
        <Field label={t('description')} error={err('description')} className="sm:col-span-2">
          {(p) => <Textarea {...p} rows={2} {...r('description')} />}
        </Field>
        <div className="flex items-center gap-3 sm:col-span-2">
          <Switch id="plan-active" checked={active} onCheckedChange={(v) => form.setValue('active', v, { shouldDirty: true })} />
          <Label htmlFor="plan-active">{t('active')}</Label>
          <span className="text-xs text-faint">{t('activeHint')}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {t('gstPreview', { amount: formatPaise(Math.round(price * 118), locale) })}
        </p>
        <div className="flex gap-2">
          {plan ? (
            <Button variant="secondary" onClick={onDone}>
              {tc('cancel')}
            </Button>
          ) : (
            <Link href="/admin/plans" className={buttonVariants({ variant: 'secondary' })}>
              {tc('cancel')}
            </Link>
          )}
          <Button type="submit" loading={m.isPending} disabled={!online || !canWrite} data-testid="plan-save">
            {plan ? tc('save') : t('create')}
          </Button>
        </div>
      </div>
    </form>
  );
}
