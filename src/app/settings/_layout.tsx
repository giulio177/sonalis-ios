import { Stack } from 'expo-router';
import { useBackdropStyle } from '@/components/ui';
import { colors } from '@/lib/theme';

/**
 * Settings modal: the home lists the pages, which are pushed with the native back button. The backdrop is the
 * screens' content style, so each page's scroll view stays its first child: iOS then insets it under the
 * header and blurs what scrolls beneath it.
 */
export default function SettingsLayout() {
  const backdrop = useBackdropStyle();
  return (
    <Stack
      screenOptions={{
        headerTransparent: true,
        headerShadowVisible: false,
        headerTintColor: colors.text,
        headerTitleStyle: { color: colors.text },
        headerBackButtonDisplayMode: 'minimal',
        contentStyle: backdrop,
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
    </Stack>
  );
}
