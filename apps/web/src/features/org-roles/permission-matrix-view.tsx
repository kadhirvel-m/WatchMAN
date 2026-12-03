'use client';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Copy, Lock, Search, ShieldAlert, ShieldOff, Undo2, Users } from 'lucide-react';
import { ApiError, patch } from '@/lib/api/client';
import type { PermissionInfo, Role } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Checkbox, Switch } from '@/components/ds/controls';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { Tooltip } from '@/components/ds/tooltip';
import { ADMIN_PERMS, groupCatalog, useMyAccess, useRoleLabel } from '@/features/org-shared/access';
import { useMembers, usePermissionCatalog, useRoles } from '@/features/org-shared/queries';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { ApiErrorState, BackLink, ConflictNotice, DetailSkeleton } from '@/features/org-shared/ui';

/** Would saving `draft` for `role` leave the signed-in user unable to manage access? */
export function locksOutSelf(role: Pick<Role, 'key' | 'permissions'>, draft: ReadonlySet<string>, myRoles: readonly Pick<Role, 'key' | 'permissions'>[]): boolean {
  if (!myRoles.some((r) => r.key === role.key)) return false;
  const after = new Set(myRoles.filter((r) => r.key !== role.key).flatMap((r) => (r.permissions ?? [])));
  for (const p of draft) after.add(p);
  return !ADMIN_PERMS.every((p) => after.has(p)) && ADMIN_PERMS.every((p) => new Set(myRoles.flatMap((r) => (r.permissions ?? []))).has(p));
}

export function PermissionMatrixView({ id }: { id: string }) {
  const t = useTranslations('roles.matrix');
  const tg = useTranslations('roles.groups');
  const tp = useTranslations('permissions.gateway') as unknown as ((k: string) => string) & { has: (k: string) => boolean };
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const roles = useRoles();
  const catalog = usePermissionCatalog();
  const members = useMembers();
  const access = useMyAccess();
  const roleLabel = useRoleLabel();
  const gate = useWriteGate('roles:manage');

  const role = (roles.data ?? []).find((r) => r.id === id);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [base, setBase] = useState<string | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [onlyGranted, setOnlyGranted] = useState(false);
  const [copyFrom, setCopyFrom] = useState<string | undefined>(undefined);
  const [conflict, setConflict] = useState(false);

  // Load (or re-load after save / conflict) the server version into the draft.
  useEffect(() => {
    if (role && role.updated_at !== base) {
      setDraft(new Set((role.permissions ?? [])));
      setBase(role.updated_at ?? '');
    }
  }, [role, base]);

  const groups = useMemo(() => groupCatalog(catalog.data ?? []), [catalog.data]);
  const original = useMemo(() => new Set(role?.permissions ?? []), [role]);
  const added = [...draft].filter((p) => !original.has(p)).sort();
  const removed = [...original].filter((p) => !draft.has(p)).sort();
  const dirty = added.length + removed.length > 0;
  const myRoles = (roles.data ?? []).filter((r) => access.myRoleKeys.has(r.key ?? ''));
  const lockout = role ? locksOutSelf(role, draft, myRoles) : false;
  const editable = Boolean(role && role.is_system === false && can('roles:manage') && gate.allowed);
  const memberCount = (members.data ?? []).filter((m) => m.role_key === role?.key).length;
  const compareRoles = compare.map((k) => (roles.data ?? []).find((r) => r.key === k)).filter(Boolean) as Role[];

  const save = useMutation({
    mutationFn: (v: { perms: string[]; etag: string; undo?: boolean }) => patch('/roles/{id}', { params: { id }, body: { permissions: v.perms }, headers: v.etag ? { 'If-Match': v.etag } : {} }),
    onSuccess: (r, v) => {
      setConflict(false);
      qc.setQueryData(['roles'], (old: { items: Role[] } | undefined) => (old ? { ...old, items: old.items.map((x) => (x.id === r.id ? r : x)) } : old));
      void qc.invalidateQueries({ queryKey: ['roles'] });
      if (v.undo) {
        toast.success(t('undone'));
        return;
      }
      const before = [...original];
      toast.success(t('saved', { count: added.length + removed.length }), {
        action: { label: t('undo'), onClick: () => save.mutate({ perms: before, etag: r.updated_at ?? '', undo: true }) },
      });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 412) setConflict(true);
      else toast.error(errMsg(err));
    },
  });

  if (!roles.data || !catalog.data) {
    const err = roles.error ?? catalog.error;
    return err ? <ApiErrorState error={err} onRetry={() => void (roles.refetch(), catalog.refetch())} /> : <DetailSkeleton />;
  }
  if (!role) {
    return (
      <div>
        <BackLink href="/roles">{t('back')}</BackLink>
        <Card>
          <EmptyState icon={<ShieldOff />} title={t('notFound')} description={t('notFoundHint')} />
        </Card>
      </div>
    );
  }

  const label = (p: string) => {
    const [res, act] = p.split(':') as [string, string];
    return { res: tp.has(`resources.${res}`) ? tp(`resources.${res}`) : res.replace(/_/g, ' '), act: tp.has(`actions.${act}`) ? tp(`actions.${act}`) : act.replace(/_/g, ' ') };
  };
  const toggle = (keys: string[], on: boolean) =>
    setDraft((d) => {
      const n = new Set(d);
      for (const k of keys) {
        if (on && access.ready && !access.held.has(k)) continue; // grant only what you hold
        if (on) n.add(k);
        else n.delete(k);
      }
      return n;
    });
  const q = query.trim().toLowerCase();
  const visible = (p: PermissionInfo) => {
    if (onlyGranted && !draft.has(p.Key)) return false;
    if (!q) return true;
    const l = label(p.Key);
    return p.Key.includes(q) || l.res.toLowerCase().includes(q) || l.act.toLowerCase().includes(q);
  };
  const copyOptions = (roles.data ?? []).filter((r) => r.id !== role.id && r.key !== 'tenant_owner').map((r) => ({ value: r.key ?? '', label: roleLabel(r) }));

  return (
    <div className={cn('grid gap-5', dirty && 'pb-20')}>
      <StandingBanner />
      <div>
        <BackLink href="/roles">{t('back')}</BackLink>
        <PageHeader
          title={roleLabel(role)}
          description={role.description || t('subtitle')}
          meta={
            <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {role.is_system === false ? <Badge size="sm" tone="info">{t('custom')}</Badge> : <Badge size="sm"><Lock aria-hidden />{t('builtIn')}</Badge>}
              <span className="font-mono">{role.key}</span>
              <span className="inline-flex items-center gap-1"><Users className="size-3.5" aria-hidden />{t('usedBy', { count: memberCount })}</span>
            </span>
          }
        />
      </div>

      {role.is_system !== false ? (
        <p role="note" className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t('systemReadOnly')}</p>
      ) : !can('roles:manage') ? (
        <p role="note" className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t('noManage')}</p>
      ) : null}
      {conflict ? (
        <ConflictNotice
          onReload={() => {
            setConflict(false);
            setBase(null);
            void qc.invalidateQueries({ queryKey: ['roles'] });
          }}
        />
      ) : null}
      {lockout ? (
        <p role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="lockout-guard">
          <ShieldAlert className="size-4 shrink-0" aria-hidden />
          {t('lockout')}
        </p>
      ) : null}
      {editable && memberCount > 0 && dirty ? <p className="text-xs text-warning">{t('affects', { count: memberCount })}</p> : null}

      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 py-3">
          <div className="min-w-48 flex-1">
            <Input aria-label={t('search')} placeholder={t('search')} value={query} onChange={(ev) => setQuery(ev.target.value)} leading={<Search className="size-4" aria-hidden />} />
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch checked={onlyGranted} onCheckedChange={setOnlyGranted} />
            {t('onlyGranted')}
          </label>
          <Select
            size="sm"
            label={t('compare')}
            value={undefined}
            placeholder={compare.length >= 2 ? t('compareMax') : t('compare')}
            disabled={compare.length >= 2}
            onValueChange={(v) => setCompare((c) => (c.includes(v) ? c : [...c, v].slice(0, 2)))}
            options={copyOptions.filter((o) => !compare.includes(o.value))}
          />
          {editable ? (
            <div className="flex items-center gap-1.5">
              <Select size="sm" label={t('copyFrom')} value={copyFrom} placeholder={t('copyFrom')} onValueChange={setCopyFrom} options={copyOptions} />
              <Button
                size="sm"
                variant="secondary"
                disabled={!copyFrom}
                onClick={() => {
                  const src = (roles.data ?? []).find((r) => r.key === copyFrom);
                  if (!src) return;
                  const before = draft.size;
                  toggle((src.permissions ?? []), true);
                  toast.info(t('copied', { role: roleLabel(src) }));
                  if (access.ready && (src.permissions ?? []).some((p) => !access.held.has(p))) toast.warning(t('copySkipped'));
                  void before;
                }}
              >
                <Copy aria-hidden />
                {t('add')}
              </Button>
            </div>
          ) : null}
        </CardContent>
        {compareRoles.length ? (
          <div className="flex flex-wrap gap-1.5 border-t border-border-subtle px-4 py-2 text-xs">
            <span className="text-faint">{t('comparing')}</span>
            {compareRoles.map((r) => (
              <Badge key={r.key} tone="outline" size="sm">
                {roleLabel(r)}
                <button type="button" className="ms-1 rounded-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" aria-label={t('removeCompare', { role: roleLabel(r) })} onClick={() => setCompare((c) => c.filter((k) => k !== r.key))}>
                  ×
                </button>
              </Badge>
            ))}
          </div>
        ) : null}
      </Card>

      {groups.map((g) => {
        const rows = g.resources.map((r) => ({ ...r, perms: r.perms.filter(visible) })).filter((r) => r.perms.length);
        if (!rows.length) return null;
        const keys = rows.flatMap((r) => r.perms.map((p) => p.Key));
        const have = keys.filter((k) => draft.has(k)).length;
        return (
          <Card key={g.group}>
            <CardHeader
              title={tg(g.group)}
              description={t('groupCount', { have, total: keys.length })}
              actions={
                editable ? (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Checkbox checked={have === keys.length ? true : have === 0 ? false : 'indeterminate'} onCheckedChange={(c) => toggle(keys, c === true)} aria-label={t('toggleGroup', { group: tg(g.group) })} />
                    {t('all')}
                  </label>
                ) : null
              }
            />
            <div className="scrollbar-thin overflow-x-auto">
              <table className="w-full text-[13px]">
                <caption className="sr-only">{tg(g.group)}</caption>
                <thead className="sr-only">
                  <tr>
                    <th scope="col">{t('resource')}</th>
                    <th scope="col">{t('permissionsCol')}</th>
                    {compareRoles.map((r) => (
                      <th key={r.key} scope="col">{roleLabel(r)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.resource} className="border-t border-border-subtle align-top">
                      <th scope="row" className="w-48 px-4 py-2.5 text-start font-medium">
                        {label(`${r.resource}:x`).res}
                        <span className="block font-mono text-2xs font-normal text-faint">{r.resource}</span>
                      </th>
                      <td className="px-2 py-2">
                        <div className="flex flex-wrap gap-1.5">
                          {r.perms.map((p) => {
                            const on = draft.has(p.Key);
                            const notHeld = access.ready && !access.held.has(p.Key);
                            const disabled = !editable || (notHeld && !on);
                            const changed = on !== original.has(p.Key);
                            const chip = (
                              <label
                                key={p.Key}
                                className={cn(
                                  'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring',
                                  on ? 'border-primary/50 bg-accent text-foreground' : 'border-border text-muted-foreground',
                                  changed && 'ring-1 ring-gold',
                                  disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer',
                                )}
                                data-perm={p.Key}
                              >
                                <Checkbox checked={on} disabled={disabled} onCheckedChange={(c) => toggle([p.Key], c === true)} aria-label={`${label(p.Key).res}: ${label(p.Key).act}`} className="size-3.5" />
                                {label(p.Key).act}
                                {p.Sensitive ? <ShieldAlert className="size-3 text-warning" aria-label={t('sensitive')} /> : null}
                                {notHeld && !on ? <Lock className="size-3 text-faint" aria-label={t('notHeld')} /> : null}
                              </label>
                            );
                            return notHeld && !on && editable ? (
                              <Tooltip key={p.Key} content={t('notHeld')}>
                                {chip}
                              </Tooltip>
                            ) : (
                              chip
                            );
                          })}
                        </div>
                      </td>
                      {compareRoles.map((cr) => {
                        const n = r.perms.filter((p) => (cr.permissions ?? []).includes(p.Key)).length;
                        return (
                          <td key={cr.key} className="w-28 px-3 py-2.5 text-xs text-muted-foreground">
                            <span className="sr-only">{roleLabel(cr)}: </span>
                            {n ? r.perms.filter((p) => (cr.permissions ?? []).includes(p.Key)).map((p) => label(p.Key).act).join(', ') : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        );
      })}
      <p className="flex flex-wrap items-center gap-3 text-xs text-faint">
        <span className="inline-flex items-center gap-1"><ShieldAlert className="size-3 text-warning" aria-hidden />{t('legendSensitive')}</span>
        <span className="inline-flex items-center gap-1"><Lock className="size-3" aria-hidden />{t('legendLocked')}</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block size-3 rounded-sm ring-1 ring-gold" aria-hidden />{t('legendChanged')}</span>
      </p>

      {dirty && editable ? (
        <div role="region" aria-label={t('saveBar')} className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 px-4 py-3 shadow-pop backdrop-blur sm:px-6" data-testid="save-bar">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3">
            <p className="min-w-0 flex-1 text-[13px]">
              <span className="font-semibold">{t('changes', { count: added.length + removed.length })}</span>{' '}
              <span className="text-xs text-muted-foreground">
                {added.length ? <span className="text-success">+{added.length} </span> : null}
                {removed.length ? <span className="text-destructive">−{removed.length}</span> : null}
                <span className="sr-only">{t('diffSr', { added: added.join(', ') || '—', removed: removed.join(', ') || '—' })}</span>
              </span>
            </p>
            <Button variant="ghost" onClick={() => setDraft(new Set(original))}>
              <Undo2 aria-hidden />
              {t('discard')}
            </Button>
            <Button disabled={lockout} loading={save.isPending} onClick={() => save.mutate({ perms: [...draft].sort(), etag: role.updated_at ?? '' })} data-testid="save-matrix">
              {t('save')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
