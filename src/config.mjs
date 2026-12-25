import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(SRC_DIR, '..');
export const ENV_PATH = path.join(ROOT_DIR, '.env');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, 'utf8');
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

loadEnvFile(ENV_PATH);

export const DATA_DIR = path.resolve(process.env.DATA_DIR || ROOT_DIR);
export const DISCORD_TOKEN_PATH = path.join(DATA_DIR, 'tokens.json');
export const TRAKT_TOKEN_PATH = path.join(DATA_DIR, 'trakt-tokens.json');

export const DISCORD_CONSTANTS = {
  oauthAuthorizeUrl: 'https://discord.com/oauth2/authorize',
  oauthTokenUrl: 'https://discord.com/api/v10/oauth2/token',
  gatewayUrl: 'wss://gateway.discord.gg/?v=10&encoding=json',
  externalAssetsUrl: (appId) =>
    `https://discord.com/api/v9/applications/${appId}/external-assets`,
  scopes: 'openid sdk.social_layer_presence',
};

export const TRAKT_CONSTANTS = {
  apiBaseUrl: 'https://api.trakt.tv',
  authBaseUrl: 'https://auth.trakt.tv',
  activateUrl: 'https://auth.trakt.tv/activate',
  userAgent: 'NuvioTraktRPC/1.0',
};

const VALID_STATUSES = new Set(['online', 'idle', 'dnd', 'invisible']);

export const CONFIG = {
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
  discordStatus: VALID_STATUSES.has(process.env.DISCORD_STATUS)
    ? process.env.DISCORD_STATUS
    : 'online',
  headless: /^(1|true|yes)$/i.test(process.env.HEADLESS || ''),
};

export const REDIRECT_URI = `http://127.0.0.1:${CONFIG.redirectPort}/callback`;

export function requireConfig({ needDiscord = true, needTrakt = true } = {}) {
  const missing = [];
  if (needDiscord && !CONFIG.discordAppId) missing.push('DISCORD_APP_ID');
  if (needTrakt) {
    if (!CONFIG.traktUsername) missing.push('TRAKT_USERNAME');
    if (!CONFIG.traktClientId) missing.push('TRAKT_CLIENT_ID');
  }
  if (missing.length) {
    console.error(`Missing required values in ${ENV_PATH}: ${missing.join(', ')}`);
    process.exit(1);
  }
}

export function timestamp() {
  return new Date().toTimeString().slice(0, 8);
}

export function log(tag, message) {
  console.log(`[${timestamp()}] [${tag}] ${message}`);
}

export function warn(tag, message) {
  console.warn(`[${timestamp()}] [${tag}] ${message}`);
}

export function errorLog(tag, message) {
  console.error(`[${timestamp()}] [${tag}] ${message}`);
}
