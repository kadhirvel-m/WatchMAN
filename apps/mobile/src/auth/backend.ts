/**
 * Auth backends: Supabase Auth (phone OTP + email/password) and a mock used in
 * mock mode. Tokens are kept only in SecureStore (via the Supabase storage adapter
 * or directly for the mock).
 */
import * as SecureStore from 'expo-secure-store';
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
    onSignedOut(cb) {
      const { data } = sb.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_OUT') cb();
      });
      return () => data.subscription.unsubscribe();
    },
  };
}

const MOCK_KEY = 'wm.mock.session';
export const MOCK_OTP = '123456';

/**
 * Mock backend. Role is derived from the identifier:
 *  - email local-part equal to a role name (e.g. technician@demo.in) → that role
 *  - phone ending in 0000 → technician; otherwise tenant_owner
 */
export function createMockBackend(): AuthBackend {
  const listeners = new Set<() => void>();
  const save = (role: Role) => SecureStore.setItemAsync(MOCK_KEY, mockTokenForRole(role));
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
      await save(phone.endsWith('0000') ? 'technician' : 'tenant_owner');
    },
    async signInWithEmail(email, password) {
      if (password.length < 6) throw new AuthError('invalid_credentials');
      const local = email.split('@')[0] ?? '';
      await save((ROLES as readonly string[]).includes(local) ? (local as Role) : 'tenant_owner');
    },
    async signOut() {
      await SecureStore.deleteItemAsync(MOCK_KEY);
      listeners.forEach((l) => l());
    },
    onSignedOut(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}
