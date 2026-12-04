'use client';
import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { Eye, Link2Off, Lock, Package, Play, RotateCcw, TimerOff, Truck } from 'lucide-react';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Skeleton } from '@/components/ds/states';
import { SimScene } from '@/components/wm/sim-scene';
import { KeyValue } from '@/features/auth-shared-kit/widgets';
import { PublicError, getProof } from './public-api';

/** /proof/[token] — what the consignee sees: loading stills, sealed-door clip, expiry; only this shipment. */
export function ProofView({ token }: { token: string }) {
  const t = useTranslations('shipmentProof');
  const f = useFormatter();
  const locale = useLocale() === 'ta' ? 'ta' : 'en';
  const [playing, setPlaying] = useState(false);
  const q = useQuery({ queryKey: ['public-proof', token], queryFn: () => getProof(token), retry: false, staleTime: Infinity, refetchOnWindowFocus: false });
  const dt = (iso: string) => f.dateTime(new Date(iso), { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  if (q.isPending) {
    return (
      <div className="grid gap-4" aria-busy="true" aria-label={t('loading')}>
        <Skeleton className="h-24 rounded-xl" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="aspect-video rounded-lg" />
          ))}
        </div>
      </div>
    );
  }
  if (q.isError) {
    const code = q.error instanceof PublicError ? (q.error.status === 501 ? 'unavailable' : q.error.code) : 'error';
    const kind = code === 'expired' || code === 'not_found' || code === 'unavailable' ? code : 'error';
    const Icon = kind === 'expired' ? TimerOff : kind === 'not_found' ? Link2Off : RotateCcw;
    return (
      <div className="mx-auto grid max-w-md justify-items-center gap-3 py-10 text-center" data-testid={`proof-${kind}`} role="status">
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
  const p = q.data;
  return (
    <div className="grid gap-5" data-testid="proof">
      <header className="grid gap-3 rounded-2xl border border-border bg-surface p-5 shadow-card">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="success" size="sm">
            {t('sealed')}
          </Badge>
          <span className="text-2xs text-faint">{p.organisation}</span>
        </div>
        <h1 className="text-lg font-semibold tracking-tight sm:text-xl">{t('title', { ref: p.shipment_ref })}</h1>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <KeyValue label={t('consignee')}>{p.consignee}</KeyValue>
          <KeyValue label={t('vehicle')}>
            <span className="font-mono">{p.vehicle}</span>
          </KeyValue>
          <KeyValue label={t('packages')}>{p.packages}</KeyValue>
          <KeyValue label={t('seal')}>
            <span className="font-mono">{p.seal_no}</span>
          </KeyValue>
          <KeyValue label={t('from')}>
            {p.site} · {p.dock}
          </KeyValue>
          <KeyValue label={t('loaded')}>{dt(p.loaded_at)}</KeyValue>
          <KeyValue label={t('sealedAt')}>{dt(p.sealed_at)}</KeyValue>
        </dl>
      </header>

      <section aria-labelledby="stills-h">
        <h2 id="stills-h" className="mb-2 flex items-center gap-2 text-[13px] font-semibold">
          <Package className="size-4 text-faint" aria-hidden />
          {t('stills')}
        </h2>
        <ol className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="proof-stills">
          {p.stills.map((s, i) => (
            <li key={s.at} className="overflow-hidden rounded-lg border border-border bg-surface">
              <div className="relative bg-black">
                <SimScene kind={s.kind} seed={`${p.token}-${i}`} time={i * 7 + 3} className="aspect-video w-full" />
                <span className="tabular absolute start-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">{dt(s.at)}</span>
              </div>
              <p className="px-2 py-1.5 text-xs font-medium" lang={locale}>
                {s.label[locale]}
              </p>
            </li>
          ))}
        </ol>
      </section>

      {p.clip ? (
        <section aria-labelledby="clip-h" className="grid gap-2">
          <h2 id="clip-h" className="flex items-center gap-2 text-[13px] font-semibold">
            <Truck className="size-4 text-faint" aria-hidden />
            {t('clip', { min: Math.round(p.clip.duration_s / 60) })}
          </h2>
          <div className="relative w-full max-w-3xl overflow-hidden rounded-xl border border-border bg-black" onContextMenu={(e) => e.preventDefault()}>
            <SimScene kind="dock" seed={p.token} time={playing ? undefined : 0} dim={!playing} className="aspect-video w-full" />
            {!playing ? (
              <button type="button" onClick={() => setPlaying(true)} className="absolute inset-0 grid place-items-center text-white outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={t('play')}>
                <span className="grid size-14 place-items-center rounded-full bg-black/60 backdrop-blur">
                  <Play className="size-6" aria-hidden />
                </span>
              </button>
            ) : null}
          </div>
          <p className="break-all font-mono text-2xs text-faint">SHA-256 {p.clip.sha256}</p>
        </section>
      ) : null}

      <footer className="grid gap-2 rounded-xl border border-border bg-surface p-4 text-xs leading-5 text-muted-foreground sm:grid-cols-3" data-testid="proof-footer">
        <p className="flex items-start gap-2">
          <Lock className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
          {t('onlyThis')}
        </p>
        <p className="flex items-start gap-2">
          <Eye className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
          {t('opens', { count: p.opens })}
        </p>
        <p className="flex items-start gap-2">
          <TimerOff className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
          {t('expires', { date: f.dateTime(new Date(p.expires_at), { day: 'numeric', month: 'long' }) })}
        </p>
      </footer>
    </div>
  );
}
