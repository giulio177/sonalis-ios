import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { memo, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import type { SharedValue } from 'react-native-reanimated';
import { formatTime } from '@/lib/format';
import { success } from '@/lib/haptics';
import { albumCoverPath, ApiError, authHeaders } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { openTrackAlbum, openTrackArtist } from '@/lib/locate';
import { localCoverUri, useOffline } from '@/lib/offline';
import { openAddToPlaylist } from '@/lib/playlistPicker';
import { usePlayer } from '@/lib/player';
import { usePlaylists } from '@/lib/playlists';
import { colors, useAccent, withAlpha } from '@/lib/theme';
import type { LibraryTrack } from '@/lib/types';
import { Cover, coverCandidateUrls } from './Cover';
import { ContextMenu, hasNativeContextMenu, showActionSheet, type MenuItem } from './Menu';
import { Symbol } from './Symbol';
import { SwipeReveal } from './SwipeReveal';
import { toast } from './Toast';

/** Download state badge: progress ring while downloading, check mark when saved. */
export function DownloadBadge({ id }: { id: string }) {
  const saved = useOffline((s) => !!s.tracks[id]);
  const state = useOffline((s) => s.active[id]);
  const { accent } = useAccent();
  if (saved) return <Ionicons name="arrow-down-circle" size={16} color={accent} />;
  if (state === 'error') return <Ionicons name="alert-circle" size={16} color={colors.danger} />;
  if (state === undefined) return null;
  const pct = typeof state === 'number' ? Math.round(state * 100) : 0;
  return <Text style={[styles.progress, { color: accent }]}>{pct}%</Text>;
}

/** Menu items of a library song (rows and the full player share them). */
export function trackMenuItems(
  track: LibraryTrack,
  t: (key: string) => string,
  options: { queue?: boolean; navigate?: (path: string) => void; /** The Jellyfin playlist the song was listed or played from. */ playlistId?: string | null } = {},
): MenuItem[] {
  const { queue = true, navigate = (path: string) => router.push(path as never), playlistId } = options;
  const offline = useOffline.getState();
  const saved = !!offline.tracks[track.id];
  const items: MenuItem[] = [];
  if (queue) {
    items.push(
      {
        id: 'playNext',
        title: t('track.playNext'),
        systemImage: 'text.line.first.and.arrowtriangle.forward',
        run: () => {
          usePlayer.getState().playNext(track);
          toast(t('track.playingNext'));
        },
      },
      {
        id: 'addToQueue',
        title: t('track.addToQueue'),
        systemImage: 'text.line.last.and.arrowtriangle.forward',
        run: () => {
          usePlayer.getState().addToQueue(track);
          toast(t('track.addedToQueue'));
        },
      },
    );
  }
  const { status, user } = useAuth.getState();
  if (status === 'signedIn' && user && !user.is_guest) {
    items.push({
      id: 'addToPlaylist',
      title: t('track.addToPlaylist'),
      systemImage: 'text.badge.plus',
      run: () => {
        if (useAuth.getState().unreachable) toast(t('track.playlistOffline'));
        else openAddToPlaylist({ kind: 'tracks', tracks: [track] });
      },
    });
  }
  const canResolveOnline = status === 'signedIn' && !!user && !user.is_guest && !useAuth.getState().unreachable && /^[0-9a-f]{32}$/.test(track.id);
  const offlineTrack = offline.tracks[track.id];
  if (track.album_id || offlineTrack?.album_id || canResolveOnline) {
    items.push({ id: 'album', title: t('track.goToAlbum'), systemImage: 'square.stack', group: 1, run: () => void openTrackAlbum(track, navigate) });
  }
  if (track.artist_id || offlineTrack?.artist_id || (canResolveOnline && !!track.artist)) {
    items.push({ id: 'artist', title: t('track.goToArtist'), systemImage: 'music.microphone', group: 1, run: () => void openTrackArtist(track, navigate) });
  }
  items.push(
    saved
      ? { id: 'remove', title: t('track.removeDownload'), systemImage: 'xmark.circle', destructive: true, group: 2, run: () => offline.remove(track.id) }
      : { id: 'download', title: t('track.download'), systemImage: 'arrow.down.circle', group: 2, run: () => offline.download([track]) },
  );
  if (playlistId && track.playlist_entry_id) {
    items.push({
      id: 'removeFromPlaylist',
      title: t('track.removeFromPlaylist'),
      systemImage: 'minus.circle',
      destructive: true,
      group: 2,
      run: async () => {
        try {
          await usePlaylists.getState().removeEntry(playlistId, track);
          usePlayer.getState().forgetPlaylistEntry(track.playlist_entry_id!);
          toast(t('track.removedFromPlaylist'));
        } catch (error) {
          const status = error instanceof ApiError ? error.status : 500;
          toast(t(status === 403 || status === 409 ? 'track.playlistNotYours' : status === 0 ? 'track.playlistOffline' : 'track.removeFromPlaylistFailed'));
        }
      },
    });
  }
  if (status === 'signedIn' && user?.is_admin && !useAuth.getState().unreachable && /^[0-9a-f]{32}$/.test(track.id)) {
    items.push({
      id: 'editAudio', title: t('audioEdit.title'), systemImage: 'waveform', group: 3,
      run: () => router.push({ pathname: '/audio-editor', params: { id: track.id, title: track.title } }),
    });
  }
  return items;
}

type Props = {
  track: LibraryTrack;
  onPress?: () => void;
  /** Stable indexed handler for virtualized lists (keeps React.memo effective). */
  onSelect?: (index: number) => void;
  index?: number;
  /** Album lists show the track number instead of the cover. */
  showNumber?: boolean;
  /** Set on a playlist page: the menu offers to remove the song from it. */
  playlistId?: string | null;
  /** Briefly marked: the song was opened from search or the request history. */
  highlighted?: boolean;
};

/** Panel shown under a row while it is swiped: right plays next, left adds to the end of the queue. */
function SwipeAction({ side, translation }: { side: 'next' | 'last'; translation: SharedValue<number> }) {
  const { accent } = useAccent();
  return (
    <SwipeReveal translation={translation} side={side === 'next' ? 'left' : 'right'} color={accent}>
      <Symbol
        name={side === 'next' ? 'text.line.first.and.arrowtriangle.forward' : 'text.line.last.and.arrowtriangle.forward'}
        fallback={side === 'next' ? 'play-skip-forward' : 'list'}
        size={22}
        color="#fff"
      />
    </SwipeReveal>
  );
}

/**
 * Swipe a song right to play it next, left to add it to the end of the queue (like Apple Music); the row
 * springs back once the action ran.
 */
function QueueSwipe({ track, children }: { track: LibraryTrack; children: React.ReactNode }) {
  const { t } = useTranslation();
  const row = useRef<SwipeableMethods>(null);
  const run = (direction: SwipeDirection) => {
    success();
    if (direction === SwipeDirection.RIGHT) {
      usePlayer.getState().playNext(track);
      toast(t('track.playingNext'));
    } else {
      usePlayer.getState().addToQueue(track);
      toast(t('track.addedToQueue'));
    }
    row.current?.close();
  };
  return (
    <ReanimatedSwipeable
      ref={row}
      friction={1.4}
      leftThreshold={72}
      rightThreshold={72}
      overshootLeft={false}
      overshootRight={false}
      // Leave the screen edge to the system back swipe.
      hitSlop={{ left: -24 }}
      renderLeftActions={(_, translation) => <SwipeAction side="next" translation={translation} />}
      renderRightActions={(_, translation) => <SwipeAction side="last" translation={translation} />}
      onSwipeableWillOpen={run}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

export const TrackRow = memo(
  function TrackRow({ track, onPress, onSelect, index, showNumber, playlistId, highlighted }: Props) {
    const { t } = useTranslation();
    const current = usePlayer((s) => s.queue[s.index]?.id === track.id);
    const offline = useOffline((s) => s.tracks[track.id]);
    const saved = !!offline;
    const authStatus = useAuth((s) => s.status);
    const isAdmin = useAuth((s) => !!s.user?.is_admin);
    const isGuest = useAuth((s) => !!s.user?.is_guest);
    const unreachable = useAuth((s) => s.unreachable);
    const { accent } = useAccent();
    const handlePress = useCallback(() => {
      if (onSelect && index !== undefined) onSelect(index);
      else onPress?.();
    }, [onPress, onSelect, index]);

    const localCover = offline ? localCoverUri(offline) : null;
    const fallbackCover = albumCoverPath(track.album_id);
    const items = useMemo(
      () => trackMenuItems(track, t, { playlistId }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [track, t, playlistId, saved, authStatus, isAdmin, isGuest, unreachable],
    );
    const previewImages = useMemo(
      () => coverCandidateUrls(track.cover_url, localCover, fallbackCover),
      [track.cover_url, localCover, fallbackCover],
    );
    const token = useAuth((s) => s.token);
    const previewHeaders = useMemo(
      () => (token ? { ...authHeaders(), Authorization: `Bearer ${token}` } : authHeaders()),
      [token],
    );

    return (
      <ContextMenu
        items={items}
        previewTitle={track.title}
        previewSubtitle={track.artist}
        previewImages={previewImages}
        previewHeaders={previewHeaders}
        onPreviewPress={handlePress}
      >
        <QueueSwipe track={track}>
          <Pressable
            onPress={handlePress}
            onLongPress={
              hasNativeContextMenu ? undefined : () => showActionSheet(items, t('common.cancel'), track.title, track.artist)
            }
            style={({ pressed }) => [styles.row, highlighted && { backgroundColor: withAlpha(accent, 0.18) }, pressed && styles.pressed]}
          >
            {showNumber ? (
              <Text style={[styles.number, current && { color: accent }]}>{track.index_number ?? '·'}</Text>
            ) : (
              <Cover path={track.cover_url} local={localCover} fallback={fallbackCover} size={48} />
            )}
            <View style={styles.meta}>
              <Text numberOfLines={1} style={[styles.title, current && { color: accent }]}>
                {track.title}
              </Text>
              <Text numberOfLines={1} style={styles.artist}>
                {track.artist}
                {showNumber ? '' : track.album ? ` · ${track.album}` : ''}
              </Text>
            </View>
            <View style={styles.trailing}>
              <DownloadBadge id={track.id} />
              <Text style={styles.duration}>{formatTime(track.duration_sec)}</Text>
            </View>
          </Pressable>
        </QueueSwipe>
      </ContextMenu>
    );
  },
  (prev, next) =>
    prev.track.id === next.track.id &&
    prev.track.title === next.track.title &&
    prev.track.artist === next.track.artist &&
    prev.track.album === next.track.album &&
    prev.track.album_id === next.track.album_id &&
    prev.track.artist_id === next.track.artist_id &&
    prev.track.duration_sec === next.track.duration_sec &&
    prev.track.cover_url === next.track.cover_url &&
    prev.track.index_number === next.track.index_number &&
    prev.track.playlist_entry_id === next.track.playlist_entry_id &&
    prev.showNumber === next.showNumber &&
    prev.playlistId === next.playlistId &&
    prev.highlighted === next.highlighted &&
    prev.index === next.index &&
    prev.onSelect === next.onSelect &&
    prev.onPress === next.onPress,
);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8, gap: 12, minHeight: 60 },
  pressed: { backgroundColor: 'rgba(255,255,255,0.05)' },
  number: { width: 28, textAlign: 'center', color: colors.textSecondary, fontSize: 15, fontVariant: ['tabular-nums'] },
  meta: { flex: 1, minWidth: 0 },
  title: { color: colors.text, fontSize: 16, fontWeight: '500' },
  artist: { color: colors.textSecondary, fontSize: 14, marginTop: 2 },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  duration: { color: colors.textTertiary, fontSize: 13, fontVariant: ['tabular-nums'], minWidth: 36, textAlign: 'right' },
  progress: { fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
