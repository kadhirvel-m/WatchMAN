'use client';
import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { publicEnv, hasSupabase } from '@/lib/env';

let client: SupabaseClient | null = null;

/** Browser Supabase client (used only for Realtime subscriptions; API calls go through the BFF). */
export function getSupabaseBrowser(): SupabaseClient | null {
  if (!hasSupabase) return null;
  client ??= createBrowserClient(publicEnv.NEXT_PUBLIC_SUPABASE_URL!, publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  return client;
}
