/**
 * Sentry-compatible error reporting without a native SDK.
 *
 * When EXPO_PUBLIC_SENTRY_DSN is set, errors are sent as Sentry envelopes to the
 * DSN's ingest endpoint (works with Sentry SaaS, self-hosted Sentry and
 * GlitchTip). Without a DSN, reporting is a no-op (dev builds log to console).
 * Messages and stack traces are scrubbed of tokens, passwords and phone numbers
 * before leaving the device. The DSN is a public key; it is not a secret.
 */
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { getConfig } from '@/config/env';
import { newId } from '@/lib/id';
import { scrubSecrets } from '@/lib/mask';

export type ParsedDsn = { endpoint: string; publicKey: string; projectId: string };

export function parseDsn(dsn: string): ParsedDsn | null {
  const m = /^(https):\/\/([^@:/]+)@([^/]+)\/(?:(.*)\/)?(\d+)$/.exec(dsn.trim());
  if (!m) return null;
  const [, scheme, publicKey, host, prefix, projectId] = m;
  const path = prefix ? `/${prefix}` : '';
  return { endpoint: `${scheme}://${host}${path}/api/${projectId}/envelope/`, publicKey: publicKey!, projectId: projectId! };
}

type Context = Record<string, string | number | boolean | null | undefined>;
type Sender = (url: string, init: RequestInit) => Promise<unknown>;

let sender: Sender = (url, init) => fetch(url, init);
let dsnOverride: string | null | undefined;
let userTag: { id: string } | null = null;
const recent = new Map<string, number>();

export function __setReporterForTests(opts: { dsn?: string | null; send?: Sender }): void {
  dsnOverride = opts.dsn;
  if (opts.send) sender = opts.send;
  recent.clear();
}

/** Only an opaque user id is attached (never phone or email). */
export function setReporterUser(id: string | null): void {
  userTag = id ? { id } : null;
}

function currentDsn(): ParsedDsn | null {
  const raw = dsnOverride !== undefined ? dsnOverride : safeConfigDsn();
  return raw ? parseDsn(raw) : null;
}
function safeConfigDsn(): string | null {
  try {
    return getConfig().sentryDsn;
  } catch {
    return null;
  }
}

export function buildEnvelope(err: unknown, ctx: Context, dsn: ParsedDsn): string {
  const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : 'Non-error thrown');
  const eventId = newId().replace(/-/g, '');
  const event = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: 'javascript',
    level: 'error',
    release: `watchman-mobile@${Constants.expoConfig?.version ?? '0'}`,
    environment: safeEnv(),
    tags: { os: Platform.OS },
    user: userTag ?? undefined,
    extra: Object.fromEntries(Object.entries(ctx).map(([k, v]) => [k, typeof v === 'string' ? scrubSecrets(v) : v])),
    exception: {
      values: [{ type: e.name, value: scrubSecrets(e.message), stacktrace: e.stack ? { frames: [{ filename: 'app', function: scrubSecrets(e.stack).slice(0, 4000) }] } : undefined }],
    },
  };
  const header = { event_id: eventId, sent_at: new Date().toISOString(), dsn: `https://${dsn.publicKey}@sentry/${dsn.projectId}` };
  return `${JSON.stringify(header)}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}`;
}

function safeEnv(): string {
  try {
    return getConfig().environment;
  } catch {
    return 'unknown';
  }
}

/** Reports an error. Never throws; de-duplicates identical errors within 60 s. */
export function reportError(err: unknown, ctx: Context = {}): void {
  try {
    const dsn = currentDsn();
    if (!dsn) {
      if (__DEV__ && process.env.NODE_ENV !== 'test') console.warn('[wm] error', err, ctx);
      return;
    }
    const sig = `${err instanceof Error ? err.name + err.message : String(err)}|${String(ctx.where ?? '')}`;
    const last = recent.get(sig);
    if (last && Date.now() - last < 60_000) return;
    recent.set(sig, Date.now());
    const body = buildEnvelope(err, ctx, dsn);
    void sender(dsn.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=watchman-mobile/1.0`,
      },
      body,
    }).catch(() => undefined);
  } catch {
    // reporting must never crash the app
  }
}

/** Installs a global JS error handler that reports fatal errors before the default handler runs. */
export function installGlobalHandler(): void {
  const g = globalThis as { ErrorUtils?: { getGlobalHandler(): (e: unknown, fatal?: boolean) => void; setGlobalHandler(h: (e: unknown, fatal?: boolean) => void): void } };
  const eu = g.ErrorUtils;
  if (!eu) return;
  const prev = eu.getGlobalHandler();
  eu.setGlobalHandler((e, fatal) => {
    reportError(e, { where: 'global', fatal: !!fatal });
    prev(e, fatal);
  });
}
