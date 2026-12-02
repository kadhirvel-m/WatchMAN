'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Pencil, Plus, Trash2, UserPlus } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { Member, PermissionInfo, Role } from '@/lib/api/types';
import { useSites } from '@/lib/api/hooks';
import { emailSchema, normaliseIndianPhone } from '@/lib/validation/auth';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { humanize, permissionMatrix, roleKeyFrom, sanitizeCustomRolePermissions } from './matrix';

export const inviteSchema = z
  .object({
    full_name: z.string().trim().min(2, 'min').max(80, 'max'),
    email: z.union([z.literal(''), emailSchema]),
    phone: z.string().trim().refine((v) => v === '' || normaliseIndianPhone(v) !== null, 'phone'),
    role_key: z.string().min(1, 'required'),
    site_id: z.string(),
  })
  .refine((v) => v.email !== '' || v.phone !== '', { path: ['email'], message: 'emailOrPhone' });

function roleLabel(t: { (k: string): string; has: (k: string) => boolean }, r: { key?: string | null; name?: string | null; is_system?: boolean | null }) {
  const key = r.key ?? '';
  return r.is_system !== false && t.has(`roles.${key}`) ? t(`roles.${key}`) : (r.name ?? key);
}

function InviteDialog({ roles }: { roles: Role[] }) {
  const t = useTranslations('users');
  const locale = useLocale();
  const ts = useTranslations('shell');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof inviteSchema>;
  const sites = useSites();
  const form = useForm<V>({ resolver: zodResolver(inviteSchema), defaultValues: { full_name: '', email: '', phone: '', role_key: 'viewer', site_id: '' } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) =>
      api.invite({
        full_name: v.full_name,
        ...(v.email ? { email: v.email } : {}),
        ...(v.phone ? { phone_e164: normaliseIndianPhone(v.phone) ?? undefined } : {}),
        role_key: v.role_key,
        scope_type: v.site_id ? 'site' : 'tenant',
        ...(v.site_id ? { site_id: v.site_id } : {}),
        locale: locale === 'ta' ? 'ta' : 'en',
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['members'] });
      toast.success(t('invited'));
      form.reset();
      setOpen(false);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button><UserPlus aria-hidden /> {t('invite')}</Button></DialogTrigger>
      <DialogContent title={t('invite')} description={t('inviteHint')} closeLabel={tc('close')}>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => m.mutate(v))}>
          <Field label={t('name')} required error={e.full_name ? tv(e.full_name.message ?? 'required', { n: 2 }) : undefined}><Input {...form.register('full_name')} /></Field>
          <Field label={t('email')} error={e.email ? tv(e.email.message === 'emailOrPhone' ? 'emailOrPhone' : 'email') : undefined}><Input type="email" {...form.register('email')} /></Field>
          <Field label={t('phone')} error={e.phone ? tv('phone') : undefined}><Input type="tel" {...form.register('phone')} /></Field>
          <Field label={t('role')} required>
            <Select {...form.register('role_key')}>
              {roles.map((r) => <option key={r.id} value={r.key ?? ''}>{roleLabel(ts, r)}</option>)}
            </Select>
          </Field>
          <Field label={t('scope')} description={t('scopeHint')}>
            <Select {...form.register('site_id')}>
              <option value="">{t('allSites')}</option>
              {sites.data?.map((s) => <option key={s.id} value={s.id ?? ''}>{s.name}</option>)}
            </Select>
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={m.isPending}>{t('sendInvite')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RoleEditor({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const t = useTranslations('users');
  const tc = useTranslations('common');
  const tp = useTranslations('permissions');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const catalog = useQuery({ queryKey: ['permissions'], queryFn: api.permissionCatalog, select: (p) => p.items, staleTime: 10 * 60_000 });
  const list: PermissionInfo[] = catalog.data ?? [];
  const { rows, actions } = useMemo(() => permissionMatrix(catalog.data ?? []), [catalog.data]);
  const label = (ns: 'resources' | 'actions', k: string) => (tp.has(`gateway.${ns}.${k}`) ? tp(`gateway.${ns}.${k}`) : humanize(k));
  const [name, setName] = useState(role?.name ?? '');
  const [perms, setPerms] = useState<Set<string>>(new Set(role?.permissions ?? []));
  const [nameErr, setNameErr] = useState<string>();
  const save = useMutation({
    mutationFn: () => {
      const permissions = sanitizeCustomRolePermissions([...perms], list);
      return role?.id
        ? api.updateRole(role.id, { name: name.trim(), permissions })
        : api.createRole({ key: roleKeyFrom(name), name: name.trim(), permissions, allowed_scopes: ['tenant', 'site'] });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['roles'] });
      toast.success(t('roleSaved'));
      onClose();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const toggle = (p: string) => setPerms((s) => {
    const n = new Set(s);
    if (n.has(p)) n.delete(p);
    else n.add(p);
    return n;
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={role ? t('editRole') : t('newRole')} description={t('roleHint')} closeLabel={tc('close')} className="max-w-3xl">
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim().length < 2) return setNameErr(tv('min', { n: 2 }));
            if (perms.size === 0) return setNameErr(tv('permissions'));
            setNameErr(undefined);
            save.mutate();
          }}
        >
          <Field label={t('roleName')} required error={nameErr}><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></Field>
          <div className="max-h-[50dvh] overflow-auto rounded-lg border">
            <table className="w-full text-sm">
              <caption className="sr-only">{t('matrix')}</caption>
              <thead className="sticky top-0 bg-surface-2">
                <tr>
                  <th scope="col" className="px-3 py-2 text-start">{t('resource')}</th>
                  {actions.map((a) => <th key={a} scope="col" className="px-2 py-2 text-center text-xs">{label('actions', a)}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.resource}>
                    <th scope="row" className="px-3 py-2 text-start font-medium">{label('resources', r.resource)}</th>
                    {actions.map((a) => {
                      const cell = r.actions.find((x) => x.action === a);
                      return (
                        <td key={a} className="px-2 py-2 text-center">
                          {cell ? <Checkbox checked={perms.has(cell.permission)} onChange={() => toggle(cell.permission)} aria-label={`${label('resources', r.resource)} — ${label('actions', a)}`} /> : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" loading={save.isPending}>{tc('save')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function UsersView() {
  const t = useTranslations('users');
  const ts = useTranslations('shell');
  const tc = useTranslations('common');
  const { can, me } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, select: (p) => p.items });
  const roles = useQuery({ queryKey: ['roles'], queryFn: api.roles, select: (p) => p.items.filter((r) => !r.deleted_at) });
  const sites = useSites();
  const [editing, setEditing] = useState<Role | null | 'new'>(null);
  // Role change = grant the new membership, then revoke the old one (memberships are immutable grants).
  const changeRole = useMutation({
    mutationFn: async ({ m, role_key }: { m: Member; role_key: string }) => {
      await api.grantMembership({ user_id: m.user_id, role_key, scope_type: m.scope_type === 'site' ? 'site' : 'tenant', ...(m.site_id ? { site_id: m.site_id } : {}) });
      await api.revokeMembership(m.membership_id);
    },
    onSuccess: () => toast.success(t('roleChanged')),
    onError: (e) => toast.error(errMsg(e)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['members'] }),
  });
  const revoke = useMutation({
    mutationFn: (m: Member) => api.revokeMembership(m.membership_id),
    onSuccess: () => toast.success(t('accessRemoved')),
    onError: (e) => toast.error(errMsg(e)),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['members'] }),
  });
  const roleCount = (key: string | null | undefined) => (members.data ?? []).filter((m) => m.role_key === key).length;
  const siteName = (id: string | null | undefined) => sites.data?.find((s) => s.id === id)?.name ?? '';
  const delRole = useMutation({ mutationFn: (id: string) => api.deleteRole(id), onSuccess: () => void qc.invalidateQueries({ queryKey: ['roles'] }), onError: (e) => toast.error(errMsg(e)) });
  const canWrite = can('users:write');

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={canWrite && roles.data ? <InviteDialog roles={roles.data} /> : null} />
      <Tabs defaultValue="users">
        <TabsList>
          <TabsTrigger value="users">{t('tabUsers')}</TabsTrigger>
          <TabsTrigger value="roles">{t('tabRoles')}</TabsTrigger>
        </TabsList>
        <TabsContent value="users">
          <QueryView query={members} rows={4}>
            {(list) => (
              <Table label={t('tabUsers')}>
                <THead><TR><TH>{t('name')}</TH><TH>{t('role')}</TH><TH>{t('scope')}</TH><TH>{t('expires')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
                <TBody>
                  {list.map((u) => (
                    <TR key={u.membership_id}>
                      <TD>
                        <span className="font-medium">{u.full_name}</span>
                        <span className="block text-xs text-muted-foreground">{u.email ?? (u.phone_e164 ? `••••${u.phone_e164.slice(-4)}` : '')}</span>
                        {u.whatsapp_opted_out ? <Badge tone="warning">{t('whatsappOptedOut')}</Badge> : null}
                      </TD>
                      <TD>
                        {canWrite && u.user_id !== me.user.id ? (
                          <Select aria-label={t('roleFor', { name: u.full_name ?? '' })} value={u.role_key} onChange={(e) => changeRole.mutate({ m: u, role_key: e.target.value })} className="h-9 min-w-36">
                            {roles.data?.map((r) => <option key={r.id} value={r.key ?? ''}>{roleLabel(ts, r)}</option>)}
                          </Select>
                        ) : (
                          roleLabel(ts, roles.data?.find((r) => r.key === u.role_key) ?? { key: u.role_key, name: u.role_key })
                        )}
                      </TD>
                      <TD>{u.scope_type === 'site' ? siteName(u.site_id) : t('allSites')}</TD>
                      <TD>{u.expires_at ? <Time value={u.expires_at} mode="date" /> : '—'}</TD>
                      <TD className="text-end">
                        {canWrite && u.user_id !== me.user.id ? (
                          <ConfirmDialog
                            trigger={<Button size="sm" variant="ghost">{t('disable')}</Button>}
                            title={t('disableTitle', { name: u.full_name ?? '' })}
                            description={t('disableDescription')}
                            confirmLabel={t('disable')}
                            destructive
                            onConfirm={() => revoke.mutateAsync(u)}
                          />
                        ) : null}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </QueryView>
        </TabsContent>
        <TabsContent value="roles">
          {can('roles:manage') ? (
            <div className="mb-3 flex justify-end"><Button onClick={() => setEditing('new')}><Plus aria-hidden /> {t('newRole')}</Button></div>
          ) : null}
          <QueryView query={roles} rows={4}>
            {(list) => (
              <ul className="grid gap-2">
                {list.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-lg border bg-surface p-3">
                    <span className="font-medium">{roleLabel(ts, r)}</span>
                    {r.is_system ? <Badge>{t('builtin')}</Badge> : <Badge tone="primary">{t('custom')}</Badge>}
                    <span className="text-xs text-muted-foreground">{t('permCount', { n: r.permissions?.length ?? 0 })} · {t('userCount', { n: roleCount(r.key) })}</span>
                    {!r.is_system && can('roles:manage') ? (
                      <span className="ms-auto flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(r)}><Pencil aria-hidden /> {tc('edit')}</Button>
                        <ConfirmDialog trigger={<Button size="sm" variant="ghost" aria-label={t('deleteRole', { name: r.name ?? '' })}><Trash2 aria-hidden /></Button>} title={t('deleteRole', { name: r.name ?? '' })} confirmLabel={tc('delete')} destructive onConfirm={() => delRole.mutateAsync(r.id ?? '')} />
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </QueryView>
        </TabsContent>
      </Tabs>
      {editing ? <RoleEditor role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}
