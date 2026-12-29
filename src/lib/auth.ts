import * as Network from 'expo-network';
import { create } from 'zustand';
import { api, ApiError, bindSession, serverCandidates } from './api';
import { deleteKey, readKey, writeKey } from './keychain';
import { backfillCovers } from './offline';
import { usePlaylists } from './playlists';
import { usePreferences } from './preferences';
import { looksLocal, preferredReachable, type ServerAddress } from './servers';
import { useSetup } from './setup';
import type { User } from './types';

const KEYS = {
  server: 'server_url',
  addresses: 'server_addresses',
  autoSelect: 'server_auto_select',
  token: 'session_token',
  user: 'session_user',
};

type AuthState = {
  /**
   * `offline`: no session, the app shows the downloaded songs only. `locked`: the keychain cannot be read yet
   * (iPhone not unlocked since boot); `load` runs again when the app comes to the foreground.
   */
  status: 'loading' | 'locked' | 'signedOut' | 'signedIn' | 'offline';
  /** The address in use, one of `addresses` (picked by `pickServer`). */
  serverUrl: string;
  /** Every address of the server this iPhone knows (LAN, VPN, domain); home network ones are preferred. */
  addresses: ServerAddress[];
  /** When true, `pickServer` switches automatically (home network first, else outside). When false, `serverUrl` stays fixed. */
  autoSelect: boolean;
  token: string | null;
  user: User | null;
  /** The last request could not reach the server: server screens show the offline mode, downloads still play. */
  unreachable: boolean;
  load: () => Promise<void>;
  verify: (timeoutMs?: number) => Promise<void>;
  /** Opens the downloads without signing in. */
  openDownloadsOnly: () => void;
  /** Leaves the downloads-only mode for the sign-in screen. */
  leaveDownloadsOnly: () => void;
  login: (server: string, username: string, password: string) => Promise<void>;
  continueAsGuest: (server: string) => Promise<void>;
  /**
   * Adds another address of the same server (LAN, VPN, domain). The saved token must be valid there,
   * else `session_not_valid` (another server: sign in again) or `offline` (not reachable).
   */
  addAddress: (server: string) => Promise<void>;
  removeAddress: (url: string) => Promise<void>;
  /** Marks an address as home network (tried first) or outside. */
  setAddressLocal: (url: string, local: boolean) => Promise<void>;
  /** Enables or disables automatic server address switching. */
  setAutoSelect: (on: boolean) => Promise<void>;
  /** Switches to `url` manually and disables automatic switching until re-enabled. */
  selectAddress: (url: string) => Promise<void>;
  /**
   * Switches to the most preferred address that answers (home network first, so a stuck VPN is bypassed at home).
   * Resolves true when the address in use changed. Needs two addresses or more and `autoSelect` enabled.
   */
  pickServer: () => Promise<boolean>;
  logout: () => Promise<void>;
  /** The server rejected the token (expired or revoked). */
  expire: () => void;
};

type LoginResponse = { success: boolean; user: User; session_token?: string };

/** Saves the session in the keychain; a keychain failure keeps the session for this launch only. */
async function persist(server: string, token: string, user: User) {
  try {
    await writeKey(KEYS.server, server);
    await writeKey(KEYS.token, token);
    await writeKey(KEYS.user, JSON.stringify(user));
  } catch (error) {
    console.warn('[auth] could not save the session to the keychain', error);
  }
}

async function persistAddresses(addresses: ServerAddress[]) {
  await writeKey(KEYS.addresses, JSON.stringify(addresses)).catch(() => undefined);
}

function parseAddresses(json: string | null, serverUrl: string): ServerAddress[] {
  try {
    const list = json ? (JSON.parse(json) as ServerAddress[]) : [];
    if (Array.isArray(list) && list.some((a) => a.url === serverUrl)) return list.filter((a) => typeof a?.url === 'string');
  } catch {
    // Fall through to the single saved address.
  }
  return serverUrl ? [{ url: serverUrl, local: looksLocal(serverUrl) }] : [];
}

/** Address list after signing in at `serverUrl`: the known list when it is the same server, else just that address. */
function addressesAfterSignIn(current: ServerAddress[], serverUrl: string) {
  return current.some((a) => a.url === serverUrl) ? current : [{ url: serverUrl, local: looksLocal(serverUrl) }];
}

let picking: Promise<boolean> | null = null;
let lastPick = 0;

/** Runs `request` on the first address that answers; throws the first address's error when none does. */
async function firstReachable<T>(input: string, request: (serverUrl: string) => Promise<T>): Promise<{ serverUrl: string; result: T }> {
  let first: unknown = null;
  for (const serverUrl of serverCandidates(input)) {
    try {
      return { serverUrl, result: await request(serverUrl) };
    } catch (error) {
      first ??= error;
      if (!(error instanceof ApiError && error.offline)) break;
    }
  }
  throw first;
}

/** Restores this account's saved preferences (accent color) and refreshes them from the server. */
function loadPreferences(user: User | null) {
  if (!user || user.is_guest) return;
  if (usePreferences.getState().userId !== (user.id ?? user.name)) usePreferences.getState().restore(user.id ?? user.name);
  usePreferences.getState().sync();
}

export const useAuth = create<AuthState>((set, get) => ({
  status: 'loading',
  serverUrl: '',
  addresses: [],
  autoSelect: true,
  token: null,
  user: null,
  unreachable: false,

  load: async () => {
    let serverUrl: string | null, token: string | null, userJson: string | null, addressesJson: string | null, autoRaw: string | null;
    try {
      [serverUrl, token, userJson, addressesJson, autoRaw] = await Promise.all([
        readKey(KEYS.server),
        readKey(KEYS.token),
        readKey(KEYS.user),
        readKey(KEYS.addresses),
        readKey(KEYS.autoSelect),
      ]);
    } catch (error) {
      // A refused read is not a missing session: never show the sign-in screen for it.
      console.warn('[auth] keychain not readable yet', error);
      set({ status: 'locked' });
      return;
    }
    const addresses = parseAddresses(addressesJson, serverUrl ?? '');
    const autoSelect = autoRaw !== '0';
    if (!serverUrl || !token) {
      set({ status: 'signedOut', serverUrl: serverUrl ?? '', addresses, autoSelect });
      return;
    }
    let user: User | null = null;
    try {
      user = userJson ? JSON.parse(userJson) : null;
    } catch {
      user = null;
    }
    // Open the app at once with the saved session (downloads work without the server),
    // then confirm it in the background.
    set({ status: 'signedIn', serverUrl, token, user, addresses, autoSelect });
    // Sessions saved by older builds are readable only while unlocked: save them again with the new accessibility.
    writeKey(KEYS.server, serverUrl).catch(() => undefined);
    writeKey(KEYS.token, token).catch(() => undefined);
    if (userJson) writeKey(KEYS.user, userJson).catch(() => undefined);
    if (user && !user.is_guest) usePreferences.getState().restore(user.id ?? user.name);
    get().verify();
  },

  verify: async (timeoutMs = 6000) => {
    // Foreground, launch: the network may have changed (home Wi-Fi, cellular, VPN).
    await get().pickServer();
    try {
      const session = await api<{ authenticated: boolean; user: User | null }>('/api/auth/session', { timeoutMs });
      if (!session.authenticated || !session.user) {
        get().expire();
        return;
      }
      set({ user: session.user, unreachable: false });
      await writeKey(KEYS.user, JSON.stringify(session.user)).catch(() => undefined);
      if (!session.user.is_guest) {
        loadPreferences(session.user);
        backfillCovers();
        usePlaylists.getState().refresh();
      }
    } catch (error) {
      if (error instanceof ApiError && error.offline) set({ unreachable: true });
    }
  },

  openDownloadsOnly: () => set({ status: 'offline', unreachable: false }),

  leaveDownloadsOnly: () => set({ status: 'signedOut' }),

  login: async (server, username, password) => {
    const { serverUrl, result: res } = await firstReachable(server, (url) =>
      api<LoginResponse>('/api/auth/login', {
        method: 'POST',
        server: url,
        token: null,
        body: { username: username.trim(), password },
      }),
    );
    if (!res.session_token) throw new ApiError(500, 'server_too_old');
    const addresses = addressesAfterSignIn(get().addresses, serverUrl);
    await persist(serverUrl, res.session_token, res.user);
    await persistAddresses(addresses);
    set({ status: 'signedIn', serverUrl, addresses, token: res.session_token, user: res.user, unreachable: false });
    loadPreferences(res.user);
    useSetup.getState().maybePromptAfterSignIn().catch(() => undefined);
  },

  continueAsGuest: async (server) => {
    const { serverUrl, result: res } = await firstReachable(server, (url) =>
      api<LoginResponse>('/api/auth/guest', { method: 'POST', server: url, token: null }),
    );
    if (!res.session_token) throw new ApiError(500, 'server_too_old');
    const addresses = addressesAfterSignIn(get().addresses, serverUrl);
    await persist(serverUrl, res.session_token, res.user);
    await persistAddresses(addresses);
    set({ status: 'signedIn', serverUrl, addresses, token: res.session_token, user: res.user, unreachable: false });
    useSetup.getState().maybePromptAfterSignIn().catch(() => undefined);
  },

  addAddress: async (server) => {
    const { token } = get();
    const { serverUrl: url, result: session } = await firstReachable(server, (candidate) =>
      api<{ authenticated: boolean; user: User | null }>('/api/auth/session', { server: candidate, token, timeoutMs: 8000 }),
    );
    if (!session.authenticated || !session.user || !token) throw new ApiError(401, 'session_not_valid');
    const { addresses } = get();
    if (!addresses.some((a) => a.url === url)) {
      const next = [...addresses, { url, local: looksLocal(url) }];
      set({ addresses: next });
      await persistAddresses(next);
    }
    lastPick = 0;
    await get().pickServer();
  },

  removeAddress: async (url) => {
    const next = get().addresses.filter((a) => a.url !== url);
    if (!next.length) return;
    set({ addresses: next });
    await persistAddresses(next);
    if (get().serverUrl !== url) return;
    // The address in use is gone: move to the best remaining one (the first when none answers now).
    set({ serverUrl: next[0].url });
    await writeKey(KEYS.server, next[0].url).catch(() => undefined);
    lastPick = 0;
    await get().pickServer();
  },

  setAddressLocal: async (url, local) => {
    const next = get().addresses.map((a) => (a.url === url ? { ...a, local } : a));
    set({ addresses: next });
    await persistAddresses(next);
    lastPick = 0;
    await get().pickServer();
  },

  setAutoSelect: async (on) => {
    set({ autoSelect: on });
    await writeKey(KEYS.autoSelect, on ? '1' : '0').catch(() => undefined);
    if (on) {
      lastPick = 0;
      await get().pickServer();
    }
  },

  selectAddress: async (url) => {
    if (!get().addresses.some((a) => a.url === url)) return;
    set({ serverUrl: url, autoSelect: false });
    await Promise.all([
      writeKey(KEYS.server, url).catch(() => undefined),
      writeKey(KEYS.autoSelect, '0').catch(() => undefined),
    ]);
    await get().verify(4000);
  },

  pickServer: () => {
    const { addresses, token, status, autoSelect } = get();
    if (!autoSelect || addresses.length < 2 || !token || status !== 'signedIn') return Promise.resolve(false);
    picking ??= (async () => {
      lastPick = Date.now();
      try {
        const best = await preferredReachable(addresses, token);
        if (!best || best === get().serverUrl || get().token !== token) return false;
        set({ serverUrl: best, unreachable: false });
        await writeKey(KEYS.server, best).catch(() => undefined);
        return true;
      } finally {
        picking = null;
      }
    })();
    return picking;
  },

  logout: async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', timeoutMs: 5000 });
    } catch {
      // Sign out locally even when the server is unreachable.
    }
    get().expire();
  },

  expire: () => {
    deleteKey(KEYS.token).catch(() => undefined);
    deleteKey(KEYS.user).catch(() => undefined);
    usePreferences.getState().clear();
    set({ status: 'signedOut', token: null, user: null, unreachable: false });
  },
}));

bindSession(
  () => useAuth.getState(),
  () => useAuth.getState().expire(),
  (reachable) => {
    const { unreachable, user } = useAuth.getState();
    // The address in use does not answer (VPN stuck, left home): try the others, at most every 10 s.
    if (!reachable && Date.now() - lastPick > 10_000) useAuth.getState().pickServer();
    if (unreachable !== reachable) return;
    useAuth.setState({ unreachable: !reachable });
    // Back online: send the preferences changed meanwhile.
    if (reachable && user && !user.is_guest) usePreferences.getState().sync();
  },
);

// Wi-Fi joined or left, VPN connected: another address may be the right one now.
Network.addNetworkStateListener(() => {
  lastPick = 0;
  useAuth.getState().pickServer();
});
