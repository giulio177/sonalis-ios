import { create } from 'zustand';
import { api } from './api';
import { useAuth } from './auth';
import { invalidateStream } from './streamCache';
import type { DownloadJob } from './types';

/** Statuses still in progress (the server keeps them, with failed and interrupted ones, in the live queue). */
const RUNNING = new Set(['pending', 'downloading', 'tagging', 'moving', 'jellyfin_sync']);
const MAX_FINISHED = 8;

function replacedItemId(job: DownloadJob): string | null {
  if (job.track.source !== 'replace') return null;
  return job.track.jellyfin_id || job.track.id.replace(/^jellyfin:/, '') || null;
}

/** Watches a replacement job (initial or retried) until completion and drops stale cached streams. */
export async function followReplacement(id: string, jobId: string) {
  invalidateStream(id);
  const token = useAuth.getState().token;
  for (let attempt = 0; attempt < 240; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    if (useAuth.getState().token !== token) return;
    const job = await api<DownloadJob>(`/api/download/job/${jobId}`).catch(() => null);
    if (!job) continue;
    if (!isRunning(job)) {
      if (job.status === 'completed') invalidateStream(id);
      void useDownloadQueue.getState().refresh();
      return;
    }
  }
}

type QueueState = {
  /** This account's live queue: running, failed, and interrupted downloads (`/api/download/jobs`). */
  jobs: DownloadJob[];
  /** Downloads that left the queue while it was shown here, newest first (completed or cancelled). */
  finished: DownloadJob[];
  loaded: boolean;
  refresh: () => Promise<void>;
  cancel: (jobId: string) => Promise<void>;
  retry: (jobId: string) => Promise<void>;
  dismiss: (jobId: string) => Promise<void>;
};

export function isRunning(job: DownloadJob) {
  return RUNNING.has(job.status);
}

let refreshing: Promise<void> | null = null;

export const useDownloadQueue = create<QueueState>((set, get) => ({
  jobs: [],
  finished: [],
  loaded: false,

  refresh: () => {
    refreshing ??= (async () => {
      try {
        const jobs = await api<DownloadJob[]>('/api/download/jobs');
        const ids = new Set(jobs.map((job) => job.job_id));
        // A job that left the live queue finished: ask how (completed, cancelled) to show it as done.
        const gone = get().jobs.filter((job) => !ids.has(job.job_id) && isRunning(job));
        const done = await Promise.all(gone.map((job) => api<DownloadJob>(`/api/download/job/${job.job_id}`).catch(() => null)));
        for (const job of done) {
          if (job?.status === 'completed') {
            const itemId = replacedItemId(job);
            if (itemId) invalidateStream(itemId);
          }
        }
        const finished = [
          ...done.filter((job): job is DownloadJob => !!job && !isRunning(job)),
          ...get().finished.filter((job) => !ids.has(job.job_id)),
        ].slice(0, MAX_FINISHED);
        set({ jobs: [...jobs].sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0)), finished, loaded: true });
      } catch {
        // Offline or a guest without a queue: keep what is shown.
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  },

  cancel: async (jobId) => {
    await api(`/api/download/job/${jobId}/cancel`, { method: 'POST' });
    await get().refresh();
  },

  retry: async (jobId) => {
    const retried = await api<DownloadJob>(`/api/download/job/${jobId}/retry`, { method: 'POST' });
    const itemId = replacedItemId(retried);
    if (itemId) void followReplacement(itemId, retried.job_id);
    await get().refresh();
  },

  dismiss: async (jobId) => {
    await api(`/api/download/job/${jobId}/dismiss`, { method: 'POST' });
    set({ jobs: get().jobs.filter((job) => job.job_id !== jobId) });
    await get().refresh();
  },
}));
