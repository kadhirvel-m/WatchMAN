/**
 * Mock-mode only. Reads demo parameters (web URL query; native: nothing) and applies them:
 *   ?demo=offline,readOnly,maintenance,emergency,failLists,empty,slow,stale
 *   &theme=dark|light  &lang=en|ta  &motion=reduce  &as=owner|kaveri|viewer|manager|technician
 * so reviewers and the screenshot script can reach every hard state without a backend.
 */
import { onlineManager } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { useAuth } from '@/auth/AuthProvider';
import { getConfig } from '@/config/env';
import { useSettings } from '@/settings/store';

import { parseScenarioParam, useScenario } from './scenario';

function params(): URLSearchParams | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return null;
  }
}

const AS: Record<string, { phone?: string; email?: string }> = {
  owner: { phone: '+919876543210' },
  kaveri: { phone: '+919876541111' },
  technician: { phone: '+919876540000' },
  viewer: { email: 'viewer@demo.in' },
  manager: { email: 'site_manager@demo.in' },
  admin: { email: 'tenant_admin@demo.in' },
};

/** Applies scenario/theme/lang once at boot. Rendered inside the providers. */
export function DemoBridge() {
  const { status, sendPhoneOtp, verifyPhoneOtp, signInWithEmail } = useAuth();
  const hydrated = useSettings((s) => s.hydrated);
  const applied = useRef(false);
  const signedIn = useRef(false);
  const p = getConfig().mock ? params() : null;

  useEffect(() => {
    if (!p || !hydrated || applied.current) return;
    applied.current = true;
    const sc = parseScenarioParam(p.get('demo'));
    useScenario.getState().apply(sc);
    const st = useSettings.getState();
    const theme = p.get('theme');
    if (theme === 'light' || theme === 'dark') st.setTheme(theme);
    const lang = p.get('lang');
    if (lang === 'en' || lang === 'ta') st.setLanguage(lang);
    if (p.get('motion') === 'reduce') st.setReduceMotion('on');
    if (p.get('as')) st.setOnboarded(true);
    if (sc.offline) {
      // Pin React Query offline (NetInfo on web would otherwise flip it back).
      onlineManager.setEventListener(() => () => undefined);
      onlineManager.setOnline(false);
    }
  }, [p, hydrated]);

  useEffect(() => {
    const as = p?.get('as');
    if (!as || status !== 'signedOut' || signedIn.current) return;
    const who = AS[as];
    if (!who) return;
    signedIn.current = true;
    void (async () => {
      if (who.phone) {
        await sendPhoneOtp(who.phone);
        await verifyPhoneOtp(who.phone, '123456');
      } else if (who.email) await signInWithEmail(who.email, 'demo-password');
    })().catch(() => undefined);
  }, [p, status, sendPhoneOtp, verifyPhoneOtp, signInWithEmail]);

  return null;
}
