import { router, useNavigation } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  PanResponder,
  StyleSheet,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type LayoutRectangle,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { colors } from '@/lib/theme';

type Destination = 'settings' | 'player';
// Capture the actual native accessory placement (inline or regular) before presenting.
const origins: Partial<Record<Destination, LayoutRectangle>> = {};

type ZoomScrollController = {
  resetTouch: () => void;
  blockTouch: () => void;
  setDragging: (id: symbol, dragging: boolean) => void;
  isBlocked: () => boolean;
};

function createScrollController(): ZoomScrollController {
  let touchBlocked = false;
  const draggingIds = new Set<symbol>();
  return {
    resetTouch: () => {
      touchBlocked = false;
    },
    blockTouch: () => {
      touchBlocked = true;
    },
    setDragging: (id, dragging) => {
      if (dragging) draggingIds.add(id);
      else draggingIds.delete(id);
    },
    isBlocked: () => touchBlocked || draggingIds.size > 0,
  };
}

const ZoomScrollContext = createContext<ZoomScrollController | null>(null);

export type ZoomScrollOptions = {
  /** Touch starts above this screen Y (e.g. a transparent native nav bar) still allow closing. */
  headerZone?: number;
  /** Estimated top content inset when contentInsetAdjustmentBehavior="automatic" is used. */
  insetTop?: number;
  /** Estimated bottom content inset when contentInsetAdjustmentBehavior="automatic" is used. */
  insetBottom?: number;
  /** Always block dismiss inside the scroll area (e.g. when pull-to-refresh is enabled). */
  alwaysBlock?: boolean;
  onLayout?: (e: LayoutChangeEvent) => void;
  onContentSizeChange?: (w: number, h: number) => void;
  onScroll?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollBeginDrag?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollEndDrag?: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onTouchStart?: (e: GestureResponderEvent) => void;
};

/**
 * Connects a ScrollView or FlatList inside a ZoomSurface so downward drags scroll the list instead of
 * triggering the zoom-out close animation, while touches on non-scrollable regions still dismiss.
 */
export function useZoomScroll(options: ZoomScrollOptions = {}) {
  const controller = useContext(ZoomScrollContext);
  const [id] = useState(() => Symbol('zoomScroll'));
  const state = useRef({
    layoutHeight: 0,
    contentHeight: 0,
    insetTop: 0,
    insetBottom: 0,
    hasScrollEvent: false,
    offsetY: 0,
  });

  useEffect(() => () => {
    controller?.setDragging(id, false);
  }, [controller, id]);

  const canScroll = () => {
    if (options.alwaysBlock) return true;
    const s = state.current;
    // Before layout and content are measured, avoid stealing a gesture from the scroll view.
    if (s.layoutHeight <= 0 || s.contentHeight <= 0) return true;
    const topInset = Math.max(options.insetTop ?? 0, s.insetTop);
    const bottomInset = Math.max(options.insetBottom ?? 0, s.insetBottom);
    const visibleHeight = Math.max(0, s.layoutHeight - topInset - bottomInset);
    if (s.contentHeight > visibleHeight + 1) return true;
    const topTolerance = topInset > 0 ? 6 : 1;
    if (s.hasScrollEvent && s.offsetY > -topInset + topTolerance) return true;
    return false;
  };

  return {
    scrollEventThrottle: 16,
    onLayout: (e: LayoutChangeEvent) => {
      state.current.layoutHeight = e.nativeEvent.layout.height;
      options.onLayout?.(e);
    },
    onContentSizeChange: (w: number, h: number) => {
      state.current.contentHeight = h;
      options.onContentSizeChange?.(w, h);
    },
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement, contentInset } = e.nativeEvent;
      state.current.hasScrollEvent = true;
      state.current.offsetY = contentOffset.y;
      if (contentSize.height > 0) state.current.contentHeight = contentSize.height;
      if (layoutMeasurement.height > 0) state.current.layoutHeight = layoutMeasurement.height;
      if (contentInset) {
        state.current.insetTop = contentInset.top;
        state.current.insetBottom = contentInset.bottom;
      }
      options.onScroll?.(e);
    },
    onTouchStart: (e: GestureResponderEvent) => {
      const headerZone = options.headerZone ?? 0;
      if (e.nativeEvent.pageY >= headerZone && canScroll()) {
        controller?.blockTouch();
      }
      options.onTouchStart?.(e);
    },
    onScrollBeginDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      controller?.setDragging(id, true);
      options.onScrollBeginDrag?.(e);
    },
    onScrollEndDrag: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      controller?.setDragging(id, false);
      options.onScrollEndDrag?.(e);
    },
  };
}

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

export function ZoomSurface({ destination, children }: {
  destination: Destination;
  children: (close: () => void) => ReactNode;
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
  const scrollController = useMemo(() => createScrollController(), []);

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
    onStartShouldSetPanResponderCapture: (evt) => {
      if (evt.nativeEvent.touches.length <= 1) scrollController.resetTouch();
      return false;
    },
    onMoveShouldSetPanResponderCapture: (_, g) =>
      !closing.get()
      && !scrollController.isBlocked()
      && g.dy > 9
      && g.dy > Math.abs(g.dx) * 1.5,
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
  }), [close, closing, height, progress, scrollController]);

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
    <ZoomScrollContext.Provider value={scrollController}>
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
    </ZoomScrollContext.Provider>
  );
}

const styles = StyleSheet.create({
  mask: { position: 'absolute', overflow: 'hidden', borderCurve: 'continuous', backgroundColor: colors.bg },
});
