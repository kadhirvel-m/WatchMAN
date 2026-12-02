import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getConfig, hostAllowed } from '@/config/env';
import { radius, useTheme } from '@/theme';

import { T } from './ui';

/** Media must be https and from an allow-listed host (signed Supabase Storage / gateway URLs). */
export function isAllowedMediaUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    const cfg = getConfig();
    const list = cfg.mediaHostAllowlist.length ? cfg.mediaHostAllowlist : cfg.apiHostAllowlist;
    return u.protocol === 'https:' && hostAllowed(u.hostname, list);
  } catch {
    return false;
  }
}

export function Snapshot({ url, label, aspect = 16 / 9 }: { url: string | null | undefined; label: string; aspect?: number }) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const ok = isAllowedMediaUrl(url) && !failed;
  return (
    <View style={[styles.frame, { aspectRatio: aspect, backgroundColor: colors.surfaceAlt }]}>
      {ok ? (
        <Image
          source={{ uri: url }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          accessibilityLabel={label}
          accessible
          transition={150}
          cachePolicy="memory"
          onError={() => setFailed(true)}
        />
      ) : (
        <View style={styles.placeholder} accessible accessibilityLabel={t('media.snapshotUnavailable')}>
          <T muted>{t('media.snapshotUnavailable')}</T>
        </View>
      )}
    </View>
  );
}

export function ClipPlayer({ url, label }: { url: string | null | undefined; label: string }) {
  const { t } = useTranslation();
  const allowed = isAllowedMediaUrl(url);
  if (!allowed) {
    return (
      <View style={styles.placeholder} accessible accessibilityLabel={t('media.clipUnavailable')}>
        <T muted>{t('media.clipUnavailable')}</T>
      </View>
    );
  }
  return <ClipPlayerInner url={url} label={label} />;
}

function ClipPlayerInner({ url, label }: { url: string; label: string }) {
  const { colors } = useTheme();
  const player = useVideoPlayer({ uri: url }, (p) => {
    p.loop = false;
    p.muted = false;
  });
  return (
    <View style={[styles.frame, { aspectRatio: 16 / 9, backgroundColor: colors.surfaceAlt }]}>
      <VideoView player={player} style={StyleSheet.absoluteFill} nativeControls contentFit="contain" accessibilityLabel={label} />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { width: '100%', borderRadius: radius.md, overflow: 'hidden' },
  placeholder: { flex: 1, minHeight: 120, alignItems: 'center', justifyContent: 'center', padding: 16 },
});
