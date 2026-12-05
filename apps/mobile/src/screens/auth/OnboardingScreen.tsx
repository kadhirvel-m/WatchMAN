/**
 * First-run onboarding (3 short steps): what WatchMAN does, how alerts reach you
 * (push permission + WhatsApp), and the SOS button. Skippable; language switch on top.
 */
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { Button } from '@/ds/Button';
import { Icon, I, type LucideIcon } from '@/ds/icons';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useSettings } from '@/settings/store';

import { LanguageToggle } from './SignInScreen';

const STEPS: { key: string; icon: LucideIcon; points: string[] }[] = [
  { key: 'watch', icon: I.ScanSearch, points: ['p1', 'p2', 'p3'] },
  { key: 'alerts', icon: I.BellRing, points: ['p1', 'p2', 'p3'] },
  { key: 'sos', icon: I.ShieldAlert, points: ['p1', 'p2', 'p3'] },
];

export function OnboardingScreen() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const setOnboarded = useSettings((s) => s.setOnboarded);
  const [i, setI] = useState(0);
  const step = STEPS[i]!;
  const done = () => {
    setOnboarded(true);
    router.replace('/home');
  };
  return (
    <View style={{ flex: 1, backgroundColor: c.background, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 16 }} testID="onboarding">
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16 }}>
        <LanguageToggle />
        <Button label={t('onboarding.skip')} variant="ghost" size="sm" onPress={done} testID="skip" />
      </View>
      <ScrollView contentContainerStyle={{ padding: 24, gap: 20, flexGrow: 1, justifyContent: 'center' }}>
        <View style={{ width: 72, height: 72, borderRadius: 18, backgroundColor: step.key === 'sos' ? c.destructiveMuted : c.accent, alignItems: 'center', justifyContent: 'center' }}>
          <Icon as={step.icon} size={34} color={step.key === 'sos' ? c.destructive : c.primary} />
        </View>
        <Text variant="eyebrow" tone="gold">{t('onboarding.stepOf', { n: i + 1, total: STEPS.length })}</Text>
        <Text variant="display" accessibilityRole="header">{t(`onboarding.${step.key}.title`)}</Text>
        <Text variant="body" tone="muted">{t(`onboarding.${step.key}.body`)}</Text>
        <View style={{ gap: 12 }}>
          {step.points.map((p) => (
            <View key={p} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
              <Icon as={I.CircleCheck} size={18} color={c.primary} />
              <Text variant="body" style={{ flex: 1 }}>{t(`onboarding.${step.key}.${p}`)}</Text>
            </View>
          ))}
        </View>
      </ScrollView>
      <View style={{ paddingHorizontal: 24, gap: 14 }}>
        <View style={{ flexDirection: 'row', gap: 6, justifyContent: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {STEPS.map((s, k) => (
            <View key={s.key} style={{ width: k === i ? 22 : 8, height: 8, borderRadius: 4, backgroundColor: k === i ? c.primary : c.borderStrong }} />
          ))}
        </View>
        <Button
          label={i < STEPS.length - 1 ? t('onboarding.next') : t('onboarding.start')}
          variant="primary"
          size="lg"
          full
          iconRight={I.ArrowRight}
          onPress={() => (i < STEPS.length - 1 ? setI(i + 1) : done())}
          testID="onboarding-next"
        />
      </View>
    </View>
  );
}
