import Constants from 'expo-constants';
import { File } from 'expo-file-system';
import { Alert, AppState, Linking } from 'react-native';
import { create } from 'zustand';
import i18n from './i18n';
import { readKey, writeKey } from './keychain';
import { supportDir } from './offline';

/**
 * App updates through BariStore, SideStore, or AltStore. The app reads the AltStore source of the latest GitHub
 * release (or the `nightly` pre-release when Nightly updates are enabled) and, when a newer build is available,
 * offers it once a day. Updating opens the chosen store's install URL so it installs over this app (same bundle ID),
 * keeping the session and downloads.
 *
 * BariStore and SideStore need a loopback VPN (such as Clash Mi or LocalDevVPN), and iOS runs one VPN at a time.
 * With "Use shortcuts" on, the app runs the user's shortcut `Sonalis Update` (input: the install link; it switches
 * VPN and opens the link), and when the app is opened again it runs `Sonalis VPN` (connects the usual VPN, such as
 * Tailscale) and comes back.
 */
const STABLE_SOURCE_URL = 'https://github.com/giulio177/sonalis-ios/releases/latest/download/altstore-source.json';
const NIGHTLY_SOURCE_URL = 'https://github.com/giulio177/sonalis-ios/releases/download/nightly/altstore-source-nightly.json';
export const UPDATE_SHORTCUT = 'Sonalis Update';
export const VPN_SHORTCUT = 'Sonalis VPN';
const SHORTCUTS_KEY = 'update_shortcuts';
const STORE_KEY = 'update_store';
const NIGHTLY_KEY = 'update_nightly';
/** The update in progress, so the next launch or foreground restores the VPN. */
const pendingFile = new File(supportDir, 'update.json');
/** Time for the store to take over before a return to the app counts as "update done or abandoned". */
const RESTORE_AFTER_MS = 15000;
const CHECK_EVERY_MS = 6 * 3600 * 1000;
const ASK_EVERY_MS = 24 * 3600 * 1000;

export type InstallStore = 'baristore-mini' | 'baristore' | 'sidestore' | 'altstore';

export const INSTALL_STORES: {
  id: InstallStore;
  label: string;
  probe: string;
  installUrl: (ipaUrl: string) => string;
}[] = [
  {
    id: 'baristore-mini',
    label: 'BariStore (a-Shell mini)',
    probe: 'ashellmini://',
    installUrl: (url) => `ashellmini://baristore%20open%20ipa%20${encodeURIComponent(url)}`,
  },
  {
    id: 'baristore',
    label: 'BariStore (a-Shell)',
    probe: 'ashellplus://',
    installUrl: (url) => `ashellplus://baristore%20open%20ipa%20${encodeURIComponent(url)}`,
  },
  {
    id: 'sidestore',
    label: 'SideStore',
    probe: 'sidestore://',
    installUrl: (url) => `sidestore://install?url=${encodeURIComponent(url)}`,
  },
  {
    id: 'altstore',
    label: 'AltStore',
    probe: 'altstore://',
    installUrl: (url) => `altstore://install?url=${encodeURIComponent(url)}`,
  },
];

export function storeInfo(id: InstallStore) {
  return INSTALL_STORES.find((s) => s.id === id) ?? INSTALL_STORES[0];
}

function isInstallStore(value: string | null): value is InstallStore {
  return INSTALL_STORES.some((s) => s.id === value);
}

/** Checks `LSApplicationQueriesSchemes` via `Linking.canOpenURL` and returns the first installed store, or null. */
export async function detectInstalledStore(): Promise<InstallStore | null> {
  for (const store of INSTALL_STORES) {
    try {
      if (await Linking.canOpenURL(store.probe)) return store.id;
    } catch {
      // Scheme not allowed or unavailable in this build.
    }
  }
  return null;
}

export type Latest = { version: string; build: number; url: string; nightly: boolean };

/** Display label for an available update (`0.1.16` for stable, `nightly #84` for nightly). */
export function updateLabel(update: Latest) {
  return update.nightly ? `nightly #${update.build}` : update.version;
}

type UpdateState = {
  current: string;
  currentBuild: number;
  latest: Latest | null;
  checking: boolean;
  checkedAt: number;
  /** Follow `main` pre-release builds instead of stable tags only. */
  nightly: boolean;
  setNightly: (on: boolean) => void;
  /** Sideloading store opened when installing an update. */
  store: InstallStore;
  setStore: (store: InstallStore) => void;
  /** Probes installed stores and updates `store` when one is found. */
  detectStore: () => Promise<InstallStore | null>;
  /** Run the user's shortcuts around the update to switch VPN. */
  useShortcuts: boolean;
  setUseShortcuts: (on: boolean) => void;
};

export const useUpdates = create<UpdateState>((set) => ({
  current: Constants.expoConfig?.version ?? '0.0.0',
  currentBuild: parseInt(Constants.expoConfig?.ios?.buildNumber ?? '0', 10) || 0,
  latest: null,
  checking: false,
  checkedAt: 0,
  nightly: false,
  setNightly: (on) => {
    set({ nightly: on, latest: null, checkedAt: 0 });
    writeKey(NIGHTLY_KEY, on ? '1' : '0').catch(() => undefined);
    checkForUpdate(true).catch(() => undefined);
  },
  store: 'baristore-mini',
  setStore: (store) => {
    set({ store });
    writeKey(STORE_KEY, store).catch(() => undefined);
  },
  detectStore: async () => {
    const found = await detectInstalledStore();
    if (found) {
      set({ store: found });
      writeKey(STORE_KEY, found).catch(() => undefined);
    }
    return found;
  },
  useShortcuts: false,
  setUseShortcuts: (on) => {
    set({ useShortcuts: on });
    writeKey(SHORTCUTS_KEY, on ? '1' : '0').catch(() => undefined);
  },
}));

/** -1, 0, or 1, comparing `X.Y.Z` versions numerically. */
export function compareVersions(a: string, b: string) {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** The newer release (or nightly build when Nightly is on), or null when this build is current. */
export function availableUpdate() {
  const { latest, current, currentBuild } = useUpdates.getState();
  if (!latest) return null;
  if (latest.nightly) return latest.build > currentBuild ? latest : null;
  return compareVersions(latest.version, current) > 0 ? latest : null;
}

/** Reads the release or nightly AltStore source; `force` skips the 6 hour pause. */
export async function checkForUpdate(force = false) {
  const state = useUpdates.getState();
  if (state.checking || (!force && Date.now() - state.checkedAt < CHECK_EVERY_MS)) return availableUpdate();
  const nightly = state.nightly;
  const sourceUrl = nightly ? NIGHTLY_SOURCE_URL : STABLE_SOURCE_URL;
  useUpdates.setState({ checking: true });
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const response = await fetch(sourceUrl, { signal: controller.signal, headers: { Accept: 'application/json' } }).finally(() =>
      clearTimeout(timer),
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const source = await response.json();
    const latest = source?.apps?.[0]?.versions?.[0];
    if (typeof latest?.version === 'string' && typeof latest?.downloadURL === 'string') {
      const build = parseInt(String(latest.buildVersion ?? '0'), 10) || 0;
      // Ignore the result if the user switched channels while the request was in flight.
      if (useUpdates.getState().nightly === nightly) {
        useUpdates.setState({ latest: { version: latest.version, build, url: latest.downloadURL, nightly } });
      }
    }
    useUpdates.setState({ checkedAt: Date.now() });
  } catch (error) {
    console.warn('[updates] could not read the release source', error);
  } finally {
    useUpdates.setState({ checking: false });
  }
  return availableUpdate();
}

const shortcutUrl = (name: string, params: Record<string, string>) =>
  `shortcuts://x-callback-url/run-shortcut?${Object.entries({ name, ...params })
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')}`;

/** Installs `update` through the selected store, switching VPN through the shortcuts when they are on. */
export async function startUpdate(update: Latest) {
  const { store, useShortcuts, current } = useUpdates.getState();
  const info = storeInfo(store);
  const install = info.installUrl(update.url);
  if (!useShortcuts) {
    Alert.alert(i18n.t('updates.title'), i18n.t('updates.vpnHint', { store: info.label }), [
      { text: i18n.t('common.cancel'), style: 'cancel' },
      {
        text: i18n.t('updates.openStore', { store: info.label }),
        onPress: () => Linking.openURL(install).catch(() => Alert.alert(i18n.t('updates.noStore', { store: info.label }))),
      },
    ]);
    return;
  }
  try {
    if (!supportDir.exists) supportDir.create({ intermediates: true });
    pendingFile.writeSync(JSON.stringify({ from: current, at: Date.now() }));
  } catch (error) {
    console.warn('[updates] could not save the pending update', error);
  }
  // No x-success: the shortcut ends by opening the store, which must stay in front while it installs.
  await Linking.openURL(shortcutUrl(UPDATE_SHORTCUT, { input: 'text', text: install })).catch(() =>
    Alert.alert(i18n.t('updates.noShortcuts')),
  );
}

/** After an update (or one abandoned in the store): runs the VPN shortcut once and comes back to the app. */
function restoreVpn() {
  let pending: { at?: number } | null = null;
  try {
    if (pendingFile.exists) pending = JSON.parse(pendingFile.textSync());
  } catch {
    pending = {};
  }
  if (!pending || Date.now() - (pending.at ?? 0) < RESTORE_AFTER_MS) return;
  try {
    pendingFile.delete();
  } catch {
    return;
  }
  Linking.openURL(shortcutUrl(VPN_SHORTCUT, { 'x-success': 'sonalis://', 'x-error': 'sonalis://' })).catch(() => undefined);
}

let askedAt = 0;

/** Offers a newer version, at most once a day per launch session. */
async function offerUpdate() {
  if (__DEV__ || Date.now() - askedAt < ASK_EVERY_MS) return;
  const update = await checkForUpdate();
  if (!update) return;
  askedAt = Date.now();
  Alert.alert(i18n.t('updates.title'), i18n.t('updates.available', { version: updateLabel(update) }), [
    { text: i18n.t('updates.later'), style: 'cancel' },
    { text: i18n.t('updates.update'), onPress: () => startUpdate(update) },
  ]);
}

/** Called at launch and on every return to the foreground. */
export async function onAppActive() {
  // Shortcuts and automations start the app in the background: never prompt or switch apps then.
  if (AppState.currentState !== 'active') return;
  const [shortcutsValue, storeValue, nightlyValue] = await Promise.all([
    readKey(SHORTCUTS_KEY).catch(() => null),
    readKey(STORE_KEY).catch(() => null),
    readKey(NIGHTLY_KEY).catch(() => null),
  ]);
  if (shortcutsValue !== null) useUpdates.setState({ useShortcuts: shortcutsValue === '1' });
  if (nightlyValue !== null) useUpdates.setState({ nightly: nightlyValue === '1' });
  if (isInstallStore(storeValue)) {
    useUpdates.setState({ store: storeValue });
  } else {
    const detected = await detectInstalledStore();
    if (detected) useUpdates.getState().setStore(detected);
  }
  restoreVpn();
  offerUpdate().catch(() => undefined);
}
