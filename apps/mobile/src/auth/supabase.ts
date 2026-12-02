import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { getConfig } from '@/config/env';

import { secureStorage } from './secureStorage';

let client: SupabaseClient | null = null;

/** Supabase client (Auth + Realtime). Returns null in mock mode. Uses only the public anon key. */
export function getSupabase(): SupabaseClient | null {
  const cfg = getConfig();
  if (cfg.mock || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
  client ??= createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: {
      storage: secureStorage,
      storageKey: 'wm.auth',
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      flowType: 'pkce',
    },
    realtime: { params: { eventsPerSecond: 5 } },
  });
  return client;
}
