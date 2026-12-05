'use client';
import { forwardRef, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { AlertDialog as AD, Dialog as D } from 'radix-ui';
import { useTranslations } from 'next-intl';
import { TriangleAlert, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button, IconButton } from './button';
import { Input, Label } from './input';

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

const overlay = 'fixed inset-0 z-[60] animate-fade bg-overlay backdrop-blur-[2px]';
const panel =
  'fixed start-1/2 top-1/2 z-[61] grid max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 animate-pop gap-4 overflow-y-auto rounded-xl border border-border-strong bg-surface p-5 shadow-pop outline-none rtl:translate-x-1/2';

export const DialogContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof D.Content> & { size?: 'sm' | 'md' | 'lg'; hideClose?: boolean }>(function DialogContent(
  { className, children, size = 'md', hideClose, ...props },
  ref,
) {
  const t = useTranslations('ds');
  return (
    <D.Portal>
      <D.Overlay className={overlay} />
      <D.Content ref={ref} className={cn(panel, size === 'sm' ? 'max-w-sm' : size === 'lg' ? 'max-w-2xl' : 'max-w-lg', className)} {...props}>
        {children}
        {hideClose ? null : (
          <D.Close asChild>
            <IconButton label={t('close')} size="sm" tooltip={false} className="absolute end-3 top-3">
              <X aria-hidden />
            </IconButton>
          </D.Close>
        )}
      </D.Content>
    </D.Portal>
  );
});

export function DialogHeader({ title, description }: { title: string; description?: string }) {
  return (
    <div className="grid gap-1 pe-8">
      <D.Title className="text-base font-semibold tracking-tight">{title}</D.Title>
      {description ? <D.Description className="text-[13px] text-muted-foreground">{description}</D.Description> : <D.Description className="sr-only">{title}</D.Description>}
    </div>
  );
}

export function DialogFooter({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}>{children}</div>;
}

/**
 * Confirmation for destructive / high-impact actions. With `confirmText` the user must type the
 * phrase exactly before the confirm button unlocks ("typed confirmation").
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  confirmLabel,
  cancelLabel,
  confirmText,
  tone = 'danger',
  onConfirm,
  children,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Phrase the user has to type to enable the confirm button. */
  confirmText?: string;
  tone?: 'danger' | 'default';
  onConfirm: () => void | Promise<unknown>;
  children?: ReactNode;
}) {
  const t = useTranslations('ds');
  const [inner, setInner] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const isOpen = open ?? inner;
  const setOpen = (v: boolean) => {
    if (!v) setTyped('');
    (onOpenChange ?? setInner)(v);
  };
  const unlocked = !confirmText || typed.trim() === confirmText;
  return (
    <AD.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <AD.Trigger asChild>{trigger}</AD.Trigger> : null}
      <AD.Portal>
        <AD.Overlay className={overlay} />
        <AD.Content className={cn(panel, 'max-w-md')}>
          <div className="flex gap-3">
            {tone === 'danger' ? (
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-destructive-muted text-destructive">
                <TriangleAlert className="size-4" />
              </span>
            ) : null}
            <div className="grid gap-1">
              <AD.Title className="text-base font-semibold tracking-tight">{title}</AD.Title>
              <AD.Description className="text-[13px] text-muted-foreground">{description}</AD.Description>
            </div>
          </div>
          {children}
          {confirmText ? (
            <div className="grid gap-1.5">
              <Label htmlFor="ds-confirm-text">{t.rich('typeToConfirm', { phrase: confirmText, b: (c) => <b className="font-mono text-foreground">{c}</b> })}</Label>
              <Input id="ds-confirm-text" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
            </div>
          ) : null}
          <DialogFooter>
            <AD.Cancel asChild>
              <Button variant="secondary">{cancelLabel ?? t('cancel')}</Button>
            </AD.Cancel>
            <Button
              variant={tone === 'danger' ? 'destructive' : 'primary'}
              disabled={!unlocked}
              loading={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onConfirm();
                  setOpen(false);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {confirmLabel}
            </Button>
          </DialogFooter>
        </AD.Content>
      </AD.Portal>
    </AD.Root>
  );
}
