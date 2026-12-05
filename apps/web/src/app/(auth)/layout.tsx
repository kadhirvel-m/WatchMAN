import type { ReactNode } from 'react';

/**
 * Auth-shell routes (sign-in, invitation links and public no-login pages). Each page chooses its own frame:
 * `AuthFrame` (brand panel + form column) or `PublicFrame` (slim header), from src/features/auth-shared-kit.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
