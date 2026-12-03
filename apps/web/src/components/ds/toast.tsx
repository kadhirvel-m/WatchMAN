'use client';
import { useTheme } from 'next-themes';
import { Toaster as Sonner, toast } from 'sonner';

/** Themed toast host (sonner). Use `toast.*` from this module so call sites stay on the design system. */
export function Toaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Sonner
      theme={resolvedTheme === 'light' ? 'light' : 'dark'}
      position="bottom-right"
      closeButton
      gap={8}
      visibleToasts={4}
      toastOptions={{
        duration: 5000,
        classNames: {
          toast: '!rounded-xl !border !border-border-strong !bg-surface-2 !text-foreground !shadow-pop !text-[13px] !font-sans !gap-2.5',
          description: '!text-muted-foreground',
          actionButton: '!bg-surface-3 !text-foreground !border !border-border-strong !rounded-md !h-7 !px-2.5 !text-xs !font-medium',
          cancelButton: '!bg-transparent !text-muted-foreground',
          closeButton: '!bg-surface-3 !border-border-strong !text-muted-foreground',
          success: '[&_[data-icon]]:!text-success',
          error: '[&_[data-icon]]:!text-destructive',
          warning: '[&_[data-icon]]:!text-warning',
          info: '[&_[data-icon]]:!text-info',
        },
      }}
    />
  );
}

export { toast };
