'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Ban, ClipboardCheck, ClipboardList, Gauge, Target, Video } from 'lucide-react';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { useErrorMessage } from '@/components/ds/states';
import { cn } from '@/lib/utils';
import { measureDownloadMbps, measureJitterMs, measureUploadMbps } from './queries';
import { uploadSufficient } from './model';

export interface SpeedResult { down: number; up: number; jitter: number; at: string }

/** BL-21: bandwidth test (download, upload, jitter) against the gateway, judged against 0.6 Mbps per analysed camera. */
export function SpeedTest({ cameras, onResult, initial }: { cameras: number; onResult?: (r: SpeedResult) => void; initial?: Partial<SpeedResult> }) {
  const t = useTranslations('survey');
  const errMsg = useErrorMessage();
  const [phase, setPhase] = useState<'idle' | 'down' | 'up' | 'jitter'>('idle');
  const [r, setR] = useState<Partial<SpeedResult>>(initial ?? {});
  const m = useMutation({
    mutationFn: async () => {
      setPhase('down');
      const down = await measureDownloadMbps();
      setR((x) => ({ ...x, down }));
      setPhase('up');
      const up = await measureUploadMbps();
      setR((x) => ({ ...x, up }));
      setPhase('jitter');
      const jitter = await measureJitterMs();
      const res = { down, up, jitter, at: new Date().toISOString() };
      setR(res);
      return res;
    },
    onSuccess: (res) => onResult?.(res),
    onSettled: () => setPhase('idle'),
  });
  const need = Math.round(cameras * 0.6 * 10) / 10;
  const ok = r.up !== undefined && uploadSufficient(r.up, cameras);
  return (
    <Card data-testid="speed-test-card">
      <CardHeader title={t('speed.title')} description={t('speed.hint', { need, cameras })} icon={<Gauge />} actions={<Button size="sm" variant="secondary" loading={m.isPending} onClick={() => m.mutate()} data-testid="speed-test">{r.up !== undefined ? t('speed.rerun') : t('speed.run')}</Button>} />
      <CardContent className="grid gap-3">
        <dl className="grid grid-cols-3 gap-2 text-center">
          {(['down', 'up', 'jitter'] as const).map((k) => (
            <div key={k} className={cn('rounded-lg bg-surface-2 px-2 py-2.5', phase === k && 'animate-pulse ring-1 ring-primary')}>
              <dt className="text-2xs text-faint">{t(`speed.${k}`)}</dt>
              <dd className="tabular text-lg font-semibold">{r[k] !== undefined ? r[k] : '—'}<span className="text-2xs font-normal text-faint"> {k === 'jitter' ? 'ms' : 'Mbps'}</span></dd>
            </div>
          ))}
        </dl>
        <p aria-live="polite" className="sr-only">{phase !== 'idle' ? t(`speed.phase.${phase}`) : ''}</p>
        {m.error ? <p role="alert" className="text-xs text-destructive">{errMsg(m.error)}</p> : null}
        {r.up !== undefined && cameras > 0 ? (
          <p role="status" data-testid="bandwidth-verdict" className={cn('rounded-md px-3 py-2 text-[13px]', ok ? 'bg-success-bg text-success' : 'bg-warning-bg text-warning')}>
            {ok ? t('speed.ok', { need }) : t('speed.low', { need, max: Math.max(0, Math.floor((r.up ?? 0) / 0.6)) })}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Step links of a job (survey → checklist → commissioning → placement). */
export function JobSteps({ jobId, current, disabled }: { jobId: string; current?: 'survey' | 'checklist' | 'commissioning' | 'placement'; disabled?: boolean }) {
  const t = useTranslations('survey');
  const steps = [
    { id: 'survey', href: `/tech/surveys/${jobId}`, icon: ClipboardList },
    { id: 'checklist', href: `/tech/jobs/${jobId}/checklist`, icon: ClipboardCheck },
    { id: 'commissioning', href: `/tech/jobs/${jobId}/commissioning`, icon: Video },
    { id: 'placement', href: `/tech/jobs/${jobId}/placement`, icon: Target },
  ] as const;
  return (
    <nav aria-label={t('steps.label')} className="scrollbar-none -mx-4 mb-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ol className="flex min-w-max gap-1.5">
        {steps.map((s) => {
          const I = disabled ? Ban : s.icon;
          return (
            <li key={s.id}>
              <Link href={s.href} aria-current={current === s.id ? 'page' : undefined} aria-disabled={disabled || undefined} className={cn('inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium outline-none focus-visible:outline-2 focus-visible:outline-ring', current === s.id ? 'border-primary bg-accent text-primary' : 'border-border bg-surface text-muted-foreground hover:text-foreground', disabled && 'pointer-events-none opacity-50')}>
                <I className="size-3.5" aria-hidden /> {t(`steps.${s.id}`)}
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
