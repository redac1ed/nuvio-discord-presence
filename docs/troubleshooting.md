# Troubleshooting

Common issues and how to fix them, grouped by where they happen.

---

## Trakt & playback issues

### Nothing shows up while playing in Nuvio

1. Test Trakt directly while an episode or movie is actively playing:
   ```bash
   set -a && source .env && set +a
   curl -i "https://api.trakt.tv/users/$TRAKT_USERNAME/watching" \
     -H "trakt-api-version: 2" \
     -H "trakt-api-key: $TRAKT_CLIENT_ID"
   ```
   - **`HTTP 204`:** Trakt does not see active playback. Check Nuvio's Trakt settings (Nuvio requires signing in per device), try disconnecting/reconnecting Trakt in Nuvio, and make sure you're on an updated Nuvio build.
   - **`HTTP 200` with JSON:** Trakt is working — check the bridge logs for Discord errors.
   - **`HTTP 401` / `403`:** Your `TRAKT_CLIENT_ID` is wrong, or your Trakt profile is private (run `npm run trakt-auth` so the bridge sends `Authorization: Bearer ...`).
   - **`HTTP 404`:** `TRAKT_USERNAME` does not match your Trakt profile URL slug.

### `Trakt rate limited (429), retry in Xs`

- The bridge automatically waits `Retry-After` seconds before the next poll.
- If it happens frequently, raise `POLL_INTERVAL_SEC` in `.env` (for example from `2` to `5`).

### Card briefly disappears and reappears when seeking or buffering

- When you pause, seek, or buffer, Nuvio sends `/scrobble/pause`, which makes Trakt's `/watching` return `204` momentarily.
- Increase `CLEAR_GRACE_SEC` (for example `8` or `12`) to absorb short dips.
- For proper paused detection (`⏸ Paused · XX%`), run `npm run trakt-auth` and keep `PAUSE_KEEP_MIN` above `0`.

### Paused card never shows up

- Confirm `trakt-tokens.json` exists in `DATA_DIR` (or `TRAKT_ACCESS_TOKEN` is set).
- Confirm startup logs say `paused state on / 10m` (not `off`).
- Confirm `PAUSE_KEEP_MIN` is greater than `0`.
- Verify `/sync/playback` returns your paused item (see [commands.md](commands.md#check-paused-items-requires-trakt-tokensjson)). Note: items paused longer than `PAUSE_KEEP_MIN` minutes ago are intentionally ignored so closing Nuvio doesn't leave a stuck card.

### Trakt device auth errors

| Error / HTTP | Meaning & fix |
| --- | --- |
| `404` Invalid device code | Start a fresh flow with `npm run trakt-auth`. |
| `409` Device code already used | Code was already approved; restart if needed. |
| `410` Device code expired | Re-run `npm run trakt-auth` and approve within the expiry window. |
| `418` Authorization denied | Approval was declined; re-run `npm run trakt-auth`. |
| `429` Too fast | Handled automatically — the script increases its poll interval. |
| Missing secret prompt | Leave `TRAKT_CLIENT_SECRET` blank on newer Trakt PKCE apps; only fill it if your older app issued one. |

---

## Discord OAuth2 issues

### `Invalid OAuth2 redirect_uri`

- Open your app in the Discord Developer Portal → **OAuth2 → Redirects**.
- Add this **exact** URL (no trailing slash, `127.0.0.1` not `localhost`):
  ```text
  http://127.0.0.1:9384/callback
  ```
- Click **Save Changes**. If you changed `DISCORD_REDIRECT_PORT`, match that port here.

### Token exchange complains about `client_secret`

- Either turn on **Public Client** under **OAuth2** in the Discord Developer Portal, **or** paste your app's Client Secret into `DISCORD_CLIENT_SECRET` in `.env`.

### `Failed to bind http://127.0.0.1:9384/callback`

- Another process is using port `9384` (for example a stuck `npm run auth`).
- Close it, or set `DISCORD_REDIRECT_PORT=9385` in `.env` and add `http://127.0.0.1:9385/callback` to Discord OAuth2 Redirects.

### `OAuth state mismatch or missing code`

- Make sure you opened the **latest** URL printed by `npm run auth` and don't refresh the callback tab after authorizing.

---

## Discord Gateway close codes

| Close code | What it means | What the bridge does / fix |
| --- | --- | --- |
| `4000` | Unknown error / heartbeat timeout / server requested reconnect | Resumes session if possible, otherwise re-identifies. |
| `4004` | Authentication failed (expired or revoked access token) | Automatically refreshes token via `refresh_token` and re-identifies. If it repeats, re-run `npm run auth`. |
| `4007` / `4009` | Invalid sequence / session timed out | Resumes or opens a fresh session automatically. |
| `4014` | Disallowed intent or missing scope | Fatal — stops immediately. Re-run `npm run auth` so the token has `openid sdk.social_layer_presence`. |

After 7 consecutive reconnect failures, the process exits with code `1` so a process manager (`systemd` or Fly.io) can restart it cleanly.

---

## Card & artwork issues

### Text shows up, but no images (`large=none` or `small=none`)

- Look for `[assets] HTTP ...` warnings in logs:
  - Episode stills come from `episodes.metahub.space/{imdb}/{season}/{episode}/w780.jpg` (follows `301` redirect to TMDB) and fall back to Trakt's episode screenshot, then show poster.
  - Some brand-new or obscure episodes don't have a still yet on Metahub or Trakt — text-only or poster fallback is expected in that case.
  - If Discord returns `401` on `external-assets`, refresh/re-run `npm run auth`.

### Card flickers between two shows or keeps clearing itself

- Check that you don't have **two** copies running at once (for example, local `npm start` + `systemd` service + Fly.io).
- On Fly.io, check `fly status` and confirm there is only **1** machine (`fly scale count 1`).

### Card shows up on another device / Discord settings hide it

- In Discord: **User Settings → Activity Privacy** → enable **Display current activity as a status message** (or sharing activity in servers).
- Make sure `DISCORD_STATUS` is not `invisible` if you want others to see you online with the card.

---

## Fly.io & headless issues

### `Missing /data/tokens.json in headless mode`

- The container has `HEADLESS=true` and `/data/tokens.json` does not exist yet.
- Check that you set `DISCORD_TOKENS_B64` (see [fly-io.md](fly-io.md#3-push-secrets-and-seed-your-tokens)) or upload the file via `fly sftp put tokens.json /data/tokens.json`, then run `fly restart`.

### Re-authed locally, but Fly still uses old tokens

- `DISCORD_TOKENS_B64` and `TRAKT_TOKENS_B64` intentionally do **not** overwrite existing files in `/data`.
- Upload the new file directly with `fly sftp put` and run `fly restart` (see [fly-io.md](fly-io.md#rotating-tokens-later)).

### `[bootstrap] Failed to decode DISCORD_TOKENS_B64`

- Make sure the value was encoded on a **single line** with no line breaks (`base64 -w0 tokens.json` on Linux, or `base64 -i tokens.json | tr -d '\n'` on macOS).

Back to [main README](../README.md).
