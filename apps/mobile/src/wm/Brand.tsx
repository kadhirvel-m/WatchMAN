import { View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';

/** WatchMAN mark: a shield with an aperture "eye" — deep teal body, gold iris. */
export function BrandMark({ size = 40 }: { size?: number }) {
  const { c, scheme } = useTheme();
  return (
    <Svg width={size} height={size} viewBox="0 0 40 40" accessible={false}>
      <Path d="M20 2.5 L34.5 8 V19.5 C34.5 28.5 28.3 35 20 37.5 C11.7 35 5.5 28.5 5.5 19.5 V8 Z" fill={scheme === 'dark' ? '#0f2a28' : '#0b7268'} stroke={c.primary} strokeWidth={1.6} />
      <Path d="M10.5 20 C13.5 15 16.6 13 20 13 C23.4 13 26.5 15 29.5 20 C26.5 25 23.4 27 20 27 C16.6 27 13.5 25 10.5 20 Z" fill="none" stroke={scheme === 'dark' ? c.primary : '#ffffff'} strokeWidth={1.8} />
      <Circle cx={20} cy={20} r={4.2} fill={c.goldSolid} />
      <Circle cx={21.4} cy={18.6} r={1.2} fill="#fff" opacity={0.85} />
    </Svg>
  );
}

export function BrandLockup({ size = 40, tagline }: { size?: number; tagline?: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }} accessible accessibilityRole="header" accessibilityLabel={['WatchMAN', tagline].filter(Boolean).join('. ')}>
      <BrandMark size={size} />
      <View>
        <Text variant="title" style={{ fontSize: size * 0.6, lineHeight: size * 0.75 }}>
          Watch<Text variant="title" tone="gold" style={{ fontSize: size * 0.6, lineHeight: size * 0.75 }}>MAN</Text>
        </Text>
        {tagline ? <Text variant="caption" tone="muted">{tagline}</Text> : null}
      </View>
    </View>
  );
}
