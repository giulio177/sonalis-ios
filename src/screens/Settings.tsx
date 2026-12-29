import Constants from 'expo-constants';
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Cover } from '@/components/Cover';
import { Menu, type MenuItem } from '@/components/Menu';
import { Symbol } from '@/components/Symbol';
import { toast } from '@/components/Toast';
import { AccentButton, Glass } from '@/components/ui';
import { useZoomScroll } from '@/components/ZoomSurface';
import { api, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useLoudness } from '@/lib/loudness';
import { formatBytes } from '@/lib/format';
import { savedLanguage, setLanguage, type LanguageChoice } from '@/lib/language';
import { useOffline } from '@/lib/offline';
import { usePlayer } from '@/lib/player';
import { usePreferences, type PreferenceChange } from '@/lib/preferences';
import { daysLeft, effectiveExpiry, useSigning } from '@/lib/signing';
import { ACCENT_PRESETS, colors, resolveAccent, useAccent } from '@/lib/theme';
import { availableUpdate, checkForUpdate, INSTALL_STORES, startUpdate, storeInfo, UPDATE_SHORTCUT, updateLabel, useUpdates, VPN_SHORTCUT } from '@/lib/updates';
import { useApi } from '@/lib/useApi';

type ServerSettings = {
  music_dir: string;
  dir_exists: boolean;
  jellyfin_url: string;
  jellyfin_api_key: string;
  jellyfin_user_id: string;
  language: string;
  lyrics_edit_users?: boolean;
  jellyfin_music_paths?: string[];
  cbr_convert?: boolean;
  cbr_status?: CbrStatus;
};

/** Background conversion of variable bitrate MP3 files to constant bitrate (server `services/cbr_service.py`). */
type CbrStatus = { enabled: boolean; running: boolean; pending: number; converted: number; failed: number };

/** Every setting explained (why it exists, what it does), in the server repository. */
const SETTINGS_GUIDE_URL = 'https://github.com/giulio177/sonalis/blob/main/docs/SETTINGS.md';
/** Support link from `.github/FUNDING.yml` in the server repository. */
const BUY_ME_A_COFFEE_URL = 'https://buymeacoffee.com/giulio17';

export type SettingsPageId = 'device' | 'preferences' | 'server' | 'library';

/** Pages under the Settings home, in order, with who sees them. */
/** Like the iOS Settings app: a filled glyph on its own system color per page. */
export const SETTINGS_PAGES: {
  id: SettingsPageId;
  title: string;
  icon: React.ComponentProps<typeof Symbol>['name'];
  fallback: React.ComponentProps<typeof Symbol>['fallback'];
  color: string;
  admin?: boolean;
}[] = [
  { id: 'device', title: 'settings.pageDevice', icon: 'iphone', fallback: 'phone-portrait', color: '#8E8E93' },
  { id: 'preferences', title: 'settings.pagePreferences', icon: 'paintpalette.fill', fallback: 'color-palette', color: '#0A84FF' },
  { id: 'server', title: 'settings.pageServer', icon: 'externaldrive.fill', fallback: 'server', color: '#30D158', admin: true },
  { id: 'library', title: 'settings.pageLibrary', icon: 'music.note', fallback: 'musical-notes', color: '#FF375F', admin: true },
];

/**
 * Settings home: the account, one row per page (This iPhone, Preferences, and for administrators Server and
 * Library), help, and sign out. Server-side settings are the same as in the web app (shared endpoints); only
 * This iPhone (server addresses, playback, downloads, updates, signature) belongs to the iPhone.
 */
export function SettingsHome() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const scrollProps = useZoomScroll({
    headerZone: insets.top + 44,
    insetTop: insets.top + 96,
    insetBottom: insets.bottom,
  });
  const user = useAuth((s) => s.user);
  const unreachable = useAuth((s) => s.unreachable);
  const signedIn = !!user && !user.is_guest;
  const role = user?.is_guest ? t('settings.guest') : user?.is_admin ? t('settings.admin') : t('settings.user');
  const pages = SETTINGS_PAGES.filter((page) => !page.admin || (user?.is_admin && !unreachable));

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.scroll}
      {...scrollProps}
    >
      {unreachable ? <Text style={styles.banner}>{t('settings.offlineBanner')}</Text> : null}

      <Glass liquid style={styles.profile}>
        <Cover path={signedIn && user?.id ? `/api/jellyfin/user-image/${user.id}` : null} size={56} round />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={styles.profileName} numberOfLines={1}>
            {user?.name ?? ''}
          </Text>
          <Text style={styles.profileRole}>{role}</Text>
        </View>
      </Glass>

      <Glass liquid style={[styles.card, { marginTop: 22 }]}>
        {pages.map((page, i) => (
          <Pressable
            key={page.id}
            onPress={() => router.push(`/settings/${page.id}`)}
            style={({ pressed }) => [styles.row, (i < pages.length - 1 || (signedIn && !unreachable)) && styles.rowBorder, pressed && styles.pressed]}
          >
            <View style={[styles.navIcon, { backgroundColor: page.color }]}>
              <Symbol name={page.icon} fallback={page.fallback} size={17} color="#fff" />
            </View>
            <Text style={[styles.rowLabel, styles.rowLabelFill]}>{t(page.title)}</Text>
            <Symbol name="chevron.right" fallback="chevron-forward" size={13} color={colors.textTertiary} />
          </Pressable>
        ))}
        {signedIn && !unreachable ? (
          <Pressable
            onPress={() => {
              router.back();
              setTimeout(() => router.push('/stats'), 250);
            }}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <View style={[styles.navIcon, { backgroundColor: '#5E5CE6' }]}>
              <Symbol name="chart.bar.fill" fallback="stats-chart" size={17} color="#fff" />
            </View>
            <Text style={[styles.rowLabel, styles.rowLabelFill]}>{t('stats.title')}</Text>
            <Symbol name="chevron.right" fallback="chevron-forward" size={13} color={colors.textTertiary} />
          </Pressable>
        ) : null}
      </Glass>

      <Section title={t('settings.help')}>
        <Row label={t('settings.guide')} onPress={() => Linking.openURL(SETTINGS_GUIDE_URL).catch(() => undefined)} last />
      </Section>

      <Section title={t('diagnostics.section')}>
        <Row label={t('diagnostics.title')} onPress={() => router.push('/settings/diagnostics')} last />
      </Section>
      <Section title={t('settings.support')}>
        <Pressable
          onPress={() => Linking.openURL(BUY_ME_A_COFFEE_URL).catch(() => undefined)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <View style={[styles.navIcon, { backgroundColor: '#FFDD00' }]}>
            <Symbol name="cup.and.saucer.fill" fallback="cafe" size={16} color="#111111" />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.supportTitle} numberOfLines={1}>
              {t('settings.buyMeACoffee')}
            </Text>
            <Text style={styles.supportSub} numberOfLines={1}>
              {t('settings.buyMeACoffeeSub')}
            </Text>
          </View>
          <Symbol name="chevron.right" fallback="chevron-forward" size={13} color={colors.textTertiary} />
        </Pressable>
      </Section>

      <AccentButton
        label={t('settings.signOut')}
        icon="log-out-outline"
        variant="glass"
        onPress={() => {
          usePlayer.getState().stop();
          useAuth.getState().logout();
        }}
        style={{ marginTop: 24 }}
      />
      <BuildInfo />
    </ScrollView>
  );
}

/** One settings page (pushed from the home, with the native back button). */
export function SettingsPage({ page }: { page: SettingsPageId }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const scrollProps = useZoomScroll({
    headerZone: insets.top + 44,
    insetTop: insets.top + 44,
    insetBottom: insets.bottom,
  });
  const isAdmin = useAuth((s) => !!s.user?.is_admin);
  const unreachable = useAuth((s) => s.unreachable);
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.pageScroll}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      {...scrollProps}
    >
        {unreachable && (page === 'server' || page === 'library') ? <Text style={styles.banner}>{t('settings.offlineBanner')}</Text> : null}
        {page === 'device' ? (
          <>
            <ServerSection />
            <PlaybackSection />
            <DownloadsSection />
            <UpdatesSection />
            <SigningSection />
          </>
        ) : page === 'preferences' ? (
          <PreferencesSection />
        ) : page === 'server' && isAdmin && !unreachable ? (
          <ServerAdmin />
        ) : page === 'library' && isAdmin && !unreachable ? (
          <LibraryAdmin />
        ) : null}
    </ScrollView>
  );
}

/** Version, build number, commit, and variant of this build (set by the release workflow). */
function BuildInfo() {
  const { t } = useTranslation();
  const config = Constants.expoConfig;
  const extra = (config?.extra ?? {}) as { commit?: string | null; variant?: string | null };
  const parts = [
    `${t('settings.version')} ${config?.version ?? '?'}`,
    config?.ios?.buildNumber ? t('settings.build', { number: config.ios.buildNumber }) : null,
    extra.commit ?? null,
    extra.variant === 'development' ? t('settings.developmentBuild') : null,
  ].filter(Boolean);
  return <Text style={styles.version}>{parts.join(' · ')}</Text>;
}

/* ---------- Building blocks ---------- */

function Section({ title, footer, children }: { title: string; footer?: string; children: React.ReactNode }) {
  return (
    <View>
      <Text style={styles.group}>{title}</Text>
      <Glass liquid style={styles.card}>
        {children}
      </Glass>
      {footer ? <Text style={styles.footer}>{footer}</Text> : null}
    </View>
  );
}

function Row({
  label,
  value,
  onPress,
  last,
  danger,
  children,
}: {
  label: string;
  value?: string;
  onPress?: () => void;
  last?: boolean;
  danger?: boolean;
  children?: React.ReactNode;
}) {
  const body = (
    <>
      <Text style={[styles.rowLabel, value === undefined && styles.rowLabelFill, danger && { color: colors.danger }]} numberOfLines={value === undefined ? 2 : 1}>
        {label}
      </Text>
      {value !== undefined ? (
        <Text style={styles.rowValue} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
      {children}
      {onPress ? <Symbol name="chevron.right" fallback="chevron-forward" size={13} color={colors.textTertiary} /> : null}
    </>
  );
  return onPress ? (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, !last && styles.rowBorder, pressed && styles.pressed]}>
      {body}
    </Pressable>
  ) : (
    <View style={[styles.row, !last && styles.rowBorder]}>{body}</View>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  secure,
  last,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  secure?: boolean;
  last?: boolean;
}) {
  return (
    <View style={[styles.field, !last && styles.rowBorder]}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.textTertiary}
        secureTextEntry={secure}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={styles.fieldInput}
      />
    </View>
  );
}

function errorText(e: unknown, t: TFunction) {
  if (e instanceof ApiError) {
    if (e.offline) return t('login.errorUnreachable');
    return t(`settings.errors.${e.detail}`, { defaultValue: e.detail });
  }
  return t('common.unknownError');
}

/* ---------- Server address (this iPhone) ---------- */

function ServerSection() {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const serverUrl = useAuth((s) => s.serverUrl);
  const addresses = useAuth((s) => s.addresses);
  const autoSelect = useAuth((s) => s.autoSelect);
  const unreachable = useAuth((s) => s.unreachable);
  const [busy, setBusy] = useState(false);

  const run = async (task: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  };

  const add = () =>
    Alert.prompt(
      t('settings.serverAdd'),
      t('settings.serverAddBody'),
      (input) => {
        if (!input?.trim()) return;
        run(async () => {
          try {
            await useAuth.getState().addAddress(input);
            toast(t('settings.serverAdded'));
          } catch (e) {
            if (e instanceof ApiError && e.status === 401) {
              Alert.alert(t('settings.serverOther'), t('settings.serverOtherBody'), [
                { text: t('common.cancel'), style: 'cancel' },
                {
                  text: t('settings.signInThere'),
                  onPress: () => {
                    usePlayer.getState().stop();
                    useAuth.setState({ serverUrl: input.trim() });
                    useAuth.getState().expire();
                  },
                },
              ]);
            } else {
              Alert.alert(t('settings.serverAdd'), errorText(e, t));
            }
          }
        });
      },
      'plain-text',
      '',
      'url',
    );

  const menuFor = (url: string, local: boolean): MenuItem[] => [
    ...(url !== serverUrl || autoSelect
      ? [
          {
            id: 'use',
            title: t('settings.serverUseThis'),
            systemImage: 'checkmark.circle',
            run: () => run(() => useAuth.getState().selectAddress(url)),
          },
        ]
      : []),
    {
      id: 'kind',
      title: local ? t('settings.serverMarkOutside') : t('settings.serverMarkHome'),
      systemImage: local ? 'globe' : 'house',
      run: () => run(() => useAuth.getState().setAddressLocal(url, !local)),
    },
    ...(addresses.length > 1
      ? [
          {
            id: 'remove',
            title: t('settings.serverRemove'),
            systemImage: 'trash',
            destructive: true,
            group: 1,
            run: () => run(() => useAuth.getState().removeAddress(url)),
          },
        ]
      : []),
  ];

  return (
    <Section title={t('settings.server')} footer={t(autoSelect ? 'settings.serverFooter' : 'settings.serverManualFooter')}>
      {addresses.length > 1 ? (
        <Row label={t('settings.serverAuto')}>
          <Switch value={autoSelect} trackColor={{ true: accent }} onValueChange={(on) => run(() => useAuth.getState().setAutoSelect(on))} />
        </Row>
      ) : null}
      {addresses.map((address) => (
        <Menu key={address.url} items={menuFor(address.url, address.local)} cancelLabel={t('common.cancel')} accessibilityLabel={address.url}>
          <Row label={address.url} value={address.local ? t('settings.serverHome') : t('settings.serverOutside')}>
            {address.url === serverUrl ? <Symbol name="checkmark" fallback="checkmark" size={14} color={accent} /> : null}
          </Row>
        </Menu>
      ))}
      <Row label={t('settings.serverAdd')} onPress={busy ? undefined : add}>
        {busy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
      </Row>
      <Row label={t('settings.status')} value={unreachable ? t('settings.statusOffline') : t('settings.statusOnline')} last />
    </Section>
  );
}

/* ---------- Personal preferences (shared with the web app) ---------- */

const LANGUAGES: { id: LanguageChoice; label: string }[] = [
  { id: 'system', label: '' },
  { id: 'en', label: 'English' },
  { id: 'it', label: 'Italiano' },
];

function PreferencesSection() {
  const { t } = useTranslation();
  const user = useAuth((s) => s.user);
  const unreachable = useAuth((s) => s.unreachable);
  const signedIn = !!user && !user.is_guest;
  const prefs = usePreferences((s) => s.prefs);
  const waiting = usePreferences((s) => Object.keys(s.pending).length > 0);
  const [language, setChoice] = useState<LanguageChoice>('system');
  const { accent: accentColor } = useAccent();

  useEffect(() => {
    savedLanguage().then(setChoice);
    if (signedIn) usePreferences.getState().sync();
  }, [signedIn]);

  const save = (change: PreferenceChange) => usePreferences.getState().change(change);

  const chooseLanguage = async (choice: LanguageChoice) => {
    setChoice(choice);
    await setLanguage(choice);
    // The web app keeps one language for the server; follow an explicit choice there too.
    if (choice !== 'system' && !unreachable) api('/api/settings', { method: 'POST', body: { language: choice } }).catch(() => undefined);
  };

  const currentAccent = prefs?.accent_color || prefs?.default_accent_color || 'pink';
  const seconds = prefs?.crossfade_seconds ?? 0;

  const languageItems: MenuItem[] = LANGUAGES.map((lang) => ({
    id: lang.id,
    title: lang.id === 'system' ? t('settings.languageSystem') : lang.label,
    systemImage: lang.id === language ? 'checkmark' : undefined,
    run: () => chooseLanguage(lang.id),
  }));

  return (
    <Section title={t('settings.preferences')} footer={signedIn ? t(waiting ? 'settings.preferencesPending' : 'settings.preferencesFooter') : undefined}>
      <Menu items={languageItems} cancelLabel={t('common.cancel')} title={t('settings.language')}>
        <View pointerEvents="none">
          <Row
            label={t('settings.language')}
            value={language === 'system' ? t('settings.languageSystem') : LANGUAGES.find((l) => l.id === language)?.label}
            last={!signedIn}
          >
            <Symbol name="chevron.up.chevron.down" fallback="chevron-expand" size={13} color={colors.textTertiary} />
          </Row>
        </View>
      </Menu>
      {signedIn ? (
        <>
          <View style={[styles.field, styles.rowBorder]}>
            <Text style={styles.fieldLabel}>{t('settings.accent')}</Text>
            <View style={styles.swatches}>
              {Object.entries(ACCENT_PRESETS).map(([name, preset]) => {
                const selected = currentAccent === name;
                return (
                  <Pressable
                    key={name}
                    accessibilityLabel={name}
                    accessibilityState={{ selected }}
                    onPress={() => {
                      save({ accent_color: name });
                    }}
                    style={[styles.swatchRing, selected && { borderColor: preset.accent }]}
                  >
                    <View style={[styles.swatch, { backgroundColor: preset.accent }]} />
                  </Pressable>
                );
              })}
              {currentAccent.startsWith('#') ? (
                <View style={[styles.swatchRing, { borderColor: resolveAccent(currentAccent).accent }]}>
                  <View style={[styles.swatch, { backgroundColor: resolveAccent(currentAccent).accent }]} />
                </View>
              ) : null}
            </View>
          </View>
          <Row label={t('settings.crossfade')} value={seconds ? t('settings.seconds', { count: seconds }) : t('settings.off')} last>
            <View style={styles.stepper}>
              {[-1, 1].map((step) => (
                <Pressable
                  key={step}
                  disabled={step < 0 ? seconds <= 0 : seconds >= 12}
                  onPress={() => {
                    const next = Math.max(0, Math.min(12, seconds + step));
                    save({ crossfade_seconds: next });
                  }}
                  style={({ pressed }) => [styles.stepperButton, pressed && styles.pressed]}
                >
                  <Text style={[styles.stepperLabel, { color: accentColor }]}>{step < 0 ? '−' : '+'}</Text>
                </Pressable>
              ))}
            </View>
          </Row>
        </>
      ) : null}
    </Section>
  );
}

/* ---------- Server configuration (administrators) ---------- */

/** Server page (administrators): the Jellyfin connection, permissions, and other users' activity. */
function ServerAdmin() {
  const { t } = useTranslation();
  const settings = useApi<ServerSettings>('/api/settings');
  const users = useApi<{ users: { id: string; name: string }[] }>('/api/auth/users');
  const [draft, setDraft] = useState<Partial<ServerSettings>>({});
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  if (!settings.data) {
    return (
      <Section title={t('settings.jellyfin')}>
        <View style={{ padding: 18 }}>{settings.loading ? <ActivityIndicator color={colors.textSecondary} /> : null}</View>
      </Section>
    );
  }
  const value = { ...settings.data, ...draft };
  const changed = Object.keys(draft).some((key) => draft[key as keyof ServerSettings] !== settings.data![key as keyof ServerSettings]);
  const userName = users.data?.users.find((u) => u.id === value.jellyfin_user_id)?.name;

  const test = async () => {
    setBusy('test');
    try {
      setTestResult(
        await api<{ success: boolean; message: string }>('/api/settings/test-jellyfin', {
          method: 'POST',
          body: { jellyfin_url: value.jellyfin_url, jellyfin_api_key: value.jellyfin_api_key },
        }),
      );
    } catch (e) {
      setTestResult({ success: false, message: errorText(e, t) });
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!/^https?:\/\//i.test(value.jellyfin_url.trim())) {
      Alert.alert(t('settings.jellyfin'), t('settings.urlInvalid'));
      return;
    }
    setBusy('save');
    try {
      await api('/api/settings', {
        method: 'POST',
        body: {
          jellyfin_url: value.jellyfin_url.trim(),
          jellyfin_api_key: value.jellyfin_api_key.trim(),
          jellyfin_user_id: value.jellyfin_user_id,
          music_dir: value.music_dir.trim(),
        },
      });
      setDraft({});
      await settings.refresh();
      toast(t('settings.saved'));
    } catch (e) {
      Alert.alert(t('settings.jellyfin'), errorText(e, t));
    } finally {
      setBusy(null);
    }
  };

  const userItems: MenuItem[] = [
    { id: '', title: t('settings.defaultUserNone'), systemImage: value.jellyfin_user_id ? undefined : 'checkmark', run: () => setDraft((d) => ({ ...d, jellyfin_user_id: '' })) },
    ...(users.data?.users ?? []).map((u) => ({
      id: u.id,
      title: u.name,
      systemImage: u.id === value.jellyfin_user_id ? 'checkmark' : undefined,
      group: 1,
      run: () => setDraft((d) => ({ ...d, jellyfin_user_id: u.id })),
    })),
  ];

  return (
    <>
      <Section title={t('settings.jellyfin')} footer={t('settings.jellyfinFooter')}>
        <Field label={t('settings.jellyfinUrl')} value={value.jellyfin_url} onChange={(text) => setDraft((d) => ({ ...d, jellyfin_url: text }))} placeholder="http://192.168.1.100:8096" />
        <Field label={t('settings.apiKey')} value={value.jellyfin_api_key} onChange={(text) => setDraft((d) => ({ ...d, jellyfin_api_key: text }))} secure />
        <Menu items={userItems} cancelLabel={t('common.cancel')} title={t('settings.defaultUser')}>
          <View pointerEvents="none">
            <Row label={t('settings.defaultUser')} value={userName ?? t('settings.defaultUserNone')}>
              <Symbol name="chevron.up.chevron.down" fallback="chevron-expand" size={13} color={colors.textTertiary} />
            </Row>
          </View>
        </Menu>
        <Field
          label={t('settings.musicDir')}
          value={value.music_dir}
          onChange={(text) => setDraft((d) => ({ ...d, music_dir: text }))}
          placeholder="/music"
          last
        />
      </Section>
      <Text style={[styles.footer, { color: settings.data.dir_exists ? colors.success : colors.warning }]}>
        {settings.data.dir_exists ? t('settings.musicDirOk') : t('settings.musicDirMissing')}
      </Text>
      {testResult ? <Text style={[styles.footer, { color: testResult.success ? colors.success : colors.danger }]}>{testResult.message}</Text> : null}
      <View style={styles.buttons}>
        <AccentButton label={t('settings.test')} variant="glass" onPress={test} loading={busy === 'test'} style={{ flex: 1 }} />
        <AccentButton label={t('settings.save')} onPress={save} loading={busy === 'save'} disabled={!changed} style={{ flex: 1 }} />
      </View>
      <PermissionsSection value={!!settings.data.lyrics_edit_users} onSaved={settings.refresh} />
      <VisibilitySection />
    </>
  );
}

/** Library page (administrators): constant bitrate conversion and artist aliases. */
function LibraryAdmin() {
  const settings = useApi<ServerSettings>('/api/settings');
  return (
    <>
      {settings.data ? (
        <LibrarySection value={!!settings.data.cbr_convert} status={settings.data.cbr_status} onSaved={settings.refresh} />
      ) : (
        <View style={{ padding: 18 }}>{settings.loading ? <ActivityIndicator color={colors.textSecondary} /> : null}</View>
      )}
      <AliasSection />
    </>
  );
}

/** Whether administrators see the controls for other users' activity and playlists (their own preference). */
function VisibilitySection() {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const showControls = usePreferences((s) => s.prefs?.show_other_users_controls ?? false);
  return (
    <Section title={t('settings.visibility')} footer={t('settings.otherUsersFooter')}>
      <Row label={t('settings.otherUsers')} last>
        <Switch value={showControls} trackColor={{ true: accent }} onValueChange={(value) => usePreferences.getState().change({ show_other_users_controls: value })} />
      </Row>
    </Section>
  );
}

function LibrarySection({ value, status, onSaved }: { value: boolean; status?: CbrStatus; onSaved: () => Promise<void> }) {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const [pending, setPending] = useState<boolean | null>(null);
  const set = async (on: boolean) => {
    setPending(on);
    try {
      await api('/api/settings', { method: 'POST', body: { cbr_convert: on } });
      await onSaved();
    } catch (e) {
      Alert.alert(t('settings.library'), errorText(e, t));
    } finally {
      setPending(null);
    }
  };
  const progress =
    value && status
      ? t(status.running && status.pending ? 'settings.cbrRunning' : 'settings.cbrIdle', {
          converted: status.converted,
          pending: status.pending,
          failed: status.failed,
        })
      : null;
  return (
    <Section title={t('settings.library')} footer={progress ? `${t('settings.cbrFooter')}\n\n${progress}` : t('settings.cbrFooter')}>
      <Row label={t('settings.cbr')} last>
        <Switch value={pending ?? value} trackColor={{ true: accent }} onValueChange={set} />
      </Row>
    </Section>
  );
}

function PermissionsSection({ value, onSaved }: { value: boolean; onSaved: () => Promise<void> }) {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const [pending, setPending] = useState<boolean | null>(null);
  const set = async (on: boolean) => {
    setPending(on);
    try {
      await api('/api/settings', { method: 'POST', body: { lyrics_edit_users: on } });
      await onSaved();
    } catch (e) {
      Alert.alert(t('settings.permissions'), errorText(e, t));
    } finally {
      setPending(null);
    }
  };
  return (
    <Section title={t('settings.permissions')} footer={t('settings.lyricsUsersFooter')}>
      <Row label={t('settings.lyricsUsers')} last>
        <Switch value={pending ?? value} trackColor={{ true: accent }} onValueChange={set} />
      </Row>
    </Section>
  );
}

function PlaybackSection() {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const enabled = useLoudness((s) => s.enabled);
  return (
    <Section title={t('settings.playback')} footer={t('settings.normalizeFooter')}>
      <Row label={t('settings.normalize')} last>
        <Switch value={enabled} trackColor={{ true: accent }} onValueChange={(on) => useLoudness.getState().setEnabled(on)} />
      </Row>
    </Section>
  );
}

function AliasSection() {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const aliases = useApi<{ aliases: Record<string, string> }>('/api/settings/artist-aliases');
  const entries = Object.entries(aliases.data?.aliases ?? {}).sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));

  const store = async (next: Record<string, string>) => {
    try {
      await api('/api/settings/artist-aliases', { method: 'POST', body: { aliases: next } });
      await aliases.refresh();
    } catch (e) {
      Alert.alert(t('settings.aliases'), errorText(e, t));
    }
  };

  const add = () =>
    Alert.prompt(t('settings.aliasFrom'), t('settings.aliasFromBody'), (from) => {
      if (!from?.trim()) return;
      Alert.prompt(t('settings.aliasTo'), t('settings.aliasToBody', { name: from.trim() }), (to) => {
        if (!to?.trim()) return;
        store({ ...(aliases.data?.aliases ?? {}), [from.trim()]: to.trim() });
      });
    });

  const remove = (from: string) =>
    Alert.alert(t('settings.aliasRemove'), from, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.aliasRemove'),
        style: 'destructive',
        onPress: () => {
          const next = { ...(aliases.data?.aliases ?? {}) };
          delete next[from];
          store(next);
        },
      },
    ]);

  return (
    <Section title={t('settings.aliases')} footer={t('settings.aliasesFooter')}>
      {entries.map(([from, to]) => (
        <Row key={from} label={from} value={`→ ${to}`} onPress={() => remove(from)} />
      ))}
      <Pressable onPress={add} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
        <Text style={[styles.rowLabel, { color: accent }]}>{t('settings.aliasAdd')}</Text>
      </Pressable>
    </Section>
  );
}

/* ---------- Downloads (this iPhone) ---------- */

/** Days until the sideloading signature (free Apple ID, 7 days) expires; hidden in unsigned builds. */
function SigningSection() {
  const { t, i18n } = useTranslation();
  const { accent } = useAccent();
  const bundleExpiry = useSigning((s) => s.bundleExpiry);
  const refreshedUntil = useSigning((s) => s.refreshedUntil);
  const remind = useSigning((s) => s.remind);
  const setRemind = useSigning((s) => s.setRemind);
  const markRefreshed = useSigning((s) => s.markRefreshed);
  useEffect(() => {
    useSigning.getState().load().catch(() => undefined);
  }, []);
  const expiry = effectiveExpiry(bundleExpiry, refreshedUntil);
  if (!expiry) return null;
  const days = daysLeft(expiry);
  const date = expiry.toLocaleString(i18n.language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const value = days < 0 ? t('settings.signingExpired') : days === 0 ? t('settings.signingToday') : t('settings.signingDays', { count: days });
  return (
    <Section title={t('settings.signing')} footer={t('settings.signingFooter')}>
      <Row label={t('settings.signingExpires')} value={value} danger={days < 3} />
      <Row label={t('settings.signingDate')} value={date} />
      <Row label={t('settings.signingRemind')}>
        <Switch value={remind} trackColor={{ true: accent }} onValueChange={setRemind} />
      </Row>
      <Pressable
        onPress={() => {
          markRefreshed();
          toast(t('settings.signingRefreshedToast'));
        }}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <Text style={[styles.rowLabel, styles.rowLabelFill, { color: accent }]}>{t('settings.signingRefreshedAction')}</Text>
      </Pressable>
    </Section>
  );
}

function UpdatesSection() {
  const { t } = useTranslation();
  const { accent: accentColor } = useAccent();
  const { current, latest, checking, nightly, setNightly, store, setStore, detectStore, useShortcuts, setUseShortcuts } = useUpdates();
  const [detecting, setDetecting] = useState(false);
  useEffect(() => {
    checkForUpdate().catch(() => undefined);
  }, []);
  const update = latest ? availableUpdate() : null;
  const currentStore = storeInfo(store);
  const storeItems: MenuItem[] = INSTALL_STORES.map((item) => ({
    id: item.id,
    title: item.label,
    systemImage: item.id === store ? 'checkmark' : undefined,
    run: () => setStore(item.id),
  }));
  const detect = async () => {
    setDetecting(true);
    try {
      const found = await detectStore();
      toast(found ? t('updates.storeDetected', { store: storeInfo(found).label }) : t('updates.storeNotFound'));
    } finally {
      setDetecting(false);
    }
  };
  return (
    <Section title={t('updates.section')} footer={t('updates.footer', { store: currentStore.label, update: UPDATE_SHORTCUT, vpn: VPN_SHORTCUT })}>
      <Row label={t('updates.installed')} value={current} />
      {update ? (
        <Row label={t('updates.updateTo', { version: updateLabel(update) })} onPress={() => startUpdate(update)} />
      ) : (
        <Row label={checking ? t('updates.checking') : t('updates.check')} value={latest ? t('updates.upToDate') : undefined} onPress={checking ? undefined : () => checkForUpdate(true)} />
      )}
      <Row label={t('updates.nightly')}>
        <Switch value={nightly} trackColor={{ true: accentColor }} onValueChange={setNightly} />
      </Row>
      <Menu items={storeItems} cancelLabel={t('common.cancel')} title={t('updates.store')}>
        <View pointerEvents="none">
          <Row label={t('updates.store')} value={currentStore.label}>
            <Symbol name="chevron.up.chevron.down" fallback="chevron-expand" size={13} color={colors.textTertiary} />
          </Row>
        </View>
      </Menu>
      <Pressable onPress={detecting ? undefined : detect} style={({ pressed }) => [styles.row, styles.rowBorder, pressed && styles.pressed]}>
        <Text style={[styles.rowLabel, styles.rowLabelFill, { color: accentColor }]}>{t('updates.detectStore')}</Text>
        {detecting ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
      </Pressable>
      <Row label={t('updates.useShortcuts')}>
        <Switch value={useShortcuts} trackColor={{ true: accentColor }} onValueChange={setUseShortcuts} />
      </Row>
      <Row label={t('setup.openFromSettings')} onPress={() => router.push('/setup')} last />
    </Section>
  );
}

function DownloadsSection() {
  const { t } = useTranslation();
  const saved = useOffline((s) => s.tracks);
  const count = Object.keys(saved).length;
  const size = Object.values(saved).reduce((sum, tr) => sum + (tr.size || 0), 0);

  const removeAll = () =>
    Alert.alert(t('settings.removeAll'), t('settings.removeAllConfirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('settings.removeAll'), style: 'destructive', onPress: () => useOffline.getState().removeAll() },
    ]);

  return (
    <Section title={t('settings.storage')} footer={t('settings.storageFooter')}>
      <Row label={t('settings.storageUsed')} value={`${formatBytes(size)} · ${t('common.tracks', { count })}`} />
      <Row label={t('settings.removeAll')} danger last onPress={count ? removeAll : undefined} />
    </Section>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 80, gap: 6 },
  pageScroll: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 80, gap: 6 },
  navIcon: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  supportTitle: { color: colors.text, fontSize: 16, fontWeight: '500' },
  supportSub: { color: colors.textSecondary, fontSize: 13, marginTop: 1 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14 },
  profileName: { color: colors.text, fontSize: 20, fontWeight: '700' },
  profileRole: { color: colors.textSecondary, fontSize: 14, marginTop: 2 },
  group: { color: colors.textSecondary, fontSize: 13, fontWeight: '600', textTransform: 'uppercase', marginTop: 22, marginBottom: 6, marginLeft: 16 },
  footer: { color: colors.textTertiary, fontSize: 13, lineHeight: 18, marginTop: 6, marginHorizontal: 16 },
  card: { paddingLeft: 16 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingVertical: 10, paddingRight: 16, gap: 10 },
  rowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
  pressed: { backgroundColor: 'rgba(255,255,255,0.05)' },
  rowLabel: { color: colors.text, fontSize: 16, flexShrink: 0, maxWidth: '55%' },
  rowLabelFill: { flex: 1, flexShrink: 1, maxWidth: undefined },
  rowValue: { flex: 1, color: colors.textSecondary, fontSize: 15, textAlign: 'right' },
  field: { paddingVertical: 10, paddingRight: 16, gap: 6 },
  fieldLabel: { color: colors.textSecondary, fontSize: 13 },
  fieldInput: { color: colors.text, fontSize: 16, paddingVertical: 2 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  swatchRing: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 24, height: 24, borderRadius: 12 },
  stepper: { flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 9 },
  stepperButton: { width: 40, height: 30, alignItems: 'center', justifyContent: 'center' },
  stepperLabel: { fontSize: 20, fontWeight: '600' },
  buttons: { flexDirection: 'row', gap: 12, marginTop: 12 },
  version: { color: colors.textTertiary, fontSize: 13, textAlign: 'center', marginTop: 20 },
  banner: { color: colors.warning, fontSize: 14, backgroundColor: 'rgba(251, 191, 36, 0.1)', padding: 12, borderRadius: 12, overflow: 'hidden' },
});
