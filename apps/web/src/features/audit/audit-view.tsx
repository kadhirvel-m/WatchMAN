'use client';
import { useDeferredValue, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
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
  const list = useInfiniteQuery({
    queryKey: ['audit', admin, dq, dt],
    queryFn: ({ pageParam }) =>
      admin
        ? api.admin.audit({ q: dq, tenant: dt, ...(pageParam ? { cursor: pageParam } : {}) })
        : api.audit({ q: dq, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (p) => p.next_cursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <PageHeader title={admin ? t('explorerTitle') : t('title')} description={t('subtitle')} />
      <div className="mb-4 flex flex-wrap gap-3" role="search">
        <div className="grid min-w-64 flex-1 gap-1">
          <Label htmlFor="audit-q">{tc('search')}</Label>
          <Input id="audit-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} />
        </div>
        {admin ? (
          <div className="grid min-w-48 gap-1">
            <Label htmlFor="audit-tenant">{t('tenant')}</Label>
            <Input id="audit-tenant" value={tenant} onChange={(e) => setTenant(e.target.value)} />
          </div>
        ) : null}
      </div>
      {list.isPending ? <LoadingState rows={6} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : items.length === 0 ? <EmptyState title={t('empty')} /> : (
        <Table label={t('title')}>
          <THead><TR><TH>{t('when')}</TH><TH>{t('actor')}</TH>{admin ? <TH>{t('tenant')}</TH> : null}<TH>{t('action')}</TH><TH>{t('resource')}</TH><TH>{t('ip')}</TH></TR></THead>
          <TBody>
            {items.map((a) => (
              <TR key={a.id}>
                <TD className="whitespace-nowrap"><Time value={a.at} /></TD>
                <TD>
                  <span className="font-medium">{a.actor_name}</span>
                  <span className="block text-xs text-muted-foreground">{a.actor_role}</span>
                  {a.via_impersonation ? <Badge tone="info" className="mt-1"><Eye aria-hidden /> {t('viaViewAs')}</Badge> : null}
                </TD>
                {admin ? <TD>{a.tenant_name ?? '—'}</TD> : null}
                <TD className="font-mono text-xs">{a.action}</TD>
                <TD className="text-xs"><span className="font-mono">{a.resource}</span>{a.resource_id ? <span className="block max-w-48 truncate text-muted-foreground">{a.resource_id}</span> : null}</TD>
                <TD className="tabular text-xs">{a.ip ?? '—'}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      {list.hasNextPage ? <div className="mt-4 flex justify-center"><Button variant="outline" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>{tc('loadMore')}</Button></div> : null}
    </>
  );
}
