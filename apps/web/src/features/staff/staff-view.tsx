'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { FileSignature, Plus, UserMinus } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { StaffConsent, StaffMember } from '@/lib/api/types';
import { useSites } from '@/lib/api/hooks';
import { normaliseIndianPhone } from '@/lib/validation/auth';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { Can, useMe } from '@/components/common/me-context';

export const staffSchema = z.object({
  name: z.string().trim().min(2, 'min').max(80, 'max'),
  designation: z.string().trim().min(2, 'min').max(80, 'max'),
  phone: z.string().trim().refine((v) => v === '' || normaliseIndianPhone(v) !== null, 'phone'),
  site_id: z.string().min(1, 'required'),
});
/** Version of the bilingual face-attendance notice the staff member signs (DPDP). */
export const CONSENT_NOTICE_VERSION = '2026-01';
const CONSENT_METHODS = ['signed_paper', 'e_sign', 'in_app', 'whatsapp'] as const;
export const consentSchema = z.object({
  method: z.enum(CONSENT_METHODS),
  document_ref: z.string().trim().min(3, 'min').max(120, 'max'),
  confirmed: z.literal(true, { error: 'consentConfirm' }),
});

function AddStaff() {
  const t = useTranslations('staff');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [open, setOpen] = useState(false);
  const sites = useSites();
  const form = useForm<z.infer<typeof staffSchema>>({ resolver: zodResolver(staffSchema), defaultValues: { name: '', designation: '', phone: '', site_id: '' } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: z.infer<typeof staffSchema>) =>
      api.createStaff({ full_name: v.name, designation: v.designation, site_id: v.site_id, phone_e164: v.phone ? normaliseIndianPhone(v.phone) : null, attendance_mode: 'manual' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff'] });
      toast.success(t('added'));
      form.reset();
      setOpen(false);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><Plus aria-hidden /> {t('add')}</Button></DialogTrigger>
      <DialogContent title={t('add')} closeLabel={tc('close')}>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('name')} required error={e.name ? tv(e.name.message ?? 'required', { n: 2 }) : undefined}><Input {...form.register('name')} /></Field>
          <Field label={t('designation')} required error={e.designation ? tv(e.designation.message ?? 'required', { n: 2 }) : undefined}><Input {...form.register('designation')} /></Field>
          <Field label={t('phone')} error={e.phone ? tv('phone') : undefined}><Input type="tel" {...form.register('phone')} /></Field>
          <Field label={t('site')} required error={e.site_id ? tv('required') : undefined}>
            <Select {...form.register('site_id')}>
              <option value="">{tc('choose')}</option>
              {sites.data?.map((s) => <option key={s.id} value={s.id ?? ''}>{s.name}</option>)}
            </Select>
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={m.isPending}>{tc('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConsentDialog({ staff }: { staff: StaffMember }) {
  const t = useTranslations('staff');
  const locale = useLocale();
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [open, setOpen] = useState(false);
  type ConsentForm = { method: (typeof CONSENT_METHODS)[number]; document_ref: string; confirmed: boolean };
  const form = useForm<ConsentForm>({ resolver: zodResolver(consentSchema) as never, defaultValues: { method: 'signed_paper', document_ref: '', confirmed: false } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: ConsentForm) =>
      api.recordConsent({ staff_id: staff.id ?? '', purpose: 'face_attendance', method: v.method, evidence_key: v.document_ref.trim(), notice_version: CONSENT_NOTICE_VERSION, notice_locale: locale === 'ta' ? 'ta' : 'en' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff-consents'] });
      toast.success(t('consentRecorded'));
      setOpen(false);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><FileSignature aria-hidden /> {t('captureConsent')}</Button></DialogTrigger>
      <DialogContent title={t('consentTitle', { name: staff.full_name ?? '' })} description={t('consentDescription')} closeLabel={tc('close')}>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('consentMethod')}>
            <Select {...form.register('method')}>
              {CONSENT_METHODS.map((m) => <option key={m} value={m}>{t(`methods.${m}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('documentRef')} required error={e.document_ref ? tv(e.document_ref.message ?? 'required', { n: 3 }) : undefined} description={t('documentRefHint')}>
            <Input {...form.register('document_ref')} />
          </Field>
          <div className="grid gap-1">
            <label className="flex items-start gap-2 text-sm">
              <Checkbox className="mt-0.5" {...form.register('confirmed')} aria-invalid={e.confirmed ? true : undefined} />
              <span>{t('consentAffirm')}</span>
            </label>
            {e.confirmed ? <p role="alert" className="text-xs text-destructive">{tv('consentConfirm')}</p> : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={m.isPending}>{t('recordConsent')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function StaffView() {
  const t = useTranslations('staff');
  const { can } = useMe();
  const qc = useQueryClient();
  const staff = useQuery({ queryKey: ['staff'], queryFn: () => api.staff(), select: (p) => p.items });
  const consents = useQuery({ queryKey: ['staff-consents'], queryFn: () => api.staffConsents(), enabled: can('consent:manage') || can('staff:read'), select: (p) => p.items });
  /** Latest face-attendance consent per staff member. */
  const consentOf = (staffId: string | null | undefined): StaffConsent | undefined =>
    (consents.data ?? []).filter((c) => c.staff_id === staffId && c.purpose === 'face_attendance').sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0];
  const withdraw = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.withdrawConsent(id, reason),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff-consents'] });
      toast.success(t('withdrawn'));
    },
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={<Can perm="staff:write"><AddStaff /></Can>} />
      <p className="mb-4 rounded-md border bg-surface-2 p-3 text-sm text-muted-foreground">{t('privacyNote')}</p>
      <QueryView query={staff} rows={4} empty={<EmptyState title={t('empty')} />}>
        {(list) => (
          <Table label={t('title')}>
            <THead><TR><TH>{t('name')}</TH><TH>{t('designation')}</TH><TH>{t('consent')}</TH><TH>{t('face')}</TH><TH><span className="sr-only">{t('actions')}</span></TH></TR></THead>
            <TBody>
              {list.map((s) => {
                const c = consentOf(s.id);
                const status = c?.status === 'granted' ? 'granted' : c?.status === 'withdrawn' ? 'withdrawn' : 'pending';
                // Face templates are deleted within 24 h of withdrawal (P10).
                const deleteDue = status === 'withdrawn' && c?.withdrawn_at ? new Date(Date.parse(c.withdrawn_at) + 24 * 3_600_000).toISOString() : null;
                return (
                <TR key={s.id}>
                  <TD className="font-medium">{s.full_name}{s.phone_e164 ? <span className="tabular block text-xs text-muted-foreground">••••{s.phone_e164.slice(-4)}</span> : null}</TD>
                  <TD>{s.designation}</TD>
                  <TD>
                    <Badge tone={status === 'granted' ? 'success' : status === 'withdrawn' ? 'danger' : 'warning'}>{t(`consentStatus.${status}`)}</Badge>
                    {c?.granted_at && status === 'granted' ? <span className="block text-xs text-muted-foreground"><Time value={c.granted_at} mode="date" /></span> : null}
                  </TD>
                  <TD className="text-sm">
                    {deleteDue && Date.parse(deleteDue) > Date.now() ? (
                      <span className="text-warning">{t('deleteDue')} <Time value={deleteDue} mode="relative" /></span>
                    ) : s.attendance_mode === 'face' && status === 'granted' ? t('enrolled') : t('notEnrolled')}
                  </TD>
                  <TD className="text-end">
                    {can('consent:manage') ? (
                      status === 'granted' && c?.id ? (
                        <ConfirmDialog
                          trigger={<Button size="sm" variant="outline"><UserMinus aria-hidden /> {t('withdraw')}</Button>}
                          title={t('withdrawTitle', { name: s.full_name ?? '' })}
                          description={t('withdrawDescription')}
                          confirmLabel={t('withdraw')}
                          destructive
                          requireReason
                          onConfirm={({ reason }) => withdraw.mutateAsync({ id: c.id!, reason })}
                        />
                      ) : (
                        <ConsentDialog staff={s} />
                      )
                    ) : null}
                  </TD>
                </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}
