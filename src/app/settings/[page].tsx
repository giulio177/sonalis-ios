import { Stack, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { SETTINGS_PAGES, SettingsPage, type SettingsPageId } from '@/screens/Settings';

/** A settings sub-page: uses the native Liquid Glass header with back button, centered title, and scroll-edge blur. */
export default function SettingsPageRoute() {
  const { t } = useTranslation();
  const { page } = useLocalSearchParams<{ page: string }>();
  const entry = SETTINGS_PAGES.find((p) => p.id === page);
  const title = entry ? t(entry.title) : '';
  return (
    <>
      <Stack.Screen
        options={{
          title,
          headerLargeTitle: false,
          headerBackVisible: true,
        }}
      />
      {entry ? <SettingsPage page={entry.id as SettingsPageId} /> : null}
    </>
  );
}
