import { LinearGradient } from 'expo-linear-gradient';
import { router, Stack } from 'expo-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Cover } from '@/components/Cover';
import { Symbol } from '@/components/Symbol';
import { AccentButton, EmptyState, ErrorState, Glass, Loading, OfflineState } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { tap } from '@/lib/haptics';
import { usePlayer } from '@/lib/player';
import {
  formatIsoDate,
  formatMinutes,
  isLibraryTrackId,
  longWeekdayLabel,
  shortMonthLabel,
  shortWeekdayLabel,
  statTrackToLibrary,
  type ListeningStats,
  type StatsPeriod,
  type TimeOfDayKey,
} from '@/lib/stats';
import { colors, useAccent, withAlpha } from '@/lib/theme';
import { useApi } from '@/lib/useApi';

const PERIODS: StatsPeriod[] = ['week', 'month', 'year', 'all'];
const TOD_ORDER: TimeOfDayKey[] = ['morning', 'afternoon', 'evening', 'night'];

export default function StatsScreen() {
  const { t, i18n } = useTranslation();
  const { accent } = useAccent();
  const unreachable = useAuth((s) => s.unreachable);
  const currentYear = new Date().getFullYear();
  const [period, setPeriod] = useState<StatsPeriod>('month');
  const [year, setYear] = useState<number>(currentYear);
  const tzOffset = useMemo(() => new Date().getTimezoneOffset(), []);

  const query = useMemo(
    () => (period === 'year' ? { period, year, tz_offset: tzOffset } : { period, tz_offset: tzOffset }),
    [period, year, tzOffset],
  );
  const stats = useApi<ListeningStats>(unreachable ? null : '/api/stats/listening', query);
  const data = stats.data;
  const header = <Stack.Screen options={{ title: t('stats.title') }} />;

  if (unreachable) {
    return (
      <View style={{ flex: 1 }}>
        {header}
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ flexGrow: 1 }}>
          <OfflineState />
        </ScrollView>
      </View>
    );
  }

  const playableTop = (data?.top_tracks ?? []).filter((tr) => isLibraryTrackId(tr.id)).map(statTrackToLibrary);
  const prevMin = data?.summary.previous_minutes;
  const curMin = data?.summary.total_minutes ?? 0;
  const deltaPct = prevMin !== null && prevMin !== undefined && prevMin > 0 ? Math.round(((curMin - prevMin) / prevMin) * 100) : null;

  const openWrapped = () => {
    tap();
    router.push({
      pathname: '/wrapped',
      params: period === 'year' ? { period, year: String(year) } : { period },
    });
  };

  return (
    <View style={{ flex: 1 }}>
      {header}
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={stats.refreshing} onRefresh={stats.refresh} tintColor={colors.textSecondary} />}
      >
        {/* Period selector */}
        <Glass style={styles.segment}>
          {PERIODS.map((p) => {
            const active = period === p;
            return (
              <Pressable
                key={p}
                onPress={() => {
                  tap();
                  setPeriod(p);
                }}
                style={[styles.segBtn, active && { backgroundColor: withAlpha(accent, 0.28), borderColor: withAlpha(accent, 0.6) }]}
              >
                <Text numberOfLines={1} style={[styles.segText, active && { color: colors.text, fontWeight: '700' }]}>
                  {t(`stats.period.${p}`)}
                </Text>
              </Pressable>
            );
          })}
        </Glass>

        {/* Year picker when inspecting a specific year */}
        {period === 'year' && (data?.available_years?.length ?? 0) > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.yearRow}>
            {data!.available_years.map((y) => {
              const active = y === year;
              return (
                <Pressable
                  key={y}
                  onPress={() => {
                    tap();
                    setYear(y);
                  }}
                  style={[styles.yearChip, active && { backgroundColor: accent, borderColor: accent }]}
                >
                  <Text style={[styles.yearText, active && { color: '#fff', fontWeight: '700' }]}>{y}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {stats.loading && !data ? (
          <View style={{ height: 260 }}>
            <Loading />
          </View>
        ) : stats.error && !data ? (
          <ErrorState error={stats.error} onRetry={stats.reload} />
        ) : !data || data.summary.total_plays === 0 ? (
          <EmptyState icon="stats-chart-outline" title={t('stats.emptyTitle')} body={t('stats.emptyBody')} />
        ) : (
          <>
            {/* Replay / Wrapped presentation banner */}
            <Pressable onPress={openWrapped} style={({ pressed }) => [styles.wrappedBanner, pressed && { opacity: 0.85 }]}>
              <LinearGradient
                colors={[withAlpha(accent, 0.45), withAlpha(accent, 0.16)]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.wrappedGradient}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.wrappedKicker}>{t('stats.replayKicker')}</Text>
                  <Text style={styles.wrappedTitle}>
                    {period === 'year' ? t('stats.replayYearTitle', { year }) : t('stats.replayPeriodTitle', { period: t(`stats.period.${period}`) })}
                  </Text>
                  <Text style={styles.wrappedSub}>{t('stats.replaySubtitle')}</Text>
                </View>
                <View style={[styles.wrappedPlay, { backgroundColor: accent }]}>
                  <Symbol name="play.fill" fallback="play" size={18} color="#fff" />
                </View>
              </LinearGradient>
            </Pressable>

            {/* Hero KPI 2x2 Grid */}
            <View style={styles.kpiGrid}>
              <Glass style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>{t('stats.kpiTime')}</Text>
                <Text style={styles.kpiValue} numberOfLines={1} adjustsFontSizeToFit>
                  {formatMinutes(data.summary.total_minutes, t)}
                </Text>
                {deltaPct !== null ? (
                  <Text style={[styles.kpiMeta, { color: deltaPct >= 0 ? colors.success : colors.textSecondary }]}>
                    {deltaPct >= 0 ? `+${deltaPct}%` : `${deltaPct}%`} {t('stats.vsPrevious')}
                  </Text>
                ) : (
                  <Text style={styles.kpiMeta}>{t('stats.activeDays', { count: data.summary.active_days })}</Text>
                )}
              </Glass>
              <Glass style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>{t('stats.kpiPlays')}</Text>
                <Text style={styles.kpiValue}>{data.summary.total_plays}</Text>
                <Text style={styles.kpiMeta}>{t('stats.uniqueTracks', { count: data.summary.unique_tracks })}</Text>
              </Glass>
              <Glass style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>{t('stats.kpiArtists')}</Text>
                <Text style={styles.kpiValue}>{data.summary.unique_artists}</Text>
                <Text style={styles.kpiMeta}>{t('stats.uniqueAlbums', { count: data.summary.unique_albums })}</Text>
              </Glass>
              <Glass style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>{t('stats.kpiStreak')}</Text>
                <Text style={styles.kpiValue}>{t('stats.daysShort', { count: data.summary.longest_streak_days })}</Text>
                <Text style={styles.kpiMeta}>
                  {data.summary.current_streak_days > 0
                    ? t('stats.currentStreak', { count: data.summary.current_streak_days })
                    : t('stats.completionRate', { pct: data.summary.completion_rate })}
                </Text>
              </Glass>
            </View>

            {/* Activity timeline bar chart */}
            {data.timeline.length > 0 ? (
              <Section title={t('stats.activity')}>
                <Glass style={styles.chartCard}>
                  <TimelineChart buckets={data.timeline} accent={accent} locale={i18n.language} />
                  {data.habits.peak_day ? (
                    <Text style={styles.chartFoot}>
                      {t('stats.peakDay', {
                        date: formatIsoDate(data.habits.peak_day.date, i18n.language),
                        time: formatMinutes(data.habits.peak_day.minutes, t),
                      })}
                    </Text>
                  ) : null}
                </Glass>
              </Section>
            ) : null}

            {/* Top Tracks */}
            {data.top_tracks.length > 0 ? (
              <Section
                title={t('stats.topTracks')}
                action={
                  playableTop.length ? (
                    <Pressable
                      onPress={() => {
                        tap();
                        usePlayer.getState().playTracks(playableTop, 0);
                      }}
                      hitSlop={8}
                    >
                      <Text style={[styles.sectionAction, { color: accent }]}>{t('stats.playTop')}</Text>
                    </Pressable>
                  ) : null
                }
              >
                <Glass style={styles.listCard}>
                  {data.top_tracks.slice(0, 10).map((tr, idx) => {
                    const maxPlays = Math.max(1, data.top_tracks[0].plays);
                    const pct = Math.max(0.06, tr.plays / maxPlays);
                    const canPlay = isLibraryTrackId(tr.id);
                    return (
                      <Pressable
                        key={tr.id}
                        disabled={!canPlay}
                        onPress={() => {
                          tap();
                          const start = playableTop.findIndex((item) => item.id === tr.id);
                          if (start >= 0) usePlayer.getState().playTracks(playableTop, start);
                        }}
                        style={({ pressed }) => [
                          styles.rankRow,
                          idx < Math.min(10, data.top_tracks.length) - 1 && styles.rowBorder,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={[styles.rankNum, idx === 0 && { color: accent }]}>{idx + 1}</Text>
                        <Cover path={tr.cover_url} size={44} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={styles.rowTitle}>
                            {tr.title}
                          </Text>
                          <Text numberOfLines={1} style={styles.rowSub}>
                            {tr.artist} · {t('stats.playsCount', { count: tr.plays })} · {formatMinutes(tr.minutes, t)}
                          </Text>
                          <View style={styles.barTrack}>
                            <View style={[styles.barFill, { width: `${pct * 100}%`, backgroundColor: accent }]} />
                          </View>
                        </View>
                      </Pressable>
                    );
                  })}
                </Glass>
              </Section>
            ) : null}

            {/* Top Artists */}
            {data.top_artists.length > 0 ? (
              <Section title={t('stats.topArtists')}>
                <Glass style={styles.listCard}>
                  {data.top_artists.slice(0, 8).map((a, idx) => {
                    const maxMin = Math.max(0.1, data.top_artists[0].minutes);
                    const pct = Math.max(0.06, a.minutes / maxMin);
                    return (
                      <View
                        key={a.artist}
                        style={[styles.rankRow, idx < Math.min(8, data.top_artists.length) - 1 && styles.rowBorder]}
                      >
                        <Text style={[styles.rankNum, idx === 0 && { color: accent }]}>{idx + 1}</Text>
                        <Cover path={a.cover_url} size={44} round />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={styles.rowTitle}>
                            {a.artist}
                          </Text>
                          <Text numberOfLines={1} style={styles.rowSub}>
                            {formatMinutes(a.minutes, t)} · {t('stats.playsCount', { count: a.plays })} · {a.share_pct}%
                          </Text>
                          <View style={styles.barTrack}>
                            <View style={[styles.barFill, { width: `${pct * 100}%`, backgroundColor: accent }]} />
                          </View>
                        </View>
                      </View>
                    );
                  })}
                </Glass>
              </Section>
            ) : null}

            {/* Top Albums */}
            {data.top_albums.length > 0 ? (
              <Section title={t('stats.topAlbums')}>
                <FlatList
                  horizontal
                  data={data.top_albums}
                  keyExtractor={(item) => `${item.artist}|${item.album}`}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.albumShelf}
                  renderItem={({ item }) => (
                    <View style={styles.albumTile}>
                      <Cover path={item.cover_url} size={132} />
                      <Text numberOfLines={1} style={styles.albumName}>
                        {item.album}
                      </Text>
                      <Text numberOfLines={1} style={styles.albumArtist}>
                        {item.artist}
                      </Text>
                      <Text numberOfLines={1} style={[styles.albumMeta, { color: accent }]}>
                        {formatMinutes(item.minutes, t)}
                      </Text>
                    </View>
                  )}
                />
              </Section>
            ) : null}

            {/* Habits */}
            <Section title={t('stats.habits')}>
              <Glass style={styles.habitsCard}>
                <View style={styles.habitTopRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.habitLabel}>{t('stats.listenerType')}</Text>
                    <Text style={[styles.habitBig, { color: accent }]}>{t(`stats.tod.${data.habits.dominant_period}`)}</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end' }}>
                    <Text style={styles.habitLabel}>{t('stats.favoriteDay')}</Text>
                    <Text style={styles.habitBig}>{longWeekdayLabel(data.habits.top_weekday, i18n.language)}</Text>
                  </View>
                </View>

                {/* Time-of-day stacked bar */}
                <View style={styles.todBar}>
                  {TOD_ORDER.map((k, i) => {
                    const pct = data.habits.time_of_day[k]?.pct ?? 0;
                    if (!pct) return null;
                    const alpha = [0.45, 0.65, 0.9, 0.3][i];
                    return <View key={k} style={{ flex: pct, backgroundColor: withAlpha(accent, alpha) }} />;
                  })}
                </View>
                <View style={styles.todLegend}>
                  {TOD_ORDER.map((k) => (
                    <View key={k} style={styles.todItem}>
                      <Text style={styles.todName}>{t(`stats.todShort.${k}`)}</Text>
                      <Text style={styles.todPct}>{data.habits.time_of_day[k]?.pct ?? 0}%</Text>
                    </View>
                  ))}
                </View>

                {/* Weekday mini bars */}
                <View style={styles.weekdayRow}>
                  {data.habits.weekdays.map((wd) => {
                    const max = Math.max(0.1, ...data.habits.weekdays.map((w) => w.minutes));
                    const h = Math.max(4, Math.round((wd.minutes / max) * 44));
                    const isTop = wd.day === data.habits.top_weekday && wd.minutes > 0;
                    return (
                      <View key={wd.day} style={styles.weekdayCol}>
                        <View style={styles.weekdayBarSlot}>
                          <View
                            style={[
                              styles.weekdayBar,
                              { height: h, backgroundColor: isTop ? accent : withAlpha(accent, 0.35) },
                            ]}
                          />
                        </View>
                        <Text style={[styles.weekdayLbl, isTop && { color: colors.text, fontWeight: '700' }]}>
                          {shortWeekdayLabel(wd.day, i18n.language).slice(0, 3)}
                        </Text>
                      </View>
                    );
                  })}
                </View>

                <View style={styles.habitFooter}>
                  <Text style={styles.habitFact}>{t('stats.completionRate', { pct: data.summary.completion_rate })}</Text>
                  <Text style={styles.habitFact}>
                    {t('stats.offlineSplit', { offline: data.summary.offline_plays, stream: data.summary.stream_plays })}
                  </Text>
                </View>

                {data.habits.binge_track ? (
                  <View style={styles.bingeBox}>
                    <Cover path={data.habits.binge_track.cover_url} size={40} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.habitLabel}>{t('stats.bingeLabel')}</Text>
                      <Text numberOfLines={1} style={styles.rowTitle}>
                        {data.habits.binge_track.title}
                      </Text>
                      <Text numberOfLines={1} style={styles.rowSub}>
                        {t('stats.bingeDetail', {
                          count: data.habits.binge_track.plays,
                          date: formatIsoDate(data.habits.binge_track.date, i18n.language),
                        })}
                      </Text>
                    </View>
                  </View>
                ) : null}
              </Glass>
            </Section>

            <AccentButton
              label={period === 'year' ? t('stats.openWrappedYear', { year }) : t('stats.openWrapped')}
              icon="sparkles-outline"
              onPress={openWrapped}
              style={{ marginTop: 22 }}
            />
          </>
        )}
      </ScrollView>
    </View>
  );
}

function TimelineChart({ buckets, accent, locale }: { buckets: ListeningStats['timeline']; accent: string; locale: string }) {
  const maxMin = Math.max(0.1, ...buckets.map((b) => b.minutes));
  const peakIdx = buckets.reduce((best, b, i) => (b.minutes > buckets[best].minutes ? i : best), 0);
  const labelEvery = buckets.length > 14 ? 5 : 1;

  return (
    <View style={styles.chartWrap}>
      <View style={styles.chartBars}>
        {buckets.map((b, i) => {
          const h = b.minutes > 0 ? Math.max(4, Math.round((b.minutes / maxMin) * 92)) : 2;
          const isPeak = i === peakIdx && b.minutes > 0;
          let label = '';
          if (i % labelEvery === 0 || i === buckets.length - 1) {
            if (b.kind === 'month' && b.month) label = shortMonthLabel(b.month, locale).slice(0, 3);
            else if (b.kind === 'year' && b.year) label = String(b.year);
            else if (buckets.length <= 7 && b.weekday !== undefined) label = shortWeekdayLabel(b.weekday, locale).slice(0, 3);
            else if (b.day !== undefined) label = String(b.day);
          }
          return (
            <View key={b.key} style={styles.chartCol}>
              <View style={styles.chartBarSlot}>
                <View
                  style={[
                    styles.chartBar,
                    {
                      height: h,
                      backgroundColor: b.minutes > 0 ? (isPeak ? accent : withAlpha(accent, 0.45)) : 'rgba(255,255,255,0.1)',
                    },
                  ]}
                />
              </View>
              <Text numberOfLines={1} style={[styles.chartLbl, isPeak && { color: colors.text, fontWeight: '700' }]}>
                {label}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 22 }}>
      <View style={styles.sectionHead}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {action}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 140 },
  segment: { flexDirection: 'row', padding: 4, borderRadius: 14, gap: 4 },
  segBtn: { flex: 1, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'transparent' },
  segText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  yearRow: { gap: 8, paddingTop: 10 },
  yearChip: { paddingHorizontal: 14, height: 30, borderRadius: 15, justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.glassBorder, backgroundColor: colors.glassFill },
  yearText: { color: colors.textSecondary, fontSize: 13, fontWeight: '600' },
  wrappedBanner: { marginTop: 16, borderRadius: 18, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.glassBorder },
  wrappedGradient: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 },
  wrappedKicker: { color: colors.textSecondary, fontSize: 11, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase' },
  wrappedTitle: { color: colors.text, fontSize: 19, fontWeight: '800', marginTop: 2 },
  wrappedSub: { color: colors.textSecondary, fontSize: 13, marginTop: 2 },
  wrappedPlay: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  kpiCard: { width: '48.4%', borderRadius: 16, padding: 14 },
  kpiLabel: { color: colors.textSecondary, fontSize: 12, fontWeight: '600' },
  kpiValue: { color: colors.text, fontSize: 24, fontWeight: '800', marginTop: 4, fontVariant: ['tabular-nums'] },
  kpiMeta: { color: colors.textTertiary, fontSize: 12, marginTop: 3 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10, paddingHorizontal: 2 },
  sectionTitle: { color: colors.text, fontSize: 20, fontWeight: '700' },
  sectionAction: { fontSize: 14, fontWeight: '600' },
  chartCard: { borderRadius: 16, padding: 14 },
  chartWrap: { paddingTop: 4 },
  chartBars: { flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 112 },
  chartCol: { flex: 1, alignItems: 'center' },
  chartBarSlot: { height: 92, justifyContent: 'flex-end', width: '100%', alignItems: 'center' },
  chartBar: { width: '75%', maxWidth: 16, borderRadius: 4 },
  chartLbl: { color: colors.textTertiary, fontSize: 10, marginTop: 5, fontVariant: ['tabular-nums'] },
  chartFoot: { color: colors.textSecondary, fontSize: 12, marginTop: 10 },
  listCard: { borderRadius: 16, overflow: 'hidden' },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  rowBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
  pressed: { backgroundColor: 'rgba(255,255,255,0.06)' },
  rankNum: { width: 22, textAlign: 'center', color: colors.textSecondary, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  rowTitle: { color: colors.text, fontSize: 15, fontWeight: '600' },
  rowSub: { color: colors.textSecondary, fontSize: 12, marginTop: 1 },
  barTrack: { height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.08)', marginTop: 6, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 2 },
  albumShelf: { gap: 12 },
  albumTile: { width: 132 },
  albumName: { color: colors.text, fontSize: 14, fontWeight: '600', marginTop: 6 },
  albumArtist: { color: colors.textSecondary, fontSize: 12, marginTop: 1 },
  albumMeta: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  habitsCard: { borderRadius: 16, padding: 16, gap: 14 },
  habitTopRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  habitLabel: { color: colors.textSecondary, fontSize: 12, fontWeight: '600' },
  habitBig: { color: colors.text, fontSize: 18, fontWeight: '800', marginTop: 2 },
  todBar: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.08)', gap: 2 },
  todLegend: { flexDirection: 'row', justifyContent: 'space-between' },
  todItem: { alignItems: 'center' },
  todName: { color: colors.textTertiary, fontSize: 11 },
  todPct: { color: colors.text, fontSize: 13, fontWeight: '700', marginTop: 1, fontVariant: ['tabular-nums'] },
  weekdayRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 6, paddingTop: 4 },
  weekdayCol: { flex: 1, alignItems: 'center' },
  weekdayBarSlot: { height: 48, justifyContent: 'flex-end', width: '100%', alignItems: 'center' },
  weekdayBar: { width: 16, borderRadius: 4 },
  weekdayLbl: { color: colors.textTertiary, fontSize: 11, marginTop: 4 },
  habitFooter: { flexDirection: 'row', justifyContent: 'space-between', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline, paddingTop: 10 },
  habitFact: { color: colors.textSecondary, fontSize: 12 },
  bingeBox: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
});
