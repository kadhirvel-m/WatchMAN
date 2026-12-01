'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { FileSignature, Plus, UserMinus } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { StaffMember } from '@/lib/api/types';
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
export const consentSchema = z.object({
  method: z.enum(['paper', 'digital']),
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
  const sites = useQuery({ queryKey: ['sites'], queryFn: api.sites });
  const form = useForm<z.infer<typeof staffSchema>>({ resolver: zodResolver(staffSchema), defaultValues: { name: '', designation: '', phone: '', site_id: '' } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: z.infer<typeof staffSchema>) => api.createStaff({ ...v, phone: v.phone ? (normaliseIndianPhone(v.phone) ?? undefined) : undefined }),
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
              {sites.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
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
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [open, setOpen] = useState(false);
  const form = useForm<{ method: 'paper' | 'digital'; document_ref: string; confirmed: boolean }>({ resolver: zodResolver(consentSchema) as never, defaultValues: { method: 'paper', document_ref: '', confirmed: false } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: { method: 'paper' | 'digital'; document_ref: string }) => api.recordConsent(staff.id, { ...v, confirmed: true }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff'] });
      toast.success(t('consentRecorded'));
      setOpen(false);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><FileSignature aria-hidden /> {t('captureConsent')}</Button></DialogTrigger>
      <DialogContent title={t('consentTitle', { name: staff.name })} description={t('consentDescription')} closeLabel={tc('close')}>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('consentMethod')}>
            <Select {...form.register('method')}>
              <option value="paper">{t('methods.paper')}</option>
              <option value="digital">{t('methods.digital')}</option>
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
  const staff = useQuery({ queryKey: ['staff'], queryFn: api.staff });
  const withdraw = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.withdrawConsent(id, { reason }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['staff'] });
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
              {list.map((s) => (
                <TR key={s.id}>
                  <TD className="font-medium">{s.name}{s.phone_last4 ? <span className="tabular block text-xs text-muted-foreground">••••{s.phone_last4}</span> : null}</TD>
                  <TD>{s.designation}</TD>
                  <TD>
                    <Badge tone={s.consent.status === 'granted' ? 'success' : s.consent.status === 'withdrawn' ? 'danger' : 'warning'}>{t(`consentStatus.${s.consent.status}`)}</Badge>
                    {s.consent.granted_at && s.consent.status === 'granted' ? <span className="block text-xs text-muted-foreground"><Time value={s.consent.granted_at} mode="date" /></span> : null}
                  </TD>
                  <TD className="text-sm">
                    {s.face_delete_due_at ? (
                      <span className="text-warning">{t('deleteDue')} <Time value={s.face_delete_due_at} mode="relative" /></span>
                    ) : s.face_enrolled ? t('enrolled') : t('notEnrolled')}
                  </TD>
                  <TD className="text-end">
                    {can('consent:manage') ? (
                      s.consent.status === 'granted' ? (
                        <ConfirmDialog
                          trigger={<Button size="sm" variant="outline"><UserMinus aria-hidden /> {t('withdraw')}</Button>}
                          title={t('withdrawTitle', { name: s.name })}
                          description={t('withdrawDescription')}
                          confirmLabel={t('withdraw')}
                          destructive
                          requireReason
                          onConfirm={({ reason }) => withdraw.mutateAsync({ id: s.id, reason })}
                        />
                      ) : (
                        <ConsentDialog staff={s} />
                      )
                    ) : null}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </QueryView>
    </>
  );
}
