import crypto from 'node:crypto';
import http from 'node:http';
import {
  CONFIG,
  DISCORD_CONSTANTS,
  DISCORD_TOKEN_PATH,
  REDIRECT_URI,
  log,
  warn,
} from '../config.mjs';
import { readJsonToken, writeJsonToken } from '../storage.mjs';
import { base64url, openBrowser } from '../utils.mjs';

const REFRESH_BUFFER_MS = 5 * 60_000;
const AUTH_TIMEOUT_MS = 180_000;

let inflightRefresh = null;

function saveDiscordTokens(tok) {
  return writeJsonToken(DISCORD_TOKEN_PATH, {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token || '',
    expires_at: Date.now() + Number(tok.expires_in || 604800) * 1000,
    scope: tok.scope || DISCORD_CONSTANTS.scopes,
  });
}

async function exchangeToken(params) {
  const body = new URLSearchParams({
    client_id: CONFIG.discordAppId,
    ...params,
  });
  if (CONFIG.discordClientSecret) {
    body.set('client_secret', CONFIG.discordClientSecret);
  }

  const res = await fetch(DISCORD_CONSTANTS.oauthTokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Discord token exchange failed (HTTP ${res.status}): ${text}`);
  }
  return saveDiscordTokens(JSON.parse(text));
}

export async function authorizeDiscordInteractive() {
  if (CONFIG.headless) {
    throw new Error(
      `Missing ${DISCORD_TOKEN_PATH} in headless mode. Run \`npm run auth\` locally and upload it or set DISCORD_TOKENS_B64.`,
    );
  }

  const verifier = base64url(crypto.randomBytes(64));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  const state = base64url(crypto.randomBytes(16));

  const authUrl = new URL(DISCORD_CONSTANTS.oauthAuthorizeUrl);
  authUrl.searchParams.set('client_id', CONFIG.discordAppId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  authUrl.searchParams.set('scope', DISCORD_CONSTANTS.scopes);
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
        res
          .writeHead(400, { 'Content-Type': 'text/plain' })
          .end('Invalid OAuth callback (state mismatch).');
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
    }, AUTH_TIMEOUT_MS);

    server.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Failed to bind ${REDIRECT_URI}: ${err.message}`));
    });

    server.listen(CONFIG.redirectPort, '127.0.0.1', () => {
      console.log('\nOpen this URL in your browser to authorize Discord:');
      console.log(`\n  ${authUrl.toString()}\n`);
      console.log(`Waiting for redirect on ${REDIRECT_URI} ...`);
      openBrowser(authUrl.toString());
    });
  });

  const tokens = await exchangeToken({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });
  log('auth', `Saved tokens to ${DISCORD_TOKEN_PATH}`);
  return tokens;
}

export async function getValidDiscordTokens({ forceRefresh = false } = {}) {
  const tok = readJsonToken(DISCORD_TOKEN_PATH);
  if (!tok) return authorizeDiscordInteractive();

  const expiresSoon = Date.now() >= Number(tok.expires_at || 0) - REFRESH_BUFFER_MS;
  if (!forceRefresh && !expiresSoon) return tok;

  if (!tok.refresh_token) return authorizeDiscordInteractive();

  if (!inflightRefresh) {
    log('auth', 'Refreshing Discord OAuth2 token...');
    inflightRefresh = exchangeToken({
      grant_type: 'refresh_token',
      refresh_token: tok.refresh_token,
    })
      .catch((err) => {
        warn('auth', `Refresh failed (${err.message}); re-authorizing.`);
        return authorizeDiscordInteractive();
      })
      .finally(() => {
        inflightRefresh = null;
      });
  }
  return inflightRefresh;
}
