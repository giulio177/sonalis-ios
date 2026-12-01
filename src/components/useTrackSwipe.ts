import { useMemo, useState } from 'react';
import { Animated, Easing, PanResponder } from 'react-native';
import { tick } from '@/lib/haptics';
import { usePlayer } from '@/lib/player';

/** Longest wait for the player to report the new song before the slide-in runs anyway. */
const SWITCH_TIMEOUT_MS = 700;

/** Resolves once the current queue entry is no longer `key` (the native queue moved on), or after a timeout. */
function songChanged(key: string | undefined) {
  return new Promise<void>((resolve) => {
    const current = () => {
      const { queue, index } = usePlayer.getState();
      return queue[index]?.key;
    };
    if (current() !== key) return resolve();
    const timer = setTimeout(done, SWITCH_TIMEOUT_MS);
    const unsubscribe = usePlayer.subscribe(() => {
      if (current() !== key) done();
    });
    function done() {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    }
  });
}

/**
 * Horizontal swipe between songs, like Apple Music: the content follows the finger, leaves on the side it was
 * pushed to, and the next (or previous) song comes in from the other side once the player switched to it.
 * `width` is how far the content travels (the strip or the artwork width).
 */
export function useTrackSwipe({ width, threshold, follow = 1 }: { width: number; threshold: number; follow?: number }) {
  const [x] = useState(() => new Animated.Value(0));

  const handlers = useMemo(() => {
    // A switch is running: new swipes wait for the slide-in.
    const busy = { current: false };
    const back = () => Animated.spring(x, { toValue: 0, useNativeDriver: true, speed: 20, bounciness: 0 }).start();
    return PanResponder.create({
      // Horizontal drags only, so vertical drags still scroll or close the sheet.
      onMoveShouldSetPanResponder: (_, g) => !busy.current && Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onMoveShouldSetPanResponderCapture: (_, g) => !busy.current && Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      // Once horizontal, keep the swipe even if the finger drifts up or down.
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => x.setValue(g.dx * follow),
      onPanResponderRelease: (_, g) => {
        const { queue, index, repeat } = usePlayer.getState();
        const goNext = (g.dx < -threshold || g.vx < -0.5) && (index < queue.length - 1 || repeat === 'all');
        const goPrevious = (g.dx > threshold || g.vx > 0.5) && index > 0;
        if (!goNext && !goPrevious) return back();
        busy.current = true;
        tick();
        const out = goNext ? -width : width;
        const key = queue[index]?.key;
        Animated.timing(x, { toValue: out, duration: 150, easing: Easing.in(Easing.quad), useNativeDriver: true }).start(() => {
          if (goNext) usePlayer.getState().next();
          else usePlayer.getState().skipTo(index - 1);
          songChanged(key).then(() => {
            // The new song enters from the opposite side.
            x.setValue(-out);
            Animated.timing(x, { toValue: 0, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(() => {
              busy.current = false;
            });
          });
        });
      },
      onPanResponderTerminate: back,
    }).panHandlers;
  }, [x, width, threshold, follow]);

  return { x, handlers };
}
