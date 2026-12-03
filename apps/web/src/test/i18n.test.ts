import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { checkI18n, flatten, placeholders } from '../../scripts/check-i18n.mjs';
import { MESSAGES } from '@/messages';
import { ACCOUNT_NAV, NAV } from '@/lib/nav';
import { SCREENS } from '@/lib/screens';
import { ROLES } from '@/lib/rbac/permissions';
import { AI_PROVIDERS, AI_TASKS, CAMERA_STATUSES, EMERGENCY_ACTIONS, RECORDER_VENDORS, SEVERITIES, SITE_CONNECTIONS, ZONE_KINDS } from '@/lib/api/types';
import { RULE_DEFINITIONS } from '@/mocks/fixtures';
import { ruleParams } from '@/features/rules/rule-schema';

const EN = flatten(MESSAGES.en) as Record<string, string>;
const TA = flatten(MESSAGES.ta) as Record<string, string>;

describe('i18n: English ↔ Tamil parity', () => {
  it('ta.json has exactly the same keys as en.json, no empty strings, matching placeholders, and every literal key used in code exists', () => {
    expect(checkI18n()).toEqual([]);
  });

  it('Tamil strings are actually translated (mostly Tamil script)', () => {
    const tamil = Object.values(TA).filter((v) => /[஀-௿]/.test(v));
    expect(tamil.length / Object.keys(TA).length).toBeGreaterThan(0.9);
  });

  it('placeholder extraction handles plurals', () => {
    expect([...placeholders('{count, plural, one {# x} other {# y}} for {name}')].sort()).toEqual(['count', 'name']);
  });

  it('covers every dynamically-built key (enums, nav, roles, rule packs)', () => {
    const need: string[] = [
      ...NAV.flatMap((g) => [`nav.groups.${g.key}`, ...g.items.map((i) => `nav.items.${i.key}`)]),
      ...ACCOUNT_NAV.map((i) => `nav.account.${i.key}`),
      ...SCREENS.flatMap((s) => [`screens.${s.key}`, `placeholder.areas.${s.area}`]),
      ...ROLES.map((r) => `shell.roles.${r}`),
      ...SEVERITIES.map((s) => `severity.${s}`),
      ...CAMERA_STATUSES.map((s) => `cameraStatus.${s}`),
      ...ZONE_KINDS.map((k) => `zones.kinds.${k}`),
      ...RECORDER_VENDORS.map((v) => `dvr.vendors.${v}`),
      ...SITE_CONNECTIONS.flatMap((c) => [`sites.connections.${c}`, `sites.connectionHint.${c}`]),
      ...AI_PROVIDERS.map((p) => `admin.ai.providerNames.${p}`),
      ...EMERGENCY_ACTIONS.flatMap((a) => ['label', 'description', 'cta', 'confirm'].map((x) => `emergency.actions.${a}.${x}`).concat(`shell.emergencyAction.${a}`)),
      ...AI_TASKS.map((t) => `admin.ai.tasks.${t}`),
      ...[...new Set(RULE_DEFINITIONS.map((d) => d.pack ?? ''))].map((p) => `rules.packs.${p.replace('.', '_')}`),
      ...RULE_DEFINITIONS.flatMap((d) => ruleParams(d).flatMap(([, p]) => (p.unit ? [`rules.units.${p.unit}`] : []))),
      ...['open', 'acknowledged', 'false_alarm', 'real_incident', 'escalated', 'resolved', 'suppressed'].map((s) => `alertStatus.${s}`),
      ...['ack', 'false_alarm', 'real_incident', 'escalate', 'resolve'].flatMap((a) => [`alerts.actions.${a}`, `alerts.ackDone.${a}`]),
      ...['verified', 'rejected', 'skipped', 'pending', 'unverified'].map((s) => `alerts.verificationStatus.${s}`),
      ...['auth_failed', 'unreachable', 'timeout', 'max_connections', 'unsupported', 'other'].flatMap((c) => [`dvr.testErrors.${c}`, `dvr.testHelp.${c}`]),
      ...['tooFewPoints', 'tooManyPoints', 'selfIntersecting', 'tooSmall', 'outOfBounds', 'nameRequired', 'duplicateName'].map((i) => `zones.issues.${i}`),
    ];
    const missing = need.filter((k) => !(k in EN) || !(k in TA));
    expect(missing).toEqual([]);
  });
});
