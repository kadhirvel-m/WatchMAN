'use client';
import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Bot, Send, User } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api/client';
import type { AssistantPart, Locale } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { useErrorMessage } from '@/components/common/states';
import { Textarea } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Time } from '@/components/common/time';
import { cn } from '@/lib/utils';

const MAX_LEN = 2000;

/** One turn of this browser session's conversation (the contract has no history endpoint; ai-brain keeps context by conversation_id). */
interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  at: string;
  parts: AssistantPart[];
}

function safeMediaUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

export function AssistantView() {
  const t = useTranslations('assistant');
  const locale = useLocale() as Locale;
  const errMsg = useErrorMessage();
  const [text, setText] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const endRef = useRef<HTMLDivElement>(null);
  const ask = useMutation({
    mutationFn: (q: string) => api.assistantAsk({ text: q, locale, ...(conversationId ? { conversation_id: conversationId } : {}) }),
    onMutate: (q) => {
      const turn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', at: new Date().toISOString(), parts: [{ type: 'text', text: q }] };
      setTurns((xs) => [...xs, turn]);
      return { turn };
    },
    onError: (e, q, ctx) => {
      setTurns((xs) => xs.filter((x) => x.id !== ctx?.turn.id));
      setText(q);
      toast.error(errMsg(e));
    },
    onSuccess: (r) => {
      if (r.conversation_id) setConversationId(r.conversation_id);
      const parts = r.parts.length ? r.parts : [{ type: 'text' as const, text: r.answer }];
      setTurns((xs) => [...xs, { id: `a-${Date.now()}`, role: 'assistant', at: new Date().toISOString(), parts }]);
    },
  });

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [turns.length, ask.isPending]);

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
          {(
              <ul className="grid gap-4">
                {turns.length === 0 ? <li className="text-sm text-muted-foreground">{t('empty')}</li> : null}
                {turns.map((m) => (
                  <li key={m.id} className={cn('flex gap-3', m.role === 'user' && 'flex-row-reverse')}>
                    <span aria-hidden className={cn('grid size-8 shrink-0 place-items-center rounded-full', m.role === 'user' ? 'bg-accent text-primary' : 'bg-surface-2')}>
                      {m.role === 'user' ? <User className="size-4" /> : <Bot className="size-4" />}
                    </span>
                    <div className={cn('grid max-w-[85%] gap-2 rounded-lg px-3 py-2 text-sm', m.role === 'user' ? 'bg-primary text-primary-foreground' : 'bg-surface-2')}>
                      <span className="sr-only">{m.role === 'user' ? t('you') : t('bot')}</span>
                      {m.parts.map((p, i) => {
                        const media = safeMediaUrl(p.url);
                        if (p.type === 'text') return <p key={i} className="whitespace-pre-wrap">{p.text}</p>;
                        if (p.type === 'image' && media)
                          // eslint-disable-next-line @next/next/no-img-element -- short-lived signed media URL
                          return <img key={i} src={media} alt={p.caption ?? ''} className="media rounded" />;
                        if (p.type === 'video' && media)
                          return <video key={i} src={media} controls playsInline className="media rounded" aria-label={p.caption ?? t('bot')}><track kind="captions" /></video>;
                        if (p.type === 'audio' && media) return <audio key={i} src={media} controls aria-label={p.caption ?? t('bot')} />;
                        return p.caption ? <p key={i} className="text-xs opacity-80">{p.caption}</p> : null;
                      })}
                      <Time value={m.at} mode="time" className="text-[11px] opacity-70" />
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
