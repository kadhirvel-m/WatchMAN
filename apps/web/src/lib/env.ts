import { z } from 'zod';

/** Public (browser-visible) configuration. Never put secrets here. */
const publicSchema = z.object({
  NEXT_PUBLIC_WM_MOCK: z.enum(['0', '1']).default('0'),
  NEXT_PUBLIC_SUPABASE_URL: z.string().url().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
  NEXT_PUBLIC_WM_APP_URL: z.string().url().optional(),
  NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY: z.string().optional(),
});

// Next.js inlines NEXT_PUBLIC_* only for literal property access, so list them explicitly.
const parsed = publicSchema.safeParse({
  NEXT_PUBLIC_WM_MOCK: process.env.NEXT_PUBLIC_WM_MOCK || undefined,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL || undefined,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || undefined,
  NEXT_PUBLIC_WM_APP_URL: process.env.NEXT_PUBLIC_WM_APP_URL || undefined,
  NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY: process.env.NEXT_PUBLIC_WM_VAPID_PUBLIC_KEY || undefined,
});

if (!parsed.success) {
  throw new Error(`Invalid public WatchMAN configuration: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
}

export const publicEnv = parsed.data;
export const isMockMode = publicEnv.NEXT_PUBLIC_WM_MOCK === '1';

/** True when Supabase auth/realtime can be used (real mode with config present). */
export const hasSupabase = Boolean(publicEnv.NEXT_PUBLIC_SUPABASE_URL && publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY);
