'use client';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Bot, Send, User } from 'lucide-react';
import { toast } from 'sonner';
import { api, resourceUrl } from '@/lib/api/client';
import type { AssistantMessage, Locale } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { Textarea } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Time } from '@/components/common/time';
import { cn } from '@/lib/utils';

const MAX_LEN = 2000;

export function AssistantView() {
  const t = useTranslations('assistant');
  const locale = useLocale() as Locale;
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const history = useQuery({ queryKey: ['assistant'], queryFn: api.assistantHistory });
  const ask = useMutation({
    mutationFn: (q: string) => api.assistantAsk(q, locale),
    onMutate: async (q) => {
      await qc.cancelQueries({ queryKey: ['assistant'] });
      const prev = qc.getQueryData<AssistantMessage[]>(['assistant']);
      const optimistic: AssistantMessage = { id: `tmp-${Date.now()}`, role: 'user', created_at: new Date().toISOString(), parts: [{ type: 'text', text: q }] };
      qc.setQueryData<AssistantMessage[]>(['assistant'], (xs) => [...(xs ?? []), optimistic]);
      return { prev };
    },
    onError: (e, q, ctx) => {
      qc.setQueryData(['assistant'], ctx?.prev);
      setText(q);
      toast.error(errMsg(e));
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['assistant'] }),
  });

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [history.data?.length, ask.isPending]);

  const submit = () => {
    const q = text.trim();
    if (!q || q.length > MAX_LEN || ask.isPending) return;
    setText('');
    ask.mutate(q);
  };

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <div className="flex h-[calc(100dvh-14rem)] min-h-[28rem] flex-col overflow-hidden rounded-lg border bg-surface">
        <div className="flex-1 overflow-y-auto p-4" role="log" aria-live="polite" aria-label={t('conversation')}>
          <QueryView query={history} rows={3}>
            {(msgs) => (
              <ul className="grid gap-4">
                {msgs.length === 0 ? <li className="text-sm text-muted-foreground">{t('empty')}</li> : null}
                {msgs.map((m) => (
                  <li key={m.id} className={cn('flex gap-3', m.role === 'user' && 'flex-row-reverse')}>
                    <span aria-hidden className={cn('grid size-8 shrink-0 place-items-center rounded-full', m.role === 'user' ? 'bg-accent text-primary' : 'bg-surface-2')}>
                      {m.role === 'user' ? <User className="size-4" /> : <Bot className="size-4" />}
                    </span>
                    <div className={cn('grid max-w-[85%] gap-2 rounded-lg px-3 py-2 text-sm', m.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-surface-2')}>
                      <span className="sr-only">{m.role === 'user' ? t('you') : t('bot')}</span>
                      {m.parts.map((p, i) =>
                        p.type === 'text' ? (
                          <p key={i} className="whitespace-pre-wrap">{p.text}</p>
                        ) : p.type === 'event_ref' ? (
                          <a key={i} href={`/events?event=${encodeURIComponent(p.event_id ?? '')}`} className="text-xs underline underline-offset-2">
                            {t('eventRef', { caption: p.caption ?? p.event_id ?? '' })}
                          </a>
                        ) : p.type === 'image' && resourceUrl(p.path) ? (
                          // eslint-disable-next-line @next/next/no-img-element -- authenticated media
                          <img key={i} src={resourceUrl(p.path)!} alt={p.caption ?? ''} className="media rounded" />
                        ) : null,
                      )}
                      <Time value={m.created_at} mode="time" className="text-[11px] opacity-70" />
                    </div>
                  </li>
                ))}
                {ask.isPending ? (
                  <li className="flex gap-3" role="status">
                    <span aria-hidden className="grid size-8 place-items-center rounded-full bg-surface-2"><Bot className="size-4" /></span>
                    <span className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted-foreground">{t('thinking')}</span>
                  </li>
                ) : null}
              </ul>
            )}
          </QueryView>
          <div ref={endRef} />
        </div>
        <form
          className="flex items-end gap-2 border-t p-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="grid flex-1 gap-1">
            <Label htmlFor="ask" className="sr-only">{t('inputLabel')}</Label>
            <Textarea
              id="ask"
              rows={2}
              value={text}
              maxLength={MAX_LEN}
              placeholder={t('placeholder')}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <span className="text-[11px] text-muted-foreground">{t('hint')}</span>
          </div>
          <Button type="submit" size="icon" aria-label={t('send')} disabled={!text.trim() || ask.isPending}>
            <Send aria-hidden />
          </Button>
        </form>
      </div>
    </>
  );
}
