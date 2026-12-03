import type { ScreenDef } from './types';

/** auth-shared: sign-in & onboarding + shared account screens. */
export const AUTH_SHARED_SCREENS: ScreenDef[] = [
  {
    route: '/login', key: 'signIn', title: 'Sign in', shell: 'auth', perm: null, status: 'v1',
    ops: ['supabase:auth.signInWithPassword', 'supabase:auth.signInWithOtp', 'GET /me'],
    edge: ['wrong password vs unknown account (same message)', 'P07 rate limit / lockout → /locked', 'staff roles routed to MFA', 'mock mode: demo-login buttons per persona', '?next= deep link preserved and validated (same-origin only)'],
  },
  {
    route: '/login/otp', key: 'signInOtp', title: 'Sign in with phone OTP', shell: 'auth', perm: null, status: 'placeholder',
    ops: ['supabase:auth.signInWithOtp', 'supabase:auth.verifyOtp'],
    edge: ['resend cooldown (30 s) with countdown', 'expired / wrong code (3 tries)', 'WhatsApp vs SMS channel fallback', 'Tamil numerals / paste of full code', 'phone number not registered'],
  },
  {
    route: '/mfa', key: 'mfaChallenge', title: 'Two-factor check', shell: 'auth', perm: null, status: 'v1',
    ops: ['supabase:auth.mfa.challenge', 'supabase:auth.mfa.verify'],
    edge: ['clock-skewed TOTP', 'lost device → contact support path', 'too many attempts → /locked'],
  },
  {
    route: '/mfa/setup', key: 'mfaSetup', title: 'Set up two-factor authentication', shell: 'auth', perm: null, status: 'placeholder',
    ops: ['supabase:auth.mfa.enroll', 'supabase:auth.mfa.challengeAndVerify'],
    edge: ['QR not scannable → manual secret with copy', 'enrolment required for staff/owner roles before panel access (P07)', 'factor already enrolled', 'recovery codes shown once, must confirm saved'],
  },
  {
    route: '/forgot-password', key: 'forgotPassword', title: 'Forgot password', shell: 'auth', perm: null, status: 'placeholder',
    ops: ['supabase:auth.resetPasswordForEmail'],
    edge: ['same confirmation whether or not the email exists', 'rate limited', 'phone-only accounts → OTP sign-in hint'],
  },
  {
    route: '/reset-password', key: 'resetPassword', title: 'Choose a new password', shell: 'auth', perm: null, status: 'placeholder',
    ops: ['supabase:auth.updateUser', 'POST /auth/revoke-session'],
    edge: ['expired / reused recovery link', 'password policy feedback (length, breached list)', 'other sessions signed out after reset'],
  },
  {
    route: '/invite/[token]', key: 'inviteAccept', title: 'Accept invitation', shell: 'auth', perm: null, status: 'placeholder',
    ops: ['supabase:auth.verifyOtp', 'GET /me'],
    edge: ['expired / revoked invitation', 'invite for a different signed-in account', 'tenant suspended (P11) still lets owner join billing', 'choose language on first visit'],
  },
  {
    route: '/session-expired', key: 'sessionExpired', title: 'Session expired', shell: 'auth', perm: null, status: 'placeholder',
    ops: ['client:auth-session'],
    edge: ['unsaved form draft kept in sessionStorage and restored after sign-in', 'revoked remotely vs idle timeout copy'],
  },
  {
    route: '/locked', key: 'accountLocked', title: 'Account locked', shell: 'auth', perm: null, status: 'placeholder',
    ops: ['static:support-contact'],
    edge: ['lockout countdown (Retry-After)', 'contact owner / WatchMAN support', 'no account enumeration'],
  },
  {
    route: '/welcome', key: 'firstRunWizard', title: 'First-run setup', shell: 'app', perm: 'sites:write', status: 'placeholder',
    ops: ['GET /me', 'POST /sites', 'POST /recorders/test', 'POST /recorders/discover', 'POST /recorders', 'GET /rule-definitions', 'POST /rule-configs', 'POST /invitations', 'PUT /notification-settings'],
    edge: ['resume at the step left (server state, not local only)', 'DVR unreachable → connector install path (V01)', 'skip optional steps', 'shadow-mode explanation (14 days)', 'owner without sites:write never sees it'],
  },
  {
    route: '/inbox', key: 'notificationCentre', title: 'Notification centre', shell: 'app', perm: null, status: 'placeholder',
    ops: ['GET /me/notifications', 'POST /me/notifications/{id}/read'],
    edge: ['mark all read (sequential, optimistic, undo)', 'link to a resource the user can no longer see → permission state', 'realtime arrival while open', 'empty inbox'],
  },
  {
    route: '/account', key: 'profile', title: 'Profile', shell: 'app', perm: null, status: 'placeholder',
    ops: ['GET /me', 'PATCH /me'],
    edge: ['412 when profile changed elsewhere', 'language switch re-renders in Tamil immediately', 'phone shown masked (last 4)', 'WhatsApp opt-out warning: critical alerts still by SMS/voice'],
  },
  {
    route: '/account/security', key: 'sessionsDevices', title: 'Sessions & devices', shell: 'app', perm: null, status: 'placeholder',
    ops: ['GET /me/sessions', 'DELETE /me/sessions/{id}', 'GET /notification-settings', 'DELETE /push/subscriptions', 'supabase:auth.mfa.listFactors'],
    edge: ['cannot revoke current session (use sign out)', 'revoke all others with typed confirm', 'push device revoked by provider', 'backend 501 until gateway implements /me/sessions'],
  },
  {
    route: '/account/notifications', key: 'myNotificationPrefs', title: 'My notification preferences', shell: 'app', perm: null, status: 'placeholder',
    ops: ['GET /notification-settings', 'PUT /notification-settings', 'POST /push/subscriptions'],
    edge: ['browser push permission denied', 'quiet hours crossing midnight', 'critical always delivered (N04) explained', 'Tamil locale for WhatsApp messages'],
  },
  {
    route: '/help', key: 'helpCentre', title: 'Help centre', shell: 'app', perm: null, status: 'placeholder',
    ops: ['static:help-articles', 'POST /support-tickets'],
    edge: ['search with Tamil keywords', 'role-aware articles', 'offline: cached articles only'],
  },
  {
    route: '/help/[slug]', key: 'helpArticle', title: 'Help article', shell: 'app', perm: null, status: 'placeholder',
    ops: ['static:help-articles'],
    edge: ['unknown slug → not found', 'article not translated → English with notice'],
  },
  {
    route: '/changelog', key: 'changelog', title: "What's new", shell: 'app', perm: null, status: 'placeholder',
    ops: ['static:changelog'],
    edge: ['unread badge cleared per user (localStorage)', 'entries filtered to the user’s portal'],
  },
  {
    route: '/status', key: 'statusPage', title: 'Service status', shell: 'app', perm: null, status: 'placeholder',
    ops: ['GET /status'],
    edge: ['major outage banner', 'planned maintenance in tenant timezone', 'stale data marker when status cannot refresh', 'backend 501 until gateway implements /status'],
  },
  // ---- competitor-study backlog (docs/research/07-backlog.json) ----
  {
    route: '/verify', key: 'evidenceVerify', title: 'Verify evidence', shell: 'auth', perm: null, status: 'placeholder', bl: ['BL-08', 'BL-32'],
    ops: ['client:sha256-in-browser', 'GET /public/verify/{sha256}'],
    edge: ['file is hashed in the browser and never uploaded', 'match vs no match vs certificate', 'QR deep link ?h=<sha256>', 'large video files hashed in chunks with progress'],
  },
  {
    route: '/share/[token]', key: 'liveShareViewer', title: 'Shared live view', shell: 'auth', perm: null, status: 'placeholder', bl: ['BL-35'],
    ops: ['POST /public/live-shares/{token}/session'],
    edge: ['expired / revoked link', 'no download controls', 'mobile low-latency player with snapshot fallback', 'viewer IP logged notice'],
  },
  {
    route: '/proof/[token]', key: 'shipmentProofPublic', title: 'Shipment proof (client view)', shell: 'auth', perm: null, status: 'placeholder', bl: ['BL-24'],
    ops: ['GET /public/proof/{token}'],
    edge: ['expired link', 'opens are logged', 'only this shipment is visible'],
  },
  {
    route: '/privacy-request/[code]', key: 'privacyIntake', title: 'Privacy request form', shell: 'auth', perm: null, status: 'placeholder', bl: ['BL-09'],
    ops: ['POST /public/privacy-requests'],
    edge: ['Tamil first, English toggle', 'unknown / revoked signage code', 'rate limited', 'reference number and SLA due date shown', 'WhatsApp alternative'],
  },
];
