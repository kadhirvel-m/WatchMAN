import { ScrollView, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Card, T } from '@/components/ui';
import { spacing } from '@/theme';

const SECTIONS = ['counter', 'entry', 'safe', 'gate', 'general'] as const;
const POINTS = 4;

/** Static checklist / placement guide (counter overhead camera, entry, safe, gate). */
export function PlacementGuide() {
  const { t } = useTranslation();
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <T variant="title">{t('guide.title')}</T>
      {SECTIONS.map((s) => (
        <Card key={s}>
          <T variant="heading">{t(`guide.${s}.title`)}</T>
          {Array.from({ length: POINTS }, (_, i) => (
            <T key={i}>• {t(`guide.${s}.p${i + 1}`)}</T>
          ))}
        </Card>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ body: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl } });
