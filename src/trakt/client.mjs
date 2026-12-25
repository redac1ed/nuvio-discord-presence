import { CONFIG, TRAKT_CONSTANTS, warn } from '../config.mjs';
import { createRateLimitError } from '../utils.mjs';
import { getValidTraktToken } from './auth.mjs';

const REQUEST_TIMEOUT_MS = 8000;
const BASE_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-cache',
  'trakt-api-version': '2',
  'trakt-api-key': CONFIG.traktClientId,
  'User-Agent': TRAKT_CONSTANTS.userAgent,
};

const ENCODED_USER = encodeURIComponent(CONFIG.traktUsername);
const WATCHING_URL = `${TRAKT_CONSTANTS.apiBaseUrl}/users/${ENCODED_USER}/watching?extended=full,images`;
const HISTORY_URL = `${TRAKT_CONSTANTS.apiBaseUrl}/users/${ENCODED_USER}/history?limit=1&extended=full,images`;
const PLAYBACK_URL = `${TRAKT_CONSTANTS.apiBaseUrl}/sync/playback?extended=full,images`;

function buildHeaders(accessToken) {
  const bearer = accessToken || CONFIG.traktAccessToken;
  return bearer ? { ...BASE_HEADERS, Authorization: `Bearer ${bearer}` } : BASE_HEADERS;
}

export async function fetchTraktWatching(accessToken = null) {
  const res = await fetch(WATCHING_URL, {
    headers: buildHeaders(accessToken),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.status === 204) return null;
  if (res.status === 429) throw createRateLimitError('Trakt', res);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Trakt HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

export async function fetchTraktLatestPaused(accessToken = null) {
  if (CONFIG.pauseKeepMs <= 0) return null;
  let token = accessToken || (await getValidTraktToken());
  if (!token) return null;

  const request = (bearer) =>
    fetch(PLAYBACK_URL, {
      headers: buildHeaders(bearer),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

  let res = await request(token);
  if (res.status === 401) {
    const refreshed = await getValidTraktToken({ forceRefresh: true });
    if (refreshed && refreshed !== token) {
      token = refreshed;
      res = await request(token);
    }
  }
  if (res.status === 429) throw createRateLimitError('Trakt playback', res);
  if (!res.ok) {
    const body = await res.text();
    warn('trakt', `/sync/playback HTTP ${res.status}: ${body.slice(0, 160)}`);
    return null;
  }

  const items = await res.json();
  if (!Array.isArray(items) || items.length === 0) return null;

  let newest = null;
  let newestMs = -Infinity;
  for (const item of items) {
    const pausedMs = item.paused_at ? Date.parse(item.paused_at) : NaN;
    if (!Number.isFinite(pausedMs)) continue;
    if (pausedMs > newestMs) {
      newestMs = pausedMs;
      newest = item;
    }
  }
  if (!newest || Date.now() - newestMs > CONFIG.pauseKeepMs) return null;
  return { ...newest, paused: true };
}

export async function fetchLatestHistoryAsWatching() {
  const res = await fetch(HISTORY_URL, {
    headers: buildHeaders(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Trakt history HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const items = await res.json();
  if (!Array.isArray(items) || items.length === 0) return null;

  const item = items[0];
  const runtimeMin =
    item.type === 'episode'
      ? Number(item.episode?.runtime || item.show?.runtime || 24)
      : Number(item.movie?.runtime || 90);
  const now = Date.now();
  return {
    ...item,
    action: 'scrobble',
    started_at: new Date(now - 2 * 60_000).toISOString(),
    expires_at: new Date(now + Math.max(5, runtimeMin - 2) * 60_000).toISOString(),
  };
}
