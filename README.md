# Nuvio → Trakt → Discord Rich Presence (Headless)

Zero-dependency Node.js 22+ bridge that polls your Trakt **Currently Watching** status (populated by Nuvio's built-in Trakt scrobbling) and pushes a live **Watching** activity card to Discord using OAuth2 PKCE + Gateway (`openid sdk.social_layer_presence`) — the same approach as Metrolist (`320a7b4`), with no user token and no Discord desktop app required.

## Setup

### 1. Discord Developer Portal
1. Open your app at https://discord.com/developers/applications
2. Copy **Application ID** (under *General Information*) into `DISCORD_APP_ID` in `.env`.
3. Under **OAuth2 → Redirects**, add this exact URL and click **Save Changes**:
   ```
   http://127.0.0.1:9384/callback
   ```
4. *(If the token exchange complains about a missing `client_secret`, toggle **Public Client** on — or paste your Client Secret into `DISCORD_CLIENT_SECRET` in `.env`.)*

### 2. Authorize once
```bash
cd ~/nuvio-trakt-rpc
npm run auth        # Discord OAuth2 -> tokens.json (0600)
```
*(Optional — for **Paused** state with frozen progress bar + %)*:
Run (no `TRAKT_CLIENT_SECRET` needed for modern PKCE/secretless Trakt apps):
```bash
npm run trakt-auth  # Trakt device code -> trakt-tokens.json (0600)
```
When paused, the bridge reads `GET /sync/playback` and keeps the card up showing `Paused (42%)` for up to `PAUSE_KEEP_MIN` minutes (default `10`).

### 3. Test immediately (uses your latest Trakt history item)
```bash
npm run test-rpc
```
This displays your most recently watched Trakt episode/movie on Discord with poster artwork, progress bar, and IMDb/Trakt buttons — even if nothing is currently playing. Press `Ctrl+C` to clear and exit.

### 4. Run live
```bash
npm start
```
It polls Trakt every `POLL_INTERVAL_SEC` seconds (default `2`) and updates/clears your Discord status automatically whenever Nuvio scrobbles a movie or episode.

## Deploy 24/7 on Fly.io
Includes `Dockerfile`, `.dockerignore`, and `fly.toml` (worker-only — no HTTP service, 1× `shared-cpu-1x` `256MB` in `iad`, `1GB` persistent volume at `/data`).

> Make sure you ran `npm run auth` (and optionally `npm run trakt-auth`) locally first, and **stop your local instance** once Fly is live so two Gateway sessions don't compete.

1. **Install & log in to `flyctl`** (https://fly.io/docs/flyctl/install/):
   ```bash
   curl -L https://fly.io/install.sh | sh
   fly auth login
   ```
2. **Create the app** (rename `app = "..."` in `fly.toml` if `nuvio-trakt-rpc` is taken):
   ```bash
   cd ~/nuvio-trakt-rpc
   fly apps create nuvio-trakt-rpc
   ```
3. **Push secrets** (reads from your local `.env` + base64-encodes your local tokens to seed `/data` on first boot — refreshed tokens stay persisted on the `/data` volume afterwards):
   ```bash
   set -a && source .env && set +a
   fly secrets set \
     DISCORD_APP_ID="$DISCORD_APP_ID" \
     DISCORD_CLIENT_SECRET="$DISCORD_CLIENT_SECRET" \
     TRAKT_USERNAME="$TRAKT_USERNAME" \
     TRAKT_CLIENT_ID="$TRAKT_CLIENT_ID" \
     DISCORD_TOKENS_B64="$(base64 -w0 tokens.json)" \
     TRAKT_TOKENS_B64="$(base64 -w0 trakt-tokens.json)"
   ```
   *(Skip `TRAKT_TOKENS_B64` if you didn't run `npm run trakt-auth`, and omit `DISCORD_CLIENT_SECRET` if blank.)*
4. **Deploy 1 machine** (`--ha=false` prevents Fly from spinning up a 2nd competing copy):
   ```bash
   fly deploy --ha=false
   fly logs
   ```

## Notes
- `.env` and `tokens.json` are gitignored; keep them private.
- `sdk.social_layer_presence` is Discord's composite Social SDK scope (it bundles presence + relationship permissions), which is why you're using **your own** Discord app here — only this local script holds the token.
- If live status never shows up while watching, confirm Nuvio is sending live `/scrobble/start` events by checking:
  ```bash
  curl -i "https://api.trakt.tv/users/$TRAKT_USERNAME/watching" -H "trakt-api-version: 2" -H "trakt-api-key: $TRAKT_CLIENT_ID"
  ```
  (`204` = nothing currently watching; `200` with JSON = active playback detected.)
