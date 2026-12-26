# Troubleshooting

Something acting weird? Here are a few quick checks and the usual fixes.

## Quick Trakt checks

Try running these while something is actually playing in Nuvio:

```bash
set -a && source .env && set +a

# Live watching (204 means nothing is playing, 200 means it sees you)
curl -i "https://api.trakt.tv/users/$TRAKT_USERNAME/watching" \
  -H "trakt-api-version: 2" \
  -H "trakt-api-key: $TRAKT_CLIENT_ID"

# Paused items (needs trakt-tokens.json)
TRAKT_TOK=$(node -e "console.log(JSON.parse(require('fs').readFileSync('trakt-tokens.json','utf8')).access_token)")
curl -s "https://api.trakt.tv/sync/playback" \
  -H "trakt-api-version: 2" \
  -H "trakt-api-key: $TRAKT_CLIENT_ID" \
  -H "Authorization: Bearer $TRAKT_TOK"

# Last watched item and its image links
curl -s "https://api.trakt.tv/users/$TRAKT_USERNAME/history?limit=1&extended=full,images" \
  -H "trakt-api-version: 2" \
  -H "trakt-api-key: $TRAKT_CLIENT_ID"
```

## Trakt and paused cards

- **Nothing shows up while I'm watching:**
  - `204`: Trakt doesn't see any playback yet, so double check that Nuvio is signed in to Trakt on that device.
  - `200`: Trakt is working fine, so check your logs for Discord errors instead.
  - `401` / `403`: Either `TRAKT_CLIENT_ID` is wrong, or your profile is private (run `npm run trakt-auth`).
  - `404`: `TRAKT_USERNAME` doesn't match the username in your Trakt profile URL.
- **Getting `429` errors:** The app already waits as long as Trakt asks, but if it keeps happening, bump `POLL_INTERVAL_SEC` up a bit.
- **Card blinks out when skipping or buffering:** Bump `CLEAR_GRACE_SEC` up, or run `npm run trakt-auth` so it shows a paused card instead.
- **Paused card never appears:** Make sure you have `trakt-tokens.json` (or `TRAKT_ACCESS_TOKEN`), `PAUSE_KEEP_MIN` is above `0`, and your startup log says `paused state on`. Anything paused longer than `PAUSE_KEEP_MIN` minutes ago gets ignored on purpose.

## Discord login

- **`Invalid OAuth2 redirect_uri`:** Add `http://127.0.0.1:9384/callback` under **OAuth2 / Redirects**. Make sure it matches character for character (no trailing `/`, and use `127.0.0.1`, not `localhost`).
- **It asks for `client_secret`:** Turn on **Public Client**, or set `DISCORD_CLIENT_SECRET` in `.env`.
- **Port `9384` is already in use:** Stop whatever else is using it, or change `DISCORD_REDIRECT_PORT` (and update the redirect URI in Discord to match).

## Discord close codes

| Code            | Causes                       | Fix                                              |
| --------------- | ---------------------------- | ------------------------------------------------ |
| `4000`          | Random hiccup or missed ping | Reconnects on its own.                           |
| `4004`          | Token expired or got removed | Refreshes on its own (or re-run `npm run auth`). |
| `4007` / `4009` | Session dropped or timed out | Starts a fresh session on its own.               |
| `4014`          | Missing permission           | Stops right away. Run `npm run auth` again.      |

If reconnecting fails 7 times in a row, it exits with code `1` so `systemd` can restart it cleanly.

## Card and images

- **Text shows up, just no images:** Check the logs for `[assets] HTTP ...`. Sometimes brand new episodes don't have a still on Metahub or Trakt yet. If Discord returns `401`, run `npm run auth` again.
- **Card jumps around or clears itself:** You probably have two copies running at once (like `npm start` alongside `systemd`). Stop one of them.
- **Friends can't see my status:** In Discord, go to **User Settings / Activity Privacy** and turn on **Display current activity as a status message**. Also check that `DISCORD_STATUS` isn't set to `invisible`.


