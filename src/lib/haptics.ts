import * as Haptics from 'expo-haptics';

/** Light tap for player controls (play, pause, skip, shuffle, repeat), like Apple Music. */
export function tap() {
  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

/** Tick for a choice that moves through items (swiping to another song). */
export function tick() {
  Haptics.selectionAsync().catch(() => undefined);
}

/** Something was saved (added to a playlist, queued). */
export function success() {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
}
