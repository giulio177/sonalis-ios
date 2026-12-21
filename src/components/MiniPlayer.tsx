import { NativeTabs } from 'expo-router/native-tabs';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { tap } from '@/lib/haptics';
import { usePlayer, useCurrentItem } from '@/lib/player';
import { colors, useAccent } from '@/lib/theme';
import { Cover } from './Cover';
import { SwipeArea } from './SwipeArea';
import { useTrackSwipe } from './useTrackSwipe';
import { useZoomSource } from './ZoomSurface';
import { IconButton } from './ui';

/** Isolated progress bar so 500 ms position ticks never re-render the rest of MiniPlayer. */
function MiniProgress({ inline, accent }: { inline: boolean; accent: string }) {
  const progress = usePlayer((s) => (s.duration > 0 ? Math.min(1, s.position / s.duration) : 0));
  return <View style={[styles.progress, inline && styles.progressInline, { width: `${progress * 100}%`, backgroundColor: accent }]} />;
}

/**
 * Now playing strip, shown as the native tab bar's bottom accessory. Tap opens the full player.
 * `regular` sits above the full tab bar; `inline` is the compact form iOS puts between the minimized
 * tab and Search after a scroll down (title and play only, like Apple Music).
 */
export function MiniPlayer() {
  const { t } = useTranslation();
  const { ref, open } = useZoomSource('player');
  const inline = NativeTabs.BottomAccessory.usePlacement() === 'inline';
  const item = useCurrentItem();
  const playing = usePlayer((s) => s.playing);
  const buffering = usePlayer((s) => s.buffering);
  const remote = usePlayer((s) => s.remote);
  const { accent } = useAccent();
  const [stripWidth, setStripWidth] = useState(360);
  // Swipe left for the next song, right for the previous one: the strip follows the finger and slides through.
  const { x, handlers } = useTrackSwipe({ width: stripWidth, threshold: 50, follow: 0.8 });

  return (
    <SwipeArea style={styles.wrap} onLayout={(e) => setStripWidth(Math.round(e.nativeEvent.layout.width))} {...handlers}>
      <Pressable testID="mini-player" style={styles.wrap} ref={ref} collapsable={false} onPress={item ? open : undefined} accessibilityRole="button">
        <Animated.View style={[styles.slide, { transform: [{ translateX: x }] }]}>
          <Cover path={item?.cover} local={item?.coverLocal} fallback={item?.coverFallback} size={inline ? 30 : 36} />
          <View style={styles.meta}>
            <Text numberOfLines={1} style={styles.title}>
              {item?.title ?? t('player.nothing')}
            </Text>
            {item && !inline ? (
              // Playing on another device: say where, like Spotify's green line.
              <Text numberOfLines={1} style={[styles.artist, remote !== null && { color: accent }]}>
                {remote !== null ? (remote ? t('connect.playingOn', { name: remote }) : t('connect.playingElsewhere')) : item.artist}
              </Text>
            ) : null}
          </View>
          {buffering && playing ? (
            <ActivityIndicator color={colors.text} style={{ width: 36 }} />
          ) : (
            <IconButton
              icon={playing ? 'pause' : 'play'}
              label={playing ? 'Pause' : 'Play'}
              onPress={() => {
                tap();
                usePlayer.getState().toggle();
              }}
            />
          )}
          {inline ? null : (
            <IconButton
              icon="play-forward"
              label="Next"
              onPress={() => {
                tap();
                usePlayer.getState().next();
              }}
            />
          )}
        </Animated.View>
        <MiniProgress inline={inline} accent={accent} />
      </Pressable>
    </SwipeArea>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', overflow: 'hidden' },
  slide: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 10 },
  meta: { flex: 1, minWidth: 0 },
  title: { color: colors.text, fontSize: 14, fontWeight: '600' },
  artist: { color: colors.textSecondary, fontSize: 12 },
  progress: { position: 'absolute', left: 0, bottom: 0, height: 2, borderRadius: 1 },
  // Inside the pill between the minimized tab and Search: inset so the rounded ends do not clip it.
  progressInline: { left: 14, bottom: 3, maxWidth: '88%' },
});
