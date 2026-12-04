/**
 * Test-only helpers that check the web app against contracts/openapi.yaml at runtime:
 *  - `specOperations()` / `hasOperation()` — the (method, path) pairs the gateway declares;
 *  - `matchSpecPath()` — maps a concrete request path (/sites/123) to its template (/sites/{id});
 *  - `validateResponse()` — validates a JSON body against the operation's response schema (ajv, JSON Schema 2020-12,
 *    which OpenAPI 3.1 uses), so every MSW fixture response is checked against the contract.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020';
import addFormats from 'ajv-formats';

type Json = Record<string, unknown>;
/** Vitest runs from apps/web; the contract lives at the monorepo root. */
const SPEC_PATH = join(process.cwd(), '..', '..', 'contracts', 'openapi.yaml');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
export type SpecMethod = (typeof METHODS)[number];

let cached: { spec: Json; ajv: Ajv2020; validators: Map<string, { fn: ValidateFunction | null; declared: boolean }> } | null = null;

function load() {
  if (cached) return cached;
  const spec = yaml.load(readFileSync(SPEC_PATH, 'utf8')) as Json;
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: true });
  addFormats(ajv);
  ajv.addKeyword('example');
  // Register the whole document so `#/components/schemas/X` refs resolve.
  ajv.addSchema({ $id: 'openapi', components: (spec.components ?? {}) as Json }, 'openapi');
  cached = { spec, ajv, validators: new Map() };
  return cached;
}

/** API paths without the /api/v1 prefix, e.g. "/sites/{id}". */
export function specOperations(): { method: SpecMethod; path: string }[] {
  const paths = (load().spec.paths ?? {}) as Record<string, Json>;
  return Object.entries(paths).flatMap(([p, ops]) =>
    p.startsWith('/api/v1/') ? METHODS.filter((m) => m in ops).map((method) => ({ method, path: p.slice('/api/v1'.length) })) : [],
  );
}

/** Contract-first operations (`x-implementation: stub`): specified for UI v2, gateway answers 501 until implemented. */
export function stubOperations(): { method: SpecMethod; path: string }[] {
  const paths = (load().spec.paths ?? {}) as Record<string, Record<string, Json>>;
  return Object.entries(paths).flatMap(([p, ops]) =>
    p.startsWith('/api/v1/') ? METHODS.filter((m) => ops[m]?.['x-implementation'] === 'stub').map((method) => ({ method, path: p.slice('/api/v1'.length) })) : [],
  );
}

/** Root no-login operations (`/public/*`), with their full spec path. */
export function publicOperations(): { method: SpecMethod; path: string }[] {
  const paths = (load().spec.paths ?? {}) as Record<string, Json>;
  return Object.entries(paths).flatMap(([p, ops]) => (p.startsWith('/public/') ? METHODS.filter((m) => m in ops).map((method) => ({ method, path: p })) : []));
}

export function hasOperation(method: string, path: string): boolean {
  return specOperations().some((o) => o.method === method.toLowerCase() && o.path === path);
}

/** Concrete path → spec template for a method (literal segments win over {params}). */
export function matchSpecPath(method: string, concrete: string): string | null {
  const segs = concrete.split('/').filter(Boolean);
  const candidates = specOperations().filter((o) => o.method === method.toLowerCase());
  let best: { path: string; params: number } | null = null;
  for (const o of candidates) {
    const t = o.path.split('/').filter(Boolean);
    if (t.length !== segs.length) continue;
    let params = 0;
    const ok = t.every((s, i) => {
      if (/^\{.+\}$/.test(s)) {
        params++;
        return true;
      }
      return s === segs[i];
    });
    if (ok && (!best || params < best.params)) best = { path: o.path, params };
  }
  return best?.path ?? null;
}

function rewriteRefs(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(rewriteRefs);
  if (node && typeof node === 'object') {
    const out: Json = {};
    for (const [k, v] of Object.entries(node as Json)) out[k] = k === '$ref' && typeof v === 'string' && v.startsWith('#/') ? `openapi${v}` : rewriteRefs(v);
    return out;
  }
  return node;
}

/** Validates a response body; returns error strings (empty when valid or when the response has no JSON schema). */
export function validateResponse(method: string, path: string, status: number, body: unknown): string[] {
  const { spec, ajv, validators } = load();
  const key = `${method.toLowerCase()} ${path} ${status}`;
  let entry = validators.get(key);
  if (entry === undefined) {
    // Root operations (/public/*) are declared without the /api/v1 prefix.
    const specPath = path.startsWith('/public/') ? path : `/api/v1${path}`;
    const op = ((spec.paths as Record<string, Json>)[specPath] ?? {})[method.toLowerCase()] as Json | undefined;
    const responses = (op?.responses ?? {}) as Record<string, Json>;
    const resp = responses[String(status)] ?? responses.default;
    const content = (resp?.content ?? {}) as Record<string, Json>;
    const schema = (content['application/json'] ?? content['application/problem+json'])?.schema;
    entry = { fn: schema ? ajv.compile(rewriteRefs(schema) as Json) : null, declared: Boolean(resp) };
    validators.set(key, entry);
  }
  if (!entry.declared) return [`${key}: status ${status} is not declared in the contract`];
  const validate = entry.fn;
  if (!validate) return [];
  if (validate(body)) return [];
  return (validate.errors ?? []).slice(0, 5).map((e) => `${key}: ${e.instancePath || '/'} ${e.message ?? ''}${e.params ? ` ${JSON.stringify(e.params)}` : ''}`);
}
