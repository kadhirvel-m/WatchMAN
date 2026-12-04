'use client';
/** /alerts/threads/[id] — one incident thread (BL-06): summary, child alerts, single acknowledgement, open a case. */
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Check, FolderPlus, Layers, MessageCircle } from 'lucide-react';
import { ApiError, get } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { useCrumb } from '@/components/shell/shell-context';
import { BackLink, DetailSkeleton, KeyValues, MonError, gateHint, useWriteGate } from '@/features/monitor-shared/ui';
import { useFmt } from '@/features/monitor-shared/format';
import { ThreadChildren, useAckThread } from './threads-panel';

export function ThreadView({ id }: { id: string }) {
  const t = useTranslations('alertInbox.thread');
  const tt = useTranslations('alertInbox.threads');
  const tg = useTranslations('monShared');
  const locale = useLocale();
  const names = useNames();
  const fmt = useFmt();
  const { can } = useMe();
  const gate = useWriteGate('alerts:ack');
  const ack = useAckThread();
  const q = useQuery({ queryKey: ['alert-threads', 'one', id], queryFn: () => get('/alert-threads/{id}', { params: { id } }), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const th = q.data;
  const title = th ? localized(th.title, locale) : '';
  useCrumb(title || null);

  if (q.isPending) return <DetailSkeleton />;
  if (q.error) {
    return (
      <>
        <BackLink href="/alerts?view=threads" label={t('back')} />
        <Card>{q.error instanceof ApiError && q.error.status === 404 ? <EmptyState icon={<Layers />} title={t('notFound')} description={t('notFoundHint')} /> : <MonError error={q.error} onRetry={() => void q.refetch()} />}</Card>
      </>
    );
  }
  if (!th) return null;
  const spanS = (Date.parse(th.last_alert_at) - Date.parse(th.first_alert_at)) / 1000;
  return (
    <>
      <BackLink href="/alerts?view=threads" label={t('back')} />
      <PageHeader
        title={title}
        meta={
          <div className="flex flex-wrap items-center gap-1.5">
            <SeverityBadge severity={th.severity} size="sm" />
            <Badge tone={th.status === 'open' ? 'warning' : 'success'} size="sm">{tt(`status.${th.status}`)}</Badge>
            <Badge tone="neutral" size="sm">{tt('alerts', { count: th.alert_count })}</Badge>
          </div>
        }
        description={`${names.site(th.site_id)} · ${t('span', { duration: fmt.duration(spanS) })}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {can('incidents:write') ? (
              <Button asChild variant="secondary" size="sm">
                <Link href={`/incidents/new?alert_id=${th.alert_ids[0] ?? ''}&thread=${th.id}`}>
                  <FolderPlus aria-hidden /> {t('openCase')}
                </Link>
              </Button>
            ) : null}
            {can('alerts:ack') && th.status === 'open' ? (
              <Button size="sm" onClick={() => ack.mutate(th.id)} loading={ack.isPending} disabled={!gate.allowed} title={gateHint(tg, gate.reason)} data-testid="thread-ack">
                <Check aria-hidden /> {tt('ackAll')}
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(16rem,1fr)]">
        <Card>
          <CardHeader title={t('childAlerts')} />
          <CardContent>
            <ThreadChildren ids={th.alert_ids} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader title={t('summary')} icon={<MessageCircle />} />
          <CardContent>
            <KeyValues
              items={[
                { label: t('first'), value: <Time value={th.first_alert_at} mode="short" /> },
                { label: t('last'), value: <Time value={th.last_alert_at} mode="short" /> },
                { label: t('family'), value: th.rule_family },
                { label: t('whatsapp'), value: tt('messages', { sent: th.whatsapp_messages, total: th.alert_count }) },
                { label: tg('status'), value: t('saved', { count: Math.max(0, th.alert_count - th.whatsapp_messages) }) },
                { label: tt('status.acknowledged'), value: th.acknowledged_at ? t('ackedBy', { time: fmt.dateTime(th.acknowledged_at) }) : '—', hidden: !th.acknowledged_at },
              ]}
            />
          </CardContent>
        </Card>
      </div>
    </>
  );
}
