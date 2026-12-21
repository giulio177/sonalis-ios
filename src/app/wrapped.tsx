import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { absoluteUrl, authHeaders } from '@/lib/api';
import { localAudioUri, useOffline } from '@/lib/offline';
import { LinearGradient } from 'expo-linear-gradient';
import { Link, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Animated, PanResponder, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Reanimated, { FadeIn, FadeInDown, FadeOut } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Cover } from '@/components/Cover';
import { Symbol } from '@/components/Symbol';
import { toast } from '@/components/Toast';
import { AccentButton, Backdrop, Glass } from '@/components/ui';
import { useArtworkColor } from '@/lib/artworkColor';
import { tap } from '@/lib/haptics';
import { pauseForPreview, usePlayer, type QueueItem } from '@/lib/player';
import {
  formatIsoDate,
  formatMinutes,
  isLibraryTrackId,
  longMonthLabel,
  longWeekdayLabel,
  saveTopPlaylist,
  statTrackToLibrary,
  type ListeningStats,
  type StatsPeriod,
} from '@/lib/stats';
import { colors, useAccent, withAlpha } from '@/lib/theme';
import { useApi } from '@/lib/useApi';

const SLIDE_MS = 6500;
type SlideKind = 'intro' | 'topTrack' | 'top5Tracks' | 'topArtist' | 'topAlbum' | 'habits' | 'summary';

/**
 * Full-screen Replay / Wrapped story presentation.
 * Auto-advances every 6.5 s (pauses on hold, stays on the summary slide), plays the #1 track in the background,
 * and lets the user save a Jellyfin playlist of their top tracks.
 */
export default function WrappedModal() {
  const { t, i18n } = useTranslation();
  const { accent } = useAccent();
  const { width } = useWindowDimensions();
  const params = useLocalSearchParams<{ period?: string; year?: string }>();
  const period: StatsPeriod =
    params.period === 'week' || params.period === 'month' || params.period === 'year' || params.period === 'all'
      ? params.period
      : 'year';
  const year = params.year ? parseInt(params.year, 10) || new Date().getFullYear() : new Date().getFullYear();
  const tzOffset = useMemo(() => new Date().getTimezoneOffset(), []);

  const query = useMemo(
    () => (period === 'year' ? { period, year, tz_offset: tzOffset } : { period, tz_offset: tzOffset }),
    [period, year, tzOffset],
  );
  const stats = useApi<ListeningStats>('/api/stats/listening', query);
  const data = stats.data;

  const [slide, setSlide] = useState(0);
  const [holding, setHolding] = useState(false);
  const [savingPlaylist, setSavingPlaylist] = useState(false);
  const [savedPlaylist, setSavedPlaylist] = useState(false);
  const soundtrack = useRef<AudioPlayer | null>(null);
  const [closing, setClosing] = useState(false);
  const close = useCallback(() => setClosing(true), []);
  useEffect(() => {
    if (!closing) return;
    soundtrack.current?.pause();
    router.back();
  }, [closing]);
  // On iOS 18+ UIKit owns the interactive zoom, including a cancelled swipe.
  const legacySwipe = useMemo(() => {
    if (Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) >= 18) return undefined;
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) => g.dy > 12 && g.dy > Math.abs(g.dx) * 1.4,
      onPanResponderGrant: () => setHolding(true),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 85 || (g.dy > 25 && g.vy > 0.6)) close();
        else setHolding(false);
      },
      onPanResponderTerminate: () => setHolding(false),
    }).panHandlers;
  }, [close]);
  const [playing, setPlaying] = useState(false);
  const songId = data?.top_tracks.find((tr) => isLibraryTrackId(tr.id))?.id;

  // Separate from the queue, lock screen, playback sync and listening tracker.
  useFocusEffect(useCallback(() => {
    if (!songId) return;
    const saved = useOffline.getState().tracks[songId];
    const audio = createAudioPlayer(saved ? localAudioUri(saved) : {
      uri: absoluteUrl(`/api/jellyfin/stream/${songId}`), headers: authHeaders(),
    }, { keepAudioSessionActive: true });
    soundtrack.current = audio;
    audio.loop = true;
    pauseForPreview();
    audio.play();
    setPlaying(true);
    return () => {
      soundtrack.current = null;
      audio.pause();
      audio.remove();
    };
  }, [songId]));

  const topTrack = data?.top_tracks[0];
  const topArtist = data?.top_artists[0];
  const topAlbum = data?.top_albums[0];

  const slides = useMemo<SlideKind[]>(() => {
    const list: SlideKind[] = ['intro'];
    if (topTrack) list.push('topTrack');
    if ((data?.top_tracks.length ?? 0) > 1) list.push('top5Tracks');
    if (topArtist) list.push('topArtist');
    if (topAlbum) list.push('topAlbum');
    list.push('habits', 'summary');
    return list;
  }, [data, topTrack, topArtist, topAlbum]);

  const currentSlide = slides[Math.min(slide, slides.length - 1)] ?? 'intro';
  const isLastSlide = slide >= slides.length - 1;

  // Extract a dynamic tint from the featured artwork of the active slide.
  const featuredItem = useMemo<QueueItem | undefined>(() => {
    if (!data) return undefined;
    const pick =
      currentSlide === 'topArtist' && topArtist
        ? { id: `art-${topArtist.artist}`, cover: topArtist.cover_url }
        : currentSlide === 'topAlbum' && topAlbum
          ? { id: `alb-${topAlbum.album}`, cover: topAlbum.cover_url }
          : topTrack
            ? { id: topTrack.id, cover: topTrack.cover_url }
            : null;
    if (!pick) return undefined;
    return {
      key: pick.id,
      id: pick.id,
      title: '',
      artist: '',
      album: '',
      duration: 0,
      cover: pick.cover,
      coverLocal: null,
      kind: 'library',
      order: 0,
    };
  }, [data, currentSlide, topArtist, topAlbum, topTrack]);
  const tint = useArtworkColor(featuredItem) ?? accent;

  // Story progress bar animation for slides 0..slides.length-2.
  const [progress] = useState(() => new Animated.Value(0));
  const remainingRef = useRef(SLIDE_MS);
  const startedAtRef = useRef(0);

  const goNext = useCallback(() => {
    setSlide((s) => (s < slides.length - 1 ? s + 1 : s));
  }, [slides.length]);

  const goPrev = useCallback(() => {
    setSlide((s) => (s > 0 ? s - 1 : 0));
  }, []);

  useEffect(() => {
    remainingRef.current = SLIDE_MS;
    progress.setValue(0);
  }, [slide, progress]);

  useEffect(() => {
    if (!data || closing || holding || isLastSlide) return;
    startedAtRef.current = Date.now();
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: remainingRef.current,
      useNativeDriver: false,
    });
    anim.start(({ finished }) => {
      if (finished) goNext();
    });
    return () => {
      anim.stop();
      remainingRef.current = Math.max(200, remainingRef.current - (Date.now() - startedAtRef.current));
    };
  }, [slide, data, closing, holding, isLastSlide, progress, goNext]);

  const periodLabel = period === 'year' ? String(year) : t(`stats.period.${period}`);

  const handleSavePlaylist = async () => {
    if (!data || savingPlaylist || savedPlaylist) return;
    setSavingPlaylist(true);
    try {
      const name = t('stats.topPlaylistName', { period: periodLabel });
      const created = await saveTopPlaylist(name, data.top_tracks);
      if (created) {
        setSavedPlaylist(true);
        toast(t('stats.playlistSaved', { name: created.name }));
      }
    } catch {
      toast(t('stats.playlistSaveFailed'));
    } finally {
      setSavingPlaylist(false);
    }
  };

  const handlePlayTop = () => {
    if (!data) return;
    const tracks = data.top_tracks.filter((tr) => isLibraryTrackId(tr.id)).map(statTrackToLibrary);
    if (!tracks.length) return;
    soundtrack.current?.pause();
    tap();
    usePlayer.getState().playTracks(tracks, 0);
    close();
  };

  const handleTap = (x: number) => {
    if (isLastSlide) return;
    tap();
    if (x < width * 0.35) goPrev();
    else goNext();
  };

  return (
    <Link.AppleZoomTarget>
      <View collapsable={false} pointerEvents={closing ? 'none' : 'auto'} {...legacySwipe} style={styles.screen}>
        <Backdrop />
        <Reanimated.View key={tint} entering={FadeIn.duration(500)} exiting={FadeOut.duration(500)} style={StyleSheet.absoluteFill} pointerEvents="none">
          <LinearGradient colors={[withAlpha(tint, 0.65), withAlpha(tint, 0.2), 'transparent']} locations={[0, 0.5, 0.92]} style={StyleSheet.absoluteFill} />
        </Reanimated.View>

        <SafeAreaView style={styles.safe}>
          {/* Top progress segments */}
          <View style={styles.bars}>
            {slides.map((kind, i) => (
              <View key={kind} style={styles.barBg}>
                {i < slide ? (
                  <View style={[styles.barFg, { width: '100%' }]} />
                ) : i === slide ? (
                  isLastSlide ? (
                    <View style={[styles.barFg, { width: '100%' }]} />
                  ) : (
                    <Animated.View
                      style={[
                        styles.barFg,
                        { width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) },
                      ]}
                    />
                  )
                ) : null}
              </View>
            ))}
          </View>

          {/* Top header with audio toggle and close */}
          <View style={styles.topRow}>
            <Text style={styles.badge}>SONALIS REPLAY · {periodLabel.toUpperCase()}</Text>
            <View style={styles.topActions}>
              {songId ? (
                <Pressable
                  onPress={() => {
                    tap();
                    if (playing) soundtrack.current?.pause();
                    else soundtrack.current?.play();
                    setPlaying(!playing);
                  }}
                  hitSlop={10}
                  style={styles.iconBtn}
                  accessibilityLabel={playing ? t('player.pause') : t('player.play')}
                >
                  <Symbol name={playing ? 'speaker.wave.2.fill' : 'speaker.slash.fill'} fallback={playing ? 'volume-high' : 'volume-mute'} size={16} color={colors.text} />
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => {
                  tap();
                  close();
                }}
                hitSlop={10}
                style={styles.iconBtn}
                accessibilityLabel={t('common.close')}
              >
                <Symbol name="xmark" fallback="close" size={16} color={colors.text} />
              </Pressable>
            </View>
          </View>

          {stats.loading && !data ? (
            <View style={styles.center}>
              <ActivityIndicator color={colors.text} size="large" />
            </View>
          ) : !data || data.summary.total_plays === 0 ? (
            <View style={styles.center}>
              <Text style={styles.heroSub}>{t('stats.emptyBody')}</Text>
            </View>
          ) : (
            <Pressable
              style={styles.stage}
              onPress={(e) => handleTap(e.nativeEvent.locationX)}
              onLongPress={() => setHolding(true)}
              onPressOut={() => setHolding(false)}
              delayLongPress={180}
            >
              {currentSlide === 'intro' ? (
                <Reanimated.View key="s0" entering={FadeInDown.duration(420)} style={styles.slideBox}>
                  <Text style={styles.kicker}>{t('wrapped.introKicker', { period: periodLabel })}</Text>
                  <Text style={styles.giantNumber} adjustsFontSizeToFit numberOfLines={1}>
                    {data.summary.total_minutes.toLocaleString(i18n.language)}
                  </Text>
                  <Text style={styles.giantUnit}>{t('wrapped.minutesListened')}</Text>
                  <Text style={styles.heroSub}>
                    {t('wrapped.introSummary', {
                      plays: data.summary.total_plays,
                      artists: data.summary.unique_artists,
                      days: data.summary.active_days,
                    })}
                  </Text>
                </Reanimated.View>
              ) : currentSlide === 'topTrack' && topTrack ? (
                <Reanimated.View key="s1" entering={FadeInDown.duration(420)} style={styles.slideBox}>
                  <Text style={styles.kicker}>{t('wrapped.topSongKicker')}</Text>
                  <View style={styles.coverShadow}>
                    <Cover path={topTrack.cover_url} size={230} shadow />
                  </View>
                  <Text style={styles.bigTitle} numberOfLines={2}>
                    {topTrack.title}
                  </Text>
                  <Text style={styles.bigArtist} numberOfLines={1}>
                    {topTrack.artist}
                  </Text>
                  <Glass style={styles.statPill}>
                    <Text style={styles.statPillText}>
                      {t('stats.playsCount', { count: topTrack.plays })} · {formatMinutes(topTrack.minutes, t)}
                    </Text>
                  </Glass>
                  {topTrack.peak_day && topTrack.peak_day_plays > 1 ? (
                    <Text style={styles.footnote}>
                      {t('wrapped.songPeakDay', {
                        count: topTrack.peak_day_plays,
                        date: formatIsoDate(topTrack.peak_day, i18n.language),
                      })}
                    </Text>
                  ) : null}
                </Reanimated.View>
              ) : currentSlide === 'top5Tracks' ? (
                <Reanimated.View key="s2" entering={FadeInDown.duration(420)} style={styles.slideListBox}>
                  <Text style={styles.kicker}>{t('wrapped.top5Songs')}</Text>
                  <Glass style={styles.storyCard}>
                    {data.top_tracks.slice(0, 5).map((tr, i) => (
                      <View key={tr.id} style={[styles.storyRow, i < Math.min(5, data.top_tracks.length) - 1 && styles.storyBorder]}>
                        <Text style={[styles.storyRank, i === 0 && { color: accent }]}>{i + 1}</Text>
                        <Cover path={tr.cover_url} size={46} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={styles.storyRowTitle}>
                            {tr.title}
                          </Text>
                          <Text numberOfLines={1} style={styles.storyRowSub}>
                            {tr.artist} · {t('stats.playsCount', { count: tr.plays })}
                          </Text>
                        </View>
                      </View>
                    ))}
                  </Glass>
                </Reanimated.View>
              ) : currentSlide === 'topArtist' && topArtist ? (
                <Reanimated.View key="s3" entering={FadeInDown.duration(420)} style={styles.slideBox}>
                  <Text style={styles.kicker}>{t('wrapped.topArtistKicker')}</Text>
                  <View style={styles.coverShadow}>
                    <Cover path={topArtist.cover_url} size={184} round shadow />
                  </View>
                  <Text style={styles.bigTitle} numberOfLines={2}>
                    {topArtist.artist}
                  </Text>
                  <Text style={styles.heroSub}>
                    {t('wrapped.topArtistDetail', {
                      time: formatMinutes(topArtist.minutes, t),
                      pct: topArtist.share_pct,
                    })}
                  </Text>
                  {data.top_artists.length > 1 ? (
                    <Glass style={[styles.storyCard, { width: '100%', marginTop: 18 }]}>
                      {data.top_artists.slice(1, 5).map((a, i) => (
                        <View key={a.artist} style={[styles.compactRow, i < Math.min(4, data.top_artists.length - 1) - 1 && styles.storyBorder]}>
                          <Text style={styles.compactRank}>{i + 2}</Text>
                          <Text numberOfLines={1} style={styles.compactName}>
                            {a.artist}
                          </Text>
                          <Text style={styles.compactVal}>{formatMinutes(a.minutes, t)}</Text>
                        </View>
                      ))}
                    </Glass>
                  ) : null}
                </Reanimated.View>
              ) : currentSlide === 'topAlbum' && topAlbum ? (
                <Reanimated.View key="s4" entering={FadeInDown.duration(420)} style={styles.slideBox}>
                  <Text style={styles.kicker}>{t('wrapped.topAlbumKicker')}</Text>
                  <View style={styles.coverShadow}>
                    <Cover path={topAlbum.cover_url} size={210} shadow />
                  </View>
                  <Text style={styles.bigTitle} numberOfLines={2}>
                    {topAlbum.album}
                  </Text>
                  <Text style={styles.bigArtist} numberOfLines={1}>
                    {topAlbum.artist}
                  </Text>
                  <Glass style={styles.statPill}>
                    <Text style={styles.statPillText}>
                      {formatMinutes(topAlbum.minutes, t)} · {t('stats.playsCount', { count: topAlbum.plays })}
                    </Text>
                  </Glass>
                </Reanimated.View>
              ) : currentSlide === 'habits' ? (
                <Reanimated.View key="s5" entering={FadeInDown.duration(420)} style={styles.slideListBox}>
                  <Text style={styles.kicker}>{t('wrapped.habitsKicker')}</Text>
                  <Text style={styles.bigTitle}>{t(`stats.tod.${data.habits.dominant_period}`)}</Text>
                  <Glass style={[styles.storyCard, { marginTop: 20 }]}>
                    <HabitLine label={t('stats.favoriteDay')} value={longWeekdayLabel(data.habits.top_weekday, i18n.language)} />
                    <HabitLine label={t('stats.kpiStreak')} value={t('stats.daysShort', { count: data.summary.longest_streak_days })} />
                    {data.habits.peak_month ? (
                      <HabitLine
                        label={t('wrapped.peakMonth')}
                        value={`${longMonthLabel(data.habits.peak_month.month, i18n.language)} (${formatMinutes(data.habits.peak_month.minutes, t)})`}
                      />
                    ) : null}
                    <HabitLine label={t('wrapped.completion')} value={`${data.summary.completion_rate}%`} last />
                  </Glass>
                </Reanimated.View>
              ) : (
                <Reanimated.View key="s6" entering={FadeInDown.duration(420)} style={styles.slideListBox}>
                  <Text style={styles.kicker}>{t('wrapped.summaryKicker', { period: periodLabel })}</Text>
                  <Glass style={styles.summaryCard}>
                    <View style={styles.summaryHeader}>
                      {topTrack ? <Cover path={topTrack.cover_url} size={64} /> : null}
                      <View style={{ flex: 1 }}>
                        <Text style={styles.summaryMinutes}>{formatMinutes(data.summary.total_minutes, t)}</Text>
                        <Text style={styles.summarySub}>
                          {t('stats.playsCount', { count: data.summary.total_plays })} · {t('stats.uniqueArtistsShort', { count: data.summary.unique_artists })}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.summaryCols}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.summaryColHead}>{t('stats.topTracks')}</Text>
                        {data.top_tracks.slice(0, 5).map((tr, i) => (
                          <Text key={tr.id} numberOfLines={1} style={styles.summaryItem}>
                            {i + 1}. {tr.title}
                          </Text>
                        ))}
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.summaryColHead}>{t('stats.topArtists')}</Text>
                        {data.top_artists.slice(0, 5).map((a, i) => (
                          <Text key={a.artist} numberOfLines={1} style={styles.summaryItem}>
                            {i + 1}. {a.artist}
                          </Text>
                        ))}
                      </View>
                    </View>
                  </Glass>

                  <View style={styles.finalActions}>
                    <AccentButton label={t('stats.playTop')} icon="play" onPress={handlePlayTop} />
                    <AccentButton
                      label={savedPlaylist ? t('stats.playlistSavedShort') : t('stats.saveTopPlaylist', { period: periodLabel })}
                      icon={savedPlaylist ? 'checkmark' : 'add-circle-outline'}
                      variant="glass"
                      loading={savingPlaylist}
                      disabled={savedPlaylist}
                      onPress={handleSavePlaylist}
                    />
                    <Pressable onPress={() => setSlide(0)} style={styles.replayAgain}>
                      <Text style={styles.replayAgainText}>{t('wrapped.watchAgain')}</Text>
                    </Pressable>
                  </View>
                </Reanimated.View>
              )}
            </Pressable>
          )}

          {data && data.summary.total_plays > 0 && !isLastSlide ? (
            <Text style={styles.tapHint}>{t('wrapped.tapHint')}</Text>
          ) : null}
        </SafeAreaView>
      </View>
    </Link.AppleZoomTarget>
  );
}

function HabitLine({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <View style={[styles.compactRow, !last && styles.storyBorder]}>
      <Text style={styles.habitLineLbl}>{label}</Text>
      <Text style={styles.habitLineVal}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  safe: { flex: 1, paddingHorizontal: 22 },
  bars: { flexDirection: 'row', gap: 5, marginTop: 8 },
  barBg: { flex: 1, height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.22)', overflow: 'hidden' },
  barFg: { height: '100%', backgroundColor: '#fff', borderRadius: 2 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 },
  badge: { color: 'rgba(255,255,255,0.8)', fontSize: 12, fontWeight: '800', letterSpacing: 1 },
  topActions: { flexDirection: 'row', gap: 8 },
  iconBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  stage: { flex: 1, justifyContent: 'center' },
  slideBox: { alignItems: 'center', gap: 10 },
  slideListBox: { width: '100%', gap: 10 },
  kicker: { color: 'rgba(255,255,255,0.75)', fontSize: 13, fontWeight: '700', letterSpacing: 0.9, textTransform: 'uppercase', textAlign: 'center' },
  giantNumber: { color: '#fff', fontSize: 78, fontWeight: '900', fontVariant: ['tabular-nums'], lineHeight: 84 },
  giantUnit: { color: '#fff', fontSize: 22, fontWeight: '700', marginTop: -4 },
  heroSub: { color: 'rgba(255,255,255,0.82)', fontSize: 16, textAlign: 'center', lineHeight: 23, paddingHorizontal: 10 },
  coverShadow: { marginVertical: 14 },
  bigTitle: { color: '#fff', fontSize: 28, fontWeight: '800', textAlign: 'center' },
  bigArtist: { color: 'rgba(255,255,255,0.78)', fontSize: 19, fontWeight: '600', textAlign: 'center' },
  statPill: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, marginTop: 8 },
  statPillText: { color: '#fff', fontSize: 14, fontWeight: '700' },
  footnote: { color: 'rgba(255,255,255,0.7)', fontSize: 13, textAlign: 'center', marginTop: 4 },
  storyCard: { borderRadius: 18, overflow: 'hidden' },
  storyRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 11 },
  storyBorder: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
  storyRank: { width: 22, textAlign: 'center', color: colors.textSecondary, fontSize: 17, fontWeight: '800' },
  storyRowTitle: { color: '#fff', fontSize: 16, fontWeight: '700' },
  storyRowSub: { color: 'rgba(255,255,255,0.72)', fontSize: 13, marginTop: 1 },
  compactRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 11, gap: 10 },
  compactRank: { width: 20, color: colors.textSecondary, fontSize: 14, fontWeight: '700' },
  compactName: { flex: 1, color: '#fff', fontSize: 15, fontWeight: '600' },
  compactVal: { color: 'rgba(255,255,255,0.7)', fontSize: 13, fontWeight: '600' },
  habitLineLbl: { color: 'rgba(255,255,255,0.72)', fontSize: 15 },
  habitLineVal: { color: '#fff', fontSize: 16, fontWeight: '700' },
  summaryCard: { borderRadius: 20, padding: 18, gap: 16 },
  summaryHeader: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  summaryMinutes: { color: '#fff', fontSize: 26, fontWeight: '900' },
  summarySub: { color: 'rgba(255,255,255,0.75)', fontSize: 13, marginTop: 2 },
  summaryCols: { flexDirection: 'row', gap: 14 },
  summaryColHead: { color: 'rgba(255,255,255,0.65)', fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.7, marginBottom: 6 },
  summaryItem: { color: '#fff', fontSize: 13, fontWeight: '600', marginBottom: 4 },
  finalActions: { gap: 10, marginTop: 14 },
  replayAgain: { alignItems: 'center', paddingVertical: 8 },
  replayAgainText: { color: 'rgba(255,255,255,0.75)', fontSize: 14, fontWeight: '600' },
  tapHint: { color: 'rgba(255,255,255,0.45)', fontSize: 12, textAlign: 'center', marginBottom: 10 },
});
