import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { getApi, isApiError, Me, setActiveTenant, setTokenProvider, type Me as MeT } from '@/api';
import { getConfig } from '@/config/env';
import { useSettings } from '@/settings/store';
import { reportError } from '@/telemetry/errorReporter';

import { createMockBackend, createSupabaseBackend, type AuthBackend } from './backend';
import { authenticate } from './biometric';
import { selectMode, type AppMode, type ModeSelection } from './roles';

export type AuthStatus = 'loading' | 'signedOut' | 'mfa' | 'locked' | 'signedIn';

export type AuthContextValue = {
  status: AuthStatus;
  me: MeT | null;
  /** True when `me` came from the offline cache instead of the server. */
  meIsStale: boolean;
  selection: ModeSelection | null;
  sendPhoneOtp(phone: string): Promise<void>;
  verifyPhoneOtp(phone: string, code: string): Promise<void>;
  signInWithEmail(email: string, password: string): Promise<void>;
  verifyMfa(code: string): Promise<void>;
  signOut(): Promise<void>;
  unlock(prompt: string, cancel: string): Promise<boolean>;
  switchMode(mode: AppMode): void;
  reloadMe(): Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);
const ME_CACHE_KEY = 'wm.me.cache.v1';

export function defaultBackend(): AuthBackend {
  return getConfig().mock ? createMockBackend() : createSupabaseBackend();
}

type Props = {
  children: ReactNode;
  backend?: AuthBackend;
  /** Runs while the session is still valid (e.g. unregister the push token). */
  beforeSignOut?: () => Promise<void>;
  onSignedOut?: () => Promise<void> | void;
};

export function AuthProvider({ children, backend: injected, beforeSignOut, onSignedOut }: Props) {
  const backend = useMemo(() => injected ?? defaultBackend(), [injected]);
  const qc = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [me, setMe] = useState<MeT | null>(null);
  const [meIsStale, setMeIsStale] = useState(false);
  const biometricEnabled = useSettings((s) => s.biometricEnabled);
  const lockAfterSeconds = useSettings((s) => s.lockAfterSeconds);
  const preferredMode = useSettings((s) => s.preferredMode);
  const setPreferredMode = useSettings((s) => s.setPreferredMode);
  const backgroundedAt = useRef<number | null>(null);

  useEffect(() => {
    setTokenProvider({ getAccessToken: () => backend.getAccessToken(), refresh: () => backend.refresh() });
  }, [backend]);

  const clearLocal = useCallback(async () => {
    setActiveTenant(null);
    setMe(null);
    setStatus('signedOut');
    qc.clear();
    await AsyncStorage.removeItem(ME_CACHE_KEY).catch(() => undefined);
    await onSignedOut?.();
  }, [qc, onSignedOut]);

  const loadMe = useCallback(async (): Promise<MeT | null> => {
    try {
      const fresh = await getApi().me();
      setActiveTenant(fresh.tenant_id);
      setMe(fresh);
      setMeIsStale(false);
      await AsyncStorage.setItem(ME_CACHE_KEY, JSON.stringify(fresh)).catch(() => undefined);
      return fresh;
    } catch (e) {
      if (isApiError(e) && (e.kind === 'unauthorized' || e.kind === 'forbidden')) {
        await backend.signOut().catch(() => undefined);
        await clearLocal();
        return null;
      }
      // Offline / server down: fall back to the cached profile so the app still opens.
      const raw = await AsyncStorage.getItem(ME_CACHE_KEY).catch(() => null);
      const cached = raw ? Me.safeParse(JSON.parse(raw)) : null;
      if (cached?.success) {
        setActiveTenant(cached.data.tenant_id);
        setMe(cached.data);
        setMeIsStale(true);
        return cached.data;
      }
      reportError(e, { where: 'auth.loadMe' });
      throw e;
    }
  }, [backend, clearLocal]);

  // Boot: restore session.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (!(await backend.hasSession())) {
          if (alive) setStatus('signedOut');
          return;
        }
        if (await backend.mfaRequired().catch(() => false)) {
          if (alive) setStatus('mfa');
          return;
        }
        const m = await loadMe();
        if (!alive || !m) return;
        setStatus(useSettings.getState().biometricEnabled ? 'locked' : 'signedIn');
      } catch {
        if (alive) setStatus('signedOut');
      }
    })();
    const unsub = backend.onSignedOut(() => void clearLocal());
    return () => {
      alive = false;
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend]);

  // Biometric re-lock after being in background for lockAfterSeconds.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') backgroundedAt.current = Date.now();
      if (s === 'active' && backgroundedAt.current !== null) {
        const away = (Date.now() - backgroundedAt.current) / 1000;
        backgroundedAt.current = null;
        if (biometricEnabled && away >= lockAfterSeconds) setStatus((cur) => (cur === 'signedIn' ? 'locked' : cur));
      }
    });
    return () => sub.remove();
  }, [biometricEnabled, lockAfterSeconds]);

  const afterSignIn = useCallback(async () => {
    if (await backend.mfaRequired().catch(() => false)) {
      setStatus('mfa');
      return;
    }
    const m = await loadMe();
    if (m) setStatus('signedIn');
  }, [loadMe, backend]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      me,
      meIsStale,
      selection: me ? selectMode(me.roles, preferredMode) : null,
      sendPhoneOtp: (phone) => backend.sendPhoneOtp(phone),
      verifyPhoneOtp: async (phone, code) => {
        await backend.verifyPhoneOtp(phone, code);
        await afterSignIn();
      },
      signInWithEmail: async (email, password) => {
        await backend.signInWithEmail(email, password);
        await afterSignIn();
      },
      verifyMfa: async (code) => {
        await backend.verifyMfa(code);
        await afterSignIn();
      },
      signOut: async () => {
        await beforeSignOut?.().catch(() => undefined);
        await backend.signOut().catch((e: unknown) => reportError(e, { where: 'auth.signOut' }));
        await clearLocal();
      },
      unlock: async (prompt, cancel) => {
        const ok = await authenticate(prompt, cancel);
        if (ok) setStatus('signedIn');
        return ok;
      },
      switchMode: (mode) => setPreferredMode(mode),
      reloadMe: async () => {
        await loadMe();
      },
    }),
    [status, me, meIsStale, preferredMode, backend, afterSignIn, clearLocal, loadMe, setPreferredMode, beforeSignOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** Non-throwing variant for components that may render outside the provider (e.g. tests). */
export const useOptionalAuth = () => useContext(AuthContext);
