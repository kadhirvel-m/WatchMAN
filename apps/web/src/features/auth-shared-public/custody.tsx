'use client';
import { useFormatter, useTranslations } from 'next-intl';
import { History } from 'lucide-react';
import type { CustodyEvent } from './public-api';

const KNOWN_ACTIONS = [
  'evidence_pack.create', 'evidence.seal', 'evidence.sign', 'evidence.pdf_generated', 'evidence.certificate', 'evidence.certificate_download', 'evidence.downloaded',
  'evidence.verify', 'legal_hold.create', 'certificate.create', 'clip.requested', 'clip.viewed', 'clip.link_opened', 'shipment.share', 'shipment.share_whatsapp',
  'shipment.proof_opened',
] as const;
const KNOWN_ROLES = ['system', 'watchman_staff', 'member', 'tenant_owner', 'tenant_admin', 'site_manager', 'viewer', 'auditor', 'technician', 'dealer_admin', 'dealer_agent', 'support_agent', 'super_admin'] as const;

/**
 * Public chain of custody (GET /public/verify/{sha256}, GET /public/proof/{token}): when, what and the actor's role.
 * The gateway never sends names, ids or IPs here; unknown actions fall back to a readable form of the audit action.
 */
export function CustodyTrail({ events, testId = 'custody' }: { events: CustodyEvent[]; testId?: string }) {
  const t = useTranslations('publicCustody');
  const f = useFormatter();
  if (!events.length) return null;
  const action = (a: string) => ((KNOWN_ACTIONS as readonly string[]).includes(a) ? t(`action.${a.replace('.', '_')}` as never) : a.replace(/[._]+/g, ' '));
  const role = (r: string) => ((KNOWN_ROLES as readonly string[]).includes(r) ? t(`role.${r}` as never) : r.replace(/_/g, ' '));
  return (
    <section aria-labelledby={`${testId}-h`} className="grid gap-2" data-testid={testId}>
      <h3 id={`${testId}-h`} className="flex items-center gap-2 text-[13px] font-semibold">
        <History className="size-4 text-faint" aria-hidden />
        {t('title')}
      </h3>
      <ol className="grid gap-0 border-s border-border-strong ps-4">
        {events.map((e, i) => (
          <li key={`${e.at}-${i}`} className="relative grid gap-0.5 pb-3 last:pb-0">
            <span aria-hidden className="absolute -start-[21px] top-1.5 size-2.5 rounded-full border-2 border-surface bg-primary" />
            <span className="text-[13px] font-medium">{action(e.action)}</span>
            <span className="text-xs text-muted-foreground">
              {t('by', { role: role(e.actor_role) })} · <time dateTime={e.at}>{f.dateTime(new Date(e.at), { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} IST</time>
            </span>
          </li>
        ))}
      </ol>
      <p className="text-2xs text-faint">{t('note')}</p>
    </section>
  );
}
