'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Building2, Camera, CreditCard, FileText, Pencil, ReceiptIndianRupee } from 'lucide-react';
import { ApiError, api, patch } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import { useCameras, useSites } from '@/lib/api/hooks';
import type { Tenant } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { DocumentButton } from '@/components/common/document-button';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Progress, Stepper } from '@/components/ds/progress';
import { Sheet, SheetContent } from '@/components/ds/sheet';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { toast } from '@/components/ds/toast';
import { useInvoices, usePlans, useSubscriptions, useTenant } from '@/features/org-shared/queries';
import { StandingBanner, useTenantStanding, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, ConflictNotice, DetailList, GatedButton, PageSkeleton, useFieldError, useMoney } from '@/features/org-shared/ui';
import { BillingNav, InvoiceBadge } from './shared';

export function BillingOverviewView() {
  const t = useTranslations('billingV2');
  const locale = useLocale();
  const money = useMoney();
  const { me, can } = useMe();
  const subs = useSubscriptions();
  const plans = usePlans();
  const invoices = useInvoices();
  const sites = useSites();
  const cameras = useCameras();
  const tenant = useTenant(me.active_tenant_id, can('users:read') || can('billing:read'));
  const standing = useTenantStanding();
  const [editing, setEditing] = useState(false);

  const sub = subs.data?.[0];
  const plan = (plans.data ?? []).find((p) => p.id === sub?.plan_id);
  const usage = useMemo(() => {
    const cams = (cameras.data ?? []).filter((c) => !c.deleted_at);
    return (sites.data ?? []).map((s) => ({ id: s.id ?? '', name: s.name ?? '', count: cams.filter((c) => c.site_id === s.id).length, online: cams.filter((c) => c.site_id === s.id && c.status === 'online').length }));
  }, [sites.data, cameras.data]);

  if (!subs.data) return subs.isPending ? <PageSkeleton cards={4} /> : <ApiErrorState error={subs.error} onRetry={() => void subs.refetch()} />;

  const totalCams = usage.reduce((a, u) => a + u.count, 0);
  const qty = sub?.quantity ?? totalCams;
  const monthly = (plan?.price_paise ?? 0) * qty;
  const gst = Math.round((monthly * (plan?.gst_rate_bps ?? 1800)) / 10_000);
  const recent = [...(invoices.data ?? [])].sort((a, b) => String(b.issue_date).localeCompare(String(a.issue_date))).slice(0, 5);
  const outstanding = (invoices.data ?? []).filter((i) => i.status === 'issued' || i.status === 'overdue' || i.status === 'partially_paid').reduce((a, i) => a + Math.max(0, (i.total_paise ?? 0) - (i.amount_paid_paise ?? 0)), 0);
  const stepIndex = { active: 0, grace: 1, read_only: 2, paused: 3 }[standing.standing];

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner context="billing" />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          can('billing:retention') ? (
            <Link href="/billing/plan" className={buttonVariants({ variant: 'primary' })}>
              {t('changePlan')}
            </Link>
          ) : null
        }
      />
      <BillingNav />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.plan')} value={pickLocale(plan?.name, locale) || '—'} icon={<ReceiptIndianRupee />} hint={plan ? t('stats.perCamera', { price: money(plan.price_paise, { compact: true }) }) : undefined} />
        <Stat label={t('stats.cameras')} value={totalCams} unit={plan?.max_cameras ? t('stats.ofMax', { max: plan.max_cameras }) : undefined} icon={<Camera />} hint={t('stats.billed', { count: qty })} />
        <Stat label={t('stats.next')} value={money(monthly + gst, { compact: true })} icon={<FileText />} hint={sub?.current_period_end ? <>{t('stats.on')} <Time value={sub.current_period_end} mode="date" /></> : undefined} />
        <Stat label={t('stats.outstanding')} value={money(outstanding, { compact: true })} icon={<CreditCard />} emphasis={outstanding > 0 ? 'warning' : 'good'} hint={outstanding > 0 ? t('stats.payNow') : t('stats.allPaid')} />
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_22rem] [&>*]:min-w-0">
        <div className="grid content-start gap-5">
          <Card>
            <CardHeader title={t('usage.title')} description={t('usage.hint')} />
            <CardContent className="grid gap-3">
              {usage.length ? (
                usage.map((u) => (
                  <div key={u.id} className="grid gap-1">
                    <div className="flex items-center justify-between gap-2 text-[13px]">
                      <span className="truncate">{u.name}</span>
                      <span className="tabular text-xs text-muted-foreground">{t('usage.cams', { count: u.count, online: u.online })}</span>
                    </div>
                    <Progress value={u.count} max={Math.max(1, plan?.max_cameras ?? totalCams)} label={t('usage.bar', { site: u.name, count: u.count })} size="sm" />
                  </div>
                ))
              ) : (
                <p className="text-xs text-faint">{t('usage.empty')}</p>
              )}
              {plan?.max_cameras && totalCams > plan.max_cameras * 0.8 ? <p className="text-xs text-warning">{t('usage.nearLimit', { max: plan.max_cameras })}</p> : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader title={t('next.title')} description={t('next.hint')} />
            <CardContent>
              <DetailList
                items={[
                  { label: t('next.line', { count: qty }), value: <span className="tabular">{money(monthly)}</span> },
                  { label: t('next.gst', { rate: (plan?.gst_rate_bps ?? 1800) / 100 }), value: <span className="tabular">{money(gst)}</span> },
                  { label: t('next.total'), value: <span className="tabular font-semibold">{money(monthly + gst)}</span> },
                  { label: t('next.date'), value: <Time value={sub?.current_period_end} mode="date" /> },
                  { label: t('next.mandate'), value: sub?.mandate_status ? <Badge size="sm" tone={sub.mandate_status === 'active' ? 'success' : 'danger'}>{t(`mandate.${sub.mandate_status === 'active' ? 'active' : 'failed'}`)} · {sub.mandate_ref ?? ''}</Badge> : t('mandate.none') },
                ]}
              />
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader title={t('recent.title')} actions={<Link href="/billing/invoices" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{t('recent.all')}</Link>} />
            {invoices.error ? (
              <ApiErrorState error={invoices.error} onRetry={() => void invoices.refetch()} compact />
            ) : recent.length ? (
              <ul className="divide-y divide-border-subtle border-t border-border-subtle">
                {recent.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <Link href={`/billing/invoices/${i.id}`} className="font-mono text-xs font-medium hover:underline">{i.number}</Link>
                      <p className="text-xs text-muted-foreground"><Time value={i.issue_date} mode="date" /></p>
                    </div>
                    <span className="tabular text-[13px]">{money(i.total_paise)}</span>
                    <InvoiceBadge status={i.status} />
                    {i.status && i.status !== 'draft' && i.status !== 'void' ? <DocumentButton label={t('recent.pdf')} load={() => api.invoicePdf(i.id ?? '')} aria-label={t('recent.pdfFor', { n: i.number ?? '' })} data-testid="invoice-pdf" /> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState compact title={t('recent.empty')} />
            )}
          </Card>
        </div>

        <aside className="grid content-start gap-5">
          <Card>
            <CardHeader title={t('standing.title')} description={t('standing.hint')} />
            <CardContent>
              <Stepper
                orientation="vertical"
                label={t('standing.title')}
                current={stepIndex}
                steps={(['active', 'grace', 'read_only', 'paused'] as const).map((s) => ({ id: s, label: t(`standing.${s}`), description: t(`standing.${s}Hint`) }))}
              />
            </CardContent>
          </Card>
          <OrgProfileCard tenant={tenant.data} error={tenant.error} onEdit={() => setEditing(true)} />
        </aside>
      </div>
      {tenant.data ? <OrgProfileSheet tenant={tenant.data} open={editing} onOpenChange={setEditing} /> : null}
    </div>
  );
}

function OrgProfileCard({ tenant, error, onEdit }: { tenant: Tenant | undefined; error: unknown; onEdit: () => void }) {
  const t = useTranslations('orgProfile');
  const gate = useWriteGate('billing:retention');
  const { can } = useMe();
  const addr = (tenant?.billing_address ?? {}) as Record<string, string>;
  return (
    <Card data-testid="org-profile">
      <CardHeader
        title={t('title')}
        icon={<Building2 />}
        actions={
          can('billing:retention') && tenant ? (
            <GatedButton gate={gate} size="xs" variant="outline" onClick={onEdit}>
              <Pencil aria-hidden />
              {t('edit')}
            </GatedButton>
          ) : null
        }
      />
      <CardContent>
        {tenant ? (
          <DetailList
            items={[
              { label: t('name'), value: tenant.name },
              { label: t('legal'), value: tenant.legal_name },
              { label: t('gstin'), value: tenant.gstin, mono: true },
              { label: t('address'), value: [addr.line1, addr.city, addr.state, addr.pincode].filter(Boolean).join(', ') || '—' },
              { label: t('email'), value: tenant.billing_email },
              { label: t('vertical'), value: tenant.vertical ? t(`verticals.${tenant.vertical as 'jewellery'}`) : '—' },
              { label: t('logo'), value: <span className="text-faint">{t('logoMissing')}</span> },
            ]}
          />
        ) : error ? (
          <p className="text-xs text-faint">{t('unavailable')}</p>
        ) : (
          <p className="text-xs text-faint">{t('loading')}</p>
        )}
      </CardContent>
    </Card>
  );
}

const GSTIN_RE = /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const profileSchema = z.object({
  name: z.string().trim().min(2, 'min').max(200, 'max'),
  legal_name: z.string().trim().max(200, 'max'),
  gstin: z.union([z.literal(''), z.string().trim().toUpperCase().regex(GSTIN_RE, 'gstin')]),
  billing_email: z.union([z.literal(''), z.string().trim().pipe(z.email('email'))]),
  line1: z.string().trim().max(200, 'max'),
  city: z.string().trim().max(100, 'max'),
  state: z.string().trim().max(100, 'max'),
  pincode: z.union([z.literal(''), z.string().trim().regex(/^[1-9][0-9]{5}$/, 'invalidFormat')]),
});
type ProfileForm = z.infer<typeof profileSchema>;

function OrgProfileSheet({ tenant, open, onOpenChange }: { tenant: Tenant; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('orgProfile');
  const fe = useFieldError();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [conflict, setConflict] = useState(false);
  const addr = (tenant.billing_address ?? {}) as Record<string, string>;
  const defaults: ProfileForm = { name: tenant.name ?? '', legal_name: tenant.legal_name ?? '', gstin: tenant.gstin ?? '', billing_email: tenant.billing_email ?? '', line1: addr.line1 ?? '', city: addr.city ?? '', state: addr.state ?? 'Tamil Nadu', pincode: addr.pincode ?? '' };
  const form = useForm<ProfileForm>({ resolver: zodResolver(profileSchema), values: defaults });
  const e = form.formState.errors;
  const save = useMutation({
    mutationFn: (v: ProfileForm) =>
      patch('/tenants/{id}', {
        params: { id: tenant.id ?? '' },
        headers: tenant.updated_at ? { 'If-Match': tenant.updated_at } : {},
        body: {
          name: v.name,
          legal_name: v.legal_name,
          gstin: v.gstin || null,
          ...(v.billing_email ? { billing_email: v.billing_email } : {}),
          ...(v.gstin ? { state_code: v.gstin.slice(0, 2) } : {}),
          billing_address: { line1: v.line1, city: v.city, state: v.state, pincode: v.pincode } as never,
        },
      }),
    onSuccess: (data) => {
      qc.setQueryData(['tenants', tenant.id], data);
      toast.success(t('saved'));
      setConflict(false);
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 412) setConflict(true);
      else toast.error(errMsg(err));
    },
  });
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent title={t('editTitle')} description={t('editHint')}>
        <form noValidate onSubmit={form.handleSubmit((v) => save.mutate(v))} className="grid gap-4 p-4">
          {conflict ? <ConflictNotice onReload={() => { setConflict(false); void qc.invalidateQueries({ queryKey: ['tenants', tenant.id] }); }} /> : null}
          <Field label={t('name')} error={fe(e.name)}>{(p) => <Input {...p} {...form.register('name')} />}</Field>
          <Field label={t('legal')} error={fe(e.legal_name)}>{(p) => <Input {...p} {...form.register('legal_name')} />}</Field>
          <Field label={t('gstin')} hint={t('gstinHint')} error={fe(e.gstin)}>{(p) => <Input {...p} className="font-mono uppercase" {...form.register('gstin')} />}</Field>
          <Field label={t('email')} error={fe(e.billing_email)}>{(p) => <Input {...p} type="email" {...form.register('billing_email')} />}</Field>
          <Field label={t('line1')} error={fe(e.line1)}>{(p) => <Input {...p} {...form.register('line1')} />}</Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('city')} error={fe(e.city)}>{(p) => <Input {...p} {...form.register('city')} />}</Field>
            <Field label={t('state')} error={fe(e.state)}>{(p) => <Input {...p} {...form.register('state')} />}</Field>
            <Field label={t('pincode')} error={fe(e.pincode)}>{(p) => <Input {...p} inputMode="numeric" {...form.register('pincode')} />}</Field>
          </div>
          <p className="text-xs text-faint">{t('invoiceNote')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button type="submit" loading={save.isPending} data-testid="save-profile">{t('save')}</Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
