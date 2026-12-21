import { Directory, File, Paths } from 'expo-file-system';
import { absoluteUrl, authHeaders } from './api';
import { audioExtension, streamPath } from './offline';
import type { LibraryTrack } from './types';

/**
 * Copies of streamed songs, saved while they play (`Caches/stream/<time>_<id>.<ext>`, never shown as downloads).
 * A file on disk seeks exactly; a stream of a variable bitrate MP3 only estimates where a seek lands. The player
 * switches a song to its copy at the next seek (or before it plays, for queued songs). Oldest copies go first
 * beyond 40 songs or 600 MB; iOS may also clear Caches when space runs low.
 */
const dir = new Directory(Paths.cache, 'stream');
const MAX_FILES = 40;
const MAX_BYTES = 600 * 1024 * 1024;

const ready = new Map<string, File>();
const active = new Map<string, Promise<string | null>>();
const listeners = new Set<(id: string) => void>();
const invalidatedListeners = new Set<(id: string) => void>();
const generations = new Map<string, number>();
const revisions = new Map<string, number>();
let scanned = false;
/** Song IDs the player still needs (its queue): never pruned. */
let inUse: () => Set<string> = () => new Set();

function scan() {
  if (scanned) return;
  scanned = true;
  try {
    if (!dir.exists) return;
    for (const entry of dir.list()) {
      if (!(entry instanceof File) || entry.name.endsWith('.part')) continue;
      const id = /^\d+_([^.]+)\./.exec(entry.name)?.[1];
      if (id && new File(dir, entry.name + '.obsolete').exists) {
        entry.delete();
        new File(dir, entry.name + '.obsolete').delete();
      } else if (entry.name.endsWith('.obsolete')) continue;
      else if (id) ready.set(id, entry);
      else entry.delete();
    }
  } catch (error) {
    console.warn('[streamCache] could not read the cache', error);
  }
}

/** The saved copy of a song, or null. */
export function cachedUri(id: string): string | null {
  scan();
  const file = ready.get(id);
  if (file?.exists) return file.uri;
  ready.delete(id);
  return null;
}

/** Appends a cache-busting query parameter once a song has been edited or replaced in this session. */
export function withStreamRevision(path: string, id: string): string {
  const rev = revisions.get(id) ?? 0;
  if (!rev) return path;
  return `${path}${path.includes('?') ? '&' : '?'}v=${rev}`;
}

// A copy already in flight also belongs to the previous version.
export function invalidateStream(id: string) {
  scan();
  generations.set(id, (generations.get(id) ?? 0) + 1);
  revisions.set(id, (revisions.get(id) ?? 0) + 1);
  const file = ready.get(id);
  ready.delete(id);
  for (const listener of invalidatedListeners) listener(id);
  try {
    if (file?.exists) file.delete();
  } catch {
    try {
      if (file?.exists) new File(dir, file.name + '.obsolete').create();
    } catch { /* iOS may have evicted it. */ }
  }
}

export function onCached(listener: (id: string) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function onInvalidated(listener: (id: string) => void) {
  invalidatedListeners.add(listener);
  return () => invalidatedListeners.delete(listener);
}

export function setCacheInUse(get: () => Set<string>) {
  inUse = get;
}

/** Saves a copy of a streamed song once (concurrent calls share the download). */
export function cacheTrack(track: LibraryTrack): Promise<string | null> {
  const existing = cachedUri(track.id);
  if (existing) return Promise.resolve(existing);
  const running = active.get(track.id);
  if (running) return running;
  const gen = generations.get(track.id) ?? 0;
  const task = (async () => {
    const partial = new File(dir, `${track.id}.part`);
    try {
      if (!dir.exists) dir.create({ intermediates: true });
      if (partial.exists) partial.delete();
      await File.downloadFileAsync(absoluteUrl(withStreamRevision(streamPath(track), track.id)), partial, { headers: authHeaders() });
      if ((generations.get(track.id) ?? 0) !== gen) {
        if (partial.exists) partial.delete();
        return null;
      }
      const file = new File(dir, `${Date.now()}_${track.id}.${audioExtension(track.path)}`);
      partial.moveSync(file);
      ready.set(track.id, file);
      prune();
      for (const listener of listeners) listener(track.id);
      return file.uri;
    } catch {
      try {
        if (partial.exists) partial.delete();
      } catch {
        // Best effort.
      }
      return null;
    } finally {
      active.delete(track.id);
    }
  })();
  active.set(track.id, task);
  return task;
}

function prune() {
  const keep = inUse();
  // Oldest first: names start with the save time.
  const entries = [...ready.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
  let bytes = entries.reduce((sum, [, file]) => sum + (file.size ?? 0), 0);
  let count = entries.length;
  for (const [id, file] of entries) {
    if (count <= MAX_FILES && bytes <= MAX_BYTES) break;
    if (keep.has(id)) continue;
    const size = file.size ?? 0;
    try {
      file.delete();
    } catch {
      continue;
    }
    ready.delete(id);
    count -= 1;
    bytes -= size;
  }
}
