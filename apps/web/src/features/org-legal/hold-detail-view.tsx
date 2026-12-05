'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Gavel, Pencil, ShieldOff, Unlock } from 'lucide-react';
import { api, patch } from '@/lib/api/client';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { ConfirmDialog } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { useErrorMessage } from '@/components/ds/states';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { toast } from '@/components/ds/toast';
import { useActionLabel } from '@/features/org-audit/action-labels';
import { useLegalHold, type LegalHold } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, ConflictNotice, DetailList, DetailSkeleton, GatedButton, IdChip, isConflict, useEnumLabel, useFieldError } from '@/features/org-shared/ui';
import { HoldBadge, isActive, useHoldTarget } from './shared';

const caseSchema = z.object({ case_ref: z.string().trim().max(100, 'max') });

export function LegalHoldDetailView({ id }: { id: string }) {
  const t = useTranslations('legalHolds.detail');
  const scopeLabel = useEnumLabel('legalHolds.scope');
  const actionLabel = useActionLabel();
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fe = useFieldError();
  const gate = useWriteGate('legal_hold:manage');
  const hold = useLegalHold(id);
  const target = useHoldTarget();
  const history = useQuery({
    queryKey: ['audit-logs', 'list', { resource_type: 'legal_holds', resource_id: id }],
    queryFn: () => api.audit({ resource_type: 'legal_holds', resource_id: id }),
    select: (p) => p.items,
    enabled: can('audit:read'),
  });
  const [releasing, setReleasing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [conflict, setConflict] = useState(false);
  const form = useForm<{ case_ref: string }>({ resolver: zodResolver(caseSchema), values: { case_ref: hold.data?.case_ref ?? '' } });

  const update = useMutation({
    mutationFn: (body: { released?: true; case_ref?: string }) => patch('/legal-holds/{id}', { params: { id }, body, headers: hold.data?.updated_at ? { 'If-Match': hold.data.updated_at } : {} }),
    onSuccess: (h: LegalHold, body) => {
      qc.setQueryData(['legal-holds', id], h);
      void qc.invalidateQueries({ queryKey: ['legal-holds', 'list'] });
      void qc.invalidateQueries({ queryKey: ['audit-logs', 'list'] });
      setConflict(false);
      setEditing(false);
      toast.success(body.released ? t('releasedToast') : t('saved'));
    },
    onError: (e) => {
      if (isConflict(e)) setConflict(true);
      else toast.error(errMsg(e));
    },
  });

  if (!hold.data) return hold.isPending ? <DetailSkeleton /> : <ApiErrorState error={hold.error} onRetry={() => void hold.refetch()} />;
  const h = hold.data;
  const active = isActive(h);
  const canManage = can('legal_hold:manage') && active;

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/legal-holds">{t('back')}</BackLink>
        <PageHeader
          title={h.case_ref || t('untitled')}
          description={`${scopeLabel(h.scope)} · ${target(h)}`}
          meta={<HoldBadge hold={h} />}
          actions={
            canManage ? (
              <GatedButton gate={gate} variant="destructive" onClick={() => setReleasing(true)} data-testid="release-hold">
                <Unlock aria-hidden />
                {t('release')}
              </GatedButton>
            ) : null
          }
        />
      </div>
      {conflict ? (
        <ConflictNotice
          onReload={() => {
            setConflict(false);
            void hold.refetch();
          }}
        />
      ) : null}
      {active ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">
          <ShieldOff className="size-4 shrink-0" aria-hidden />
          <span>{t('effect')}</span>
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[1fr_22rem] [&>*]:min-w-0">
        <div className="grid content-start gap-5">
          <Card>
            <CardHeader title={t('details')} />
            <CardContent className="grid gap-4">
              <DetailList
                cols={2}
                items={[
                  { label: t('scope'), value: scopeLabel(h.scope) },
                  { label: t('covers'), value: h.scope === 'staff' && h.staff_id ? <Link href={`/staff/${h.staff_id}`} className="text-primary hover:underline">{target(h)}</Link> : target(h) },
                  { label: t('window'), value: h.from_ts || h.to_ts ? <span className="tabular"><Time value={h.from_ts} mode="date" /> – <Time value={h.to_ts} mode="date" /></span> : t('noWindow') },
                  { label: t('placed'), value: <Time value={h.created_at} /> },
                  h.released_at ? { label: t('releasedAt'), value: <Time value={h.released_at} /> } : null,
                  { label: t('id'), value: <IdChip value={h.id} /> },
                ]}
              />
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">{t('reason')}</p>
                <p className="whitespace-pre-wrap rounded-lg bg-surface-2 p-3 text-[13px]">{h.reason}</p>
              </div>
              {h.scope === 'records' && h.record_ids?.length ? (
                <div>
                  <p className="mb-1 text-xs font-medium text-muted-foreground">{t('records')}</p>
                  <ul className="flex flex-wrap gap-1.5">{h.record_ids.map((r) => <li key={r}><IdChip value={r} /></li>)}</ul>
                </div>
              ) : null}
            </CardContent>
          </Card>
          {can('audit:read') ? (
            <Card>
              <CardHeader title={t('history')} />
              <CardContent>
                {history.data?.length ? (
                  <Timeline label={t('history')}>
                    {history.data.map((a, i, all) => (
                      <TimelineItem key={a.id} icon={a.action === 'legal_hold.release' ? <Unlock /> : <Gavel />} tone={a.action === 'legal_hold.release' ? 'success' : 'warning'} title={actionLabel(a.action)} meta={<Time value={a.occurred_at} />} last={i === all.length - 1}>
                        <Link href={`/audit/${a.id}`} className="hover:underline">{t('openAudit')}</Link>
                      </TimelineItem>
                    ))}
                  </Timeline>
                ) : history.isPending ? (
                  <p className="text-xs text-faint">…</p>
                ) : (
                  <p className="text-xs text-faint">{t('noHistory')}</p>
                )}
              </CardContent>
            </Card>
          ) : null}
        </div>
        <aside className="grid content-start gap-5">
          <Card>
            <CardHeader
              title={t('caseRef')}
              description={t('caseRefHint')}
              actions={canManage && !editing ? <Button size="xs" variant="ghost" onClick={() => setEditing(true)} disabled={!gate.allowed}><Pencil aria-hidden />{t('edit')}</Button> : null}
            />
            <CardContent>
              {editing ? (
                <form noValidate className="grid gap-3" onSubmit={form.handleSubmit((v) => update.mutate({ case_ref: v.case_ref.trim() }))}>
                  <Field label={t('caseRef')} error={fe(form.formState.errors.case_ref)}>{(p) => <Input {...p} {...form.register('case_ref')} />}</Field>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>{t('cancel')}</Button>
                    <Button type="submit" size="sm" loading={update.isPending}>{t('save')}</Button>
                  </div>
                </form>
              ) : (
                <p className="text-[13px] font-medium">{h.case_ref || '—'}</p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('blocks')} />
            <CardContent>
              <ul className="grid list-disc gap-1 ps-4 text-xs text-muted-foreground">
                <li>{t('blocksRetention')}</li>
                <li>{t('blocksErasure')}</li>
                <li>{t('blocksExport')}</li>
              </ul>
            </CardContent>
          </Card>
        </aside>
      </div>

      <ConfirmDialog
        open={releasing}
        onOpenChange={setReleasing}
        title={t('releaseTitle')}
        description={t('releaseBody')}
        confirmLabel={t('release')}
        confirmText={t('releasePhrase')}
        tone="danger"
        onConfirm={async () => {
          await update.mutateAsync({ released: true }).catch(() => undefined);
        }}
      />
    </div>
  );
}
