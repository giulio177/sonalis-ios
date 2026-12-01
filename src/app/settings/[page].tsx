import { Stack, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { SETTINGS_PAGES, SettingsPage, type SettingsPageId } from '@/screens/Settings';

export default function SettingsPageRoute() {
  const { t } = useTranslation();
  const { page } = useLocalSearchParams<{ page: string }>();
  const entry = SETTINGS_PAGES.find((p) => p.id === page);
  return (
    <>
      <Stack.Screen options={{ title: entry ? t(entry.title) : '' }} />
      {entry ? <SettingsPage page={entry.id as SettingsPageId} /> : null}
    </>
  );
}
