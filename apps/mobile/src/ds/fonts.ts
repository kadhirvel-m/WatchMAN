/**
 * Inter (Latin) + Noto Sans Tamil, loaded once at startup with expo-font.
 * Only the four weights the UI uses are bundled (importing the package index would pull all 18).
 */
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { NotoSansTamil_400Regular } from '@expo-google-fonts/noto-sans-tamil/400Regular';
import { NotoSansTamil_500Medium } from '@expo-google-fonts/noto-sans-tamil/500Medium';
import { NotoSansTamil_600SemiBold } from '@expo-google-fonts/noto-sans-tamil/600SemiBold';
import { NotoSansTamil_700Bold } from '@expo-google-fonts/noto-sans-tamil/700Bold';
import { useFonts } from 'expo-font';
import { Platform } from 'react-native';

export const FONT_ASSETS = {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  NotoSansTamil_400Regular,
  NotoSansTamil_500Medium,
  NotoSansTamil_600SemiBold,
  NotoSansTamil_700Bold,
};

export type Weight = '400' | '500' | '600' | '700';
const SUFFIX: Record<Weight, string> = { '400': '400Regular', '500': '500Medium', '600': '600SemiBold', '700': '700Bold' };

/**
 * Font family for a weight and language. Native platforms fall back per glyph to the system
 * font, so Tamil UI uses Noto Sans Tamil (Latin digits fall back cleanly) and English uses Inter.
 * On web a CSS stack gives both families per glyph.
 */
export function fontFamily(weight: Weight, lang: 'en' | 'ta'): string {
  const inter = `Inter_${SUFFIX[weight]}`;
  const tamil = `NotoSansTamil_${SUFFIX[weight]}`;
  if (Platform.OS === 'web') return `${inter}, ${tamil}, system-ui, 'Noto Sans Tamil', sans-serif`;
  return lang === 'ta' ? tamil : inter;
}

export const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: "ui-monospace, 'SFMono-Regular', Menlo, monospace" });

export function useAppFonts(): boolean {
  const [loaded, error] = useFonts(FONT_ASSETS);
  // Never block the app on fonts: system fonts are an acceptable fallback.
  return loaded || !!error;
}
