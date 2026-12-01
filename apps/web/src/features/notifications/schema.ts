import { z } from 'zod';
import { SEVERITIES } from '@/lib/api/types';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const notificationSchema = z
  .object({
    recipients: z.array(
      z.object({
        user_id: z.string(),
        name: z.string(),
        phone_last4: z.string().nullable(),
        channels: z.array(z.enum(['whatsapp', 'sms', 'voice', 'push'])).min(1, 'channels'),
        locale: z.enum(['en', 'ta']),
        whatsapp_opt_in: z.boolean(),
        opted_out: z.boolean(),
      }),
    ),
    escalation: z
      .array(z.object({ level: z.number().int().min(1), after_s: z.coerce.number().int().min(0, 'min').max(3600, 'max'), user_ids: z.array(z.string()) }))
      .min(1, 'levels')
      .max(5, 'levels'),
    quiet_hours: z.object({ enabled: z.boolean(), start: z.string().regex(TIME, 'time'), end: z.string().regex(TIME, 'time'), digest: z.boolean() }),
    default_locale: z.enum(['en', 'ta']),
    min_severity_whatsapp: z.enum(SEVERITIES as unknown as [string, ...string[]]),
  })
  .superRefine((v, ctx) => {
    v.escalation.forEach((lvl, i) => {
      if (i === 0 && lvl.after_s !== 0) ctx.addIssue({ code: 'custom', path: ['escalation', i, 'after_s'], message: 'firstImmediate' });
      if (i > 0 && lvl.after_s <= v.escalation[i - 1]!.after_s) ctx.addIssue({ code: 'custom', path: ['escalation', i, 'after_s'], message: 'increasing' });
      // the last level may be empty: it routes to the WatchMAN support desk (N03)
      if (lvl.user_ids.length === 0 && i < v.escalation.length - 1) ctx.addIssue({ code: 'custom', path: ['escalation', i, 'user_ids'], message: 'recipients' });
    });
    if (v.quiet_hours.enabled && v.quiet_hours.start === v.quiet_hours.end) ctx.addIssue({ code: 'custom', path: ['quiet_hours', 'end'], message: 'sameTime' });
  });
