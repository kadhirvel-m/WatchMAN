/** Arm-state presentation shared by Home (hero) and the Arm screen. */
import type { TFunction } from 'i18next';

import type { ArmState } from '@/api/types-ext';
import { timeIst } from '@/lib/time';

/** What the arm card says under the state: override expiry, who/what changed it, or that the schedule is in charge. */
export function armDetail(a: ArmState, t: TFunction): string {
  if (a.state === 'schedule') return t('arm.followsSchedule');
  const lines: string[] = [];
  if (a.armed_until) lines.push(t('arm.until', { time: timeIst(a.armed_until) }));
  const known = ['web', 'mobile', 'whatsapp', 'manual', 'auto', 'shutter', 'schedule'];
  const source = t(`arm.source.${known.includes(a.source) ? a.source : 'manual'}`);
  lines.push(a.armed_at ? t('arm.changedVia', { source, time: timeIst(a.armed_at) }) : source);
  return lines.join('\n');
}
