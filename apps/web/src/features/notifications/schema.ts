import { z } from 'zod';
import { SEVERITIES } from '@/lib/api/types';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const NOTIFY_CHANNELS = ['whatsapp', 'sms', 'voice', 'push'] as const;

/** PUT /notification-settings (scope "me" or "tenant"). */
export const notificationSchema = z
  .object({
    channels: z.array(z.enum(NOTIFY_CHANNELS)).min(1, 'channels'),
    locale: z.enum(['en', 'ta']),
    quiet_hours: z.object({ enabled: z.boolean(), start: z.string().regex(TIME, 'time'), end: z.string().regex(TIME, 'time') }),
    quiet_min_severity_passthrough: z.enum(['high', 'critical']),
    push_enabled: z.boolean(),
    min_push_severity: z.enum(SEVERITIES),
    digest_enabled: z.boolean(),
    daily_summary: z.boolean(),
  })
  .superRefine((v, ctx) => {
    if (v.quiet_hours.enabled && v.quiet_hours.start === v.quiet_hours.end) ctx.addIssue({ code: 'custom', path: ['quiet_hours', 'end'], message: 'sameTime' });
  });
export type NotificationForm = z.infer<typeof notificationSchema>;

/** escalation_policies.levels (PATCH /escalation-policies/{id}). */
export const escalationSchema = z
  .object({
    levels: z
      .array(z.object({ after_s: z.coerce.number().int().min(0, 'min').max(3600, 'max'), user_ids: z.array(z.string()), channels: z.array(z.enum(NOTIFY_CHANNELS)).min(1, 'channels') }))
      .min(1, 'levels')
      .max(5, 'levels'),
  })
  .superRefine((v, ctx) => {
    v.levels.forEach((lvl, i) => {
      if (i === 0 && lvl.after_s !== 0) ctx.addIssue({ code: 'custom', path: ['levels', i, 'after_s'], message: 'firstImmediate' });
      if (i > 0 && lvl.after_s <= v.levels[i - 1]!.after_s) ctx.addIssue({ code: 'custom', path: ['levels', i, 'after_s'], message: 'increasing' });
      // the last level may be empty: it routes to the WatchMAN support desk (N03)
      if (lvl.user_ids.length === 0 && i < v.levels.length - 1) ctx.addIssue({ code: 'custom', path: ['levels', i, 'user_ids'], message: 'recipients' });
    });
  });
export type EscalationForm = z.infer<typeof escalationSchema>;
