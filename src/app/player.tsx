import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Animated,
  FlatList,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Reanimated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Cover, coverCandidateUrls } from '@/components/Cover';
import { ContextMenu, Menu, showActionSheet, type MenuItem } from '@/components/Menu';
import { useZoomScroll, ZoomSurface } from '@/components/ZoomSurface';
import { SwipeArea } from '@/components/SwipeArea';
import { trackMenuItems } from '@/components/TrackRow';
import { useTrackSwipe } from '@/components/useTrackSwipe';
import { Symbol } from '@/components/Symbol';
import { Backdrop } from '@/components/ui';
import { albumCoverPath, authHeaders } from '@/lib/api';
import { useArtworkColor } from '@/lib/artworkColor';
import { useAuth } from '@/lib/auth';
import { formatTime } from '@/lib/format';
import { tap } from '@/lib/haptics';
import { openTrackArtist } from '@/lib/locate';
import { parseLrc, useLyrics, type LyricLine } from '@/lib/lyrics';
import { localCoverUri, useOffline } from '@/lib/offline';
import { playHere, useConnect } from '@/lib/connect';
import { useCurrentItem, useLocalHistory, usePlayer, type QueueItem } from '@/lib/player';
import { useSleepTimer } from '@/lib/sleepTimer';
import { colors, useAccent, withAlpha } from '@/lib/theme';
import type { LibraryTrack } from '@/lib/types';
import { useApi } from '@/lib/useApi';
import { RoutePickerView, ScrubberView, SystemVolumeView } from '../../modules/system-audio';

type Panel = 'cover' | 'lyrics' | 'queue';

/** Full screen player, laid out like Apple Music: artwork, title, thin scrubber, controls, volume, and three buttons. */
export default function Player() {
  const { t } = useTranslation();
  const item = useCurrentItem();
  const { accent } = useAccent();
  const [panel, setPanel] = useState<Panel>('cover');
  // The artwork's own color tints the background (the accent until it is read).
  const tint = useArtworkColor(item) ?? accent;

  useEffect(() => {
    if (!item) router.back();
  }, [item]);

  if (!item) return null;

  return (
    <ZoomSurface destination="player">
      {(close) => (
        <>
          <Backdrop />
          <Reanimated.View key={tint} entering={FadeIn.duration(450)} exiting={FadeOut.duration(450)} style={StyleSheet.absoluteFill} pointerEvents="none">
            <LinearGradient colors={[withAlpha(tint, 0.5), withAlpha(tint, 0.16), 'transparent']} locations={[0, 0.45, 0.85]} style={StyleSheet.absoluteFill} />
          </Reanimated.View>
          <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
            <Pressable onPress={close} accessibilityRole="button" accessibilityLabel={t('common.close')} hitSlop={10}>
              <View style={styles.grabber} />
            </Pressable>
            {panel === 'cover' ? (
              <>
                <CoverPanel item={item} />
                <TitleRow item={item} />
              </>
            ) : (
              <>
                <CompactHeader item={item} />
                {panel === 'queue' ? <QueuePanel /> : <LyricsPanel item={item} />}
              </>
            )}
            <Scrubber />
            <Controls />
            <OutputRow />
            <BottomBar panel={panel} onChange={setPanel} />
          </SafeAreaView>
        </>
      )}
    </ZoomSurface>
  );
}

/** Leaves the modal, then opens a page in the current tab. */
function goTo(path: string) {
  router.back();
  setTimeout(() => router.push(path as never), 250);
}

/** Artwork; swipe left for the next song, right for the previous one. */
function CoverPanel({ item }: { item: QueueItem }) {
  const { width } = useWindowDimensions();
  const playing = usePlayer((s) => s.playing);
  const size = width - 56;
  const { x, handlers } = useTrackSwipe({ width, threshold: 80 });
  const [scale] = useState(() => new Animated.Value(playing ? 1 : 0.86));

  useEffect(() => {
    Animated.spring(scale, { toValue: playing ? 1 : 0.86, useNativeDriver: true, bounciness: 6 }).start();
  }, [playing, scale]);

  return (
    <SwipeArea style={styles.coverWrap} {...handlers}>
      <Animated.View style={{ transform: [{ translateX: x }, { scale }] }}>
        <Cover path={item.cover} local={item.coverLocal} fallback={item.coverFallback} size={size} shadow />
      </Animated.View>
    </SwipeArea>
  );
}

function openArtistFromPlayer(item: QueueItem) {
  if (item.kind !== 'library') return;
  tap();
  void openTrackArtist(
    item.library ?? { id: item.id, title: item.title, artist: item.artist, album: item.album, album_id: item.albumId, artist_id: item.artistId },
    goTo,
  );
}

function TitleRow({ item }: { item: QueueItem }) {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const unreachable = useAuth((s) => s.unreachable);
  const canOpenArtist = item.kind === 'library' && (!!item.artistId || (!!item.artist && !unreachable));
  return (
    <View style={styles.info}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={styles.titleLine}>
          <Text numberOfLines={1} style={[styles.title, { flexShrink: 1 }]}>
            {item.title}
          </Text>
          <SleepBadge />
        </View>
        <Pressable
          disabled={!canOpenArtist}
          hitSlop={{ top: 4, bottom: 8, left: 0, right: 8 }}
          style={({ pressed }) => pressed && canOpenArtist && { opacity: 0.6 }}
          onPress={() => openArtistFromPlayer(item)}
        >
          <Text numberOfLines={1} style={styles.artist}>
            {item.artist}
          </Text>
        </Pressable>
      </View>
      {item.kind === 'preview' ? <Text style={[styles.previewTag, { color: accent, borderColor: accent }]}>{t('player.preview')}</Text> : null}
      <MoreButton item={item} />
    </View>
  );
}

/** Small moon next to the title while the sleep timer runs (set in the "..." menu). */
function SleepBadge() {
  const on = useSleepTimer((s) => s.endsAt !== null);
  return on ? <Symbol name="moon.fill" fallback="moon" size={14} color={colors.textSecondary} /> : null;
}

const SLEEP_CHOICES = [15, 30, 45, 60];

/** Sleep timer choices, as an action sheet opened from the "..." menu (the native menu has no submenus). */
function chooseSleepTimer(t: TFunction) {
  const { endsAt } = useSleepTimer.getState();
  const items: MenuItem[] = [
    ...SLEEP_CHOICES.map((minutes) => ({
      id: String(minutes),
      title: t('sleep.minutes', { count: minutes }),
      run: () => useSleepTimer.getState().set(minutes),
    })),
    { id: 'track', title: t('sleep.endOfSong'), run: () => useSleepTimer.getState().set('track') },
  ];
  if (endsAt !== null) items.push({ id: 'off', title: t('sleep.off'), destructive: true, run: () => useSleepTimer.getState().set(null) });
  showActionSheet(items, t('common.cancel'), t('sleep.title'));
}

function MoreButton({ item }: { item: QueueItem }) {
  const { t } = useTranslation();
  const sleepEnds = useSleepTimer((s) => s.endsAt);
  const sleepMinutes = useSleepTimer((s) => s.minutesLeft);
  // Rebuilt on open by the native menu; the download state is read when the item renders.
  const saved = useOffline((s) => !!s.tracks[item.id]);
  const canEditLyrics = useAuth((s) => s.status === 'signedIn' && !s.unreachable && !!s.user?.can_edit_lyrics);
  if (item.kind !== 'library' || !item.library) return null;
  const items = trackMenuItems(item.library, t, { queue: false, navigate: goTo, playlistId: item.playlistId });
  items.push({
    id: 'sleep',
    title:
      sleepEnds === null ? t('sleep.title') : sleepEnds === 'track' ? t('sleep.activeEndOfSong') : t('sleep.active', { count: sleepMinutes }),
    systemImage: sleepEnds === null ? 'moon.zzz' : 'moon.zzz.fill',
    group: 4,
    run: () => chooseSleepTimer(t),
  });
  if (canEditLyrics && /^[0-9a-f]{32}$/.test(item.id)) {
    items.push({
      id: 'editLyrics',
      title: t('lyricsEditor.menu'),
      systemImage: 'quote.bubble',
      group: 3,
      run: () => router.push({ pathname: '/lyrics-editor', params: { id: item.id, title: item.title } }),
    });
  }
  return (
    <Menu key={`${item.id}-${saved}-${sleepEnds === null ? 'off' : sleepEnds === 'track' ? 'track' : sleepMinutes}`} items={items} cancelLabel={t('common.cancel')} title={item.title} accessibilityLabel={t('common.more')} style={styles.more}>
      <Symbol name="ellipsis" fallback="ellipsis-horizontal" size={18} color={colors.text} />
    </Menu>
  );
}

/** Small artwork and title above the lyrics and the queue (the big artwork makes room for them). */
function CompactHeader({ item }: { item: QueueItem }) {
  const unreachable = useAuth((s) => s.unreachable);
  const canOpenArtist = item.kind === 'library' && (!!item.artistId || (!!item.artist && !unreachable));
  return (
    <View style={styles.compact}>
      <Cover path={item.cover} local={item.coverLocal} fallback={item.coverFallback} size={64} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={styles.compactTitle}>
          {item.title}
        </Text>
        <Pressable
          disabled={!canOpenArtist}
          hitSlop={{ top: 4, bottom: 8, left: 0, right: 8 }}
          style={({ pressed }) => pressed && canOpenArtist && { opacity: 0.6 }}
          onPress={() => openArtistFromPlayer(item)}
        >
          <Text numberOfLines={1} style={styles.compactArtist}>
            {item.artist}
          </Text>
        </Pressable>
      </View>
      <MoreButton item={item} />
    </View>
  );
}

function findCurrentLine(lines: LyricLine[], position: number) {
  let current = -1;
  for (let i = 0; i < lines.length && lines[i].time <= position + 0.3; i++) current = i;
  return current;
}

function LyricsPanel({ item }: { item: QueueItem }) {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const { lyrics, loading } = useLyrics(item);
  const synced = lyrics?.synced;
  const lines = useMemo(() => (synced ? parseLrc(synced) : []), [synced]);
  // Select only the active line index so 500 ms position ticks do not re-render the whole lyrics list.
  const current = usePlayer((s) => findCurrentLine(lines, s.position));
  const listRef = useRef<FlatList>(null);
  const currentRef = useRef(current);
  /** The user is scrolling the lyrics (or let go less than half a second ago): the list does not follow the song. */
  const browsing = useRef(false);
  const resyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The list has been placed on the current line since these lyrics loaded. */
  const placed = useRef(false);

  const scrollToCurrent = (animated: boolean) => {
    const index = currentRef.current;
    if (index >= 0) listRef.current?.scrollToIndex({ index, viewPosition: 0.35, animated });
    else listRef.current?.scrollToOffset({ offset: 0, animated });
  };

  useEffect(() => {
    placed.current = false;
  }, [lines]);

  useEffect(() => {
    currentRef.current = current;
    if (placed.current && !browsing.current && current >= 0) scrollToCurrent(true);
  }, [current]);

  useEffect(
    () => () => {
      if (resyncTimer.current) clearTimeout(resyncTimer.current);
    },
    [],
  );

  const startBrowsing = () => {
    browsing.current = true;
    if (resyncTimer.current) clearTimeout(resyncTimer.current);
    resyncTimer.current = null;
  };

  // Half a second after the finger lifts, the list goes back to the line being sung.
  const stopBrowsing = () => {
    if (resyncTimer.current) clearTimeout(resyncTimer.current);
    resyncTimer.current = setTimeout(() => {
      resyncTimer.current = null;
      browsing.current = false;
      scrollToCurrent(true);
    }, 500);
  };

  const plainScroll = useZoomScroll();
  const syncedScroll = useZoomScroll({
    onContentSizeChange: () => {
      if (placed.current || browsing.current) return;
      placed.current = true;
      scrollToCurrent(false);
    },
    onScrollBeginDrag: startBrowsing,
    onScrollEndDrag: stopBrowsing,
  });

  if (loading) {
    return (
      <View style={[styles.panel, { justifyContent: 'center' }]}>
        <ActivityIndicator color={colors.textSecondary} />
      </View>
    );
  }
  if (!lines.length && !lyrics?.plain) {
    return (
      <View style={[styles.panel, { justifyContent: 'center' }]}>
        <Text style={styles.empty}>{t('player.noLyrics')}</Text>
      </View>
    );
  }
  if (!lines.length) {
    return (
      <FlatList
        style={styles.panel}
        data={[lyrics!.plain!]}
        keyExtractor={() => 'plain'}
        renderItem={({ item: text }) => <Text style={styles.plainLyrics}>{text}</Text>}
        {...plainScroll}
      />
    );
  }
  return (
    <FlatList
      ref={listRef}
      style={styles.panel}
      data={lines}
      keyExtractor={(line, i) => `${i}:${line.time}`}
      contentContainerStyle={{ paddingVertical: 80 }}
      // Every line rendered at once, so the list can open on the current one instead of waiting for the next.
      initialNumToRender={lines.length}
      windowSize={41}
      onScrollToIndexFailed={(info) => {
        listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
        setTimeout(() => {
          if (!browsing.current) scrollToCurrent(false);
        }, 60);
      }}
      showsVerticalScrollIndicator={false}
      {...syncedScroll}
      renderItem={({ item: line, index }) => (
        <Pressable onPress={() => usePlayer.getState().seek(line.time)}>
          {line.text ? (
            <Text
            style={[
              styles.lyricLine,
              index === current ? { color: colors.text } : index < current ? { color: 'rgba(255,255,255,0.35)' } : null,
              index === current && { textShadowColor: withAlpha(accent, 0.8), textShadowRadius: 12 },
            ]}
          >
            {line.text}
            </Text>
          ) : (
            <LyricDots line={line} active={index === current} />
          )}
        </Pressable>
      )}
    />
  );
}

/**
 * Instrumental part: three dots that fill one after another over the part's duration (like the web app).
 * Position updates arrive every half second, so each dot eases to its next value over that time.
 */
function LyricDots({ line, active }: { line: LyricLine; active: boolean }) {
  const position = usePlayer((s) => (active ? s.position : 0));
  const [dots] = useState(() => [0, 1, 2].map(() => new Animated.Value(0)));
  const step = line.duration / 3;
  const elapsed = active ? position - line.time : 0;

  useEffect(() => {
    dots.forEach((dot, i) => {
      const target = active ? Math.min(1, Math.max(0, (elapsed + 0.5 - i * step) / step)) : 0;
      Animated.timing(dot, { toValue: target, duration: active ? 500 : 200, useNativeDriver: true }).start();
    });
  }, [dots, active, elapsed, step]);

  return (
    <View style={styles.dots}>
      {dots.map((dot, i) => (
        <View key={i} style={styles.dotSlot}>
          <View style={styles.dot} />
          <Animated.View
            style={[
              styles.dot,
              styles.dotFill,
              {
                opacity: dot,
                transform: [{ scale: dot.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.85, 1.3, 1.15] }) }],
              },
            ]}
          />
        </View>
      ))}
    </View>
  );
}

type HistoryPlay = {
  id: number;
  track_id: string;
  title: string;
  artist: string;
  album: string;
  source: string;
  duration: number;
  cover_url: string;
};

type QueueListRow =
  | { kind: 'header'; key: string; title: string }
  | { kind: 'history'; key: string; track: LibraryTrack; coverLocal: string | null; coverFallback: string | null; queueIndex?: number }
  | { kind: 'upcoming'; key: string; item: QueueItem; queueIndex: number }
  | { kind: 'empty'; key: string };

const QUEUE_HEADER_H = 34;
const QUEUE_ROW_H = 56;
const HISTORY_JELLYFIN_ID = /^[0-9a-f]{32}$/;

/**
 * Apple Music style queue: opens anchored on "Up Next", with hybrid History (played songs from the current
 * queue plus older recent plays from server/local history) sitting directly above it when scrolled up.
 */
function QueuePanel() {
  const { t } = useTranslation();
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const shuffle = usePlayer((s) => s.shuffle);
  const repeat = usePlayer((s) => s.repeat);
  const offlineTracks = useOffline((s) => s.tracks);
  const localHistory = useLocalHistory((s) => s.entries);
  const unreachable = useAuth((s) => s.unreachable);
  const isGuest = useAuth((s) => !!s.user?.is_guest);
  const serverPlays = useApi<HistoryPlay[]>(unreachable || isGuest ? null : '/api/history/plays', { limit: 40 });
  const listRef = useRef<FlatList<QueueListRow>>(null);
  const userScrolled = useRef(false);
  const queueScroll = useZoomScroll({
    onScrollBeginDrag: () => {
      userScrolled.current = true;
    },
  });

  const upcoming = useMemo(() => queue.slice(index + 1), [queue, index]);
  const currentId = queue[index]?.id;

  // Build hybrid history (oldest -> newest so the most recent track sits right above "Up Next").
  const historyRows = useMemo<Extract<QueueListRow, { kind: 'history' }>[]>(() => {
    const queuePlayed: Extract<QueueListRow, { kind: 'history' }>[] = [];
    for (let i = 0; i < index; i++) {
      const q = queue[i];
      if (!q || q.kind !== 'library' || !q.library) continue;
      queuePlayed.push({
        kind: 'history',
        key: `qh-${q.key}`,
        track: q.library,
        coverLocal: q.coverLocal,
        coverFallback: q.coverFallback ?? albumCoverPath(q.albumId),
        queueIndex: i,
      });
    }

    // Collect older plays (newest first), skipping the currently playing track and consecutive repeats.
    const olderNewestFirst: Extract<QueueListRow, { kind: 'history' }>[] = [];
    const firstQueueId = queuePlayed[0]?.track.id;
    let lastAddedId = firstQueueId ?? currentId ?? null;
    const seenOlder = new Set<string>(queuePlayed.map((r) => r.track.id));
    if (currentId) seenOlder.add(currentId);

    const addOlder = (track: LibraryTrack, key: string) => {
      if (olderNewestFirst.length + queuePlayed.length >= 25) return;
      if (track.id === lastAddedId || seenOlder.has(track.id)) return;
      seenOlder.add(track.id);
      lastAddedId = track.id;
      const off = offlineTracks[track.id];
      olderNewestFirst.push({
        kind: 'history',
        key,
        track,
        coverLocal: off ? localCoverUri(off) : null,
        coverFallback: albumCoverPath(track.album_id),
      });
    };

    for (const entry of localHistory) {
      addOlder(entry.track, `lh-${entry.key}`);
    }
    for (const play of serverPlays.data ?? []) {
      if (play.source === 'preview' || !HISTORY_JELLYFIN_ID.test(play.track_id)) continue;
      const saved = offlineTracks[play.track_id];
      addOlder(
        {
          id: play.track_id,
          title: play.title,
          artist: play.artist,
          artist_id: saved?.artist_id ?? null,
          album: play.album,
          album_id: saved?.album_id ?? null,
          duration_sec: play.duration,
          stream_url: `/api/jellyfin/stream/${play.track_id}`,
          cover_url: play.cover_url || `/api/jellyfin/image/${play.track_id}`,
        },
        `sh-${play.id}`,
      );
    }

    return [...olderNewestFirst.reverse(), ...queuePlayed];
  }, [queue, index, currentId, localHistory, serverPlays.data, offlineTracks]);

  const rows = useMemo<QueueListRow[]>(() => {
    const out: QueueListRow[] = [];
    if (historyRows.length) {
      out.push({ kind: 'header', key: 'h-history', title: t('player.history') });
      out.push(...historyRows);
    }
    out.push({ kind: 'header', key: 'h-upnext', title: t('player.queue') });
    if (upcoming.length) {
      for (let i = 0; i < upcoming.length; i++) {
        out.push({ kind: 'upcoming', key: upcoming[i].key, item: upcoming[i], queueIndex: index + 1 + i });
      }
    } else {
      out.push({ kind: 'empty', key: 'e-upnext' });
    }
    return out;
  }, [historyRows, upcoming, index, t]);

  const upNextOffset = historyRows.length > 0 ? QUEUE_HEADER_H + historyRows.length * QUEUE_ROW_H : 0;

  // Keep the list anchored on "Up Next" on open (and when server history loads), until the user scrolls.
  useEffect(() => {
    if (userScrolled.current) return;
    const frame = requestAnimationFrame(() => {
      listRef.current?.scrollToOffset({ offset: upNextOffset, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [upNextOffset]);

  const rowHeight = (row: QueueListRow) => (row.kind === 'header' ? QUEUE_HEADER_H : QUEUE_ROW_H);

  return (
    <View style={styles.panel}>
      <View style={styles.pills}>
        <Pill
          symbol="shuffle"
          fallback="shuffle"
          active={shuffle}
          label={t('player.shuffle')}
          onPress={() => {
            tap();
            usePlayer.getState().toggleShuffle();
          }}
        />
        <Pill
          symbol={repeat === 'single' ? 'repeat.1' : 'repeat'}
          fallback="repeat"
          active={repeat !== 'none'}
          label={t('player.repeat')}
          onPress={() => {
            tap();
            usePlayer.getState().cycleRepeat();
          }}
        />
      </View>
      <FlatList
        ref={listRef}
        data={rows}
        keyExtractor={(r) => r.key}
        showsVerticalScrollIndicator={false}
        {...queueScroll}
        getItemLayout={(_, i) => {
          let offset = 0;
          for (let j = 0; j < i; j++) offset += rowHeight(rows[j]);
          return { length: rowHeight(rows[i]), offset, index: i };
        }}
        contentContainerStyle={{ paddingBottom: 16 }}
        renderItem={({ item: row }) => {
          if (row.kind === 'header') {
            return (
              <View style={styles.queueHeader}>
                <Text style={styles.queueTitle}>{row.title}</Text>
              </View>
            );
          }
          if (row.kind === 'empty') {
            return (
              <View style={styles.queueRow}>
                <Text style={styles.queueEmptyInline}>{t('player.queueEmpty')}</Text>
              </View>
            );
          }
          if (row.kind === 'history') {
            const playRow = () => {
              tap();
              if (row.queueIndex !== undefined) usePlayer.getState().skipTo(row.queueIndex);
              else usePlayer.getState().playTracks([row.track]);
            };
            return (
              <ContextMenu
                items={trackMenuItems(row.track, t, { navigate: goTo })}
                previewTitle={row.track.title}
                previewSubtitle={row.track.artist}
                previewImages={coverCandidateUrls(row.track.cover_url, row.coverLocal, row.coverFallback)}
                previewHeaders={authHeaders()}
                onPreviewPress={playRow}
              >
                <Pressable onPress={playRow} style={[styles.queueRow, { opacity: 0.78 }]}>
                  <Cover path={row.track.cover_url} local={row.coverLocal} fallback={row.coverFallback} size={44} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={styles.queueSong}>
                      {row.track.title}
                    </Text>
                    <Text numberOfLines={1} style={styles.queueArtist}>
                      {row.track.artist}
                    </Text>
                  </View>
                </Pressable>
              </ContextMenu>
            );
          }
          return (
            <Pressable onPress={() => usePlayer.getState().skipTo(row.queueIndex)} style={styles.queueRow}>
              <Cover path={row.item.cover} local={row.item.coverLocal} fallback={row.item.coverFallback} size={44} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={styles.queueSong}>
                  {row.item.title}
                </Text>
                <Text numberOfLines={1} style={styles.queueArtist}>
                  {row.item.artist}
                </Text>
              </View>
              <Pressable onPress={() => usePlayer.getState().removeAt(row.queueIndex)} hitSlop={10} accessibilityLabel={t('player.remove')}>
                <Symbol name="minus.circle" fallback="remove-circle-outline" size={20} color={colors.textSecondary} />
              </Pressable>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

function Pill({
  symbol,
  fallback,
  active,
  label,
  onPress,
}: {
  symbol: 'shuffle' | 'repeat' | 'repeat.1';
  fallback: 'shuffle' | 'repeat';
  active: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [styles.pill, active && styles.pillActive, pressed && { opacity: 0.7 }]}
    >
      <Symbol name={symbol} fallback={fallback} size={20} color={active ? colors.text : 'rgba(255,255,255,0.55)'} />
    </Pressable>
  );
}

/** Drag state of the scrubber, read only by its gesture callbacks (one player exists at a time). */
const drag = { width: 1, start: 0 };

function beginDrag() {
  drag.start = usePlayer.getState().position;
  return drag.start;
}

function setTrackWidth(width: number) {
  drag.width = Math.max(1, width);
}

/**
 * Apple Music style scrubber: thin, no knob, thickens while dragged, drags are relative and keep going wherever
 * the finger moves; the song seeks on release. Native (`ScrubberView`) when the build has it.
 */
function Scrubber() {
  const position = usePlayer((s) => s.position);
  const duration = usePlayer((s) => s.duration);
  const [dragging, setDragging] = useState<number | null>(null);
  if (!ScrubberView) return <JsScrubber />;
  const shown = Math.min(dragging ?? position, duration || 0);
  return (
    <View style={styles.scrubber}>
      <ScrubberView
        style={styles.trackTouch}
        value={position}
        maximum={duration}
        onScrubStart={() => setDragging(usePlayer.getState().position)}
        onScrubChange={(e) => setDragging(e.nativeEvent.value)}
        onScrubEnd={(e) => {
          usePlayer.getState().seek(e.nativeEvent.value);
          setTimeout(() => setDragging(null), 300);
        }}
      />
      <View style={styles.times}>
        <Text style={[styles.time, dragging !== null && { color: colors.textSecondary }]}>{formatTime(shown)}</Text>
        <Text style={[styles.time, dragging !== null && { color: colors.textSecondary }]}>-{formatTime(Math.max(0, duration - shown))}</Text>
      </View>
    </View>
  );
}

/** Fallback scrubber for builds without the native one. */
function JsScrubber() {
  const position = usePlayer((s) => s.position);
  const duration = usePlayer((s) => s.duration);
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = Math.min(dragging ?? position, duration || 0);
  const progress = duration > 0 ? shown / duration : 0;

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          setDragging(beginDrag());
        },
        onPanResponderMove: (_, g) => {
          const total = usePlayer.getState().duration;
          setDragging(Math.max(0, Math.min(total, drag.start + (g.dx / drag.width) * total)));
        },
        onPanResponderRelease: (_, g) => {
          const total = usePlayer.getState().duration;
          const value = Math.max(0, Math.min(total, drag.start + (g.dx / drag.width) * total));
          if (Math.abs(g.dx) > 2) usePlayer.getState().seek(value);
          setTimeout(() => setDragging(null), 300);
        },
        onPanResponderTerminate: () => setDragging(null),
      }),
    [],
  );

  const active = dragging !== null;
  return (
    <View style={styles.scrubber}>
      <View
        style={styles.trackTouch}
        onLayout={(e) => {
          setTrackWidth(e.nativeEvent.layout.width);
        }}
        {...responder.panHandlers}
      >
        <View style={[styles.track, active && styles.trackActive]}>
          <View style={[styles.trackFill, { width: `${progress * 100}%` }, active && { backgroundColor: colors.text }]} />
        </View>
      </View>
      <View style={styles.times}>
        <Text style={[styles.time, active && { color: colors.textSecondary }]}>{formatTime(shown)}</Text>
        <Text style={[styles.time, active && { color: colors.textSecondary }]}>-{formatTime(Math.max(0, duration - shown))}</Text>
      </View>
    </View>
  );
}

function Controls() {
  const { t } = useTranslation();
  const playing = usePlayer((s) => s.playing);
  const buffering = usePlayer((s) => s.buffering);
  return (
    <View style={styles.controls}>
      <Pressable onPress={() => {
          tap();
          usePlayer.getState().previous();
        }} hitSlop={14} accessibilityLabel={t('player.previous')} style={pressedStyle}>
        <Symbol name="backward.fill" fallback="play-back" size={36} color={colors.text} />
      </Pressable>
      <Pressable
        onPress={() => {
          tap();
          usePlayer.getState().toggle();
        }}
        hitSlop={14}
        accessibilityLabel={playing ? t('player.pause') : t('player.play')}
        style={({ pressed }) => [styles.playButton, { opacity: pressed ? 0.5 : 1 }]}
      >
        {buffering && playing ? (
          <ActivityIndicator color={colors.text} size="large" />
        ) : (
          <Symbol name={playing ? 'pause.fill' : 'play.fill'} fallback={playing ? 'pause' : 'play'} size={46} color={colors.text} />
        )}
      </Pressable>
      <Pressable onPress={() => {
          tap();
          usePlayer.getState().next();
        }} hitSlop={14} accessibilityLabel={t('player.next')} style={pressedStyle}>
        <Symbol name="forward.fill" fallback="play-forward" size={36} color={colors.text} />
      </Pressable>
    </View>
  );
}

const pressedStyle = ({ pressed }: { pressed: boolean }) => ({ opacity: pressed ? 0.5 : 1 });

/** The volume when the audio plays here; the playing device and "Play on this iPhone" when it plays elsewhere. */
function OutputRow() {
  const remote = usePlayer((s) => s.remote);
  return remote === null ? <VolumeRow /> : <DeviceBanner name={remote} />;
}

function DeviceBanner({ name }: { name: string }) {
  const { t } = useTranslation();
  const { accent } = useAccent();
  const kind = useConnect((s) => s.devices.find((d) => d.id === s.active)?.kind);
  return (
    <View style={styles.device}>
      <View style={styles.deviceInfo}>
        <Symbol
          name={kind === 'ios' ? 'iphone' : 'desktopcomputer'}
          fallback={kind === 'ios' ? 'phone-portrait-outline' : 'desktop-outline'}
          size={18}
          color={accent}
        />
        <Text numberOfLines={1} style={[styles.deviceName, { color: accent }]}>
          {name ? t('connect.playingOn', { name }) : t('connect.playingElsewhere')}
        </Text>
      </View>
      <Pressable
        onPress={playHere}
        accessibilityRole="button"
        style={({ pressed }) => [styles.playHere, { backgroundColor: withAlpha(accent, 0.22), borderColor: withAlpha(accent, 0.5) }, pressed && { opacity: 0.6 }]}
      >
        <Symbol name="iphone.radiowaves.left.and.right" fallback="phone-portrait" size={16} color={colors.text} />
        <Text style={styles.playHereText}>{t('connect.playHere')}</Text>
      </Pressable>
    </View>
  );
}

/** System volume (moves with the hardware buttons); hidden in builds without the native module. */
function VolumeRow() {
  if (!SystemVolumeView) return <View style={{ height: 12 }} />;
  return (
    <View style={styles.volume}>
      <Symbol name="speaker.fill" fallback="volume-low" size={13} color={colors.textTertiary} />
      <SystemVolumeView style={{ flex: 1, height: 34 }} />
      <Symbol name="speaker.wave.3.fill" fallback="volume-high" size={15} color={colors.textTertiary} />
    </View>
  );
}

function BottomBar({ panel, onChange }: { panel: Panel; onChange: (panel: Panel) => void }) {
  const { t } = useTranslation();
  const toggle = (target: Panel) => onChange(panel === target ? 'cover' : target);
  return (
    <View style={styles.bottomBar}>
      <BarButton active={panel === 'lyrics'} label={t('player.lyrics')} onPress={() => toggle('lyrics')}>
        <Symbol name="quote.bubble" fallback="chatbox-ellipses-outline" size={22} color={panel === 'lyrics' ? colors.bg : colors.textSecondary} />
      </BarButton>
      <View style={styles.barButton}>
        {RoutePickerView ? <RoutePickerView style={{ width: 30, height: 30 }} tint={colors.textSecondary} activeTint={colors.text} /> : null}
      </View>
      <BarButton active={panel === 'queue'} label={t('player.queue')} onPress={() => toggle('queue')}>
        <Symbol name="list.bullet" fallback="list" size={22} color={panel === 'queue' ? colors.bg : colors.textSecondary} />
      </BarButton>
    </View>
  );
}

function BarButton({ active, label, onPress, children }: { active: boolean; label: string; onPress: () => void; children: React.ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      style={[styles.barButton, active && styles.barButtonActive]}
    >
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, paddingHorizontal: 28 },
  grabber: { alignSelf: 'center', width: 38, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.3)', marginTop: 10, marginBottom: 8 },
  coverWrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  panel: { flex: 1 },
  info: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 14 },
  title: { color: colors.text, fontSize: 22, fontWeight: '700' },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  artist: { color: colors.textSecondary, fontSize: 19, marginTop: 1 },
  previewTag: { fontSize: 11, fontWeight: '800', borderWidth: 1, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden' },
  more: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.14)' },
  compact: { flexDirection: 'row', alignItems: 'center', gap: 14, marginTop: 8, marginBottom: 14 },
  compactTitle: { color: colors.text, fontSize: 17, fontWeight: '700' },
  compactArtist: { color: colors.textSecondary, fontSize: 15, marginTop: 1 },
  pills: { flexDirection: 'row', gap: 10, marginBottom: 12 },
  pill: { flex: 1, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.1)' },
  pillActive: { backgroundColor: 'rgba(255,255,255,0.28)' },
  scrubber: { marginTop: 18 },
  trackTouch: { height: 28, justifyContent: 'center' },
  track: { height: 7, borderRadius: 4, overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.22)' },
  trackActive: { height: 12, borderRadius: 6 },
  trackFill: { height: '100%', backgroundColor: 'rgba(255,255,255,0.72)' },
  times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  time: { color: colors.textTertiary, fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', marginTop: 18, marginBottom: 14 },
  playButton: { width: 72, height: 72, alignItems: 'center', justifyContent: 'center' },
  volume: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10 },
  device: { alignItems: 'center', gap: 10, marginBottom: 12 },
  deviceInfo: { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: '100%' },
  deviceName: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
  playHere: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, height: 38, borderRadius: 19, borderWidth: StyleSheet.hairlineWidth },
  playHereText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  bottomBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', marginBottom: 4 },
  barButton: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  barButtonActive: { backgroundColor: 'rgba(255,255,255,0.75)' },
  empty: { color: colors.textSecondary, fontSize: 16, textAlign: 'center', marginTop: 24 },
  plainLyrics: { color: colors.text, fontSize: 20, lineHeight: 32, fontWeight: '600', paddingVertical: 16 },
  dots: { flexDirection: 'row', gap: 14, paddingVertical: 18, paddingHorizontal: 4 },
  dotSlot: { width: 13, height: 13 },
  dot: { position: 'absolute', width: 13, height: 13, borderRadius: 6.5, backgroundColor: 'rgba(255,255,255,0.22)' },
  dotFill: { backgroundColor: '#fff', shadowColor: '#fff', shadowOpacity: 0.8, shadowRadius: 7, shadowOffset: { width: 0, height: 0 } },
  lyricLine: { color: 'rgba(255,255,255,0.55)', fontSize: 26, fontWeight: '800', lineHeight: 34, paddingVertical: 8 },
  queueHeader: { height: QUEUE_HEADER_H, justifyContent: 'flex-end', paddingBottom: 6 },
  queueTitle: { color: colors.text, fontSize: 17, fontWeight: '700' },
  queueRow: { height: QUEUE_ROW_H, flexDirection: 'row', alignItems: 'center', gap: 12 },
  queueEmptyInline: { color: colors.textSecondary, fontSize: 15 },
  queueSong: { color: colors.text, fontSize: 15, fontWeight: '500' },
  queueArtist: { color: colors.textSecondary, fontSize: 13 },
});
