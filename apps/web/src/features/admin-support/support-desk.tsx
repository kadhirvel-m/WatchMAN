'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { AlarmClock, ArrowLeft, Eye, Inbox, Lock, MessageSquare, UserCheck } from 'lucide-react';
import { ApiError, get, listAll, patch, post } from '@/lib/api/client';
import type { Schemas } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { SegmentedControl } from '@/components/ds/tabs';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { ConflictNotice, Countdown, KeyValues, LabeledControl, NativeSelect, PanelCard, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { useLookups } from '@/features/admin-shared/queries';

type Ticket = Schemas['SupportTickets'];
type Comment = Schemas['SupportTicketComments'];
export const TICKET_STATUSES = ['open', 'pending_internal', 'pending_customer', 'resolved', 'closed'] as const;
export const TICKET_PRIORITIES = ['p1', 'p2', 'p3', 'p4'] as const;
export const OPEN_STATUSES = new Set<string>(['open', 'pending_internal', 'pending_customer']);
const PRIORITY_TONE: Record<string, 'danger' | 'warning' | 'info' | 'neutral'> = { p1: 'danger', p2: 'warning', p3: 'info', p4: 'neutral' };
const STATUS_TONE: Record<string, 'brand' | 'warning' | 'info' | 'success' | 'neutral'> = { open: 'brand', pending_internal: 'warning', pending_customer: 'info', resolved: 'success', closed: 'neutral' };
const KEY = ['support-tickets', 'platform', 'all'] as const;

/** SLA state of a ticket: breached / due soon (< 2 h) / ok / none (no SLA or already closed). */
export function slaState(t: Pick<Ticket, 'sla_due_at' | 'status'>, now = Date.now()): 'breached' | 'soon' | 'ok' | 'none' {
  if (!t.sla_due_at || !OPEN_STATUSES.has(t.status ?? '')) return 'none';
  const left = Date.parse(t.sla_due_at) - now;
  return left < 0 ? 'breached' : left < 2 * 3_600_000 ? 'soon' : 'ok';
}

const useTickets = () => useQuery({ queryKey: KEY, queryFn: () => listAll((cursor) => get('/support-tickets', { query: { limit: 200, ...(cursor ? { cursor } : {}) } })), refetchInterval: 60_000 });

function useTicketPatch() {
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const t = useTranslations('supportDesk');
  const [conflict, setConflict] = useState(false);
  const m = useMutation({
    mutationFn: ({ tk, body }: { tk: Ticket; body: { status?: (typeof TICKET_STATUSES)[number]; priority?: (typeof TICKET_PRIORITIES)[number]; assignee_id?: string | null } }) =>
      patch('/support-tickets/{id}', { params: { id: tk.id ?? '' }, body, headers: { 'If-Match': tk.updated_at ?? '' } } as never),
    onMutate: async ({ tk, body }) => {
      await qc.cancelQueries({ queryKey: KEY });
      const prev = qc.getQueryData<Ticket[]>(KEY);
      qc.setQueryData<Ticket[]>(KEY, (xs) => xs?.map((x) => (x.id === tk.id ? { ...x, ...body } : x)));
      return { prev };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(KEY, ctx?.prev);
      if (e instanceof ApiError && e.status === 412) setConflict(true);
      else toast.error(errMsg(e));
    },
    onSuccess: (_r, { tk, body }) => {
      void qc.invalidateQueries({ queryKey: ['support-tickets'] });
      const prev = { status: tk.status, priority: tk.priority, assignee_id: tk.assignee_id };
      toast.success(t('updated', { n: tk.number ?? 0 }), {
        action: { label: t('undo'), onClick: () => m.mutate({ tk: { ...tk, ...body }, body: Object.fromEntries(Object.keys(body).map((k) => [k, prev[k as keyof typeof prev]])) as never }) },
      });
    },
  });
  return { ...m, conflict, clearConflict: () => setConflict(false) };
}

interface Row {
  id: string;
  number: number;
  subject: string;
  tenant: string;
  priority: string;
  status: string;
  category: string;
  channel: string;
  sla: string;
  slaState: ReturnType<typeof slaState>;
  assigned: string;
  updated: string;
  raw: Ticket;
}

export function SupportDesk() {
  const t = useTranslations('supportDesk');
  const f = useFormatter();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const router = useRouter();
  const { me } = useMe();
  const look = useLookups();
  const q = useTickets();
  const [queue, setQueue] = useState<'open' | 'mine' | 'unassigned' | 'all'>('open');
  const all = useMemo<Row[]>(
    () =>
      (q.data ?? []).map((x) => ({
        id: x.id ?? '',
        number: x.number ?? 0,
        subject: x.subject ?? '',
        tenant: look.tenantName(x.tenant_id),
        priority: x.priority ?? 'p3',
        status: x.status ?? 'open',
        category: x.category ?? 'general',
        channel: x.channel ?? '',
        // tickets without a running SLA sort after every timed one
        sla: slaState(x, now) === 'none' ? '9999-12-31T00:00:00Z' : (x.sla_due_at ?? ''),
        slaState: slaState(x, now),
        assigned: !x.assignee_id ? 'none' : x.assignee_id === me.user.id ? 'me' : 'other',
        updated: x.updated_at ?? '',
        raw: x,
      })),
    [q.data, look, now, me.user.id],
  );
  const rows = all.filter((r) => (queue === 'all' ? true : queue === 'mine' ? r.assigned === 'me' && OPEN_STATUSES.has(r.status) : queue === 'unassigned' ? r.assigned === 'none' && OPEN_STATUSES.has(r.status) : OPEN_STATUSES.has(r.status)));
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const label = (ns: 'status' | 'priority' | 'category' | 'channel', v: string) => (t.has(`${ns}.${v}`) ? t(`${ns}.${v}`) : v);
  const columns = useMemo(
    () => [
      h.accessor('number', { id: 'number', cell: (c) => <span className="font-mono text-xs text-muted-foreground">#{c.getValue()}</span> }),
      h.accessor('subject', {
        id: 'subject',
        cell: (c) => (
          <span className="grid min-w-0">
            <Link href={`/admin/support/${c.row.original.id}`} className="truncate font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link>
            <span className="truncate text-xs text-muted-foreground">{c.row.original.tenant} · {label('category', c.row.original.category)}</span>
          </span>
        ),
      }),
      h.accessor('priority', { id: 'priority', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={PRIORITY_TONE[c.getValue()] ?? 'neutral'}>{label('priority', c.getValue())}</Badge> }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={STATUS_TONE[c.getValue()] ?? 'neutral'}>{label('status', c.getValue())}</Badge> }),
      h.accessor('sla', {
        id: 'sla',
        sortFn: 'datetime',
        cell: (c) => {
          const s = c.row.original.slaState;
          if (s === 'none') return <span className="text-xs text-faint">—</span>;
          return <Countdown to={c.getValue()} overdueLabel={t('breached')} className={cn('whitespace-nowrap text-xs tabular', s === 'breached' ? 'font-medium text-destructive' : s === 'soon' ? 'text-warning' : 'text-muted-foreground')} />;
        },
      }),
      h.accessor('assigned', { id: 'assigned', filterFn: 'inSet', cell: (c) => <span className="text-xs">{t(`assignee.${c.getValue()}`)}</span> }),
      h.accessor('channel', { id: 'channel', cell: (c) => <span className="text-xs text-muted-foreground">{label('channel', c.getValue())}</span> }),
      h.accessor('updated', { id: 'updated', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() || null} mode="relative" className="whitespace-nowrap text-xs text-muted-foreground" /> }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- label derives from t
    [h, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    number: { label: t('cols.number') },
    subject: { label: t('cols.subject'), pinned: true, csv: (r) => r.subject },
    priority: { label: t('cols.priority') },
    status: { label: t('cols.status') },
    sla: { label: t('cols.sla'), csv: (r) => r.raw.sla_due_at ?? '' },
    assigned: { label: t('cols.assignee') },
    channel: { label: t('cols.channel') },
    updated: { label: t('cols.updated') },
  };
  const open = all.filter((r) => OPEN_STATUSES.has(r.status));
  return (
    <div data-testid="support-desk">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('stats.open')} icon={<Inbox />} loading={q.isPending} value={f.number(open.length)} hint={t('stats.openHint', { p1: open.filter((r) => r.priority === 'p1').length })} />
        <Stat label={t('stats.breached')} icon={<AlarmClock />} loading={q.isPending} value={f.number(open.filter((r) => r.slaState === 'breached').length)} hint={t('stats.soon', { n: open.filter((r) => r.slaState === 'soon').length })} emphasis={open.some((r) => r.slaState === 'breached') ? 'danger' : undefined} />
        <Stat label={t('stats.unassigned')} icon={<UserCheck />} loading={q.isPending} value={f.number(open.filter((r) => r.assigned === 'none').length)} hint={t('stats.mine', { n: open.filter((r) => r.assigned === 'me').length })} />
        <Stat label={t('stats.waiting')} icon={<MessageSquare />} loading={q.isPending} value={f.number(open.filter((r) => r.status === 'pending_customer').length)} hint={t('stats.waitingHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="sd"
          defaultSort="sla"
          pageSize={25}
          csvName="watchman-support-tickets"
          searchPlaceholder={t('search')}
          loading={q.isPending}
          error={q.error}
          onRetry={() => void q.refetch()}
          emptyTitle={t(`empty.${queue}`)}
          onRowClick={(r) => router.push(`/admin/support/${r.id}`)}
          toolbar={<SegmentedControl label={t('queue')} value={queue} onValueChange={(v) => setQueue(v as typeof queue)} options={(['open', 'mine', 'unassigned', 'all'] as const).map((v) => ({ value: v, label: t(`queues.${v}`) }))} />}
          facets={[
            { columnId: 'priority', label: t('cols.priority'), options: TICKET_PRIORITIES.map((p) => ({ value: p, label: label('priority', p) })) },
            { columnId: 'status', label: t('cols.status'), options: TICKET_STATUSES.map((s) => ({ value: s, label: label('status', s) })) },
            { columnId: 'assigned', label: t('cols.assignee'), options: (['me', 'other', 'none'] as const).map((s) => ({ value: s, label: t(`assignee.${s}`) })) },
          ]}
        />
      </Card>
    </div>
  );
}

export const replySchema = z.object({ body: z.string().trim().min(2, 'short').max(5000, 'long'), internal: z.boolean() });

export function SupportTicket({ id }: { id: string }) {
  const t = useTranslations('supportDesk');
  const f = useFormatter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const { me, can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:support') && online;
  const look = useLookups();
  const q = useTickets();
  const tk = q.data?.find((x) => x.id === id);
  const comments = useQuery({ queryKey: ['support-ticket-comments', id], queryFn: () => listAll((cursor) => get('/support-ticket-comments', { query: { ticket_id: id, limit: 200, ...(cursor ? { cursor } : {}) } })), refetchInterval: 30_000 });
  const upd = useTicketPatch();
  const form = useForm<z.input<typeof replySchema>>({ resolver: zodResolver(replySchema), defaultValues: { body: '', internal: false } });
  const internal = useWatch({ control: form.control, name: 'internal' });
  const send = useMutation({
    mutationFn: (v: z.output<typeof replySchema>) => post('/support-ticket-comments', { body: { ticket_id: id, tenant_id: tk?.tenant_id ?? undefined, body: v.body, internal: v.internal } }),
    onSuccess: (c) => {
      qc.setQueryData<Comment[]>(['support-ticket-comments', id], (xs) => [...(xs ?? []), c]);
      form.reset({ body: '', internal: form.getValues('internal') });
      toast.success(c.internal ? t('noteAdded') : t('replySent'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  if (q.isPending) return <Skeleton className="h-96" />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!tk) return <EmptyState title={t('notFound')} action={<Link href="/admin/support" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>{t('back')}</Link>} />;
  const label = (ns: 'status' | 'priority' | 'category' | 'channel', v: string | null | undefined) => (v && t.has(`${ns}.${v}`) ? t(`${ns}.${v}`) : (v ?? '—'));
  const who = (c: Comment) => (c.author_id === me.user.id ? t('author.you') : c.internal || (c.author_id && c.author_id === tk.assignee_id) ? t('author.team') : t('author.customer'));
  const sla = slaState(tk);
  const err = form.formState.errors.body;
  return (
    <div data-testid="support-ticket">
      <Link href="/admin/support" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"><ArrowLeft aria-hidden className="size-3.5 rtl:rotate-180" />{t('back')}</Link>
      <PageHeader
        title={tk.subject ?? ''}
        description={<>#{tk.number} · <Link href={`/admin/tenants/${tk.tenant_id}`} className="hover:underline">{look.tenantName(tk.tenant_id)}</Link></>}
        meta={
          <>
            <Badge tone={PRIORITY_TONE[tk.priority ?? ''] ?? 'neutral'}>{label('priority', tk.priority)}</Badge>
            <Badge tone={STATUS_TONE[tk.status ?? ''] ?? 'neutral'}>{label('status', tk.status)}</Badge>
            {sla !== 'none' ? <span className={cn('inline-flex items-center gap-1', sla === 'breached' ? 'text-destructive' : sla === 'soon' ? 'text-warning' : '')}><AlarmClock aria-hidden className="size-3.5" />{t('slaDue')} <Countdown to={tk.sla_due_at} overdueLabel={t('breached')} /></span> : null}
          </>
        }
        actions={<Link href={`/admin/view-as?tenant=${tk.tenant_id}`} className={buttonVariants({ variant: 'secondary', size: 'sm' })}><Eye aria-hidden />{t('viewAs')}</Link>}
      />
      <WriteGuard canWrite={can('admin:support')} className="mb-4" />
      {upd.conflict ? <ConflictNotice className="mb-4" onReload={() => { upd.clearConflict(); void q.refetch(); }} /> : null}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_320px]">
        <div className="grid min-w-0 content-start gap-4">
          <Card className="p-4">
            <p className="whitespace-pre-line text-sm">{tk.description || t('noDescription')}</p>
            <p className="mt-2 text-xs text-faint">{t('openedVia', { channel: label('channel', tk.channel) })} · <Time value={tk.created_at ?? null} /></p>
          </Card>
          <PanelCard title={t('conversation')} icon={<MessageSquare />} query={comments}>
            {(comments.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">{t('noComments')}</p> : (
              <ol className="grid gap-3" aria-label={t('conversation')}>
                {(comments.data ?? []).map((c) => (
                  <li key={c.id} className={cn('rounded-lg border p-3', c.internal ? 'border-gold/40 bg-gold-muted' : c.author_id === me.user.id || c.author_id === tk.assignee_id ? 'border-brand-line bg-accent' : 'border-border bg-surface-2')}>
                    <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-medium">{who(c)}</span>
                      {c.internal ? <Badge size="sm" tone="gold"><Lock aria-hidden className="size-3" />{t('internal')}</Badge> : null}
                      <Time value={c.created_at ?? null} mode="relative" className="text-muted-foreground" />
                    </div>
                    <p className="whitespace-pre-line break-words text-sm">{c.body}</p>
                  </li>
                ))}
              </ol>
            )}
          </PanelCard>
          <Card className="p-4">
            <form noValidate className="grid gap-3" onSubmit={form.handleSubmit((v) => send.mutate(v as z.output<typeof replySchema>))}>
              <SegmentedControl label={t('replyKind')} value={internal ? 'note' : 'reply'} onValueChange={(v) => form.setValue('internal', v === 'note')} options={[{ value: 'reply', label: t('kind.reply') }, { value: 'note', label: t('kind.note') }]} />
              <Field label={internal ? t('kind.note') : t('kind.reply')} hint={internal ? t('noteHint') : t('replyHint')} error={err ? t(`errors.${err.message === 'long' ? 'long' : 'short'}`) : undefined}>
                {(p) => <Textarea {...p} rows={4} {...form.register('body')} disabled={!canWrite} className={cn(internal && 'border-gold/40 bg-gold-muted/50')} />}
              </Field>
              <div className="flex justify-end">
                <Button type="submit" loading={send.isPending} disabled={!canWrite} data-testid="ticket-send">{internal ? t('addNote') : t('sendReply')}</Button>
              </div>
            </form>
          </Card>
        </div>
        <div className="grid content-start gap-4">
          <PanelCard title={t('manage')}>
            <div className="grid gap-3">
              <LabeledControl label={t('cols.status')} htmlFor="tk-status">
                <NativeSelect id="tk-status" value={tk.status ?? 'open'} disabled={!canWrite} onChange={(e) => upd.mutate({ tk, body: { status: e.target.value as (typeof TICKET_STATUSES)[number] } })}>
                  {TICKET_STATUSES.map((s) => <option key={s} value={s}>{label('status', s)}</option>)}
                </NativeSelect>
              </LabeledControl>
              <LabeledControl label={t('cols.priority')} htmlFor="tk-priority">
                <NativeSelect id="tk-priority" value={tk.priority ?? 'p3'} disabled={!canWrite} onChange={(e) => upd.mutate({ tk, body: { priority: e.target.value as (typeof TICKET_PRIORITIES)[number] } })}>
                  {TICKET_PRIORITIES.map((s) => <option key={s} value={s}>{label('priority', s)}</option>)}
                </NativeSelect>
              </LabeledControl>
              <LabeledControl label={t('cols.assignee')} htmlFor="tk-assignee">
                <NativeSelect id="tk-assignee" value={!tk.assignee_id ? '' : tk.assignee_id === me.user.id ? 'me' : 'other'} disabled={!canWrite} onChange={(e) => e.target.value !== 'other' && upd.mutate({ tk, body: { assignee_id: e.target.value === 'me' ? me.user.id : null } })}>
                  <option value="">{t('assignee.none')}</option>
                  <option value="me">{t('assignMe', { name: me.user.full_name })}</option>
                  {tk.assignee_id && tk.assignee_id !== me.user.id ? <option value="other">{t('assignee.other')}</option> : null}
                </NativeSelect>
              </LabeledControl>
            </div>
          </PanelCard>
          <PanelCard title={t('details')}>
            <KeyValues
              cols={1}
              items={[
                { label: t('cols.category'), value: label('category', tk.category) },
                { label: t('cols.channel'), value: label('channel', tk.channel) },
                { label: t('opened'), value: <Time value={tk.created_at ?? null} /> },
                { label: t('cols.updated'), value: <Time value={tk.updated_at ?? null} mode="relative" /> },
                ...(tk.resolved_at ? [{ label: t('resolved'), value: <Time value={tk.resolved_at} /> }] : []),
                ...(tk.related_alert_id ? [{ label: t('relatedAlert'), value: tk.related_alert_id.slice(0, 8), mono: true }] : []),
                { label: t('replies'), value: f.number((comments.data ?? []).filter((c) => !c.internal).length) },
              ]}
            />
          </PanelCard>
        </div>
      </div>
    </div>
  );
}
