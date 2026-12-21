import { router } from 'expo-router';
import { toast } from '@/components/Toast';
import { api, ApiError } from './api';
import { useAuth } from './auth';
import i18n from './i18n';
import { useOffline } from './offline';
import type { LibraryTrack } from './types';

const JELLYFIN_ID = /^[0-9a-f]{32}$/;
const resolved = new Map<string, { albumId: string | null; artistId: string | null }>();

type TrackRef = {
  id: string;
  title: string;
  artist: string;
  album?: string;
  album_id?: string | null;
  artist_id?: string | null;
};

/** Resolves missing album_id / artist_id for library tracks (e.g. from play history or stats). */
export async function resolveTrackLinks(
  track: TrackRef,
  need: 'album' | 'artist' | 'both' = 'both',
): Promise<{ albumId: string | null; artistId: string | null }> {
  const cached = resolved.get(track.id);
  const offline = useOffline.getState().tracks[track.id];
  let albumId = track.album_id || offline?.album_id || cached?.albumId || null;
  let artistId = track.artist_id || offline?.artist_id || cached?.artistId || null;
  const satisfied = () => (need === 'album' ? !!albumId : need === 'artist' ? !!artistId : !!albumId && !!artistId);
  if (satisfied()) return { albumId, artistId };

  const { status, user, unreachable } = useAuth.getState();
  if (status !== 'signedIn' || !user || user.is_guest || unreachable) return { albumId, artistId };

  if (!albumId && JELLYFIN_ID.test(track.id)) {
    const found = await api<{ id: string; album_id: string }>('/api/jellyfin/locate', {
      query: { item_id: track.id, title: track.title, artist: track.artist },
    }).catch(() => null);
    if (found?.album_id) albumId = found.album_id;
  }

  if (!artistId && albumId) {
    const data = await api<{ album?: { artist_id?: string | null } | null; tracks?: LibraryTrack[] }>(
      `/api/jellyfin/album/${albumId}/tracks`,
    ).catch(() => null);
    if (data?.tracks) {
      for (const tr of data.tracks) {
        if (tr.album_id || tr.artist_id) {
          resolved.set(tr.id, { albumId: tr.album_id ?? albumId, artistId: tr.artist_id ?? data.album?.artist_id ?? null });
        }
      }
      const match = data.tracks.find((tr) => tr.id === track.id);
      artistId = match?.artist_id || data.album?.artist_id || artistId;
    } else if (data?.album?.artist_id) {
      artistId = data.album.artist_id;
    }
  }

  if (!satisfied() && track.title) {
    const data = await api<{ tracks?: LibraryTrack[] }>('/api/jellyfin/library', {
      query: { search: track.title, limit: 20 },
    }).catch(() => null);
    const match = data?.tracks?.find((tr) => tr.id === track.id);
    if (match) {
      albumId = albumId || match.album_id || null;
      artistId = artistId || match.artist_id || null;
    }
  }

  if (albumId || artistId) resolved.set(track.id, { albumId, artistId });
  return { albumId, artistId };
}

export async function openTrackAlbum(track: TrackRef, navigate: (path: string) => void = (path) => router.push(path as never)) {
  const immediate = track.album_id || useOffline.getState().tracks[track.id]?.album_id || resolved.get(track.id)?.albumId;
  if (immediate) {
    navigate(`/album/${immediate}`);
    return;
  }
  const { albumId } = await resolveTrackLinks(track, 'album');
  if (albumId) navigate(`/album/${albumId}`);
  else toast(i18n.t('search.notFoundInLibrary'));
}

export async function openTrackArtist(track: TrackRef, navigate: (path: string) => void = (path) => router.push(path as never)) {
  const immediate = track.artist_id || useOffline.getState().tracks[track.id]?.artist_id || resolved.get(track.id)?.artistId;
  if (immediate) {
    navigate(`/artist/${immediate}`);
    return;
  }
  const { artistId } = await resolveTrackLinks(track, 'artist');
  if (artistId) navigate(`/artist/${artistId}`);
  else toast(i18n.t('search.notFoundInLibrary'));
}

/**
 * Opens a song's album in the current tab with the song highlighted (`/album/<id>?track=<song>`). The song is found
 * by Jellyfin ID when known (search results), else by title and artist (requests, whose rows keep the catalog song).
 */
export async function openInLibrary(song: { jellyfinId?: string | null; title: string; artist: string }) {
  try {
    const found = await api<{ id: string; album_id: string }>('/api/jellyfin/locate', {
      query: { item_id: song.jellyfinId ?? '', title: song.title, artist: song.artist },
    });
    router.push(`/album/${found.album_id}?track=${found.id}` as never);
  } catch (error) {
    toast(error instanceof ApiError && error.status === 404 ? i18n.t('search.notFoundInLibrary') : i18n.t('search.openFailed'));
  }
}
