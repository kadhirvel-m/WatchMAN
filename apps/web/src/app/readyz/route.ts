import { isMockMode } from '@/lib/env';
import { serverEnv } from '@/lib/env.server';

export const dynamic = 'force-dynamic';

/** Ready when configuration is valid and the gateway answers /healthz (P03: API down => not ready). */
export async function GET() {
  try {
    const env = serverEnv();
    if (isMockMode) return Response.json({ status: 'ready', mode: 'mock' }, { headers: { 'Cache-Control': 'no-store' } });
    const res = await fetch(`${env.WM_GATEWAY_URL}/healthz`, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
    if (!res.ok) return Response.json({ status: 'not_ready', reason: 'gateway_unhealthy' }, { status: 503 });
    return Response.json({ status: 'ready' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ status: 'not_ready', reason: 'gateway_unreachable' }, { status: 503 });
  }
}
