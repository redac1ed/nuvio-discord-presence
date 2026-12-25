import {
  CONFIG,
  TRAKT_CONSTANTS,
  TRAKT_TOKEN_PATH,
  log,
  warn,
} from '../config.mjs';
import { readJsonToken, writeJsonToken } from '../storage.mjs';
import { openBrowser, sleep } from '../utils.mjs';

const REFRESH_BUFFER_MS = 24 * 60 * 60_000;
const DEVICE_ERROR_MESSAGES = {
  404: 'Invalid device code.',
  409: 'Device code already used.',
  410: 'Device code expired — run npm run trakt-auth again.',
  418: 'Authorization denied.',
};

let inflightRefresh = null;

function saveTraktTokens(tok) {
  const createdMs = tok.created_at ? Number(tok.created_at) * 1000 : Date.now();
  return writeJsonToken(TRAKT_TOKEN_PATH, {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token || '',
    expires_at: createdMs + Number(tok.expires_in || 7_776_000) * 1000,
    scope: tok.scope || 'public',
  });
}

export function hasTraktAuth() {
  return Boolean(readJsonToken(TRAKT_TOKEN_PATH) || CONFIG.traktAccessToken);
}

export async function authorizeTraktDevice() {
  if (!CONFIG.traktClientId) {
    throw new Error('TRAKT_CLIENT_ID is required in .env for trakt-auth.');
  }

  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': TRAKT_CONSTANTS.userAgent,
  };

  const codeRes = await fetch(`${TRAKT_CONSTANTS.authBaseUrl}/oauth/device/code`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ client_id: CONFIG.traktClientId }),
    signal: AbortSignal.timeout(10_000),
  });
  const codeText = await codeRes.text();
  if (!codeRes.ok) {
    throw new Error(`Trakt device code failed (HTTP ${codeRes.status}): ${codeText}`);
  }

  const codeData = JSON.parse(codeText);
  const activateUrl = codeData.verification_url || TRAKT_CONSTANTS.activateUrl;
  let intervalMs = Math.max(2, Number(codeData.interval || 5)) * 1000;
  const deadline = Date.now() + Number(codeData.expires_in || 600) * 1000;

  console.log('\nAuthorize Trakt on any device:');
  console.log(`\n  URL:  ${activateUrl}`);
  console.log(`  Code: ${codeData.user_code}\n`);
  console.log('Waiting for approval ...');
  openBrowser(codeData.verification_uri_complete || activateUrl);

  while (Date.now() < deadline) {
    await sleep(intervalMs);
    const tokenBody = {
      code: codeData.device_code,
      client_id: CONFIG.traktClientId,
    };
    if (CONFIG.traktClientSecret) tokenBody.client_secret = CONFIG.traktClientSecret;

    const tokRes = await fetch(`${TRAKT_CONSTANTS.authBaseUrl}/oauth/device/token`, {
      method: 'POST',
      headers,
      body: JSON.stringify(tokenBody),
      signal: AbortSignal.timeout(10_000),
    });

    if (tokRes.status === 200) {
      const saved = saveTraktTokens(await tokRes.json());
      log('trakt-auth', `Saved Trakt tokens to ${TRAKT_TOKEN_PATH}`);
      return saved;
    }
    if (tokRes.status === 400) continue; // Pending user approval
    if (tokRes.status === 429) {
      intervalMs += 2000;
      continue;
    }
    throw new Error(
      DEVICE_ERROR_MESSAGES[tokRes.status] ||
        `Trakt token poll failed (HTTP ${tokRes.status})`,
    );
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

  const res = await fetch(`${TRAKT_CONSTANTS.authBaseUrl}/oauth/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': TRAKT_CONSTANTS.userAgent,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const respText = await res.text();
    warn('trakt-auth', `Refresh failed (HTTP ${res.status}): ${respText.slice(0, 160)}`);
    return null;
  }
  log('trakt-auth', 'Refreshed Trakt OAuth token.');
  return saveTraktTokens(await res.json());
}

export async function getValidTraktToken({ forceRefresh = false } = {}) {
  const tok = readJsonToken(TRAKT_TOKEN_PATH);
  if (!tok) return CONFIG.traktAccessToken || null;

  const expiresSoon = Date.now() >= Number(tok.expires_at || 0) - REFRESH_BUFFER_MS;
  if (!forceRefresh && !expiresSoon) return tok.access_token;

  if (!inflightRefresh) {
    inflightRefresh = refreshTraktToken(tok.refresh_token)
      .then((refreshed) => refreshed?.access_token || tok.access_token)
      .finally(() => {
        inflightRefresh = null;
      });
  }
  return inflightRefresh;
}
