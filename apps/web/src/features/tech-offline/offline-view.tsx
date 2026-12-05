'use client';
import Link from 'next/link';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { CheckCircle2, CloudOff, CloudUpload, Database, FileImage, FilePen, RefreshCw, Trash2, Wifi, WifiOff } from 'lucide-react';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Stat } from '@/components/ds/stat';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useOnline } from '@/features/dealer-shared/queries';
import { subscribeStored, useStoredRaw } from '@/features/dealer-shared/storage';
import { QUEUE_KEY, flushQueue, removeItem, resolveConflict, useQueue, type QueueItem } from '@/features/tech-shared/queue';

const STATUS_TONE = { pending: 'info', failed: 'danger', conflict: 'warning' } as const;

/** Bytes the offline data of this app uses in localStorage (queue, cached jobs, photo previews). */
export function localBytes(storage: Pick<Storage, 'length' | 'key' | 'getItem'>): number {
  let n = 0;
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k?.startsWith('wm.tech.')) n += (k.length + (storage.getItem(k)?.length ?? 0)) * 2;
  }
  return n;
}

function cachedAtOf(raw: string | null): string | null {
  try { return raw ? (JSON.parse(raw) as { at?: string }).at ?? null : null; } catch { return null; }
}

export function OfflineQueue() {
  const t = useTranslations('offlineQueue');
  const f = useFormatter();
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const online = useOnline();
  const items = useQueue();
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);
  const local = useSyncExternalStore(subscribeStored, () => { try { return localBytes(localStorage); } catch { return 0; } }, () => 0);
  const cachedAt = cachedAtOf(useStoredRaw('wm.tech.jobs'));
  const [lastSync, setLastSync] = useState<string | null>(null);

  useEffect(() => {
    void navigator.storage?.estimate?.().then((e) => setEstimate({ usage: e.usage ?? 0, quota: e.quota ?? 0 })).catch(() => undefined);
  }, [items]);

  const after = (r: { sent: number; conflicts: number; failed: number }) => {
    setLastSync(new Date().toISOString());
    void qc.invalidateQueries({ queryKey: ['tech'] });
    if (r.sent) toast.success(t('synced', { count: r.sent }));
    if (r.conflicts) toast.warning(t('conflicts', { count: r.conflicts }));
    if (r.failed) toast.error(t('failedCount', { count: r.failed }));
    if (!r.sent && !r.conflicts && !r.failed) toast.message(t('nothing'));
  };
  const sync = useMutation({ mutationFn: (onlyId?: string) => flushQueue(onlyId), onSuccess: after, onError: (e) => toast.error(errMsg(e)) });
  const resolve = useMutation({
    mutationFn: (v: { id: string; keep: 'mine' | 'server' }) => resolveConflict(v.id, v.keep),
    onSuccess: (_r, v) => { toast.success(v.keep === 'mine' ? t('keptMine') : t('keptServer')); void qc.invalidateQueries({ queryKey: ['tech'] }); },
    onError: (e) => toast.error(errMsg(e)),
  });

  const pending = items.filter((i) => i.status === 'pending').length;
  const failed = items.filter((i) => i.status === 'failed').length;
  const conflicts = items.filter((i) => i.status === 'conflict').length;
  const bytes = (n: number) => f.number(n / 1024 / 1024, { maximumFractionDigits: 1 }) + ' MB';

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        meta={<Badge tone={online ? 'success' : 'neutral'} data-testid="net-status">{online ? <Wifi className="size-3" aria-hidden /> : <WifiOff className="size-3" aria-hidden />} {online ? t('online') : t('offline')}</Badge>}
        actions={<Button size="sm" loading={sync.isPending && !sync.variables} disabled={!online || items.length === conflicts} onClick={() => sync.mutate(undefined)} data-testid="sync-now"><CloudUpload aria-hidden /> {t('syncNow')}</Button>}
      />
      {!online ? <p role="status" className="mb-4 flex items-center gap-2 rounded-lg border border-border-strong bg-surface-3 px-3 py-2 text-[13px]"><CloudOff className="size-4" aria-hidden /> {t('offlineNote')}</p> : null}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat className="overflow-hidden" label={t('kpi.pending')} value={pending} />
        <Stat className="overflow-hidden" label={t('kpi.failed')} value={failed} />
        <Stat className="overflow-hidden" label={t('kpi.conflicts')} value={conflicts} />
        <Stat className="overflow-hidden" label={t('kpi.lastSync')} value={lastSync ? <Time value={lastSync} mode="time" /> : '—'} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title={t('queue')} description={t('queueHint')} />
          <CardContent>
            {items.length === 0 ? (
              <EmptyState icon={<CheckCircle2 />} title={t('empty')} description={t('emptyHint')} />
            ) : (
              <ul className="grid divide-y divide-border" data-testid="queue-list">
                {items.map((i) => <QueueRow key={i.id} item={i} online={online} busy={sync.isPending || resolve.isPending} onRetry={() => sync.mutate(i.id)} onResolve={(keep) => resolve.mutate({ id: i.id, keep })} />)}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card className="self-start">
          <CardHeader title={t('storage.title')} icon={<Database />} />
          <CardContent className="grid gap-3 text-[13px]">
            {estimate && estimate.quota > 0 ? (
              <>
                <Progress value={estimate.usage} max={estimate.quota} label={t('storage.device')} tone={estimate.usage / estimate.quota > 0.9 ? 'danger' : 'brand'} />
                <p className="text-xs text-muted-foreground">{t('storage.used', { used: bytes(estimate.usage), quota: bytes(estimate.quota) })}</p>
              </>
            ) : <p className="text-xs text-muted-foreground">{t('storage.unknown')}</p>}
            <p className="text-xs text-muted-foreground" data-testid="local-bytes">{t('storage.app', { size: bytes(local) })}</p>
            <p className="text-xs text-muted-foreground">{cachedAt ? <>{t('storage.jobsCached')} <Time value={cachedAt} mode="relative" /></> : t('storage.noCache')}</p>
            <p className="text-2xs text-faint">{t('storage.key', { key: QUEUE_KEY })}</p>
          </CardContent>
        </Card>
      </div>
    </>
  );
}

function QueueRow({ item, online, busy, onRetry, onResolve }: { item: QueueItem; online: boolean; busy: boolean; onRetry: () => void; onResolve: (keep: 'mine' | 'server') => void }) {
  const t = useTranslations('offlineQueue');
  const Icon = item.kind === 'photo' ? FileImage : FilePen;
  return (
    <li data-testid="queue-item" data-status={item.status} className="grid gap-2 py-3">
      <div className="flex items-start gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-muted-foreground"><Icon className="size-4" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium break-words">{item.label}</p>
          <p className="text-xs text-muted-foreground">
            <Link href={`/tech/jobs/${item.jobId}`} className="underline-offset-2 hover:underline">{t('job')}</Link> · {t(`kinds.${item.kind}`)} · <Time value={item.createdAt} mode="relative" />{item.attempts ? ` · ${t('attempts', { count: item.attempts })}` : ''}
          </p>
          {item.error && item.status !== 'pending' ? <p className="mt-1 text-xs text-destructive break-words">{item.error}</p> : null}
        </div>
        <Badge size="sm" tone={STATUS_TONE[item.status]}>{t(`status.${item.status}`)}</Badge>
      </div>
      <div className="ms-11 flex flex-wrap gap-2">
        {item.status === 'conflict' ? (
          <>
            <p className="w-full text-xs text-warning">{t('conflictHint')}{item.server?.updated_at ? <> <Time value={item.server.updated_at} mode="relative" /></> : null}</p>
            <Button size="xs" disabled={!online || busy} onClick={() => onResolve('mine')} data-testid="keep-mine">{t('keepMine')}</Button>
            <Button size="xs" variant="secondary" disabled={busy} onClick={() => onResolve('server')} data-testid="keep-server">{t('keepServer')}</Button>
          </>
        ) : (
          <Button size="xs" variant="secondary" disabled={!online || busy} onClick={onRetry} data-testid="queue-retry"><RefreshCw aria-hidden /> {t('retry')}</Button>
        )}
        <ConfirmDialog
          trigger={<Button size="xs" variant="ghost" disabled={busy}><Trash2 aria-hidden /> {t('discard')}</Button>}
          title={t('discardTitle')}
          description={t('discardBody', { label: item.label })}
          confirmLabel={t('discard')}
          destructive
          onConfirm={() => removeItem(item.id)}
        />
      </div>
    </li>
  );
}
