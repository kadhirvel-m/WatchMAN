'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Building2, Plus } from 'lucide-react';
import { api } from '@/lib/api/client';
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
  address: z.string().trim().min(5, 'min').max(200, 'max'),
  city: z.string().trim().min(2, 'min').max(60, 'max'),
  connection: z.enum(['connector', 'port_forward', 'fibre']),
});

function NewSite() {
  const t = useTranslations('sites');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const form = useForm<z.infer<typeof siteSchema>>({ resolver: zodResolver(siteSchema), defaultValues: { name: '', address: '', city: '', connection: 'connector' } });
  const e = form.formState.errors;
  const create = useMutation({
    mutationFn: api.createSite,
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
          <Field label={t('address')} required error={e.address ? tv(e.address.message ?? 'required', { n: 5 }) : undefined}>
            <Input {...form.register('address')} />
          </Field>
          <Field label={t('city')} required error={e.city ? tv(e.city.message ?? 'required', { n: 2 }) : undefined}>
            <Input {...form.register('city')} />
          </Field>
          <Field label={t('connection')} description={conn === 'port_forward' ? t('portForwardWarning') : t(`connectionHint.${conn}`)}>
            <Select {...form.register('connection')}>
              {(['connector', 'port_forward', 'fibre'] as const).map((c) => <option key={c} value={c}>{t(`connections.${c}`)}</option>)}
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
  const sites = useQuery({ queryKey: ['sites'], queryFn: api.sites });
  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={<Can perm="sites:write"><NewSite /></Can>} />
      <QueryView query={sites} rows={4} empty={<EmptyState title={t('empty')} icon={<Building2 />} />}>
        {(list) => (
          <ul className="grid gap-3 md:grid-cols-2">
            {list.map((s) => (
              <li key={s.id}>
                <Link href={`/sites/${s.id}`} className="grid gap-2 rounded-lg border bg-surface p-4 shadow-card hover:border-primary">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{s.name}</span>
                    <Badge tone={s.status === 'online' ? 'success' : s.status === 'partial' ? 'warning' : s.status === 'maintenance' ? 'info' : 'danger'}>{t(`status.${s.status}`)}</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{s.address}, {s.city}</p>
                  <p className="tabular text-sm">{t('camerasOnline', { online: s.cameras_online, total: s.cameras_total })} · {t(`connections.${s.connection}`)}</p>
                  {s.shadow_mode_until ? <Badge tone="info" className="justify-self-start">{t('shadowMode')}</Badge> : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </QueryView>
    </>
  );
}
