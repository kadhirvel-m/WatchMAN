import { Tabs } from 'expo-router';

import { TechTabBar } from '@/wm/TabBar';

export default function TechTabs() {
  return (
    <Tabs screenOptions={{ headerShown: false }} tabBar={(p) => <TechTabBar {...p} />}>
      <Tabs.Screen name="jobs" />
      <Tabs.Screen name="sync" />
      <Tabs.Screen name="tech-profile" />
    </Tabs>
  );
}
