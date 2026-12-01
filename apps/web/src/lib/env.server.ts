import 'server-only';
import { z } from 'zod';
import { isMockMode } from './env';

const serverSchema = z.object({
  WM_GATEWAY_URL: z.string().url().default('http://localhost:8080'),
  WM_GATEWAY_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
  WM_LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

let cached: z.infer<typeof serverSchema> | null = null;

/** Server-only configuration (validated lazily so `next build` does not need runtime secrets). */
export function serverEnv(): z.infer<typeof serverSchema> {
  if (cached) return cached;
  const parsed = serverSchema.safeParse({
    WM_GATEWAY_URL: process.env.WM_GATEWAY_URL || undefined,
    WM_GATEWAY_TIMEOUT_MS: process.env.WM_GATEWAY_TIMEOUT_MS || undefined,
    WM_LOG_LEVEL: process.env.WM_LOG_LEVEL || undefined,
  });
  if (!parsed.success) {
    throw new Error(`Invalid WM_* server configuration: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  }
  if (!isMockMode && !process.env.WM_GATEWAY_URL && process.env.NODE_ENV === 'production') {
    throw new Error('WM_GATEWAY_URL is required in production when mock mode is off');
  }
  cached = parsed.data;
  return cached;
}
