'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Building2, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
import { SITE_CONNECTIONS } from '@/lib/api/types';
import { bodyObject } from '@/lib/api/json';
import { cameraCounts, siteAddress, useCameras, useSites } from '@/lib/api/hooks';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, EmptyState, useErrorMessage } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Field } from '@/components/ui/field';
import { Input, Select } from '@/components/ui/input';
import { Dialog, DialogContent, DialogFooter, DialogTrigger } from '@/components/ui/dialog';
import { Can } from '@/components/common/me-context';

export const siteSchema = z.object({
  name: z.string().trim().min(2, 'min').max(80, 'max'),
  code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,16}$/, 'code'),
  kind: z.enum(['shop', 'showroom', 'warehouse', 'yard', 'hub', 'office', 'workshop']),
  address: z.string().trim().min(5, 'min').max(200, 'max'),
  city: z.string().trim().min(2, 'min').max(60, 'max'),
  connection: z.enum(SITE_CONNECTIONS),
});
const SITE_KINDS = siteSchema.shape.kind.options;

function NewSite() {
  const t = useTranslations('sites');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const form = useForm<z.infer<typeof siteSchema>>({ resolver: zodResolver(siteSchema), defaultValues: { name: '', code: '', kind: 'shop', address: '', city: '', connection: 'connector' } });
  const e = form.formState.errors;
  const create = useMutation({
    mutationFn: (v: z.infer<typeof siteSchema>) =>
      api.createSite({ name: v.name, code: v.code.toUpperCase(), kind: v.kind, connection_mode: v.connection, address: bodyObject({ line1: v.address, city: v.city }), timezone: 'Asia/Kolkata' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['sites'] });
      toast.success(t('created'));
      form.reset();
      setOpen(false);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const conn = useWatch({ control: form.control, name: 'connection' });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button><Plus aria-hidden /> {t('add')}</Button>
      </DialogTrigger>
      <DialogContent title={t('add')} description={t('addHint')} closeLabel={tc('close')}>
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
          <Field label={t('name')} required error={e.name ? tv(e.name.message ?? 'required', { n: 2 }) : undefined}>
            <Input {...form.register('name')} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('code')} required description={t('codeHint')} error={e.code ? tv('invalidFormat') : undefined}>
              <Input {...form.register('code')} autoCapitalize="characters" maxLength={16} />
            </Field>
            <Field label={t('kind')}>
              <Select {...form.register('kind')}>
                {SITE_KINDS.map((k) => <option key={k} value={k}>{t(`kinds.${k}`)}</option>)}
              </Select>
            </Field>
          </div>
          <Field label={t('address')} required error={e.address ? tv(e.address.message ?? 'required', { n: 5 }) : undefined}>
            <Input {...form.register('address')} />
          </Field>
          <Field label={t('city')} required error={e.city ? tv(e.city.message ?? 'required', { n: 2 }) : undefined}>
            <Input {...form.register('city')} />
          </Field>
          <Field label={t('connection')} description={conn === 'port_forward' ? t('portForwardWarning') : t(`connectionHint.${conn}`)}>
            <Select {...form.register('connection')}>
              {SITE_CONNECTIONS.map((c) => <option key={c} value={c}>{t(`connections.${c}`)}</option>)}
            </Select>
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={create.isPending}>{tc('create')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SitesView() {
  const t = useTranslations('sites');
  const sites = useSites();
  const cams = useCameras();
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={<Can perm="sites:write"><NewSite /></Can>} />
      <QueryView query={sites} rows={4} empty={<EmptyState title={t('empty')} icon={<Building2 />} />}>
        {(list) => (
          <ul className="grid gap-3 md:grid-cols-2">
            {list.map((s) => {
              const c = cameraCounts(cams.data, s.id);
              const a = siteAddress(s);
              const status = s.status ?? 'active';
              return (
              <li key={s.id}>
                <Link href={`/sites/${s.id}`} className="grid gap-2 rounded-lg border bg-surface p-4 shadow-card hover:border-primary">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{s.name}</span>
                    <Badge tone={status === 'active' ? 'success' : status === 'paused' || status === 'decommissioned' ? 'danger' : 'info'}>{t(`status.${status}`)}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{[a.line1, a.city].filter(Boolean).join(', ')}</p>
                  <p className="tabular text-sm">{t('camerasOnline', { online: c.online, total: c.total })} · {t(`connections.${s.connection_mode ?? 'connector'}`)}</p>
                  {s.shadow_mode_until ? <Badge tone="info" className="justify-self-start">{t('shadowMode')}</Badge> : null}
                </Link>
              </li>
              );
            })}
          </ul>
        )}
      </QueryView>
    </>
  );
}
