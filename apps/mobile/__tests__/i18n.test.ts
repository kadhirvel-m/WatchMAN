/**
 * i18n parity: English and Tamil must have exactly the same keys, the same
 * interpolation placeholders, and every key referenced in code must exist.
 */
import fs from 'fs';
import path from 'path';

import { ACK_ACTIONS, ALERT_STATUSES, CAMERA_STATUSES, DVR_BRANDS, EMERGENCY_ACTIONS, ROLES, SEVERITIES } from '@/api/types';
import { SCENARIO_KEYS } from '@/demo/scenario';
import { INSTALL_ITEMS } from '@/screens/tech/FieldScreens';
import { STEP_KEYS } from '@/technician/jobStore';
import en from '@/i18n/locales/en.json';
import ta from '@/i18n/locales/ta.json';
import { initI18n, i18n } from '@/i18n';

type Tree = { [k: string]: string | Tree };

function flatten(obj: Tree, prefix = ''): Record<string, string> {
  return Object.entries(obj).reduce<Record<string, string>>((acc, [k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') acc[key] = v;
    else Object.assign(acc, flatten(v, key));
    return acc;
  }, {});
}

const EN = flatten(en as Tree);
const TA = flatten(ta as Tree);
const placeholders = (s: string) => (s.match(/\{\{\s*[\w.]+\s*\}\}/g) ?? []).map((p) => p.replace(/\s/g, '')).sort();
const PLURAL = /_(zero|one|two|few|many|other)$/;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.(ts|tsx)$/.test(d.name) ? [p] : [];
  });
}

describe('i18n key parity (en ↔ ta)', () => {
  it('has identical key sets', () => {
    const enKeys = Object.keys(EN).sort();
    const taKeys = Object.keys(TA).sort();
    expect(taKeys.filter((k) => !EN[k])).toEqual([]);
    expect(enKeys.filter((k) => !TA[k])).toEqual([]);
  });

  it('has no empty translations', () => {
    expect(Object.entries(TA).filter(([, v]) => !v.trim())).toEqual([]);
    expect(Object.entries(EN).filter(([, v]) => !v.trim())).toEqual([]);
  });

  it('uses the same interpolation placeholders in both languages', () => {
    const mismatched = Object.keys(EN).filter((k) => JSON.stringify(placeholders(EN[k]!)) !== JSON.stringify(placeholders(TA[k] ?? '')));
    expect(mismatched).toEqual([]);
  });

  it('defines every plural form group completely (one + other)', () => {
    const bases = new Set(Object.keys(EN).filter((k) => PLURAL.test(k)).map((k) => k.replace(PLURAL, '')));
    for (const b of bases) {
      expect(EN[`${b}_one`]).toBeDefined();
      expect(EN[`${b}_other`]).toBeDefined();
    }
  });

  it('contains every literal t("…") key used in the code', () => {
    const root = path.resolve(__dirname, '..');
    const files = [...sourceFiles(path.join(root, 'src')), ...sourceFiles(path.join(root, 'app'))];
    const used = new Set<string>();
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/\bt\(\s*['"]([a-zA-Z0-9_.]+)['"]/g)) used.add(m[1]!);
      for (const m of src.matchAll(/i18n\.t\(\s*['"]([a-zA-Z0-9_.]+)['"]/g)) used.add(m[1]!);
    }
    const exists = (k: string) => EN[k] !== undefined || EN[`${k}_one`] !== undefined;
    expect([...used].filter((k) => !exists(k))).toEqual([]);
    expect(used.size).toBeGreaterThan(100);
  });

  it('covers every enum value rendered through dynamic keys', () => {
    const groups: [string, readonly string[]][] = [
      ['severity', SEVERITIES],
      ['alertStatus', ALERT_STATUSES],
      ['cameraStatus', CAMERA_STATUSES],
      ['alerts.action', ACK_ACTIONS],
      ['survey.brand', DVR_BRANDS],
      ['banners.emergency', EMERGENCY_ACTIONS],
      ['alerts.done', ACK_ACTIONS],
      ['roles', ROLES],
      ['demo', SCENARIO_KEYS],
      ['recorder.health', ['ok', 'warning', 'critical', 'unknown']],
      ['escrow.status', ['ok', 'degraded', 'recorder_offline', 'disabled']],
      ['placement', ['pass', 'warn', 'fail']],
      ['verification', ['verified', 'rejected', 'skipped', 'pending', 'unverified']],
      ['live.fallback', ['browser_unsupported', 'bandwidth', 'camera_offline', 'max_viewers']],
      ['camera.statusTitle', CAMERA_STATUSES],
      ['tech.kind', ['survey', 'install', 'maintenance']],
      ['tech.status', ['assigned', 'in_progress', 'submitted', 'completed', 'cancelled']],
      ['install.item', INSTALL_ITEMS],
      ['install.hint', INSTALL_ITEMS],
      ...STEP_KEYS.map((k): [string, readonly string[]] => [`tech.step.${k}`, ['title', 'body']]),
    ];
    const missing = groups.flatMap(([prefix, values]) => values.filter((v) => EN[`${prefix}.${v}`] === undefined).map((v) => `${prefix}.${v}`));
    expect(missing).toEqual([]);
    expect(EMERGENCY_ACTIONS.length).toBeGreaterThan(0);
    for (const k of ['auth.errors.invalid_phone', 'auth.errors.invalid_code', 'errors.network', 'errors.timeout', 'errors.server', 'errors.blocked_host']) {
      expect(EN[k]).toBeDefined();
    }
  });

  it('includes native permission strings in both languages', () => {
    for (const k of ['camera', 'photos', 'microphone', 'faceId']) {
      expect(EN[`permissions.native.${k}`]).toMatch(/WatchMAN/);
      expect(TA[`permissions.native.${k}`]).toMatch(/WatchMAN/);
    }
  });

  it('pluralises in Tamil and English at runtime', async () => {
    initI18n('ta');
    await i18n.changeLanguage('ta');
    expect(i18n.t('time.minutesAgo', { count: 1 })).toBe('1 நிமிடம் முன்');
    expect(i18n.t('time.minutesAgo', { count: 5 })).toBe('5 நிமிடங்கள் முன்');
    await i18n.changeLanguage('en');
    expect(i18n.t('summary.falseAlarms', { count: 2 })).toBe('2 false alarms');
  });
});
