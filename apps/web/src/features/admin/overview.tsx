'use client';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { AlertTriangle, Building2, Cctv, Coins, Inbox, Store } from 'lucide-react';
import { api } from '@/lib/api/client';
import { PageHeader } from '@/components/common/page-header';
import { QueryView } from '@/components/common/states';
import { Stat, BarSpark } from '@/components/common/stat';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { formatPaise } from '@/lib/utils';

export function AdminOverview() {
  const t = useTranslations('admin.overview');
  const f = useFormatter();
  const locale = useLocale();
  const q = useQuery({ queryKey: ['admin', 'overview'], queryFn: api.admin.overview, refetchInterval: 30_000 });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={q} rows={6}>
        {(o) => {
          const budgetPct = o.ai_budget_month_paise ? o.ai_cost_month_paise / o.ai_budget_month_paise : 0;
          return (
            <div className="grid gap-5">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
                <Stat label={t('tenants')} value={o.tenants} hint={t('active', { n: o.tenants_active })} icon={<Store />} />
                <Stat label={t('sites')} value={o.sites} icon={<Building2 />} />
                <Stat label={t('camerasOnline')} value={`${o.cameras_online_pct}%`} hint={t('ofCameras', { n: o.cameras })} tone={o.cameras_online_pct < 95 ? 'warn' : 'good'} icon={<Cctv />} />
                <Stat label={t('aiCostToday')} value={formatPaise(o.ai_cost_today_paise, locale)} hint={t('monthBudget', { pct: Math.round(budgetPct * 100) })} tone={budgetPct > 0.8 ? 'warn' : 'neutral'} icon={<Coins />} />
                <Stat label={t('openIncidents')} value={o.open_incidents} tone={o.open_incidents ? 'bad' : 'good'} icon={<AlertTriangle />} />
                <Stat label={t('dlq')} value={o.dlq_depth} tone={o.dlq_depth ? 'warn' : 'good'} icon={<Inbox />} />
              </div>
              <div className="grid gap-5 lg:grid-cols-2">
                <Card>
                  <CardHeader><CardTitle>{t('alertsPerHour')}</CardTitle></CardHeader>
                  <CardContent>
                    <BarSpark label={t('alertsPerHour')} data={o.alerts_per_hour.map((h) => ({ label: f.dateTime(new Date(h.hour), 'time'), value: h.count }))} />
                  </CardContent>
                </Card>
                <Table label={t('slos')}>
                  <THead><TR><TH>{t('slo')}</TH><TH>{t('target')}</TH><TH>{t('current')}</TH><TH>{t('state')}</TH></TR></THead>
                  <TBody>
                    {o.slos.map((s) => (
                      <TR key={s.key}>
                        <TD>{t(`sloNames.${s.key}`)}</TD>
                        <TD className="tabular">{s.target}</TD>
                        <TD className="tabular">{s.current}</TD>
                        <TD><Badge tone={s.ok ? 'success' : 'danger'}>{s.ok ? t('met') : t('breached')}</Badge></TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
            </div>
          );
        }}
      </QueryView>
    </>
  );
}
