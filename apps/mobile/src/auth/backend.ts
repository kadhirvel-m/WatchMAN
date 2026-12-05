/**
 * Auth backends: Supabase Auth (phone OTP + email/password) and a mock used in
 * mock mode. Tokens are kept only in SecureStore (via the Supabase storage adapter
 * or directly for the mock).
 */
import * as SecureStore from '@/platform/secureStore';
import { AppState, type AppStateStatus } from 'react-native';

import { mockTokenForRole } from '@/api/mock/mockFetch';
import { ROLES, type Role } from '@/api/types';

import { getSupabase } from './supabase';

export type AuthBackend = {
  hasSession(): Promise<boolean>;
  getAccessToken(): Promise<string | null>;
  refresh(): Promise<boolean>;
  sendPhoneOtp(phoneE164: string): Promise<void>;
  verifyPhoneOtp(phoneE164: string, code: string): Promise<void>;
  signInWithEmail(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
  /** After a primary sign-in: is a second factor (TOTP, AAL2) still required? */
  mfaRequired(): Promise<boolean>;
  verifyMfa(code: string): Promise<void>;
  /** Subscribes to server-side sign-outs (revoked refresh token etc). Returns unsubscribe. */
  onSignedOut(cb: () => void): () => void;
};

export class AuthError extends Error {
  override readonly name = 'AuthError';
  constructor(
    readonly code: 'invalid_phone' | 'invalid_code' | 'invalid_credentials' | 'rate_limited' | 'network' | 'unknown',
    message?: string,
  ) {
    super(message ?? code);
  }
}

export const E164 = /^\+[1-9]\d{7,14}$/;

/** Normalises Indian numbers typed without a country code. */
export function normalisePhone(input: string): string | null {
  const digits = input.replace(/[\s()-]/g, '');
  const candidate = /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : digits;
  return E164.test(candidate) ? candidate : null;
}

function mapSupabaseError(e: { status?: number; message?: string; code?: string } | null): AuthError {
  if (!e) return new AuthError('unknown');
  if (e.status === 429) return new AuthError('rate_limited');
  if (e.code === 'otp_expired' || /token|otp/i.test(e.message ?? '')) return new AuthError('invalid_code');
  if (e.status === 400) return new AuthError('invalid_credentials');
  if (!e.status) return new AuthError('network');
  return new AuthError('unknown');
}

export function createSupabaseBackend(): AuthBackend {
  const sb = getSupabase();
  if (!sb) throw new Error('Supabase is not configured');

  // Refresh tokens only while foregrounded (Supabase RN guidance).
  const onAppState = (s: AppStateStatus) => {
    if (s === 'active') void sb.auth.startAutoRefresh();
    else void sb.auth.stopAutoRefresh();
  };
  AppState.addEventListener('change', onAppState);

  return {
    async hasSession() {
      const { data } = await sb.auth.getSession();
      return !!data.session;
    },
    async getAccessToken() {
      const { data } = await sb.auth.getSession();
      return data.session?.access_token ?? null;
    },
    async refresh() {
      const { data, error } = await sb.auth.refreshSession();
      return !error && !!data.session;
    },
    async sendPhoneOtp(phone) {
      if (!E164.test(phone)) throw new AuthError('invalid_phone');
      const { error } = await sb.auth.signInWithOtp({ phone, options: { shouldCreateUser: false, channel: 'sms' } });
      if (error) throw mapSupabaseError(error);
    },
    async verifyPhoneOtp(phone, token) {
      const { error } = await sb.auth.verifyOtp({ phone, token, type: 'sms' });
      if (error) throw mapSupabaseError(error);
    },
    async signInWithEmail(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw mapSupabaseError(error);
    },
    async signOut() {
      await sb.auth.signOut({ scope: 'local' });
    },
    async mfaRequired() {
      const { data } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
      return data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
    },
    async verifyMfa(code) {
      const { data: f } = await sb.auth.mfa.listFactors();
      const factor = f?.totp?.[0];
      if (!factor) throw new AuthError('invalid_code');
      const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
      if (error) throw mapSupabaseError(error);
    },
    onSignedOut(cb) {
      const { data } = sb.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_OUT') cb();
      });
      return () => data.subscription.unsubscribe();
    },
  };
}

const MOCK_KEY = 'wm.mock.session';
const MOCK_MFA_KEY = 'wm.mock.mfa';
export const MOCK_OTP = '123456';

/** Mock identity from a sign-in identifier (see README "Mock logins"). */
export function mockIdentity(id: { phone?: string; email?: string }): { role: Role; tenant: 'lakshmi' | 'kaveri'; mfa: boolean } {
  if (id.phone) {
    if (id.phone.endsWith('0000')) return { role: 'technician', tenant: 'lakshmi', mfa: false };
    return { role: 'tenant_owner', tenant: id.phone.endsWith('1111') ? 'kaveri' : 'lakshmi', mfa: false };
  }
  const [local = '', domain = ''] = (id.email ?? '').toLowerCase().split('@');
  const role = (ROLES as readonly string[]).includes(local) ? (local as Role) : 'tenant_owner';
  return { role, tenant: domain.includes('kaveri') ? 'kaveri' : 'lakshmi', mfa: local === 'tenant_owner' || local === 'mfa' };
}

/**
 * Mock backend. Identity comes from the identifier (mockIdentity): email local part = role,
 * a "kaveri" domain selects Kaveri Logistics, tenant_owner@/mfa@ emails require the TOTP step,
 * phone …0000 = technician, …1111 = Kaveri owner, otherwise Lakshmi Jewellers owner.
 */
export function createMockBackend(): AuthBackend {
  const listeners = new Set<() => void>();
  const save = async (who: ReturnType<typeof mockIdentity>) => {
    await SecureStore.setItemAsync(MOCK_KEY, mockTokenForRole(who.role, who.tenant));
    if (who.mfa) await SecureStore.setItemAsync(MOCK_MFA_KEY, '1');
    else await SecureStore.deleteItemAsync(MOCK_MFA_KEY);
  };
  return {
    async hasSession() {
      return (await SecureStore.getItemAsync(MOCK_KEY)) !== null;
    },
    getAccessToken: () => SecureStore.getItemAsync(MOCK_KEY),
    async refresh() {
      return (await SecureStore.getItemAsync(MOCK_KEY)) !== null;
    },
    async sendPhoneOtp(phone) {
      if (!E164.test(phone)) throw new AuthError('invalid_phone');
    },
    async verifyPhoneOtp(phone, code) {
      if (code !== MOCK_OTP) throw new AuthError('invalid_code');
      await save(mockIdentity({ phone }));
    },
    async signInWithEmail(email, password) {
      if (password.length < 6) throw new AuthError('invalid_credentials');
      await save(mockIdentity({ email }));
    },
    async mfaRequired() {
      return (await SecureStore.getItemAsync(MOCK_MFA_KEY)) === '1';
    },
    async verifyMfa(code) {
      if (code !== MOCK_OTP) throw new AuthError('invalid_code');
      await SecureStore.deleteItemAsync(MOCK_MFA_KEY);
    },
    async signOut() {
      await SecureStore.deleteItemAsync(MOCK_KEY);
      await SecureStore.deleteItemAsync(MOCK_MFA_KEY);
      listeners.forEach((l) => l());
    },
    onSignedOut(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
