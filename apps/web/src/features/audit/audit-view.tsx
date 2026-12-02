'use client';
import { useDeferredValue, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { asRecord } from '@/lib/api/json';
import { useMe } from '@/components/common/me-context';
import { Select } from '@/components/ui/input';
import { useTranslations } from 'next-intl';
import { Eye } from 'lucide-react';
import { api } from '@/lib/api/client';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, LoadingState } from '@/components/common/states';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Time } from '@/components/common/time';

/** Append-only audit log viewer. `admin` mode queries across tenants (super-admin explorer). */
export function AuditView({ admin = false }: { admin?: boolean }) {
  const t = useTranslations('audit');
  const tc = useTranslations('common');
  const [q, setQ] = useState('');
  const [tenant, setTenant] = useState('');
  const dq = useDeferredValue(q);
  const dt = useDeferredValue(tenant);
  const { can } = useMe();
  const [resource, setResource] = useState('');
  const tenants = useQuery({ queryKey: ['admin', 'tenants', 'all'], queryFn: () => api.admin.tenants(), enabled: admin, select: (p) => p.items });
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, enabled: !admin && can('users:read'), select: (p) => new Map(p.items.map((m) => [m.user_id, m.full_name ?? ''])) });
  const list = useInfiniteQuery({
    queryKey: ['audit', admin, dt, resource],
    queryFn: ({ pageParam }) =>
      (admin ? api.admin.audit : api.audit)({ ...(dt ? { tenant_id: dt } : {}), ...(resource ? { resource_type: resource } : {}), ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (p) => p.next_cursor ?? undefined,
  });
  const needle = dq.trim().toLowerCase();
  // Free text filters the loaded page client-side (the contract filters by exact action / resource).
  const items = (list.data?.pages.flatMap((p) => p.items) ?? []).filter((a) => !needle || `${a.action} ${a.resource_type} ${a.resource_id ?? ''}`.toLowerCase().includes(needle));
  const tenantName = (id: string | null | undefined) => tenants.data?.find((x) => x.id === id)?.name ?? (id ? id.slice(0, 8) : '—');
  const actorName = (id: string | null | undefined) => (id ? members.data?.get(id) || id.slice(0, 8) : t('system'));
  return (
    <>
      <PageHeader title={admin ? t('explorerTitle') : t('title')} description={t('subtitle')} />
      <div className="mb-4 flex flex-wrap gap-3" role="search">
        <div className="grid min-w-64 flex-1 gap-1">
          <Label htmlFor="audit-q">{tc('search')}</Label>
          <Input id="audit-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} />
        </div>
        <div className="grid min-w-40 gap-1">
          <Label htmlFor="audit-resource">{t('resource')}</Label>
          <Select id="audit-resource" value={resource} onChange={(e) => setResource(e.target.value)}>
            <option value="">{tc('all')}</option>
            {['alerts', 'cameras', 'zones', 'rule_configs', 'sites', 'memberships', 'roles', 'emergency_states', 'clips', 'profiles', 'integrations', 'api_keys'].map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        </div>
        {admin ? (
          <div className="grid min-w-48 gap-1">
            <Label htmlFor="audit-tenant">{t('tenant')}</Label>
            <Select id="audit-tenant" value={tenant} onChange={(e) => setTenant(e.target.value)}>
              <option value="">{tc('all')}</option>
              {tenants.data?.map((x) => <option key={x.id} value={x.id ?? ''}>{x.name}</option>)}
            </Select>
          </div>
        ) : null}
      </div>
      {list.isPending ? <LoadingState rows={6} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : items.length === 0 ? <EmptyState title={t('empty')} /> : (
        <Table label={t('title')}>
          <THead><TR><TH>{t('when')}</TH><TH>{t('actor')}</TH>{admin ? <TH>{t('tenant')}</TH> : null}<TH>{t('action')}</TH><TH>{t('resource')}</TH><TH>{t('ip')}</TH></TR></THead>
          <TBody>
            {items.map((a) => {
              const viaViewAs = Boolean(asRecord(a.details).impersonated_by) || (a.action ?? '').startsWith('support.impersonation');
              return (
              <TR key={a.id}>
                <TD className="whitespace-nowrap"><Time value={a.occurred_at ?? null} /></TD>
                <TD>
                  <span className="font-medium">{actorName(a.actor_id)}</span>
                  <span className="block text-xs text-muted-foreground">{a.actor_type}</span>
                  {viaViewAs ? <Badge tone="info" className="mt-1"><Eye aria-hidden /> {t('viaViewAs')}</Badge> : null}
                </TD>
                {admin ? <TD>{tenantName(a.tenant_id)}</TD> : null}
                <TD className="font-mono text-xs">{a.action}</TD>
                <TD className="text-xs"><span className="font-mono">{a.resource_type}</span>{a.resource_id ? <span className="block max-w-48 truncate text-muted-foreground">{a.resource_id}</span> : null}</TD>
                <TD className="tabular text-xs">{a.actor_ip ?? '—'}</TD>
              </TR>
              );
            })}
          </TBody>
        </Table>
      )}
      {list.hasNextPage ? <div className="mt-4 flex justify-center"><Button variant="outline" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>{tc('loadMore')}</Button></div> : null}
    </>
  );
}
