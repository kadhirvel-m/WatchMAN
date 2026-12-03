/**
 * Alert building blocks: swipeable inbox row, the response action sheet, the escalation
 * chain status and the AI verification card.
 *
 * Swipe right = "OK, seen"; swipe left = open the response sheet (False alarm / Real issue /
 * Escalate). Every swipe has a screen-reader action and a visible alternative (tap → detail,
 * long-press → sheet), so the gesture is never the only way (WCAG 2.5.1).
 */
import { useState } from 'react';
import { Animated, Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { AckAction, Alert } from '@/api/types';
import type { EventRow } from '@/api/types-ext';
import { useDeliveries, usePolicies } from '@/data/queries';
import { Badge, SeverityPill } from '@/ds/Badge';
import { Button } from '@/ds/Button';
import { Card } from '@/ds/Card';
import { Icon, I, SEVERITY_ICON, type LucideIcon } from '@/ds/icons';
import { haptic, NATIVE_DRIVER } from '@/ds/motion';
import { BottomSheet } from '@/ds/Sheet';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { useLatest, useNow, usePanResponder } from '@/lib/hooks';
import { formatRelative, timeIst } from '@/lib/time';

import { ruleLabel, useLoc } from './format';

export const ACTION_META: Record<AckAction, { icon: LucideIcon; variant: 'primary' | 'secondary' | 'destructive' | 'gold' }> = {
  ack: { icon: I.Check, variant: 'primary' },
  false_alarm: { icon: I.ThumbsDown, variant: 'secondary' },
  real_incident: { icon: I.Flag, variant: 'destructive' },
  escalate: { icon: I.PhoneCall, variant: 'gold' },
};

const SWIPE = 88;

export function AlertRow({ alert, onPress, onAction, canAct, testID }: { alert: Alert; onPress: () => void; onAction: (a: AckAction) => void; canAct: boolean; testID?: string }) {
  const { t } = useTranslation();
  const { c, reduceMotion } = useTheme();
  const loc = useLoc();
  const [sheet, setSheet] = useState(false);
  const [x] = useState(() => new Animated.Value(0));
  const open = alert.status === 'open' || alert.status === 'escalated';
  const swipeable = canAct && open;
  const title = (alert.unverified ? `${t('alerts.unverified')}: ` : '') + loc(alert.title, ruleLabel(alert.rule_id, t));
  const where = [alert.camera_name, alert.site_name].filter(Boolean).join(' · ');
  const when = formatRelative(alert.created_at, t);

  const settle = (to = 0) => Animated.spring(x, { toValue: to, useNativeDriver: NATIVE_DRIVER, bounciness: reduceMotion ? 0 : 6, speed: 20 }).start();
  const actRef = useLatest({ onAction, swipeable, settle });
  const pan = usePanResponder(() => ({
      onMoveShouldSetPanResponder: (_e, g) => actRef.current.swipeable && Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderMove: (_e, g) => x.setValue(Math.max(-140, Math.min(140, g.dx))),
      onPanResponderRelease: (_e, g) => {
        if (g.dx > SWIPE) {
          haptic.confirm();
          actRef.current.onAction('ack');
        } else if (g.dx < -SWIPE) {
          haptic.tap();
          setSheet(true);
        }
        actRef.current.settle(0);
      },
      onPanResponderTerminate: () => actRef.current.settle(0),
    }));

  const sev = alert.severity;
  const a11yActions = swipeable
    ? (['ack', 'false_alarm', 'real_incident', 'escalate'] as const).map((a) => ({ name: a, label: t(`alerts.action.${a}`) }))
    : [];

  return (
    <View testID={testID} style={{ borderRadius: radius.lg, overflow: 'hidden', backgroundColor: c.surface2 }}>
      {swipeable ? (
        <View style={{ position: 'absolute', inset: 0, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 18 }} pointerEvents="none">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon as={I.Check} size={18} color={c.success} />
            <Text variant="label" tone="success" weight="600">{t('alerts.action.ack')}</Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text variant="label" tone="muted" weight="600">{t('alerts.moreActions')}</Text>
            <Icon as={I.MoreHorizontal} size={18} color={c.muted} />
          </View>
        </View>
      ) : null}
      <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: x }] }}>
        <Pressable
          onPress={onPress}
          onLongPress={swipeable ? () => setSheet(true) : undefined}
          accessibilityRole="button"
          accessibilityLabel={t('alerts.cardA11y', { severity: t(`severity.${sev}`), title, where, when, status: t(`alertStatus.${alert.status}`) })}
          accessibilityHint={swipeable ? t('alerts.rowHint') : t('alerts.cardHint')}
          accessibilityActions={a11yActions}
          onAccessibilityAction={(e) => onAction(e.nativeEvent.actionName as AckAction)}
          style={({ pressed }) => ({
            flexDirection: 'row',
            gap: 12,
            padding: 12,
            paddingLeft: 14,
            backgroundColor: pressed ? c.surface2 : c.surface,
            borderWidth: 1,
            borderColor: c.border,
            borderRadius: radius.lg,
          })}
        >
          <View style={{ position: 'absolute', left: 0, top: 10, bottom: 10, width: 3, borderRadius: 2, backgroundColor: open ? c.sev[sev] : 'transparent' }} />
          <View style={{ width: 36, height: 36, borderRadius: 9, backgroundColor: c.sevBg[sev], alignItems: 'center', justifyContent: 'center' }}>
            <Icon as={SEVERITY_ICON[sev]} size={18} color={c.sev[sev]} strokeWidth={2.3} />
          </View>
          <View style={{ flex: 1, gap: 3 }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <Text variant="bodyStrong" numberOfLines={2} style={{ flex: 1 }} tone={open ? 'default' : 'muted'}>
                {title}
              </Text>
              <Text variant="caption" tone="faint">{timeIst(alert.created_at)}</Text>
            </View>
            <Text variant="caption" tone="muted" numberOfLines={1}>{where || '—'}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 3 }}>
              <SeverityPill severity={sev} label={t(`severity.${sev}`)} />
              {!open ? <Badge label={t(`alertStatus.${alert.status}`)} tone={alert.status === 'real_incident' ? 'danger' : alert.status === 'false_alarm' ? 'neutral' : 'success'} /> : null}
              {alert.status === 'escalated' ? <Badge label={t('alerts.escalatedLevel', { level: alert.escalation_level ?? 2 })} tone="gold" icon={I.PhoneCall} /> : null}
              {alert.collapsed_count && alert.collapsed_count > 1 ? <Badge label={t('alerts.collapsed', { count: alert.collapsed_count })} icon={I.Layers} /> : null}
              {alert.unverified ? <Badge label={t('alerts.unverified')} tone="warning" icon={I.CircleHelp} /> : alert.verification_status === 'verified' ? <Badge label={t('alerts.aiVerified')} tone="success" icon={I.BadgeCheck} /> : null}
              {alert.thread_id ? <Badge label={t('alerts.inIncident')} tone="info" icon={I.MessageSquare} /> : null}
            </View>
          </View>
        </Pressable>
      </Animated.View>
      <AlertActionSheet alert={alert} visible={sheet} onClose={() => setSheet(false)} onAction={(a) => { setSheet(false); onAction(a); }} />
    </View>
  );
}

export function AlertActionSheet({ alert, visible, onClose, onAction }: { alert: Alert; visible: boolean; onClose: () => void; onAction: (a: AckAction) => void }) {
  const { t } = useTranslation();
  const loc = useLoc();
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('alerts.respondTitle')} subtitle={loc(alert.title)} testID="alert-sheet">
      {(['ack', 'false_alarm', 'real_incident', 'escalate'] as const).map((a) => (
        <Button key={a} label={t(`alerts.action.${a}`)} icon={ACTION_META[a].icon} variant={ACTION_META[a].variant} full size="lg" onPress={() => onAction(a)} testID={`sheet-${a}`} />
      ))}
      <Text variant="caption" tone="muted">{t('alerts.undoHint')}</Text>
    </BottomSheet>
  );
}

/** Response bar on the detail screen. */
export function AlertActions({ onAction, disabledReason }: { onAction: (a: AckAction) => void; disabledReason?: string | null }) {
  const { t } = useTranslation();
  const { compact } = useTheme();
  return (
    <View style={{ gap: 8 }}>
      {disabledReason ? <Text variant="caption" tone="muted">{disabledReason}</Text> : null}
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: compact ? 'wrap' : 'nowrap' }}>
        {(['ack', 'false_alarm'] as const).map((a) => (
          <View key={a} style={{ flex: 1, minWidth: compact ? '45%' : undefined }}>
            <Button label={t(`alerts.action.${a}`)} icon={ACTION_META[a].icon} variant={ACTION_META[a].variant} full disabled={!!disabledReason} onPress={() => onAction(a)} testID={`action-${a}`} />
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: compact ? 'wrap' : 'nowrap' }}>
        {(['real_incident', 'escalate'] as const).map((a) => (
          <View key={a} style={{ flex: 1, minWidth: compact ? '45%' : undefined }}>
            <Button label={t(`alerts.action.${a}`)} icon={ACTION_META[a].icon} variant={a === 'real_incident' ? 'dangerOutline' : 'gold'} full disabled={!!disabledReason} onPress={() => onAction(a)} testID={`action-${a}`} />
          </View>
        ))}
      </View>
    </View>
  );
}

/** Escalation chain: who was notified at each level, delivery state, and when the next level fires. */
export function EscalationChain({ alert }: { alert: Alert }) {
  const now = useNow(15_000);
  const { t } = useTranslation();
  const { c } = useTheme();
  const pol = usePolicies();
  const del = useDeliveries(alert.alert_id);
  const policy = pol.data?.items.find((p) => p.id === alert.escalation_policy_id) ?? pol.data?.items.find((p) => p.is_default) ?? pol.data?.items[0];
  if (!policy) return null;
  const level = alert.escalation_level ?? 1;
  const closed = !(alert.status === 'open' || alert.status === 'escalated');
  const nextIn = alert.next_escalation_at ? Math.max(0, Math.round((Date.parse(alert.next_escalation_at) - now) / 1000)) : null;
  return (
    <Card title={t('escalation.title')} subtitle={policy.name} icon={<Icon as={I.Users} size={18} color={c.muted} />} testID="escalation-chain">
      <View style={{ gap: 0 }}>
        {policy.levels.map((lv, i) => {
          const reached = lv.level <= level;
          const current = lv.level === level && !closed;
          const deliveries = (del.data?.items ?? []).filter((d) => (d.escalation_level ?? 1) === lv.level);
          const tone = reached ? (current ? c.gold : c.success) : c.faint;
          return (
            <View key={lv.level} style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ alignItems: 'center', width: 24 }}>
                <View style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: tone, backgroundColor: reached ? tone + '22' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  <Text variant="caption" weight="700" color={tone}>{lv.level}</Text>
                </View>
                {i < policy.levels.length - 1 ? <View style={{ flex: 1, width: 2, backgroundColor: reached ? tone + '66' : c.border, minHeight: 16 }} /> : null}
              </View>
              <View style={{ flex: 1, paddingBottom: 14, gap: 3 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                  <Text variant="label" weight="600">
                    {lv.recipients.map((r) => r.name).join(', ') || t('escalation.supportDesk')}
                  </Text>
                  <Text variant="caption" tone="faint">{lv.after_s ? t('escalation.after', { min: Math.round(lv.after_s / 60) }) : t('escalation.immediately')}</Text>
                </View>
                <Text variant="caption" tone="muted">{lv.channels.map((ch) => t(`channels.${ch}`, { defaultValue: ch })).join(' · ')}</Text>
                {deliveries.map((d) => (
                  <View key={String(d.id)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Icon as={d.status === 'failed' ? I.CircleX : d.status === 'read' || d.status === 'acknowledged' ? I.CheckCheck : I.Check} size={13} color={d.status === 'failed' ? c.destructive : c.success} />
                    <Text variant="caption" tone="muted">
                      {[d.recipient_name, t(`channels.${d.channel ?? 'push'}`, { defaultValue: d.channel ?? '' }), t(`delivery.${d.status ?? 'sent'}`, { defaultValue: d.status ?? '' }), d.at ? timeIst(d.at) : null].filter(Boolean).join(' · ')}
                    </Text>
                  </View>
                ))}
                {current && nextIn !== null && i < policy.levels.length - 1 ? (
                  <Badge tone="gold" icon={I.Timer} label={t('escalation.nextIn', { min: Math.max(1, Math.ceil(nextIn / 60)) })} />
                ) : null}
              </View>
            </View>
          );
        })}
      </View>
      {closed ? <Text variant="caption" tone="success">{t('escalation.stopped')}</Text> : null}
    </Card>
  );
}

/** A01: AI verification outcome. Unverified alerts explain why and ask the user to check the clip. */
export function VerificationCard({ alert, event }: { alert: Alert; event?: EventRow | null }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const v = event?.verification;
  const status = alert.unverified ? 'unverified' : (alert.verification_status ?? v?.status ?? 'pending');
  const meta: Record<string, { icon: LucideIcon; color: string }> = {
    verified: { icon: I.BadgeCheck, color: c.success },
    rejected: { icon: I.ShieldOff, color: c.muted },
    unverified: { icon: I.CircleHelp, color: c.warning },
    skipped: { icon: I.CircleHelp, color: c.muted },
    pending: { icon: I.Loader, color: c.info },
  };
  const m = meta[status] ?? meta.pending!;
  return (
    <Card testID="verification-card">
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ width: 36, height: 36, borderRadius: 9, backgroundColor: m.color + '22', alignItems: 'center', justifyContent: 'center' }}>
          <Icon as={I.Sparkles} size={18} color={m.color} />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon as={m.icon} size={15} color={m.color} />
            <Text variant="h3" color={m.color}>{t(`verification.${status}`, { defaultValue: status })}</Text>
          </View>
          <Text variant="body" tone="muted">
            {status === 'unverified' ? t('alerts.unverifiedLong') : v?.reason ?? event?.caption ?? t(`verification.${status}Body`, { defaultValue: '' })}
          </Text>
          {v?.score !== null && v?.score !== undefined ? (
            <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
              <Text variant="caption" tone="faint">{t('verification.confidence', { pct: Math.round(v.score * 100) })}</Text>
              {v.provider ? <Text variant="caption" tone="faint">{t('verification.by', { provider: v.provider })}</Text> : null}
            </View>
          ) : null}
        </View>
      </View>
    </Card>
  );
}
