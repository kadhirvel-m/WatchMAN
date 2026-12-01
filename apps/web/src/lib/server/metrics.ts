import 'server-only';

/** Minimal Prometheus registry (no external deps) for the web BFF. */
const BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

interface Store {
  requests: Map<string, number>;
  hist: Map<string, { buckets: number[]; sum: number; count: number }>;
  started: number;
}
const g = globalThis as unknown as { __wmMetrics?: Store };
const store: Store = (g.__wmMetrics ??= { requests: new Map(), hist: new Map(), started: Date.now() });

export function observeBff(method: string, route: string, status: number, seconds: number) {
  const key = `method="${method}",route="${route}",status="${status}"`;
  store.requests.set(key, (store.requests.get(key) ?? 0) + 1);
  const hkey = `method="${method}",route="${route}"`;
  const h = store.hist.get(hkey) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
  BUCKETS.forEach((b, i) => {
    if (seconds <= b) h.buckets[i]! += 1;
  });
  h.sum += seconds;
  h.count += 1;
  store.hist.set(hkey, h);
}

/** Collapse ids so label cardinality stays bounded. */
export function routeLabel(path: string): string {
  return path
    .split('/')
    .map((seg) => (/^[0-9a-f-]{8,}$/i.test(seg) || /^\d+$/.test(seg) || seg.includes('.') ? ':id' : seg))
    .slice(0, 4)
    .join('/');
}

export function renderMetrics(): string {
  const lines: string[] = [];
  lines.push('# HELP wm_web_up Web process is up', '# TYPE wm_web_up gauge', 'wm_web_up 1');
  lines.push('# HELP wm_web_uptime_seconds Process uptime', '# TYPE wm_web_uptime_seconds gauge', `wm_web_uptime_seconds ${((Date.now() - store.started) / 1000).toFixed(0)}`);
  lines.push('# HELP wm_web_bff_requests_total BFF proxied requests', '# TYPE wm_web_bff_requests_total counter');
  for (const [k, v] of store.requests) lines.push(`wm_web_bff_requests_total{${k}} ${v}`);
  lines.push('# HELP wm_web_bff_request_duration_seconds BFF request latency', '# TYPE wm_web_bff_request_duration_seconds histogram');
  for (const [k, h] of store.hist) {
    BUCKETS.forEach((b, i) => lines.push(`wm_web_bff_request_duration_seconds_bucket{${k},le="${b}"} ${h.buckets[i]}`));
    lines.push(`wm_web_bff_request_duration_seconds_bucket{${k},le="+Inf"} ${h.count}`);
    lines.push(`wm_web_bff_request_duration_seconds_sum{${k}} ${h.sum.toFixed(4)}`);
    lines.push(`wm_web_bff_request_duration_seconds_count{${k}} ${h.count}`);
  }
  return `${lines.join('\n')}\n`;
}
