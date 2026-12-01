import { useEffect, useState } from 'react';
import { ArtworkColor } from '../../modules/system-audio';
import { artworkFor, type QueueItem } from './player';

/** Colors already read, by song ID (reading one takes a few milliseconds, but the player reopens often). */
const known = new Map<string, string | null>();

/**
 * Dominant color of a song's artwork (`#rrggbb`), for the full player's background like Apple Music.
 * Null while it loads, for previews (remote artwork), and in builds without the native module.
 */
export function useArtworkColor(item: QueueItem | null | undefined) {
  const id = item?.id;
  const [color, setColor] = useState<{ id: string; value: string | null } | null>(null);

  useEffect(() => {
    if (!item || !ArtworkColor || known.has(item.id)) return;
    let cancelled = false;
    artworkFor(item)
      .then((uri) => (uri?.startsWith('file:') ? ArtworkColor!.dominantColor(uri) : null))
      .catch(() => null)
      .then((value) => {
        known.set(item.id, value);
        if (!cancelled) setColor({ id: item.id, value });
      });
    return () => {
      cancelled = true;
    };
  }, [item]);

  if (!id) return null;
  if (known.has(id)) return known.get(id) ?? null;
  return color?.id === id ? color.value : null;
}
