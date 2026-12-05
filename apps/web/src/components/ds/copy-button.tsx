'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Copy } from 'lucide-react';
import { IconButton } from './button';
import { toast } from './toast';

/** Writes text to the clipboard; resolves false when the browser refuses (insecure context, permission). */
export async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

/** Copy-to-clipboard icon button with a check-mark and toast feedback. */
export function CopyButton({ value, label, className, size = 'sm' }: { value: string; label: string; className?: string; size?: 'xs' | 'sm' }) {
  const t = useTranslations('common');
  const [done, setDone] = useState(false);
  return (
    <IconButton
      label={label}
      size={size}
      className={className}
      onClick={async () => {
        if (await copyText(value)) {
          setDone(true);
          toast.success(t('copied'));
          setTimeout(() => setDone(false), 1500);
        } else toast.error(t('copyFailed'));
      }}
    >
      {done ? <Check aria-hidden /> : <Copy aria-hidden />}
    </IconButton>
  );
}
