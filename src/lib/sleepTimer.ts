import { create } from 'zustand';
import { setSleepFactor, usePlayer } from './player';

/** Seconds over which the music fades out before the timer pauses it. */
const FADE_SECONDS = 8;

type SleepState = {
  /** When the timer pauses the music (ms), `track` for the end of the current song, or null when off. */
  endsAt: number | 'track' | null;
  /** Whole minutes left (shown in the player's menu), refreshed every second while a timed timer runs. */
  minutesLeft: number;
  set: (choice: number | 'track' | null) => void;
};

let ticker: ReturnType<typeof setInterval> | null = null;
/** Queue entry playing when "end of the song" was chosen. */
let trackKey: string | null = null;

function currentKey() {
  const { queue, index } = usePlayer.getState();
  return queue[index]?.key ?? null;
}

function finish() {
  if (ticker) clearInterval(ticker);
  ticker = null;
  trackKey = null;
  useSleepTimer.setState({ endsAt: null, minutesLeft: 0 });
  if (usePlayer.getState().playing) usePlayer.getState().toggle();
  // Back to full level for the next play (the pause already happened, so nothing is heard).
  setTimeout(() => setSleepFactor(1), 300);
}

function tick() {
  const { endsAt } = useSleepTimer.getState();
  if (endsAt === null) return;
  const { position, duration } = usePlayer.getState();
  const left = endsAt === 'track' ? duration - position : (endsAt - Date.now()) / 1000;
  if (endsAt !== 'track') useSleepTimer.setState({ minutesLeft: Math.max(1, Math.ceil(left / 60)) });
  if (endsAt === 'track' && (!duration || left > FADE_SECONDS)) return setSleepFactor(1);
  if (left <= 0.3) return finish();
  setSleepFactor(Math.min(1, left / FADE_SECONDS));
}

/**
 * Sleep timer (the full player's "..." menu): pauses the music after a time or at the end of the current song,
 * fading it out over the last seconds. Lives only in memory: a restart turns it off.
 */
export const useSleepTimer = create<SleepState>((set) => ({
  endsAt: null,
  minutesLeft: 0,
  set: (choice) => {
    if (ticker) clearInterval(ticker);
    ticker = null;
    setSleepFactor(1);
    if (choice === null) {
      trackKey = null;
      set({ endsAt: null, minutesLeft: 0 });
      return;
    }
    trackKey = choice === 'track' ? currentKey() : null;
    set({ endsAt: choice === 'track' ? 'track' : Date.now() + choice * 60_000, minutesLeft: choice === 'track' ? 0 : choice });
    ticker = setInterval(tick, 500);
  },
}));

// End of the song: the queue moved on (also when the fade did not catch the very end), so stop there.
usePlayer.subscribe((state, previous) => {
  if (useSleepTimer.getState().endsAt !== 'track' || !trackKey) return;
  const key = state.queue[state.index]?.key ?? null;
  if (key === (previous.queue[previous.index]?.key ?? null) || key === trackKey) return;
  // Skipped by hand (not near its end; a crossfade moves on up to 12 s early): the timer follows to the new song.
  if (previous.duration - previous.position > 15) {
    trackKey = key;
    setSleepFactor(1);
    return;
  }
  finish();
  usePlayer.getState().seek(0);
});
