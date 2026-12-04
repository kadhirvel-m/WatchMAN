'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CheckCircle2, Headset, Paperclip, RotateCcw, Send } from 'lucide-react';
import { patch, post } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import type { SupportTicket } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Field, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useMembers, useTicket, useTicketComments, type TicketComment } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, ConflictNotice, DetailList, DetailSkeleton, GatedButton, IdChip, isConflict, SlaBadge, useEnumLabel, useFieldError } from '@/features/org-shared/ui';
import { cn } from '@/lib/utils';
import { isDone, PriorityBadge, ticketNo, TicketStatus } from './shared';

const replySchema = z.object({ body: z.string().trim().min(1, 'required').max(20000, 'max') });

export function TicketView({ id }: { id: string }) {
  const t = useTranslations('supportTickets.detail');
  const categoryLabel = useEnumLabel('supportTickets.category');
  const channelLabel = useEnumLabel('supportTickets.channel');
  const { can, me } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fe = useFieldError();
  const gate = useWriteGate('support:create', { whileFrozen: true });
  const ticket = useTicket(id);
  const comments = useTicketComments(id);
  const members = useMembers(can('users:read'));
  const sites = useSites();
  const [conflict, setConflict] = useState(false);
  const names = useMemo(() => new Map((members.data ?? []).map((m) => [m.user_id, m.full_name || m.phone_e164])), [members.data]);
  const form = useForm<{ body: string }>({ resolver: zodResolver(replySchema), defaultValues: { body: '' } });

  const setStatus = useMutation({
    mutationFn: (status: 'open' | 'closed' | 'resolved') => patch('/support-tickets/{id}', { params: { id }, body: { status }, headers: ticket.data?.updated_at ? { 'If-Match': ticket.data.updated_at } : {} }),
    onSuccess: (tk: SupportTicket) => {
      qc.setQueryData(['support-tickets', id], tk);
      void qc.invalidateQueries({ queryKey: ['support-tickets', 'list'] });
      setConflict(false);
      toast.success(isDone(tk) ? t('closedToast') : t('reopenedToast'));
    },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const reply = useMutation({
    mutationFn: (body: string) => post('/support-ticket-comments', { body: { ticket_id: id, body } }),
    onMutate: async (body) => {
      // Optimistic: show the message straight away; roll back if the send fails.
      await qc.cancelQueries({ queryKey: ['support-ticket-comments', id] });
      const prev = qc.getQueryData(['support-ticket-comments', id]);
      qc.setQueryData(['support-ticket-comments', id], (old: { items: TicketComment[] } | undefined) => ({ ...(old ?? {}), items: [...(old?.items ?? []), { id: `pending-${Date.now()}`, ticket_id: id, author_id: me.user.id ?? null, body, internal: false, attachment_keys: [], created_at: new Date().toISOString() }] }));
      form.reset();
      return { prev, body };
    },
    onError: (e, _b, ctx) => {
      qc.setQueryData(['support-ticket-comments', id], ctx?.prev);
      if (ctx) form.setValue('body', ctx.body);
      toast.error(errMsg(e));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['support-ticket-comments', id] });
      void qc.invalidateQueries({ queryKey: ['support-tickets', id] });
    },
  });

  if (!ticket.data) return ticket.isPending ? <DetailSkeleton /> : <ApiErrorState error={ticket.error} onRetry={() => void ticket.refetch()} />;
  const tk = ticket.data;
  const done = isDone(tk);
  const canWrite = can('support:create');
  const author = (c: TicketComment) => (c.author_id && c.author_id === me.user.id ? t('you') : names.get(c.author_id ?? '') ?? t('support'));
  const fromSupport = (c: TicketComment) => !names.has(c.author_id ?? '') && c.author_id !== me.user.id;
  const thread = comments.data ?? [];
  const site = sites.data?.find((s) => s.id === tk.site_id);

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/support">{t('back')}</BackLink>
        <PageHeader
          title={tk.subject ?? ticketNo(tk)}
          description={`${ticketNo(tk)} · ${categoryLabel(tk.category)}`}
          meta={<span className="flex flex-wrap items-center gap-2"><TicketStatus status={tk.status} /><PriorityBadge priority={tk.priority} /><SlaBadge due={tk.sla_due_at} done={done} /></span>}
          actions={
            canWrite ? (
              done ? (
                <GatedButton gate={gate} variant="secondary" onClick={() => setStatus.mutate('open')} loading={setStatus.isPending} data-testid="reopen">
                  <RotateCcw aria-hidden />
                  {t('reopen')}
                </GatedButton>
              ) : (
                <GatedButton gate={gate} variant="secondary" onClick={() => setStatus.mutate('closed')} loading={setStatus.isPending} data-testid="close-ticket">
                  <CheckCircle2 aria-hidden />
                  {t('close')}
                </GatedButton>
              )
            ) : null
          }
        />
      </div>
      {conflict ? <ConflictNotice onReload={() => { setConflict(false); void ticket.refetch(); }} /> : null}
      {tk.status === 'pending_customer' ? <p className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning" role="status">{t('waiting')}</p> : null}

      <div className="grid gap-5 lg:grid-cols-[1fr_20rem] [&>*]:min-w-0">
        <Card>
          <CardHeader title={t('conversation')} />
          <CardContent className="grid gap-4">
            {tk.description ? <Message who={names.get(tk.opened_by ?? '') ?? t('you')} at={tk.created_at} body={tk.description} mine /> : null}
            {comments.error ? <ApiErrorState error={comments.error} onRetry={() => void comments.refetch()} compact /> : null}
            {thread.map((c) => (
              <Message key={c.id} who={author(c)} at={c.created_at} body={c.body ?? ''} mine={!fromSupport(c)} support={fromSupport(c)} attachments={c.attachment_keys ?? []} pending={(c.id ?? '').startsWith('pending-')} />
            ))}
            {!thread.length && !tk.description && !comments.isPending ? <p className="text-xs text-faint">{t('noMessages')}</p> : null}
            {canWrite ? (
              <form noValidate className="grid gap-2 border-t border-border pt-4" onSubmit={form.handleSubmit((v) => reply.mutate(v.body.trim()))}>
                <Field label={t('reply')} hint={done ? t('replyReopens') : t('replyHint')} error={fe(form.formState.errors.body)}>
                  {(p) => <Textarea {...p} rows={3} {...form.register('body')} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void form.handleSubmit((v) => reply.mutate(v.body.trim()))(); }} />}
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-2xs text-faint"><Paperclip className="size-3" aria-hidden />{t('attachUnavailable')}</span>
                  <GatedButton gate={gate} type="submit" size="sm" loading={reply.isPending} data-testid="send-reply">
                    <Send aria-hidden />
                    {t('send')}
                  </GatedButton>
                </div>
              </form>
            ) : null}
          </CardContent>
        </Card>
        <aside className="grid content-start gap-5">
          <Card>
            <CardHeader title={t('details')} />
            <CardContent>
              <DetailList
                items={[
                  { label: t('number'), value: <span className="tabular">{ticketNo(tk)}</span> },
                  { label: t('category'), value: categoryLabel(tk.category) },
                  { label: t('channel'), value: channelLabel(tk.channel) },
                  { label: t('site'), value: site?.name ?? t('noSite') },
                  { label: t('opened'), value: <Time value={tk.created_at} /> },
                  { label: t('sla'), value: tk.sla_due_at ? <Time value={tk.sla_due_at} /> : '—' },
                  tk.resolved_at ? { label: t('resolved'), value: <Time value={tk.resolved_at} /> } : null,
                  tk.related_alert_id ? { label: t('alert'), value: <IdChip value={tk.related_alert_id} /> } : null,
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardContent className="py-4 text-xs text-muted-foreground">
              <p className="mb-1 flex items-center gap-1.5 font-medium text-foreground"><Headset className="size-4" aria-hidden />{t('contactTitle')}</p>
              {t('contactBody')}
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function Message({ who, at, body, mine, support, attachments = [], pending }: { who: string; at: string | null | undefined; body: string; mine?: boolean; support?: boolean; attachments?: string[]; pending?: boolean }) {
  const t = useTranslations('supportTickets.detail');
  return (
    <article className={cn('grid max-w-[44rem] gap-1.5 rounded-xl border px-3.5 py-3', support ? 'border-brand-line bg-accent/40' : 'border-border bg-surface-2', mine && !support && 'justify-self-end', pending && 'opacity-60')} aria-label={who}>
      <header className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-semibold">{who}</span>
        {support ? <Badge size="sm" tone="brand">{t('supportBadge')}</Badge> : null}
        <span className="text-faint">{pending ? t('sending') : <Time value={at} />}</span>
      </header>
      <p className="whitespace-pre-wrap text-[13px] leading-5">{body}</p>
      {attachments.length ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('attachments')}>
          {attachments.map((k) => (
            <li key={k}><Badge size="md" tone="outline"><Paperclip aria-hidden />{k.split('/').pop()}</Badge></li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}
