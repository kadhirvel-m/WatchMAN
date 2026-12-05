'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { parseAsString, useQueryState } from 'nuqs';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, Link2, Pencil, Store, Wallet } from 'lucide-react';
import { api, post } from '@/lib/api/client';
import { formatPaise } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, Skeleton, LoadingRegion, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { useCrumb } from '@/components/shell/shell-context';
import { KeyValues, NativeSelect, NotInApi, PanelCard, TenantStatusBadge, useOnline } from '@/features/admin-shared/components';
import { liveSub, mrrOf, useAllDealers, useAllSubscriptions, useLookups } from '@/features/admin-shared/queries';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { COMMISSION_TONE, DEALER_STATUS_TONE, payoutsOf, sumBy } from './dealer-data';
import { DealerForm } from './dealer-form';

export function DealerDetail({ id }: { id: string }) {
  const t = useTranslations('dealersAdmin');
  const f = useFormatter();
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const { can } = useMe();
  const [tab, setTab] = useQueryState('tab', parseAsString.withDefault('overview'));
  const [editing, setEditing] = useState(false);
  const [linkTenant, setLinkTenant] = useState('');
  const dealers = useAllDealers();
  const subs = useAllSubscriptions();
  const look = useLookups();
  const d = dealers.data?.find((x) => x.id === id);
  useCrumb(d?.name);
  const comm = useQuery({ queryKey: ['dealer-commissions', id], queryFn: async () => (await api.dealer.commissions(id)).items });
  const customers = useMemo(() => {
    const ids = [...new Set((subs.data ?? []).filter((s) => s.dealer_id === id).map((s) => s.tenant_id))];
    return ids.map((tid) => {
      const sub = liveSub(subs.data, tid);
      return { tenant: look.tenant(tid), sub, mrr: mrrOf(sub, look.plan(sub?.plan_id)) };
    });
  }, [subs.data, id, look]);
  const link = useMutation({
    mutationFn: (tenantId: string) => post('/dealers/{id}/tenants', { params: { id }, body: { tenant_id: tenantId } }),
    onSuccess: () => {
      toast.success(t('detail.linked', { name: look.tenantName(linkTenant) }));
      setLinkTenant('');
      void qc.invalidateQueries({ queryKey: ['subscriptions'] });
      void qc.invalidateQueries({ queryKey: ['tenants'] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (dealers.isPending)
    return (
      <LoadingRegion className="grid gap-4">
        <Skeleton className="h-10 w-72" />
        <Skeleton className="h-64 w-full" />
      </LoadingRegion>
    );
  if (!dealers.data) return <ErrorState error={dealers.error} onRetry={() => void dealers.refetch()} />;
  if (!d)
    return (
      <EmptyState
        title={t('detail.notFound')}
        action={
          <Link href="/admin/dealers" className="text-sm text-primary hover:underline">
            {t('detail.back')}
          </Link>
        }
      />
    );
  const rows = comm.data ?? [];
  const payouts = payoutsOf(rows);
  const unlinked = (look.tenants ?? []).filter((x) => x.status !== 'cancelled' && !customers.some((c) => c.tenant?.id === x.id));

  return (
    <div data-testid="dealer-detail">
      <Link href="/admin/dealers" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
        {t('detail.back')}
      </Link>
      <PageHeader
        title={d.name ?? ''}
        description={[d.legal_name, d.gstin].filter(Boolean).join(' · ')}
        meta={<Badge tone={DEALER_STATUS_TONE[d.status ?? 'active'] ?? 'neutral'}>{t.has(`status.${d.status}`) ? t(`status.${d.status}`) : d.status}</Badge>}
        actions={
          can('admin:dealers') && !editing ? (
            <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
              <Pencil aria-hidden />
              {t('detail.edit')}
            </Button>
          ) : null
        }
      />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('cols.customers')} icon={<Store />} loading={subs.isPending} value={f.number(customers.length)} />
        <Stat label={t('cols.mrr')} loading={subs.isPending} value={formatPaise(customers.reduce((s, c) => s + c.mrr, 0), locale)} />
        <Stat label={t('cols.accrued')} icon={<Wallet />} loading={comm.isPending} value={formatPaise(sumBy(rows, 'accrued') + sumBy(rows, 'approved'), locale)} hint={t('detail.onHold', { amount: formatPaise(sumBy(rows, 'on_hold'), locale) })} />
        <Stat label={t('cols.paid')} loading={comm.isPending} value={formatPaise(sumBy(rows, 'paid'), locale)} hint={t('detail.payouts', { n: payouts.length })} />
      </section>
      <Tabs value={tab} onValueChange={(v) => void setTab(v === 'overview' ? null : v)}>
        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <TabsList aria-label={t('detail.tabs.label')}>
            {(['overview', 'customers', 'commissions', 'payouts'] as const).map((k) => (
              <TabsTrigger key={k} value={k} count={k === 'customers' ? customers.length : k === 'commissions' ? rows.length : k === 'payouts' ? payouts.length : undefined}>
                {t(`detail.tabs.${k}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="overview" className="mt-4">
          <Card className="max-w-3xl">
            <CardHeader title={t('detail.profile')} />
            <CardContent>
              {editing ? (
                <DealerForm dealer={d} onDone={() => setEditing(false)} />
              ) : (
                <KeyValues
                  items={[
                    { label: t('form.legalName'), value: d.legal_name || '—' },
                    { label: t('form.gstin'), value: d.gstin || '—', mono: true },
                    { label: t('form.pan'), value: d.pan || '—', mono: true },
                    { label: t('state'), value: d.state_code || '—' },
                    { label: t('form.email'), value: d.contact_email || '—' },
                    { label: t('form.phone'), value: d.contact_phone_e164 || '—', mono: true },
                    { label: t('form.rate'), value: f.number((d.default_commission_bps ?? 0) / 10000, { style: 'percent', maximumFractionDigits: 2 }) },
                    { label: t('cols.created'), value: <Time value={d.created_at ?? null} mode="date" /> },
                  ]}
                />
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="customers" className="mt-4">
          <PanelCard
            title={t('detail.tabs.customers')}
            icon={<Store />}
            query={subs}
            bodyClassName="p-0"
            actions={
              can('admin:dealers') ? (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (linkTenant) link.mutate(linkTenant);
                  }}
                >
                  <NativeSelect size="sm" aria-label={t('detail.linkLabel')} value={linkTenant} onChange={(e) => setLinkTenant(e.target.value)}>
                    <option value="">{t('detail.linkLabel')}</option>
                    {unlinked.map((x) => (
                      <option key={x.id} value={x.id ?? ''}>
                        {x.name}
                      </option>
                    ))}
                  </NativeSelect>
                  <Button size="sm" type="submit" variant="secondary" disabled={!linkTenant || !online} loading={link.isPending}>
                    <Link2 aria-hidden />
                    {t('detail.link')}
                  </Button>
                </form>
              ) : null
            }
          >
            {customers.length === 0 ? (
              <EmptyState compact title={t('detail.noCustomers')} />
            ) : (
              <Table label={t('detail.tabs.customers')}>
                <THead>
                  <TR>
                    <TH>{t('detail.customer')}</TH>
                    <TH>{t('detail.status')}</TH>
                    <TH className="text-end">{t('cols.customers')}</TH>
                    <TH className="text-end">{t('cols.mrr')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {customers.map((c) => (
                    <TR key={c.tenant?.id ?? c.sub?.id}>
                      <TD>
                        <Link href={`/admin/tenants/${c.tenant?.id}`} className="font-medium hover:underline">
                          {c.tenant?.name ?? '—'}
                        </Link>
                      </TD>
                      <TD>
                        <TenantStatusBadge status={c.tenant?.status} />
                      </TD>
                      <TD className="tabular text-end">{c.sub?.quantity ?? '—'}</TD>
                      <TD className="tabular text-end">{formatPaise(c.mrr, locale)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </PanelCard>
        </TabsContent>
        <TabsContent value="commissions" className="mt-4">
          <PanelCard title={t('detail.tabs.commissions')} icon={<Wallet />} query={comm} bodyClassName="p-0">
            {rows.length === 0 ? (
              <EmptyState compact title={t('detail.noCommissions')} />
            ) : (
              <Table label={t('detail.tabs.commissions')}>
                <THead>
                  <TR>
                    <TH>{t('detail.month')}</TH>
                    <TH>{t('detail.customer')}</TH>
                    <TH className="text-end">{t('detail.base')}</TH>
                    <TH className="text-end">{t('form.rate')}</TH>
                    <TH className="text-end">{t('detail.amount')}</TH>
                    <TH>{t('detail.status')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {[...rows]
                    .sort((a, b) => (b.period_month ?? '').localeCompare(a.period_month ?? ''))
                    .map((r) => (
                      <TR key={r.id}>
                        <TD className="whitespace-nowrap">{r.period_month ? f.dateTime(new Date(r.period_month), { month: 'short', year: 'numeric' }) : '—'}</TD>
                        <TD>{look.tenantName(r.tenant_id)}</TD>
                        <TD className="tabular text-end">{formatPaise(r.base_paise ?? 0, locale)}</TD>
                        <TD className="tabular text-end">{f.number((r.rate_bps ?? 0) / 10000, { style: 'percent', maximumFractionDigits: 2 })}</TD>
                        <TD className="tabular text-end font-medium">{formatPaise(r.amount_paise ?? 0, locale)}</TD>
                        <TD>
                          <Badge size="sm" tone={COMMISSION_TONE[r.status ?? ''] ?? 'neutral'}>
                            {t.has(`commission.${r.status}`) ? t(`commission.${r.status}`) : r.status}
                          </Badge>
                        </TD>
                      </TR>
                    ))}
                </TBody>
              </Table>
            )}
            <div className="p-4">
              <NotInApi>{t('detail.approveNotInApi')}</NotInApi>
            </div>
          </PanelCard>
        </TabsContent>
        <TabsContent value="payouts" className="mt-4">
          <PanelCard title={t('detail.tabs.payouts')} icon={<Wallet />} query={comm} bodyClassName="p-0">
            {payouts.length === 0 ? (
              <EmptyState compact title={t('detail.noPayouts')} />
            ) : (
              <Table label={t('detail.tabs.payouts')}>
                <THead>
                  <TR>
                    <TH>{t('detail.ref')}</TH>
                    <TH>{t('detail.paidOn')}</TH>
                    <TH className="text-end">{t('detail.lines')}</TH>
                    <TH className="text-end">{t('detail.amount')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {payouts.map((p) => (
                    <TR key={p.ref}>
                      <TD className="font-mono text-xs">{p.ref}</TD>
                      <TD>
                        <Time value={p.paidAt} mode="date" />
                      </TD>
                      <TD className="tabular text-end">{p.rows}</TD>
                      <TD className="tabular text-end font-medium">{formatPaise(p.amount, locale)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </PanelCard>
          <NotInApi className="mt-3">{t('detail.payoutNotInApi')}</NotInApi>
        </TabsContent>
      </Tabs>
    </div>
  );
}
