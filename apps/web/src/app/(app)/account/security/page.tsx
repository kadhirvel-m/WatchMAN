import { screenMetadata } from '@/components/common/screen-placeholder';
import { isMockMode } from '@/lib/env';
import { getAuthContext, requireSession } from '@/lib/auth/session';
import { SecurityView } from '@/features/auth-shared-account/security-view';

export const generateMetadata = () => screenMetadata('sessionsDevices');

export default async function Page() {
  const { me } = await requireSession();
  const auth = await getAuthContext();
  // supabase:auth.mfa.listFactors — in mock mode an aal2 session means a verified authenticator.
  let enrolled = auth?.aal === 'aal2';
  if (!isMockMode && !enrolled) {
    try {
      const { createSupabaseServerClient } = await import('@/lib/supabase/server');
      const supabase = await createSupabaseServerClient();
      const { data } = await supabase.auth.mfa.listFactors();
      enrolled = Boolean(data?.totp.some((f) => f.status === 'verified'));
    } catch {
      enrolled = false;
    }
  }
  return <SecurityView mfa={{ enrolled, required: me.mfa_required }} />;
}
