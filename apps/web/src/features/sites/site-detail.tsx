'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import { api } from '@/lib/api/client';
import { businessHours, siteAddress } from '@/lib/api/hooks';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState } from '@/components/common/states';
import { CameraStatusBadge } from '@/components/common/badges';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Time } from '@/components/common/time';

export function SiteDetail({ id }: { id: string }) {
  const t = useTranslations('sites');
  const td = useTranslations('days');
  const site = useQuery({ queryKey: ['sites', id], queryFn: () => api.site(id) });
  const cams = useQuery({ queryKey: ['cameras', { site: id }], queryFn: () => api.cameras({ site_id: id }), select: (p) => p.items });
  const health = useQuery({ queryKey: ['sites', id, 'health'], queryFn: () => api.siteHealth(id), refetchInterval: 30_000 });
  const tsH = useTranslations('sites.healthStatus');
  return (
    <>
      <Link href="/sites" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <QueryView query={site} rows={4}>
        {(s) => {
          const a = siteAddress(s);
          const bh = businessHours(s);
          return (
          <>
            <PageHeader title={s.name ?? ''} description={[a.line1, a.city].filter(Boolean).join(', ')} />
            <div className="grid gap-5 lg:grid-cols-[1fr_2fr]">
              <Card>
                <CardHeader><CardTitle>{t('details')}</CardTitle></CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted-foreground">{t('connection')}</dt>
                    <dd>{t(`connections.${s.connection_mode ?? 'connector'}`)}</dd>
                    <dt className="text-muted-foreground">{t('code')}</dt>
                    <dd className="font-mono">{s.code}</dd>
                    <dt className="text-muted-foreground">{t('hours')}</dt>
                    <dd className="tabular">{bh.open}–{bh.close}</dd>
                    <dt className="text-muted-foreground">{t('days')}</dt>
                    <dd>{bh.days.map((d) => td(String(d))).join(', ')}</dd>
                    <dt className="text-muted-foreground">{t('timezone')}</dt>
                    <dd>{s.timezone}</dd>
                    {s.shadow_mode_until ? (
                      <>
                        <dt className="text-muted-foreground">{t('shadowMode')}</dt>
                        <dd><Time value={s.shadow_mode_until} mode="date" /></dd>
                      </>
                    ) : null}
                    {s.upload_mbps_tested ? (
                      <>
                        <dt className="text-muted-foreground">{t('uploadTested')}</dt>
                        <dd className="tabular">{s.upload_mbps_tested} Mbps</dd>
                      </>
                    ) : null}
                    {health.data ? (
                      <>
                        <dt className="text-muted-foreground">{t('health')}</dt>
                        <dd>{tsH(health.data.status)} · {health.data.cameras_online}/{health.data.cameras_total}</dd>
                      </>
                    ) : null}
                  </dl>
                  {health.data ? (
                    <div className="mt-4 grid gap-1">
                      <h3 className="text-sm font-medium">{t('issues')}</h3>
                      {health.data.issues.length === 0 ? <p className="text-sm text-muted-foreground">{t('noIssues')}</p> : (
                        <ul className="grid gap-1 text-sm">
                          {health.data.issues.map((i, n) => <li key={`${i.code}-${n}`} className="text-warning">{i.message.en}</li>)}
                        </ul>
                      )}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>{t('cameras')}</CardTitle></CardHeader>
                <CardContent>
                  <QueryView query={cams} rows={3} empty={<EmptyState title={t('noCameras')} />}>
                    {(list) => (
                      <ul className="divide-y">
                        {list.map((c) => (
                          <li key={c.id}>
                            <Link href={`/cameras/${c.id}`} className="flex items-center justify-between gap-2 py-2 hover:underline">
                              <span>{c.name}</span>
                              <CameraStatusBadge status={c.status} />
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </QueryView>
                </CardContent>
              </Card>
            </div>
          </>
          );
        }}
      </QueryView>
    </>
  );
}
