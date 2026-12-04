'use client';
/**
 * Human-readable audit action labels ("member.invite" → "Invited a team member"). The raw code stays visible
 * in its own column so it can be searched and compared with gateway logs.
 */
import { useTranslations } from 'next-intl';
import { humanize } from '@/features/org-shared/ui';

/** Codes with a curated label in auditLog.actions (dots → underscores). */
export const KNOWN_ACTIONS = [
  'alert.ack', 'alert.false_alarm', 'alert.snapshot_viewed', 'alert_thread.ack', 'api_key.create', 'api_key.revoke', 'auth.sign_in', 'auth.session_revoked',
  'camera.create', 'camera.update', 'camera.live_view', 'camera.reconnect', 'camera.privacy_masks', 'cameras.view', 'clip.playback', 'clip.url', 'config.rollback',
  'consent.grant', 'consent.withdraw', 'staff_consent.withdraw', 'data_request.create', 'data_request.verify', 'data_request.execute', 'data_request.reject',
  'emergency.mute', 'emergency.trigger', 'emergency.drill', 'emergency.config', 'evidence.export', 'evidence_pack.create', 'evidence.certificate',
  'face_template.delete', 'face_templates.delete', 'staff.face_enrol', 'incident.create', 'incident.update', 'integration.create', 'integration.update', 'integration.delete',
  'invoice.pdf', 'invoice.payment_link', 'legal_hold.place', 'legal_hold.release', 'member.invite', 'member.grant', 'member.revoke',
  'retention.update', 'tenant.retention_tier', 'role.create', 'role.update', 'role.delete', 'rule_config.create', 'rule_config.update', 'site.create', 'site.update',
  'sso.update', 'sso.config', 'staff.create', 'staff.update', 'staff.delete', 'subscription.plan_change', 'subscription.update', 'support.impersonation.start',
  'support_ticket.create', 'support_ticket.update', 'support_ticket.comment', 'tenant.update', 'tenant.status_changed', 'zone.create', 'zone.update', 'zone.delete', 'zones.update',
  'storage.signed_url', 'profile.update', 'notification_settings.update',
] as const;
const KNOWN = new Set<string>(KNOWN_ACTIONS);
export const actionKey = (code: string) => code.replace(/\./g, '_');

export function useActionLabel() {
  const t = useTranslations('auditLog.actions') as unknown as (k: string) => string;
  return (code: string | null | undefined) => (code ? (KNOWN.has(code) ? t(actionKey(code)) : humanize(code)) : '—');
}
