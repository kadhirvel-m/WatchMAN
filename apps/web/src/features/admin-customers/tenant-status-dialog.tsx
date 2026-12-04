'use client';
import { useState, type ReactNode } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ShieldAlert } from 'lucide-react';
import { api, ApiError } from '@/lib/api/client';
import type { Tenant } from '@/lib/api/types';
import { Button, IconButton } from '@/components/ds/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { useErrorMessage } from '@/components/ds/states';
import { ConflictNotice, NativeSelect, useOnline } from '@/features/admin-shared/components';

export const STATUS_CHOICES = ['active', 'suspended', 'read_only', 'closed'] as const;
export type StatusChoice = (typeof STATUS_CHOICES)[number];

/** Maps a stored tenant status onto the PATCH vocabulary. */
export const choiceOf = (status: string | null | undefined): StatusChoice =>
  status === 'paused' ? 'suspended' : status === 'cancelled' ? 'closed' : status === 'read_only' ? 'read_only' : 'active';

export const tenantStatusSchema = z.object({ status: z.enum(STATUS_CHOICES), reason: z.string().trim().min(5, 'reason').max(1000, 'reasonMax'), confirm: z.string().optional() });

/**
 * Super admin: set a tenant active / suspended / read-only / closed with a reason (PATCH /tenants/{id}/status,
 * audited). Closing needs the tenant's name typed. Data is never deleted (P11).
 */
export function TenantStatusDialog({ tenant, trigger }: { tenant: Tenant; trigger?: ReactNode }) {
  const t = useTranslations('customers.status');
  const tc = useTranslations('common');
  const tk = useTranslations('adminKit.tenantStatus');
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [conflict, setConflict] = useState(false);
  const current = choiceOf(tenant.status);
  type V = z.infer<typeof tenantStatusSchema>;
  const form = useForm<V>({ resolver: zodResolver(tenantStatusSchema), defaultValues: { status: current === 'active' ? 'suspended' : 'active', reason: '', confirm: '' } });
  const status = useWatch({ control: form.control, name: 'status' });
  const needsPhrase = status === 'closed';
  const phrase = tenant.name ?? '';
  const m = useMutation({
    mutationFn: (v: V) => api.admin.setTenantStatus(tenant.id ?? '', { status: v.status, reason: v.reason.trim() }),
    onSuccess: (x) => {
      void qc.invalidateQueries({ queryKey: ['tenants'] });
      const s = x.status ?? '';
      toast.success(t('changed', { name: x.name ?? '', status: tk.has(s) ? tk(s) : s }));
      setOpen(false);
      form.reset();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.isConflict) setConflict(true);
      else toast.error(errMsg(e));
    },
  });
  const e = form.formState.errors;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setConflict(false);
      }}
    >
      {trigger ? (
        <span onClickCapture={() => setOpen(true)}>{trigger}</span>
      ) : (
        <IconButton label={t('changeFor', { name: tenant.name ?? '' })} size="sm" onClick={() => setOpen(true)} data-testid="tenant-status">
          <ShieldAlert aria-hidden />
        </IconButton>
      )}
      <DialogContent>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={form.handleSubmit((v) => {
            if (needsPhrase && (v.confirm ?? '').trim() !== phrase) {
              form.setError('confirm', { message: 'phrase' });
              return;
            }
            m.mutate(v);
          })}
        >
          <DialogHeader title={t('changeFor', { name: tenant.name ?? '' })} description={t('hint')} />
          {conflict ? (
            <ConflictNotice
              onReload={() => {
                setConflict(false);
                void qc.invalidateQueries({ queryKey: ['tenants'] });
              }}
            />
          ) : null}
          <Field label={tc('status')}>
            {(p) => (
              <NativeSelect {...p} {...form.register('status')}>
                {STATUS_CHOICES.map((s) => (
                  <option key={s} value={s}>
                    {t(`choices.${s}`)}
                    {s === current ? ` · ${t('current')}` : ''}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t(`effects.${status}`)}</p>
          <Field label={t('reason')} hint={t('reasonHint')} error={e.reason ? t('reasonError') : undefined}>
            {(p) => <Textarea rows={3} maxLength={1000} {...p} {...form.register('reason')} />}
          </Field>
          {needsPhrase ? (
            <Field label={t('typeName', { name: phrase })} error={e.confirm ? t('phraseError') : undefined}>
              {(p) => <Input autoComplete="off" {...p} {...form.register('confirm')} />}
            </Field>
          ) : null}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {tc('cancel')}
            </Button>
            <Button type="submit" variant={status === 'active' ? 'primary' : 'destructive'} loading={m.isPending} disabled={!online} data-testid="tenant-status-save">
              {t('apply')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
