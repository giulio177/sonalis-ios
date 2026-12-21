import { Stack } from 'expo-router';
import { ZoomSurface } from '@/components/ZoomSurface';
import { useTranslation } from 'react-i18next';
import { useBackdropStyle } from '@/components/ui';
import { colors } from '@/lib/theme';

/**
 * Settings modal: native iOS Liquid Glass navigation bar across both the home and every pushed sub-page.
 * The backdrop is the screens' content style, so each screen's ScrollView stays its direct first child:
 * iOS insets it automatically, collapses the large title on scroll, applies the native progressive
 * scroll-edge blur under the header, and renders the round Liquid Glass close button top-right.
 */
export default function SettingsLayout() {
  const { t } = useTranslation();
  const backdrop = useBackdropStyle();
  return (
    <ZoomSurface destination="settings">
      {(close) => (
        <Stack
          screenOptions={{
            headerTransparent: true,
            headerShadowVisible: false,
            headerLargeTitleShadowVisible: false,
            headerTintColor: colors.text,
            headerTitleStyle: { color: colors.text, fontWeight: '700' },
            headerLargeTitleStyle: { color: colors.text },
            headerBackButtonDisplayMode: 'minimal',
            contentStyle: backdrop,
            unstable_headerRightItems: () => [
              {
                type: 'button',
                label: t('common.close'),
                icon: { type: 'sfSymbol', name: 'xmark' },
                accessibilityLabel: t('common.close'),
                onPress: close,
              },
            ],
          }}
        >
          <Stack.Screen name="index" options={{ title: t('tabs.settings'), headerLargeTitle: true }} />
        </Stack>
      )}
    </ZoomSurface>
  );
}
