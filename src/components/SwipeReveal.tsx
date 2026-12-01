import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

/** Width of a swipe action panel: the row opens this far. */
export const SWIPE_ACTION_WIDTH = 88;

/**
 * Action panel of a `ReanimatedSwipeable` row that only fills the space the row uncovers. The panel keeps its
 * full width (the swipeable measures it to know how far to open), but its colored part grows with the finger
 * from the screen edge, so nothing shows through a transparent row at rest or under the part still covering it.
 */
export function SwipeReveal({
  translation,
  side,
  color,
  children,
}: {
  translation: SharedValue<number>;
  /** `left`: shown when the row moves right; `right`: when it moves left. */
  side: 'left' | 'right';
  color: string;
  children: ReactNode;
}) {
  const fill = useAnimatedStyle(() => {
    const shown = side === 'left' ? translation.value : -translation.value;
    return { width: Math.max(0, Math.min(SWIPE_ACTION_WIDTH, shown)) };
  });
  return (
    <View style={styles.slot}>
      <Animated.View style={[styles.fill, side === 'left' ? { left: 0 } : { right: 0 }, { backgroundColor: color }, fill]}>
        <View style={[styles.content, side === 'left' ? { left: 0 } : { right: 0 }]}>{children}</View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { width: SWIPE_ACTION_WIDTH, height: '100%' },
  fill: { position: 'absolute', top: 0, bottom: 0, overflow: 'hidden' },
  content: { position: 'absolute', top: 0, bottom: 0, width: SWIPE_ACTION_WIDTH, alignItems: 'center', justifyContent: 'center' },
});
