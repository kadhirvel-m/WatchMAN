import { Redirect } from 'expo-router';

import { useAuth } from '@/auth/AuthProvider';
import { useSettings } from '@/settings/store';
import { BootScreen } from '@/screens/auth/BootScreen';

/** Entry: routes to the right place for the current auth state and mode. */
export default function Index() {
  const { status, selection } = useAuth();
  const onboarded = useSettings((s) => s.onboarded);
  if (status === 'loading') return <BootScreen />;
  if (status === 'signedOut') return <Redirect href="/sign-in" />;
  if (status === 'mfa') return <Redirect href="/mfa" />;
  if (status === 'locked') return <Redirect href="/lock" />;
  if (selection?.kind === 'unsupported') return <Redirect href="/unsupported" />;
  if (selection?.kind === 'mode' && selection.mode === 'technician') return <Redirect href="/jobs" />;
  if (!onboarded) return <Redirect href="/onboarding" />;
  return <Redirect href="/home" />;
}
