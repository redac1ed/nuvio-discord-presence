import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = path.join(DIR, '.env');
const DATA_DIR = path.resolve(process.env.DATA_DIR || DIR);
const TOKEN_PATH = path.join(DATA_DIR, 'tokens.json');
const TRAKT_TOKEN_PATH = path.join(DATA_DIR, 'trakt-tokens.json');

const DISCORD_OAUTH_AUTHORIZE = 'https://discord.com/oauth2/authorize';
const DISCORD_OAUTH_TOKEN = 'https://discord.com/api/v10/oauth2/token';
const DISCORD_GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const DISCORD_EXTERNAL_ASSETS = (appId) =>
  `https://discord.com/api/v9/applications/${appId}/external-assets`;
const DISCORD_SCOPES = 'openid sdk.social_layer_presence';

const CLIENT_VERSION = '314.13 - Stable';
const CLIENT_BUILD_NUMBER = 314013;
const SUPER_PROPERTIES_B64 = Buffer.from(
  JSON.stringify({
    os: 'Android',
    browser: 'Discord Android',
    device: 'nuvio-trakt-rpc',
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
const DISCORD_ANDROID_UA = `Discord-Android/${CLIENT_BUILD_NUMBER};RNA`;

const RECONNECT_DELAY_MS = 1500;
const MAX_RECONNECT_ATTEMPTS = 7;

// ---------------- Env & Token Storage ----------------

function loadEnv() {
  if (!fs.existsSync(ENV_PATH)) return;
  const raw = fs.readFileSync(ENV_PATH, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadEnv();

const CONFIG = {
  discordAppId: (process.env.DISCORD_APP_ID || '').trim(),
  discordClientSecret: (process.env.DISCORD_CLIENT_SECRET || '').trim(),
  redirectPort: Number(process.env.DISCORD_REDIRECT_PORT || 9384),
  traktUsername: (process.env.TRAKT_USERNAME || '').trim(),
  traktClientId: (process.env.TRAKT_CLIENT_ID || '').trim(),
  traktClientSecret: (process.env.TRAKT_CLIENT_SECRET || '').trim(),
  traktAccessToken: (process.env.TRAKT_ACCESS_TOKEN || '').trim(),
  pollIntervalMs: Math.max(1, Number(process.env.POLL_INTERVAL_SEC || 2)) * 1000,
  clearGraceMs: Math.max(0, Number(process.env.CLEAR_GRACE_SEC ?? 8)) * 1000,
  pauseKeepMs: Math.max(0, Number(process.env.PAUSE_KEEP_MIN ?? 10)) * 60_000,
  discordStatus: ['online', 'idle', 'dnd', 'invisible'].includes(
    process.env.DISCORD_STATUS,
  )
    ? process.env.DISCORD_STATUS
    : 'online',
  headless: /^(1|true|yes)$/i.test(process.env.HEADLESS || ''),
};

const REDIRECT_URI = `http://127.0.0.1:${CONFIG.redirectPort}/callback`;

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Seed token files on first boot in headless hosts (never overwrites existing refreshed files)
function seedTokenFileFromEnv(filePath, envVar) {
  const b64 = (process.env[envVar] || '').trim();
  if (!b64 || fs.existsSync(filePath)) return;
  try {
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    JSON.parse(decoded);
    ensureDataDir();
    fs.writeFileSync(filePath, decoded, { mode: 0o600 });
    console.log(`[bootstrap] Seeded ${filePath} from ${envVar}`);
  } catch (err) {
    console.error(`[bootstrap] Failed to decode ${envVar}: ${err.message}`);
  }
}

function saveTokens(tok) {
  ensureDataDir();
  const payload = {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token || '',
    expires_at: Date.now() + Number(tok.expires_in || 604800) * 1000,
    scope: tok.scope || DISCORD_SCOPES,
  };
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(payload, null, 2), { mode: 0o600 });
  return payload;
}

function loadTokens() {
  if (!fs.existsSync(TOKEN_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8'));
  } catch {
    return null;
  }
}

// ---------------- Discord OAuth2 + PKCE ----------------

function base64url(buf) {
  return buf.toString('base64url');
}

function tryOpenBrowser(url) {
  if (process.platform === 'linux') {
    execFile('xdg-open', [url], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  }
}

async function exchangeToken(params) {
  const body = new URLSearchParams({
    client_id: CONFIG.discordAppId,
    ...params,
  });
  if (CONFIG.discordClientSecret) {
    body.set('client_secret', CONFIG.discordClientSecret);
  }

  const res = await fetch(DISCORD_OAUTH_TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Discord token exchange failed (HTTP ${res.status}): ${text}`);
  }
  return saveTokens(JSON.parse(text));
}

async function authorizeInteractive() {
  if (CONFIG.headless) {
    throw new Error(
      `Missing ${TOKEN_PATH} in headless mode. Run \`npm run auth\` locally and upload it or set DISCORD_TOKENS_B64.`,
    );
  }
  const verifier = base64url(crypto.randomBytes(64));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  const state = base64url(crypto.randomBytes(16));

  const authUrl = new URL(DISCORD_OAUTH_AUTHORIZE);
  authUrl.searchParams.set('client_id', CONFIG.discordAppId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  authUrl.searchParams.set('scope', DISCORD_SCOPES);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('code_challenge', challenge);

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${CONFIG.redirectPort}`);
      if (reqUrl.pathname !== '/callback') {
        res.writeHead(404).end('Not found');
        return;
      }
      const err = reqUrl.searchParams.get('error');
      const gotCode = reqUrl.searchParams.get('code');
      const gotState = reqUrl.searchParams.get('state');

      if (err) {
        res.writeHead(400, { 'Content-Type': 'text/plain' }).end(`Discord auth error: ${err}`);
        server.close();
        clearTimeout(timer);
        reject(new Error(`Discord auth error: ${err}`));
        return;
      }
      if (!gotCode || gotState !== state) {
        res.writeHead(400, { 'Content-Type': 'text/plain' }).end('Invalid OAuth callback (state mismatch).');
        server.close();
        clearTimeout(timer);
        reject(new Error('OAuth state mismatch or missing code'));
        return;
      }

      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end('<h2>Authorized!</h2><p>You can close this tab and return to your terminal.</p>');
      server.close();
      clearTimeout(timer);
      resolve(gotCode);
    });

    const timer = setTimeout(() => {
      server.close();
      reject(new Error('Timed out waiting for OAuth callback (180s)'));
    }, 180_000);

    server.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Failed to bind ${REDIRECT_URI}: ${err.message}`));
    });

    server.listen(CONFIG.redirectPort, '127.0.0.1', () => {
      console.log('\nOpen this URL in your browser to authorize Discord:');
      console.log(`\n  ${authUrl.toString()}\n`);
      console.log(`Waiting for redirect on ${REDIRECT_URI} ...`);
      tryOpenBrowser(authUrl.toString());
    });
  });

  const tokens = await exchangeToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });
  console.log(`Saved tokens to ${TOKEN_PATH}`);
  return tokens;
}

async function getValidTokens({ forceRefresh = false } = {}) {
  let tok = loadTokens();
  if (!tok) {
    return authorizeInteractive();
  }
  const expiresSoon = Date.now() >= Number(tok.expires_at || 0) - 5 * 60_000;
  if (forceRefresh || expiresSoon) {
    if (!tok.refresh_token) {
      return authorizeInteractive();
    }
    try {
      console.log('[auth] Refreshing Discord OAuth2 token...');
      tok = await exchangeToken({
        grant_type: 'refresh_token',
        refresh_token: tok.refresh_token,
      });
    } catch (err) {
      console.warn(`[auth] Refresh failed (${err.message}); re-authorizing.`);
      tok = await authorizeInteractive();
    }
  }
  return tok;
}

// ---------------- External Asset Resolution ----------------

const assetCache = new Map();

async function followRedirectUrl(imageUrl) {
  try {
    const res = await fetch(imageUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok && res.url) return res.url;
  } catch {
    // Ignore and fall back
  }
  return null;
}

async function resolveExternalAsset(imageUrl, accessToken, fallbackUrl = null) {
  if (!imageUrl) {
    return fallbackUrl ? resolveExternalAsset(fallbackUrl, accessToken, null) : null;
  }
  if (assetCache.has(imageUrl)) return assetCache.get(imageUrl);

  let targetUrl = imageUrl;
  if (imageUrl.includes('episodes.metahub.space')) {
    const finalUrl = await followRedirectUrl(imageUrl);
    if (!finalUrl) {
      return fallbackUrl ? resolveExternalAsset(fallbackUrl, accessToken, null) : null;
    }
    targetUrl = finalUrl;
  }

  try {
    const res = await fetch(DISCORD_EXTERNAL_ASSETS(CONFIG.discordAppId), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': DISCORD_ANDROID_UA,
        'X-Super-Properties': SUPER_PROPERTIES_B64,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ urls: [targetUrl] }),
    });
    const text = await res.text();
    if (!res.ok) {
      console.warn(`[assets] HTTP ${res.status} for ${targetUrl}: ${text.slice(0, 200)}`);
      return fallbackUrl ? resolveExternalAsset(fallbackUrl, accessToken, null) : null;
    }
    const parsed = JSON.parse(text);
    const assetPath = Array.isArray(parsed) ? parsed[0]?.external_asset_path : null;
    if (!assetPath) {
      console.warn(`[assets] No external_asset_path for ${targetUrl}: ${text.slice(0, 200)}`);
      return fallbackUrl ? resolveExternalAsset(fallbackUrl, accessToken, null) : null;
    }
    const resolved = `mp:${assetPath}`;
    if (assetCache.size >= 256) {
      const oldest = assetCache.keys().next().value;
      assetCache.delete(oldest);
    }
    assetCache.set(imageUrl, resolved);
    return resolved;
  } catch (err) {
    console.warn(`[assets] Failed for ${targetUrl}: ${err.message}`);
    return fallbackUrl ? resolveExternalAsset(fallbackUrl, accessToken, null) : null;
  }
}

// ---------------- Trakt API ----------------

function normalizeUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
  return `https://${raw.replace(/^\/+/, '')}`;
}

function saveTraktTokens(tok) {
  ensureDataDir();
  const createdMs = tok.created_at ? Number(tok.created_at) * 1000 : Date.now();
  const payload = {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token || '',
    expires_at: createdMs + Number(tok.expires_in || 7_776_000) * 1000,
    scope: tok.scope || 'public',
  };
  fs.writeFileSync(TRAKT_TOKEN_PATH, JSON.stringify(payload, null, 2), { mode: 0o600 });
  return payload;
}

function loadTraktTokens() {
  if (!fs.existsSync(TRAKT_TOKEN_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(TRAKT_TOKEN_PATH, 'utf8'));
  } catch {
    return null;
  }
}

async function traktDeviceAuthorize() {
  if (!CONFIG.traktClientId) {
    throw new Error('TRAKT_CLIENT_ID is required in .env for trakt-auth.');
  }

  const codeRes = await fetch('https://auth.trakt.tv/oauth/device/code', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'NuvioTraktRPC/1.0',
    },
    body: JSON.stringify({ client_id: CONFIG.traktClientId }),
  });
  const codeText = await codeRes.text();
  if (!codeRes.ok) {
    throw new Error(`Trakt device code failed (HTTP ${codeRes.status}): ${codeText}`);
  }
  const codeData = JSON.parse(codeText);
  const activateUrl = codeData.verification_url || 'https://trakt.tv/activate';
  let intervalMs = Math.max(2, Number(codeData.interval || 5)) * 1000;
  const deadline = Date.now() + Number(codeData.expires_in || 600) * 1000;

  console.log('\nAuthorize Trakt on any device:');
  console.log(`\n  URL:  ${activateUrl}`);
  console.log(`  Code: ${codeData.user_code}\n`);
  console.log('Waiting for approval ...');
  tryOpenBrowser(
    codeData.verification_uri_complete || activateUrl,
  );

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const tokenBody = {
      code: codeData.device_code,
      client_id: CONFIG.traktClientId,
    };
    if (CONFIG.traktClientSecret) tokenBody.client_secret = CONFIG.traktClientSecret;

    const tokRes = await fetch('https://auth.trakt.tv/oauth/device/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'NuvioTraktRPC/1.0',
      },
      body: JSON.stringify(tokenBody),
    });

    if (tokRes.status === 200) {
      const saved = saveTraktTokens(await tokRes.json());
      console.log(`Saved Trakt tokens to ${TRAKT_TOKEN_PATH}`);
      return saved;
    }
    if (tokRes.status === 400) continue; // Authorization pending
    if (tokRes.status === 429) {
      intervalMs += 2000;
      continue;
    }
    const errMap = {
      404: 'Invalid device code.',
      409: 'Device code already used.',
      410: 'Device code expired — run npm run trakt-auth again.',
      418: 'Authorization denied.',
    };
    throw new Error(errMap[tokRes.status] || `Trakt token poll failed (HTTP ${tokRes.status})`);
  }
  throw new Error('Timed out waiting for Trakt device authorization.');
}

async function refreshTraktToken(refreshToken) {
  if (!refreshToken || !CONFIG.traktClientId) return null;
  const body = {
    refresh_token: refreshToken,
    client_id: CONFIG.traktClientId,
    redirect_uri: 'urn:ietf:wg:oauth:2.0:oob',
    grant_type: 'refresh_token',
  };
  if (CONFIG.traktClientSecret) body.client_secret = CONFIG.traktClientSecret;

  const res = await fetch('https://auth.trakt.tv/oauth/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'NuvioTraktRPC/1.0',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const respText = await res.text();
    console.warn(`[trakt-auth] Refresh failed (HTTP ${res.status}): ${respText.slice(0, 160)}`);
    return null;
  }
  console.log('[trakt-auth] Refreshed Trakt OAuth token.');
  return saveTraktTokens(await res.json());
}

async function getTraktAccessToken({ forceRefresh = false } = {}) {
  let tok = loadTraktTokens();
  if (tok) {
    const expiresSoon = Date.now() >= Number(tok.expires_at || 0) - 24 * 60 * 60_000;
    if (forceRefresh || expiresSoon) {
      const refreshed = await refreshTraktToken(tok.refresh_token);
      if (refreshed) return refreshed.access_token;
    }
    return tok.access_token;
  }
  return CONFIG.traktAccessToken || null;
}

function traktHeaders(accessToken = null) {
  const headers = {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-cache',
    'trakt-api-version': '2',
    'trakt-api-key': CONFIG.traktClientId,
    'User-Agent': 'NuvioTraktRPC/1.0',
  };
  const bearer = accessToken || CONFIG.traktAccessToken;
  if (bearer) {
    headers.Authorization = `Bearer ${bearer}`;
  }
  return headers;
}

async function fetchTraktWatching(accessToken = null) {
  const url = `https://api.trakt.tv/users/${encodeURIComponent(
    CONFIG.traktUsername,
  )}/watching?extended=full,images`;
  const res = await fetch(url, {
    headers: traktHeaders(accessToken),
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 204) return null;
  if (res.status === 429) {
    const retrySec = Math.max(1, Number(res.headers.get('retry-after') || 5));
    const err = new Error(`Trakt rate limited (429), retry in ${retrySec}s`);
    err.retryAfterMs = retrySec * 1000;
    throw err;
  }
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Trakt HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function fetchTraktLatestPaused() {
  if (CONFIG.pauseKeepMs <= 0) return null;
  let token = await getTraktAccessToken();
  if (!token) return null;

  const request = (bearer) =>
    fetch('https://api.trakt.tv/sync/playback?extended=full,images', {
      headers: traktHeaders(bearer),
      signal: AbortSignal.timeout(8000),
    });

  let res = await request(token);
  if (res.status === 401) {
    const refreshed = await getTraktAccessToken({ forceRefresh: true });
    if (refreshed && refreshed !== token) {
      token = refreshed;
      res = await request(token);
    }
  }
  if (res.status === 429) {
    const retrySec = Math.max(1, Number(res.headers.get('retry-after') || 5));
    const err = new Error(`Trakt playback rate limited (429), retry in ${retrySec}s`);
    err.retryAfterMs = retrySec * 1000;
    throw err;
  }
  if (!res.ok) {
    const body = await res.text();
    console.warn(`[trakt] /sync/playback HTTP ${res.status}: ${body.slice(0, 160)}`);
    return null;
  }

  const items = await res.json();
  if (!Array.isArray(items) || items.length === 0) return null;

  // Pick the most recently paused item within PAUSE_KEEP_MIN
  const now = Date.now();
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
  if (!newest || now - newestMs > CONFIG.pauseKeepMs) return null;
  return { ...newest, paused: true };
}

async function fetchLatestHistoryAsWatching() {
  const url = `https://api.trakt.tv/users/${encodeURIComponent(
    CONFIG.traktUsername,
  )}/history?limit=1&extended=full,images`;
  const res = await fetch(url, { headers: traktHeaders() });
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

function clamp(str, max = 128) {
  if (!str) return undefined;
  const clean = String(str).trim();
  if (clean.length < 2) return undefined;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function buildWatchingDescriptor(watching) {
  if (!watching) return null;

  const isPaused = Boolean(watching.paused);
  const pct =
    isPaused && Number.isFinite(Number(watching.progress))
      ? `${Math.round(Number(watching.progress))}%`
      : null;
  const pausedTag = isPaused ? (pct ? `Paused (${pct})` : 'Paused') : null;

  const startMs = !isPaused && watching.started_at ? Date.parse(watching.started_at) : NaN;
  const endMs = !isPaused && watching.expires_at ? Date.parse(watching.expires_at) : NaN;
  const timestamps = {};
  if (Number.isFinite(startMs)) timestamps.start = startMs;
  if (Number.isFinite(endMs) && (!Number.isFinite(startMs) || endMs > startMs)) {
    timestamps.end = endMs;
  }

  if (watching.type === 'episode' && watching.show && watching.episode) {
    const show = watching.show;
    const ep = watching.episode;
    const hasEpCode = ep.season != null && ep.number != null;
    const code = hasEpCode
      ? `S${String(ep.season).padStart(2, '0')}E${String(ep.number).padStart(2, '0')}`
      : null;
    // Header = episode name only (falls back to episode code / show title if missing)
    const headerText = clamp(ep.title || code || show.title, 128) || 'Nuvio';
    // Line 2 = show name
    const detailsText = clamp(show.title, 128);
    // Line 3 = episode code (only if provided) + paused state when paused
    const stateParts = [];
    if (code) stateParts.push(code);
    if (isPaused) stateParts.push(pct ? `⏸ Paused · ${pct}` : '⏸ Paused');
    const stateText = stateParts.length ? clamp(stateParts.join(' · '), 128) : undefined;
    const traktEpScreenshot = normalizeUrl(ep.images?.screenshot?.[0]);
    const traktShowPoster = normalizeUrl(
      show.images?.poster?.[0] || show.images?.thumb?.[0],
    );
    const metahubEpUrl =
      show.ids?.imdb && ep.season != null && ep.number != null
        ? `https://episodes.metahub.space/${show.ids.imdb}/${ep.season}/${ep.number}/w780.jpg`
        : null;
    const metahubPosterUrl = show.ids?.imdb
      ? `https://images.metahub.space/poster/small/${show.ids.imdb}/img`
      : null;

    // Big image = episode still (Nuvio/Cinemeta Metahub w780, fallback Trakt screenshot/poster)
    const largeImageUrl = metahubEpUrl || traktEpScreenshot || traktShowPoster;
    const largeImageFallback = metahubEpUrl
      ? traktEpScreenshot || traktShowPoster
      : traktShowPoster;
    // Small corner badge = show poster (fallback Trakt poster)
    const smallImageUrl = metahubPosterUrl || traktShowPoster;
    const smallImageFallback = metahubPosterUrl ? traktShowPoster : null;

    const buttons = [];
    if (show.ids?.imdb) {
      buttons.push({
        label: 'View on IMDb',
        url: `https://www.imdb.com/title/${show.ids.imdb}/`,
      });
    }
    if (show.ids?.slug) {
      buttons.push({
        label: 'View on Trakt',
        url: `https://trakt.tv/shows/${show.ids.slug}/seasons/${ep.season ?? 1}/episodes/${ep.number ?? 1}`,
      });
    }

    const key = isPaused
      ? `ep-paused:${ep.ids?.trakt || `${show.title}-${code || ep.title || ''}`}:${pct || ''}`
      : `ep:${ep.ids?.trakt || `${show.title}-${code || ep.title || ''}`}:${timestamps.start || 0}:${timestamps.end || 0}`;

    return {
      key,
      name: headerText,
      type: 3, // Watching
      details: detailsText,
      state: stateText,
      timestamps: Object.keys(timestamps).length ? timestamps : undefined,
      largeImageUrl,
      largeImageFallback,
      largeText: clamp(show.title, 128),
      smallImageUrl,
      smallImageFallback,
      smallText: clamp(pausedTag ? `${pausedTag} · Nuvio` : 'Watching via Nuvio', 128),
      buttons: buttons.slice(0, 2),
    };
  }

  if (watching.type === 'movie' && watching.movie) {
    const movie = watching.movie;
    const stateText = isPaused
      ? pct
        ? `⏸ Paused · ${pct}`
        : '⏸ Paused'
      : movie.year
        ? String(movie.year)
        : undefined;
    const largeImageUrl = normalizeUrl(
      movie.images?.poster?.[0] || movie.images?.thumb?.[0] || movie.images?.fanart?.[0],
    );
    const buttons = [];
    if (movie.ids?.imdb) {
      buttons.push({
        label: 'View on IMDb',
        url: `https://www.imdb.com/title/${movie.ids.imdb}/`,
      });
    }
    if (movie.ids?.slug) {
      buttons.push({
        label: 'View on Trakt',
        url: `https://trakt.tv/movies/${movie.ids.slug}`,
      });
    }

    const key = isPaused
      ? `movie-paused:${movie.ids?.trakt || movie.title}:${pct || ''}`
      : `movie:${movie.ids?.trakt || movie.title}:${timestamps.start || 0}:${timestamps.end || 0}`;

    return {
      key,
      name: clamp(movie.title, 128) || 'Nuvio',
      type: 3, // Watching
      details: clamp(movie.title, 128),
      state: clamp(stateText, 128),
      timestamps: Object.keys(timestamps).length ? timestamps : undefined,
      largeImageUrl,
      largeText: clamp(movie.title, 128),
      smallImageUrl: null,
      smallText: clamp(pausedTag ? `${pausedTag} · Nuvio` : 'Watching via Nuvio', 128),
      buttons: buttons.slice(0, 2),
    };
  }

  return null;
}

function toGatewayActivity(desc, largeAsset, smallAsset) {
  const activity = {
    name: desc.name,
    type: desc.type,
    application_id: CONFIG.discordAppId,
  };
  if (desc.details) activity.details = desc.details;
  if (desc.state) activity.state = desc.state;
  if (desc.timestamps) activity.timestamps = desc.timestamps;

  if (largeAsset || smallAsset) {
    activity.assets = {};
    if (largeAsset) {
      activity.assets.large_image = largeAsset;
      if (desc.largeText) activity.assets.large_text = desc.largeText;
    }
    if (smallAsset) {
      activity.assets.small_image = smallAsset;
      if (desc.smallText) activity.assets.small_text = desc.smallText;
    }
  }

  // Gateway op 3 expects labels in `buttons` and aligned URLs in `metadata.button_urls`
  if (desc.buttons?.length) {
    activity.buttons = desc.buttons.map((b) => b.label.slice(0, 32));
    activity.metadata = { button_urls: desc.buttons.map((b) => b.url) };
  }

  return activity;
}

// ---------------- Discord Gateway Client ----------------

class DiscordGatewayClient {
  constructor(onReady) {
    this.onReady = onReady;
    this.ws = null;
    this.gatewayUrl = DISCORD_GATEWAY_URL;
    this.sessionId = null;
    this.seq = 0;
    this.heartbeatTimer = null;
    this.lastAckAt = 0;
    this.lastSentAt = 0;
    this.reconnectAttempts = 0;
    this.closedByUser = false;
    this.ready = false;
    this.accessToken = null;
  }

  async connect(forceRefresh = false) {
    const tok = await getValidTokens({ forceRefresh });
    this.accessToken = tok.access_token;

    console.log(`[gateway] Connecting to ${this.gatewayUrl}`);
    const ws = new WebSocket(this.gatewayUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.lastAckAt = Date.now();
      this.lastSentAt = 0;
    });

    ws.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : event.data.toString();
      this.handleFrame(text).catch((err) =>
        console.error('[gateway] Frame error:', err.message),
      );
    });

    ws.addEventListener('close', (event) => {
      this.handleClose(event.code, event.reason || '').catch((err) =>
        console.error('[gateway] Close handler error:', err.message),
      );
    });

    ws.addEventListener('error', (event) => {
      console.error('[gateway] WebSocket error:', event?.message || 'unknown');
    });
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  sendIdentify() {
    this.send({
      op: 2,
      d: {
        token: `Bearer ${this.accessToken}`,
        intents: 0,
        properties: {
          os: process.platform,
          browser: 'NuvioTraktRPC',
          device: CONFIG.discordAppId,
        },
        compress: false,
      },
    });
  }

  sendResume() {
    this.send({
      op: 6,
      d: {
        token: `Bearer ${this.accessToken}`,
        session_id: this.sessionId,
        seq: this.seq,
      },
    });
  }

  sendHeartbeat() {
    this.send({ op: 1, d: this.seq > 0 ? this.seq : null });
  }

  startHeartbeat(intervalMs) {
    this.stopHeartbeat();
    const jitter = Math.floor(intervalMs * 0.05);
    const delay = intervalMs + Math.floor(Math.random() * jitter * 2) - jitter;
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (this.lastSentAt > 0 && this.lastAckAt < this.lastSentAt) {
        console.warn('[gateway] Heartbeat ACK missed; reconnecting.');
        this.ws.close(4000, 'heartbeat timeout');
        return;
      }
      this.lastSentAt = Date.now();
      this.sendHeartbeat();
    }, delay);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  setPresence(activities) {
    return this.send({
      op: 3,
      d: {
        since: 0,
        activities,
        status: CONFIG.discordStatus,
        afk: false,
      },
    });
  }

  async handleFrame(text) {
    const frame = JSON.parse(text);
    if (typeof frame.s === 'number' && frame.s > 0) this.seq = frame.s;

    switch (frame.op) {
      case 10: {
        const interval = frame.d?.heartbeat_interval || 41250;
        this.startHeartbeat(interval);
        if (this.sessionId && this.seq > 0) {
          console.log('[gateway] Sending RESUME');
          this.sendResume();
        } else {
          console.log('[gateway] Sending IDENTIFY');
          this.sendIdentify();
        }
        break;
      }
      case 11:
        this.lastAckAt = Date.now();
        break;
      case 1:
        this.sendHeartbeat();
        break;
      case 7:
        console.warn('[gateway] Server requested RECONNECT');
        this.ws?.close(4000, 'reconnect requested');
        break;
      case 9:
        console.warn(`[gateway] INVALID_SESSION (resumable=${Boolean(frame.d)})`);
        if (!frame.d) {
          this.sessionId = null;
          this.seq = 0;
        }
        setTimeout(() => {
          if (this.sessionId) this.sendResume();
          else this.sendIdentify();
        }, 1000 + Math.random() * 2000);
        break;
      case 0:
        if (frame.t === 'READY') {
          this.sessionId = frame.d?.session_id || null;
          if (frame.d?.resume_gateway_url) {
            this.gatewayUrl = `${frame.d.resume_gateway_url.replace(/\/+$/, '')}/?v=10&encoding=json`;
          }
          this.reconnectAttempts = 0;
          this.ready = true;
          const user = frame.d?.user;
          console.log(
            `[gateway] READY as ${user?.username || 'unknown'} (${user?.id || '?'})`,
          );
          await this.onReady();
        } else if (frame.t === 'RESUMED') {
          this.reconnectAttempts = 0;
          this.ready = true;
          console.log('[gateway] RESUMED');
          await this.onReady();
        }
        break;
      default:
        break;
    }
  }

  async handleClose(code, reason) {
    this.stopHeartbeat();
    this.ready = false;
    this.ws = null;
    if (this.closedByUser) return;

    console.warn(`[gateway] Closed (code=${code}, reason="${reason}")`);

    if (code === 4014) {
      console.error('[gateway] Fatal close code 4014 (disallowed intent/scope). Stopping.');
      process.exit(1);
    }

    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      console.error('[gateway] Max reconnect attempts reached. Exiting.');
      process.exit(1);
    }
    this.reconnectAttempts++;

    const shouldResume = [4000, 4007, 4009].includes(code) && this.sessionId;
    if (!shouldResume) {
      this.sessionId = null;
      this.seq = 0;
      this.gatewayUrl = DISCORD_GATEWAY_URL;
    }

    const forceRefresh = code === 4004;
    await new Promise((r) => setTimeout(r, RECONNECT_DELAY_MS * this.reconnectAttempts));
    try {
      await this.connect(forceRefresh);
    } catch (err) {
      console.error(`[gateway] Reconnect failed: ${err.message}`);
      this.handleClose(code, err.message);
    }
  }

  close() {
    this.closedByUser = true;
    this.stopHeartbeat();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.setPresence([]);
      this.ws.close(1000, 'shutdown');
    }
  }
}

// ---------------- Main ----------------

function requireConfig({ needTrakt = true } = {}) {
  const missing = [];
  if (!CONFIG.discordAppId) missing.push('DISCORD_APP_ID');
  if (needTrakt) {
    if (!CONFIG.traktUsername) missing.push('TRAKT_USERNAME');
    if (!CONFIG.traktClientId) missing.push('TRAKT_CLIENT_ID');
  }
  if (missing.length) {
    console.error(`Missing required values in ${ENV_PATH}: ${missing.join(', ')}`);
    process.exit(1);
  }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const authOnly = args.has('--auth');
  const traktAuthOnly = args.has('--trakt-auth');
  const testMode = args.has('--test');

  if (authOnly) {
    requireConfig({ needTrakt: false });
    await authorizeInteractive();
    return;
  }

  if (traktAuthOnly) {
    if (!CONFIG.traktClientId) {
      console.error(`Missing TRAKT_CLIENT_ID in ${ENV_PATH}.`);
      process.exit(1);
    }
    await traktDeviceAuthorize();
    return;
  }

  seedTokenFileFromEnv(TOKEN_PATH, 'DISCORD_TOKENS_B64');
  seedTokenFileFromEnv(TRAKT_TOKEN_PATH, 'TRAKT_TOKENS_B64');

  requireConfig({ needTrakt: true });

  let lastKey = null;
  let wasWatchingActive = false;
  let lastPausedCheckAt = 0;
  let pollTimer = null;
  let clearTimer = null;
  let stopping = false;
  let pendingRetryMs = null;
  const presenceTimestamps = [];
  let pendingPresenceTimer = null;
  let pendingActivities = null;

  const ts = () => new Date().toTimeString().slice(0, 8);

  // Stay within Discord's ~5 OP 3 updates per 20s without delaying normal updates
  function pushPresence(activities) {
    if (!client.ready) return;
    const now = Date.now();
    while (presenceTimestamps.length && now - presenceTimestamps[0] > 20_000) {
      presenceTimestamps.shift();
    }
    if (presenceTimestamps.length < 4) {
      if (pendingPresenceTimer) {
        clearTimeout(pendingPresenceTimer);
        pendingPresenceTimer = null;
        pendingActivities = null;
      }
      presenceTimestamps.push(now);
      client.setPresence(activities);
      return;
    }
    pendingActivities = activities;
    if (!pendingPresenceTimer) {
      const waitMs = Math.max(250, 20_100 - (now - presenceTimestamps[0]));
      pendingPresenceTimer = setTimeout(() => {
        pendingPresenceTimer = null;
        const latest = pendingActivities;
        pendingActivities = null;
        if (latest !== null) pushPresence(latest);
      }, waitMs);
    }
  }

  async function applyDescriptor(desc, force = false) {
    if (!client.ready) return;

    if (!desc) {
      if (force || lastKey === null || lastKey === 'IDLE') {
        if (clearTimer) {
          clearTimeout(clearTimer);
          clearTimer = null;
        }
        if (force || lastKey !== 'IDLE') {
          lastKey = 'IDLE';
          console.log(`[${ts()}] [rpc] Nothing watching — clearing Discord activity.`);
          pushPresence([]);
        }
        return;
      }
      if (!clearTimer) {
        if (CONFIG.clearGraceMs === 0) {
          lastKey = 'IDLE';
          console.log(`[${ts()}] [rpc] Nothing watching — clearing Discord activity.`);
          pushPresence([]);
        } else {
          console.log(
            `[${ts()}] [rpc] Watching dropped (204) — waiting ${CONFIG.clearGraceMs / 1000}s before clearing.`,
          );
          clearTimer = setTimeout(() => {
            clearTimer = null;
            if (!client.ready) return;
            lastKey = 'IDLE';
            console.log(
              `[${ts()}] [rpc] Nothing watching (after ${CONFIG.clearGraceMs / 1000}s grace) — clearing Discord activity.`,
            );
            pushPresence([]);
          }, CONFIG.clearGraceMs);
        }
      }
      return;
    }

    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = null;
      if (!force && desc.key === lastKey) {
        console.log(`[${ts()}] [rpc] Watching resumed within grace window — keeping card up.`);
        return;
      }
    }

    const nextKey = desc.key;
    if (!force && nextKey === lastKey) return;
    lastKey = nextKey;

    const cachedLarge = desc.largeImageUrl ? assetCache.get(desc.largeImageUrl) || null : null;
    const cachedSmall = desc.smallImageUrl ? assetCache.get(desc.smallImageUrl) || null : null;
    const needLarge = Boolean(desc.largeImageUrl && !cachedLarge);
    const needSmall = Boolean(desc.smallImageUrl && !cachedSmall);

    // Send immediately (with cached artwork already attached if we have it)
    console.log(
      `[${ts()}] [rpc] Updating: Watching ${desc.name} | ${desc.details || ''} | ${desc.state || ''}${!needLarge && !needSmall && (cachedLarge || cachedSmall) ? ' (cached art)' : ''}`,
    );
    pushPresence([toGatewayActivity(desc, cachedLarge, cachedSmall)]);

    // Only hit external-assets for uncached URLs
    if (needLarge || needSmall) {
      const [largeAsset, smallAsset] = await Promise.all([
        needLarge
          ? resolveExternalAsset(
              desc.largeImageUrl,
              client.accessToken,
              desc.largeImageFallback || null,
            )
          : cachedLarge,
        needSmall
          ? resolveExternalAsset(
              desc.smallImageUrl,
              client.accessToken,
              desc.smallImageFallback || null,
            )
          : cachedSmall,
      ]);
      const gotNew = (needLarge && largeAsset) || (needSmall && smallAsset);
      if (gotNew && lastKey === nextKey && client.ready) {
        console.log(
          `[${ts()}] [rpc] Artwork resolved (large=${largeAsset ? 'ok' : 'none'}, small=${smallAsset ? 'ok' : 'none'})`,
        );
        pushPresence([toGatewayActivity(desc, largeAsset, smallAsset)]);
      }
    }
  }

  async function pollOnce(force = false) {
    pendingRetryMs = null;
    try {
      if (testMode) {
        const watching = await fetchLatestHistoryAsWatching();
        await applyDescriptor(buildWatchingDescriptor(watching), force);
        return;
      }

      const traktToken = await getTraktAccessToken();
      let watching = await fetchTraktWatching(traktToken);

      if (watching) {
        wasWatchingActive = true;
        await applyDescriptor(buildWatchingDescriptor(watching), force);
        return;
      }

      // Check /sync/playback right when watching stops, or every >=2s during grace window, >=4s while idle/paused
      const hasPausedSupport = Boolean(traktToken && CONFIG.pauseKeepMs > 0);
      const now = Date.now();
      const inTransition = Boolean(clearTimer);
      const pausedCheckInterval = inTransition ? 2000 : 4000;
      const shouldCheckPaused =
        hasPausedSupport && (wasWatchingActive || force || now - lastPausedCheckAt >= pausedCheckInterval);
      wasWatchingActive = false;

      if (shouldCheckPaused) {
        lastPausedCheckAt = now;
        const pausedItem = await fetchTraktLatestPaused();
        if (pausedItem) {
          await applyDescriptor(buildWatchingDescriptor(pausedItem), force);
          return;
        }
      } else if (hasPausedSupport && lastKey && lastKey.includes('-paused:')) {
        // Keep current paused card until next /sync/playback check
        return;
      }

      await applyDescriptor(null, force);
    } catch (err) {
      console.error(`[${ts()}] [trakt] Poll error: ${err.message}`);
      if (err.retryAfterMs) pendingRetryMs = err.retryAfterMs;
    }
  }

  function scheduleNextPoll() {
    if (stopping || testMode) return;
    const waitMs = pendingRetryMs || CONFIG.pollIntervalMs;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      await pollOnce(false);
      scheduleNextPoll();
    }, waitMs);
  }

  const client = new DiscordGatewayClient(async () => {
    lastKey = null;
    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    await pollOnce(true);
    if (!testMode) {
      const hasTraktAuth = Boolean(loadTraktTokens() || CONFIG.traktAccessToken);
      console.log(
        `[${ts()}] [trakt] Polling every ${CONFIG.pollIntervalMs / 1000}s (clear grace ${CONFIG.clearGraceMs / 1000}s, paused state ${hasTraktAuth && CONFIG.pauseKeepMs > 0 ? `on / ${CONFIG.pauseKeepMs / 60_000}m` : 'off'})`,
      );
      scheduleNextPoll();
    } else {
      console.log('[test] Check your Discord profile! Press Ctrl+C to clear and exit.');
    }
  });

  const shutdown = () => {
    stopping = true;
    console.log('\n[main] Clearing presence and exiting...');
    if (pollTimer) clearTimeout(pollTimer);
    if (clearTimer) clearTimeout(clearTimer);
    if (pendingPresenceTimer) clearTimeout(pendingPresenceTimer);
    client.close();
    setTimeout(() => process.exit(0), 300);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await client.connect(false);
}

main().catch((err) => {
  console.error('[fatal]', err.message);
  process.exit(1);
});
