'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Clock4, LifeBuoy, MessageSquare, Plus, Send } from 'lucide-react';
import { get, post } from '@/lib/api/client';
import type { SupportTicket } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { DataGrid, gridColumnHelper } from '@/components/ds/data-grid';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Sheet, SheetContent } from '@/components/ds/sheet';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, Skeleton, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { cn } from '@/lib/utils';
import { DefinitionList, SheetBody } from '@/features/dealer-shared/components';
import { useCustomers, useOnline, useTickets } from '@/features/dealer-shared/queries';

const STATUS_TONE: Record<string, 'warning' | 'info' | 'success' | 'neutral'> = { open: 'warning', in_progress: 'info', pending_customer: 'info', resolved: 'success', closed: 'neutral' };
const PRIORITY_TONE: Record<string, 'danger' | 'warning' | 'neutral' | 'info'> = { p1: 'danger', p2: 'warning', p3: 'info', p4: 'neutral' };
const CATEGORIES = ['camera', 'alerts', 'billing', 'account', 'integration', 'bug', 'general'] as const;
const nativeSelect = 'h-9 w-full rounded-md border border-border bg-inset px-2.5 text-[13px] text-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring';
const col = gridColumnHelper<SupportTicket & { customer: string }>();

export function DealerSupport() {
  const t = useTranslations('dealerSupport');
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const router = useRouter();
  const params = useSearchParams();
  const { can } = useMe();
  const q = useTickets();
  const customers = useCustomers();
  const [creating, setCreating] = useState(params.get('new') === '1');
  const selected = params.get('ticket');
  const setSelected = (id: string | null) => router.replace(id ? `/dealer/support?ticket=${id}` : '/dealer/support', { scroll: false });
  const rows = useMemo(() => (q.data ?? []).map((x) => ({ ...x, customer: customers.data?.find((c) => c.id === x.tenant_id)?.name ?? '—' })), [q.data, customers.data]);
  const open = rows.filter((r) => r.status !== 'resolved' && r.status !== 'closed');
  const breached = open.filter((r) => r.sla_due_at && Date.parse(r.sla_due_at) < now);
  const columns = useMemo(
    () => [
      col.accessor((r) => r.number ?? 0, { id: 'number', cell: (c) => <span className="tabular text-faint">#{c.getValue()}</span> }),
      col.accessor((r) => r.subject ?? '', { id: 'subject', cell: (c) => <span className="line-clamp-2 font-medium">{c.getValue()}</span> }),
      col.accessor('customer', { id: 'customer', filterFn: 'inSet' }),
      col.accessor((r) => r.priority ?? 'p3', { id: 'priority', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={PRIORITY_TONE[c.getValue()] ?? 'neutral'}>{t(`priorities.${c.getValue()}`)}</Badge> }),
      col.accessor((r) => r.status ?? 'open', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={STATUS_TONE[c.getValue()] ?? 'neutral'}>{t.has(`statuses.${c.getValue()}`) ? t(`statuses.${c.getValue()}`) : c.getValue()}</Badge> }),
      col.accessor((r) => r.sla_due_at ?? '', { id: 'sla', cell: (c) => { const v = c.getValue(); const late = v && Date.parse(v) < now && !['resolved', 'closed'].includes(c.row.original.status ?? ''); return v ? <span className={cn('text-xs', late && 'font-medium text-destructive')}>{late ? t('slaBreached') : <Time value={v} mode="relative" />}</span> : <span className="text-faint">—</span>; } }),
      col.accessor((r) => r.updated_at ?? '', { id: 'updated', cell: (c) => <Time value={c.getValue() || null} mode="relative" /> }),
    ],
    [t, now],
  );
  const ticket = rows.find((r) => r.id === selected);
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={can('support:create') ? <Button size="sm" onClick={() => setCreating(true)} data-testid="ticket-new"><Plus aria-hidden /> {t('new')}</Button> : undefined} />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Stat className="overflow-hidden" label={t('kpi.open')} value={open.length} icon={<LifeBuoy />} loading={q.isPending} />
        <Stat className="overflow-hidden" label={t('kpi.breached')} value={breached.length} icon={<Clock4 />} loading={q.isPending} emphasis={breached.length ? 'danger' : undefined} hint={t('kpi.breachedHint')} />
        <Stat className="overflow-hidden col-span-2 lg:col-span-1" label={t('kpi.waiting')} value={rows.filter((r) => r.status === 'pending_customer').length} icon={<MessageSquare />} loading={q.isPending} hint={t('kpi.waitingHint')} />
      </section>
      <DataGrid
        data={rows}
        columns={columns}
        getRowId={(r) => r.id ?? ''}
        label={t('title')}
        urlKey="tk"
        csvName="tickets"
        defaultSort="-updated"
        loading={q.isPending}
        error={q.error && !q.data ? q.error : undefined}
        onRetry={() => void q.refetch()}
        emptyTitle={t('empty')}
        emptyDescription={t('emptyHint')}
        onRowClick={(r) => setSelected(r.id ?? null)}
        info={{ number: { label: t('cols.number'), pinned: true }, subject: { label: t('cols.subject'), pinned: true }, customer: { label: t('cols.customer') }, priority: { label: t('cols.priority') }, status: { label: t('cols.status') }, sla: { label: t('cols.sla') }, updated: { label: t('cols.updated') } }}
        facets={[
          { columnId: 'status', label: t('cols.status'), options: ['open', 'in_progress', 'pending_customer', 'resolved', 'closed'].map((s) => ({ value: s, label: t(`statuses.${s}`) })) },
          { columnId: 'priority', label: t('cols.priority'), options: ['p1', 'p2', 'p3', 'p4'].map((s) => ({ value: s, label: t(`priorities.${s}`) })) },
          { columnId: 'customer', label: t('cols.customer'), options: (customers.data ?? []).map((c) => ({ value: c.name ?? '', label: c.name ?? '' })) },
        ]}
      />
      <Sheet open={creating} onOpenChange={setCreating}>
        <SheetContent title={t('new')} description={t('newHint')}>
          <SheetBody><NewTicket defaultTenant={params.get('tenant') ?? ''} onDone={(id) => { setCreating(false); setSelected(id); }} /></SheetBody>
        </SheetContent>
      </Sheet>
      <Sheet open={Boolean(selected)} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent title={ticket ? `#${ticket.number} ${ticket.subject ?? ''}` : t('ticket')} description={ticket?.customer}>
          <SheetBody>{ticket ? <TicketThread ticket={ticket} /> : q.isPending ? <Skeleton className="h-40" /> : <EmptyState compact title={t('notFound')} />}</SheetBody>
        </SheetContent>
      </Sheet>
    </>
  );
}

const ticketSchema = z.object({ tenant_id: z.string().uuid('required'), subject: z.string().trim().min(3, 'min').max(300, 'max'), category: z.enum(CATEGORIES), priority: z.enum(['p1', 'p2', 'p3', 'p4']), details: z.string().max(4000, 'max') });

function NewTicket({ defaultTenant, onDone }: { defaultTenant: string; onDone: (id: string) => void }) {
  const t = useTranslations('dealerSupport');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const online = useOnline();
  const customers = useCustomers();
  type V = z.infer<typeof ticketSchema>;
  const form = useForm<V>({ resolver: zodResolver(ticketSchema) as never, defaultValues: { tenant_id: defaultTenant, subject: '', category: 'camera', priority: 'p3', details: '' } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: async (v: V) => {
      const tk = await post('/support-tickets', { body: { tenant_id: v.tenant_id, subject: v.subject, category: v.category, priority: v.priority, channel: 'web' } });
      if (v.details.trim()) await post('/support-ticket-comments', { body: { ticket_id: tk.id ?? '', body: v.details.trim() } }).catch(() => null);
      return tk;
    },
    onSuccess: (tk) => {
      void qc.invalidateQueries({ queryKey: ['support-tickets'] });
      toast.success(t('created', { number: tk.number ?? '' }));
      onDone(tk.id ?? '');
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const err = (k: keyof V) => (e[k] ? tv(String(e[k]?.message ?? 'required')) : undefined);
  return (
    <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
      <Field label={t('form.customer')} error={err('tenant_id')}>{(p) => <select {...p} className={nativeSelect} {...form.register('tenant_id')}><option value="">{t('form.choose')}</option>{(customers.data ?? []).map((c) => <option key={c.id} value={c.id ?? ''}>{c.name}</option>)}</select>}</Field>
      <Field label={t('form.subject')} error={err('subject')}>{(p) => <Input {...p} {...form.register('subject')} />}</Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('form.category')}>{(p) => <select {...p} className={nativeSelect} {...form.register('category')}>{CATEGORIES.map((c) => <option key={c} value={c}>{t(`categories.${c}`)}</option>)}</select>}</Field>
        <Field label={t('form.priority')} hint={t('form.priorityHint')}>{(p) => <select {...p} className={nativeSelect} {...form.register('priority')}>{(['p1', 'p2', 'p3', 'p4'] as const).map((c) => <option key={c} value={c}>{t(`priorities.${c}`)}</option>)}</select>}</Field>
      </div>
      <Field label={t('form.details')} error={err('details')} hint={t('form.detailsHint')}>{(p) => <Textarea {...p} rows={4} {...form.register('details')} />}</Field>
      <p className="text-xs text-faint">{t('form.onBehalf')}</p>
      <div className="text-end"><Button type="submit" loading={m.isPending} disabled={!online} data-testid="ticket-save">{t('form.submit')}</Button></div>
    </form>
  );
}

function TicketThread({ ticket }: { ticket: SupportTicket & { customer: string } }) {
  const t = useTranslations('dealerSupport');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const { me, can } = useMe();
  const online = useOnline();
  const [body, setBody] = useState('');
  const q = useQuery({ queryKey: ['support-ticket-comments', ticket.id], queryFn: () => get('/support-ticket-comments', { query: { ticket_id: ticket.id ?? '' } }), select: (p) => p.items });
  const m = useMutation({
    mutationFn: () => post('/support-ticket-comments', { body: { ticket_id: ticket.id ?? '', body: body.trim() } }),
    onSuccess: () => { setBody(''); void qc.invalidateQueries({ queryKey: ['support-ticket-comments', ticket.id] }); void qc.invalidateQueries({ queryKey: ['support-tickets'] }); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const closed = ticket.status === 'closed';
  return (
    <div className="grid gap-4">
      <DefinitionList items={[
        { label: t('cols.status'), value: <Badge size="sm" tone={STATUS_TONE[ticket.status ?? 'open'] ?? 'neutral'}>{t.has(`statuses.${ticket.status}`) ? t(`statuses.${ticket.status}`) : ticket.status}</Badge> },
        { label: t('cols.priority'), value: t(`priorities.${ticket.priority ?? 'p3'}`) },
        { label: t('form.category'), value: t.has(`categories.${ticket.category}`) ? t(`categories.${ticket.category}`) : ticket.category },
        { label: t('cols.sla'), value: ticket.sla_due_at ? <Time value={ticket.sla_due_at} /> : null },
      ]} />
      <section aria-label={t('thread')} className="grid gap-2">
        {q.isPending ? <Skeleton className="h-24" /> : q.error ? <ErrorState compact error={q.error} onRetry={() => void q.refetch()} /> : (q.data ?? []).length === 0 ? <p className="text-xs text-faint">{t('noComments')}</p> : (q.data ?? []).map((c) => (
          <article key={c.id} className={cn('rounded-lg border px-3 py-2 text-[13px]', c.author_id === me.user.id ? 'border-brand-line bg-accent/40' : 'border-border bg-surface-2')}>
            <p className="mb-1 flex justify-between gap-2 text-2xs text-faint"><span>{c.author_id === me.user.id ? t('you') : t('watchman')}</span><Time value={c.created_at ?? null} mode="relative" /></p>
            <p className="whitespace-pre-line break-words">{c.body}</p>
          </article>
        ))}
      </section>
      {closed ? <p className="text-xs text-muted-foreground">{t('closedNote')}</p> : can('support:create') ? (
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (body.trim()) m.mutate(); }}>
          <Textarea aria-label={t('reply')} rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t('replyPlaceholder')} />
          <div className="text-end"><Button size="sm" type="submit" loading={m.isPending} disabled={!body.trim() || !online}><Send aria-hidden /> {t('send')}</Button></div>
        </form>
      ) : null}
    </div>
  );
}
