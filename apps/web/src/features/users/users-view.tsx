'use client';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Pencil, Plus, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { api } from '@/lib/api/client';
import type { Role, TenantUser } from '@/lib/api/types';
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
import { permissionMatrix, sanitizeCustomRolePermissions } from './matrix';

export const inviteSchema = z
  .object({
    full_name: z.string().trim().min(2, 'min').max(80, 'max'),
    email: z.union([z.literal(''), emailSchema]),
    phone: z.string().trim().refine((v) => v === '' || normaliseIndianPhone(v) !== null, 'phone'),
    role_id: z.string().min(1, 'required'),
  })
  .refine((v) => v.email !== '' || v.phone !== '', { path: ['email'], message: 'emailOrPhone' });

function roleLabel(t: { (k: string): string; has: (k: string) => boolean }, r: { id: string; name: string; builtin: boolean }) {
  return r.builtin && t.has(`roles.${r.id}`) ? t(`roles.${r.id}`) : r.name;
}

function InviteDialog({ roles }: { roles: Role[] }) {
  const t = useTranslations('users');
  const ts = useTranslations('shell');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [open, setOpen] = useState(false);
  type V = z.infer<typeof inviteSchema>;
  const form = useForm<V>({ resolver: zodResolver(inviteSchema), defaultValues: { full_name: '', email: '', phone: '', role_id: 'viewer' } });
  const e = form.formState.errors;
  const m = useMutation({
    mutationFn: (v: V) => api.inviteUser({ full_name: v.full_name, email: v.email || undefined, phone: v.phone ? (normaliseIndianPhone(v.phone) ?? undefined) : undefined, role_id: v.role_id, site_ids: [] }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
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
            <Select {...form.register('role_id')}>
              {roles.map((r) => <option key={r.id} value={r.id}>{roleLabel(ts, r)}</option>)}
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
  const { rows, actions } = useMemo(() => permissionMatrix(), []);
  const [name, setName] = useState(role?.name ?? '');
  const [perms, setPerms] = useState<Set<string>>(new Set(role?.permissions ?? []));
  const [nameErr, setNameErr] = useState<string>();
  const save = useMutation({
    mutationFn: () => api.saveRole({ ...(role ? { id: role.id } : {}), name: name.trim(), permissions: sanitizeCustomRolePermissions([...perms]) }),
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
                  {actions.map((a) => <th key={a} scope="col" className="px-2 py-2 text-center text-xs">{tp(`actions.${a}`)}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.resource}>
                    <th scope="row" className="px-3 py-2 text-start font-medium">{tp(`resources.${r.resource}`)}</th>
                    {actions.map((a) => {
                      const cell = r.actions.find((x) => x.action === a);
                      return (
                        <td key={a} className="px-2 py-2 text-center">
                          {cell ? <Checkbox checked={perms.has(cell.permission)} onChange={() => toggle(cell.permission)} aria-label={`${tp(`resources.${r.resource}`)} — ${tp(`actions.${a}`)}`} /> : null}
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
  const users = useQuery({ queryKey: ['users'], queryFn: api.users });
  const roles = useQuery({ queryKey: ['roles'], queryFn: api.roles });
  const [editing, setEditing] = useState<Role | null | 'new'>(null);
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; role_id?: string; status?: TenantUser['status'] }) => api.updateUser(id, body),
    onMutate: async ({ id, ...body }) => {
      await qc.cancelQueries({ queryKey: ['users'] });
      const prev = qc.getQueryData<TenantUser[]>(['users']);
      qc.setQueryData<TenantUser[]>(['users'], (xs) => xs?.map((u) => (u.id === id ? { ...u, ...body } : u)));
      return { prev };
    },
    onError: (e, _v, ctx) => {
      qc.setQueryData(['users'], ctx?.prev);
      toast.error(errMsg(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['users'] }),
  });
  const delRole = useMutation({ mutationFn: api.deleteRole, onSuccess: () => void qc.invalidateQueries({ queryKey: ['roles'] }) });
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
          <QueryView query={users} rows={4}>
            {(list) => (
              <Table label={t('tabUsers')}>
                <THead><TR><TH>{t('name')}</TH><TH>{t('role')}</TH><TH>{t('status')}</TH><TH>{t('mfa')}</TH><TH>{t('lastSeen')}</TH><TH><span className="sr-only">{tc('actions')}</span></TH></TR></THead>
                <TBody>
                  {list.map((u) => (
                    <TR key={u.id}>
                      <TD><span className="font-medium">{u.full_name}</span><span className="block text-xs text-muted-foreground">{u.email ?? (u.phone_last4 ? `••••${u.phone_last4}` : '')}</span></TD>
                      <TD>
                        {canWrite && u.id !== me.user.id ? (
                          <Select aria-label={t('roleFor', { name: u.full_name })} value={u.role_id} onChange={(e) => update.mutate({ id: u.id, role_id: e.target.value })} className="h-9 min-w-36">
                            {roles.data?.map((r) => <option key={r.id} value={r.id}>{roleLabel(ts, r)}</option>)}
                          </Select>
                        ) : (
                          roleLabel(ts, { id: u.role_id, name: u.role_name, builtin: true })
                        )}
                      </TD>
                      <TD><Badge tone={u.status === 'active' ? 'success' : u.status === 'invited' ? 'info' : 'neutral'}>{t(`statuses.${u.status}`)}</Badge></TD>
                      <TD>{u.mfa_enabled ? <ShieldCheck className="size-4 text-success" aria-label={t('mfaOn')} /> : <span className="text-xs text-muted-foreground">{t('mfaOff')}</span>}</TD>
                      <TD><Time value={u.last_seen_at} mode="relative" /></TD>
                      <TD className="text-end">
                        {canWrite && u.id !== me.user.id && u.status !== 'disabled' ? (
                          <ConfirmDialog
                            trigger={<Button size="sm" variant="ghost">{t('disable')}</Button>}
                            title={t('disableTitle', { name: u.full_name })}
                            description={t('disableDescription')}
                            confirmLabel={t('disable')}
                            destructive
                            onConfirm={() => update.mutateAsync({ id: u.id, status: 'disabled' })}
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
                    {r.builtin ? <Badge>{t('builtin')}</Badge> : <Badge tone="primary">{t('custom')}</Badge>}
                    <span className="text-xs text-muted-foreground">{t('permCount', { n: r.permissions.length })} · {t('userCount', { n: r.users })}</span>
                    {!r.builtin && can('roles:manage') ? (
                      <span className="ms-auto flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(r)}><Pencil aria-hidden /> {tc('edit')}</Button>
                        <ConfirmDialog trigger={<Button size="sm" variant="ghost" aria-label={t('deleteRole', { name: r.name })}><Trash2 aria-hidden /></Button>} title={t('deleteRole', { name: r.name })} confirmLabel={tc('delete')} destructive onConfirm={() => delRole.mutateAsync(r.id)} />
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
