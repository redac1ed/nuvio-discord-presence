# Nuvio Discord Presence

Shows what you're watching on **Nuvio** as a live **Watching** status on Discord — no changes to Nuvio's source code, no Discord desktop app, and no raw user token.

It reads your Trakt playback (which Nuvio already scrobbles to) and sends it straight to Discord using **OAuth2 PKCE + Gateway** (`openid sdk.social_layer_presence`, the same approach Metrolist uses). Zero npm dependencies — just Node.js 22+.

## Preview

| Playing | Paused |
| :---: | :---: |
| ![Playing preview](assets/playing.png) | ![Paused preview](assets/paused.png) |

## What it does

- **Episodes:** Header is the episode name, line 1 is the show title, line 2 is `S03E13` (omitted if missing)
- **Movies:** Header and line 1 are the movie title, line 2 is the year
- **Live progress bar:** Ticks while playing (`05:55 ━━━ 24:00`) and stops when paused
- **Paused state:** Adds `· ⏸ Paused · 25%` and stays visible for `PAUSE_KEEP_MIN` minutes (default `10`)
- **Artwork:** Episode still as the big image (Cinemeta/Metahub, with Trakt fallback) and show poster in the corner
- **Buttons:** `View on IMDb` and `View on Trakt`
- **No flicker:** Waits `CLEAR_GRACE_SEC` seconds (default `8`) on brief `204` dips before clearing

## Documentation

| Guide | What's inside |
| --- | --- |
| **[Local setup](docs/local-setup.md)** | Full setup walkthrough, creating Trakt & Discord apps, and running in the background on Linux (`systemd --user`) |
| **[Commands](docs/commands.md)** | Every `npm` script, CLI flag, expected output, and useful `curl` checks |
| **[Configuration](docs/configuration.md)** | Every environment variable, defaults, limits, and example configs |
| **[Fly.io deployment](docs/fly-io.md)** | Hosting 24/7 on Fly.io with a persistent volume, secrets, updates, and token rotation |
| **[Troubleshooting](docs/troubleshooting.md)** | Fixes for Trakt scrobbling, OAuth errors, Gateway close codes, artwork, pause state, and Fly.io |


## Privacy

- `.env`, `tokens.json`, and `trakt-tokens.json` are gitignored, saved with `0600` permissions, and excluded from Docker builds.
- Discord's `sdk.social_layer_presence` scope bundles presence and relationship permissions, so only authorize **your own** Discord app where you hold the tokens.
