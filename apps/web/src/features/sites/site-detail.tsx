'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ArrowLeft } from 'lucide-react';
import { api } from '@/lib/api/client';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState } from '@/components/common/states';
import { CameraStatusBadge } from '@/components/common/badges';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Time } from '@/components/common/time';

export function SiteDetail({ id }: { id: string }) {
  const t = useTranslations('sites');
  const td = useTranslations('days');
  const site = useQuery({ queryKey: ['sites', id], queryFn: () => api.site(id) });
  const cams = useQuery({ queryKey: ['cameras', { site: id, status: '' }], queryFn: () => api.cameras({ site_id: id }) });
  return (
    <>
      <Link href="/sites" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <QueryView query={site} rows={4}>
        {(s) => (
          <>
            <PageHeader title={s.name} description={`${s.address}, ${s.city}`} />
            <div className="grid gap-5 lg:grid-cols-[1fr_2fr]">
              <Card>
                <CardHeader><CardTitle>{t('details')}</CardTitle></CardHeader>
                <CardContent>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted-foreground">{t('connection')}</dt>
                    <dd>{t(`connections.${s.connection}`)}</dd>
                    <dt className="text-muted-foreground">{t('hours')}</dt>
                    <dd className="tabular">{s.business_hours.open}–{s.business_hours.close}</dd>
                    <dt className="text-muted-foreground">{t('days')}</dt>
                    <dd>{s.business_hours.days.map((d) => td(String(d))).join(', ')}</dd>
                    <dt className="text-muted-foreground">{t('timezone')}</dt>
                    <dd>{s.timezone}</dd>
                    {s.shadow_mode_until ? (
                      <>
                        <dt className="text-muted-foreground">{t('shadowMode')}</dt>
                        <dd><Time value={s.shadow_mode_until} mode="date" /></dd>
                      </>
                    ) : null}
                  </dl>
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
        )}
      </QueryView>
    </>
  );
}
