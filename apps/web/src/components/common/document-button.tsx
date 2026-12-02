'use client';
import type { ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Download } from 'lucide-react';
import type { DocumentLink, SignedObject } from '@/lib/api/types';
import { Button, type ButtonProps } from '@/components/ui/button';
import { useErrorMessage } from './states';

/** Only https signed URLs (Supabase Storage) and inline data: URLs (mock mode) are opened. */
export function isSafeDocumentUrl(url: string): boolean {
  try {
    const u = new URL(url, typeof window === 'undefined' ? 'http://localhost' : window.location.href);
    return u.protocol === 'https:' || (u.protocol === 'data:' && /^data:(application\/pdf|image\/[a-z+]+)[;,]/.test(url));
  } catch {
    return false;
  }
}

/**
 * Opens a short-lived signed URL. Same-origin / data: URLs download with the given file name; a
 * cross-origin Storage URL opens in a new tab (the browser ignores `download` across origins).
 */
export function openSignedUrl(url: string, filename?: string): boolean {
  if (!isSafeDocumentUrl(url)) return false;
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener noreferrer';
  a.target = '_blank';
  if (filename) a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

interface DocumentButtonProps extends Omit<ButtonProps, 'onClick' | 'children'> {
  label: ReactNode;
  /** Fetches the signed URL (generated PDF or stored object). */
  load: () => Promise<DocumentLink | SignedObject>;
}

/** Button that asks the gateway for a signed URL (audited) and opens it; shows the document's SHA-256. */
export function DocumentButton({ label, load, variant = 'outline', size = 'sm', ...props }: DocumentButtonProps) {
  const t = useTranslations('documents');
  const errMsg = useErrorMessage();
  const m = useMutation({
    mutationFn: load,
    onSuccess: (d) => {
      const name = 'filename' in d ? d.filename : undefined;
      if (!openSignedUrl(d.url, name)) {
        toast.error(t('unsafeUrl'));
        return;
      }
      toast.success('sha256' in d && d.sha256 ? t('readySha', { sha: d.sha256.slice(0, 12) }) : t('ready'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Button variant={variant} size={size} loading={m.isPending} onClick={() => m.mutate()} {...props}>
      <Download aria-hidden /> {label}
    </Button>
  );
}
