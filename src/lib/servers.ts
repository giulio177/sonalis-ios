import { api } from './api';

/** One address of the same Sonalis server; `local` addresses (home network) are preferred when they answer. */
export type ServerAddress = { url: string; local: boolean };

/**
 * Home network guess for a new address: private IPv4 ranges and `.local` names. Tailscale addresses
 * (100.64.0.0/10) and domains count as outside. The user can change it in Settings.
 */
export function looksLocal(url: string) {
  const host = /^https?:\/\/(\[[^\]]+\]|[^/:]+)/i.exec(url)?.[1]?.toLowerCase() ?? '';
  if (host === 'localhost' || host.endsWith('.local')) return true;
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (!ip) return false;
  const a = Number(ip[1]);
  const b = Number(ip[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Home network addresses first, then the others, each group in the user's order. */
export function byPreference(addresses: ServerAddress[]) {
  return [...addresses.filter((a) => a.local), ...addresses.filter((a) => !a.local)];
}

/**
 * Asks every address at once whether it is this server with this session, and returns the most preferred one
 * that answers (it waits for better addresses only, never for worse ones), or null when none answers.
 */
export async function preferredReachable(addresses: ServerAddress[], token: string | null, timeoutMs = 3000) {
  const ordered = byPreference(addresses);
  const answers = ordered.map((address) =>
    api<{ authenticated: boolean }>('/api/auth/session', { server: address.url, token, timeoutMs }).then(
      (session) => !!session.authenticated,
      () => false,
    ),
  );
  for (let i = 0; i < ordered.length; i++) {
    if (await answers[i]) return ordered[i].url;
  }
  return null;
}
