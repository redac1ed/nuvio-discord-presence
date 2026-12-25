# Local Setup & Deployment

Run **nuvio-discord-presence** directly on your computer (Linux, macOS, or Windows with Node.js 22+).

## 1. Requirements

- **Node.js 22 or newer** — required for built-in `WebSocket`, `fetch`, and `AbortSignal.timeout`. Check with:
  ```bash
  node -v
  ```
- **Nuvio** signed in to your **Trakt** account (Nuvio stores Trakt login per device, so verify it on every device you watch from).
- A **Trakt API app** (free).
- A **Discord Developer app** (free).

No `npm install` is needed — this project has zero runtime dependencies.

## 2. Create a Trakt API app

1. Go to https://trakt.tv/oauth/applications and create a new app.
2. Copy the **Client ID** (this goes into `TRAKT_CLIENT_ID`).
3. Newer Trakt apps use **PKCE / secretless auth**, so no Client Secret is issued — leave `TRAKT_CLIENT_SECRET` blank. *(If your older Trakt app shows a Client Secret, you can paste it into `TRAKT_CLIENT_SECRET`.)*
4. Make sure your Trakt profile username matches `TRAKT_USERNAME`.
   - Public profiles work for live watching (`GET /users/{username}/watching`) with just your Client ID.
   - Running `npm run trakt-auth` also lets the bridge read paused items (`GET /sync/playback`) and private profiles.

## 3. Create a Discord Developer app

1. Go to https://discord.com/developers/applications and create a new application.
2. Open **General Information** and copy the **Application ID** into `DISCORD_APP_ID`.
3. Open **OAuth2 → Redirects**, add this exact URL, and click **Save Changes**:
   ```text
   http://127.0.0.1:9384/callback
   ```
   *(If you change `DISCORD_REDIRECT_PORT` in `.env`, update the port in this URL to match.)*
4. Under **OAuth2**, leave **Public Client** enabled so PKCE works without a secret. If your app is not a Public Client, copy the **Client Secret** into `DISCORD_CLIENT_SECRET`.

> Only use your own Discord app. The `sdk.social_layer_presence` scope bundles presence and relationship permissions, and keeping the app under your own account means only you hold the tokens.

## 4. Configure `.env`

Copy the template and fill in your values:

```bash
cp .env.example .env
chmod 600 .env
```

Minimum required fields in `.env`:

```env
DISCORD_APP_ID=your_discord_app_id
TRAKT_USERNAME=your_trakt_username
TRAKT_CLIENT_ID=your_trakt_client_id
```

See [configuration.md](configuration.md) for every optional setting.

## 5. Sign in once

Authorize Discord (opens your browser and waits on `http://127.0.0.1:9384/callback`):

```bash
npm run auth
```

This creates `tokens.json` with `0600` permissions.

*(Optional — recommended)* Authorize Trakt so paused episodes/movies stay visible with `⏸ Paused · XX%`:

```bash
npm run trakt-auth
```

Open `https://auth.trakt.tv/activate`, enter the code printed in your terminal, and approve. This creates `trakt-tokens.json` with `0600` permissions.

## 6. Test the card

Preview your most recently watched Trakt history item on Discord (works even if nothing is playing right now):

```bash
npm run test-rpc
```

Check your Discord profile to confirm the title, episode still, corner poster, progress bar, and buttons look right. Press `Ctrl+C` to clear the test activity and exit.

## 7. Run live

```bash
npm start
```

You should see:

```text
[gateway] Connecting to wss://gateway.discord.gg/?v=10&encoding=json
[gateway] Sending IDENTIFY
[gateway] READY as yourname (123456789012345678)
[19:08:57] [trakt] Polling every 2s (clear grace 8s, paused state on / 10m)
```

Leave it running while you watch. Press `Ctrl+C` to clear your Discord status and stop cleanly.

## 8. Keep it running in the background (Linux `systemd --user`)

If you want it to start automatically when you log in and restart if it crashes, create a user service:

1. Find your Node path:
   ```bash
   which node
   ```
2. Create `~/.config/systemd/user/nuvio-discord-presence.service` (replace `/path/to/repo` and `/usr/bin/node` with your real paths):
   ```ini
   [Unit]
   Description=Nuvio Trakt to Discord Rich Presence
   After=network-online.target
   Wants=network-online.target

   [Service]
   Type=simple
   WorkingDirectory=/path/to/repo
   ExecStart=/usr/bin/node src/index.mjs
   Restart=on-failure
   RestartSec=5
   Environment=HEADLESS=true

   [Install]
   WantedBy=default.target
   ```
3. Enable and start it:
   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now nuvio-discord-presence
   ```
4. Useful service commands:
   ```bash
   systemctl --user status nuvio-discord-presence
   journalctl --user -u nuvio-discord-presence -f
   systemctl --user restart nuvio-discord-presence
   systemctl --user stop nuvio-discord-presence
   ```

> If you later deploy to Fly.io, stop and disable your local service first so two instances don't compete over your Discord status.

## Next steps

- Need exact flag details? See [commands.md](commands.md).
- Want to tune polling, grace period, or status? See [configuration.md](configuration.md).
- Want 24/7 hosting without keeping your PC on? See [fly-io.md](fly-io.md).
