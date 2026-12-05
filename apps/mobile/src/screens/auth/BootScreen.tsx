import { ActivityIndicator, View } from 'react-native';

import { useTheme } from '@/ds/theme';
import { BrandMark } from '@/wm/Brand';

/** Shown while the session, settings and fonts restore (usually < 300 ms). */
export function BootScreen() {
  const { c } = useTheme();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20, backgroundColor: c.background }} testID="boot" accessibilityLabel="WatchMAN" accessible>
      <BrandMark size={64} />
      <ActivityIndicator color={c.primary} />
    </View>
  );
}
