import { Tabs } from 'expo-router';

import { CustomerTabBar } from '@/wm/TabBar';

export default function CustomerTabs() {
  return (
    <Tabs screenOptions={{ headerShown: false }} tabBar={(p) => <CustomerTabBar {...p} />}>
      <Tabs.Screen name="home" />
      <Tabs.Screen name="alerts" />
      <Tabs.Screen name="live" />
      <Tabs.Screen name="sos" />
      <Tabs.Screen name="more" />
    </Tabs>
  );
}
