'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations, useNow } from 'next-intl';
import { Fingerprint, ScrollText, ShieldCheck, UserCog } from 'lucide-react';
import { get, listAll } from '@/lib/api/client';
import type { Schemas } from '@/lib/api/types';
import { Badge } from '@/components/ds/badge';
import { Card } from '@/components/ds/card';
import { Dialog, DialogContent, DialogHeader } from '@/components/ds/dialog';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { Time } from '@/components/common/time';
import { KeyValues, LabeledControl, NativeSelect, useCopy } from '@/features/admin-shared/components';
import { useLookups } from '@/features/admin-shared/queries';

export type AuditRow = Schemas['AuditLogs'];
/** Actions that need a second look in a platform audit (impersonation, emergency, money, deletes). */
export const SENSITIVE = /^(support\.impersonation|emergency\.|tenant\.status|invoice\.|payment\.|feature_flag\.|model\.rollout|dlq\.replay|retention_policy\.delete|.*\.delete$)/;
export const actionGroup = (a: string) => a.split('.')[0] ?? a;

const RANGES = [1, 7, 30, 90] as const;

interface Row {
  id: string;
  at: string;
  action: string;
  group: string;
  actor: string;
  actorType: string;
  resource: string;
  tenant: string;
  ip: string;
  sensitive: boolean;
  raw: AuditRow;
}

export function AuditView() {
  const t = useTranslations('platformAudit');
  const f = useFormatter();
  const look = useLookups();
  const { copied, copy } = useCopy();
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const nowMs = useNow({ updateInterval: 300_000 }).getTime();
  const from = useMemo(() => new Date(nowMs - days * 86_400_000).toISOString(), [days, nowMs]);
  const q = useQuery({ queryKey: ['admin', 'audit', days], queryFn: () => listAll((cursor) => get('/audit-logs', { query: { limit: 200, from, ...(cursor ? { cursor } : {}) } }), 10), refetchInterval: 60_000 });
  const [open, setOpen] = useState<AuditRow | null>(null);
  const rows = useMemo<Row[]>(
    () =>
      (q.data ?? []).map((a) => ({
        id: a.id ?? '',
        at: a.occurred_at ?? '',
        action: a.action ?? '',
        group: actionGroup(a.action ?? ''),
        actor: a.actor_id ? `…${a.actor_id.slice(-6)}` : t('system'),
        actorType: a.actor_type ?? 'user',
        resource: [a.resource_type, a.resource_id ? `…${a.resource_id.slice(-6)}` : null].filter(Boolean).join(' · '),
        tenant: look.tenantName(a.tenant_id) || t('platform'),
        ip: a.actor_ip ?? '',
        sensitive: SENSITIVE.test(a.action ?? ''),
        raw: a,
      })),
    [q.data, look, t],
  );
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('at', { id: 'at', sortFn: 'datetime', cell: (c) => <Time value={c.getValue() || null} className="whitespace-nowrap text-xs" /> }),
      h.accessor('action', { id: 'action', cell: (c) => <span className="font-mono text-[12.5px]">{c.getValue()}</span> }),
      h.accessor('group', { id: 'group', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={c.row.original.sensitive ? 'warning' : 'neutral'}>{c.getValue()}</Badge> }),
      h.accessor('tenant', { id: 'tenant', filterFn: 'inSet', cell: (c) => (c.row.original.raw.tenant_id ? <Link href={`/admin/tenants/${c.row.original.raw.tenant_id}?tab=audit`} className="hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link> : <span className="text-muted-foreground">{c.getValue()}</span>) }),
      h.accessor('actor', { id: 'actor', cell: (c) => <span className="grid"><span className="font-mono text-xs">{c.getValue()}</span><span className="text-2xs text-faint">{t.has(`actorType.${c.row.original.actorType}`) ? t(`actorType.${c.row.original.actorType}`) : c.row.original.actorType}</span></span> }),
      h.accessor('resource', { id: 'resource', cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || '—'}</span> }),
      h.accessor('ip', { id: 'ip', cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || '—'}</span> }),
    ],
    [h, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    at: { label: t('cols.at') },
    action: { label: t('cols.action'), pinned: true },
    group: { label: t('cols.group') },
    tenant: { label: t('cols.tenant') },
    actor: { label: t('cols.actor') },
    resource: { label: t('cols.resource') },
    ip: { label: t('cols.ip') },
  };
  const groups = [...new Set(rows.map((r) => r.group))].sort();
  const tenants = [...new Set(rows.map((r) => r.tenant))].sort();
  return (
    <div data-testid="platform-audit">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <LabeledControl label={t('range')} htmlFor="audit-range" className="[&_label]:sr-only">
            <NativeSelect id="audit-range" size="sm" value={days} onChange={(e) => setDays(Number(e.target.value) as (typeof RANGES)[number])} className="w-40">
              {RANGES.map((d) => <option key={d} value={d}>{t('lastDays', { n: d })}</option>)}
            </NativeSelect>
          </LabeledControl>
        }
      />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-3">
        <Stat label={t('stats.events')} icon={<ScrollText />} loading={q.isPending} value={f.number(rows.length)} hint={t('lastDays', { n: days })} />
        <Stat label={t('stats.sensitive')} icon={<ShieldCheck />} loading={q.isPending} value={f.number(rows.filter((r) => r.sensitive).length)} hint={t('stats.sensitiveHint')} />
        <Stat label={t('stats.impersonations')} icon={<UserCog />} loading={q.isPending} value={f.number(rows.filter((r) => r.action === 'support.impersonation.start').length)} hint={t('stats.impersonationsHint')} />
      </section>
      <Card className="overflow-hidden">
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          urlKey="au"
          defaultSort="-at"
          pageSize={50}
          csvName="watchman-platform-audit"
          searchPlaceholder={t('search')}
          loading={q.isPending}
          error={q.error}
          onRetry={() => void q.refetch()}
          emptyTitle={t('empty')}
          onRowClick={(r) => setOpen(r.raw)}
          facets={[
            { columnId: 'group', label: t('cols.group'), options: groups.map((g) => ({ value: g, label: g })) },
            { columnId: 'tenant', label: t('cols.tenant'), options: tenants.map((g) => ({ value: g, label: g })) },
          ]}
        />
      </Card>
      <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground"><Fingerprint aria-hidden className="size-3.5" />{t('chain')}</p>
      <Dialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        {open ? (
          <DialogContent size="lg">
            <DialogHeader title={open.action ?? ''} description={t('detailHint')} />
            <KeyValues
              items={[
                { label: t('cols.at'), value: <Time value={open.occurred_at ?? null} /> },
                { label: t('cols.tenant'), value: look.tenantName(open.tenant_id) || t('platform') },
                { label: t('cols.actor'), value: open.actor_id ?? t('system'), mono: true },
                { label: t('cols.resource'), value: [open.resource_type, open.resource_id].filter(Boolean).join(' / ') || '—', mono: true },
                { label: t('cols.ip'), value: open.actor_ip ?? '—', mono: true },
                { label: t('requestId'), value: open.request_id ?? '—', mono: true },
                { label: t('hash'), value: <button type="button" className="max-w-full truncate font-mono text-xs underline-offset-2 hover:underline" onClick={() => copy(open.row_hash ?? '')}>{copied ? t('copied') : (open.row_hash ?? '—')}</button> },
              ]}
            />
            <div className="grid gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t('details')}</span>
              <pre className="max-h-64 overflow-auto rounded-md border border-border bg-inset p-3 font-mono text-xs">{JSON.stringify(open.details ?? {}, null, 2)}</pre>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
