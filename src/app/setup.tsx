import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Menu, type MenuItem } from '@/components/Menu';
import { Symbol } from '@/components/Symbol';
import { toast } from '@/components/Toast';
import { AccentButton, Backdrop, Glass } from '@/components/ui';
import { ICLOUD_SHORTCUTS, useSetup } from '@/lib/setup';
import { useSigning } from '@/lib/signing';
import { colors, useAccent } from '@/lib/theme';
import { INSTALL_STORES, storeInfo, useUpdates } from '@/lib/updates';

/**
 * First-run (and re-openable from Settings > This iPhone) guided setup for sideloading store detection,
 * 1-tap iCloud Shortcuts import, and update/signature preferences.
 */
export default function SetupScreen() {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const { store, setStore, detectStore, useShortcuts, setUseShortcuts } = useUpdates();
  const remind = useSigning((s) => s.remind);
  const setRemind = useSigning((s) => s.setRemind);
  const [detecting, setDetecting] = useState(false);

  useEffect(() => {
    useSigning.getState().load().catch(() => undefined);
  }, []);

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

  const openShortcut = (url: string) => {
    Linking.openURL(url).catch(() => Alert.alert(t('updates.noShortcuts')));
  };

  const finish = () => {
    useSetup.getState().markCompleted();
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  return (
    <View style={styles.root}>
      <Backdrop />
      <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <Text style={styles.title}>{t('setup.title')}</Text>
          <Pressable onPress={finish} hitSlop={10} style={({ pressed }) => [styles.skipBtn, pressed && styles.pressed]}>
            <Text style={[styles.skipText, { color: accent }]}>{t('setup.skip')}</Text>
          </Pressable>
        </View>

        <ScrollView style={styles.root} contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
          <Text style={styles.subtitle}>{t('setup.subtitle')}</Text>

          <Text style={styles.group}>{t('setup.storeSection')}</Text>
          <Glass liquid style={styles.card}>
            <Menu items={storeItems} cancelLabel={t('common.cancel')} title={t('updates.store')}>
              <View pointerEvents="none" style={[styles.row, styles.rowBorder]}>
                <Text style={styles.rowLabel}>{t('updates.store')}</Text>
                <Text style={styles.rowValue} numberOfLines={1}>
                  {currentStore.label}
                </Text>
                <Symbol name="chevron.up.chevron.down" fallback="chevron-expand" size={13} color={colors.textTertiary} />
              </View>
            </Menu>
            <Pressable onPress={detecting ? undefined : detect} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
              <Text style={[styles.rowLabel, styles.fill, { color: accent }]}>{t('updates.detectStore')}</Text>
              {detecting ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
            </Pressable>
          </Glass>
          <Text style={styles.footer}>{t('setup.storeFooter')}</Text>

          <Text style={styles.group}>{t('setup.shortcutsSection')}</Text>
          <Glass liquid style={styles.card}>
            {ICLOUD_SHORTCUTS.map((sc, i) => (
              <View key={sc.id} style={[styles.shortcutRow, i < ICLOUD_SHORTCUTS.length - 1 && styles.rowBorder]}>
                <View style={[styles.stepBadge, { backgroundColor: `${accent}26` }]}>
                  <Text style={[styles.stepNum, { color: accent }]}>{i + 1}</Text>
                </View>
                <View style={styles.shortcutText}>
                  <Text style={styles.rowLabel} numberOfLines={1}>
                    {sc.name}
                  </Text>
                  <Text style={styles.rowHint} numberOfLines={2}>
                    {t(sc.subtitleKey)}
                  </Text>
                </View>
                <Pressable
                  onPress={() => openShortcut(sc.url)}
                  style={({ pressed }) => [styles.getPill, { backgroundColor: `${accent}26` }, pressed && styles.pressed]}
                >
                  <Text style={[styles.getText, { color: accent }]}>{t('setup.getShortcut')}</Text>
                </Pressable>
              </View>
            ))}
          </Glass>
          <Text style={styles.footer}>{t('setup.shortcutsFooter')}</Text>

          <Text style={styles.group}>{t('setup.optionsSection')}</Text>
          <Glass liquid style={styles.card}>
            <View style={[styles.row, styles.rowBorder]}>
              <Text style={[styles.rowLabel, styles.fill]}>{t('updates.useShortcuts')}</Text>
              <Switch value={useShortcuts} trackColor={{ true: accent }} onValueChange={setUseShortcuts} />
            </View>
            <View style={styles.row}>
              <Text style={[styles.rowLabel, styles.fill]}>{t('settings.signingRemind')}</Text>
              <Switch value={remind} trackColor={{ true: accent }} onValueChange={setRemind} />
            </View>
          </Glass>

          <AccentButton label={t('setup.done')} onPress={finish} style={{ marginTop: 26 }} />
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 8,
    paddingBottom: 10,
  },
  title: { color: colors.text, fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
  skipBtn: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 10 },
  skipText: { fontSize: 16, fontWeight: '600' },
  scroll: { paddingHorizontal: 16, paddingBottom: 40 },
  subtitle: { color: colors.textSecondary, fontSize: 15, lineHeight: 21, marginBottom: 8, paddingHorizontal: 4 },
  group: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    marginTop: 20,
    marginBottom: 6,
    marginLeft: 16,
  },
  footer: { color: colors.textTertiary, fontSize: 13, lineHeight: 18, marginTop: 6, marginHorizontal: 16 },
  card: { paddingLeft: 16 },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingVertical: 10, paddingRight: 16, gap: 10 },
  shortcutRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingRight: 16, gap: 12 },
  rowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
  pressed: { opacity: 0.65 },
  rowLabel: { color: colors.text, fontSize: 16, fontWeight: '500' },
  rowHint: { color: colors.textSecondary, fontSize: 13, marginTop: 2, lineHeight: 17 },
  rowValue: { flex: 1, color: colors.textSecondary, fontSize: 15, textAlign: 'right' },
  fill: { flex: 1 },
  stepBadge: { width: 26, height: 26, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  stepNum: { fontSize: 13, fontWeight: '700' },
  shortcutText: { flex: 1, minWidth: 0 },
  getPill: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 999 },
  getText: { fontSize: 13, fontWeight: '700' },
});
