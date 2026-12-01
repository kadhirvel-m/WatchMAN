import type { ReactNode } from 'react';
import { requireSession } from '@/lib/auth/session';
import { MeProvider } from '@/components/common/me-context';
import { AppShell } from '@/components/shell/app-shell';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { me } = await requireSession();
  return (
    <MeProvider me={me}>
      <AppShell>{children}</AppShell>
    </MeProvider>
  );
}
