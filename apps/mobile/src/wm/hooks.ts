import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { hasPermission, type Permission } from '@/auth/roles';
import { useAppStatus } from '@/data/appStatus';

export function useCan(p: Permission): boolean {
  const { me } = useAuth();
  return hasPermission(me, p);
}

/**
 * Why a write action is unavailable right now, or null if it is allowed. Read-only tenants
 * (non-payment, P11) can still view everything; missing permission explains the role limit.
 * Offline does NOT block: queued actions go through the outbox.
 */
export function useWriteGuard(p: Permission): string | null {
  const { t } = useTranslation();
  const can = useCan(p);
  const { readOnly } = useAppStatus();
  if (readOnly) return t('readOnly.short');
  if (!can) return t('states.deniedAction');
  return null;
}
