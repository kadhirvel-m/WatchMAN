import { Stack } from 'expo-router';

import { useTechRuntime } from '@/screens/tech/runtime';
import { useTheme } from '@/ds/theme';

export default function TechnicianLayout() {
  const { c, reduceMotion } = useTheme();
  useTechRuntime();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.background }, animation: reduceMotion ? 'none' : 'slide_from_right' }}>
      <Stack.Screen name="(tabs)" />
    </Stack>
  );
}
