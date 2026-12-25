# Commands Reference

All scripts are defined in `package.json` and run `src/index.mjs` directly with Node.js 22+. You can run either the `npm` script or the raw `node` command.


---

## `npm run auth` (`node src/index.mjs --auth`)

Runs the Discord OAuth2 Authorization Code + PKCE (`S256`) flow to get your user access and refresh tokens.

- **What it does:**
  1. Starts a temporary HTTP server on `http://127.0.0.1:<DISCORD_REDIRECT_PORT>/callback` (default port `9384`).
  2. Prints the Discord authorize URL and tries to open it with `xdg-open` (Linux) or `open` (macOS).
  3. Requests scopes: `openid sdk.social_layer_presence`.
  4. Waits up to **180 seconds** for the redirect callback, checks the `state` value, and exchanges the code at `POST https://discord.com/api/v10/oauth2/token`.
  5. Writes `tokens.json` in `DATA_DIR` with `0600` permissions and exits `0`.
- **Optional secret:** Sends `DISCORD_CLIENT_SECRET` only if it is set in `.env`.
- **Headless mode:** If `HEADLESS=true`, exits immediately with an error instead of waiting for a browser.
- **When to re-run:** On first setup, or if your refresh token stops working and needs a fresh sign-in.

---

## `npm run trakt-auth` (`node src/index.mjs --trakt-auth`)

Runs Trakt's Device Code flow so the bridge can read `GET /sync/playback` (used for paused state) and private profiles.

- **What it does:**
  1. Calls `POST https://auth.trakt.tv/oauth/device/code` with `TRAKT_CLIENT_ID`.
  2. Prints the activation URL (`https://auth.trakt.tv/activate`) and short user code, and tries to open the browser.
  3. Polls `POST https://auth.trakt.tv/oauth/device/token` at the interval Trakt specifies (slows down automatically on `429`).
  4. Saves `trakt-tokens.json` in `DATA_DIR` with `0600` permissions and exits `0`.
- **Secretless apps:** Works without `TRAKT_CLIENT_SECRET` on Trakt's newer PKCE apps. If `TRAKT_CLIENT_SECRET` is set, it is included automatically.
- **When to re-run:** On first setup (if you want paused state), or if the device code expires (`410`) or token refresh fails.

---

## `npm run test-rpc` (`node src/index.mjs --test`)

Connects to Discord Gateway and displays your most recently watched movie or episode from Trakt history (`GET /users/{username}/history?limit=1&extended=full,images`).

- **What it does:**
  - Builds a simulated active watching window starting 2 minutes ago so you can preview the live progress bar, episode title, artwork, and buttons even when nothing is playing in Nuvio.
  - Does **not** poll in a loop.
  - Press `Ctrl+C` (`SIGINT` / `SIGTERM`) to clear the Discord activity and exit cleanly.
- **Good for:** Confirming Discord auth, artwork resolution (`large=ok, small=ok`), and card layout before running live.

---

## `npm start` (`node src/index.mjs`)

Runs the live bridge.

- **What it does:**
  1. Seeds `tokens.json` / `trakt-tokens.json` into `DATA_DIR` from `DISCORD_TOKENS_B64` / `TRAKT_TOKENS_B64` if set and the files do not already exist.
  2. Refreshes tokens automatically before expiry (Discord: 5 minutes early; Trakt: 24 hours early) or on auth errors (`4004` / `401`).
  3. Opens a WebSocket to `wss://gateway.discord.gg/?v=10&encoding=json`, sends `IDENTIFY` with `Bearer <access_token>`, and manages heartbeats and reconnect/resume.
  4. Polls `GET /users/{username}/watching?extended=full,images` every `POLL_INTERVAL_SEC` seconds (sequential `setTimeout` loop so slow requests never overlap).
  5. When `/watching` returns `204` and Trakt auth is available with `PAUSE_KEEP_MIN > 0`, checks `GET /sync/playback?extended=full,images` (every `2s` during transitions, every `4s` while idle/paused).
  6. Resolves episode stills via `episodes.metahub.space` (following redirects to TMDB) with Trakt screenshot/poster fallbacks, and caches Discord `mp:` asset paths in memory (up to 256 entries).
  7. Rate-limits outgoing Discord `OP 3` presence frames to stay under Discord's ~5 updates per 20s without delaying normal changes.
  8. On `SIGINT` or `SIGTERM`, sends an empty presence (`activities: []`) to clear your Discord card before closing.

---

## Useful diagnostic commands

### Check syntax without starting
```bash
node --check src/index.mjs
```

### Check if Nuvio is scrobbling live to Trakt
```bash
set -a && source .env && set +a
curl -i "https://api.trakt.tv/users/$TRAKT_USERNAME/watching" \
  -H "trakt-api-version: 2" \
  -H "trakt-api-key: $TRAKT_CLIENT_ID"
```
- `HTTP/2 204` — request succeeded, nothing is actively playing right now.
- `HTTP/2 200` with JSON — Nuvio is scrobbling live playback.

### Check paused items (requires `trakt-tokens.json`)
```bash
set -a && source .env && set +a
TRAKT_TOK=$(node -e "console.log(JSON.parse(require('fs').readFileSync('trakt-tokens.json','utf8')).access_token)")
curl -s "https://api.trakt.tv/sync/playback" \
  -H "trakt-api-version: 2" \
  -H "trakt-api-key: $TRAKT_CLIENT_ID" \
  -H "Authorization: Bearer $TRAKT_TOK"
```

### Check your latest Trakt history item + image URLs
```bash
set -a && source .env && set +a
curl -s "https://api.trakt.tv/users/$TRAKT_USERNAME/history?limit=1&extended=full,images" \
  -H "trakt-api-version: 2" \
  -H "trakt-api-key: $TRAKT_CLIENT_ID"
```
