/**
 * Stand-in for a UI v2 screen that has not been built yet (docs/ui-rebuild/SCREENS.md, status
 * `placeholder`). It enforces the screen's registry permission exactly like the finished page will, so
 * route guards, nav and deep links can be tested now. The owning builder replaces the page's body with
 * the real view and keeps the `requirePermission` call.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Construction } from 'lucide-react';
import { requirePermission, requireSession } from '@/lib/auth/session';
import { homeFor } from '@/lib/nav';
import { screenByKey, type ScreenArea } from '@/lib/screens';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { buttonVariants } from '@/components/ds/button';

/** `generateMetadata` for a registry screen: the page title is `screens.<key>`. */
export async function screenMetadata(screen: string): Promise<Metadata> {
  const t = await getTranslations('screens');
  return { title: t(screen) };
}

export async function ScreenPlaceholder({ area, screen }: { area: ScreenArea; screen: string }) {
  const def = screenByKey(screen);
  if (!def || def.area !== area) notFound();
  let home = '/login';
  if (def.shell === 'app') {
    const { me } = def.perm ? await requirePermission(def.perm) : await requireSession();
    home = homeFor(me.permissions);
  }
  const [ts, tp] = await Promise.all([getTranslations('screens'), getTranslations('placeholder')]);
  const title = ts(screen);
  return (
    <div className="grid gap-6" data-testid="screen-placeholder" data-screen={screen} data-area={area}>
      <PageHeader title={title} meta={<span className="text-xs text-muted-foreground">{tp('owner', { area: tp(`areas.${area}`) })}</span>} />
      <div className="rounded-xl border border-border bg-surface">
        <EmptyState
          icon={<Construction />}
          title={tp('title')}
          description={[tp('description', { screen: title }), def.bl?.length ? tp('backlog', { ids: def.bl.join(', ') }) : ''].filter(Boolean).join(' ')}
          action={
            <Link href={home} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              {tp('home')}
            </Link>
          }
        />
      </div>
    </div>
  );
}
