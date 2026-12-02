import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { View } from 'react-native';

import { Providers } from '@/providers/Providers';
import { useAuth } from '@/auth/AuthProvider';
import { OfflineBanner } from '@/components/OfflineBanner';
import { Loading } from '@/components/ui';
import { useTheme } from '@/theme';

function RootNavigator() {
  const { status, selection } = useAuth();
  const { scheme, colors } = useTheme();
  const signedIn = status === 'signedIn';
  const mode = selection?.kind === 'mode' ? selection.mode : null;

  if (status === 'loading') return <Loading />;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <OfflineBanner />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="index" />
        <Stack.Protected guard={status === 'signedOut'}>
          <Stack.Screen name="login" />
        </Stack.Protected>
        <Stack.Protected guard={status === 'locked'}>
          <Stack.Screen name="lock" />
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
