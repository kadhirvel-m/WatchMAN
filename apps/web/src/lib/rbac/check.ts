import type { Permission } from './permissions';

export type PermissionRequirement = Permission | { anyOf: readonly Permission[] } | { allOf: readonly Permission[] };

/** Pure permission check used by both server guards and client components. Deny by default. */
export function can(granted: readonly string[] | ReadonlySet<string> | undefined | null, req: PermissionRequirement): boolean {
  if (!granted) return false;
  const has = (p: string) => (granted instanceof Set ? granted.has(p) : (granted as readonly string[]).includes(p));
  if (typeof req === 'string') return has(req);
  if ('anyOf' in req) return req.anyOf.length > 0 && req.anyOf.some(has);
  return req.allOf.length > 0 && req.allOf.every(has);
}
