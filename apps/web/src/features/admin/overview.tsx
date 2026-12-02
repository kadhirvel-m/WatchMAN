'use client';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Bell, Cctv, Inbox, LifeBuoy, Store } from 'lucide-react';
import { api } from '@/lib/api/client';
import { SEVERITIES } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView } from '@/components/common/states';
import { Stat, BarSpark } from '@/components/common/stat';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Time } from '@/components/common/time';

const sum = (m: Record<string, number> | undefined) => Object.values(m ?? {}).reduce((a, b) => a + b, 0);

export function AdminOverview() {
  const t = useTranslations('admin.overview');
  const ts = useTranslations('severity');
  const tt = useTranslations('admin.tenants');
  const q = useQuery({ queryKey: ['admin', 'overview'], queryFn: api.admin.overview, refetchInterval: 30_000 });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={q} rows={6}>
        {(o) => {
          const camerasTotal = sum(o.cameras);
          const onlinePct = camerasTotal ? Math.round(((o.cameras.online ?? 0) / camerasTotal) * 100) : 0;
          const dlq = o.nats?.streams?.WM_DLQ?.messages ?? 0;
          const services = Object.entries(o.services ?? {});
          return (
            <div className="grid gap-5">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
                <Stat label={t('tenants')} value={sum(o.tenants)} hint={t('active', { n: o.tenants.active ?? 0 })} icon={<Store />} />
                <Stat label={t('camerasOnline')} value={`${onlinePct}%`} hint={t('ofCameras', { n: camerasTotal })} tone={onlinePct < 95 ? 'warn' : 'good'} icon={<Cctv />} />
                <Stat label={t('alerts24h')} value={o.alerts_24h ?? 0} hint={t('openAlerts', { n: sum(o.open_alerts) })} icon={<Bell />} />
                <Stat label={t('openTickets')} value={o.open_support_tickets ?? 0} icon={<LifeBuoy />} />
                <Stat label={t('activeEmergencies')} value={o.active_emergencies ?? 0} tone={o.active_emergencies ? 'bad' : 'good'} icon={<AlertTriangle />} />
                <Stat label={t('dlq')} value={dlq} tone={dlq ? 'warn' : 'good'} icon={<Inbox />} />
              </div>
              <div className="grid gap-5 lg:grid-cols-2">
                <Card>
                  <CardHeader><CardTitle>{t('openBySeverity')}</CardTitle></CardHeader>
                  <CardContent>
                    <BarSpark label={t('openBySeverity')} data={SEVERITIES.map((s) => ({ label: ts(s), value: o.open_alerts[s] ?? 0 }))} />
                    <p className="mt-2 text-xs text-muted-foreground">
                      {t('failedDeliveries', { n: o.failed_deliveries_1h ?? 0 })} · {t('overdueRequests', { n: o.overdue_data_requests ?? 0 })} · {t('database', { status: o.database.status, ms: o.database.latency_ms ?? 0 })}
                    </p>
                  </CardContent>
                </Card>
                <Table label={t('services')}>
                  <THead><TR><TH>{t('service')}</TH><TH>{t('version')}</TH><TH>{t('state')}</TH></TR></THead>
                  <TBody>
                    {services.map(([name, s]) => (
                      <TR key={name}>
                        <TD className="font-mono text-xs">{name}</TD>
                        <TD className="tabular">{s.version ?? '—'}</TD>
                        <TD><Badge tone={s.stale ? 'danger' : s.status === 'ok' ? 'success' : 'warning'}>{s.stale ? t('stale') : (s.status ?? '—')}</Badge></TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
              {o.recent_tenants?.length ? (
                <Table label={t('recentTenants')}>
                  <THead><TR><TH>{tt('name')}</TH><TH>{tt('vertical')}</TH><TH>{t('state')}</TH><TH>{t('created')}</TH></TR></THead>
                  <TBody>
                    {o.recent_tenants.map((x) => (
                      <TR key={x.id}>
                        <TD className="font-medium">{x.name}</TD>
                        <TD>{tt.has(`verticals.${x.vertical}`) ? tt(`verticals.${x.vertical}`) : x.vertical}</TD>
                        <TD>{tt.has(`statuses.${x.status}`) ? tt(`statuses.${x.status}`) : x.status}</TD>
                        <TD><Time value={x.created_at ?? null} mode="date" /></TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              ) : null}
            </div>
          );
        }}
      </QueryView>
    </>
  );
}
