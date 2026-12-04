'use client';
/**
 * /assistant/history — every assistant conversation (web, WhatsApp, mobile) in one table. The whole-business scope
 * needs assistant:audit and is audited; other users' threads open read-only. Redacted messages show as removed.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Bot, MessageCircle, Smartphone, User } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { Conversation } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { SheetContent, Sheet, SheetBody } from '@/components/ds/sheet';
import { SkeletonRows } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { useFmt } from '@/features/monitor-shared/format';
import { BackLink, MonError } from '@/features/monitor-shared/ui';
import { cn } from '@/lib/utils';

const CHANNELS = ['web', 'whatsapp', 'mobile', 'mcp'] as const;

export function AssistantHistory() {
  const t = useTranslations('monAssistant.history');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const { can } = useMe();
  const [scope, setScope] = useState<'mine' | 'tenant'>('mine');
  const [open, setOpen] = useState<Conversation | null>(null);
  const q = useQuery({ queryKey: ['assistant', 'conversations', scope], queryFn: () => api.conversations(scope === 'tenant' ? { scope: 'tenant' } : {}), select: (p) => p.items });
  const rows = q.data ?? [];
  const h = useMemo(() => gridColumnHelper<Conversation>(), []);
  const columns = useMemo(
    () => [
      h.accessor((r) => r.last_message_at ?? r.started_at ?? '', { id: 'when', sortFn: 'datetime', cell: (c) => <span className="tabular-nums">{fmt.dateTime(c.getValue() as string)}</span> }),
      h.accessor('channel', {
        id: 'channel',
        filterFn: 'inSet',
        cell: (c) => (
          <span className="inline-flex items-center gap-1.5">
            {c.getValue() === 'whatsapp' ? <MessageCircle className="size-3.5 text-success" aria-hidden /> : c.getValue() === 'mobile' ? <Smartphone className="size-3.5" aria-hidden /> : <Bot className="size-3.5" aria-hidden />}
            {t(`channel.${c.getValue()}`)}
          </span>
        ),
      }),
      h.accessor((r) => r.summary ?? '', { id: 'summary', cell: (c) => <span className="line-clamp-1">{(c.getValue() as string) || <span className="text-faint">{t('noSummary')}</span>}</span> }),
      h.accessor((r) => (r.locale === 'ta' ? 'தமிழ்' : 'English'), { id: 'locale' }),
      h.accessor('own', { id: 'who', cell: (c) => (c.getValue() ? <Badge size="sm" tone="neutral">{t('mine')}</Badge> : <Badge size="sm" tone="warning">{t('other')}</Badge>) }),
    ],
    [h, fmt, t],
  );
  const info: Record<string, GridColumnInfo<Conversation>> = {
    when: { label: tg('when'), pinned: true, csv: (r) => r.last_message_at ?? '' }, channel: { label: t('cols.channel') }, summary: { label: t('cols.summary') }, locale: { label: t('cols.language') }, who: { label: t('cols.who'), csv: (r) => (r.own ? 'own' : 'other') },
  };
  return (
    <>
      <BackLink href="/assistant" label={t('back')} />
      <PageHeader title={t('title')} description={t('description')} />
      {can('assistant:audit') ? (
        <div className="mb-3 grid gap-2">
          <SegmentedControl label={t('scope')} value={scope} onValueChange={setScope} options={[{ value: 'mine', label: t('scopeMine') }, { value: 'tenant', label: t('scopeTenant') }]} />
          {scope === 'tenant' ? <p className="text-xs text-warning" role="note">{t('audited')}</p> : null}
        </div>
      ) : null}
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          loading={q.isPending}
          urlKey="ah"
          csvName="assistant-conversations"
          defaultSort="-when"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          onRowClick={setOpen}
          facets={[{ columnId: 'channel', label: t('cols.channel'), options: CHANNELS.map((c) => ({ value: c, label: t(`channel.${c}`) })) }]}
        />
      )}
      <Sheet open={Boolean(open)} onOpenChange={(o) => !o && setOpen(null)}>
        {open ? (
          <SheetContent title={t('thread')} description={open.own ? undefined : t('readOnly')}>
            <SheetBody><Thread id={open.id} /></SheetBody>
          </SheetContent>
        ) : null}
      </Sheet>
    </>
  );
}

function Thread({ id }: { id: string }) {
  const t = useTranslations('monAssistant.history');
  const fmt = useFmt();
  const q = useQuery({ queryKey: ['assistant', 'messages', id], queryFn: () => api.conversationMessages(id) });
  if (q.error) return <MonError error={q.error} onRetry={() => void q.refetch()} compact />;
  if (!q.data) return <SkeletonRows rows={5} />;
  return (
    <div className="grid gap-3">
      <ol className="grid gap-3" aria-label={t('thread')}>
        {q.data.items.map((m) => (
          <li key={m.id} className={cn('flex gap-2', m.role === 'user' && 'flex-row-reverse')}>
            <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-2">{m.role === 'user' ? <User className="size-3.5" /> : <Bot className="size-3.5" />}</span>
            <div className={cn('grid max-w-[85%] gap-1 rounded-lg px-3 py-2 text-sm', m.role === 'user' ? 'bg-accent' : 'bg-surface-2')}>
              <span className="sr-only">{m.role === 'user' ? t('user') : t('bot')}</span>
              <p className={cn('whitespace-pre-wrap', m.redacted && 'italic text-muted-foreground')}>{m.redacted ? t('redacted') : (m.parts.find((p) => p.type === 'text')?.text ?? m.content ?? '')}</p>
              {m.cited_event_ids?.length ? (
                <div className="flex flex-wrap gap-1 text-xs">
                  {m.cited_event_ids.map((e, i) => <Link key={e} href={`/events/${e}`} className="text-primary hover:underline">[{i + 1}]</Link>)}
                </div>
              ) : null}
              <span className="text-[11px] text-muted-foreground tabular-nums">{fmt.dateTime(m.created_at)}</span>
            </div>
          </li>
        ))}
      </ol>
      {q.data.conversation.own ? <Link href="/assistant" className="text-sm font-medium text-primary hover:underline">{t('continue')}</Link> : null}
    </div>
  );
}
