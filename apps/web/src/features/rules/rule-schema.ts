import { z } from 'zod';
import type { RuleDefinition } from '@/lib/api/types';
import { SEVERITIES } from '@/lib/api/types';
import { asLocalized, asNumber, asRecord } from '@/lib/api/json';

/** One editable threshold, from rule_definitions.threshold_schema (JSON Schema) or inferred from default_thresholds. */
export interface ParamDef {
  type: 'number' | 'integer' | 'boolean' | 'string';
  title: { en: string; ta?: string };
  minimum?: number;
  maximum?: number;
  default: number | boolean | string;
  unit?: 's' | 'min' | 'h' | 'count' | 'pct';
  enum?: string[];
}
export type Thresholds = Record<string, number | boolean | string>;

const UNITS = new Set(['s', 'min', 'h', 'count', 'pct']);
const humanize = (k: string) => k.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** Editable thresholds of a rule. Non-scalar defaults (lists, objects) are preserved but not edited here. */
export function ruleParams(def: RuleDefinition): [string, ParamDef][] {
  const schema = asRecord(def.threshold_schema);
  const props = asRecord(schema.properties);
  const defaults = asRecord(def.default_thresholds);
  const keys = [...new Set([...Object.keys(props), ...Object.keys(defaults)])];
  const out: [string, ParamDef][] = [];
  for (const key of keys) {
    const p = asRecord(props[key]);
    const dv = p.default ?? defaults[key];
    const declared = typeof p.type === 'string' ? p.type : undefined;
    const type = declared === 'number' || declared === 'integer' || declared === 'boolean' || declared === 'string'
      ? declared
      : typeof dv === 'boolean' ? 'boolean' : typeof dv === 'number' ? (Number.isInteger(dv) ? 'integer' : 'number') : typeof dv === 'string' ? 'string' : null;
    if (!type) continue;
    const title = Object.keys(asRecord(p.title)).length || typeof p.title === 'string' ? asLocalized(p.title) : { en: humanize(key) };
    out.push([key, {
      type,
      title,
      ...(asNumber(p.minimum) !== null ? { minimum: asNumber(p.minimum)! } : {}),
      ...(asNumber(p.maximum) !== null ? { maximum: asNumber(p.maximum)! } : {}),
      default: typeof dv === 'number' || typeof dv === 'boolean' || typeof dv === 'string' ? dv : type === 'boolean' ? false : type === 'string' ? '' : 0,
      ...(typeof p.unit === 'string' && UNITS.has(p.unit) ? { unit: p.unit as ParamDef['unit'] } : {}),
      ...(Array.isArray(p.enum) ? { enum: p.enum.filter((x): x is string => typeof x === 'string') } : {}),
    }]);
  }
  return out;
}

function requiredKeys(def: RuleDefinition): string[] {
  const r = asRecord(def.threshold_schema).required;
  return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string') : [];
}

/** Builds a Zod validator for one threshold. */
export function paramValidator(p: ParamDef, required: boolean): z.ZodType {
  let s: z.ZodType;
  switch (p.type) {
    case 'number':
    case 'integer': {
      let n = z.coerce.number({ error: 'number' });
      if (p.type === 'integer') n = n.int('integer');
      if (p.minimum !== undefined) n = n.min(p.minimum, 'min');
      if (p.maximum !== undefined) n = n.max(p.maximum, 'max');
      s = n;
      break;
    }
    case 'boolean':
      s = z.boolean();
      break;
    case 'string':
      s = p.enum?.length ? z.enum(p.enum as [string, ...string[]], { error: 'enum' }) : z.string().max(200, 'max');
      break;
  }
  return required ? s : s.optional();
}

export function buildParamsSchema(def: RuleDefinition) {
  const req = requiredKeys(def);
  const shape: Record<string, z.ZodType> = {};
  for (const [key, p] of ruleParams(def)) shape[key] = paramValidator(p, req.length ? req.includes(key) : true);
  return z.object(shape);
}

export function defaultParams(def: RuleDefinition): Thresholds {
  return Object.fromEntries(ruleParams(def).map(([k, p]) => [k, p.default]));
}

export function requiresVerification(def: RuleDefinition): boolean {
  const mode = asRecord(def.verification_default).mode;
  return typeof mode === 'string' && mode !== 'none';
}

export function buildRuleConfigSchema(def: RuleDefinition) {
  return z
    .object({
      enabled: z.boolean(),
      severity: z.enum(SEVERITIES),
      params: buildParamsSchema(def),
      schedule_id: z.string(),
      cooldown_s: z.coerce.number().int('integer').min(0, 'min').max(86_400, 'max'),
      verification: z.enum(['none', 'classifier', 'vlm']),
      camera_id: z.string(),
      zone_ids: z.array(z.string()),
    })
    .superRefine((v, ctx) => {
      if (requiresVerification(def) && v.verification === 'none' && (v.severity === 'high' || v.severity === 'critical'))
        ctx.addIssue({ code: 'custom', path: ['verification'], message: 'verificationRequired' });
    });
}
export type RuleConfigForm = z.infer<ReturnType<typeof buildRuleConfigSchema>>;
