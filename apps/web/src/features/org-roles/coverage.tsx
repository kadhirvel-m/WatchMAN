'use client';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/** "How much of this permission group does the role have" — full / partial / none, with an accessible label. */
export function CoverageCell({ have, total }: { have: number; total: number }) {
  const t = useTranslations('roles.coverage');
  const state = have === 0 ? 'none' : have >= total ? 'full' : 'partial';
  const label = t(state, { have, total });
  return (
    <span className="inline-flex items-center gap-1.5" title={label}>
      <span
        aria-hidden
        className={cn(
          'relative inline-block size-3.5 overflow-hidden rounded-full border',
          state === 'full' && 'border-primary bg-primary',
          state === 'partial' && 'border-primary',
          state === 'none' && 'border-border-strong',
        )}
      >
        {state === 'partial' ? <span className="absolute inset-y-0 start-0 bg-primary" style={{ width: `${Math.round((have / total) * 100)}%` }} /> : null}
      </span>
      <span className="sr-only">{label}</span>
      <span aria-hidden className="tabular text-2xs text-faint">{state === 'none' ? '—' : `${have}/${total}`}</span>
    </span>
  );
}
