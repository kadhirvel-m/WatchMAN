import { describe, expect, it } from 'vitest';
import { compressSlots, expandWindows, validSpecialDays, validateSlots, weeklyMinutes } from './week-editor';
import { crossesMidnight, formatBytes, hhmmToMin, ifMatch, maskPhone, minToHhmm, pct } from './ui';
import { diffSnapshots } from './versions';
import { openNow, readContacts, readHours, writeHours } from '@/features/configure-sites/site-model';
import { makeZone, validateShapes } from '@/features/configure-zones/zone-model';
import { insertVertex, nudge, rectPoints, shapeHistory } from '@/features/configure-zones/shape-editor';
import { chainIssues, readLevels, type Chain } from '@/features/configure-notify/escalation';
import { readWindows } from '@/features/configure-notify/schedules';
import { ruleStatus } from '@/features/configure-rules/rules';
import { remaining, robberySchema, type RobberyForm } from '@/features/configure-emergency/emergency';
import { stationIssues } from '@/features/configure-devices/bl';

describe('time helpers', () => {
  it('converts HH:MM and detects overnight windows', () => {
    expect(hhmmToMin('21:30')).toBe(1290);
    expect(minToHhmm(1290)).toBe('21:30');
    expect(crossesMidnight('21:00', '09:00')).toBe(true);
    expect(crossesMidnight('10:00', '21:00')).toBe(false);
  });
  it('formats values and headers', () => {
    expect(formatBytes(1536)).toMatch(/1\.5\s?KB/);
    expect(pct(0.934, 1)).toBe('93.4%');
    expect(pct(null)).toBe('—');
    expect(ifMatch(4)).toEqual({ 'If-Match': '4' });
    expect(ifMatch(null)).toEqual({});
    expect(maskPhone('+919840012345')).not.toContain('98400123');
  });
});

describe('week editor model', () => {
  it('expands and compresses windows losslessly', () => {
    const ws = [{ days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '21:00' }, { days: [7], start: '11:00', end: '19:00' }];
    const slots = expandWindows(ws);
    expect(slots).toHaveLength(7);
    expect(compressSlots(slots)).toEqual(ws);
    expect(weeklyMinutes(slots)).toBe(6 * 660 + 480);
  });
  it('flags invalid, empty and overlapping slots, including spill-over from an overnight window', () => {
    const issues = validateSlots([
      { day: 1, start: '25:00', end: '10:00' },
      { day: 2, start: '10:00', end: '10:00' },
      { day: 3, start: '09:00', end: '13:00' },
      { day: 3, start: '12:00', end: '18:00' },
      { day: 4, start: '22:00', end: '06:00' },
      { day: 5, start: '05:00', end: '09:00' },
    ]);
    expect(issues.map((i) => `${i.day}:${i.code}`).sort()).toEqual(['1:invalidTime', '2:sameTime', '3:overlap', '5:overlap']);
  });
  it('validates special days', () => {
    expect(validSpecialDays([{ date: '2026-11-01', closed: true, note: 'Deepavali' }])).toBe(true);
    expect(validSpecialDays([{ date: '1 Nov', closed: true }])).toBe(false);
  });
});

describe('site model', () => {
  it('reads legacy open/close hours and writes both shapes back', () => {
    const h = readHours({ open: '10:00', close: '21:00', days: [1, 2, 3, 4, 5, 6] });
    expect(h.slots).toHaveLength(6);
    expect(h.arming).toEqual({ mode: 'auto', arm_after_min: 15, disarm_before_min: 10 });
    const out = writeHours(h, { custom: 1 });
    expect(out).toMatchObject({ custom: 1, open: '10:00', close: '21:00', windows: [{ days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '21:00' }] });
  });
  it('knows when the shop is open in IST', () => {
    const h = readHours({ windows: [{ days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '21:00' }] });
    expect(openNow(h, 'Asia/Kolkata', new Date('2026-12-03T06:30:00Z'))).toBe(true); // Thu 12:00 IST
    expect(openNow(h, 'Asia/Kolkata', new Date('2026-12-03T17:30:00Z'))).toBe(false); // Thu 23:00 IST
  });
  it('reads contacts defensively', () => {
    expect(readContacts({ contacts: [{ name: 'Murugan', phone: '+919840012345', escalation: true }, 'junk'] })).toEqual([
      { name: 'Murugan', role: '', phone: '+919840012345', escalation: true },
      { name: '', role: '', phone: '', escalation: false },
    ]);
  });
});

describe('zones', () => {
  it('validates names, point counts, self-intersection and short lines', () => {
    const ok = makeZone('restricted', 'polygon', rectPoints([0.1, 0.1], [0.5, 0.5]), 'Safe room');
    const dup = makeZone('restricted', 'polygon', rectPoints([0.6, 0.6], [0.9, 0.9]), 'safe room');
    const bow = makeZone('counter_surface', 'polygon', [[0, 0], [1, 1], [1, 0], [0, 1]], 'Bow tie');
    const line = makeZone('custom', 'line', [[0.5, 0.5], [0.505, 0.5]], 'Door');
    const issues = validateShapes([ok, dup, bow, line]);
    expect(issues[ok.id]).toEqual(['duplicateName']);
    expect(issues[bow.id]).toEqual(['selfIntersecting']);
    expect(issues[line.id]).toEqual(['lineTooShort']);
  });
  it('edits points and keeps undo history', () => {
    expect(insertVertex([[0, 0], [1, 0], [1, 1]], 0)).toHaveLength(4);
    expect(nudge([[0.5, 0.5]], 0.1, -0.1)[0]![0]).toBeCloseTo(0.6);
    let h = { past: [] as number[][], present: [1], future: [] as number[][] };
    h = shapeHistory(h, { type: 'commit', shapes: [2] } as never) as typeof h;
    h = shapeHistory(h, { type: 'undo' } as never) as typeof h;
    expect(h.present).toEqual([1]);
  });
});

describe('notifications', () => {
  it('reads escalation levels sorted and validates the chain', () => {
    const levels = readLevels([{ after_s: 90, channels: ['voice', 'fax'], targets: [{ role: 'owner' }] }, { after_s: 0, channels: ['whatsapp'], targets: [{ user_id: 'u1' }] }]);
    expect(levels.map((l) => l.after_s)).toEqual([0, 90]);
    expect(levels[1]!.channels).toEqual(['voice']);
    const chain: Chain = { name: 'Night', min_severity: 'high', repeat_last_level: false, is_default: false, levels: [{ ...levels[0]!, after_s: 30 }, { ...levels[1]!, after_s: 10 }] };
    expect(chainIssues(chain)).toEqual({ 'levels.0.after_s': 'errors.firstImmediate', 'levels.1.after_s': 'errors.increasing' });
  });
  it('reads schedule windows defensively', () => {
    expect(readWindows([{ days: [1, 2], start: '09:00', end: '18:00' }, null])[0]).toMatchObject({ days: [1, 2], start: '09:00', end: '18:00' });
  });
});

describe('rules', () => {
  it('derives the row status of a rule config', () => {
    expect(ruleStatus(undefined)).toBe('not_set');
    expect(ruleStatus({ enabled: false } as never)).toBe('off');
    expect(ruleStatus({ enabled: true, shadow: true } as never)).toBe('shadow');
    expect(ruleStatus({ enabled: true, shadow: false } as never)).toBe('on');
  });
});

describe('emergency and devices', () => {
  it('formats the remaining time of an emergency', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    expect(remaining('2026-12-03T10:04:05Z', now)).toBe('4:05');
    expect(remaining('2026-12-03T11:00:09Z', now)).toBe('1:00:09');
    expect(remaining('2026-12-03T09:00:00Z', now)).toBe('0:00');
    expect(remaining(null, now)).toBe('0:00');
  });
  it('robbery setup needs a valid phone, a DVR input per alarm-in button and no duplicates', () => {
    const base: RobberyForm = { silent_mode: true, live_link_minutes: 30, police_station: 'T. Nagar (R-1)', police_phone: '+91 98400 12345', panic_inputs: [] };
    expect(robberySchema.safeParse(base).success).toBe(true);
    expect(robberySchema.safeParse({ ...base, police_phone: '044 2434 1234' }).success).toBe(false);
    expect(robberySchema.safeParse({ ...base, police_phone: '044-24341234' }).success).toBe(true);
    const btn = { id: 'a', kind: 'dvr_alarm_in' as const, label: 'Counter 1', site_id: 's1', recorder_id: 'r1', input: 1 };
    const r = robberySchema.safeParse({ ...base, live_link_minutes: 2, panic_inputs: [btn, { ...btn, id: 'b' }, { ...btn, id: 'c', input: null }] });
    expect(r.error!.issues.map((i) => i.message).sort()).toEqual(['dupInput', 'dvrInput', 'liveRange']);
  });
  it('packing stations need a unique camera and sane clip padding', () => {
    const st = (id: string, extra: object) => ({ id, name: `Bay ${id}`, camera_id: 'c1', pre_s: 10, post_s: 30, ...extra }) as never;
    expect(stationIssues([st('1', {}), st('2', {}), st('3', { camera_id: '' }), st('4', { camera_id: 'c4', post_s: 2 }), st('5', { name: 'x' })])).toEqual({ 2: 'dupCamera', 3: 'camera', 4: 'post', 5: 'name' });
  });
});

describe('version diffs', () => {
  it('lists changed fields only', () => {
    expect(diffSnapshots({ name: 'A', levels: [1], updated_at: 'x' }, { name: 'B', levels: [1], updated_at: 'y' })).toEqual([{ field: 'name', before: 'A', after: 'B' }]);
  });
});
