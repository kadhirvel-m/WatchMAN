'use client';
/**
 * /crime-network — BL-43 association crime alerts: jewellers in the district share recce sightings and thefts.
 * Opt-in; posts are moderated before anyone sees them (your own stay "waiting for review" here), faces in stills
 * are blurred, author names are masked, and every alert expires after 30 days.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Car, Clock, Megaphone, Plus, ShieldCheck } from 'lucide-react';
import { get, post } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useFmt } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { ListSkeleton, MonError, WriteGateBanner, gateHint, noteWriteError, useWriteGate } from '@/features/monitor-shared/ui';

type CrimeAlert = ResponseOf<'/crime-alerts', 'get'>['items'][number];
const DISTRICTS = ['Chennai', 'Coimbatore', 'Madurai', 'Tiruchirappalli', 'Salem'] as const;
const PLATE = /^[A-Z]{2}\s?\d{1,2}\s?[A-Z]{0,3}\s?\d{1,4}$/;

export const crimeSchema = z.object({
  title: z.string().trim().min(5).max(120),
  body: z.string().trim().min(10).max(1000),
  district: z.string().optional(),
  plates: z
    .string()
    .optional()
    .refine((s) => !s || s.split(',').map((p) => p.trim().toUpperCase()).filter(Boolean).every((p) => PLATE.test(p)), 'plate'),
});
type CrimeForm = z.input<typeof crimeSchema>;
export const splitPlates = (s: string | undefined) => (s ?? '').split(',').map((p) => p.trim().toUpperCase().replace(/\s+/g, ' ')).filter(Boolean);

export function CrimeNetworkView() {
  const t = useTranslations('crimeNet');
  const tg = useTranslations('monShared');
  const gate = useWriteGate('incidents:write');
  const [district, setDistrict] = useState('all');
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState<CrimeAlert[]>([]);
  const q = useQuery({ queryKey: ['crime-alerts', district], queryFn: () => get('/crime-alerts', { query: district === 'all' ? {} : { district } }) });
  const items = useMemo(() => [...mine.filter((m) => district === 'all' || m.district === district), ...(q.data?.items ?? []).filter((x) => !mine.some((m) => m.id === x.id))], [mine, q.data, district]);
  return (
    <>
      <WriteGateBanner />
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button onClick={() => setOpen(true)} disabled={!gate.allowed} title={gateHint(tg, gate.reason)} data-testid="crime-new">
            <Plus aria-hidden />
            {t('share')}
          </Button>
        }
      />
      <div className="mb-4 flex items-start gap-3 rounded-lg border border-border bg-surface p-3 text-sm" role="note">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <p className="text-muted-foreground">{t('rules')}</p>
      </div>
      <div className="mb-4 w-56 max-w-full">
        <Select size="sm" label={t('district')} value={district} onValueChange={setDistrict} options={[{ value: 'all', label: t('allDistricts') }, ...DISTRICTS.map((d) => ({ value: d, label: t(`districts.${d}`) }))]} />
      </div>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : q.isPending ? (
        <Card><ListSkeleton rows={3} /></Card>
      ) : items.length === 0 ? (
        <Card><EmptyState icon={<Megaphone />} title={t('empty')} description={t('emptyHint')} /></Card>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {items.map((a) => <AlertCard key={a.id} a={a} />)}
        </ul>
      )}
      {open ? <ShareDialog onClose={() => setOpen(false)} onPosted={(row) => setMine((m) => [row, ...m])} /> : null}
    </>
  );
}

function AlertCard({ a }: { a: CrimeAlert }) {
  const t = useTranslations('crimeNet');
  const fmt = useFmt();
  return (
    <li>
      <Card className="h-full" data-testid="crime-alert">
        <CardContent className="grid gap-3 pt-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-semibold">{a.title}</p>
              <p className="text-xs text-muted-foreground">{a.author_masked}{a.district ? ` · ${a.district}` : ''} · {fmt.dateTime(a.occurred_at ?? a.created_at)}</p>
            </div>
            <Badge size="sm" tone={a.status === 'published' ? 'info' : a.status === 'pending' ? 'warning' : 'neutral'}>{t(`status.${a.status}`)}</Badge>
          </div>
          <p className="text-sm">{a.body}</p>
          {a.plates.length ? (
            <div className="flex flex-wrap gap-1.5">
              {a.plates.map((p) => <Badge key={p} tone="outline" className="font-mono"><Car aria-hidden />{p}</Badge>)}
            </div>
          ) : null}
          {a.stills.length ? (
            <div className="grid grid-cols-3 gap-2">
              {a.stills.slice(0, 3).map((s, i) => <SignedImg key={s} src={s} alt={t('stillAlt', { n: i + 1 })} className="aspect-video w-full rounded object-cover" />)}
            </div>
          ) : null}
          <p className="flex items-center gap-1 text-2xs text-faint"><Clock className="size-3" aria-hidden />{t('expires', { date: fmt.date(a.expires_at) })}</p>
        </CardContent>
      </Card>
    </li>
  );
}

function ShareDialog({ onClose, onPosted }: { onClose: () => void; onPosted: (r: CrimeAlert) => void }) {
  const t = useTranslations('crimeNet');
  const tg = useTranslations('monShared');
  const errMsg = useErrorMessage();
  const form = useForm<CrimeForm>({ resolver: zodResolver(crimeSchema), defaultValues: { title: '', body: '', district: 'Chennai', plates: '' } });
  const m = useMutation({
    mutationFn: (v: CrimeForm) => post('/crime-alerts', { body: { title: v.title.trim(), body: v.body.trim(), ...(v.district ? { district: v.district } : {}), plates: splitPlates(v.plates) } }),
    onSuccess: (r) => {
      onPosted(r);
      toast.success(t('sent'));
      onClose();
    },
    onError: (e) => {
      noteWriteError(e);
      toast.error(errMsg(e));
    },
  });
  const err = form.formState.errors;
  const district = useWatch({ control: form.control, name: 'district' });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={t('share')} description={t('shareHint')} />
        <form id="crime-form" className="grid gap-3" onSubmit={form.handleSubmit((v) => m.mutate(v))} noValidate>
          <Field label={t('f.title')} error={err.title ? t('errors.title') : undefined}>{(p) => <Input {...p} {...form.register('title')} placeholder={t('f.titlePh')} />}</Field>
          <Field label={t('f.body')} error={err.body ? t('errors.body') : undefined}>{(p) => <Textarea {...p} rows={4} {...form.register('body')} placeholder={t('f.bodyPh')} />}</Field>
          <Select label={t('district')} value={district} onValueChange={(v) => form.setValue('district', v)} options={DISTRICTS.map((d) => ({ value: d, label: t(`districts.${d}`) }))} />
          <Field label={t('f.plates')} hint={t('f.platesHint')} error={err.plates ? t('errors.plates') : undefined}>{(p) => <Input {...p} {...form.register('plates')} className="font-mono uppercase" placeholder="TN 09 AB 1234" />}</Field>
          <p className="text-xs text-muted-foreground">{t('moderation')}</p>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button type="submit" form="crime-form" loading={m.isPending}>{t('send')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
