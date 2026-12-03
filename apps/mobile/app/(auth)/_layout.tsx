import { Stack } from 'expo-router';

import { useTheme } from '@/ds/theme';

export default function AuthLayout() {
  const { c } = useTheme();
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.background } }} />;
}
