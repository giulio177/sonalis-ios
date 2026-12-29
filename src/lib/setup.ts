import { create } from 'zustand';
import { readKey, writeKey } from './keychain';

const SETUP_KEY = 'setup_completed';

/** Public iCloud links for the recommended iOS Shortcuts (1-tap import in the Shortcuts app). */
export const ICLOUD_SHORTCUTS = [
  {
    id: 'update',
    name: 'Sonalis Update',
    subtitleKey: 'setup.shortcutUpdateSub',
    url: 'https://www.icloud.com/shortcuts/9c6c6659b735427fbb370ff47047adb3',
  },
  {
    id: 'vpn',
    name: 'Sonalis VPN',
    subtitleKey: 'setup.shortcutVpnSub',
    url: 'https://www.icloud.com/shortcuts/f5941d6fd24e4036be2522aa0ea898a9',
  },
  {
    id: 'refresh',
    name: 'Refresh my apps',
    subtitleKey: 'setup.shortcutRefreshSub',
    url: 'https://www.icloud.com/shortcuts/6889a9b7e82b4d4287a5c1e0f4853c20',
  },
] as const;

type SetupState = {
  /** True only after a fresh sign-in on an iPhone that has never completed setup (never after an app update). */
  pending: boolean;
  /** Called after a fresh login / guest sign-in: arms auto-open if setup was never completed on this iPhone. */
  maybePromptAfterSignIn: () => Promise<void>;
  markCompleted: () => void;
};

export const useSetup = create<SetupState>((set) => ({
  pending: false,

  maybePromptAfterSignIn: async () => {
    const value = await readKey(SETUP_KEY).catch(() => null);
    if (value !== '1') set({ pending: true });
  },

  markCompleted: () => {
    set({ pending: false });
    writeKey(SETUP_KEY, '1').catch(() => undefined);
  },
}));
