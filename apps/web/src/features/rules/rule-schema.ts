import { z } from 'zod';
import type { RuleDefinition, RuleParamSchema } from '@/lib/api/types';
import { SEVERITIES } from '@/lib/api/types';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Builds a Zod validator for one rule param from the rule_definitions JSON schema. */
export function paramValidator(p: RuleParamSchema, required: boolean): z.ZodType {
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
  const shape: Record<string, z.ZodType> = {};
  for (const [key, p] of Object.entries(def.params_schema.properties)) {
    shape[key] = paramValidator(p, def.params_schema.required?.includes(key) ?? true);
  }
  return z.object(shape);
}

export function defaultParams(def: RuleDefinition): Record<string, number | boolean | string> {
  return Object.fromEntries(Object.entries(def.params_schema.properties).map(([k, p]) => [k, p.default]));
}

export function buildRuleConfigSchema(def: RuleDefinition) {
  return z
    .object({
      enabled: z.boolean(),
      severity: z.enum(SEVERITIES as unknown as [string, ...string[]]),
      params: buildParamsSchema(def),
      schedule: z.object({
        mode: z.enum(['always', 'business_hours', 'after_hours', 'custom']),
        days: z.array(z.number().int().min(0).max(6)),
        start: z.string().regex(TIME, 'time'),
        end: z.string().regex(TIME, 'time'),
      }),
      cooldown_s: z.coerce.number().int('integer').min(0, 'min').max(86_400, 'max'),
      verification: z.enum(['none', 'ai', 'ai_required']),
      camera_ids: z.array(z.string()).min(1, 'cameras'),
    })
    .superRefine((v, ctx) => {
      if (v.schedule.mode === 'custom' && v.schedule.days.length === 0) ctx.addIssue({ code: 'custom', path: ['schedule', 'days'], message: 'days' });
      if (v.schedule.mode === 'custom' && v.schedule.start === v.schedule.end) ctx.addIssue({ code: 'custom', path: ['schedule', 'end'], message: 'sameTime' });
      if (def.requires_verification && v.verification === 'none' && (v.severity === 'high' || v.severity === 'critical'))
        ctx.addIssue({ code: 'custom', path: ['verification'], message: 'verificationRequired' });
    });
}
