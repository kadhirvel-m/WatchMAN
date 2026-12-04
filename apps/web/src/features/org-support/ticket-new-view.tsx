'use client';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Paperclip, Send } from 'lucide-react';
import { post } from '@/lib/api/client';
import { useSites } from '@/lib/api/hooks';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { Field, Input, Textarea } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { StandingBanner, useWriteGate } from '@/features/org-shared/standing';
import { BackLink, FormSection, GatedButton, useEnumLabel, useFieldError } from '@/features/org-shared/ui';
import { CATEGORIES, PRIORITIES, SLA_HOURS } from './shared';

const NO_SITE = '__none';
export const ticketSchema = z.object({
  category: z.enum(CATEGORIES),
  priority: z.enum(PRIORITIES),
  site_id: z.string(),
  subject: z.string().trim().min(5, 'min').max(300, 'max'),
  description: z.string().trim().max(20000, 'max'),
});
export type TicketForm = z.infer<typeof ticketSchema>;

export function toTicketBody(v: TicketForm) {
  return {
    category: v.category,
    priority: v.priority,
    subject: v.subject.trim(),
    channel: 'web' as const,
    ...(v.site_id && v.site_id !== NO_SITE ? { site_id: v.site_id } : {}),
    ...(v.description.trim() ? { description: v.description.trim() } : {}),
  };
}

export function TicketNewView() {
  const t = useTranslations('supportTickets.new');
  const categoryLabel = useEnumLabel('supportTickets.category');
  const priorityLabel = useEnumLabel('supportTickets.priority');
  const router = useRouter();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const fe = useFieldError();
  // P11: raising a ticket stays open while the account is read-only for non-payment.
  const gate = useWriteGate('support:create', { whileFrozen: true });
  const sites = useSites();
  const form = useForm<TicketForm>({ resolver: zodResolver(ticketSchema), defaultValues: { category: 'camera', priority: 'p3', site_id: NO_SITE, subject: '', description: '' } });
  const e = form.formState.errors;
  const priority = useWatch({ control: form.control, name: 'priority' });
  const create = useMutation({
    mutationFn: (v: TicketForm) => post('/support-tickets', { body: toTicketBody(v) }),
    onSuccess: (tk) => {
      toast.success(t('created', { number: tk.number ?? '' }));
      void qc.invalidateQueries({ queryKey: ['support-tickets'] });
      router.push(`/support/${tk.id}`);
    },
    onError: (err) => toast.error(errMsg(err)),
  });
  const sel = (name: 'category' | 'priority' | 'site_id', options: { value: string; label: string }[], hint?: string) => (
    <Field label={t(name)} hint={hint}>
      {(p) => <Controller control={form.control} name={name} render={({ field }) => <Select id={p.id} value={field.value} onValueChange={field.onChange} options={options} />} />}
    </Field>
  );

  return (
    <div className="grid min-w-0 gap-5 [&>*]:min-w-0">
      <StandingBanner />
      <div>
        <BackLink href="/support">{t('back')}</BackLink>
        <PageHeader title={t('title')} description={t('subtitle')} />
      </div>
      <Card>
        <CardContent className="py-5">
          <form noValidate onSubmit={form.handleSubmit((v) => create.mutate(v))} className="grid gap-6">
            <FormSection title={t('about')} description={t('aboutHint')}>
              <div className="grid gap-4 sm:grid-cols-2">
                {sel('category', CATEGORIES.map((v) => ({ value: v, label: categoryLabel(v) })))}
                {sel('priority', PRIORITIES.map((v) => ({ value: v, label: priorityLabel(v) })), t('priorityHint', { hours: SLA_HOURS[priority] ?? 24 }))}
                {sel('site_id', [{ value: NO_SITE, label: t('noSite') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))])}
              </div>
            </FormSection>
            <FormSection title={t('problem')} description={t('problemHint')}>
              <div className="grid gap-4">
                <Field label={t('subject')} error={fe(e.subject)}>{(p) => <Input {...p} {...form.register('subject')} placeholder={t('subjectPlaceholder')} />}</Field>
                <Field label={t('description')} hint={t('descriptionHint')} error={fe(e.description)}>{(p) => <Textarea {...p} rows={6} {...form.register('description')} />}</Field>
                <div className="flex items-start gap-2 rounded-lg border border-dashed border-border-strong px-3 py-3 text-xs text-muted-foreground" data-testid="attachments-unavailable">
                  <Paperclip className="size-4 shrink-0" aria-hidden />
                  <span><span className="font-medium text-foreground">{t('attachments')}</span> — {t('attachmentsUnavailable')}</span>
                </div>
              </div>
            </FormSection>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => router.push('/support')}>{t('cancel')}</Button>
              <GatedButton gate={gate} type="submit" loading={create.isPending} data-testid="submit-ticket">
                <Send aria-hidden />
                {t('submit')}
              </GatedButton>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
