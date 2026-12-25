import crypto from 'node:crypto';
import { CONFIG, DISCORD_CONSTANTS, warn } from '../config.mjs';

const CLIENT_VERSION = '314.13 - Stable';
const CLIENT_BUILD_NUMBER = 314013;
const DISCORD_ANDROID_UA = `Discord-Android/${CLIENT_BUILD_NUMBER};RNA`;
const SUPER_PROPERTIES_B64 = Buffer.from(
  JSON.stringify({
    os: 'Android',
    browser: 'Discord Android',
    device: 'nuvio-discord-presence',
    system_locale: 'en-US',
    client_version: CLIENT_VERSION,
    release_channel: 'googleRelease',
    device_vendor_id: crypto.randomUUID(),
    client_uuid: crypto.randomUUID(),
    client_launch_id: crypto.randomUUID(),
    os_version: '14',
    os_sdk_version: '34',
    client_build_number: CLIENT_BUILD_NUMBER,
    client_event_source: null,
    design_id: 0,
  }),
).toString('base64');

const MAX_CACHE_ENTRIES = 256;
const NEGATIVE_CACHE_TTL_MS = 10 * 60_000;

const assetCache = new Map();
const negativeCache = new Map();
const inflightLookups = new Map();

function getCachedAsset(key) {
  if (assetCache.has(key)) {
    // Refresh LRU position
    const val = assetCache.get(key);
    assetCache.delete(key);
    assetCache.set(key, val);
    return { hit: true, value: val };
  }
  const failedAt = negativeCache.get(key);
  if (failedAt !== undefined) {
    if (Date.now() - failedAt < NEGATIVE_CACHE_TTL_MS) {
      return { hit: true, value: null };
    }
    negativeCache.delete(key);
  }
  return { hit: false, value: null };
}

function setCachedAsset(key, value) {
  if (value) {
    if (assetCache.size >= MAX_CACHE_ENTRIES) {
      assetCache.delete(assetCache.keys().next().value);
    }
    assetCache.set(key, value);
    negativeCache.delete(key);
  } else {
    if (negativeCache.size >= MAX_CACHE_ENTRIES) {
      negativeCache.delete(negativeCache.keys().next().value);
    }
    negativeCache.set(key, Date.now());
  }
}

export function peekCachedAsset(imageUrl) {
  if (!imageUrl) return null;
  return assetCache.get(imageUrl) || null;
}

async function followRedirectUrl(imageUrl) {
  try {
    const res = await fetch(imageUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok && res.url) return res.url;
  } catch {
    // Fall back to secondary URL
  }
  return null;
}

async function uploadExternalAsset(targetUrl, accessToken) {
  const res = await fetch(DISCORD_CONSTANTS.externalAssetsUrl(CONFIG.discordAppId), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': DISCORD_ANDROID_UA,
      'X-Super-Properties': SUPER_PROPERTIES_B64,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ urls: [targetUrl] }),
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  if (!res.ok) {
    warn('assets', `HTTP ${res.status} for ${targetUrl}: ${text.slice(0, 200)}`);
    return null;
  }
  const parsed = JSON.parse(text);
  const assetPath = Array.isArray(parsed) ? parsed[0]?.external_asset_path : null;
  if (!assetPath) {
    warn('assets', `No external_asset_path for ${targetUrl}: ${text.slice(0, 200)}`);
    return null;
  }
  return `mp:${assetPath}`;
}

export async function resolveExternalAsset(imageUrl, accessToken, fallbackUrl = null) {
  if (!imageUrl) {
    return fallbackUrl ? resolveExternalAsset(fallbackUrl, accessToken, null) : null;
  }

  const cached = getCachedAsset(imageUrl);
  if (cached.hit) {
    if (cached.value) return cached.value;
    return fallbackUrl ? resolveExternalAsset(fallbackUrl, accessToken, null) : null;
  }

  // Deduplicate concurrent lookups for the same URL
  let task = inflightLookups.get(imageUrl);
  if (!task) {
    task = (async () => {
      try {
        let targetUrl = imageUrl;
        if (imageUrl.includes('episodes.metahub.space')) {
          const finalUrl = await followRedirectUrl(imageUrl);
          if (!finalUrl) {
            setCachedAsset(imageUrl, null);
            return null;
          }
          targetUrl = finalUrl;
        }
        const resolved = await uploadExternalAsset(targetUrl, accessToken);
        setCachedAsset(imageUrl, resolved);
        return resolved;
      } catch (err) {
        warn('assets', `Failed for ${imageUrl}: ${err.message}`);
        setCachedAsset(imageUrl, null);
        return null;
      } finally {
        inflightLookups.delete(imageUrl);
      }
    })();
    inflightLookups.set(imageUrl, task);
  }

  const resolved = await task;
  if (resolved) return resolved;
  return fallbackUrl ? resolveExternalAsset(fallbackUrl, accessToken, null) : null;
}
