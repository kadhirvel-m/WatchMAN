import { isMockMode } from '@/lib/env';

export const dynamic = 'force-dynamic';

/** Test helper: resets the in-memory mock database. Exists only in mock mode. */
export async function POST() {
  if (!isMockMode) return new Response('Not found', { status: 404 });
  const { resetMockDb } = await import('@/mocks/handlers');
  resetMockDb();
  return new Response(null, { status: 204 });
}
