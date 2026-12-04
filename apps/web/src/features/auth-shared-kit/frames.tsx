import type { ReactNode } from 'react';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { FlaskConical, LifeBuoy, ShieldCheck } from 'lucide-react';
import { LocaleToggle } from '@/components/common/locale-toggle';
import { BrandMark, Wordmark } from '@/components/shell/brand';
import { ThemeToggle } from '@/components/ds/theme';
import { isMockMode } from '@/lib/env';
import { cn } from '@/lib/utils';
import { BrandPanel } from './brand-panel';
import { SUPPORT } from './support';


/** Split sign-in layout: brand panel (lg+) and the form column with language/theme controls. */
export async function AuthFrame({ children, wide, mockHint = true }: { children: ReactNode; wide?: boolean; mockHint?: boolean }) {
  const t = await getTranslations('signIn.frame');
  return (
    <div className="grid min-h-dvh bg-background lg:grid-cols-[minmax(0,1.1fr)_minmax(28rem,36rem)]">
      <BrandPanel />
      <div className="relative flex min-w-0 flex-col px-4 py-5 sm:px-8">
        <header className="flex items-center justify-between gap-2">
          <Link href="/login" className="flex items-center gap-2 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-ring lg:invisible" aria-label="WatchMAN">
            <BrandMark className="size-7" />
            <Wordmark />
          </Link>
          <div className="flex items-center gap-1">
            <LocaleToggle />
            <ThemeToggle />
          </div>
        </header>
        <main id="main" className={cn('mx-auto flex w-full min-w-0 flex-1 flex-col justify-center py-8', wide ? 'max-w-lg' : 'max-w-sm')}>
          {children}
        </main>
        <footer className="grid gap-3 text-center text-xs text-faint">
          {isMockMode && mockHint ? (
            <p className="mx-auto flex max-w-sm items-start gap-1.5 rounded-lg border border-gold/25 bg-gold-muted px-3 py-2 text-start text-gold">
              <FlaskConical className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>{t('mockHint')}</span>
            </p>
          ) : null}
          <nav aria-label={t('footerNav')} className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            <a href={`mailto:${SUPPORT.email}`} className="inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              <LifeBuoy className="size-3.5" aria-hidden />
              {t('support')}
            </a>
            <Link href="/verify" className="inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              <ShieldCheck className="size-3.5" aria-hidden />
              {t('verifyEvidence')}
            </Link>
            <span>{t('copyright')}</span>
          </nav>
        </footer>
      </div>
    </div>
  );
}

/** Slim chrome for public no-login pages (verification, share links, privacy intake). */
export async function PublicFrame({ children, width = 'md', actions }: { children: ReactNode; width?: 'md' | 'lg' | 'xl'; actions?: ReactNode }) {
  const t = await getTranslations('signIn.frame');
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="sticky top-0 z-30 border-b border-border bg-surface/85 backdrop-blur">
        <div className={cn('mx-auto flex h-14 items-center justify-between gap-3 px-4 sm:px-6', width === 'xl' ? 'max-w-7xl' : width === 'lg' ? 'max-w-5xl' : 'max-w-3xl')}>
          <span className="flex items-center gap-2">
            <BrandMark className="size-7" />
            <Wordmark />
          </span>
          <div className="flex items-center gap-1">
            {actions}
            <LocaleToggle />
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main id="main" className={cn('mx-auto w-full flex-1 px-4 py-6 sm:px-6 sm:py-10', width === 'xl' ? 'max-w-7xl' : width === 'lg' ? 'max-w-5xl' : 'max-w-3xl')}>
        {children}
      </main>
      <footer className="border-t border-border py-4 text-center text-xs text-faint">
        <p className="px-4">{t('publicFooter')}</p>
      </footer>
    </div>
  );
}

