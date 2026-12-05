import { screenMetadata } from '@/components/common/screen-placeholder';
import { requireSession } from '@/lib/auth/session';
import { StatusView } from '@/features/auth-shared-help/status-view';

export const generateMetadata = () => screenMetadata('statusPage');

export default async function Page() {
  const { me } = await requireSession();
  // planned maintenance is shown in the tenant's zone (its first site's zone; IST by default)
  const tz = me.sites.find((s) => s.tenant_id === me.active_tenant_id)?.timezone ?? 'Asia/Kolkata';
  return <StatusView timeZone={tz} />;
}
