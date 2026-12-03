import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';

import { useAuth } from '@/auth/AuthProvider';
import { useAppFonts } from '@/ds/fonts';
import { useTheme } from '@/ds/theme';
import { Providers } from '@/providers/Providers';
import { useSettings } from '@/settings/store';
import { BootScreen } from '@/screens/auth/BootScreen';

function RootNavigator() {
  const { status, selection } = useAuth();
  const { scheme, c } = useTheme();
  const fonts = useAppFonts();
  const onboarded = useSettings((s) => s.onboarded);
  const hydrated = useSettings((s) => s.hydrated);
  const signedIn = status === 'signedIn';
  const mode = selection?.kind === 'mode' ? selection.mode : null;

  if (status === 'loading' || !fonts || !hydrated) return <BootScreen />;

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: c.background }, animation: 'slide_from_right' }}>
        <Stack.Screen name="index" />
        <Stack.Protected guard={status === 'signedOut' || status === 'mfa'}>
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
        <Stack.Protected guard={status === 'locked'}>
          <Stack.Screen name="lock" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && mode === 'customer' && !onboarded}>
          <Stack.Screen name="onboarding" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && mode === 'customer'}>
          <Stack.Screen name="(customer)" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && mode === 'technician'}>
          <Stack.Screen name="(technician)" />
        </Stack.Protected>
        <Stack.Protected guard={signedIn && selection?.kind === 'unsupported'}>
          <Stack.Screen name="unsupported" />
        </Stack.Protected>
      </Stack>
    </View>
  );
}

export default function RootLayout() {
  return (
    <Providers>
      <RootNavigator />
    </Providers>
  );
}
