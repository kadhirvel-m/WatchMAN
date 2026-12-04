'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Clock, KeyRound, MessageSquareOff, ShieldCheck, Trash2, UserPlus, Users } from 'lucide-react';
import { api, get } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import type { Member } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { Avatar } from '@/components/ds/avatar';
import { Badge } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { ConfirmDialog } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { Stat } from '@/components/ds/stat';
import { toast } from '@/components/ds/toast';
import { useRoleLabel } from '@/features/org-shared/access';
import { useMembers, useRoles } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, PageSkeleton, maskPhone } from '@/features/org-shared/ui';

const WEEK = 7 * 86_400_000;
export type AccessState = 'active' | 'expiring' | 'expired';

export function accessState(m: Pick<Member, 'expires_at'>, now: number): AccessState {
  if (!m.expires_at) return 'active';
  const left = new Date(m.expires_at).getTime() - now;
  return left <= 0 ? 'expired' : left < WEEK ? 'expiring' : 'active';
}

interface Row extends Member {
  state: AccessState;
  roleName: string;
  scopeName: string;
  self: boolean;
}

export function UsersView() {
  const t = useTranslations('members');
  const { me, can } = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const members = useMembers();
  const roles = useRoles();
  const sites = useSites();
  const roleLabel = useRoleLabel();
  const inviteGate = useWriteGate('users:write');
  const sso = useQuery({ queryKey: ['sso'], queryFn: () => get('/sso/config'), enabled: can('roles:manage'), retry: false, staleTime: 300_000 });
  const [revoking, setRevoking] = useState<Row[] | null>(null);

  const siteName = useMemo(() => new Map((sites.data ?? []).map((s) => [s.id ?? '', s.name ?? ''])), [sites.data]);
  const rows: Row[] = useMemo(
    () =>
      (members.data ?? []).map((m) => ({
        ...m,
        state: accessState(m, now),
        roleName: roleLabel(m.role_key, roles.data),
        scopeName: m.scope_type === 'site' ? (siteName.get(m.site_id ?? '') || t('scope.site')) : t('scope.tenant'),
        self: m.user_id === me.user.id,
      })),
    [members.data, roles.data, siteName, now, me.user.id, roleLabel, t],
  );

  const revoke = useMutation({
    mutationFn: async (list: Row[]) => {
      for (const r of list) await api.revokeMembership(r.membership_id);
    },
    onSuccess: (_d, list) => {
      toast.success(t('revoked', { count: list.length }));
      void qc.invalidateQueries({ queryKey: ['members'] });
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  const helper = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      helper.accessor((r) => r.full_name ?? r.email ?? '', {
        id: 'name',
        cell: (c) => {
          const r = c.row.original;
          return (
            <span className="flex min-w-0 items-center gap-2.5">
              <Avatar name={r.full_name ?? r.email ?? '?'} size="sm" />
              <span className="grid min-w-0">
                <span className="flex items-center gap-1.5 truncate font-medium">
                  {r.full_name ?? '—'}
                  {r.self ? <Badge size="sm" tone="brand">{t('you')}</Badge> : null}
                </span>
                <span className="truncate text-xs text-faint">{r.email ?? maskPhone(r.phone_e164)}</span>
              </span>
            </span>
          );
        },
      }),
      helper.accessor('roleName', { id: 'role', filterFn: 'inSet', cell: (c) => <Badge tone={c.row.original.role_key === 'tenant_owner' ? 'gold' : 'neutral'}>{c.getValue()}</Badge> }),
      helper.accessor('scopeName', { id: 'scope', filterFn: 'inSet', cell: (c) => <span className="text-muted-foreground">{c.getValue()}</span> }),
      helper.accessor((r) => maskPhone(r.phone_e164), { id: 'phone', cell: (c) => <span className="tabular text-muted-foreground">{c.getValue()}</span> }),
      helper.accessor('state', {
        id: 'state',
        filterFn: 'inSet',
        cell: (c) => {
          const r = c.row.original;
          return r.state === 'active' ? (
            <Badge size="sm" tone="success">{t('state.active')}</Badge>
          ) : (
            <Badge size="sm" tone={r.state === 'expired' ? 'danger' : 'warning'} title={r.expires_at ?? ''}>
              <Clock aria-hidden />
              {r.state === 'expired' ? t('state.expired') : t('state.expiringOn')} <Time value={r.expires_at} mode="date" />
            </Badge>
          );
        },
      }),
      helper.accessor((r) => (r.whatsapp_opted_out ? 'off' : 'on'), {
        id: 'whatsapp',
        filterFn: 'inSet',
        cell: (c) =>
          c.getValue() === 'off' ? (
            <Badge size="sm" tone="warning">
              <MessageSquareOff aria-hidden />
              {t('whatsappOff')}
            </Badge>
          ) : (
            <span className="text-xs text-faint">{t('whatsappOn')}</span>
          ),
      }),
    ],
    [helper, t],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    name: { label: t('col.name'), pinned: true, csv: (r) => `${r.full_name ?? ''} <${r.email ?? ''}>` },
    role: { label: t('col.role') },
    scope: { label: t('col.scope') },
    phone: { label: t('col.phone') },
    state: { label: t('col.status'), csv: (r) => (r.expires_at ? `${r.state} ${r.expires_at}` : r.state) },
    whatsapp: { label: t('col.whatsapp') },
  };

  if (!members.data) {
    return members.isPending ? <PageSkeleton /> : <ApiErrorState error={members.error} onRetry={() => void members.refetch()} />;
  }

  const total = rows.length;
  const admins = rows.filter((r) => r.role_key === 'tenant_owner' || r.role_key === 'tenant_admin').length;
  const siteScoped = rows.filter((r) => r.scope_type === 'site').length;
  const expiring = rows.filter((r) => r.state !== 'active').length;
  const roleOptions = [...new Set(rows.map((r) => r.roleName))].map((v) => ({ value: v, label: v }));
  const scopeOptions = [...new Set(rows.map((r) => r.scopeName))].map((v) => ({ value: v, label: v }));

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          <>
            <Link href="/roles" className={buttonVariants({ variant: 'secondary' })}>
              <KeyRound aria-hidden />
              {t('manageRoles')}
            </Link>
            {inviteGate.allowed ? (
              <Link href="/users/invite" className={buttonVariants({ variant: 'primary' })} data-testid="invite-user">
                <UserPlus aria-hidden />
                {t('inviteCta')}
              </Link>
            ) : can('users:write') ? (
              <Button disabled title={inviteGate.reason ?? undefined}>
                <UserPlus aria-hidden />
                {t('inviteCta')}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.members')} value={total} icon={<Users />} hint={t('stats.membersHint')} />
        <Stat label={t('stats.admins')} value={admins} icon={<ShieldCheck />} hint={t('stats.adminsHint')} />
        <Stat label={t('stats.siteScoped')} value={siteScoped} icon={<KeyRound />} hint={t('stats.siteScopedHint')} />
        <Stat label={t('stats.temporary')} value={expiring} icon={<Clock />} emphasis={expiring ? 'warning' : undefined} hint={t('stats.temporaryHint')} />
      </div>

      {can('roles:manage') ? (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3 py-3">
            <span aria-hidden className="grid size-8 place-items-center rounded-lg bg-accent text-primary">
              <ShieldCheck className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">{t('sso.title')}</p>
              <p className="text-xs text-muted-foreground">
                {sso.data ? (sso.data.enabled ? t('sso.on', { protocol: (sso.data.protocol || 'oidc').toUpperCase(), domains: sso.data.domains.join(', ') || '—' }) : t('sso.off')) : t('sso.unknown')}
              </p>
            </div>
            <Link href="/sso" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              {t('sso.configure')}
            </Link>
          </CardContent>
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        {total === 0 ? (
          <EmptyState
            icon={<Users />}
            title={t('empty')}
            description={t('emptyHint')}
            action={
              inviteGate.allowed ? (
                <Link href="/users/invite" className={buttonVariants({ size: 'sm' })}>
                  {t('inviteCta')}
                </Link>
              ) : undefined
            }
          />
        ) : (
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.membership_id}
            label={t('gridLabel')}
            urlKey="users"
            csvName="team-members"
            searchPlaceholder={t('search')}
            defaultSort="name"
            facets={[
              { columnId: 'role', label: t('col.role'), options: roleOptions },
              { columnId: 'scope', label: t('col.scope'), options: scopeOptions },
              { columnId: 'state', label: t('col.status'), options: (['active', 'expiring', 'expired'] as const).map((s) => ({ value: s, label: t(`state.${s}`) })) },
            ]}
            onRowClick={(r) => router.push(`/users/${r.user_id}`)}
            bulkActions={
              can('users:write')
                ? (sel, clear) => (
                    <Button
                      size="xs"
                      variant="destructive-outline"
                      disabled={!inviteGate.allowed || sel.every((r) => r.self)}
                      onClick={() => {
                        setRevoking(sel.filter((r) => !r.self));
                        clear();
                      }}
                    >
                      <Trash2 aria-hidden />
                      {t('revokeSelected')}
                    </Button>
                  )
                : undefined
            }
          />
        )}
      </Card>
      <p className="text-xs text-faint">{t('selfNote')}</p>

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title={t('revokeTitle', { count: revoking?.length ?? 0 })}
        description={t('revokeBody')}
        confirmLabel={t('revokeConfirm')}
        confirmText={revoking && revoking.length > 1 ? t('revokePhrase', { count: revoking.length }) : (revoking?.[0]?.full_name ?? undefined)}
        onConfirm={async () => {
          if (revoking) await revoke.mutateAsync(revoking);
        }}
      >
        <ul className="grid max-h-40 gap-1 overflow-y-auto text-xs text-muted-foreground">
          {(revoking ?? []).map((r) => (
            <li key={r.membership_id}>
              {r.full_name} · {r.roleName} · {r.scopeName}
            </li>
          ))}
        </ul>
      </ConfirmDialog>
    </div>
  );
}
