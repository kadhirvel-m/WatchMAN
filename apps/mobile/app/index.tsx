import { Redirect, type Href } from 'expo-router';

import { useAuth } from '@/auth/AuthProvider';
import { Loading } from '@/components/ui';

/** Entry: routes by auth status and role-derived mode. */
export default function Index() {
  const { status, selection } = useAuth();
  if (status === 'loading') return <Loading />;
  if (status === 'signedOut') return <Redirect href="/login" />;
  if (status === 'locked') return <Redirect href="/lock" />;
  if (!selection || selection.kind === 'unsupported') return <Redirect href="/unsupported" />;
  return <Redirect href={(selection.mode === 'technician' ? '/jobs' : '/alerts') as Href} />;
}
