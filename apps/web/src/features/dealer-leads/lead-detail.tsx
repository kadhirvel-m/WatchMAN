'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { CalendarClock, CircleDot, Mail, MessageCircle, Pencil, Phone, Plus, RefreshCcw, Store, Trash2, XCircle } from 'lucide-react';
import { ApiError, get, patch } from '@/lib/api/client';
import { DEALER_LEAD_STATUSES, type DealerLead, type DealerLeadStatus } from '@/lib/api/types';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { Stepper } from '@/components/ds/progress';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { toast } from '@/components/ds/toast';
import { cn, formatPaise } from '@/lib/utils';
import { DefinitionList } from '@/features/dealer-shared/components';
import { LEAD_TONE, OPEN_STAGES, PER_CAMERA_PAISE, followUpState, leadStatus } from '@/features/dealer-shared/model';
import { useLeads, useOnline } from '@/features/dealer-shared/queries';
import { LeadForm, leadBody, valuesOf, type LeadValues } from './lead-form';
import { useDeleteLead, useUpdateLead } from './lead-mutations';

export function LeadDetail({ id }: { id: string }) {
  const t = useTranslations('leads');
  const td = useTranslations('dealer');
  const locale = useLocale();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const router = useRouter();
  const { can } = useMe();
  const online = useOnline();
  const writable = can('dealer:onboard') && online;
  const q = useQuery({ queryKey: ['dealer-leads', 'one', id], queryFn: () => get('/dealer-leads/{id}', { params: { id } }), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2 });
  const all = useLeads();
  const update = useUpdateLead();
  const remove = useDeleteLead(() => router.push('/dealer/leads'));
  const [tab, setTab] = useState('overview');

  if (q.isPending) {
    return (
      <LoadingRegion>
        <Skeleton className="mb-3 h-4 w-40" />
        <Skeleton className="mb-6 h-8 w-72" />
        <div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-64 rounded-xl lg:col-span-2" /><Skeleton className="h-64 rounded-xl" /></div>
      </LoadingRegion>
    );
  }
  if (q.error && !q.data) {
    if (q.error instanceof ApiError && q.error.status === 404) {
      return <EmptyState icon={<XCircle />} title={t('notFound')} description={t('notFoundHint')} action={<Link href="/dealer/leads" className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{td('leadsTitle')}</Link>} />;
    }
    return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  }
  const lead = q.data;
  const status = leadStatus(lead);
  const closed = status === 'won' || status === 'lost';
  const fu = followUpState(lead, now);
  const stageIdx = status === 'won' ? OPEN_STAGES.length : (OPEN_STAGES as readonly string[]).indexOf(status);
  const phone = lead.phone_e164 ?? '';

  return (
    <>
      <Breadcrumbs label={t('breadcrumb')} items={[{ label: td('leadsTitle'), href: '/dealer/leads' }, { label: lead.business_name ?? '' }]} className="mb-2" />
      <PageHeader
        title={lead.business_name}
        description={[lead.contact_name, lead.city, td(`leadVerticals.${lead.vertical === 'logistics' || lead.vertical === 'other' ? lead.vertical : 'jewellery'}`)].filter(Boolean).join(' · ')}
        meta={<Badge tone={LEAD_TONE[status]}>{td(`leadStatuses.${status}`)}</Badge>}
        actions={
          <>
            {phone ? <a href={`tel:${phone}`} className={buttonVariants({ variant: 'secondary', size: 'sm' })}><Phone aria-hidden /> {t('call')}</a> : null}
            {phone ? <a href={`https://wa.me/${phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm' })}><MessageCircle aria-hidden /> {t('whatsapp')}</a> : null}
            {lead.email ? <a href={`mailto:${lead.email}`} className={buttonVariants({ variant: 'secondary', size: 'sm' })}><Mail aria-hidden /> {t('email')}</a> : null}
            {status !== 'lost' && can('dealer:onboard') ? (
              lead.converted_tenant_id ? (
                <Link href={`/dealer/customers/${lead.converted_tenant_id}`} className={buttonVariants({ size: 'sm' })}><Store aria-hidden /> {t('openCustomer')}</Link>
              ) : (
                <Link href={`/dealer/onboard?lead=${lead.id}`} className={buttonVariants({ size: 'sm' })} data-testid="lead-convert"><Plus aria-hidden /> {t('convert')}</Link>
              )
            ) : null}
          </>
        }
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label={t('tabsLabel')}>
          <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
          <TabsTrigger value="edit" disabled={!can('dealer:onboard')}>{t('tabs.edit')}</TabsTrigger>
          <TabsTrigger value="activity">{t('tabs.activity')}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title={t('progressTitle')} description={closed ? undefined : t('progressHint')} />
              <CardContent className="grid gap-5">
                {status === 'lost' ? (
                  <p role="status" className="rounded-md border border-destructive/30 bg-destructive-muted px-3 py-2 text-[13px] text-destructive">{t('lostBecause', { reason: lead.lost_reason ?? '—' })}</p>
                ) : (
                  <Stepper label={t('progressTitle')} current={stageIdx} steps={[...OPEN_STAGES, 'won' as const].map((s) => ({ id: s, label: td(`leadStatuses.${s}`) }))} />
                )}
                {!closed && writable ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {DEALER_LEAD_STATUSES.filter((s) => s !== status && s !== 'lost').map((s) => (
                      <Button key={s} size="xs" variant={s === 'won' ? 'primary' : 'secondary'} loading={update.isPending && update.variables?.body.status === s} onClick={() => update.mutate({ id, body: { status: s as DealerLeadStatus }, prev: { status } })}>
                        {t('moveTo', { stage: td(`leadStatuses.${s}`) })}
                      </Button>
                    ))}
                    <ConfirmDialog
                      trigger={<Button size="xs" variant="destructive-outline">{td('markLost')}</Button>}
                      title={td('markLostTitle', { name: lead.business_name ?? '' })}
                      description={td('markLostHint')}
                      confirmLabel={td('markLost')}
                      requireReason
                      onConfirm={({ reason }) => update.mutateAsync({ id, body: { status: 'lost', lost_reason: reason }, prev: { status } })}
                    />
                  </div>
                ) : null}
                {status === 'lost' && writable ? (
                  <div><Button size="xs" variant="secondary" onClick={() => update.mutate({ id, body: { status: 'contacted', lost_reason: null }, prev: { status: 'lost', lost_reason: lead.lost_reason ?? null } })}><RefreshCcw aria-hidden /> {t('reopen')}</Button></div>
                ) : null}
                <DefinitionList
                  items={[
                    { label: td('contactName'), value: lead.contact_name },
                    { label: td('phone'), value: phone ? <span className="tabular">{phone}</span> : null },
                    { label: t('emailLabel'), value: lead.email },
                    { label: td('city'), value: lead.city },
                    { label: td('estCameras'), value: lead.est_cameras ?? null },
                    { label: td('leadSource'), value: td(`leadSources.${lead.source ?? 'other'}`) },
                    { label: td('notes'), value: lead.notes ? <span className="whitespace-pre-line">{lead.notes}</span> : null, wide: true },
                  ]}
                />
              </CardContent>
            </Card>
            <div className="grid min-w-0 content-start gap-4">
              <Card>
                <CardHeader title={t('followUp')} icon={<CalendarClock />} />
                <CardContent className="grid gap-3">
                  {fu === 'none' ? (
                    <p className="text-[13px] text-muted-foreground">{t('noFollowUp')}</p>
                  ) : (
                    <p className={cn('text-[13px]', fu === 'overdue' && 'font-medium text-destructive', fu === 'today' && 'text-warning')}>
                      {t(`due.${fu}`)} · <Time value={lead.next_follow_up_at} />
                    </p>
                  )}
                  {!closed && writable ? (
                    <div className="flex flex-wrap gap-2">
                      {[1, 3, 7].map((d) => (
                        <Button key={d} size="xs" variant="secondary" onClick={() => update.mutate({ id, body: { next_follow_up_at: new Date(now + d * 86_400_000).toISOString() }, prev: { next_follow_up_at: lead.next_follow_up_at ?? null } })}>
                          {t('snooze', { days: d })}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
              <Card>
                <CardHeader title={t('valueTitle')} />
                <CardContent>
                  <p className="tabular text-2xl font-semibold">{formatPaise((lead.est_cameras ?? 0) * PER_CAMERA_PAISE, locale)}<span className="text-xs font-normal text-faint"> {t('perMonth')}</span></p>
                  <p className="mt-1 text-xs text-muted-foreground">{t('valueHint', { count: lead.est_cameras ?? 0 })}</p>
                </CardContent>
              </Card>
              {can('dealer:onboard') ? (
                <ConfirmDialog
                  trigger={<Button variant="destructive-outline" size="sm" disabled={!online} className="justify-self-start"><Trash2 aria-hidden /> {td('deleteLead', { name: '' }).trim()}</Button>}
                  title={td('deleteLead', { name: lead.business_name ?? '' })}
                  description={t('deleteTyped')}
                  confirmLabel={t('deleteConfirm')}
                  destructive
                  confirmPhrase="DELETE"
                  onConfirm={() => remove.mutateAsync(lead)}
                />
              ) : null}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="edit">
          <EditLead lead={lead} existing={all.data ?? []} disabled={!writable} onSaved={() => setTab('overview')} />
        </TabsContent>

        <TabsContent value="activity">
          <Card>
            <CardContent className="pt-5">
              <Timeline label={t('tabs.activity')}>
                {lead.status === 'lost' ? <TimelineItem icon={<XCircle />} tone="danger" title={t('activity.lost', { reason: lead.lost_reason ?? '—' })} meta={<Time value={lead.updated_at} />} /> : null}
                {lead.status === 'won' ? <TimelineItem icon={<Store />} tone="success" title={t('activity.won')} meta={<Time value={lead.updated_at} />} /> : null}
                {lead.updated_at && lead.updated_at !== lead.created_at && lead.status !== 'lost' && lead.status !== 'won' ? <TimelineItem icon={<Pencil />} tone="brand" title={t('activity.updated', { stage: td(`leadStatuses.${status}`) })} meta={<Time value={lead.updated_at} />} /> : null}
                <TimelineItem icon={<CircleDot />} title={t('activity.created', { source: td(`leadSources.${lead.source ?? 'other'}`) })} meta={<Time value={lead.created_at} />} last />
              </Timeline>
              <p className="mt-4 text-xs text-faint">{t('activity.auditNote')}</p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}

/** Edit with a stale-version check: if the lead changed on the server since it was loaded, ask before overwriting. */
function EditLead({ lead, existing, disabled, onSaved }: { lead: DealerLead; existing: readonly DealerLead[]; disabled: boolean; onSaved: () => void }) {
  const t = useTranslations('leads');
  const tc = useTranslations('common');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const [base, setBase] = useState(lead.updated_at ?? '');
  const [conflict, setConflict] = useState<{ values: LeadValues; server: DealerLead } | null>(null);
  const [pending, setPending] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const save = async (v: LeadValues, force = false) => {
    setPending(true);
    try {
      if (!force) {
        const server = await get('/dealer-leads/{id}', { params: { id: lead.id ?? '' } });
        if ((server.updated_at ?? '') !== base) {
          setConflict({ values: v, server });
          return;
        }
      }
      const saved = await patch('/dealer-leads/{id}', { params: { id: lead.id ?? '' }, body: leadBody(v, true) });
      qc.setQueryData(['dealer-leads', 'one', lead.id], saved);
      setBase(saved.updated_at ?? '');
      void qc.invalidateQueries({ queryKey: ['dealer-leads'] });
      setConflict(null);
      toast.success(t('saved'));
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) {
        const server = await get('/dealer-leads/{id}', { params: { id: lead.id ?? '' } }).catch(() => null);
        if (server) setConflict({ values: v, server });
      } else toast.error(errMsg(e));
    } finally {
      setPending(false);
    }
  };
  return (
    <Card>
      <CardContent className="pt-5">
        {conflict ? (
          <div role="alert" data-testid="lead-conflict" className="mb-4 grid gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2.5 text-[13px] text-warning">
            <p className="font-medium">{t('conflictTitle')}</p>
            <p className="text-xs">{t('conflictHint', { stage: conflict.server.status ?? '' })} <Time value={conflict.server.updated_at} mode="relative" /></p>
            <div className="flex flex-wrap gap-2">
              <Button size="xs" variant="secondary" onClick={() => { qc.setQueryData(['dealer-leads', 'one', lead.id], conflict.server); setBase(conflict.server.updated_at ?? ''); setConflict(null); setFormKey((k) => k + 1); }}>{t('useServer')}</Button>
              <Button size="xs" onClick={() => void save(conflict.values, true)}>{t('keepMine')}</Button>
            </div>
          </div>
        ) : null}
        <LeadForm key={formKey} initial={valuesOf(lead)} existing={existing} exceptId={lead.id ?? undefined} submitLabel={tc('save')} pending={pending} disabled={disabled} onSubmit={(v) => void save(v)} />
      </CardContent>
    </Card>
  );
}
