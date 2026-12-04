'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Check, Clock, MapPin, Network, ShieldAlert, X } from 'lucide-react';
import { ApiError, get, patch } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { SegmentedControl } from '@/components/ds/tabs';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, Skeleton } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { ConflictNotice, ReasonDialog, WriteGuard, useOnline } from '@/features/admin-shared/components';
import { useLookups } from '@/features/admin-shared/queries';

type CrimeAlert = ResponseOf<'/admin/crime-alerts', 'get'>['items'][number];
export const CRIME_STATUSES = ['pending', 'published', 'rejected', 'expired'] as const;
type Status = (typeof CRIME_STATUSES)[number];
const TONE: Record<Status, 'warning' | 'success' | 'danger' | 'neutral'> = { pending: 'warning', published: 'success', rejected: 'danger', expired: 'neutral' };
const KEY = ['admin', 'crime-alerts'] as const;
/** Indian registration plate (old and BH series), used to flag posts that name a vehicle. */
export const PLATE_RE = /^([A-Z]{2}\s?\d{1,2}\s?[A-Z]{0,3}\s?\d{3,4}|\d{2}\s?BH\s?\d{4}\s?[A-Z]{1,2})$/;
/** Phone numbers or e-mails in a post are personal data that must not be published. */
export const PII_RE = /(\+91[\s-]?)?[6-9]\d{9}\b|[\w.+-]+@[\w-]+\.[\w.]+/;

export function CrimeModeration() {
  const t = useTranslations('crimeModeration');
  const f = useFormatter();
  const qc = useQueryClient();
  const { can } = useMe();
  const online = useOnline();
  const canWrite = can('admin:emergency') && online;
  const look = useLookups();
  const [status, setStatus] = useState<Status | 'all'>('pending');
  const q = useQuery({ queryKey: KEY, queryFn: async () => (await get('/admin/crime-alerts')).items, refetchInterval: 30_000 });
  const [conflict, setConflict] = useState(false);
  const moderate = useMutation({
    mutationFn: ({ a, to, note }: { a: CrimeAlert; to: Exclude<Status, 'pending'>; note: string }) => patch('/admin/crime-alerts/{id}', { params: { id: a.id }, body: { status: to, ...(note ? { note } : {}) }, headers: { 'If-Match': a.created_at } } as never),
    onMutate: async ({ a, to }) => {
      await qc.cancelQueries({ queryKey: KEY });
      const prev = qc.getQueryData<CrimeAlert[]>(KEY);
      qc.setQueryData<CrimeAlert[]>(KEY, (xs) => xs?.map((x) => (x.id === a.id ? { ...x, status: to } : x)));
      return { prev };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(KEY, ctx?.prev);
      if (e instanceof ApiError && e.status === 412) setConflict(true);
    },
    onSuccess: (_r, { to }) => toast.success(t(`done.${to}`)),
  });
  const all = q.data ?? [];
  const rows = all.filter((a) => status === 'all' || a.status === status).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const count = (s: Status) => all.filter((a) => a.status === s).length;
  return (
    <div data-testid="crime-moderation">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <WriteGuard canWrite={can('admin:emergency')} className="mb-4" />
      {conflict ? <ConflictNotice className="mb-4" onReload={() => { setConflict(false); void q.refetch(); }} /> : null}
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('stats.pending')} icon={<ShieldAlert />} loading={q.isPending} value={f.number(count('pending'))} hint={t('stats.pendingHint')} emphasis={count('pending') > 0 ? 'warning' : undefined} />
        <Stat label={t('stats.published')} icon={<Network />} loading={q.isPending} value={f.number(count('published'))} hint={t('stats.publishedHint')} />
        <Stat label={t('stats.rejected')} icon={<X />} loading={q.isPending} value={f.number(count('rejected'))} />
        <Stat label={t('stats.expired')} icon={<Clock />} loading={q.isPending} value={f.number(count('expired'))} />
      </section>
      <p className="mb-4 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t('policy')}</p>
      <div className="mb-3">
        <SegmentedControl label={t('show')} value={status} onValueChange={(v) => setStatus(v as typeof status)} options={[...CRIME_STATUSES, 'all' as const].map((s) => ({ value: s, label: `${t(`status.${s}`)}${s !== 'all' ? ` (${f.number(count(s))})` : ''}` }))} />
      </div>
      {q.isPending ? <Skeleton className="h-64" /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : rows.length === 0 ? <Card><EmptyState title={t(`empty.${status}`)} /></Card> : (
        <ul className="grid grid-cols-1 gap-3 xl:grid-cols-2" aria-label={t('posts')}>
          {rows.map((a) => {
            const pii = PII_RE.test(`${a.title} ${a.body}`);
            const badPlates = a.plates.filter((p) => !PLATE_RE.test(p.toUpperCase()));
            return (
              <li key={a.id}>
                <Card className="grid h-full gap-3 p-4" data-testid="crime-post">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold">{a.title}</h2>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        <span>{a.author_masked}</span>
                        {a.tenant_id ? <span>· {look.tenantName(a.tenant_id)}</span> : null}
                        {a.district ? <span className="inline-flex items-center gap-0.5"><MapPin aria-hidden className="size-3" />{a.district}</span> : null}
                      </p>
                    </div>
                    <Badge tone={TONE[a.status]}>{t(`status.${a.status}`)}</Badge>
                  </div>
                  <p className="whitespace-pre-line break-words text-sm">{a.body}</p>
                  {a.plates.length ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs text-muted-foreground">{t('plates')}</span>
                      {a.plates.map((p) => <span key={p} className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{p}</span>)}
                    </div>
                  ) : null}
                  {a.stills.length ? (
                    <div className="flex gap-2">
                      {a.stills.map((s, i) => (
                        // eslint-disable-next-line @next/next/no-img-element -- redacted stills are data/blob URLs from the API
                        <img key={i} src={s} alt={t('still', { n: i + 1 })} className="h-20 w-32 rounded-md border border-border object-cover" />
                      ))}
                    </div>
                  ) : null}
                  {pii || badPlates.length ? (
                    <ul className="grid gap-1 rounded-md border border-warning/40 bg-warning-bg px-3 py-2 text-xs text-warning">
                      {pii ? <li>{t('flags.pii')}</li> : null}
                      {badPlates.length ? <li>{t('flags.plate', { plates: badPlates.join(', ') })}</li> : null}
                    </ul>
                  ) : null}
                  <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                    <span>
                      {a.occurred_at ? <>{t('seen')} <Time value={a.occurred_at} mode="relative" /> · </> : null}
                      {t('expires')} <Time value={a.expires_at} mode="date" />
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {a.status === 'pending' ? (
                        <>
                          <ReasonDialog
                            trigger={<Button size="sm" variant="secondary" disabled={!canWrite}><X aria-hidden />{t('reject')}</Button>}
                            title={t('rejectTitle')}
                            description={a.title}
                            confirmLabel={t('reject')}
                            tone="danger"
                            reasonLabel={t('note')}
                            reasonMin={5}
                            testId="crime-reject"
                            onConfirm={(v) => moderate.mutateAsync({ a, to: 'rejected', note: v.reason })}
                          />
                          <ReasonDialog
                            trigger={<Button size="sm" disabled={!canWrite || pii}><Check aria-hidden />{t('publish')}</Button>}
                            title={t('publishTitle')}
                            description={t('publishBody', { district: a.district ?? t('allDistricts') })}
                            confirmLabel={t('publish')}
                            tone="default"
                            requireReason={false}
                            testId="crime-publish"
                            onConfirm={(v) => moderate.mutateAsync({ a, to: 'published', note: v.reason })}
                          />
                        </>
                      ) : a.status === 'published' ? (
                        <ReasonDialog
                          trigger={<Button size="sm" variant="secondary" disabled={!canWrite}><Clock aria-hidden />{t('expire')}</Button>}
                          title={t('expireTitle')}
                          description={a.title}
                          confirmLabel={t('expire')}
                          reasonLabel={t('note')}
                          reasonMin={5}
                          onConfirm={(v) => moderate.mutateAsync({ a, to: 'expired', note: v.reason })}
                        />
                      ) : null}
                    </div>
                  </div>
                  <span className="sr-only"><Time value={a.created_at} /></span>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
