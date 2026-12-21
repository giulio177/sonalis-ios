import { ShortcutsNative } from '../../modules/system-audio';
import { createAudioPlaylist, setAudioModeAsync, setIsAudioActiveAsync, type AudioPlaylist, type AudioSource } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';
import { create } from 'zustand';
import { toast } from '@/components/Toast';
import { absoluteUrl, albumCoverPath, api, authHeaders } from './api';
import { useAuth } from './auth';
import { rememberGain, useLoudness, volumeFor } from './loudness';
import { localAudioUri, localCoverUri, saveArtwork, streamPath, supportDir, useOffline } from './offline';
import i18n from './i18n';
import { usePlaylists } from './playlists';
import { usePreferences } from './preferences';
import { cachedUri, cacheTrack, onCached, onInvalidated, setCacheInUse, withStreamRevision } from './streamCache';
import type { CatalogTrack, LibraryTrack } from './types';

export type QueueItem = {
  /** Unique per queue entry (the same song can be queued twice). */
  key: string;
  id: string;
  title: string;
  artist: string;
  album: string;
  albumId?: string | null;
  artistId?: string | null;
  duration: number;
  /** Absolute artwork URL (needs auth headers when it points at the server). */
  cover: string | null;
  /** Album artwork path, for songs without an image of their own. */
  coverFallback?: string | null;
  /** Local artwork file for downloaded tracks. */
  coverLocal: string | null;
  kind: 'library' | 'preview';
  library?: LibraryTrack;
  /** Original position, used to undo shuffle. */
  order: number;
  /** Jellyfin playlist the song was played from (its menu can remove it there). */
  playlistId?: string | null;
};

export type RepeatMode = 'none' | 'all' | 'single';

type PlayerState = {
  queue: QueueItem[];
  index: number;
  playing: boolean;
  buffering: boolean;
  position: number;
  duration: number;
  repeat: RepeatMode;
  shuffle: boolean;
  playTracks: (tracks: LibraryTrack[], start?: number, options?: { shuffle?: boolean; playlistId?: string | null }) => void;
  playPreview: (track: CatalogTrack) => void;
  playNext: (track: LibraryTrack) => void;
  addToQueue: (track: LibraryTrack) => void;
  removeAt: (index: number) => void;
  skipTo: (index: number) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  cycleRepeat: () => void;
  toggleShuffle: () => void;
  stop: () => void;
  /** A playlist entry was removed: its queue items no longer offer the removal. */
  forgetPlaylistEntry: (entryId: string) => void;
  /** Brings back the last session's queue, paused, so the mini player shows the last song (like Apple Music). */
  restore: () => void;
  /** Name of the device that plays the audio when it is not this iPhone (the player then mirrors it). */
  remote: string | null;
  setRepeat: (mode: RepeatMode) => void;
  setShuffle: (on: boolean) => void;
  /** Shows another device's playback; no audio here. */
  mirror: (snapshot: PlaybackSnapshot, deviceName: string) => void;
  /** No device plays: loads the shared state here, paused. */
  adopt: (snapshot: PlaybackSnapshot) => void;
  /** Takes the audio from the other device and plays from where it was. */
  takeOver: (snapshot: PlaybackSnapshot) => void;
  /** Another device took the audio: stops here. */
  release: (deviceName: string) => void;
};

let playlist: AudioPlaylist | null = null;
let lockScreenActive = false;
let lockScreenKey: string | null = null;
const LOCK_SCREEN_OPTIONS = { showNextTrack: true, showPreviousTrack: true };
/** Position of a restored song, applied on the first play (the native player is not loaded before). */
let pendingSeek: number | null = null;
/** A restored queue has not played yet: the first play starts the lock screen and the history entry. */
let restoredIdle = false;
let keySeq = 0;
/** Monotonic sequence for async play startups, so a pause or unload cancels an in-flight start. */
let playSeq = 0;
/** True between a local play/resume request and native reporting playing (guards against connect.ts adopt races). */
let starting = false;
let startingTimer: ReturnType<typeof setTimeout> | null = null;
let lastStartPromise: Promise<void> = Promise.resolve();
/** Epoch ms when the local queue/playback state was last updated by this iPhone (or adopted with a server timestamp). */
let sessionUpdatedAt = 0;
/** True while `adopt()` is applying a server snapshot, so the session subscriber keeps the snapshot timestamp. */
let adoptingSnapshot = false;

function markStarting() {
  starting = true;
  if (startingTimer) clearTimeout(startingTimer);
  startingTimer = setTimeout(() => {
    starting = false;
    startingTimer = null;
  }, 8000);
}

function clearStarting() {
  starting = false;
  if (startingTimer) {
    clearTimeout(startingTimer);
    startingTimer = null;
  }
}

/** True while this iPhone is playing, buffering, or in the middle of starting playback locally. */
export function isLocalPlaybackActive() {
  const { remote, playing, buffering } = usePlayer.getState();
  return remote === null && (starting || playing || buffering);
}

/** Resolves once the latest local play/resume audio session activation and `pl.play()` call finish. */
export async function waitForAudioStart() {
  await lastStartPromise;
  // Keep the App Intent alive until AVFoundation's clock actually advances.
  const pl = playlist;
  if (!pl || !nativeLoaded || remoteControlled()) return;
  const seq = playSeq;
  const start = pl.currentTime;
  for (let i = 0; i < 40 && seq === playSeq && pl === playlist; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (pl.playing && pl.currentTime > start + 0.15) {
      ShortcutsNative?.trace?.('intent audio advancing');
      return;
    }
  }
  ShortcutsNative?.trace?.('intent audio unconfirmed');
}

/** Epoch ms of when this iPhone's local session was last updated (0 when none or legacy). */
export function localSessionUpdatedAt() {
  return sessionUpdatedAt;
}
/**
 * Song the player stopped on while the native queue no longer matches it: a song that failed to load or stopped
 * mid-stream (the native queue skips it on its own, which with a bad connection ran through the whole queue in a
 * second), or a queue reloaded for another server address. Native status and track changes are ignored while
 * parked; the next play, skip, or queue tap loads the queue again from that song (`playFrom`).
 */
let parked: { index: number; position: number } | null = null;

function nextKey() {
  keySeq += 1;
  return `q${keySeq}`;
}

function fromLibrary(track: LibraryTrack, order: number, playlistId?: string | null): QueueItem {
  const offline = useOffline.getState().tracks[track.id];
  rememberGain(track);
  return {
    key: nextKey(),
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    albumId: track.album_id,
    artistId: track.artist_id,
    duration: track.duration_sec,
    cover: absoluteUrl(track.cover_url),
    coverFallback: albumCoverPath(track.album_id),
    coverLocal: offline ? localCoverUri(offline) : null,
    kind: 'library',
    library: track,
    order,
    playlistId: playlistId ?? null,
  };
}

/** Queue entries whose native source is a file on disk (download or stream copy): their seeks are exact. */
const onDisk = new Set<string>();

/** File on disk for a library song: its download, else the copy saved while it streamed (`streamCache.ts`). */
function localUri(item: QueueItem) {
  if (item.kind !== 'library') return null;
  const offline = useOffline.getState().tracks[item.id];
  return offline ? localAudioUri(offline) : cachedUri(item.id);
}

/** Downloaded (or already streamed) tracks play from disk; everything else streams from the server. */
function sourceFor(item: QueueItem): AudioSource {
  if (item.kind === 'preview') return { uri: item.library?.stream_url ?? '', name: item.title };
  const local = localUri(item);
  if (local) {
    onDisk.add(item.key);
    return { uri: local, name: item.title };
  }
  onDisk.delete(item.key);
  return { uri: absoluteUrl(withStreamRevision(streamPath(item.library!), item.id)), headers: authHeaders(), name: item.title };
}

/** Swaps one native entry to its file on disk (`replace` from the expo-audio patch). */
function swapToDisk(index: number) {
  const item = usePlayer.getState().queue[index];
  if (!playlist || !item || onDisk.has(item.key) || !localUri(item)) return false;
  (playlist as unknown as { replace: (source: AudioSource, index: number) => void }).replace(sourceFor(item), index);
  return true;
}

// --- Copy of the streamed song (exact seeks once it is on disk) ---------------

/** Seconds a streamed song must play without buffering before its copy is saved (never competes with a weak start). */
const CACHE_AFTER = 10;
/** A seek waiting for the song's file on disk to load (seeking an item that is not ready yet is unsafe). */
let seekAfterSwap: { key: string; seconds: number; resume: boolean; reloaded: boolean } | null = null;
const caching = { key: null as string | null, heard: 0, last: 0, started: false };

/** Called on every status update: starts saving the current streamed song once playback is steady. */
function cacheWhenSteady(index: number, time: number, playing: boolean, buffering: boolean) {
  const item = usePlayer.getState().queue[index];
  if (!item || item.kind !== 'library' || !item.library || onDisk.has(item.key)) return;
  if (caching.key !== item.key) Object.assign(caching, { key: item.key, heard: 0, last: time, started: false });
  const delta = time - caching.last;
  caching.last = time;
  if (caching.started) return;
  if (buffering) caching.heard = 0;
  else if (playing && delta > 0 && delta < 2) caching.heard += delta;
  if (caching.heard < CACHE_AFTER) return;
  caching.started = true;
  cacheTrack(item.library);
}

/** Seconds before the end at which the next streamed song is saved, so it starts at once even on a weak connection. */
const PREFETCH_BEFORE = 30;
let prefetched: string | null = null;

/** Called on every status update: near the end of a song, saves the next one (it then plays from disk). */
function prefetchNext(time: number, duration: number, buffering: boolean) {
  if (buffering || !duration || duration - time > PREFETCH_BEFORE) return;
  const next = usePlayer.getState().queue[crossfade.nextIndex()];
  if (!next || next.kind !== 'library' || !next.library || onDisk.has(next.key) || prefetched === next.key) return;
  prefetched = next.key;
  cacheTrack(next.library);
}

setCacheInUse(() => new Set(usePlayer.getState().queue.map((item) => item.id)));

// A copy is ready: queued entries of that song play it from disk; the current one switches at its next seek.
onCached((id) => {
  if (!playlist || !nativeLoaded || parked) return;
  const { queue, index } = usePlayer.getState();
  for (let i = index + 1; i < queue.length; i++) {
    if (queue[i].id === id && swapToDisk(i)) crossfade.reset();
  }
});

// An edited or replaced library file was invalidated: reload every matching queue entry from the server.
onInvalidated((id) => {
  if (!playlist || !nativeLoaded || useOffline.getState().tracks[id]) return;
  const { queue, index, playing } = usePlayer.getState();
  const replacer = playlist as unknown as { replace: (source: AudioSource, index: number) => void };
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    if (item.kind !== 'library' || item.id !== id) continue;
    if (caching.key === item.key) {
      caching.key = null;
      caching.heard = 0;
      caching.started = false;
    }
    if (i === index) {
      crossfade.dispose();
      pendingSeek = null;
      seekAfterSwap = null;
      if (parked) {
        parked = { index, position: 0 };
        replacer.replace(sourceFor(item), i);
        usePlayer.setState({ position: 0 });
      } else if (playing) {
        playlist.pause();
        replacer.replace(sourceFor(item), i);
        usePlayer.setState({ position: 0 });
        playlist.play();
      } else {
        replacer.replace(sourceFor(item), i);
        usePlayer.setState({ position: 0 });
      }
    } else {
      replacer.replace(sourceFor(item), i);
      crossfade.reset();
    }
  }
});

/**
 * Length of the song at a queue index: exact native duration for files on disk (loaded with precise timing),
 * otherwise Jellyfin's measured length for streamed library songs (iOS only estimates stream length).
 */
function songDuration(index: number, native: number) {
  const item = usePlayer.getState().queue[index];
  if (item && onDisk.has(item.key) && native > 0) return native;
  return (item?.kind === 'library' && item.duration > 0 ? item.duration : native) || 0;
}

/** 1, or less while the sleep timer fades the music out (`sleepTimer.ts`). */
let sleepFactor = 1;

/** Sets the sleep timer's fade level (0-1) on top of every song's own level. */
export function setSleepFactor(factor: number) {
  sleepFactor = Math.max(0, Math.min(1, factor));
  applyVolume();
}

/** Player volume of a queue entry: the volume stabilizer's level for library songs, full for previews. */
function itemVolume(item: QueueItem | undefined) {
  return (item?.kind === 'library' ? volumeFor(item.id, item.library?.normalization_gain) : 1) * sleepFactor;
}

/** Sets the queue player to the current song's level (during a crossfade, native updates the incoming target). */
function applyVolume() {
  if (!playlist) return;
  const volume = itemVolume(usePlayer.getState().queue[playlist.currentIndex]);
  if (Math.abs(playlist.volume - volume) > 0.001) playlist.volume = volume;
}

useLoudness.subscribe((state, previous) => {
  if (state.enabled !== previous.enabled) applyVolume();
});

usePreferences.subscribe((state, previous) => {
  if (state.prefs?.crossfade_seconds !== previous.prefs?.crossfade_seconds) crossfade.dispose();
});

let audioModeReady: Promise<void> | null = null;
function ensureAudioMode() {
  audioModeReady ??= setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,
    interruptionMode: 'doNotMix',
  }).catch((error) => {
    audioModeReady = null;
    console.warn('[player] setAudioModeAsync failed', error);
  });
  return audioModeReady;
}

async function prepareAudio() {
  await ensureAudioMode();
  // Explicitly activate AVAudioSession before play() so background App Intents hold an active audio session
  // even when expo-audio's cached sessionIsActive flag is stale after app suspension.
  await setIsAudioActiveAsync(true).catch(() => ShortcutsNative?.trace?.('audio activation failed'));
}

function getPlaylist() {
  if (!playlist) {
    playlist = createAudioPlaylist({ loop: 'none', updateInterval: 500 });
    let lastState = '';
    let lastLog = 0;
    playlist.addListener('playlistStatusUpdate', (status) => {
      const state = `index=${status.currentIndex} playing=${status.playing} buffering=${status.isBuffering} loaded=${status.isLoaded}`;
      if (state !== lastState || (status.playing && Date.now() - lastLog > 30000)) {
        ShortcutsNative?.trace?.(`${AppState.currentState} ${state} t=${status.currentTime.toFixed(2)}`);
        lastState = state;
        lastLog = Date.now();
      }
      // Parked: the native queue may have moved past the song, but the player keeps showing it.
      if (parked) {
        if (status.playing) playlist?.pause();
        return usePlayer.setState({ playing: false, buffering: false });
      }
      tracker.tick(status.currentTime, status.playing);
      cacheWhenSteady(status.currentIndex, status.currentTime, status.playing, status.isBuffering);
      prefetchNext(status.currentTime, songDuration(status.currentIndex, status.duration), status.isBuffering);
      const swap = seekAfterSwap;
      // Updates queued before the swap still describe the old (loaded) item: wait for the new one to load.
      if (swap && !status.isLoaded) swap.reloaded = true;
      if (swap?.reloaded && status.isLoaded && usePlayer.getState().queue[status.currentIndex]?.key === swap.key) {
        seekAfterSwap = null;
        playlist!.seekTo(swap.seconds).then(() => {
          if (swap.resume) playlist?.play();
        });
      }
      if (status.playing) {
        clearStarting();
        sessionUpdatedAt = Date.now();
        const activeItem = usePlayer.getState().queue[status.currentIndex];
        if (activeItem && lockScreenKey !== activeItem.key) updateLockScreen();
      }
      const duration = songDuration(status.currentIndex, status.duration);
      crossfade.check(status.currentTime, duration, status.playing, status.isBuffering, status.currentIndex);
      applyVolume();
      usePlayer.setState({
        playing: status.playing,
        buffering: status.isBuffering,
        // A restored song reports 0 until it plays; keep showing where it stopped.
        position: seekAfterSwap?.seconds ?? pendingSeek ?? status.currentTime,
        duration,
        index: status.currentIndex,
      });
    });
    playlist.addListener('trackChanged', ({ currentIndex }) => {
      seekAfterSwap = null;
      crossfade.reset();
      if (parked) return;
      pendingSeek = null;
      restoredIdle = false;
      sessionUpdatedAt = Date.now();
      usePlayer.setState({ index: currentIndex, position: 0 });
      applyVolume();
      onTrackStart();
    });
    // Emitted by the patched expo-audio (patches/expo-audio+58.0.12.patch), not in its typings.
    (playlist as unknown as TrackFailedEmitter).addListener('trackFailed', onTrackFailed);
  }
  return playlist;
}

type TrackFailedEvent = { index: number; error: string; code: number };
type TrackFailedEmitter = { addListener: (event: 'trackFailed', listener: (event: TrackFailedEvent) => void) => void };
const retriedPreviewKeys = new Set<string>();
let previewReqSeq = 0;

/** Deezer preview URLs carry a 15-minute `exp=` Unix timestamp (shorter than server recommendation caches). */
function previewExpired(url: string): boolean {
  const match = /\bexp=(\d+)\b/.exec(url);
  if (!match) return false;
  return Number(match[1]) * 1000 <= Date.now() + 30_000;
}

async function fetchFreshPreview(id: string): Promise<string | null> {
  if (!/^(deezer|itunes):\d+$/.test(id)) return null;
  try {
    const res = await api<{ preview_url?: string }>(`/api/preview/${encodeURIComponent(id)}`, { timeoutMs: 10000 });
    return res.preview_url || null;
  } catch {
    return null;
  }
}

function onTrackFailed({ index, error, code }: TrackFailedEvent) {
  ShortcutsNative?.trace?.(`track failed index=${index} code=${code}`);
  // Only the first failure counts: songs after it fail too while the connection is down.
  if (parked || !nativeLoaded) return;
  const item = usePlayer.getState().queue[index];
  if (!item) return;
  console.warn(`[player] could not play "${item.title}" (${code}): ${error}`);
  playSeq += 1;
  clearStarting();
  parked = { index, position: 0 };
  crossfade.dispose();
  tracker.flush();
  playlist?.pause();
  usePlayer.setState({ index, playing: false, buffering: false, position: 0, duration: item.duration });
  saveSession();
  // An expired Deezer preview URL fails with -1102 (403); ask the server for a fresh link once.
  if (item.kind === 'preview') {
    if (!retriedPreviewKeys.has(item.key)) {
      retriedPreviewKeys.add(item.key);
      void fetchFreshPreview(item.id).then((fresh) => {
        if (parked?.index !== index || usePlayer.getState().queue[index]?.key !== item.key) return;
        if (fresh && item.library) {
          item.library.stream_url = fresh;
          const nextQueue = [...usePlayer.getState().queue];
          nextQueue[index] = { ...item, library: { ...item.library, stream_url: fresh } };
          usePlayer.setState({ queue: nextQueue });
          const pl = getPlaylist();
          (pl as unknown as { replace: (source: AudioSource, idx: number) => void }).replace(sourceFor(nextQueue[index]), index);
          unpark();
          playFrom(index, 0);
        } else {
          toast(i18n.t('player.playFailed', { title: item.title }));
        }
      });
      return;
    }
    toast(i18n.t('player.playFailed', { title: item.title }));
    return;
  }
  // Another address of the server may answer (VPN stuck at home, Wi-Fi left): then play on at once.
  useAuth
    .getState()
    .pickServer()
    .then((changed) => {
      if (parked?.index !== index) return;
      if (changed) usePlayer.getState().toggle();
      else toast(i18n.t('player.playFailed', { title: item.title }));
    });
}

/** Leaves the parked state; returns where it stopped, or null when it was not parked. */
function unpark() {
  const at = parked;
  parked = null;
  return at;
}

/** Loads the queue again from a song (after a failure or an address switch) and plays it. */
function playFrom(index: number, position = 0) {
  crossfade.dispose();
  pendingSeek = null;
  restoredIdle = false;
  markStarting();
  sessionUpdatedAt = Date.now();
  const seq = ++playSeq;
  const pl = getPlaylist();
  const item = usePlayer.getState().queue[index];
  usePlayer.setState({ index, position });
  lastStartPromise = prepareAudio().then(async () => {
    if (seq !== playSeq) return;
    // The native queue announces the song (trackChanged, which starts it here) only when its index changes.
    const sameIndex = pl.currentIndex === index;
    pl.skipTo(index);
    if (position > 0 && item && onDisk.has(item.key)) {
      await pl.seekTo(position).catch(() => undefined);
      if (seq !== playSeq) return;
    }
    pl.play();
    if (position > 0 && (!item || !onDisk.has(item.key))) pl.seekTo(position);
    if (sameIndex) onTrackStart();
  });
}

/**
 * The server address changed: streamed songs in the native queue still point at the old one. While a song
 * plays, starts, buffers, or is already on disk, keep it untouched and replace only the upcoming songs;
 * otherwise reload the whole queue paused on the current song.
 */
function serverChanged() {
  if (!nativeLoaded || !playlist) return;
  const { queue, index, position, playing, buffering } = usePlayer.getState();
  const offline = useOffline.getState().tracks;
  if (!queue.some((item) => item.kind === 'library' && !offline[item.id])) return;
  const current = queue[index];
  if ((playing || buffering || starting || (current && onDisk.has(current.key))) && !parked) {
    replaceUpcoming(queue.slice(index + 1));
    return;
  }
  playSeq += 1;
  clearStarting();
  parked = parked ?? { index, position: pendingSeek ?? position };
  crossfade.dispose();
  playlist.pause();
  playlist.clear();
  for (const item of queue) playlist.add(sourceFor(item));
}

useAuth.subscribe((state, previous) => {
  if (state.serverUrl !== previous.serverUrl && previous.serverUrl) serverChanged();
});

// --- Crossfade -------------------------------------------------------------

type CrossfadePlaylist = AudioPlaylist & {
  scheduleCrossfade?: (nextIndex: number, fadeAt: number, fadeDuration: number, targetVolume: number) => void;
  cancelCrossfade?: () => void;
  isCrossfading?: boolean;
};

/** Seconds before the fade starts at which the next song is preloaded into the second native player. */
const CROSSFADE_PREPARE_LEAD = 6;

/**
 * Native dual-deck crossfade (`patches/expo-audio+58.0.12.patch`): 6 s before the fade starts, the next song
 * is preloaded into a second AVQueuePlayer at 0:00 (volume 0). At `duration - crossfade_seconds`, AVFoundation
 * triggers the transition on a boundary time observer: the outgoing song keeps playing untouched and fades out
 * while the incoming song starts at 0:00 and fades in on an equal-power (cos/sin) curve. Lock screen, history,
 * and lyrics switch immediately to the incoming song without touching the outgoing playback.
 */
const crossfade = {
  scheduled: null as { key: string; nextKey: string; seconds: number } | null,

  get fading() {
    return !!(playlist as CrossfadePlaylist | null)?.isCrossfading;
  },

  seconds() {
    return usePreferences.getState().prefs?.crossfade_seconds ?? 0;
  },

  nextIndex() {
    const { queue, index, repeat } = usePlayer.getState();
    if (repeat === 'single' || !queue.length) return -1;
    if (index + 1 < queue.length) return index + 1;
    return repeat === 'all' && queue.length > 1 ? 0 : -1;
  },

  /** Called on every status update of the queue player. */
  check(time: number, duration: number, playing: boolean, buffering: boolean, index: number) {
    const pl = playlist as CrossfadePlaylist | null;
    if (!pl || typeof pl.scheduleCrossfade !== 'function') return;
    if (!playing || buffering || pl.isCrossfading) return;
    const seconds = this.seconds();
    const { queue } = usePlayer.getState();
    const item = queue[index];
    const nextIdx = this.nextIndex();
    const nextItem = nextIdx >= 0 ? queue[nextIdx] : undefined;
    if (!seconds || !item || item.kind !== 'library' || !nextItem || !duration || duration < seconds * 2 + 10) {
      if (this.scheduled) this.dispose();
      return;
    }
    const remaining = duration - time;
    if (remaining > seconds + CROSSFADE_PREPARE_LEAD || remaining < 1) return;
    const fadeAt = duration - seconds;
    const nextVolume = itemVolume(nextItem);
    if (
      this.scheduled &&
      this.scheduled.key === item.key &&
      this.scheduled.nextKey === nextItem.key &&
      this.scheduled.seconds === seconds
    ) {
      // Refresh the incoming target volume if volume stabilizer or sleep timer changed.
      pl.scheduleCrossfade(nextIdx, fadeAt, seconds, nextVolume);
      return;
    }
    this.scheduled = { key: item.key, nextKey: nextItem.key, seconds };
    pl.scheduleCrossfade(nextIdx, fadeAt, seconds, nextVolume);
  },

  /** Clears JS tracking after the native deck swaps or an upcoming source is replaced. */
  reset() {
    this.scheduled = null;
  },

  /** Cancels any scheduled or in-progress crossfade in native. */
  dispose() {
    this.scheduled = null;
    (playlist as CrossfadePlaylist | null)?.cancelCrossfade?.();
  },
};

// --- Lock screen artwork ---------------------------------------------------

const artDir = new Directory(Paths.cache, 'art');

/** Songs whose server artwork was missing, and when: asked again after a while (new songs get it later). */
const noArtwork = new Map<string, number>();
const ARTWORK_RETRY_MS = 2 * 60 * 1000;

/**
 * The lock screen loads artwork without auth headers, so server covers are cached to disk first.
 * Also used for the full player's background color (a file on disk, or a remote URL for previews).
 */
export async function artworkFor(item: QueueItem): Promise<string | undefined> {
  if (item.coverLocal) return item.coverLocal;
  if (!item.cover || Date.now() - (noArtwork.get(item.id) ?? 0) < ARTWORK_RETRY_MS) return undefined;
  if (item.kind === 'preview') return item.cover;
  try {
    if (!artDir.exists) artDir.create({ intermediates: true });
    const file = new File(artDir, `${item.id}.jpg`);
    if (!file.exists && !(await saveArtwork([item.cover, item.coverFallback], file))) {
      noArtwork.set(item.id, Date.now());
      return undefined;
    }
    return file.uri;
  } catch {
    return undefined;
  }
}

async function updateLockScreen() {
  const { queue, index } = usePlayer.getState();
  const item = queue[index];
  if (!item || !playlist) return;
  lockScreenKey = item.key;
  const metadata = { title: item.title, artist: item.artist, albumTitle: item.album };
  // Always call setActiveForLockScreen rather than updateLockScreenMetadata: native updateLockScreenMetadata
  // silently no-ops if isActiveForLockScreen or MediaController.activePlayable ever dropped out of sync.
  playlist.setActiveForLockScreen(true, metadata, LOCK_SCREEN_OPTIONS);
  lockScreenActive = true;
  const artworkUrl = await artworkFor(item);
  if (artworkUrl && usePlayer.getState().queue[usePlayer.getState().index]?.key === item.key) {
    playlist.setActiveForLockScreen(true, { ...metadata, artworkUrl }, LOCK_SCREEN_OPTIONS);
  }
}

// --- Listening history (online + offline sync queue) -----------------------

type PendingPlay = {
  source: 'downloaded' | 'jellyfin';
  track: { id: string; title: string; artist: string; album: string; duration: number; cover_url: string };
  played_at: number;
  listened: number;
};

export type LocalHistoryEntry = {
  key: string;
  track: LibraryTrack;
  playedAt: number;
};

const pendingPlaysFile = new File(supportDir, 'pending-plays.json');
let pendingPlays: PendingPlay[] | null = null;
let flushingPending = false;

function readPendingPlays(): PendingPlay[] {
  if (pendingPlays !== null) return pendingPlays;
  try {
    if (pendingPlaysFile.exists) {
      const parsed = JSON.parse(pendingPlaysFile.textSync());
      if (Array.isArray(parsed)) {
        pendingPlays = parsed;
        return pendingPlays;
      }
    }
  } catch {
    // Corrupted queue file: start fresh.
  }
  pendingPlays = [];
  return pendingPlays;
}

function writePendingPlays(list: PendingPlay[]) {
  pendingPlays = list.slice(-200);
  try {
    if (!pendingPlays.length) {
      if (pendingPlaysFile.exists) pendingPlaysFile.delete();
      return;
    }
    if (!supportDir.exists) supportDir.create({ intermediates: true });
    pendingPlaysFile.writeSync(JSON.stringify(pendingPlays));
  } catch {
    // Best effort.
  }
}

function enqueuePendingPlay(entry: PendingPlay) {
  const list = [...readPendingPlays()];
  const existing = list.findIndex((p) => p.track.id === entry.track.id && Math.abs(p.played_at - entry.played_at) < 30);
  if (existing >= 0) {
    list[existing] = { ...list[existing], listened: Math.max(list[existing].listened, entry.listened) };
  } else {
    list.push(entry);
  }
  writePendingPlays(list);
}

/** Syncs offline listening history to the server once reachable again. */
export async function flushPendingPlays() {
  if (flushingPending) return;
  const { status, unreachable, user } = useAuth.getState();
  if (status !== 'signedIn' || unreachable || user?.is_guest) return;
  const list = readPendingPlays();
  if (!list.length) return;
  flushingPending = true;
  try {
    const remaining: PendingPlay[] = [];
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      try {
        await api('/api/history/plays', {
          method: 'POST',
          body: { source: entry.source, track: entry.track, played_at: entry.played_at, listened: entry.listened },
          timeoutMs: 6000,
        });
      } catch {
        remaining.push(...list.slice(i));
        break;
      }
    }
    writePendingPlays(remaining);
  } finally {
    flushingPending = false;
  }
}

/** Recent library plays on this iPhone (newest first), kept for the hybrid Queue History even offline. */
export const useLocalHistory = create<{ entries: LocalHistoryEntry[] }>(() => ({ entries: [] }));

function rememberLocalPlay(item: QueueItem) {
  if (item.kind !== 'library' || !item.library) return;
  const { entries } = useLocalHistory.getState();
  if (entries[0]?.track.id === item.id && Date.now() - entries[0].playedAt < 30_000) return;
  useLocalHistory.setState({
    entries: [{ key: `lh-${Date.now()}-${item.id}`, track: item.library, playedAt: Date.now() }, ...entries].slice(0, 40),
  });
}

const tracker = {
  playId: null as number | null,
  listened: 0,
  lastTime: 0,
  lastSent: 0,
  duration: 0,
  startedAt: 0,
  currentSource: 'jellyfin' as 'preview' | 'downloaded' | 'jellyfin',
  currentPayload: null as PendingPlay['track'] | null,
  tick(time: number, playing: boolean) {
    const delta = time - this.lastTime;
    // Count heard seconds only; seeks jump more than one update interval.
    if (playing && delta > 0 && delta < 2) this.listened += delta;
    this.lastTime = time;
    if (this.playId && this.listened - this.lastSent >= 15) this.flush();
  },
  flush() {
    if (this.listened <= 0) return;
    if (!this.playId) {
      if (this.currentPayload && this.currentSource !== 'preview' && this.listened >= 15) {
        enqueuePendingPlay({
          source: this.currentSource,
          track: this.currentPayload,
          played_at: this.startedAt,
          listened: Math.round(this.listened),
        });
      }
      return;
    }
    this.lastSent = this.listened;
    api(`/api/history/plays/${this.playId}/progress`, {
      method: 'POST',
      body: { listened: Math.round(this.listened), duration: Math.round(this.duration) },
    }).catch(() => {
      if (this.currentPayload && this.currentSource !== 'preview' && this.listened >= 15) {
        enqueuePendingPlay({
          source: this.currentSource,
          track: this.currentPayload,
          played_at: this.startedAt,
          listened: Math.round(this.listened),
        });
      }
    });
  },
  async start(item: QueueItem) {
    this.flush();
    rememberLocalPlay(item);
    this.playId = null;
    this.listened = 0;
    this.lastSent = 0;
    this.lastTime = 0;
    this.duration = item.duration;
    this.startedAt = Date.now() / 1000;
    const source: 'preview' | 'downloaded' | 'jellyfin' =
      item.kind === 'preview' ? 'preview' : useOffline.getState().tracks[item.id] ? 'downloaded' : 'jellyfin';
    this.currentSource = source;
    const payload = {
      id: item.id,
      title: item.title,
      artist: item.artist,
      album: item.album,
      duration: item.duration,
      cover_url: item.kind === 'preview' ? (item.cover ?? '') : `/api/jellyfin/image/${item.id}`,
    };
    this.currentPayload = source === 'preview' ? null : payload;
    try {
      const res = await api<{ id: number | null }>('/api/history/plays', {
        method: 'POST',
        body: { source, track: payload },
        timeoutMs: 6000,
      });
      this.playId = res.id;
      flushPendingPlays();
    } catch {
      this.playId = null;
    }
  },
};

useAuth.subscribe((s, prev) => {
  if (s.status === 'signedIn' && !s.unreachable && (prev.status !== 'signedIn' || prev.unreachable)) {
    flushPendingPlays();
  }
});

AppState.addEventListener('change', (state) => {
  if (state === 'active') flushPendingPlays();
});

function onTrackStart() {
  const { queue, index } = usePlayer.getState();
  const item = queue[index];
  if (!item) return;
  updateLockScreen();
  tracker.start(item);
}

// --- Shared playback with the account's other devices (see connect.ts) ------

/** A playback state shared between devices: library songs only. */
export type PlaybackSnapshot = {
  tracks: (LibraryTrack & { playlist_id?: string | null })[];
  index: number;
  position: number;
  playing: boolean;
  repeat: RepeatMode;
  shuffle: boolean;
  /** Server epoch ms when this state last changed, if provided by the backend. */
  updatedAt?: number;
};

export type RemoteAction =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'next'
  | 'previous'
  | 'seek'
  | 'skipTo'
  | 'playTracks'
  | 'playNext'
  | 'addToQueue'
  | 'removeAt'
  | 'repeat'
  | 'shuffle';

/** Sends a command to the device that plays the audio; set by connect.ts. */
let sendRemote: ((action: RemoteAction, args?: Record<string, unknown>) => void) | null = null;

export function setRemoteSender(sender: typeof sendRemote) {
  sendRemote = sender;
}

/** True while another device plays the audio: the controls here steer it (a local preview stays local). */
// A modal preview must never send a transport command to another device.
export function pauseForPreview() {
  if (!remoteControlled() && nativeLoaded && !parked && (playlist?.playing || starting)) {
    usePlayer.getState().toggle();
  }
}

function remoteControlled() {
  const { remote, queue, index } = usePlayer.getState();
  return !!sendRemote && remote !== null && queue[index]?.kind !== 'preview';
}

function remote(action: RemoteAction, args?: Record<string, unknown>) {
  sendRemote?.(action, args);
}

/** The native player holds the queue (false while mirroring another device). */
let nativeLoaded = false;

/** Stops the local audio and empties the native queue; the shown state is left as it is. */
function unloadNative() {
  playSeq += 1;
  clearStarting();
  crossfade.dispose();
  tracker.flush();
  if (playlist) {
    playlist.pause();
    playlist.clear();
    if (lockScreenActive) playlist.clearLockScreenControls();
    lockScreenActive = false;
    lockScreenKey = null;
  }
  nativeLoaded = false;
  parked = null;
  pendingSeek = null;
  restoredIdle = false;
}

function snapshotItems(snapshot: PlaybackSnapshot) {
  return snapshot.tracks.map((track, order) => fromLibrary(track, order, track.playlist_id));
}

function sameQueue(items: QueueItem[], tracks: LibraryTrack[]) {
  return items.length === tracks.length && items.every((item, i) => item.kind === 'library' && item.id === tracks[i].id);
}

/** Loads a queue paused at a position; the first play starts there (like a restored session). */
function loadPaused(items: QueueItem[], index: number, position: number, repeat: RepeatMode, shuffle: boolean) {
  unloadNative();
  const pl = getPlaylist();
  for (const item of items) pl.add(sourceFor(item));
  if (items.length) pl.skipTo(index);
  pl.loop = repeat;
  nativeLoaded = items.length > 0;
  pendingSeek = position > 0 ? position : null;
  restoredIdle = true;
  usePlayer.setState({
    queue: items,
    index,
    position,
    duration: items[index]?.duration ?? 0,
    repeat,
    shuffle,
    playing: false,
    buffering: false,
  });
}

// --- Queue editing ---------------------------------------------------------

function load(items: QueueItem[], start: number, startAt = 0) {
  crossfade.dispose();
  parked = null;
  markStarting();
  sessionUpdatedAt = Date.now();
  const seq = ++playSeq;
  const pl = getPlaylist();
  pl.pause();
  pl.clear();
  for (const item of items) pl.add(sourceFor(item));
  nativeLoaded = items.length > 0;
  pendingSeek = null;
  restoredIdle = false;
  const current = items[start];
  usePlayer.setState({ queue: items, index: start, position: startAt, duration: current?.duration ?? 0, remote: null });
  updateLockScreen();
  lastStartPromise = prepareAudio().then(async () => {
    if (seq !== playSeq) return;
    pl.skipTo(start);
    if (startAt > 0 && current && onDisk.has(current.key)) {
      await pl.seekTo(startAt).catch(() => undefined);
      if (seq !== playSeq) return;
    }
    pl.play();
    if (startAt > 0 && (!current || !onDisk.has(current.key))) pl.seekTo(startAt);
    onTrackStart();
  });
}

/** Replaces the entries after the current one, keeping playback untouched. */
function replaceUpcoming(upcoming: QueueItem[]) {
  const pl = getPlaylist();
  const { queue, index } = usePlayer.getState();
  for (let i = queue.length - 1; i > index; i--) pl.remove(i);
  for (const item of upcoming) pl.add(sourceFor(item));
  crossfade.reset();
  usePlayer.setState({ queue: [...queue.slice(0, index + 1), ...upcoming] });
}

function shuffled<T>(items: T[]) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const REPEAT_ORDER: RepeatMode[] = ['none', 'all', 'single'];

export const usePlayer = create<PlayerState>((set, get) => ({
  queue: [],
  index: 0,
  playing: false,
  buffering: false,
  position: 0,
  duration: 0,
  repeat: 'none',
  shuffle: false,
  remote: null,

  playTracks: (tracks, start = 0, options) => {
    if (!tracks.length) return;
    if (remoteControlled()) {
      return remote('playTracks', { tracks, index: start, shuffle: !!options?.shuffle, playlist_id: options?.playlistId ?? null });
    }
    if (options?.playlistId) usePlaylists.getState().played(options.playlistId);
    let items = tracks.map((track, order) => fromLibrary(track, order, options?.playlistId));
    let first = Math.max(0, Math.min(start, items.length - 1));
    const shuffle = options?.shuffle ?? false;
    if (shuffle) {
      const picked = options?.shuffle && start === 0 ? Math.floor(Math.random() * items.length) : first;
      const head = items[picked];
      items = [head, ...shuffled(items.filter((_, i) => i !== picked))];
      first = 0;
    }
    set({ shuffle });
    load(items, first);
  },

  playPreview: (track) => {
    if (!track.preview_url) return;
    const reqSeq = ++previewReqSeq;
    const startWith = (previewUrl: string) => {
      if (reqSeq !== previewReqSeq) return;
      const item: QueueItem = {
        key: nextKey(),
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: 30,
        cover: track.cover_url ?? null,
        coverLocal: null,
        kind: 'preview',
        library: {
          id: track.id,
          title: track.title,
          artist: track.artist,
          album: track.album,
          duration_sec: 30,
          stream_url: previewUrl,
          cover_url: track.cover_url ?? '',
        },
        order: 0,
      };
      // A preview always plays here, even while another device plays the queue (connect.ts mirrors it again after).
      const remoteName = get().remote;
      set({ shuffle: false });
      load([item], 0);
      set({ remote: remoteName });
    };
    if (previewExpired(track.preview_url)) {
      void fetchFreshPreview(track.id).then((fresh) => startWith(fresh ?? track.preview_url!));
      return;
    }
    startWith(track.preview_url);
  },

  playNext: (track) => {
    if (remoteControlled()) return remote('playNext', { track });
    const { queue, index } = get();
    if (!queue.length) return get().playTracks([track]);
    const item = fromLibrary(track, queue.length);
    getPlaylist().insert(sourceFor(item), index + 1);
    crossfade.reset();
    set({ queue: [...queue.slice(0, index + 1), item, ...queue.slice(index + 1)] });
  },

  addToQueue: (track) => {
    if (remoteControlled()) return remote('addToQueue', { track });
    const { queue } = get();
    if (!queue.length) return get().playTracks([track]);
    const item = fromLibrary(track, queue.length);
    getPlaylist().add(sourceFor(item));
    crossfade.reset();
    set({ queue: [...queue, item] });
  },

  removeAt: (i) => {
    const { queue, index } = get();
    if (i === index || i < 0 || i >= queue.length) return;
    if (remoteControlled()) {
      // Shown at once; the other device confirms with its next state.
      set({ queue: queue.filter((_, j) => j !== i), index: i < index ? index - 1 : index });
      return remote('removeAt', { index: i });
    }
    getPlaylist().remove(i);
    crossfade.reset();
    if (parked && i < parked.index) parked.index -= 1;
    set({ queue: queue.filter((_, j) => j !== i), index: i < index ? index - 1 : index });
  },

  skipTo: (i) => {
    if (remoteControlled()) return remote('skipTo', { index: i });
    if (unpark()) return playFrom(i);
    crossfade.dispose();
    markStarting();
    sessionUpdatedAt = Date.now();
    const seq = ++playSeq;
    const pl = getPlaylist();
    lastStartPromise = prepareAudio().then(() => {
      if (seq !== playSeq) return;
      const sameIndex = pl.currentIndex === i;
      pl.skipTo(i);
      pl.play();
      if (sameIndex) onTrackStart();
    });
  },

  toggle: () => {
    ShortcutsNative?.trace?.(`toggle playing=${get().playing} starting=${starting}`);
    if (remoteControlled()) {
      set({ playing: !get().playing });
      return remote('toggle');
    }
    const pl = getPlaylist();
    const { queue, index, position } = get();
    if (!queue.length) return;
    if (!nativeLoaded) {
      // The shown queue came from another device that has left: play it here from the same spot.
      load(queue, index, position);
      return;
    }
    const at = unpark();
    if (at) return playFrom(at.index, at.position);
    if (pl.playing || starting) {
      playSeq += 1;
      clearStarting();
      crossfade.dispose();
      pl.pause();
      tracker.flush();
      sessionUpdatedAt = Date.now();
      saveSession();
    } else {
      markStarting();
      sessionUpdatedAt = Date.now();
      const seq = ++playSeq;
      const current = queue[index];
      const seekTarget = pendingSeek;
      const wasRestoredIdle = restoredIdle;
      pendingSeek = null;
      restoredIdle = false;
      lastStartPromise = prepareAudio().then(async () => {
        if (seq !== playSeq) return;
        if (seekTarget !== null && current && onDisk.has(current.key)) {
          await pl.seekTo(seekTarget).catch(() => undefined);
          if (seq !== playSeq) return;
        }
        pl.play();
        if (seekTarget !== null && (!current || !onDisk.has(current.key))) {
          // First play of a restored streamed session: jump to where it stopped without blocking start.
          pl.seekTo(seekTarget);
        }
        if (wasRestoredIdle) onTrackStart();
        else if (current && lockScreenKey !== current.key) updateLockScreen();
      });
    }
  },

  next: () => {
    if (remoteControlled()) return remote('next');
    const at = unpark();
    if (at) {
      const { queue, repeat } = get();
      if (at.index + 1 < queue.length) return playFrom(at.index + 1);
      if (repeat === 'all') return playFrom(0);
      parked = at;
      return;
    }
    crossfade.dispose();
    getPlaylist().next();
  },

  previous: () => {
    if (remoteControlled()) return remote('previous');
    const at = unpark();
    if (at) return playFrom(at.position > 3 || at.index === 0 ? at.index : at.index - 1);
    crossfade.dispose();
    const pl = getPlaylist();
    if (pl.currentTime > 3 || pl.currentIndex === 0) pl.seekTo(0);
    else pl.previous();
  },

  seek: (seconds) => {
    if (remoteControlled()) {
      set({ position: seconds });
      return remote('seek', { position: seconds });
    }
    // Parked: the native player holds another song; the next play starts from the new spot.
    if (parked) {
      parked.position = seconds;
      set({ position: seconds });
      return;
    }
    // Not loaded yet (restored, never played): remember the new spot for the first play.
    if (pendingSeek !== null) {
      pendingSeek = seconds;
      set({ position: seconds });
      return;
    }
    crossfade.dispose();
    tracker.lastTime = seconds;
    const pl = getPlaylist();
    const { queue, index } = get();
    const item = queue[index];
    // A streamed song seeks by estimate: move it to its file on disk first when there is one (paused, then
    // sought once loaded), else start saving it.
    if (item && !onDisk.has(item.key) && localUri(item)) {
      const resume = pl.playing;
      pl.pause();
      seekAfterSwap = { key: item.key, seconds, resume, reloaded: false };
      set({ position: seconds });
      swapToDisk(index);
      return;
    }
    if (item?.kind === 'library' && item.library && !onDisk.has(item.key)) cacheTrack(item.library);
    pl.seekTo(seconds);
  },

  cycleRepeat: () => {
    const repeat = REPEAT_ORDER[(REPEAT_ORDER.indexOf(get().repeat) + 1) % REPEAT_ORDER.length];
    get().setRepeat(repeat);
  },

  setRepeat: (repeat) => {
    if (remoteControlled()) {
      set({ repeat });
      return remote('repeat', { mode: repeat });
    }
    getPlaylist().loop = repeat;
    crossfade.reset();
    set({ repeat });
  },

  toggleShuffle: () => get().setShuffle(!get().shuffle),

  setShuffle: (on) => {
    if (remoteControlled()) {
      set({ shuffle: on });
      return remote('shuffle', { on });
    }
    const { queue, index, shuffle } = get();
    if (on === shuffle) return;
    const upcoming = queue.slice(index + 1);
    if (upcoming.length) replaceUpcoming(shuffle ? [...upcoming].sort((a, b) => a.order - b.order) : shuffled(upcoming));
    set({ shuffle: on });
  },

  stop: () => {
    unloadNative();
    set({ queue: [], index: 0, playing: false, position: 0, duration: 0 });
  },

  forgetPlaylistEntry: (entryId) => {
    const { queue } = get();
    if (!queue.some((item) => item.playlistId && item.library?.playlist_entry_id === entryId)) return;
    set({ queue: queue.map((item) => (item.playlistId && item.library?.playlist_entry_id === entryId ? { ...item, playlistId: null } : item)) });
  },

  restore: () => {
    if (get().queue.length) return;
    const saved = readSession();
    if (!saved) return;
    let order = 0;
    const items = saved.tracks.map((track, i) => fromLibrary(track, order++, saved.playlists?.[i]));
    sessionUpdatedAt = saved.savedAt ?? 0;
    adoptingSnapshot = true;
    try {
      loadPaused(items, Math.min(saved.index, items.length - 1), saved.position, saved.repeat, saved.shuffle);
      lastSavedPosition = Math.floor(saved.position);
    } finally {
      adoptingSnapshot = false;
    }
  },

  mirror: (snapshot, deviceName) => {
    // Another device plays: no audio here, the controls steer that device.
    if (nativeLoaded) unloadNative();
    const { queue } = get();
    const items = sameQueue(queue, snapshot.tracks)
      ? queue.map((item, i) => ({ ...item, playlistId: snapshot.tracks[i].playlist_id ?? null }))
      : snapshotItems(snapshot);
    const index = Math.max(0, Math.min(snapshot.index, items.length - 1));
    set({
      queue: items,
      index,
      position: snapshot.position,
      duration: items[index]?.duration ?? 0,
      playing: snapshot.playing,
      buffering: false,
      repeat: snapshot.repeat,
      shuffle: snapshot.shuffle,
      remote: deviceName,
    });
  },

  adopt: (snapshot) => {
    // Nobody plays: keep the last shared state here, paused, so play continues it on this device.
    adoptingSnapshot = true;
    try {
      if (snapshot.updatedAt) sessionUpdatedAt = snapshot.updatedAt;
      set({ remote: null });
      const { queue, index } = get();
      if (nativeLoaded && sameQueue(queue, snapshot.tracks) && index === snapshot.index) {
        if (pendingSeek !== null || !get().playing) {
          pendingSeek = snapshot.position > 0 ? snapshot.position : null;
          set({ position: snapshot.position });
        }
        return;
      }
      loadPaused(snapshotItems(snapshot), Math.max(0, Math.min(snapshot.index, snapshot.tracks.length - 1)), snapshot.position, snapshot.repeat, snapshot.shuffle);
      saveSession();
    } finally {
      adoptingSnapshot = false;
    }
  },

  takeOver: (snapshot) => {
    // "Play on this iPhone": the audio moves here and continues where the other device was.
    const items = snapshotItems(snapshot);
    if (!items.length) {
      set({ remote: null });
      return;
    }
    const index = Math.max(0, Math.min(snapshot.index, items.length - 1));
    getPlaylist().loop = snapshot.repeat;
    set({ repeat: snapshot.repeat, shuffle: snapshot.shuffle });
    load(items, index, snapshot.position);
  },

  release: (deviceName) => {
    // Another device took the audio: stop here and mirror it.
    unloadNative();
    set({ remote: deviceName, playing: false, buffering: false });
  },
}));

// A song that finishes downloading while it waits in the queue switches to the local file, so it never streams.
useOffline.subscribe((state, prev) => {
  if (!playlist || !nativeLoaded || state.tracks === prev.tracks) return;
  const { queue, index } = usePlayer.getState();
  for (let i = index + 1; i < queue.length; i++) {
    const item = queue[i];
    if (item.kind !== 'library' || !state.tracks[item.id] || prev.tracks[item.id]) continue;
    if (swapToDisk(i)) crossfade.reset();
  }
});

// --- Last session (restored at launch) --------------------------------------

type SavedSession = {
  tracks: LibraryTrack[];
  /** Playlist each song was played from, by position in `tracks`. */
  playlists?: (string | null)[];
  index: number;
  position: number;
  repeat: RepeatMode;
  shuffle: boolean;
  /** Epoch ms when the session was last updated locally (or adopted from the server). */
  savedAt?: number;
};

const sessionFile = new File(supportDir, 'player.json');
let lastSavedPosition = -1;

/** Saves the queue of library songs (previews expire, so they are left out) and where playback is. */
function saveSession() {
  try {
    const { queue, index, position, repeat, shuffle } = usePlayer.getState();
    const current = queue[index];
    const tracks: LibraryTrack[] = [];
    const playlists: (string | null)[] = [];
    let savedIndex = 0;
    for (const item of queue) {
      if (item.kind !== 'library' || !item.library) continue;
      if (item.key === current?.key) savedIndex = tracks.length;
      tracks.push(item.library);
      playlists.push(item.playlistId ?? null);
    }
    if (!tracks.length) {
      if (sessionFile.exists) sessionFile.delete();
      lastSavedPosition = -1;
      return;
    }
    const savedPos = current?.kind === 'library' ? Math.floor(position) : 0;
    const session: SavedSession = {
      tracks,
      playlists,
      index: savedIndex,
      position: savedPos,
      repeat,
      shuffle,
      savedAt: sessionUpdatedAt || Date.now(),
    };
    if (!supportDir.exists) supportDir.create({ intermediates: true });
    sessionFile.writeSync(JSON.stringify(session));
    lastSavedPosition = savedPos;
  } catch (error) {
    console.warn('[player] could not save the session', error);
  }
}

function readSession(): SavedSession | null {
  try {
    if (!sessionFile.exists) return null;
    const session = JSON.parse(sessionFile.textSync()) as SavedSession;
    return session.tracks?.length ? session : null;
  } catch {
    return null;
  }
}

// Save on queue/track/mode changes, on pause, when backgrounded, and at most every 30 s while playing
// (avoiding needless full-queue flash writes when nothing changed).
let lastSave = 0;
usePlayer.subscribe((state, prev) => {
  if (adoptingSnapshot) return;
  const now = Date.now();
  const structural =
    state.queue !== prev.queue ||
    state.index !== prev.index ||
    state.repeat !== prev.repeat ||
    state.shuffle !== prev.shuffle ||
    (prev.playing && !state.playing);
  const periodic = state.playing && now - lastSave > 30_000 && Math.abs(Math.floor(state.position) - lastSavedPosition) >= 5;
  if (structural || periodic) {
    if (structural && state.remote === null) sessionUpdatedAt = now;
    lastSave = now;
    saveSession();
  }
});

AppState.addEventListener('change', (state) => {
  if (state === 'active') return;
  const { queue, position } = usePlayer.getState();
  if (queue.length && Math.floor(position) !== lastSavedPosition) {
    lastSave = Date.now();
    saveSession();
  }
});

/** The playback time right now (the store's `position` updates only twice a second), for the lyrics editor. */
export function exactPosition() {
  const { position, remote } = usePlayer.getState();
  if (remote || !playlist) return position;
  return playlist.currentTime;
}

export function useCurrentItem() {
  return usePlayer((s) => s.queue[s.index]);
}
