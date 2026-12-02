import { Screen } from '@/components/ui';
import { SiteHealthScreen } from '@/features/cameras/SiteHealth';

export default function HealthRoute() {
  return (
    <Screen>
      <SiteHealthScreen />
    </Screen>
  );
}
