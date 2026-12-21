import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { useAuth } from './auth';

type Query = Record<string, string | number | boolean | undefined | null>;
type Result<T> = { key: string | null; data: T | null; error: ApiError | null };

const MAX_CACHE = 120;
const FRESH_MS = 15_000;
const cache = new Map<string, { data: unknown; at: number }>();
const inFlight = new Map<string, Promise<unknown>>();

useAuth.subscribe((state, prev) => {
  if (state.token !== prev.token || state.serverUrl !== prev.serverUrl) {
    cache.clear();
    inFlight.clear();
  }
});

function cacheSet(key: string, data: unknown) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { data, at: Date.now() });
  if (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function fetchShared<T>(cacheKey: string, path: string, query: Query, force: boolean): Promise<T> {
  if (!force) {
    const existing = inFlight.get(cacheKey);
    if (existing) return existing as Promise<T>;
  }
  const req = api<T>(path, { query })
    .then((data) => {
      cacheSet(cacheKey, data);
      return data;
    })
    .finally(() => {
      if (inFlight.get(cacheKey) === req) inFlight.delete(cacheKey);
    });
  inFlight.set(cacheKey, req);
  return req;
}

/** Loads a backend resource with stale-while-revalidate caching and request deduplication. Pass `null` to skip. */
export function useApi<T>(path: string | null, query?: Query) {
  const serverUrl = useAuth((s) => s.serverUrl);
  const token = useAuth((s) => s.token);
  const queryKey = JSON.stringify(query ?? {});
  const key = path ? `${serverUrl}|${token ?? ''}|${path}?${queryKey}` : null;
  const cached = key ? cache.get(key) : undefined;
  const [result, setResult] = useState<Result<T>>(() =>
    cached && key ? { key, data: cached.data as T, error: null } : { key: null, data: null, error: null },
  );
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const fetchNow = useCallback(
    async (force = false): Promise<Result<T>> => {
      try {
        const data = await fetchShared<T>(key!, path!, JSON.parse(queryKey), force);
        return { key, data, error: null };
      } catch (e) {
        const fallback = key ? cache.get(key) : undefined;
        return {
          key,
          data: fallback ? (fallback.data as T) : null,
          error: e instanceof ApiError ? e : new ApiError(500, String(e)),
        };
      }
    },
    [path, queryKey, key],
  );

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const entry = cache.get(key);
    if (entry && attempt === 0 && Date.now() - entry.at < FRESH_MS) return;
    fetchNow(attempt > 0).then((next) => {
      if (!cancelled) setResult(next);
    });
    return () => {
      cancelled = true;
    };
  }, [key, fetchNow, attempt]);

  const current = result.key === key;
  const data = current ? result.data : cached ? (cached.data as T) : null;
  const error = current && !data ? result.error : null;
  return {
    data,
    error,
    loading: !!key && !current && !cached,
    refreshing,
    refresh: async () => {
      if (!key) return;
      setRefreshing(true);
      const next = await fetchNow(true);
      setResult(next);
      setRefreshing(false);
    },
    reload: () => {
      if (key) cache.delete(key);
      setResult({ key: null, data: null, error: null });
      setAttempt((n) => n + 1);
    },
  };
}
