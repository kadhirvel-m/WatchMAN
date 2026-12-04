'use client';
/**
 * /assistant — BL-04 the WhatsApp assistant on the web: ask in Tamil, English or Tanglish, by text or a voice note
 * (≤ 2 min / 5 MB, A10). Answers cite real events (links), refusals are shown as such, and suggested questions get a
 * new owner started. History: own conversations, or the whole business for assistant:audit (read-only, audited).
 * The native <select>s are kept on purpose (keyboard + screen-reader friendly, and covered by the panel tests).
 */
import { useHydrated } from '@/components/ds/client-only';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Bot, History, Mic, MessageSquarePlus, Send, Sparkles, Square, User } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api/client';
import type { AssistantPart, Conversation, ConversationMessage, Locale } from '@/lib/api/types';
import { Select } from '@/components/ui/input';
import { useMe } from '@/components/common/me-context';
import { PageHeader } from '@/components/common/page-header';
import { useErrorMessage } from '@/components/common/states';
import { Textarea } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Time } from '@/components/common/time';
import { cn } from '@/lib/utils';

const MAX_LEN = 2000;
export const VOICE_MAX_S = 120;
export const VOICE_MAX_BYTES = 5 * 1024 * 1024;
const SUGGESTIONS = ['offline', 'yesterday', 'night', 'tamil', 'tanglish', 'arm'] as const;

/** One chat turn: loaded from history (GET /assistant/conversations/{id}/messages) or sent in this session. */
interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  at: string;
  parts: AssistantPart[];
  cited: string[];
  voice?: number;
}

function safeMediaUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** "I can't help with that" style answers are shown as a refusal, not as facts. */
export const isRefusal = (text: string) => /\b(can(?:no|')t|unable to|not able to) (help|answer|share)|முடியாது/i.test(text);

function historyTurn(m: ConversationMessage, redactedLabel: string): ChatTurn {
  const parts: AssistantPart[] = m.parts.length ? m.parts : [{ type: 'text', text: m.redacted ? redactedLabel : (m.content ?? '') }];
  return { id: `h-${m.id}`, role: m.role, at: m.created_at ?? new Date(0).toISOString(), parts, cited: m.cited_event_ids ?? [] };
}

export function AssistantView() {
  const t = useTranslations('assistant');
  const tm = useTranslations('monAssistant');
  const tc = useTranslations('common');
  const locale = useLocale() as Locale;
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  /** Conversation created by this session's first reply (when no stored conversation is selected). */
  const [newConversationId, setNewConversationId] = useState<string | undefined>();
  const [scope, setScope] = useState<'mine' | 'tenant'>('mine');
  /** Conversation chosen by the user ('' = a new conversation; undefined = default to the latest own web thread). */
  const [picked, setPicked] = useState<string | undefined>();
  const endRef = useRef<HTMLDivElement>(null);
  const conversations = useQuery({
    queryKey: ['assistant', 'conversations', scope],
    queryFn: () => api.conversations(scope === 'tenant' ? { scope: 'tenant' } : {}),
    select: (p) => p.items,
  });
  const latestOwn = useMemo(() => {
    const xs = conversations.data ?? [];
    return xs.find((c) => c.own && c.channel === 'web') ?? xs.find((c) => c.own);
  }, [conversations.data]);
  const selected = picked ?? (conversations.data ? (latestOwn?.id ?? '') : undefined);
  const selectedConv = conversations.data?.find((c) => c.id === selected);
  const conversationId = selected ? (selectedConv?.own ? selected : undefined) : newConversationId;
  const history = useQuery({
    queryKey: ['assistant', 'messages', selected],
    queryFn: () => api.conversationMessages(selected!),
    enabled: Boolean(selected),
  });
  const readOnly = Boolean(selected) && history.data?.conversation.own === false;
  const shown = useMemo(() => [...(history.data?.items ?? []).map((m) => historyTurn(m, t('redacted'))), ...turns], [history.data, turns, t]);
  const startNew = () => {
    setTurns([]);
    setPicked('');
    setNewConversationId(undefined);
  };
  const choose = (cid: string) => {
    setTurns([]);
    setPicked(cid);
  };
  const label = (c: Conversation) =>
    t('conversationOption', {
      channel: tc.has(`channels.${c.channel}`) ? tc(`channels.${c.channel}`) : c.channel,
      when: c.last_message_at ? new Intl.DateTimeFormat(locale === 'ta' ? 'ta-IN' : 'en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(c.last_message_at)) : '—',
    }) + (c.own ? '' : ` · ${t('otherUser')}`);
  const onAnswer = (r: Awaited<ReturnType<typeof api.assistantAsk>>) => {
    if (r.conversation_id && !conversationId) {
      setNewConversationId(r.conversation_id);
      void qc.invalidateQueries({ queryKey: ['assistant', 'conversations'] });
    }
    const parts = r.parts.length ? r.parts : [{ type: 'text' as const, text: r.answer }];
    const cited = (r as { cited_event_ids?: string[] }).cited_event_ids ?? [];
    setTurns((xs) => [...xs, { id: `a-${Date.now()}`, role: 'assistant', at: new Date().toISOString(), parts, cited }]);
  };
  const ask = useMutation({
    mutationFn: (q: string) => api.assistantAsk({ text: q, locale, ...(conversationId ? { conversation_id: conversationId } : {}) }),
    onMutate: (q) => {
      const turn: ChatTurn = { id: `u-${Date.now()}`, role: 'user', at: new Date().toISOString(), parts: [{ type: 'text', text: q }], cited: [] };
      setTurns((xs) => [...xs, turn]);
      return { turn };
    },
    onError: (e, q, ctx) => {
      setTurns((xs) => xs.filter((x) => x.id !== ctx?.turn.id));
      setText(q);
      toast.error(errMsg(e));
    },
    onSuccess: onAnswer,
  });
  const voice = useMutation({
    mutationFn: ({ blob, seconds }: { blob: Blob; seconds: number }) => {
      const form = new FormData();
      form.set('audio', blob, 'voice-note.webm');
      form.set('audio_duration_s', String(Math.max(1, Math.round(seconds))));
      form.set('audio_mime', blob.type || 'audio/webm');
      form.set('locale', locale);
      if (conversationId) form.set('conversation_id', conversationId);
      return api.assistantAskVoice(form);
    },
    onMutate: ({ seconds }) => {
      const turn: ChatTurn = { id: `v-${Date.now()}`, role: 'user', at: new Date().toISOString(), parts: [{ type: 'text', text: tm('voiceNote') }], cited: [], voice: Math.round(seconds) };
      setTurns((xs) => [...xs, turn]);
      return { turn };
    },
    onError: (e, _v, ctx) => {
      setTurns((xs) => xs.filter((x) => x.id !== ctx?.turn.id));
      toast.error(errMsg(e));
    },
    onSuccess: onAnswer,
  });
  const busy = ask.isPending || voice.isPending;

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [shown.length, busy]);

  const submit = (q0?: string) => {
    const q = (q0 ?? text).trim();
    if (!q || q.length > MAX_LEN || busy || readOnly) return;
    if (!q0) setText('');
    ask.mutate(q);
  };

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <Button variant="ghost" asChild>
            <Link href="/assistant/history">
              <History aria-hidden /> {tm('allHistory')}
            </Link>
          </Button>
        }
      />
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <div className="grid min-w-0 flex-1 gap-1 sm:max-w-md">
          <Label htmlFor="assistant-history">{t('history')}</Label>
          <Select id="assistant-history" value={selected ?? ''} onChange={(e) => (e.target.value ? choose(e.target.value) : startNew())} disabled={conversations.isPending}>
            <option value="">{t('newConversation')}</option>
            {(conversations.data ?? []).map((c) => <option key={c.id} value={c.id}>{label(c)}</option>)}
          </Select>
        </div>
        {can('assistant:audit') ? (
          <div className="grid gap-1">
            <Label htmlFor="assistant-scope">{t('scope')}</Label>
            <Select id="assistant-scope" value={scope} onChange={(e) => { setScope(e.target.value === 'tenant' ? 'tenant' : 'mine'); setPicked(undefined); setTurns([]); }}>
              <option value="mine">{t('scopeMine')}</option>
              <option value="tenant">{t('scopeTenant')}</option>
            </Select>
          </div>
        ) : null}
        <Button variant="outline" onClick={startNew} data-testid="assistant-new">
          <MessageSquarePlus aria-hidden /> {t('newConversation')}
        </Button>
      </div>
      {readOnly ? <p role="status" className="mb-3 rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning">{t('readOnlyHistory')}</p> : null}
      <div className="flex h-[calc(100dvh-18rem)] min-h-[28rem] flex-col overflow-hidden rounded-lg border bg-surface">
        <div className="flex-1 overflow-y-auto p-4" role="log" aria-live="polite" aria-label={t('conversation')}>
          <ul className="grid gap-4">
            {history.isFetching && selected ? <li className="text-sm text-muted-foreground" role="status">{t('historyLoading')}</li> : null}
            {shown.length === 0 && !history.isFetching ? <li className="text-sm text-muted-foreground">{t('empty')}</li> : null}
            {shown.map((m) => {
              const firstText = m.parts.find((p) => p.type === 'text')?.text ?? '';
              const refused = m.role === 'assistant' && isRefusal(firstText);
              return (
                <li key={m.id} className={cn('flex gap-3', m.role === 'user' && 'flex-row-reverse')}>
                  <span aria-hidden className={cn('grid size-8 shrink-0 place-items-center rounded-full', m.role === 'user' ? 'bg-accent text-primary' : 'bg-surface-2')}>
                    {m.role === 'user' ? <User className="size-4" /> : <Bot className="size-4" />}
                  </span>
                  <div className={cn('grid max-w-[85%] gap-2 rounded-lg px-3 py-2 text-sm', m.role === 'user' ? 'bg-primary text-primary-foreground' : refused ? 'border border-warning/40 bg-warning-bg' : 'bg-surface-2')}>
                    <span className="sr-only">{m.role === 'user' ? t('you') : t('bot')}</span>
                    {refused ? <span className="text-2xs font-semibold uppercase tracking-wide text-warning">{tm('refused')}</span> : null}
                    {m.voice ? <span className="inline-flex items-center gap-1 text-xs opacity-80"><Mic className="size-3" aria-hidden />{tm('voiceSeconds', { s: m.voice })}</span> : null}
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
                    {m.cited.length ? (
                      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2 text-xs" data-testid="citations">
                        <span className="text-muted-foreground">{tm('sources')}</span>
                        {m.cited.map((id, i) => (
                          <Link key={id} href={`/events/${id}`} className="rounded-full border border-border px-2 py-0.5 font-medium text-primary hover:bg-surface" aria-label={tm('sourceLabel', { n: i + 1 })}>
                            [{i + 1}]
                          </Link>
                        ))}
                      </div>
                    ) : null}
                    <Time value={m.at} mode="time" className="text-[11px]" />
                  </div>
                </li>
              );
            })}
            {busy ? (
              <li className="flex gap-3" role="status">
                <span aria-hidden className="grid size-8 place-items-center rounded-full bg-surface-2"><Bot className="size-4" /></span>
                <span className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted-foreground">{voice.isPending ? tm('listening') : t('thinking')}</span>
              </li>
            ) : null}
          </ul>
          <div ref={endRef} />
        </div>
        {!readOnly ? (
          <div className="scrollbar-thin flex gap-2 overflow-x-auto border-t px-3 pt-2" role="group" aria-label={tm('suggested')}>
            <Sparkles className="mt-1.5 size-4 shrink-0 text-warning" aria-hidden />
            {SUGGESTIONS.map((k) => (
              <button
                key={k}
                type="button"
                disabled={busy}
                onClick={() => submit(tm(`suggestions.${k}`))}
                className="shrink-0 rounded-full border border-border bg-surface-2 px-3 py-1 text-xs hover:border-primary focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
              >
                {tm(`suggestions.${k}`)}
              </button>
            ))}
          </div>
        ) : null}
        <form
          className="flex items-end gap-2 p-3"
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
              disabled={readOnly}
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
          <VoiceButton disabled={readOnly || busy} onRecorded={(blob, seconds) => voice.mutate({ blob, seconds })} />
          <Button type="submit" size="icon" aria-label={t('send')} disabled={!text.trim() || busy || readOnly}>
            <Send aria-hidden />
          </Button>
        </form>
      </div>
    </>
  );
}

/** Hold-free voice note: tap to record, tap to stop; auto-stops at 2 minutes; rejects > 5 MB. */
function VoiceButton({ disabled, onRecorded }: { disabled: boolean; onRecorded: (b: Blob, seconds: number) => void }) {
  const tm = useTranslations('monAssistant');
  const [rec, setRec] = useState<{ r: MediaRecorder; started: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  // Decided after hydration: the server cannot know, and rendering the button only on the client would mismatch.
  const hydrated = useHydrated();
  const supported = hydrated && 'MediaRecorder' in window && Boolean(navigator.mediaDevices?.getUserMedia);
  useEffect(() => {
    if (!rec) return;
    const id = setInterval(() => {
      const s = (Date.now() - rec.started) / 1000;
      setElapsed(Math.floor(s));
      if (s >= VOICE_MAX_S) rec.r.stop();
    }, 500);
    return () => clearInterval(id);
  }, [rec]);
  if (!supported) return null;
  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      const started = Date.now();
      r.ondataavailable = (e) => chunks.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        setRec(null);
        setElapsed(0);
        const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
        const seconds = Math.min(VOICE_MAX_S, (Date.now() - started) / 1000);
        if (blob.size > VOICE_MAX_BYTES) toast.error(tm('tooBig'));
        else if (seconds < 1) toast.error(tm('tooShort'));
        else onRecorded(blob, seconds);
      };
      r.start();
      setRec({ r, started });
    } catch {
      toast.error(tm('micDenied'));
    }
  };
  return rec ? (
    <Button type="button" variant="destructive" onClick={() => rec.r.stop()} aria-label={tm('stop', { s: elapsed })}>
      <Square aria-hidden /> <span className="tabular-nums">{`${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`}</span>
    </Button>
  ) : (
    <Button type="button" variant="outline" size="icon" disabled={disabled} onClick={() => void start()} aria-label={tm('record')} title={tm('recordHint')}>
      <Mic aria-hidden />
    </Button>
  );
}
