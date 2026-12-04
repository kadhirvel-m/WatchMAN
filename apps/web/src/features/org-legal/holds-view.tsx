'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Gavel, Plus } from 'lucide-react';
import { post } from '@/lib/api/client';
import { useCameras, useSites } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { toast } from '@/components/ds/toast';
import { PrivacyNav } from '@/features/org-privacy/shared';
import { useLegalHolds, useStaffList, type LegalHold } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, GatedButton, PageSkeleton, useEnumLabel, useFieldError } from '@/features/org-shared/ui';
import { HOLD_SCOPES, HoldBadge, isActive, useHoldTarget } from './shared';

const PLACEABLE = ['camera', 'site', 'staff', 'tenant'] as const;

export const holdSchema = z
  .object({
    scope: z.enum(PLACEABLE),
    site_id: z.string(),
    camera_id: z.string(),
    staff_id: z.string(),
    from: z.string(),
    to: z.string(),
    reason: z.string().trim().min(5, 'reasonMin').max(2000, 'max'),
    case_ref: z.string().trim().max(100, 'max'),
  })
  .superRefine((v, ctx) => {
    if ((v.scope === 'site' || v.scope === 'camera') && !v.site_id) ctx.addIssue({ code: 'custom', path: ['site_id'], message: 'required' });
    if (v.scope === 'camera' && !v.camera_id) ctx.addIssue({ code: 'custom', path: ['camera_id'], message: 'required' });
    if (v.scope === 'staff' && !v.staff_id) ctx.addIssue({ code: 'custom', path: ['staff_id'], message: 'required' });
    if (v.from && v.to && v.from > v.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'range' });
  });
export type HoldForm = z.infer<typeof holdSchema>;

export function toHoldBody(v: HoldForm) {
  const iso = (d: string, end: boolean) => new Date(`${d}T${end ? '23:59:59' : '00:00:00'}+05:30`).toISOString();
  return {
    scope: v.scope,
    reason: v.reason.trim(),
    ...(v.case_ref.trim() ? { case_ref: v.case_ref.trim() } : {}),
    ...(v.scope === 'site' || v.scope === 'camera' ? { site_id: v.site_id } : {}),
    ...(v.scope === 'camera' ? { camera_id: v.camera_id } : {}),
    ...(v.scope === 'staff' ? { staff_id: v.staff_id } : {}),
    ...(v.scope !== 'staff' && v.from ? { from_ts: iso(v.from, false) } : {}),
    ...(v.scope !== 'staff' && v.to ? { to_ts: iso(v.to, true) } : {}),
  };
}

export function LegalHoldsView() {
  const t = useTranslations('legalHolds');
  const scopeLabel = useEnumLabel('legalHolds.scope');
  const { can } = useMe();
  const router = useRouter();
  const gate = useWriteGate('legal_hold:manage');
  const holds = useLegalHolds();
  const target = useHoldTarget();
  const [placing, setPlacing] = useState(false);
  const rows = useMemo(() => [...(holds.data ?? [])].sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || String(b.created_at).localeCompare(String(a.created_at))), [holds.data]);

  const helper = useMemo(() => gridColumnHelper<LegalHold>(), []);
  const columns = useMemo(
    () => [
      helper.accessor((r) => r.case_ref ?? '', { id: 'case', cell: (c) => <span className="font-medium">{c.getValue() || t('noCaseRef')}</span> }),
      helper.accessor((r) => r.scope ?? '', { id: 'scope', filterFn: 'inSet', cell: (c) => scopeLabel(c.getValue()) }),
      helper.accessor((r) => target(r), { id: 'target', cell: (c) => <span className="text-muted-foreground">{c.getValue()}</span> }),
      helper.accessor((r) => r.reason ?? '', { id: 'reason', cell: (c) => <span className="line-clamp-2 max-w-md text-xs">{c.getValue()}</span> }),
      helper.accessor((r) => (isActive(r) ? 'active' : 'released'), { id: 'status', filterFn: 'inSet', cell: (c) => <HoldBadge hold={c.row.original} /> }),
      helper.accessor((r) => r.created_at ?? '', { id: 'placed', cell: (c) => <Time value={c.getValue()} mode="date" /> }),
      helper.accessor((r) => r.released_at ?? '', { id: 'released', cell: (c) => (c.getValue() ? <Time value={c.getValue()} mode="date" /> : '—') }),
    ],
    [helper, scopeLabel, t, target],
  );
  const info: Record<string, GridColumnInfo<LegalHold>> = {
    case: { label: t('col.case'), pinned: true },
    scope: { label: t('col.scope') },
    target: { label: t('col.target') },
    reason: { label: t('col.reason') },
    status: { label: t('col.status') },
    placed: { label: t('col.placed') },
    released: { label: t('col.released') },
  };

  const active = rows.filter(isActive);
  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          can('legal_hold:manage') ? (
            <GatedButton gate={gate} onClick={() => setPlacing(true)} data-testid="place-hold">
              <Plus aria-hidden />
              {t('place')}
            </GatedButton>
          ) : null
        }
      />
      <PrivacyNav />
      {!holds.data ? (
        holds.isPending ? <PageSkeleton /> : <Card><ApiErrorState error={holds.error} onRetry={() => void holds.refetch()} /></Card>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={t('stats.active')} value={active.length} icon={<Gavel />} emphasis={active.length ? 'warning' : undefined} hint={t('stats.activeHint')} />
            <Stat label={t('stats.staff')} value={active.filter((h) => h.scope === 'staff').length} hint={t('stats.staffHint')} />
            <Stat label={t('stats.released')} value={rows.length - active.length} />
          </div>
          <Card className="overflow-hidden">
            {rows.length ? (
              <DataGrid
                data={rows}
                columns={columns}
                info={info}
                getRowId={(r) => r.id ?? ''}
                label={t('title')}
                urlKey="holds"
                csvName="legal-holds"
                searchPlaceholder={t('search')}
                facets={[
                  { columnId: 'status', label: t('col.status'), options: ['active', 'released'].map((v) => ({ value: v, label: t(`status.${v as 'active' | 'released'}`) })) },
                  { columnId: 'scope', label: t('col.scope'), options: HOLD_SCOPES.map((v) => ({ value: v, label: scopeLabel(v) })) },
                ]}
                onRowClick={(r) => router.push(`/legal-holds/${r.id}`)}
              />
            ) : (
              <EmptyState icon={<Gavel />} title={t('empty')} description={t('emptyHint')} />
            )}
          </Card>
        </>
      )}
      <PlaceHoldDialog open={placing} onOpenChange={setPlacing} onPlaced={(h) => router.push(`/legal-holds/${h.id}`)} />
    </div>
  );
}

export function PlaceHoldDialog({ open, onOpenChange, onPlaced }: { open: boolean; onOpenChange: (o: boolean) => void; onPlaced: (h: LegalHold) => void }) {
  const t = useTranslations('legalHolds.form');
  const scopeLabel = useEnumLabel('legalHolds.scope');
  const fe = useFieldError();
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const form = useForm<HoldForm>({ resolver: zodResolver(holdSchema), defaultValues: { scope: 'camera', site_id: '', camera_id: '', staff_id: '', from: '', to: '', reason: '', case_ref: '' } });
  const scope = useWatch({ control: form.control, name: 'scope' });
  const siteId = useWatch({ control: form.control, name: 'site_id' });
  const sites = useSites(open);
  const cameras = useCameras(siteId || undefined, open && scope === 'camera' && Boolean(siteId));
  const staff = useStaffList(open && scope === 'staff');
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: HoldForm) => post('/legal-holds', { body: toHoldBody(v) }),
    onSuccess: (h) => {
      toast.success(t('placed'));
      void qc.invalidateQueries({ queryKey: ['legal-holds'] });
      form.reset();
      onOpenChange(false);
      onPlaced(h);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const pick = (name: 'site_id' | 'camera_id' | 'staff_id', label: string, placeholder: string, options: { value: string; label: string }[]) => (
    <Field label={label} error={fe(e[name])}>
      {(p) => <Controller control={form.control} name={name} render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} placeholder={placeholder} options={options} />} />}
    </Field>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader title={t('title')} description={t('subtitle')} />
        <form noValidate onSubmit={form.handleSubmit((v) => m.mutate(v))} className="grid gap-4">
          <Field label={t('scope')} hint={t(`scopeHint.${scope}`)}>
            {(p) => <Controller control={form.control} name="scope" render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} options={PLACEABLE.map((v) => ({ value: v, label: scopeLabel(v) }))} />} />}
          </Field>
          {scope === 'site' || scope === 'camera' ? pick('site_id', t('site'), t('sitePlaceholder'), (sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))) : null}
          {scope === 'camera' ? pick('camera_id', t('camera'), siteId ? t('cameraPlaceholder') : t('pickSiteFirst'), (cameras.data ?? []).map((c) => ({ value: c.id ?? '', label: c.name ?? '' }))) : null}
          {scope === 'staff' ? pick('staff_id', t('staff'), t('staffPlaceholder'), (staff.data ?? []).map((s) => ({ value: s.id ?? '', label: s.full_name ?? '' }))) : null}
          {scope !== 'staff' ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('from')} hint={t('windowHint')}>{(p) => <Input type="date" {...p} {...form.register('from')} />}</Field>
              <Field label={t('to')} error={fe(e.to)}>{(p) => <Input type="date" {...p} {...form.register('to')} />}</Field>
            </div>
          ) : null}
          <Field label={t('reason')} hint={t('reasonHint')} error={fe(e.reason)}>
            {(p) => <Textarea {...p} rows={3} {...form.register('reason')} />}
          </Field>
          <Field label={t('caseRef')} hint={t('caseRefHint')} error={fe(e.case_ref)}>
            {(p) => <Input {...p} {...form.register('case_ref')} placeholder="CSR 412/2026" />}
          </Field>
          <p className="rounded-lg bg-warning-bg px-3 py-2 text-xs text-warning">{t('effect')}</p>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button type="submit" loading={m.isPending} data-testid="place-hold-submit">
              <Gavel aria-hidden />
              {t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
