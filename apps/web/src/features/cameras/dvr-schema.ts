import { z } from 'zod';
import { RECORDER_VENDORS, type RecorderVendor } from '@/lib/api/types';

const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-zA-Z0-9-]{1,63}(?<!-)(\.(?!-)[a-zA-Z0-9-]{1,63}(?<!-))*$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function isValidHost(v: string): boolean {
  if (IPV4.test(v)) return true;
  if (/^\d+(\.\d+)*$/.test(v)) return false; // looks numeric but not a valid IPv4
  return HOSTNAME.test(v);
}

export const DEFAULT_PORTS: Record<RecorderVendor, number> = { xmeye: 554, dahua: 554, hikvision: 554, cpplus: 554, prama: 554, uniview: 554, onvif: 554, generic: 554 };

export const vendorStep = z.object({ vendor: z.enum(RECORDER_VENDORS) });
export const hostStep = z.object({
  site_id: z.string().uuid('site'),
  host: z.string().trim().min(1, 'required').max(253, 'host').refine(isValidHost, 'host'),
  port: z.coerce.number({ error: 'port' }).int('port').min(1, 'port').max(65535, 'port'),
});
export const credentialsStep = z.object({
  username: z.string().trim().min(1, 'required').max(64, 'max'),
  password: z.string().min(1, 'required').max(128, 'max'),
});
/** Private IPv4 subnet no larger than /24 for POST /recorders/discover. */
export const subnetSchema = z
  .string()
  .trim()
  .regex(/^(10\.\d{1,3}|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\/(2[4-9]|3[0-2])$/, 'subnet');
export const channelCountSchema = z.coerce.number().int().min(1).max(64);
export const cameraNameSchema = z.string().trim().min(1, 'required').max(80, 'max');
export const namingStep = z
  .object({
    cameras: z.array(z.object({ channel: z.number().int().min(1).max(256), name: z.string(), include: z.boolean() })),
  })
  .superRefine((v, ctx) => {
    const included = v.cameras.filter((c) => c.include);
    if (included.length === 0) ctx.addIssue({ code: 'custom', message: 'noCameras', path: ['cameras'] });
    const seen = new Set<string>();
    v.cameras.forEach((c, i) => {
      if (!c.include) return;
      const r = cameraNameSchema.safeParse(c.name);
      if (!r.success) ctx.addIssue({ code: 'custom', message: r.error.issues[0]?.message ?? 'required', path: ['cameras', i, 'name'] });
      const key = c.name.trim().toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: 'custom', message: 'duplicate', path: ['cameras', i, 'name'] });
      seen.add(key);
    });
  });
