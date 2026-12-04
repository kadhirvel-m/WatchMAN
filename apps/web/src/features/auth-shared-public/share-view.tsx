'use client';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Clock, EyeOff, Link2Off, Radio, RotateCcw, ShieldCheck, TimerOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Skeleton } from '@/components/ds/states';
import { SimScene } from '@/components/wm/sim-scene';
import { clock, useCountdown } from '@/features/auth-shared-kit/utils';
import { FormAlert } from '@/features/auth-shared-kit/widgets';
import { PublicError, startLiveShare } from './public-api';

/** /share/[token] — time-limited live view for a third party: countdown, no download, viewer IP logged. */
export function ShareView({ token }: { token: string }) {
  const t = useTranslations('liveShareViewer');
  const q = useQuery({ queryKey: ['public-share', token], queryFn: () => startLiveShare(token), retry: false, staleTime: Infinity, refetchOnWindowFocus: false });
  const until = q.data ? Date.parse(q.data.expires_at) : null;
  const left = useCountdown(until);
  const ended = Boolean(q.data) && left === 0;

  if (q.isPending) {
    return (
      <div className="grid gap-4" aria-busy="true" aria-label={t('loading')}>
        <Skeleton className="h-10 w-2/3 rounded-lg" />
        <div className="grid gap-3 md:grid-cols-2">
          <Skeleton className="aspect-video rounded-xl" />
          <Skeleton className="aspect-video rounded-xl" />
        </div>
      </div>
    );
  }
  if (q.isError || ended) {
    const code = ended ? 'expired' : q.error instanceof PublicError ? (q.error.status === 501 ? 'unavailable' : q.error.code) : 'error';
    const kind = code === 'expired' || code === 'revoked' || code === 'not_found' || code === 'unavailable' ? code : 'error';
    const Icon = kind === 'expired' ? TimerOff : kind === 'error' ? RotateCcw : Link2Off;
    return (
      <div className="mx-auto grid max-w-md justify-items-center gap-3 py-10 text-center" data-testid={`share-${kind}`} role="status">
        <span className="grid size-14 place-items-center rounded-2xl bg-surface-2 text-faint">
          <Icon className="size-7" aria-hidden />
        </span>
        <h1 className="text-lg font-semibold">{t(`state.${kind}.title`)}</h1>
        <p className="text-[13px] leading-5 text-muted-foreground">{t(`state.${kind}.body`)}</p>
        {kind === 'error' ? (
          <Button variant="secondary" onClick={() => void q.refetch()}>
            {t('retry')}
          </Button>
        ) : null}
      </div>
    );
  }
  const s = q.data;
  const urgent = left <= 120;
  return (
    <div className="grid gap-5" data-testid="share" onContextMenu={(e) => e.preventDefault()}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <p className="inline-flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wide text-destructive">
            <Radio className="size-3.5 animate-pulse motion-reduce:animate-none" aria-hidden />
            {s.snapshot_only ? t('snapshotMode') : t('live')}
          </p>
          <h1 className="text-lg font-semibold tracking-tight sm:text-xl">{s.site}</h1>
          <p className="text-xs text-muted-foreground">{t('sharedBy', { name: s.shared_by, reason: s.reason })}</p>
        </div>
        <div className={cn('flex items-center gap-2 rounded-xl border px-3 py-2', urgent ? 'border-warning/40 bg-warning-bg text-warning' : 'border-border bg-surface')} data-testid="share-countdown">
          <Clock className="size-4" aria-hidden />
          <span className="text-xs">{t('endsIn')}</span>
          <span className="tabular font-mono text-[15px] font-semibold" aria-live={urgent ? 'polite' : 'off'}>
            {clock(left)}
          </span>
        </div>
      </div>
      <ul className="grid gap-3 md:grid-cols-2">
        {s.camera.map((c) => (
          <li key={c.name} className="relative overflow-hidden rounded-xl border border-border bg-black select-none">
            <SimScene kind={c.kind} seed={c.name} className="aspect-video w-full" time={s.snapshot_only ? 12 : undefined} />
            <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent px-3 py-2 text-white">
              <span className="text-xs font-medium">{c.name}</span>
              {s.snapshot_only ? (
                <Badge tone="outline" size="sm" className="border-white/30 text-white">
                  {t('snapshot')}
                </Badge>
              ) : (
                <Badge tone="danger" size="sm">
                  {t('liveBadge')}
                </Badge>
              )}
            </div>
            <span aria-hidden className="pointer-events-none absolute bottom-2 end-3 text-[10px] font-medium text-white/50">
              {s.organisation} · {t('watermark')}
            </span>
          </li>
        ))}
      </ul>
      {s.snapshot_only ? <FormAlert tone="info">{t('snapshotNote')}</FormAlert> : null}
      <div className="grid gap-2 rounded-xl border border-border bg-surface p-4 text-xs leading-5 text-muted-foreground sm:grid-cols-2" data-testid="share-notice">
        <p className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
          {t('ipLogged', { ip: s.viewer_ip })}
        </p>
        <p className="flex items-start gap-2">
          <EyeOff className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
          {t('noDownload')}
        </p>
      </div>
    </div>
  );
}
