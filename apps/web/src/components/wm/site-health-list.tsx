'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ChevronRight, MapPin } from 'lucide-react';
import { cn } from '@/lib/utils';
import { StatusDot, type StatusTone } from '@/components/ds/badge';
import { SegmentBar } from '@/components/ds/progress';

export interface SiteHealth {
  id: string;
  name: string;
  city?: string;
  online: number;
  degraded: number;
  offline: number;
  tampered: number;
  openAlerts: number;
  worstSeverity?: string | null;
}

/** Sites with camera availability (segment bar + counts), state and open alerts. */
export function SiteHealthList({ sites, hrefFor, className }: { sites: readonly SiteHealth[]; hrefFor?: (id: string) => string; className?: string }) {
  const t = useTranslations('wm.site');
  return (
    <ul className={cn('grid', className)}>
      {sites.map((s) => {
        const total = s.online + s.degraded + s.offline + s.tampered;
        const bad = s.offline + s.tampered;
        const tone: StatusTone = total === 0 ? 'idle' : bad === total ? 'offline' : bad > 0 || s.degraded > 0 ? 'degraded' : 'online';
        const body = (
          <>
            <div className="flex min-w-0 items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <StatusDot tone={tone} />
                <p className="truncate text-[13px] font-medium">{s.name}</p>
              </div>
              <p className="tabular shrink-0 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{s.online + s.degraded}</span>/{total} {t('online')}
              </p>
            </div>
            <SegmentBar
              className="mt-2"
              segments={[
                { key: 'online', value: s.online, className: 'bg-success' },
                { key: 'degraded', value: s.degraded, className: 'bg-warning' },
                { key: 'tampered', value: s.tampered, className: 'bg-sev-high' },
                { key: 'offline', value: s.offline, className: 'bg-destructive' },
              ]}
            />
            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs text-faint">
              <span className="flex min-w-0 items-center gap-1 truncate">
                {s.city ? (
                  <>
                    <MapPin className="size-3 shrink-0" aria-hidden />
                    {s.city}
                  </>
                ) : null}
              </span>
              <span className="flex items-center gap-2">
                {bad > 0 ? <span className="text-destructive">{t('down', { count: bad })}</span> : s.degraded > 0 ? <span className="text-warning">{t('degraded', { count: s.degraded })}</span> : <span>{t('allOnline')}</span>}
                {s.openAlerts > 0 ? <span className="text-foreground">· {t('openAlerts', { count: s.openAlerts })}</span> : null}
              </span>
            </div>
          </>
        );
        return (
          <li key={s.id} className="border-b border-border-subtle last:border-b-0">
            {hrefFor ? (
              <Link href={hrefFor(s.id)} className="group/site relative block rounded-md px-4 py-3 outline-none transition-colors hover:bg-surface-2/60 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring">
                {body}
                <ChevronRight className="absolute end-1 top-3.5 size-3.5 text-faint opacity-0 transition-opacity group-hover/site:opacity-100 rtl:rotate-180" aria-hidden />
              </Link>
            ) : (
              <div className="px-4 py-3">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
