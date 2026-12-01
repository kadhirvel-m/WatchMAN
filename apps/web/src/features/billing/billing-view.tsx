'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Download } from 'lucide-react';
import { api, resourceUrl } from '@/lib/api/client';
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

const TIERS = [7, 30, 90];

export function BillingView() {
  const t = useTranslations('billing');
  const locale = useLocale();
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const sub = useQuery({ queryKey: ['subscription'], queryFn: api.subscription });
  const change = useMutation({
    mutationFn: api.changeRetention,
    onSuccess: (s) => {
      qc.setQueryData(['subscription'], s);
      toast.success(t('retentionChanged'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={sub} rows={5}>
        {(s) => (
          <div className="grid gap-5">
            {s.status !== 'active' ? (
              <p role="alert" className="rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning">
                {t(`statusNotice.${s.status}`)} {s.grace_until ? <Time value={s.grace_until} mode="date" /> : null}
              </p>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Stat label={t('plan')} value={s.plan.name} hint={t('perCamera', { price: formatPaise(s.plan.price_paise_per_camera_month, locale) })} />
              <Stat label={t('cameras')} value={s.cameras} hint={t('monthly', { amount: formatPaise(s.plan.price_paise_per_camera_month * s.cameras, locale) })} />
              <Stat label={t('retention')} value={t('days', { n: s.retention_days })} />
              <Stat label={t('autopay')} value={t(`autopayStatus.${s.autopay.status}`)} tone={s.autopay.status === 'active' ? 'good' : s.autopay.status === 'failed' ? 'bad' : 'warn'} hint={s.autopay.vpa_masked ?? undefined} />
            </div>
            <div className="grid gap-5 lg:grid-cols-2">
              <Card>
                <CardHeader><CardTitle>{t('upiAutopay')}</CardTitle></CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted-foreground">{t('mandate')}</dt>
                    <dd><Badge tone={s.autopay.status === 'active' ? 'success' : s.autopay.status === 'failed' ? 'danger' : 'warning'}>{t(`autopayStatus.${s.autopay.status}`)}</Badge></dd>
                    <dt className="text-muted-foreground">{t('vpa')}</dt>
                    <dd className="tabular">{s.autopay.vpa_masked ?? '—'}</dd>
                    <dt className="text-muted-foreground">{t('nextDebit')}</dt>
                    <dd><Time value={s.autopay.next_debit_at} mode="date" /></dd>
                    <dt className="text-muted-foreground">{t('maxAmount')}</dt>
                    <dd className="tabular">{s.autopay.max_amount_paise ? formatPaise(s.autopay.max_amount_paise, locale) : '—'}</dd>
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
                          description={d < s.retention_days ? t('reduceWarning') : t('increaseNote')}
                          confirmLabel={t('confirmChange')}
                          destructive={d < s.retention_days}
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
              <THead><TR><TH>{t('number')}</TH><TH>{t('period')}</TH><TH className="text-end">{t('amount')}</TH><TH className="text-end">{t('gst')}</TH><TH>{t('status')}</TH><TH><span className="sr-only">{t('download')}</span></TH></TR></THead>
              <TBody>
                {s.invoices.map((i) => (
                  <TR key={i.id}>
                    <TD className="tabular">{i.number}</TD>
                    <TD className="tabular">{i.period}</TD>
                    <TD className="tabular text-end">{formatPaise(i.amount_paise, locale)}</TD>
                    <TD className="tabular text-end">{formatPaise(i.gst_paise, locale)}</TD>
                    <TD><Badge tone={i.status === 'paid' ? 'success' : i.status === 'overdue' ? 'danger' : 'warning'}>{t(`invoiceStatus.${i.status}`)}</Badge></TD>
                    <TD className="text-end">
                      {resourceUrl(i.pdf_path) ? (
                        <Button size="sm" variant="ghost" asChild>
                          <a href={resourceUrl(i.pdf_path)!} download aria-label={t('downloadInvoice', { n: i.number })}><Download aria-hidden /></a>
                        </Button>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </QueryView>
    </>
  );
}
