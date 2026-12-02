import { z } from 'zod';

export const MAX_CSV_BYTES = 10 * 1024 * 1024;
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
/** Gateway permission keys an API key may carry (tenant-scoped, read-mostly). */
export const API_KEY_SCOPES = ['event:read', 'alert:read', 'camera:read', 'report:read', 'integration:write', 'erp_record:read', 'vehicle:read'] as const;
export const WEBHOOK_EVENTS = ['alert.raised', 'alert.acknowledged', 'camera.offline', 'event.detected', 'report.ready'] as const;

export const apiKeySchema = z.object({
  name: z.string().trim().min(3, 'min').max(60, 'max'),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1, 'scopes'),
  expires_in_days: z.enum(['30', '90', '365', 'never']),
});

export const webhookSchema = z.object({
  url: z
    .string()
    .trim()
    .url('url')
    .refine((u) => u.startsWith('https://'), 'https')
    .refine((u) => {
      try {
        const h = new URL(u).hostname;
        return !/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) && !/^172\.(1[6-9]|2\d|3[01])\./.test(h);
      } catch {
        return false;
      }
    }, 'publicHost'),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'events'),
});

export const ewaySchema = z.object({
  gstin: z.string().trim().toUpperCase().regex(GSTIN_RE, 'gstin'),
  provider: z.enum(['nic_direct', 'gsp_partner']),
  enabled: z.boolean(),
});

export function checkCsvFile(file: File | undefined | null): 'required' | 'csvType' | 'csvSize' | null {
  if (!file) return 'required';
  if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') return 'csvType';
  if (file.size > MAX_CSV_BYTES) return 'csvSize';
  return null;
}
