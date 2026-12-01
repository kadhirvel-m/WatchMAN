import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { BellRing, Eye, ShieldCheck, Video } from 'lucide-react';
import { LocaleToggle } from '@/components/common/locale-toggle';
import { isMockMode } from '@/lib/env';

export default async function AuthLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('auth');
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1fr_minmax(26rem,32rem)]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[#0c1114] p-10 text-[#e7ecef] lg:flex" aria-hidden>
        <div className="flex items-center gap-2 text-lg font-semibold">
          <span className="grid size-9 place-items-center rounded-lg bg-[#2dd4bf] text-[#04201d]">
            <Eye className="size-5" />
          </span>
          Watch<span className="text-[#2dd4bf]">MAN</span>
        </div>
        <div className="max-w-lg">
          <p className="text-3xl font-semibold leading-tight">{t('heroTitle')}</p>
          <ul className="mt-8 grid gap-4 text-sm text-[#9aa8b2]">
            <li className="flex gap-3"><Video className="size-5 shrink-0 text-[#2dd4bf]" />{t('heroPoint1')}</li>
            <li className="flex gap-3"><BellRing className="size-5 shrink-0 text-[#2dd4bf]" />{t('heroPoint2')}</li>
            <li className="flex gap-3"><ShieldCheck className="size-5 shrink-0 text-[#2dd4bf]" />{t('heroPoint3')}</li>
          </ul>
        </div>
        <p className="text-xs text-[#9aa8b2]">{t('heroFooter')}</p>
      </section>
      <main className="flex flex-col px-4 py-6 sm:px-8">
        <div className="flex items-center justify-between">
          <span className="font-semibold lg:invisible">
            Watch<span className="text-primary">MAN</span>
          </span>
          <LocaleToggle />
        </div>
        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-8">{children}</div>
        {isMockMode ? <p className="text-center text-xs text-warning">{t('mockHint')}</p> : null}
      </main>
    </div>
  );
}
