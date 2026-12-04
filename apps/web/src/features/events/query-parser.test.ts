import { describe, expect, it } from 'vitest';
import { parseEventQuery } from './query-parser';

// 3 Dec 2026, 10:30 IST
const NOW = Date.parse('2026-12-03T05:00:00Z');
const at = (iso: string) => Date.parse(iso);

describe('parseEventQuery', () => {
  it('understands "tray out yesterday after 8 pm"', () => {
    const p = parseEventQuery('tray out yesterday after 8 pm', NOW);
    expect(p.topic).toBe('tray');
    expect(p.from).toBe(at('2026-12-02T20:00:00+05:30'));
    expect(p.to).toBe(at('2026-12-03T00:00:00+05:30'));
    expect(p.text).toBe('');
    expect(p.understood.map((u) => u.kind)).toEqual(['day', 'after', 'topic']);
  });

  it('understands Tamil: நேற்று இரவு 8 மணிக்கு மேல் தட்டு', () => {
    const p = parseEventQuery('நேற்று இரவு 8 மணிக்கு மேல் தட்டு', NOW);
    expect(p.topic).toBe('tray');
    expect(p.from).toBe(at('2026-12-02T20:00:00+05:30'));
  });

  it('understands Tanglish night + vehicle + plate', () => {
    const p = parseEventQuery('nethu raathiri lorry TN37 CK 4521', NOW);
    expect(p.topic).toBe('vehicle');
    expect(p.plate).toBe('TN37CK4521');
    expect(p.from).toBe(at('2026-12-02T19:00:00+05:30'));
    expect(p.to).toBe(at('2026-12-03T06:00:00+05:30'));
  });

  it('handles "last 6 hours" and severity', () => {
    const p = parseEventQuery('critical alerts last 6 hours', NOW);
    expect(p.severity).toBe('critical');
    expect(p.to).toBe(NOW);
    expect(p.from).toBe(NOW - 6 * 3_600_000);
  });

  it('matches camera names and keeps unknown words as text', () => {
    const p = parseEventQuery('Counter 2 overhead hallmark mismatch', NOW, [{ id: 'c2', name: 'Counter 2 overhead' }]);
    expect(p.cameraId).toBe('c2');
    expect(p.text).toBe('hallmark mismatch');
  });

  it('returns only text when nothing is understood', () => {
    const p = parseEventQuery('blue saree', NOW);
    expect(p.understood).toEqual([]);
    expect(p.text).toBe('blue saree');
  });
});
