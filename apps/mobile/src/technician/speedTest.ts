import type { Api } from '@/api';

/**
 * Upload speed test against the gateway. Sends `rounds` payloads of `bytes`
 * and returns the median Mbps (client-measured wall time). The doc requires
 * >= 0.6 Mbps sustained per analysed camera; the full 10-minute jitter test is
 * done by the connector — this is a quick on-site sanity check.
 */
export async function measureUploadMbps(api: Api, opts: { bytes?: number; rounds?: number; now?: () => number } = {}): Promise<number> {
  const bytes = opts.bytes ?? 512 * 1024;
  const rounds = opts.rounds ?? 3;
  const now = opts.now ?? (() => Date.now());
  const payload = 'x'.repeat(bytes);
  const results: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const t0 = now();
    const res = await api.speedTestUpload(payload);
    const ms = Math.max(1, now() - t0);
    results.push((res.received_bytes * 8) / (ms / 1000) / 1_000_000);
  }
  results.sort((a, b) => a - b);
  return Math.round(results[Math.floor(results.length / 2)]! * 100) / 100;
}

export const MIN_MBPS_PER_CAMERA = 0.6;
export const requiredMbps = (cameras: number) => Math.round(cameras * MIN_MBPS_PER_CAMERA * 10) / 10;
