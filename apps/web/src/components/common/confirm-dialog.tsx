'use client';
import { useState, type ReactNode } from 'react';
import { AlertDialog as A } from 'radix-ui';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input, Select, Textarea } from '@/components/ui/input';
import { useErrorMessage } from './states';

export interface ConfirmValues {
  reason: string;
  durationMin: number | null;
}

interface ConfirmDialogProps {
  trigger: ReactNode;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  destructive?: boolean;
  /** Require a free-text reason (audited). */
  requireReason?: boolean;
  /** Offer an expiry (minutes) — emergency actions always auto-expire. */
  durations?: number[];
  /** Type-to-confirm phrase for the most dangerous actions. */
  confirmPhrase?: string;
  onConfirm: (values: ConfirmValues) => Promise<unknown> | unknown;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function buildConfirmSchema(opts: { requireReason: boolean; confirmPhrase?: string | undefined; hasDuration: boolean }) {
  return z.object({
    reason: opts.requireReason ? z.string().trim().min(5, 'reasonMin').max(500, 'reasonMax') : z.string().max(500, 'reasonMax'),
    duration: opts.hasDuration ? z.coerce.number().int().positive() : z.any().optional(),
    phrase: opts.confirmPhrase ? z.string().refine((v) => v.trim().toUpperCase() === opts.confirmPhrase!.toUpperCase(), 'phrase') : z.any().optional(),
  });
}

export function ConfirmDialog({ trigger, title, description, confirmLabel, destructive, requireReason = false, durations, confirmPhrase, onConfirm, open, onOpenChange }: ConfirmDialogProps) {
  const t = useTranslations('confirm');
  const tc = useTranslations('common');
  const errMsg = useErrorMessage();
  const [innerOpen, setInnerOpen] = useState(false);
  const isOpen = open ?? innerOpen;
  const setOpen = onOpenChange ?? setInnerOpen;
  const [submitError, setSubmitError] = useState<string | null>(null);
  const schema = buildConfirmSchema({ requireReason, confirmPhrase, hasDuration: Boolean(durations?.length) });
  const form = useForm<{ reason: string; duration?: number | string; phrase?: string }>({
    resolver: zodResolver(schema) as never,
    defaultValues: { reason: '', duration: durations?.[0], phrase: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const submit = form.handleSubmit(async (v) => {
    setSubmitError(null);
    try {
      await onConfirm({ reason: v.reason.trim(), durationMin: durations?.length ? Number(v.duration) : null });
      form.reset();
      setOpen(false);
    } catch (err) {
      setSubmitError(errMsg(err));
    }
  });

  return (
    <A.Root
      open={isOpen}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          form.reset();
          setSubmitError(null);
        }
      }}
    >
      <A.Trigger asChild>{trigger}</A.Trigger>
      <A.Portal>
        <A.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <A.Content className="fixed left-1/2 top-1/2 z-50 grid max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-lg border bg-surface p-5 shadow-pop data-[state=open]:animate-enter">
          <A.Title className="text-lg font-semibold">{title}</A.Title>
          <A.Description asChild>
            <div className="text-sm text-muted-foreground">{description ?? t('defaultDescription')}</div>
          </A.Description>
          <form onSubmit={submit} className="grid gap-3" noValidate>
            {requireReason ? (
              <Field label={t('reason')} required error={errors.reason ? t(errors.reason.message as 'reasonMin') : undefined} description={t('reasonHint')}>
                <Textarea {...form.register('reason')} rows={3} autoFocus />
              </Field>
            ) : null}
            {durations?.length ? (
              <Field label={t('expiresIn')} required>
                <Select {...form.register('duration')}>
                  {durations.map((d) => (
                    <option key={d} value={d}>
                      {d >= 60 ? t('hours', { count: d / 60 }) : t('minutes', { count: d })}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            {confirmPhrase ? (
              <Field label={t('typeToConfirm', { phrase: confirmPhrase })} required error={errors.phrase ? t('phraseMismatch') : undefined}>
                <Input {...form.register('phrase')} autoComplete="off" />
              </Field>
            ) : null}
            {submitError ? (
              <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {submitError}
              </p>
            ) : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <A.Cancel asChild>
                <Button variant="outline">{tc('cancel')}</Button>
              </A.Cancel>
              <Button type="submit" variant={destructive ? 'destructive' : 'default'} loading={isSubmitting}>
                {confirmLabel}
              </Button>
            </div>
          </form>
        </A.Content>
      </A.Portal>
    </A.Root>
  );
}
