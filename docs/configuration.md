# Configuration Reference

All settings are read from environment variables or from `.env` in the project root. Real environment variables always override `.env` (for example, `fly secrets` and `[env]` in `fly.toml`).

> Keep `.env`, `tokens.json`, and `trakt-tokens.json` private. All three are listed in `.gitignore` and `.dockerignore`.

---

## Discord settings

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DISCORD_APP_ID` | **Yes** | — | Application ID from the Discord Developer Portal (**General Information**). Used for OAuth2, Gateway `device`, `application_id`, and `external-assets`. |
| `DISCORD_CLIENT_SECRET` | No | `""` | Leave blank when **Public Client** is enabled (PKCE flow). Only needed if Discord rejects token exchange asking for a client secret. |
| `DISCORD_REDIRECT_PORT` | No | `9384` | Port for the local OAuth callback server (`http://127.0.0.1:<port>/callback`). Must exactly match the Redirect URI in your Discord app settings. |
| `DISCORD_STATUS` | No | `online` | Online indicator sent on presence updates. Allowed values: `online`, `idle`, `dnd`, `invisible`. Invalid values fall back to `online`. |

---

## Trakt settings

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `TRAKT_USERNAME` | **Yes** | — | Your Trakt username used in `/users/{username}/watching` and `/users/{username}/history`. |
| `TRAKT_CLIENT_ID` | **Yes** | — | Client ID from https://trakt.tv/oauth/applications. Sent as the `trakt-api-key` header. |
| `TRAKT_CLIENT_SECRET` | No | `""` | Leave blank for newer Trakt PKCE / secretless apps. Only sent during device auth and token refresh when non-empty. |
| `TRAKT_ACCESS_TOKEN` | No | `""` | Manual Bearer token fallback if you don't use `npm run trakt-auth` (`trakt-tokens.json` takes priority when present). |

---

## Timing & behavior

| Variable | Required | Default | Minimum | Description |
| --- | --- | --- | --- | --- |
| `POLL_INTERVAL_SEC` | No | `2` | `1` | Seconds to wait between Trakt `/watching` polls. On HTTP `429`, the bridge honors Trakt's `Retry-After` header automatically. |
| `CLEAR_GRACE_SEC` | No | `8` | `0` | Seconds to keep the card up after a `204` response before clearing. Absorbs brief seek/buffer blips. `0` clears immediately. Does not delay switching to a different episode or movie. |
| `PAUSE_KEEP_MIN` | No | `10` | `0` | Minutes to keep showing a `⏸ Paused · XX%` card based on Trakt's `paused_at` timestamp from `/sync/playback`. `0` disables paused detection completely. Requires `trakt-tokens.json` or `TRAKT_ACCESS_TOKEN`. |

### Rate-limit notes

- Trakt's API allows roughly 1,000 GET requests per 5 minutes (~3.3/sec):
  - `POLL_INTERVAL_SEC=2` ≈ 150 requests / 5 min (~15% of limit).
  - `POLL_INTERVAL_SEC=1` ≈ 300 requests / 5 min (~30% of limit).
  - When `/watching` returns `204` and paused detection is on, `/sync/playback` adds at most 1 request every `4s` while idle (`2s` right after playback drops).
- Discord limits Gateway `OP 3` presence updates to roughly 5 updates per 20 seconds. The bridge queues and coalesces extra updates automatically so rapid pausing/seeking never drops the final state.

---

## Runtime & server settings

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DATA_DIR` | No | project dir | Directory where `tokens.json` and `trakt-tokens.json` are read and written. Created automatically if missing. On Fly.io this is set to `/data` (mounted persistent volume). |
| `HEADLESS` | No | `false` | Accepts `true`, `1`, or `yes` (case-insensitive). When enabled, missing Discord tokens throw an error immediately instead of opening a browser and waiting on `127.0.0.1:9384`. |
| `DISCORD_TOKENS_B64` | No | `""` | Base64-encoded contents of `tokens.json`. Used on first boot in headless hosts to seed `$DATA_DIR/tokens.json` (`0600`). Never overwrites an existing file. |
| `TRAKT_TOKENS_B64` | No | `""` | Base64-encoded contents of `trakt-tokens.json`. Used on first boot in headless hosts to seed `$DATA_DIR/trakt-tokens.json` (`0600`). Never overwrites an existing file. |

---

## Example configs

### Fast response + paused state (default)
```env
POLL_INTERVAL_SEC=2
CLEAR_GRACE_SEC=8
PAUSE_KEEP_MIN=10
DISCORD_STATUS=online
```

### Lower API usage
```env
POLL_INTERVAL_SEC=10
CLEAR_GRACE_SEC=12
PAUSE_KEEP_MIN=15
```

### No paused card (public `/watching` only)
```env
POLL_INTERVAL_SEC=2
CLEAR_GRACE_SEC=8
PAUSE_KEEP_MIN=0
```

### Instant clear (no grace window)
```env
POLL_INTERVAL_SEC=2
CLEAR_GRACE_SEC=0
PAUSE_KEEP_MIN=0
```
