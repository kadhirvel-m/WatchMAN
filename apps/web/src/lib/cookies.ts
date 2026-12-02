/** Cookie names shared by proxy, server code and route handlers. */
export const COOKIES = {
  mockSession: 'wm_mock_session',
  tenant: 'wm_tenant',
  /** Support view-as token from POST /admin/impersonations (sent as X-WM-View-As). */
  viewAs: 'wm_view_as',
  /** Impersonation id, to end it with DELETE /admin/impersonations/{id}. */
  viewAsId: 'wm_view_as_id',
  locale: 'NEXT_LOCALE',
} as const;

export const SECURE_COOKIE = process.env.NODE_ENV === 'production';

export interface MockSession {
  uid: string;
  aal: 'aal1' | 'aal2';
}

export function parseMockSession(raw: string | undefined | null): MockSession | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(decodeURIComponent(raw)) as Partial<MockSession>;
    if (typeof v.uid === 'string' && (v.aal === 'aal1' || v.aal === 'aal2')) return { uid: v.uid, aal: v.aal };
  } catch {
    /* invalid cookie -> no session */
  }
  return null;
}

export function serializeMockSession(s: MockSession): string {
  return encodeURIComponent(JSON.stringify(s));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v: string | undefined | null): v is string {
  return !!v && UUID_RE.test(v);
}

/** Opaque view-as token minted by the gateway (bounded charset/length; never parsed client-side). */
export function isViewAsToken(v: string | undefined | null): v is string {
  return !!v && v.length >= 16 && v.length <= 4096 && /^[A-Za-z0-9._~+/=-]+$/.test(v);
}
