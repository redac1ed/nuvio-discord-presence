# Nuvio Discord Presence

Another project to show what you're watching on Nuvio as a live Watching status on Discord (check the images below). It grabs your playback from Trakt and sends it straight to Discord, and everything stays on your own hardware.

## Preview

|                Playing                 |                Paused                |
| :------------------------------------: | :----------------------------------: |
| ![Playing preview](assets/playing.png) | ![Paused preview](assets/paused.png) |

## Setup

Make sure you have **Node.js 22+** and that **Nuvio** is signed in to Trakt on every device you watch on. If you don't have a Trakt account yet, register [here](https://trakt.com), then link it in Nuvio under **Services / Tracking**.

**1. Create a Trakt app**

Go to https://trakt.tv/oauth/applications, put `urn:ietf:wg:oauth:2.0:oob` as the Redirect URI, and copy your **Client ID**.

![Trakt create app](assets/trakt-create-app.png)

![Trakt credentials](assets/trakt-credentials.png)

**2. Create a Discord app**

Go to https://discord.com/developers/applications, make a bot and copy your **Application ID** in the **General Information** tab. Then, head over to the **OAuth2** tab and add `http://127.0.0.1:9384/callback`.

![Discord general info](assets/discord-general.jpg)

![Discord OAuth2 settings](assets/discord-oauth2.jpg)

**3. Set up your `.env` file**

Run:
```bash 
cp .env.example .env && chmod 600 .env
```

and then fill in `DISCORD_APP_ID`, `TRAKT_USERNAME`, and `TRAKT_CLIENT_ID`.

**4. Sign in and run it**

After that, run these commands to fetch everything else that we need.

```bash
npm run auth        # sign in to Discord and saves tokens.json
npm run trakt-auth  # optional, lets you see paused cards and private profiles
npm run test-rpc    # optional, previews whatever you watched last
npm start           # starts it up 
```

## Production

If you want it to start when you log in to your server and come back up if it crashes, save this to `~/.config/systemd/user/nuvio-discord-presence.service` (swap in your real paths from `which node` and wherever you cloned the repo):

```ini
[Unit]
Description=Nuvio Trakt to Discord Rich Presence
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/path/to/nuvio-trakt-rpc
ExecStart=/usr/bin/node src/index.mjs
Restart=on-failure
RestartSec=5
Environment=HEADLESS=true

[Install]
WantedBy=default.target
```
Then turn it on:

```bash
systemctl --user daemon-reload
systemctl --user enable --now nuvio-discord-presence
journalctl --user -u nuvio-discord-presence -f
```

> [!NOTE]
> Make sure you only have one copy of this running at a time, or else they'll fight over your Discord status.

## Settings

These are read from `.env`/environment variables (if both are set, then `.env` is used).

| Variable                | Needed | Default     | What it does                                                  |
| ----------------------- | ------ | ----------- | ------------------------------------------------------------- |
| `DISCORD_APP_ID`        | Yes    | (none)      | Your Discord Application ID                                   |
| `DISCORD_CLIENT_SECRET` | No     | `""`        | Only needed if you turned Public Client off                   |
| `DISCORD_REDIRECT_PORT` | No     | `9384`      | Local port used for the Discord login redirect                |
| `DISCORD_STATUS`        | No     | `online`    | `online`/`idle`/`dnd`/`invisible`                             |
| `TRAKT_USERNAME`        | Yes    | (none)      | Your Trakt username                                           |
| `TRAKT_CLIENT_ID`       | Yes    | (none)      | Your Trakt Client ID                                          |
| `TRAKT_CLIENT_SECRET`   | No     | `""`        | Only needed if your Trakt app gave you a secret               |
| `TRAKT_ACCESS_TOKEN`    | No     | `""`        | Manual token in case you skipped `trakt-auth`                 |
| `POLL_INTERVAL_SEC`     | No     | `2`         | How often to check Trakt in seconds (min `1`)                |
| `CLEAR_GRACE_SEC`       | No     | `8`         | How long to wait before clearing after you stop (`0` = now)   |
| `PAUSE_KEEP_MIN`        | No     | `10`        | Minutes to keep the paused card up (`0` turns it off)         |
| `DATA_DIR`              | No     | repo folder | Where `tokens.json` and `trakt-tokens.json` get saved         |
| `HEADLESS`              | No     | `false`     | Set to `true`/`1`/`yes` to error instead of opening a browser |
| `DISCORD_TOKENS_B64`    | No     | `""`        | Base64 `tokens.json`, used once on first start only           |
| `TRAKT_TOKENS_B64`      | No     | `""`        | Base64 `trakt-tokens.json`, used once on first start only     |

## More guides

- **[Host on Fly.io](docs/fly-io.md)**
- **[Troubleshooting](docs/troubleshooting.md)**
