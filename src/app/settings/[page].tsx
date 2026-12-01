import { Stack, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text } from 'react-native';
import { colors } from '@/lib/theme';
import { SETTINGS_PAGES, SettingsPage, type SettingsPageId } from '@/screens/Settings';

/** A settings page: its name sits next to the back button (not a large title), which keeps vertical space. */
export default function SettingsPageRoute() {
  const { t } = useTranslation();
  const { page } = useLocalSearchParams<{ page: string }>();
  const entry = SETTINGS_PAGES.find((p) => p.id === page);
  const title = entry ? t(entry.title) : '';
  return (
    <>
      <Stack.Screen
        options={{
          title: '',
          headerBackVisible: true,
          unstable_headerLeftItems: () => [
            { type: 'custom', element: <Text style={styles.title}>{title}</Text>, hidesSharedBackground: true },
          ],
        }}
      />
      {entry ? <SettingsPage page={entry.id as SettingsPageId} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  title: { color: colors.text, fontSize: 19, fontWeight: '700', marginLeft: 4 },
});
