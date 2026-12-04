'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { KeyRound, Lock, Plus, Trash2, Users } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { Role } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { ConfirmDialog } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { groupCatalog, useRoleLabel } from '@/features/org-shared/access';
import { useMembers, usePermissionCatalog, useRoles } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, PageSkeleton } from '@/features/org-shared/ui';
import { CoverageCell } from './coverage';

const SYSTEM_ORDER = ['tenant_owner', 'tenant_admin', 'site_manager', 'viewer', 'auditor', 'technician'];

export function RolesView() {
  const t = useTranslations('roles');
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const roles = useRoles();
  const catalog = usePermissionCatalog();
  const members = useMembers();
  const roleLabel = useRoleLabel();
  const gate = useWriteGate('roles:manage');
  const [deleting, setDeleting] = useState<Role | null>(null);

  const sorted = useMemo(() => {
    const list = (roles.data ?? []).filter((r) => r.is_system === false || SYSTEM_ORDER.includes(r.key ?? ''));
    const rank = (r: Role) => (r.is_system === false ? 50 : SYSTEM_ORDER.indexOf(r.key ?? ''));
    return [...list].sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)));
  }, [roles.data]);
  const usage = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of members.data ?? []) m.set(x.role_key, (m.get(x.role_key) ?? 0) + 1);
    return m;
  }, [members.data]);
  const groups = useMemo(() => groupCatalog(catalog.data ?? []), [catalog.data]);

  const del = useMutation({
    mutationFn: (r: Role) => api.deleteRole(r.id ?? ''),
    onSuccess: () => {
      toast.success(t('deleted'));
      void qc.invalidateQueries({ queryKey: ['roles'] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (!roles.data) return roles.isPending ? <PageSkeleton cards={4} /> : <ApiErrorState error={roles.error} onRetry={() => void roles.refetch()} />;

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <>
            <Link href="/users" className={buttonVariants({ variant: 'secondary' })}>
              <Users aria-hidden />
              {t('members')}
            </Link>
            {can('roles:manage') ? (
              gate.allowed ? (
                <Link href="/roles/new" className={buttonVariants({ variant: 'primary' })} data-testid="new-role">
                  <Plus aria-hidden />
                  {t('newRole')}
                </Link>
              ) : (
                <Button disabled title={gate.reason ?? undefined}>
                  <Plus aria-hidden />
                  {t('newRole')}
                </Button>
              )
            ) : null}
          </>
        }
      />

      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label={t('listLabel')}>
        {sorted.map((r) => {
          const n = usage.get(r.key ?? '') ?? 0;
          const custom = r.is_system === false;
          return (
            <li key={r.id ?? r.key}>
              <Card interactive className="relative flex h-full flex-col">
                <CardContent className="flex flex-1 flex-col gap-2 py-4">
                  <div className="flex items-start gap-2">
                    <span aria-hidden className={cn('grid size-8 shrink-0 place-items-center rounded-lg', r.key === 'tenant_owner' ? 'bg-gold-muted text-gold' : 'bg-accent text-primary')}>
                      <KeyRound className="size-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <Link href={`/roles/${r.id}`} className="text-[13px] font-semibold after:absolute after:inset-0 hover:underline">
                        {roleLabel(r)}
                      </Link>
                      <p className="font-mono text-2xs text-faint">{r.key}</p>
                    </div>
                    {custom ? (
                      <Badge size="sm" tone="info">{t('custom')}</Badge>
                    ) : (
                      <Badge size="sm" tone="neutral">
                        <Lock aria-hidden />
                        {t('builtIn')}
                      </Badge>
                    )}
                  </div>
                  <p className="line-clamp-2 text-xs text-muted-foreground">{r.description || t(`desc.${SYSTEM_ORDER.includes(r.key ?? '') ? (r.key as 'viewer') : 'custom'}`)}</p>
                  <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-2 text-xs text-muted-foreground">
                    <span>{t('permCount', { count: (r.permissions ?? []).length })}</span>
                    <span>{t('memberCount', { count: n })}</span>
                    {(r.allowed_scopes ?? []).includes('site') ? <span>{t('siteOk')}</span> : null}
                  </div>
                </CardContent>
                {custom && can('roles:manage') ? (
                  <div className="relative z-10 flex justify-end border-t border-border-subtle px-3 py-2">
                    <Button size="xs" variant="ghost" disabled={!gate.allowed || n > 0} title={n > 0 ? t('inUse', { count: n }) : (gate.reason ?? undefined)} onClick={() => setDeleting(r)}>
                      <Trash2 aria-hidden />
                      {t('delete')}
                    </Button>
                  </div>
                ) : null}
              </Card>
            </li>
          );
        })}
      </ul>

      <Card>
        <CardHeader title={t('compareTitle')} description={t('compareHint')} />
        <CardContent className="px-0 pb-2">
          {catalog.error ? (
            <ApiErrorState error={catalog.error} onRetry={() => void catalog.refetch()} compact />
          ) : (
            <div className="scrollbar-thin relative overflow-x-auto">
              <table className="w-full min-w-[40rem] text-[13px]">
                <caption className="sr-only">{t('compareTitle')}</caption>
                <thead>
                  <tr className="border-b border-border-subtle text-xs text-faint">
                    <th scope="col" className="sticky start-0 bg-surface px-4 py-2 text-start font-medium">{t('group')}</th>
                    {sorted.map((r) => (
                      <th key={r.id ?? r.key} scope="col" className="px-2 py-2 text-center font-medium">
                        <Link href={`/roles/${r.id}`} className="hover:text-foreground hover:underline">{roleLabel(r)}</Link>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => {
                    const keys = g.resources.flatMap((x) => x.perms.map((p) => p.Key));
                    return (
                      <tr key={g.group} className="border-b border-border-subtle last:border-0">
                        <th scope="row" className="sticky start-0 bg-surface px-4 py-2.5 text-start font-medium">
                          {t(`groups.${g.group}`)}
                          <span className="ms-1.5 text-xs font-normal text-faint">{keys.length}</span>
                        </th>
                        {sorted.map((r) => (
                          <td key={r.id ?? r.key} className="px-2 py-2.5 text-center">
                            <CoverageCell have={keys.filter((k) => (r.permissions ?? []).includes(k)).length} total={keys.length} />
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t('deleteTitle')}
        description={t('deleteBody')}
        confirmLabel={t('delete')}
        confirmText={deleting?.key ?? undefined}
        onConfirm={async () => {
          if (deleting) await del.mutateAsync(deleting);
        }}
      />
    </div>
  );
}
