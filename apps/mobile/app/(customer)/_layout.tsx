import { Stack } from 'expo-router';

import { useTheme } from '@/ds/theme';
import { useCustomerRuntime } from '@/screens/customer/runtime';

export default function CustomerLayout() {
  const { c, reduceMotion } = useTheme();
  useCustomerRuntime();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.background }, animation: reduceMotion ? 'none' : 'slide_from_right' }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="robbery" options={{ presentation: 'fullScreenModal', animation: reduceMotion ? 'none' : 'fade' }} />
      <Stack.Screen name="camera/[id]" options={{ animation: reduceMotion ? 'none' : 'fade' }} />
      <Stack.Screen name="evidence/new" options={{ presentation: 'modal' }} />
      <Stack.Screen name="share-live" options={{ presentation: 'modal' }} />
    </Stack>
  );
}
