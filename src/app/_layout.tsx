import '@/lib/i18n';
import { DarkTheme, router, Stack, ThemeProvider, type Theme } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import { AppState, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ToastHost } from '@/components/Toast';
import { Backdrop } from '@/components/ui';
import { applySavedLanguage } from '@/lib/language';
import { useAuth } from '@/lib/auth';
import { startConnect } from '@/lib/connect';
import { useOffline } from '@/lib/offline';
import { usePlayer } from '@/lib/player';
import { useSetup } from '@/lib/setup';
import { startShortcuts } from '@/lib/shortcuts';
import { onSigningActive } from '@/lib/signing';
import { onAppActive } from '@/lib/updates';
import { useLoudness } from '@/lib/loudness';
import { colors } from '@/lib/theme';

SplashScreen.preventAutoHideAsync().catch(() => undefined);

// Dark navigation theme with a transparent background: the default light theme paints #f2f2f2 under
// every navigator screen, which covered the backdrop.
const theme: Theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: 'transparent', card: colors.bg },
};

/** Loads the saved session, then brings back the last song and shares playback. */
function loadSession() {
  useAuth
    .getState()
    .load()
    .catch((error) => {
      console.error('[startup] session', error);
      useAuth.setState({ status: 'signedOut' });
    })
    // After the session (stream URLs need the server and token): bring back the last song, paused.
    .then(() => {
      if (useAuth.getState().status === 'signedIn') usePlayer.getState().restore();
      // Then share playback with the account's other devices (web app, other iPhones).
      if (useAuth.getState().status !== 'locked') startConnect();
    })
    .catch((error) => console.error('[startup] player', error));
}

export default function RootLayout() {
  const status = useAuth((s) => s.status);
  const setupPending = useSetup((s) => s.pending);
  const setupOpened = useRef(false);

  useEffect(() => {
    applySavedLanguage().catch(() => undefined);
    // Siri, Shortcuts, Control Center, and Spotlight: requests wait for the session (the app may have started for one).
    try {
      startShortcuts();
    } catch (error) {
      console.error('[startup] shortcuts', error);
    }
    try {
      useOffline.getState().refresh();
    } catch (error) {
      console.error('[startup] offline library', error);
    }
    loadSession();
    onAppActive().catch(() => undefined);
    onSigningActive().catch(() => undefined);
    useLoudness.getState().load();
    // Never leave the splash screen up, whatever happens during startup.
    const timer = setTimeout(() => SplashScreen.hideAsync().catch(() => undefined), 5000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (status !== 'loading' && status !== 'locked') SplashScreen.hideAsync().catch(() => undefined);
  }, [status]);

  // Fresh sign-in on an iPhone that has never completed setup: open once (never after an app update or in background).
  useEffect(() => {
    if (status !== 'signedIn' || !setupPending || setupOpened.current) return;
    if (AppState.currentState !== 'active') return;
    setupOpened.current = true;
    const timer = setTimeout(() => router.push('/setup'), 350);
    return () => clearTimeout(timer);
  }, [status, setupPending]);

  // Back in the foreground: check the server again (for example back home on Wi-Fi) and pick up songs deleted in the Files app.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      useOffline.getState().refresh();
      onAppActive().catch(() => undefined);
      onSigningActive().catch(() => undefined);
      // Started while the iPhone was locked after a reboot: the keychain is readable now.
      if (useAuth.getState().status === 'locked') loadSession();
      if (useAuth.getState().status === 'signedIn') useAuth.getState().verify();
    });
    return () => sub.remove();
  }, []);

  if (status === 'loading' || status === 'locked') return <View style={{ flex: 1, backgroundColor: colors.bg }} />;

  return (
    <ThemeProvider value={theme}>
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
        <StatusBar style="light" />
        {/* One backdrop behind every screen: a per-screen backdrop as first child would hide the scroll view
          from the tab bar, which looks for it through the first child to minimize on scroll. */}
        <Backdrop />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: 'transparent' },
          }}
        >
          <Stack.Protected guard={status === 'signedIn' || status === 'offline'}>
            <Stack.Screen name="(tabs)" />
            <Stack.Screen
              name="player"
              options={{ presentation: 'transparentModal', animation: 'none', gestureEnabled: false }}
            />
            <Stack.Screen
              name="add-to-playlist"
              // A full-height modal: with sheet detents, scrolling the list while the sheet resized left it drawn
              // over the title and stuck until reopened.
              options={{ presentation: 'modal', contentStyle: { backgroundColor: colors.bg } }}
            />
            <Stack.Screen
              name="youtube-link"
              options={{ presentation: 'modal', contentStyle: { backgroundColor: colors.bg } }}
            />
            <Stack.Screen
              name="audio-editor"
              options={{ presentation: 'modal', contentStyle: { backgroundColor: colors.bg } }}
            />
            <Stack.Screen
              name="lyrics-editor"
              options={{ presentation: 'modal', contentStyle: { backgroundColor: colors.bg } }}
            />
            <Stack.Screen
              name="settings"
              options={{ presentation: 'transparentModal', animation: 'none', gestureEnabled: false }}
            />
            <Stack.Screen
              name="setup"
              options={{ presentation: 'modal', contentStyle: { backgroundColor: colors.bg } }}
            />
            <Stack.Screen
              name="wrapped"
              options={{
                presentation: 'fullScreenModal',
                gestureEnabled: true,
                contentStyle: { backgroundColor: colors.bg },
              }}
            />
          </Stack.Protected>
          <Stack.Protected guard={status === 'signedOut'}>
            <Stack.Screen name="login" options={{ animation: 'fade' }} />
          </Stack.Protected>
          <Stack.Screen name="refreshed" options={{ animation: 'none' }} />
        </Stack>
        <ToastHost />
      </GestureHandlerRootView>
    </ThemeProvider>
  );
}
