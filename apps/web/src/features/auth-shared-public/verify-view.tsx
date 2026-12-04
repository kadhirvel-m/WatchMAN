'use client';
import { useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, FileSearch, FileVideo, Fingerprint, Lock, Printer, RotateCcw, ShieldAlert, ShieldCheck, Upload, WifiOff, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Field, Input } from '@/components/ds/input';
import { Progress } from '@/components/ds/progress';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { useOnline } from '@/features/auth-shared-kit/hooks';
import { hashBlob, isSha256 } from '@/features/auth-shared-kit/sha256';
import { CopyButton, FormAlert, KeyValue } from '@/features/auth-shared-kit/widgets';
import { PublicError, verifyHash, type EvidenceCertificate } from './public-api';

type Hashing = { name: string; size: number; progress: number } | null;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** /verify — hash a file in the browser (never uploaded) or paste a hash; look the hash up; show the certificate. */
export function VerifyView({ initialHash }: { initialHash: string | null }) {
  const t = useTranslations('evidenceVerify');
  const online = useOnline();
  const [hash, setHash] = useState<string | null>(initialHash && isSha256(initialHash.toLowerCase()) ? initialHash.toLowerCase() : null);
  const [badLink] = useState(Boolean(initialHash) && !isSha256((initialHash ?? '').toLowerCase()));
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const [hashing, setHashing] = useState<Hashing>(null);
  const [paste, setPaste] = useState('');
  const [pasteErr, setPasteErr] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const q = useQuery({ queryKey: ['public-verify', hash], queryFn: () => verifyHash(hash!), enabled: Boolean(hash) && online, retry: false, staleTime: Infinity });

  const pick = async (f: File | undefined) => {
    if (!f) return;
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setHash(null);
    setFile({ name: f.name, size: f.size });
    setHashing({ name: f.name, size: f.size, progress: 0 });
    try {
      const h = await hashBlob(f, (p) => setHashing({ name: f.name, size: f.size, progress: p }), ctrl.signal);
      setHash(h);
    } catch {
      setFile(null);
    } finally {
      if (abort.current === ctrl) setHashing(null);
    }
  };
  const cancel = () => {
    abort.current?.abort();
    setHashing(null);
    setFile(null);
  };
  const submitPaste = (e: React.FormEvent) => {
    e.preventDefault();
    const v = paste.trim().toLowerCase().replace(/^sha256[:\s]*/, '');
    if (!isSha256(v)) return setPasteErr(t('hashInvalid'));
    setPasteErr(null);
    setFile(null);
    setHash(v);
  };
  const reset = () => {
    setHash(null);
    setFile(null);
    setPaste('');
    if (typeof window !== 'undefined' && window.location.search) window.history.replaceState(null, '', '/verify');
  };

  const result = q.data;
  return (
    <div className="grid gap-6" data-testid="verify">
      <div className="text-center">
        <span className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-accent text-primary">
          <ShieldCheck className="size-6" aria-hidden />
        </span>
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{t('title')}</h1>
        <p className="mx-auto mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">{t('subtitle')}</p>
      </div>

      {badLink ? <FormAlert tone="warning">{t('badLink')}</FormAlert> : null}

      {!hash && !hashing ? (
        <div className="grid gap-4">
          <div
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); void pick(e.dataTransfer.files[0]); }}
            className={cn('grid place-items-center gap-3 rounded-2xl border-2 border-dashed p-8 text-center transition-colors', drag ? 'border-primary bg-accent' : 'border-border-strong bg-surface')}
            data-testid="dropzone"
          >
            <Upload className="size-8 text-faint" aria-hidden />
            <div>
              <p className="text-[14px] font-medium">{t('drop')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('dropHint')}</p>
            </div>
            <input ref={input} type="file" className="sr-only" onChange={(e) => void pick(e.target.files?.[0])} aria-label={t('choose')} data-testid="verify-file" tabIndex={-1} />
            <Button variant="secondary" onClick={() => input.current?.click()}>
              <FileVideo aria-hidden />
              {t('choose')}
            </Button>
            <p className="flex items-center gap-1.5 text-2xs text-success">
              <Lock className="size-3" aria-hidden />
              {t('neverUploaded')}
            </p>
          </div>
          <form onSubmit={submitPaste} className="grid gap-2 rounded-xl border border-border bg-surface p-4" noValidate>
            <Field label={t('pasteLabel')} hint={t('pasteHint')} error={pasteErr ?? undefined}>
              {(p) => <Input {...p} value={paste} onChange={(e) => setPaste(e.target.value)} className="font-mono text-xs" spellCheck={false} autoComplete="off" placeholder="e3b0c442…" data-testid="verify-hash" />}
            </Field>
            <div className="flex justify-end">
              <Button type="submit" variant="outline" size="sm" data-testid="verify-hash-submit">
                <FileSearch aria-hidden />
                {t('check')}
              </Button>
            </div>
          </form>
        </div>
      ) : null}

      {hashing ? (
        <div className="grid gap-3 rounded-xl border border-border bg-surface p-5" role="status" aria-live="polite" data-testid="hashing">
          <div className="flex flex-wrap items-center gap-2">
            <Fingerprint className="size-5 text-primary" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{t('hashing', { name: hashing.name })}</span>
            <span className="tabular text-xs text-muted-foreground">{Math.round(hashing.progress * 100)}%</span>
          </div>
          <Progress value={hashing.progress * 100} label={t('hashingLabel')} />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{t('hashingNote', { size: formatBytes(hashing.size) })}</span>
            <Button size="sm" variant="ghost" onClick={cancel}>
              <X aria-hidden />
              {t('cancel')}
            </Button>
          </div>
        </div>
      ) : null}

      {hash ? (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-2/60 px-3 py-2">
            <Fingerprint className="size-4 shrink-0 text-faint" aria-hidden />
            <span className="text-2xs font-medium uppercase tracking-wide text-faint">SHA-256</span>
            <code className="min-w-0 flex-1 break-all font-mono text-2xs" data-testid="verify-sha">
              {hash}
            </code>
            <CopyButton value={hash} label={t('copyHash')} />
          </div>
          {file ? <p className="text-xs text-muted-foreground">{t('fileLine', { name: file.name, size: formatBytes(file.size) })}</p> : null}
          {!online ? (
            <FormAlert tone="warning" data-testid="verify-offline">
              <span className="inline-flex items-center gap-1.5">
                <WifiOff className="size-4" aria-hidden />
                {t('offline')}
              </span>
            </FormAlert>
          ) : q.isPending ? (
            <div role="status" className="rounded-xl border border-border bg-surface p-5 text-[13px] text-muted-foreground">
              {t('checking')}
            </div>
          ) : q.isError ? (
            <FormAlert action={<Button size="sm" variant="secondary" onClick={() => void q.refetch()}>{t('retry')}</Button>}>
              {q.error instanceof PublicError && q.error.status === 429 ? t('rateLimited') : q.error instanceof PublicError && q.error.status === 501 ? t('unavailable') : t('error')}
            </FormAlert>
          ) : result?.match ? (
            <Certificate c={result.certificate} />
          ) : (
            <div className="grid gap-3 rounded-2xl border border-warning/40 bg-warning-bg p-5" data-testid="verify-nomatch" role="status">
              <p className="flex items-center gap-2 text-base font-semibold text-warning">
                <ShieldAlert className="size-5" aria-hidden />
                {t('noMatch')}
              </p>
              <p className="text-[13px] leading-5">{t('noMatchBody')}</p>
              <ul className="ms-5 list-disc text-xs leading-5 text-muted-foreground">
                <li>{t('reason.edited')}</li>
                <li>{t('reason.whatsapp')}</li>
                <li>{t('reason.other')}</li>
              </ul>
            </div>
          )}
          <div className="flex flex-wrap justify-center gap-2 print:hidden">
            <Button variant="outline" onClick={reset} data-testid="verify-again">
              <RotateCcw aria-hidden />
              {t('again')}
            </Button>
            {result?.match ? (
              <Button variant="secondary" onClick={() => window.print()}>
                <Printer aria-hidden />
                {t('print')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <section aria-labelledby="how" className="rounded-xl border border-border bg-surface p-4 print:hidden">
        <h2 id="how" className="text-[13px] font-semibold">
          {t('howTitle')}
        </h2>
        <ol className="mt-2 grid gap-1.5 text-xs leading-5 text-muted-foreground sm:grid-cols-3">
          <li>{t('how.one')}</li>
          <li>{t('how.two')}</li>
          <li>{t('how.three')}</li>
        </ol>
      </section>
    </div>
  );
}

function Certificate({ c }: { c: EvidenceCertificate }) {
  const t = useTranslations('evidenceVerify');
  const f = useFormatter();
  const dt = (iso: string) => f.dateTime(new Date(iso), { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return (
    <article className="overflow-hidden rounded-2xl border border-success/40 bg-surface shadow-card" data-testid="verify-match" aria-labelledby="cert-title">
      <div className="flex flex-wrap items-center gap-3 bg-success-bg px-5 py-4">
        <BadgeCheck className="size-7 text-success" aria-hidden />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h2 id="cert-title" className="text-base font-semibold text-success">
            {t('match')}
          </h2>
          <p className="text-xs text-muted-foreground">{t('matchBody', { org: c.organisation })}</p>
        </div>
        <Badge tone="success">{c.evidence_id}</Badge>
      </div>
      <dl className="grid gap-3 p-5 sm:grid-cols-2">
        <KeyValue label={t('cert.file')}>{c.file_name}</KeyValue>
        <KeyValue label={t('cert.size')}>{formatBytes(c.bytes)}{c.duration_s ? ` · ${Math.floor(c.duration_s / 60)}:${String(c.duration_s % 60).padStart(2, '0')}` : ''}</KeyValue>
        <KeyValue label={t('cert.site')}>{c.site} · {c.camera}</KeyValue>
        <KeyValue label={t('cert.recorded')}>{dt(c.recorded_at)} IST</KeyValue>
        <KeyValue label={t('cert.exported')}>{dt(c.exported_at)} · {c.exported_by}</KeyValue>
        {c.case_ref ? <KeyValue label={t('cert.case')}>{c.case_ref}</KeyValue> : null}
        <KeyValue label={t('cert.signature')}>
          <span className="font-mono text-2xs">{c.signature_alg.toUpperCase()} · {c.key_fingerprint}</span>
        </KeyValue>
      </dl>
      <div className="border-t border-border-subtle px-5 py-4">
        <h3 className="mb-3 text-xs font-semibold">{t('custody')}</h3>
        <Timeline label={t('custody')}>
          {c.custody.map((e, i) => (
            <TimelineItem key={e.at} icon={<ShieldCheck />} tone={i === 0 ? 'success' : 'neutral'} title={`${t(`action.${e.action}`)} · ${e.by}`} meta={dt(e.at)} last={i === c.custody.length - 1} />
          ))}
        </Timeline>
      </div>
    </article>
  );
}
