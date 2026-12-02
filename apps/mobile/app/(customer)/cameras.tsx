import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { Screen } from '@/components/ui';
import { CameraList } from '@/features/cameras/CameraList';

export default function CamerasRoute() {
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  return (
    <Screen>
      <CameraList active={focused} />
    </Screen>
  );
}
