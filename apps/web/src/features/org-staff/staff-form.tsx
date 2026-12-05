'use client';
import { useTranslations } from 'next-intl';
import { Controller, type UseFormReturn } from 'react-hook-form';
import { z } from 'zod';
import { useSites } from '@/lib/api/hooks';
import type { StaffMember } from '@/lib/api/types';
import { normaliseIndianPhone } from '@/lib/validation/auth';
import { Field, Input } from '@/components/ds/input';
import { Select } from '@/components/ds/select';
import { useFieldError } from '@/features/org-shared/ui';

export const staffSchema = z
  .object({
    full_name: z.string().trim().min(2, 'min').max(200, 'max'),
    designation: z.string().trim().max(100, 'max'),
    employee_code: z.string().trim().max(64, 'max'),
    phone: z.string().trim(),
    site_id: z.string().min(1, 'required'),
    attendance_mode: z.enum(['face', 'pin', 'manual']),
    joined_on: z.string(),
  })
  .superRefine((v, ctx) => {
    if (v.phone && !normaliseIndianPhone(v.phone)) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'phone' });
  });
export type StaffForm = z.infer<typeof staffSchema>;

export const staffDefaults = (s?: StaffMember): StaffForm => ({
  full_name: s?.full_name ?? '',
  designation: s?.designation ?? '',
  employee_code: s?.employee_code ?? '',
  phone: s?.phone_e164?.replace(/^\+91/, '') ?? '',
  site_id: s?.site_id ?? '',
  attendance_mode: (s?.attendance_mode as StaffForm['attendance_mode']) ?? 'manual',
  joined_on: s?.joined_on?.slice(0, 10) ?? '',
});

export const toStaffBody = (v: StaffForm) => ({
  full_name: v.full_name.trim(),
  designation: v.designation.trim(),
  employee_code: v.employee_code.trim(),
  phone_e164: v.phone ? (normaliseIndianPhone(v.phone) ?? null) : null,
  site_id: v.site_id,
  attendance_mode: v.attendance_mode,
  joined_on: v.joined_on || null,
});

export function StaffFields({ form, codeTaken }: { form: UseFormReturn<StaffForm>; codeTaken?: boolean }) {
  const t = useTranslations('staffV2.form');
  const tm = useTranslations('staffV2.mode');
  const fe = useFieldError();
  const sites = useSites();
  const e = form.formState.errors;
  return (
    <div className="grid gap-4">
      <Field label={t('name')} hint={t('nameHint')} error={fe(e.full_name)}>
        {(p) => <Input {...p} {...form.register('full_name')} placeholder={t('namePlaceholder')} />}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('designation')} error={fe(e.designation)}>
          {(p) => <Input {...p} {...form.register('designation')} placeholder={t('designationPlaceholder')} />}
        </Field>
        <Field label={t('code')} hint={t('codeHint')} error={codeTaken ? t('codeTaken') : fe(e.employee_code)}>
          {(p) => <Input {...p} className="font-mono" {...form.register('employee_code')} />}
        </Field>
        <Field label={t('phone')} hint={t('phoneHint')} error={fe(e.phone)}>
          {(p) => <Input {...p} type="tel" inputMode="tel" leading={<span className="text-xs">+91</span>} {...form.register('phone')} />}
        </Field>
        <Field label={t('joined')} error={fe(e.joined_on)}>
          {(p) => <Input {...p} type="date" {...form.register('joined_on')} />}
        </Field>
        <Field label={t('site')} error={fe(e.site_id)}>
          {(p) => (
            <Controller
              control={form.control}
              name="site_id"
              render={({ field }) => <Select id={p.id} value={field.value || undefined} onValueChange={field.onChange} placeholder={t('sitePlaceholder')} options={(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))} />}
            />
          )}
        </Field>
        <Field label={t('mode')} hint={t('modeHint')}>
          {(p) => (
            <Controller
              control={form.control}
              name="attendance_mode"
              render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} options={(['face', 'pin', 'manual'] as const).map((m) => ({ value: m, label: tm(m) }))} />}
            />
          )}
        </Field>
      </div>
    </div>
  );
}
