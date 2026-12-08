import type { TFunction } from 'i18next';
import { api } from './api';
import { usePlaylists } from './playlists';
import type { LibraryTrack } from './types';

export type StatsPeriod = 'week' | 'month' | 'year' | 'all';

export type StatTrack = {
  id: string;
  title: string;
  artist: string;
  album: string;
  cover_url: string;
  duration: number;
  plays: number;
  minutes: number;
  peak_day: string | null;
  peak_day_plays: number;
};

export type StatArtist = {
  artist: string;
  plays: number;
  minutes: number;
  tracks: number;
  cover_url: string;
  share_pct: number;
};

export type StatAlbum = {
  album: string;
  artist: string;
  plays: number;
  minutes: number;
  cover_url: string;
};

export type TimelineBucket = {
  key: string;
  kind: 'day' | 'month' | 'year';
  weekday?: number;
  day?: number;
  month?: number;
  year?: number;
  minutes: number;
  plays: number;
};

export type TimeOfDayKey = 'morning' | 'afternoon' | 'evening' | 'night';

export type ListeningStats = {
  period: StatsPeriod;
  year: number | null;
  available_years: number[];
  summary: {
    total_seconds: number;
    total_minutes: number;
    previous_minutes: number | null;
    total_plays: number;
    skipped_plays: number;
    unique_tracks: number;
    unique_artists: number;
    unique_albums: number;
    longest_streak_days: number;
    current_streak_days: number;
    active_days: number;
    completion_rate: number;
    offline_plays: number;
    stream_plays: number;
  };
  top_tracks: StatTrack[];
  top_artists: StatArtist[];
  top_albums: StatAlbum[];
  timeline: TimelineBucket[];
  habits: {
    time_of_day: Record<TimeOfDayKey, { minutes: number; pct: number }>;
    dominant_period: TimeOfDayKey;
    weekdays: { day: number; minutes: number; plays: number }[];
    top_weekday: number;
    peak_month: { year: number; month: number; minutes: number; plays: number } | null;
    peak_day: { date: string; minutes: number; plays: number } | null;
    binge_track: { id: string; title: string; artist: string; cover_url: string; date: string; plays: number } | null;
  };
};

const JELLYFIN_ID = /^[0-9a-f]{32}$/;

export function isLibraryTrackId(id: string) {
  return JELLYFIN_ID.test(id);
}

export function statTrackToLibrary(tr: StatTrack): LibraryTrack {
  return {
    id: tr.id,
    title: tr.title,
    artist: tr.artist,
    album: tr.album,
    duration_sec: tr.duration,
    stream_url: `/api/jellyfin/stream/${tr.id}`,
    cover_url: tr.cover_url || `/api/jellyfin/image/${tr.id}`,
  };
}

/** True during December and January, when Home spotlights the year-end Wrapped presentation. */
export function wrappedSpotlightYear(now = new Date()): number | null {
  const month = now.getMonth();
  if (month === 11) return now.getFullYear();
  if (month === 0) return now.getFullYear() - 1;
  return null;
}

export function formatMinutes(minutes: number, t: TFunction) {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return t('stats.minutesShort', { count: rounded });
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m > 0 ? t('stats.hoursMinutesShort', { hours: h, minutes: m }) : t('stats.hoursShort', { count: h });
}

export function shortMonthLabel(month: number, locale: string) {
  return new Date(2024, Math.max(0, month - 1), 1).toLocaleDateString(locale, { month: 'short' });
}

export function longMonthLabel(month: number, locale: string) {
  return new Date(2024, Math.max(0, month - 1), 1).toLocaleDateString(locale, { month: 'long' });
}

/** 0 = Monday .. 6 = Sunday (matches Python datetime.weekday()). */
export function shortWeekdayLabel(day: number, locale: string) {
  // 2024-01-01 was a Monday.
  return new Date(2024, 0, 1 + (day % 7)).toLocaleDateString(locale, { weekday: 'short' });
}

export function longWeekdayLabel(day: number, locale: string) {
  return new Date(2024, 0, 1 + (day % 7)).toLocaleDateString(locale, { weekday: 'long' });
}

export function formatIsoDate(iso: string, locale: string) {
  const [y, m, d] = iso.split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString(locale, { day: 'numeric', month: 'short' });
}

/** Saves the top library tracks of a stats snapshot as a Jellyfin playlist owned by the signed-in user. */
export async function saveTopPlaylist(name: string, tracks: StatTrack[]) {
  const itemIds = tracks.filter((tr) => isLibraryTrackId(tr.id)).slice(0, 25).map((tr) => tr.id);
  if (!itemIds.length) return null;
  const res = await api<{ id: string; name: string }>('/api/jellyfin/playlists', {
    method: 'POST',
    body: { name, item_ids: itemIds },
  });
  if (res?.id) usePlaylists.getState().changed(res.id);
  else usePlaylists.getState().refresh();
  return res;
}
