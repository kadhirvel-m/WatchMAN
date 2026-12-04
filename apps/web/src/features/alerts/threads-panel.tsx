'use client';
/**
 * BL-06 incident threads: related alerts (same site + rule family within a window) folded into one thread with
 * expandable child alerts, a single "OK, seen" for the whole thread, and how many WhatsApp messages it saved.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Check, ChevronDown, ExternalLink, Layers, MessageCircle } from 'lucide-react';
import { get, listAll, post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames } from '@/lib/api/hooks';
import { cn, localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { AlertStatusBadge } from '@/components/wm/alert-card';
import { ListSkeleton, MonError, gateHint, useWriteGate } from '@/features/monitor-shared/ui';

export type Thread = NonNullable<ResponseOf<'/alert-threads', 'get'>['items']>[number];

export function useThreads(siteId?: string, status?: string) {
  return useQuery({
    queryKey: ['alert-threads', { siteId, status }],
    queryFn: () => listAll((cursor) => get('/alert-threads', { query: { cursor, limit: 100, ...(siteId ? { site_id: siteId } : {}), ...(status ? { status } : {}) } }), 5),
    refetchInterval: 30_000,
  });
}

export function useAckThread() {
  const qc = useQueryClient();
  const t = useTranslations('alertInbox.threads');
  const errMsg = useErrorMessage();
  return useMutation({
    mutationFn: (id: string) => post('/alert-threads/{id}/ack', { params: { id } }),
    onSuccess: (th) => {
      toast.success(t('acked', { count: th.alert_count }));
      void qc.invalidateQueries({ queryKey: ['alert-threads'] });
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });
}

export function ThreadsPanel({ siteId }: { siteId?: string | undefined }) {
  const t = useTranslations('alertInbox.threads');
  const [status, setStatus] = useState<'open' | 'all'>('open');
  const threads = useThreads(siteId, status === 'open' ? 'open' : undefined);
  if (threads.isPending) return <ListSkeleton rows={4} header={false} />;
  if (threads.error) return <Card><MonError error={threads.error} onRetry={() => void threads.refetch()} /></Card>;
  const saved = (threads.data ?? []).reduce((n, th) => n + Math.max(0, th.alert_count - th.whatsapp_messages), 0);
  return (
    <div className="grid gap-3" data-testid="threads-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t('intro', { saved })}</p>
        <SegmentedControl value={status} onValueChange={setStatus} label={t('filter')} size="sm" options={[{ value: 'open', label: t('open') }, { value: 'all', label: t('all') }]} />
      </div>
      {!threads.data?.length ? (
        <Card>
          <EmptyState icon={<Layers />} title={t('empty')} description={t('emptyHint')} />
        </Card>
      ) : (
        <ul className="grid gap-2">
          {threads.data.map((th) => (
            <ThreadRow key={th.id} thread={th} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ThreadRow({ thread: th }: { thread: Thread }) {
  const t = useTranslations('alertInbox.threads');
  const tg = useTranslations('monShared');
  const locale = useLocale();
  const names = useNames();
  const { can } = useMe();
  const gate = useWriteGate('alerts:ack');
  const ack = useAckThread();
  const [open, setOpen] = useState(false);
  const children = useQuery({
    queryKey: ['alerts', 'thread', th.id],
    enabled: open,
    queryFn: () => get('/alert-threads/{id}', { params: { id: th.id } }),
  });
  const title = localized(th.title, locale);
  return (
    <li className="rounded-xl border border-border bg-surface shadow-card" data-testid="thread-row">
      <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`thread-${th.id}`}
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-start gap-3 rounded-md text-start outline-none focus-visible:outline-2 focus-visible:outline-ring"
        >
          <ChevronDown className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
          <span className="grid min-w-0 gap-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <SeverityBadge severity={th.severity} size="sm" />
              <Badge tone={th.status === 'open' ? 'warning' : 'success'} size="sm">{t(`status.${th.status}`)}</Badge>
              <Badge tone="neutral" size="sm">{t('alerts', { count: th.alert_count })}</Badge>
            </span>
            <span className="truncate font-medium">{title}</span>
            <span className="truncate text-xs text-muted-foreground">
              {names.site(th.site_id)} · <Time value={th.first_alert_at} mode="time" />–<Time value={th.last_alert_at} mode="time" /> ·{' '}
              <MessageCircle className="inline size-3" aria-hidden /> {t('messages', { sent: th.whatsapp_messages, total: th.alert_count })}
            </span>
          </span>
        </button>
        <div className="flex gap-2">
          <Button asChild size="sm" variant="ghost">
            <Link href={`/alerts/threads/${th.id}`}>
              <ExternalLink aria-hidden /> {tg('open')}
            </Link>
          </Button>
          {can('alerts:ack') && th.status === 'open' ? (
            <Button size="sm" onClick={() => ack.mutate(th.id)} loading={ack.isPending} disabled={!gate.allowed} title={gateHint(tg, gate.reason)}>
              <Check aria-hidden /> {t('ackAll')}
            </Button>
          ) : null}
        </div>
      </div>
      {open ? (
        <div id={`thread-${th.id}`} className="border-t border-border px-3 py-2">
          {children.isPending ? (
            <p className="py-2 text-xs text-muted-foreground">{t('loading')}</p>
          ) : children.error ? (
            <MonError compact error={children.error} onRetry={() => void children.refetch()} />
          ) : (
            <ThreadChildren ids={children.data?.alert_ids ?? th.alert_ids} />
          )}
        </div>
      ) : null}
    </li>
  );
}

export function ThreadChildren({ ids }: { ids: string[] }) {
  const locale = useLocale();
  const names = useNames();
  const alerts = useQuery({
    queryKey: ['alerts', 'by-ids', ids],
    queryFn: () => listAll((cursor) => get('/alerts', { query: { cursor, limit: 200 } }), 5).then((rows) => rows.filter((a) => ids.includes(a.id ?? ''))),
  });
  if (alerts.isPending) return <ListSkeleton rows={2} header={false} />;
  return (
    <ul className="grid divide-y divide-border">
      {(alerts.data ?? []).map((a) => (
        <li key={a.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
          <AlertStatusBadge status={a.status} size="sm" />
          <Link href={`/alerts/${a.id}`} className="min-w-0 flex-1 truncate hover:underline">
            {localized(a.title, locale)}
          </Link>
          <span className="text-xs text-muted-foreground">
            {names.camera(a.camera_id)} · <Time value={a.created_at ?? null} mode="time" />
          </span>
        </li>
      ))}
    </ul>
  );
}
