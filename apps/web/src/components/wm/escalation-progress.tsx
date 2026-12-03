'use client';
import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Check, CheckCheck, CircleCheck, Clock, Headset, Hourglass, Mail, MessageCircle, Phone, Smartphone, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Avatar } from '@/components/ds/avatar';
import { Badge } from '@/components/ds/badge';
import { Tooltip } from '@/components/ds/tooltip';

export interface EscalationTarget {
  /** user id, or 'support' for the WatchMAN support desk */
  id: string;
  name: string;
  support?: boolean;
}
export interface EscalationLevel {
  level: number;
  afterS: number;
  channels: string[];
  targets: EscalationTarget[];
}
export interface EscalationDelivery {
  id: string | number;
  recipientId: string | null;
  channel: string;
  status: string;
  at: string | null;
  error?: string | null;
}
export interface EscalationAck {
  id: string;
  name: string;
  action: string;
  via: string;
  at: string | null;
  note?: string | null;
}

const CHANNEL_ICON: Record<string, typeof Phone> = { whatsapp: MessageCircle, voice: Phone, push: Smartphone, sms: Smartphone, email: Mail };

function DeliveryMark({ d, channelLabel, statusLabel, time }: { d: EscalationDelivery; channelLabel: string; statusLabel: string; time: string }) {
  const Icon = CHANNEL_ICON[d.channel] ?? MessageCircle;
  const failed = d.status === 'failed' || d.status === 'opted_out' || d.status === 'suppressed';
  const read = d.status === 'read';
  const delivered = d.status === 'delivered';
  const State = failed ? X : read || delivered ? CheckCheck : d.status === 'queued' ? Clock : Check;
  return (
    <Tooltip content={`${channelLabel} · ${statusLabel}${time ? ` · ${time}` : ''}`}>
      <span
        tabIndex={0}
        data-status={d.status}
        className={cn(
          'inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-2xs font-medium outline-none focus-visible:outline-2 focus-visible:outline-ring [&_svg]:size-3',
          failed ? 'border-destructive/30 bg-destructive-muted text-destructive' : read ? 'border-info/30 bg-info-bg text-info' : 'border-border bg-surface-2 text-muted-foreground',
        )}
      >
        <Icon aria-hidden />
        <span>{statusLabel}</span>
        <State aria-hidden strokeWidth={2.5} />
      </span>
    </Tooltip>
  );
}

function useCountdown(target: string | null | undefined): number | null {
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!target) return;
    const tick = () => setLeft(Math.round((Date.parse(target) - Date.now()) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [target]);
  return target ? left : null;
}

/**
 * Who was notified, when, and what happened: one block per escalation level with each recipient's
 * channel + delivery state (sent / delivered / read / failed), the next-level countdown while the
 * alert is open, and the response that stopped the chain.
 */
export function EscalationProgress({
  levels,
  currentLevel,
  deliveries,
  acks,
  open,
  createdAt,
  nextEscalationAt,
  className,
}: {
  levels: readonly EscalationLevel[];
  currentLevel: number;
  deliveries: readonly EscalationDelivery[];
  acks: readonly EscalationAck[];
  open: boolean;
  createdAt: string | null | undefined;
  nextEscalationAt?: string | null | undefined;
  className?: string;
}) {
  const t = useTranslations('wm.escalation');
  const ta = useTranslations('alerts');
  const tc = useTranslations('common');
  const f = useFormatter();
  const left = useCountdown(open ? nextEscalationAt : null);
  const time = (iso: string | null | undefined) => (iso ? f.dateTime(new Date(iso), { hour: '2-digit', minute: '2-digit' }) : '');
  const channel = (c: string) => (tc.has(`channels.${c}`) ? tc(`channels.${c}`) : c);
  const dStatus = (s: string) => (ta.has(`deliveryStatus.${s}`) ? ta(`deliveryStatus.${s}`) : s);
  const firstAck = [...acks].sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''))[0];
  // Deliveries to people outside the configured chain (or when no policy is readable) still get shown.
  const known = new Set(levels.flatMap((l) => l.targets.map((x) => x.id)));
  const orphan = deliveries.filter((d) => !known.has(d.recipientId ?? 'support'));
  const fmtLeft = (s: number) => `${Math.floor(Math.max(s, 0) / 60)}:${String(Math.max(s, 0) % 60).padStart(2, '0')}`;

  return (
    <ol className={cn('grid', className)} data-testid="escalation-progress">
      {levels.map((l, i) => {
        const reached = l.level <= currentLevel;
        const isNext = open && l.level === currentLevel + 1;
        const skipped = !reached && !open;
        return (
          <li key={l.level} className="relative flex gap-3 pb-4" data-state={reached ? 'notified' : isNext ? 'next' : skipped ? 'skipped' : 'waiting'}>
            <span aria-hidden className={cn('absolute bottom-0 start-[11px] top-6 w-px', reached && (i < levels.length - 1 ? levels[i + 1]!.level <= currentLevel : !open) ? 'bg-primary/50' : 'bg-border')} />
            <span
              aria-hidden
              className={cn(
                'tabular relative grid size-6 shrink-0 place-items-center rounded-full border text-2xs font-semibold',
                reached ? 'border-primary bg-accent text-primary' : isNext ? 'border-gold/50 bg-gold-muted text-gold' : 'border-border-strong bg-surface text-faint',
              )}
            >
              {l.level}
            </span>
            <div className="grid min-w-0 flex-1 gap-2 pt-0.5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <p className={cn('text-[13px] font-medium', !reached && !isNext && 'text-muted-foreground')}>
                  {t('level', { level: l.level })}
                  <span className="ms-1.5 font-normal text-faint">{l.afterS === 0 ? t('immediately') : t('after', { minutes: Math.round(l.afterS / 60) })}</span>
                </p>
                {reached ? (
                  <Badge tone="brand" size="sm">
                    <Check aria-hidden strokeWidth={3} />
                    {t('notified')}
                  </Badge>
                ) : isNext ? (
                  <Badge tone="gold" size="sm" data-testid="escalation-countdown">
                    <Hourglass aria-hidden />
                    {left !== null && left > 0 ? t('nextIn', { time: fmtLeft(left) }) : t('due')}
                  </Badge>
                ) : (
                  <Badge tone="outline" size="sm">
                    {skipped ? t('notNeeded') : t('waiting')}
                  </Badge>
                )}
              </div>
              <ul className="grid gap-1.5">
                {l.targets.map((p) => {
                  const mine = deliveries.filter((d) => (d.recipientId ?? 'support') === p.id);
                  return (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <span className="flex min-w-0 items-center gap-2 text-xs">
                        {p.support ? (
                          <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-gold-muted text-gold ring-1 ring-inset ring-gold/20">
                            <Headset className="size-3" />
                          </span>
                        ) : (
                          <Avatar name={p.name} size="sm" />
                        )}
                        <span className={cn('truncate', !reached && 'text-muted-foreground')}>{p.support ? t('supportDesk') : p.name}</span>
                      </span>
                      <span className="flex flex-wrap items-center gap-1">
                        {reached && mine.length
                          ? mine.map((d) => <DeliveryMark key={d.id} d={d} channelLabel={channel(d.channel)} statusLabel={d.error === 'no_answer' ? t('noAnswer') : dStatus(d.status)} time={time(d.at)} />)
                          : l.channels.map((c) => {
                              const Icon = CHANNEL_ICON[c] ?? MessageCircle;
                              return (
                                <span key={c} className="inline-flex h-6 items-center gap-1 rounded-md border border-dashed border-border-strong px-1.5 text-2xs text-muted-foreground [&_svg]:size-3">
                                  <Icon aria-hidden />
                                  {channel(c)}
                                </span>
                              );
                            })}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </li>
        );
      })}
      {orphan.length ? (
        <li className="relative flex gap-3 pb-4">
          <span aria-hidden className="absolute bottom-0 start-[11px] top-6 w-px bg-border" />
          <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full border border-border-strong bg-surface text-faint">
            <MessageCircle className="size-3" />
          </span>
          <div className="grid min-w-0 flex-1 gap-2 pt-0.5">
            <p className="text-[13px] font-medium">{t('alsoNotified')}</p>
            <div className="flex flex-wrap gap-1">
              {orphan.map((d) => (
                <DeliveryMark key={d.id} d={d} channelLabel={channel(d.channel)} statusLabel={dStatus(d.status)} time={time(d.at)} />
              ))}
            </div>
          </div>
        </li>
      ) : null}
      <li className="relative flex gap-3" data-testid="escalation-outcome">
        <span
          aria-hidden
          className={cn('grid size-6 shrink-0 place-items-center rounded-full border [&_svg]:size-3', firstAck ? 'border-success/40 bg-success-bg text-success' : 'border-dashed border-border-strong bg-surface text-faint')}
        >
          {firstAck ? <CircleCheck /> : <Clock />}
        </span>
        <div className="grid min-w-0 flex-1 gap-0.5 pt-0.5">
          {firstAck ? (
            <>
              <p className="text-[13px]">
                {ta('ackedBy', { name: firstAck.name, action: ta.has(`actions.${firstAck.action}`) ? ta(`actions.${firstAck.action}`) : firstAck.action, via: channel(firstAck.via) })}
              </p>
              <p className="text-xs text-faint">
                {time(firstAck.at)}
                {createdAt && firstAck.at ? ` · ${t('respondedIn', { seconds: Math.max(0, Math.round((Date.parse(firstAck.at) - Date.parse(createdAt)) / 1000)) })}` : ''}
              </p>
              {firstAck.note ? <p className="mt-0.5 rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-muted-foreground">“{firstAck.note}”</p> : null}
              {acks.length > 1
                ? acks
                    .filter((a) => a.id !== firstAck.id)
                    .map((a) => (
                      <p key={a.id} className="text-xs text-muted-foreground">
                        {ta('ackedBy', { name: a.name, action: ta.has(`actions.${a.action}`) ? ta(`actions.${a.action}`) : a.action, via: channel(a.via) })} · {time(a.at)}
                      </p>
                    ))
                : null}
            </>
          ) : (
            <>
              <p className="text-[13px] text-muted-foreground">{t('awaiting')}</p>
              <p className="text-xs text-faint">{t('awaitingHint')}</p>
            </>
          )}
        </div>
      </li>
    </ol>
  );
}
