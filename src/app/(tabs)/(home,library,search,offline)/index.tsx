import { ReplayLink } from '@/components/ReplayLink';
import { readKey, writeKey } from '@/lib/keychain';
import { LinearGradient } from 'expo-linear-gradient';
import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CatalogRow } from '@/components/CatalogRow';
import { Cover, coverCandidateUrls } from '@/components/Cover';
import { ContextMenu } from '@/components/Menu';
import { Symbol } from '@/components/Symbol';
import { trackMenuItems } from '@/components/TrackRow';
import { TabHeader, TopFade } from '@/components/TabHeader';
import { Glass, Loading, OfflineState } from '@/components/ui';
import { albumCoverPath, authHeaders } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { tap } from '@/lib/haptics';
import { localCoverUri, useOffline } from '@/lib/offline';
import { usePlayer } from '@/lib/player';
import { byLastPlayed, usePlaylists } from '@/lib/playlists';
import { useRequests } from '@/lib/requests';
import { formatMinutes, wrappedSpotlightYear, type ListeningStats } from '@/lib/stats';
import { colors, useAccent, withAlpha } from '@/lib/theme';
import type { CatalogTrack, LibraryTrack, Playlist } from '@/lib/types';
import { useApi } from '@/lib/useApi';

/** A row of `/api/history/plays`. */
type Play = {
  id: number;
  track_id: string;
  title: string;
  artist: string;
  album: string;
  source: string;
  duration: number;
  cover_url: string;
};

const JELLYFIN_ID = /^[0-9a-f]{32}$/;
const TILE = 148;

export default function Home() {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const unreachable = useAuth((s) => s.unreachable);
  const isGuest = useAuth((s) => !!s.user?.is_guest);
  const tzOffset = useMemo(() => new Date().getTimezoneOffset(), []);
  const spotlightYear = useMemo(() => wrappedSpotlightYear(), []);
  const opened = useRef<string | null>(null);
  const account = useAuth((s) => s.user?.id);
  const replayKey = account && spotlightYear ? `replay.${account}.${spotlightYear}` : null;
  const [visibleReplay, setVisibleReplay] = useState<string | null>(null);
  useEffect(() => {
    if (!replayKey) return;
    let active = true;
    readKey(replayKey).then((seen) => {
      if (active) setVisibleReplay(seen ? null : replayKey);
    }).catch(() => {});
    return () => { active = false; };
  }, [replayKey]);
  // Keep the native source mounted until the return animation has landed.
  useFocusEffect(useCallback(() => {
    if (!replayKey || opened.current !== replayKey) return;
    const timeout = setTimeout(() => {
      opened.current = null;
      setVisibleReplay(null);
    }, 650);
    return () => clearTimeout(timeout);
  }, [replayKey]));
  const statsQuery = useMemo(() => ({ period: 'month', tz_offset: tzOffset }), [tzOffset]);
  const plays = useApi<Play[]>(unreachable || isGuest ? null : '/api/history/plays', { limit: 60 });
  const monthStats = useApi<ListeningStats>(unreachable || isGuest ? null : '/api/stats/listening', statsQuery);
  const playlists = useApi<Playlist[]>(unreachable || isGuest ? null : '/api/jellyfin/playlists');
  const picks = useApi<{ tracks: CatalogTrack[] }>(unreachable ? null : '/api/recommendations', { limit: 12 });
  const { jobs, request } = useRequests();
  const lastPlayed = usePlaylists((s) => s.lastPlayed);
  const shelfPlaylists = useMemo(() => byLastPlayed(playlists.data ?? [], lastPlayed), [playlists.data, lastPlayed]);

  // Library songs only (previews cannot be replayed), newest first, each song once.
  const recent = useMemo(() => {
    const seen = new Set<string>();
    const tracks: LibraryTrack[] = [];
    for (const play of plays.data ?? []) {
      if (play.source === 'preview' || !JELLYFIN_ID.test(play.track_id) || seen.has(play.track_id)) continue;
      seen.add(play.track_id);
      const saved = useOffline.getState().tracks[play.track_id];
      tracks.push({
        id: play.track_id,
        title: play.title,
        artist: play.artist,
        artist_id: saved?.artist_id ?? null,
        album: play.album,
        album_id: saved?.album_id ?? null,
        duration_sec: play.duration,
        stream_url: `/api/jellyfin/stream/${play.track_id}`,
        cover_url: play.cover_url || `/api/jellyfin/image/${play.track_id}`,
      });
      if (tracks.length >= 20) break;
    }
    return tracks;
  }, [plays.data]);

  const header = <Stack.Screen options={{ headerShown: false }} />;

  if (unreachable) {
    return (
      <View style={{ flex: 1 }}>
        {header}
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ flexGrow: 1 }}>
          <TabHeader title={t('tabs.home')} />
          <OfflineState />
        </ScrollView>
        <TopFade />
      </View>
    );
  }

  const loading = plays.loading || playlists.loading || picks.loading;
  const refresh = async () => {
    await Promise.all([plays.refresh(), monthStats.refresh(), playlists.refresh(), picks.refresh()]);
  };
  const statsSummary = monthStats.data?.summary;
  const topArtist = monthStats.data?.top_artists?.[0];
  const hasStats = !!statsSummary && statsSummary.total_plays > 0;

  return (
    <View style={{ flex: 1 }}>
      {header}
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: 140 }}
        refreshControl={<RefreshControl refreshing={plays.refreshing || picks.refreshing} onRefresh={refresh} tintColor={colors.textSecondary} />}
      >
        <TabHeader title={t('tabs.home')} />
        {loading && !recent.length && !picks.data ? (
          <View style={{ height: 300 }}>
            <Loading />
          </View>
        ) : null}

        {!isGuest && spotlightYear && hasStats && replayKey && visibleReplay === replayKey ? (
          <ReplayLink period="year" year={spotlightYear} onOpen={() => {
            opened.current = replayKey;
            writeKey(replayKey, 'seen').catch(() => {});
          }}>
            <Pressable collapsable={false} style={styles.spotlightCard}>
              <LinearGradient
                colors={[withAlpha(accent, 0.45), withAlpha(accent, 0.14)]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.spotlightGradient}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.spotlightKicker}>{t('stats.replayKicker')}</Text>
                  <Text style={styles.spotlightTitle}>{t('stats.yearEndTitle', { year: spotlightYear })}</Text>
                  <Text style={styles.spotlightSub}>{t('stats.replaySubtitle')}</Text>
                </View>
                <View style={[styles.spotlightPlay, { backgroundColor: accent }]}>
                  <Symbol name="play.fill" fallback="play" size={16} color="#fff" />
                </View>
              </LinearGradient>
            </Pressable>
          </ReplayLink>
        ) : null}

        {recent.length ? (
          <Shelf title={t('home.recent')}>
            <FlatList
              horizontal
              data={recent}
              keyExtractor={(item) => item.id}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.shelf}
              renderItem={({ item, index }) => (
                <RecentTrackTile track={item} onPress={() => usePlayer.getState().playTracks(recent, index)} />
              )}
            />
          </Shelf>
        ) : null}

        {!isGuest && hasStats ? (
          <Pressable
            onPress={() => {
              tap();
              router.push('/stats');
            }}
            style={({ pressed }) => [styles.statsCardWrap, pressed && { opacity: 0.8 }]}
          >
            <Glass style={styles.statsCard}>
              <View style={[styles.statsIcon, { backgroundColor: withAlpha(accent, 0.22) }]}>
                <Symbol name="chart.bar.fill" fallback="stats-chart" size={18} color={accent} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.statsTitle}>{t('stats.homeCardTitle')}</Text>
                <Text numberOfLines={1} style={styles.statsSub}>
                  {topArtist
                    ? t('stats.homeCardSummary', { time: formatMinutes(statsSummary.total_minutes, t), artist: topArtist.artist })
                    : formatMinutes(statsSummary.total_minutes, t)}
                </Text>
              </View>
              <Symbol name="chevron.right" fallback="chevron-forward" size={13} color={colors.textTertiary} />
            </Glass>
          </Pressable>
        ) : null}

        {playlists.data?.length ? (
          <Shelf title={t('home.playlists')}>
            <FlatList
              horizontal
              data={shelfPlaylists}
              keyExtractor={(item) => item.id}
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.shelf}
              renderItem={({ item }) => (
                <Tile
                  title={item.name}
                  sub={t('common.tracks', { count: item.track_count ?? 0 })}
                  cover={item.cover_url ?? `/api/jellyfin/image/${item.id}`}
                  onPress={() => router.push(`/playlist/${item.id}`)}
                />
              )}
            />
          </Shelf>
        ) : null}

        {picks.data?.tracks.length ? (
          <Shelf title={t('home.picks')}>
            {picks.data.tracks.map((track) => (
              <CatalogRow key={track.id} track={track} job={jobs[track.id]} onRequest={() => request(track)} />
            ))}
          </Shelf>
        ) : null}

        {!loading && !recent.length && !playlists.data?.length && !picks.data?.tracks.length ? (
          <Text style={styles.empty}>{t('home.empty')}</Text>
        ) : null}
      </ScrollView>
      <TopFade />
    </View>
  );
}

function Shelf({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 14 }}>
      <Text style={styles.shelfTitle}>{title}</Text>
      {children}
    </View>
  );
}

function RecentTrackTile({ track, onPress }: { track: LibraryTrack; onPress: () => void }) {
  const { t } = useTranslation();
  const offline = useOffline((s) => s.tracks[track.id]);
  const localCover = offline ? localCoverUri(offline) : null;
  const fallbackCover = albumCoverPath(track.album_id);
  return (
    <ContextMenu
      items={trackMenuItems(track, t)}
      previewTitle={track.title}
      previewSubtitle={track.artist}
      previewImages={coverCandidateUrls(track.cover_url, localCover, fallbackCover)}
      previewHeaders={authHeaders()}
      onPreviewPress={onPress}
    >
      <Tile title={track.title} sub={track.artist} cover={track.cover_url} local={localCover} fallback={fallbackCover} onPress={onPress} />
    </ContextMenu>
  );
}

function Tile({
  title,
  sub,
  cover,
  local,
  fallback,
  onPress,
}: {
  title: string;
  sub?: string;
  cover?: string | null;
  local?: string | null;
  fallback?: string | null;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => ({ width: TILE, opacity: pressed ? 0.75 : 1 })}>
      <Cover path={cover} local={local} fallback={fallback} size={TILE} />
      <Text numberOfLines={1} style={styles.tileTitle}>
        {title}
      </Text>
      {sub ? (
        <Text numberOfLines={1} style={styles.tileSub}>
          {sub}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  shelfTitle: { color: colors.text, fontSize: 22, fontWeight: '700', paddingHorizontal: 16, marginBottom: 10 },
  shelf: { paddingHorizontal: 16, gap: 14 },
  tileTitle: { color: colors.text, fontSize: 14, fontWeight: '600', marginTop: 8 },
  tileSub: { color: colors.textSecondary, fontSize: 13, marginTop: 1 },
  empty: { color: colors.textSecondary, fontSize: 15, textAlign: 'center', padding: 32 },
  spotlightCard: { marginHorizontal: 16, marginTop: 6, marginBottom: 6, borderRadius: 18, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.glassBorder },
  spotlightGradient: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 14 },
  spotlightKicker: { color: colors.textSecondary, fontSize: 11, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase' },
  spotlightTitle: { color: colors.text, fontSize: 18, fontWeight: '800', marginTop: 2 },
  spotlightSub: { color: colors.textSecondary, fontSize: 13, marginTop: 2 },
  spotlightPlay: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  statsCardWrap: { marginHorizontal: 16, marginTop: 18 },
  statsCard: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 16 },
  statsIcon: { width: 38, height: 38, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  statsTitle: { color: colors.text, fontSize: 15, fontWeight: '700' },
  statsSub: { color: colors.textSecondary, fontSize: 13, marginTop: 1 },
});
