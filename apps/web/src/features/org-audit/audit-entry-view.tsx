'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Eye, Fingerprint } from 'lucide-react';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { useAuditEntry, useMembers } from '@/features/org-shared/queries';
import { ApiErrorState, BackLink, DetailList, DetailSkeleton, IdChip, JsonViewer, useEnumLabel } from '@/features/org-shared/ui';
import { useActionLabel } from './action-labels';
import { resourceHref, viaViewAs } from './shared';

export function AuditEntryView({ id }: { id: string }) {
  const t = useTranslations('auditLog.entry');
  const tl = useTranslations('auditLog');
  const actionLabel = useActionLabel();
  const resourceLabel = useEnumLabel('auditLog.resource');
  const { can } = useMe();
  const entry = useAuditEntry(id);
  const members = useMembers(can('users:read'));

  if (!entry.data) return entry.isPending ? <DetailSkeleton /> : <ApiErrorState error={entry.error} onRetry={() => void entry.refetch()} />;
  const a = entry.data;
  const actor = a.actor_id ? members.data?.find((m) => m.user_id === a.actor_id) : undefined;
  const href = resourceHref(a.resource_type, a.resource_id);

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <div>
        <BackLink href="/audit">{t('back')}</BackLink>
        <PageHeader
          title={actionLabel(a.action)}
          description={t('subtitle')}
          meta={
            <span className="flex flex-wrap items-center gap-2">
              <code className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs">{a.action}</code>
              {viaViewAs(a) ? <Badge size="sm" tone="info"><Eye aria-hidden />{tl('viaViewAs')}</Badge> : null}
            </span>
          }
        />
      </div>
      <div className="grid gap-5 lg:grid-cols-[1fr_22rem] [&>*]:min-w-0">
        <div className="grid content-start gap-5">
          <Card>
            <CardHeader title={t('what')} />
            <CardContent>
              <DetailList
                cols={2}
                items={[
                  { label: t('when'), value: <Time value={a.occurred_at} /> },
                  { label: t('actor'), value: a.actor_id ? actor?.full_name || actor?.phone_e164 || (viaViewAs(a) || (a.action ?? '').startsWith('support.') ? tl('supportActor') : <IdChip value={a.actor_id} />) : tl('system') },
                  { label: t('actorType'), value: a.actor_type ?? '—' },
                  { label: t('resource'), value: resourceLabel(a.resource_type) },
                  { label: t('resourceId'), value: href ? <Link href={href} className="text-primary hover:underline">{t('open')}</Link> : <IdChip value={a.resource_id} /> },
                  a.site_id ? { label: t('site'), value: <Link href={`/sites/${a.site_id}`} className="text-primary hover:underline">{t('openSite')}</Link> } : null,
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader title={t('details')} description={t('detailsHint')} />
            <CardContent>
              <JsonViewer value={a.details ?? {}} label={t('details')} />
            </CardContent>
          </Card>
        </div>
        <aside className="grid content-start gap-5">
          <Card>
            <CardHeader title={t('integrity')} icon={<Fingerprint />} description={t('integrityHint')} />
            <CardContent className="grid gap-3">
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">{t('rowHash')}</p>
                <p className="break-all rounded-lg bg-surface-2 p-2 font-mono text-2xs" data-testid="row-hash">{a.row_hash || t('noHash')}</p>
              </div>
              <DetailList
                items={[
                  { label: t('entryId'), value: <IdChip value={a.id} /> },
                  { label: t('requestId'), value: a.request_id ? <IdChip value={a.request_id} short={12} /> : '—' },
                  { label: t('traceId'), value: a.trace_id ? <IdChip value={a.trace_id} short={12} /> : '—' },
                  { label: t('ip'), value: <span className="tabular">{a.actor_ip ?? '—'}</span> },
                  { label: t('userAgent'), value: <span className="break-all text-xs">{a.user_agent ?? '—'}</span> },
                ]}
              />
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
