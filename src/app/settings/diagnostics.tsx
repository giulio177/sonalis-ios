import { Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, FlatList, Pressable, Share, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useZoomScroll } from '@/components/ZoomSurface';
import { ShortcutsNative } from '../../../modules/system-audio';
import { colors, useAccent } from '@/lib/theme';

export default function Diagnostics() {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const insets = useSafeAreaInsets();
  const scrollProps = useZoomScroll({
    headerZone: insets.top + 44,
    insetTop: insets.top + 44,
    insetBottom: insets.bottom,
    alwaysBlock: true,
  });
  const [lines, setLines] = useState<string[]>([]);
  const refresh = useCallback(async () => {
    const log = await ShortcutsNative?.readLog?.();
    setLines(log?.trim().split('\n').filter(Boolean).reverse() ?? []);
  }, []);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));
  const clear = () => Alert.alert(t('diagnostics.confirm'), undefined, [
    { text: t('common.cancel'), style: 'cancel' },
    { text: t('diagnostics.clear'), style: 'destructive', onPress: async () => {
      await ShortcutsNative?.clearLog?.();
      await refresh();
    } },
  ]);
  return (
    <FlatList contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 18 }}
      data={lines} keyExtractor={(_, index) => String(index)} refreshing={false} onRefresh={refresh}
      {...scrollProps}
      ListHeaderComponent={<>
        <Stack.Screen options={{ title: t('diagnostics.title') }} />
        <Text style={{ color: colors.textSecondary }}>{t('diagnostics.hint')}</Text>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginVertical: 20 }}>
          <Pressable hitSlop={8} onPress={refresh}><Text style={{ color: accent }}>{t('diagnostics.refresh')}</Text></Pressable>
          <Pressable hitSlop={8} disabled={!lines.length} onPress={() => Share.share({ message: [...lines].reverse().join('\n') })}>
            <Text style={{ color: accent }}>{t('diagnostics.share')}</Text>
          </Pressable>
          <Pressable hitSlop={8} onPress={clear}><Text style={{ color: colors.danger }}>{t('diagnostics.clear')}</Text></Pressable>
        </View>
      </>}
      ListEmptyComponent={<Text style={{ color: colors.textSecondary }}>{t('diagnostics.empty')}</Text>}
      renderItem={({ item }) => <Text selectable style={{ color: colors.text, fontFamily: 'Menlo', fontSize: 12, marginBottom: 10 }}>{item}</Text>}
    />
  );
}
