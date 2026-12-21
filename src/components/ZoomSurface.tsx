import { router, useNavigation } from 'expo-router';
import { useCallback, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { PanResponder, StyleSheet, useWindowDimensions, View, type LayoutRectangle } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { colors } from '@/lib/theme';

type Destination = 'settings' | 'player';
// Capture the actual native accessory placement (inline or regular) before presenting.
const origins: Partial<Record<Destination, LayoutRectangle>> = {};

export function useZoomSource(destination: Destination) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  function open() {
    ref.current?.measureInWindow((x, y, width, height) => {
      origins[destination] = width > 0 && height > 0 ? { x, y, width, height } : undefined;
      router.push(destination === 'player' ? '/player' : '/settings');
    });
  }
  return { ref, open };
}

const easing = Easing.bezier(0.22, 0.78, 0.22, 1);

export function ZoomSurface({ destination, children, dragAnywhere = false }: {
  destination: Destination;
  children: (close: () => void) => ReactNode;
  dragAnywhere?: boolean;
}) {
  const navigation = useNavigation();
  const { width, height } = useWindowDimensions();
  const [origin] = useState(() => origins[destination]);
  const { x, y, width: w, height: h } = origin ?? (destination === 'player'
    ? { x: 16, y: height - 150, width: width - 32, height: 54 }
    : { x: width - 52, y: 64, width: 36, height: 36 });
  const progress = useSharedValue(0);
  const started = useRef(false);
  const closing = useSharedValue(false);
  const dismiss = useCallback(() => {
    if (navigation.isFocused()) navigation.goBack();
  }, [navigation]);
  const close = useCallback(() => {
    if (closing.get()) return;
    closing.set(true);
    progress.set(withTiming(0, { duration: 370, easing: Easing.bezier(0.32, 0, 0.18, 1) }, (finished) => {
      if (finished) scheduleOnRN(dismiss);
    }));
  }, [closing, dismiss, progress]);

  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => !closing.get() && (dragAnywhere || g.y0 < 145)
      && g.dy > 9 && g.dy > Math.abs(g.dx) * 1.5,
    onPanResponderMove: (_, g) => {
      if (!closing.get()) progress.set(1 - Math.min(0.7, Math.max(0, g.dy) / height));
    },
    onPanResponderRelease: (_, g) => {
      if (closing.get()) return;
      if (g.dy > 90 || (g.dy > 18 && g.vy > 0.65)) close();
      else progress.set(withTiming(1, { duration: 240, easing }));
    },
    onPanResponderTerminate: () => {
      if (!closing.get()) progress.set(withTiming(1, { duration: 240, easing }));
    },
  }), [close, closing, dragAnywhere, height, progress]);

  // Change the clipping window, keeping the native stack and its safe areas full-size.
  const mask = useAnimatedStyle(() => {
    const p = progress.get();
    return {
      left: x * (1 - p), top: y * (1 - p),
      width: w + (width - w) * p, height: h + (height - h) * p,
      borderRadius: interpolate(p, [0, 0.35, 0.94, 1], [Math.min(w, h) / 2, 34, 46, 0]),
      opacity: Math.min(1, p * 9),
    };
  });
  const content = useAnimatedStyle(() => {
    const p = progress.get();
    return {
      left: (w - width) * (1 - p) / 2, top: (h - height) * (1 - p) / 2,
      transform: [{ scale: p + (1 - p) * Math.max(w / width, h / height) }],
    };
  });

  return (
    <View style={StyleSheet.absoluteFill} {...pan.panHandlers} onLayout={() => {
      if (started.current || closing.get()) return;
      started.current = true;
      progress.set(withTiming(1, { duration: 430, easing }));
    }}>
      <Animated.View style={[styles.mask, mask]}>
        <Animated.View style={[{ position: 'absolute', width, height }, content]}>
          {children(close)}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  mask: { position: 'absolute', overflow: 'hidden', borderCurve: 'continuous', backgroundColor: colors.bg },
});
