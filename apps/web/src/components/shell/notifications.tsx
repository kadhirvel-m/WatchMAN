'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Cctv, CheckCheck, FileText, Receipt, Settings, TriangleAlert } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { InboxItem } from '@/lib/api/types';
import { cn, localized } from '@/lib/utils';
import { Time } from '@/components/common/time';
import { Button, IconButton } from '@/components/ds/button';
import { useHydrated } from '@/components/ds/client-only';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ds/popover';
import { SegmentedControl } from '@/components/ds/tabs';
import { EmptyState, ErrorState, SkeletonRows } from '@/components/ds/states';

const KIND: Record<string, { icon: typeof Bell; cls: string }> = {
  alert: { icon: TriangleAlert, cls: 'bg-sev-high-bg text-sev-high' },
  camera: { icon: Cctv, cls: 'bg-warning-bg text-warning' },
  digest: { icon: FileText, cls: 'bg-accent text-primary' },
  billing: { icon: Receipt, cls: 'bg-gold-muted text-gold' },
};

/** In-app safe link: only same-origin absolute paths are followed. */
function safePath(link: string | null | undefined): string | null {
  return link && link.startsWith('/') && !link.startsWith('//') ? link : null;
}

/** Bell + popover inbox (GET /me/notifications, POST /me/notifications/{id}/read). */
export function NotificationsBell() {
  const t = useTranslations('shell.inbox');
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const q = useQuery({ queryKey: ['inbox'], queryFn: () => api.myNotifications(), select: (p) => [...p.items].sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '')), refetchInterval: 60_000 });
  const hydrated = useHydrated();
  const unread = hydrated ? (q.data ?? []).filter((n) => !n.read_at) : [];
  const patchRead = (ids: string[]) =>
    qc.setQueryData<{ items: InboxItem[] }>(['inbox'], (prev) => (prev ? { items: prev.items.map((n) => (ids.includes(n.id ?? '') ? { ...n, read_at: n.read_at ?? new Date().toISOString() } : n)) } : prev));
  const read = useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((id) => api.readNotification(id))),
    onMutate: (ids) => patchRead(ids),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['inbox'] }),
  });
  const items = tab === 'unread' ? unread : (q.data ?? []);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton label={unread.length ? t('labelUnread', { count: unread.length }) : t('label')} tooltip={false} className="relative" data-testid="notifications-bell">
          <Bell aria-hidden />
          {unread.length ? (
            <span aria-hidden className="tabular absolute end-1 top-1 grid h-3.5 min-w-3.5 place-items-center rounded-full bg-sev-critical px-0.5 text-[9px] font-bold leading-none text-background ring-2 ring-surface">
              {unread.length > 9 ? '9+' : unread.length}
            </span>
          ) : null}
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[23rem] p-0" data-testid="notifications-popover">
        <div className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
          <h2 className="text-[13px] font-semibold">{t('title')}</h2>
          <SegmentedControl
            size="sm"
            label={t('filter')}
            value={tab}
            onValueChange={setTab}
            options={[
              { value: 'all', label: t('all') },
              { value: 'unread', label: unread.length ? `${t('unread')} ${unread.length}` : t('unread') },
            ]}
          />
        </div>
        <div className="scrollbar-thin max-h-[min(26rem,60dvh)] overflow-y-auto border-t border-border">
          {q.isPending ? (
            <SkeletonRows rows={3} className="p-3" />
          ) : q.error ? (
            <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />
          ) : items.length === 0 ? (
            <EmptyState compact icon={<BellOff />} title={tab === 'unread' ? t('emptyUnread') : t('empty')} description={t('emptyHint')} />
          ) : (
            <ul>
              {items.map((n) => {
                const k = KIND[n.kind ?? ''] ?? { icon: Bell, cls: 'bg-surface-3 text-muted-foreground' };
                const Icon = k.icon;
                const path = safePath(n.link);
                return (
                  <li key={n.id} className="border-b border-border-subtle last:border-b-0">
                    <button
                      type="button"
                      data-unread={!n.read_at}
                      onClick={() => {
                        if (!n.read_at && n.id) read.mutate([n.id]);
                        if (path) {
                          setOpen(false);
                          router.push(path);
                        }
                      }}
                      className="group flex w-full gap-3 px-3.5 py-2.5 text-start outline-none transition-colors hover:bg-surface-3/60 focus-visible:bg-surface-3/60"
                    >
                      <span aria-hidden className={cn('mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg [&_svg]:size-3.5', k.cls)}>
                        <Icon />
                      </span>
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className={cn('line-clamp-2 text-[13px] leading-5', n.read_at ? 'text-muted-foreground' : 'font-medium text-foreground')}>{localized(n.title, locale)}</span>
                        <span className="line-clamp-2 text-xs text-muted-foreground">{localized(n.body, locale)}</span>
                        <Time value={n.created_at ?? null} mode="relative" className="text-2xs text-faint" />
                      </span>
                      {!n.read_at ? (
                        <span className="mt-2 size-2 shrink-0 rounded-full bg-primary">
                          <span className="sr-only">{t('unread')}</span>
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border bg-surface px-2.5 py-2">
          <Button variant="ghost" size="sm" disabled={!unread.length} onClick={() => read.mutate(unread.map((n) => n.id ?? '').filter(Boolean))}>
            <CheckCheck aria-hidden />
            {t('markAllRead')}
          </Button>
          <div className="flex items-center gap-0.5">
            <IconButton
              label={t('settings')}
              size="sm"
              onClick={() => {
                setOpen(false);
                router.push('/notifications');
              }}
            >
              <Settings aria-hidden />
            </IconButton>
            <Button
              variant="ghost"
              size="sm"
              data-testid="inbox-view-all"
              onClick={() => {
                setOpen(false);
                router.push('/inbox');
              }}
            >
              {t('viewAll')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
