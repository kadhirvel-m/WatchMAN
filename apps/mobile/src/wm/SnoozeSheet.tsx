import { useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import type { Severity } from '@/api/types';
import { useQueuedAction } from '@/data/actions';
import { Banner } from '@/ds/Banner';
import { Button } from '@/ds/Button';
import { Segmented } from '@/ds/controls';
import { I } from '@/ds/icons';
import { BottomSheet } from '@/ds/Sheet';
import { Text } from '@/ds/Text';

import { ruleLabel } from './format';

const DURATIONS = [30, 60, 240, 720] as const;

/**
 * Snooze a camera, a rule, or the pair. Critical alerts still break through quiet hours and
 * snoozes (N04) — the sheet says so, so nobody thinks they've silenced a robbery alarm.
 */
export function SnoozeSheet({ visible, onClose, cameraId, cameraName, ruleId, alertId, severity }: { visible: boolean; onClose: () => void; cameraId?: string | null; cameraName?: string; ruleId?: string; alertId?: string; severity?: Severity }) {
  const { t } = useTranslation();
  const queue = useQueuedAction();
  const [scope, setScope] = useState<'camera_rule' | 'camera' | 'rule'>(cameraId && ruleId ? 'camera_rule' : cameraId ? 'camera' : 'rule');
  const [minutes, setMinutes] = useState<number>(60);
  const submit = async () => {
    await queue(
      {
        type: 'snooze.create',
        scope,
        ...(scope !== 'rule' && cameraId ? { cameraId } : {}),
        ...(scope !== 'camera' && ruleId ? { ruleId } : {}),
        minutes,
        ...(alertId ? { alertId } : {}),
      },
      t('snoozes.done', { duration: t(`snoozes.d${minutes}`) }),
    );
    onClose();
  };
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title={t('snoozes.sheetTitle')}
      testID="snooze-sheet"
      footer={<Button label={t('snoozes.confirm', { duration: t(`snoozes.d${minutes}`) })} variant="primary" full size="lg" icon={I.BellOff} onPress={() => void submit()} testID="snooze-confirm" />}
    >
      <Text variant="label" tone="muted">{t('snoozes.what')}</Text>
      <Segmented
        value={scope}
        onChange={setScope}
        options={[
          ...(cameraId && ruleId ? [{ value: 'camera_rule' as const, label: t('snoozes.scope.camera_rule') }] : []),
          ...(cameraId ? [{ value: 'camera' as const, label: t('snoozes.scope.camera') }] : []),
          ...(ruleId ? [{ value: 'rule' as const, label: t('snoozes.scope.rule') }] : []),
        ]}
      />
      <Text variant="caption" tone="muted">
        {scope === 'rule' ? ruleLabel(ruleId, t) : scope === 'camera' ? cameraName ?? '' : `${ruleLabel(ruleId, t)} · ${cameraName ?? ''}`}
      </Text>
      <Text variant="label" tone="muted">{t('snoozes.forHowLong')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {DURATIONS.map((d) => (
          <View key={d} style={{ width: '48%', flexGrow: 1 }}>
            <Button label={t(`snoozes.d${d}`)} variant={minutes === d ? 'primary' : 'secondary'} full onPress={() => setMinutes(d)} accessibilityLabel={t(`snoozes.d${d}`)} />
          </View>
        ))}
      </View>
      <Banner inline tone={severity === 'critical' ? 'warning' : 'info'} icon={I.Info} title={t('snoozes.criticalNote')} />
    </BottomSheet>
  );
}
