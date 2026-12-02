'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api/client';
import type { Invoice, Plan, Subscription } from '@/lib/api/types';
import { pickLocale } from '@/lib/api/json';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Stat } from '@/components/common/stat';
import { Time } from '@/components/common/time';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { useMe } from '@/components/common/me-context';
import { formatPaise } from '@/lib/utils';

/** retention_days tiers allowed by PATCH /subscriptions/{id}. */
const TIERS = [30, 90, 365] as const;

interface BillingData {
  sub: Subscription;
  plan: Plan | undefined;
  invoices: Invoice[];
}

export function InvoiceStatus({ status }: { status: string | null | undefined }) {
  const t = useTranslations('billing');
  const s = status ?? 'draft';
  const tone = s === 'paid' ? 'success' : s === 'overdue' ? 'danger' : s === 'void' || s === 'draft' ? 'neutral' : 'warning';
  return <Badge tone={tone}>{t.has(`invoiceStatus.${s}`) ? t(`invoiceStatus.${s}`) : s}</Badge>;
}

export function BillingView() {
  const t = useTranslations('billing');
  const locale = useLocale();
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sub = useQuery({
    queryKey: ['subscription'],
    queryFn: async (): Promise<BillingData | undefined> => {
      const [subs, plans, invoices] = await Promise.all([api.subscriptions(), api.plans(), api.invoices({ limit: 24 })]);
      const current = subs.items.find((x) => x.status !== 'cancelled') ?? subs.items[0];
      return current ? { sub: current, plan: plans.items.find((p) => p.id === current.plan_id), invoices: invoices.items } : undefined;
    },
  });
  const change = useMutation({
    mutationFn: (days: (typeof TIERS)[number]) => api.updateSubscription(sub.data?.sub.id ?? '', { retention_days: days }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['subscription'] });
      toast.success(t('retentionChanged'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={sub} rows={5}>
        {({ sub: s, plan, invoices }) => {
          const notice = s.status === 'past_due' || s.grace_until ? 'grace' : s.status === 'paused' || s.status === 'read_only' ? s.status : null;
          const autopay = s.mandate_status === 'active' ? 'active' : s.mandate_status === 'failed' ? 'failed' : s.mandate_status ? 'pending' : 'none';
          const price = plan?.price_paise ?? 0;
          const qty = s.quantity ?? 0;
          return (
          <div className="grid gap-5">
            {notice ? (
              <p role="alert" className="rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning">
                {t(`statusNotice.${notice}`)} {s.grace_until ? <Time value={s.grace_until} mode="date" /> : null}
              </p>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Stat label={t('plan')} value={pickLocale(plan?.name, locale) || '—'} hint={t('perCamera', { price: formatPaise(price, locale) })} />
              <Stat label={t('cameras')} value={qty} hint={t('monthly', { amount: formatPaise(price * qty, locale) })} />
              <Stat label={t('retention')} value={t('days', { n: s.retention_days ?? 0 })} />
              <Stat label={t('autopay')} value={t(`autopayStatus.${autopay}`)} tone={autopay === 'active' ? 'good' : autopay === 'failed' ? 'bad' : 'warn'} hint={s.mandate_ref ?? undefined} />
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <Card>
                <CardHeader><CardTitle>{t('upiAutopay')}</CardTitle></CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted-foreground">{t('mandate')}</dt>
                    <dd><Badge tone={autopay === 'active' ? 'success' : autopay === 'failed' ? 'danger' : 'warning'}>{t(`autopayStatus.${autopay}`)}</Badge></dd>
                    <dt className="text-muted-foreground">{t('vpa')}</dt>
                    <dd className="tabular">{s.mandate_ref ?? '—'}</dd>
                    <dt className="text-muted-foreground">{t('nextDebit')}</dt>
                    <dd><Time value={s.current_period_end ?? null} mode="date" /></dd>
                    <dt className="text-muted-foreground">{t('maxAmount')}</dt>
                    <dd className="tabular">{s.mandate_max_paise ? formatPaise(s.mandate_max_paise, locale) : '—'}</dd>
                  </dl>
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>{t('retentionTier')}</CardTitle></CardHeader>
                <CardContent className="grid gap-3">
                  <p className="text-sm text-muted-foreground">{t('retentionHint')}</p>
                  <div className="flex flex-wrap gap-2" role="group" aria-label={t('retentionTier')}>
                    {TIERS.map((d) =>
                      d === s.retention_days ? (
                        <Button key={d} aria-pressed="true">{t('days', { n: d })}</Button>
                      ) : can('billing:manage') ? (
                        <ConfirmDialog
                          key={d}
                          trigger={<Button variant="outline" aria-pressed="false">{t('days', { n: d })}</Button>}
                          title={t('changeRetentionTitle', { n: d })}
                          description={d < (s.retention_days ?? 0) ? t('reduceWarning') : t('increaseNote')}
                          confirmLabel={t('confirmChange')}
                          destructive={d < (s.retention_days ?? 0)}
                          onConfirm={() => change.mutateAsync(d)}
                        />
                      ) : (
                        <Button key={d} variant="outline" disabled>{t('days', { n: d })}</Button>
                      ),
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
            <Table label={t('invoices')}>
              <THead><TR><TH>{t('number')}</TH><TH>{t('period')}</TH><TH className="text-end">{t('amount')}</TH><TH className="text-end">{t('gst')}</TH><TH>{t('status')}</TH></TR></THead>
              <TBody>
                {invoices.map((i) => (
                  <TR key={i.id}>
                    <TD className="tabular">{i.number}</TD>
                    <TD className="tabular">{i.period_start?.slice(0, 7) ?? '—'}</TD>
                    <TD className="tabular text-end">{formatPaise(i.total_paise ?? 0, locale)}</TD>
                    <TD className="tabular text-end">{formatPaise((i.cgst_paise ?? 0) + (i.sgst_paise ?? 0) + (i.igst_paise ?? 0), locale)}</TD>
                    <TD><InvoiceStatus status={i.status} /></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
          );
        }}
      </QueryView>
    </>
  );
}
