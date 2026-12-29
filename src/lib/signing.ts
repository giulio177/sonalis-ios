import { File, Paths } from 'expo-file-system';
import { Alert, AppState } from 'react-native';
import { create } from 'zustand';
import i18n from './i18n';
import { readKey, writeKey } from './keychain';

const SEVEN_DAYS_MS = 7 * 86400000;
const REMIND_THRESHOLD_DAYS = 3;
const REMIND_EVERY_MS = 24 * 3600 * 1000;
const KEYS = {
  refreshedUntil: 'signing_refreshed_until',
  remind: 'signing_remind',
  remindedAt: 'signing_reminded_at',
};

/**
 * When the app's signature expires according to the bundle's `embedded.mobileprovision`.
 * Sideloading tools (BariStore, SideStore, AltStore, Impactor) sign with a free Apple ID for 7 days and put the
 * provisioning profile in the bundle as `embedded.mobileprovision`: a signed CMS file whose payload is a plain XML
 * plist, so `ExpirationDate` can be read as text. Null in unsigned or simulator builds.
 *
 * Profile-only refreshes update the system profile store without touching the read-only `.app` bundle, so `useSigning`
 * also keeps a local refresh timestamp set manually in Settings or via `sonalis://refreshed`.
 */
export function signatureExpiry(): Date | null {
  try {
    const file = new File(Paths.bundle, 'embedded.mobileprovision');
    if (!file.exists) return null;
    const bytes = file.bytesSync();
    let text = '';
    // Latin-1 keeps every byte; the plist part is ASCII.
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const match = /<key>ExpirationDate<\/key>\s*<date>([^<]+)<\/date>/.exec(text);
    const date = match ? new Date(match[1]) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
  } catch {
    return null;
  }
}

/** Whole days left before `expiry` (0 on the last day, negative once expired). */
export function daysLeft(expiry: Date, now = new Date()) {
  return Math.floor((expiry.getTime() - now.getTime()) / 86400000);
}

/**
 * Effective expiry date: the newer of `embedded.mobileprovision` and a recorded profile-only refresh.
 * Returns null in unsigned / simulator builds so the Signature section stays hidden there.
 */
export function effectiveExpiry(bundleExpiry: Date | null, refreshedUntil: number | null): Date | null {
  if (!bundleExpiry) return null;
  if (refreshedUntil && refreshedUntil > bundleExpiry.getTime()) return new Date(refreshedUntil);
  return bundleExpiry;
}

type SigningState = {
  loaded: boolean;
  bundleExpiry: Date | null;
  refreshedUntil: number | null;
  remind: boolean;
  load: () => Promise<void>;
  setRemind: (on: boolean) => void;
  /** Records a profile-only refresh right now (+7 days from now). */
  markRefreshed: () => Promise<void>;
};

let loadPromise: Promise<void> | null = null;
let lastRemindedAt = 0;

export const useSigning = create<SigningState>((set) => ({
  loaded: false,
  bundleExpiry: signatureExpiry(),
  refreshedUntil: null,
  remind: true,

  load: () => {
    loadPromise ??= (async () => {
      const [untilRaw, remindRaw, remindedRaw] = await Promise.all([
        readKey(KEYS.refreshedUntil).catch(() => null),
        readKey(KEYS.remind).catch(() => null),
        readKey(KEYS.remindedAt).catch(() => null),
      ]);
      const until = untilRaw ? Number(untilRaw) : NaN;
      const reminded = remindedRaw ? Number(remindedRaw) : NaN;
      if (!Number.isNaN(reminded) && reminded > lastRemindedAt) lastRemindedAt = reminded;
      set({
        loaded: true,
        bundleExpiry: signatureExpiry(),
        refreshedUntil: !Number.isNaN(until) && until > 0 ? until : null,
        remind: remindRaw !== '0',
      });
    })();
    return loadPromise;
  },

  setRemind: (on) => {
    set({ remind: on });
    writeKey(KEYS.remind, on ? '1' : '0').catch(() => undefined);
  },

  markRefreshed: async () => {
    const until = Date.now() + SEVEN_DAYS_MS;
    lastRemindedAt = 0;
    set({ refreshedUntil: until });
    await Promise.all([
      writeKey(KEYS.refreshedUntil, String(until)).catch(() => undefined),
      writeKey(KEYS.remindedAt, '0').catch(() => undefined),
    ]);
  },
}));

/** Called at launch and on every return to the foreground; reminds once a day when fewer than 3 days remain. */
export async function onSigningActive() {
  if (__DEV__ || AppState.currentState !== 'active') return;
  await useSigning.getState().load();
  const { bundleExpiry, refreshedUntil, remind } = useSigning.getState();
  if (!remind) return;
  const expiry = effectiveExpiry(bundleExpiry, refreshedUntil);
  if (!expiry) return;
  const days = daysLeft(expiry);
  if (days >= REMIND_THRESHOLD_DAYS) return;
  const now = Date.now();
  if (now - lastRemindedAt < REMIND_EVERY_MS) return;
  lastRemindedAt = now;
  writeKey(KEYS.remindedAt, String(now)).catch(() => undefined);
  const message =
    days <= 0
      ? i18n.t('settings.signingAlertToday')
      : i18n.t('settings.signingAlertBody', { count: days });
  Alert.alert(i18n.t('settings.signingAlertTitle'), message, [
    { text: i18n.t('updates.later'), style: 'cancel' },
    { text: i18n.t('settings.signingRefreshedAction'), onPress: () => useSigning.getState().markRefreshed() },
  ]);
}
