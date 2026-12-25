# Deploy 24/7 on Fly.io

Run **nuvio-discord-presence** 24/7 without keeping your PC on.

## What's already configured

The root of this repo includes:

- **`Dockerfile`** — minimal `node:22-alpine` image (copies `package.json` and `src/`, creates `/data`, sets `DATA_DIR=/data` and `HEADLESS=true`).
- **`.dockerignore`** — blocks `.env`, `.env.*`, `tokens.json`, `trakt-tokens.json`, `assets`, `docs`, and git files from entering the image.
- **`fly.toml`** — worker-only app (no `[http_service]`):
  - **Region:** `iad` (Ashburn, VA — one of the cheapest Fly regions)
  - **VM:** 1× `shared-cpu-1x` with `256mb` RAM
  - **Volume:** `nuvio_data` (`1GB`) mounted at `/data` so refreshed OAuth tokens survive restarts and redeploys

> **Cost note:** An always-on `shared-cpu-1x` (`256mb`) machine in `iad` plus a `1GB` volume costs roughly ~$2.35/month, which fits inside Fly.io's $5/month Free Plan credit (requires a credit card on file). Check current Fly.io pricing before deploying — going over $5/month bills the full month from $0.

## Prerequisites

1. Run local auth first so your token files exist:
   ```bash
   npm run auth         # creates tokens.json
   npm run trakt-auth   # optional: creates trakt-tokens.json
   ```
2. Verify it works locally with `npm run test-rpc` or `npm start`.

## Deploy steps

### 1. Install and log in to `flyctl`

```bash
curl -L https://fly.io/install.sh | sh
fly auth login
```

### 2. Create the Fly app

Fly app names are globally unique. If `nuvio-trakt-rpc` is taken, change `app = "..."` in `fly.toml` to something unique (for example `nuvio-rpc-yourname`) and use that same name below.

```bash
fly apps create nuvio-trakt-rpc
```

### 3. Push secrets and seed your tokens

Run from the project root so `.env`, `tokens.json`, and `trakt-tokens.json` are found:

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

Notes:
- Omit `DISCORD_CLIENT_SECRET=...` if it is blank in `.env`.
- Omit `TRAKT_TOKENS_B64=...` if you didn't run `npm run trakt-auth`.
- On macOS, use `base64 -i tokens.json | tr -d '\n'` instead of `base64 -w0`.
- `DISCORD_TOKENS_B64` and `TRAKT_TOKENS_B64` only seed `/data` if the files do not already exist — refreshed tokens on the volume are never overwritten on redeploy.

### 4. Deploy one machine

```bash
fly deploy --ha=false
```

Always pass `--ha=false` on the first deploy so Fly creates **1** machine instead of 2. Two running copies will fight over your Discord status and double your usage.

### 5. Check logs and stop your local instance

```bash
fly logs
```

Wait until you see:

```text
[bootstrap] Seeded /data/tokens.json from DISCORD_TOKENS_B64
[gateway] READY as yourname (...)
[trakt] Polling every 2s (clear grace 8s, paused state on / 10m)
```

Once Fly is `READY`, stop your local `npm start` (or `systemctl --user disable --now nuvio-discord-presence`).

## Updating code or config

- **After pulling code changes:**
  ```bash
  fly deploy
  ```
- **Change polling / grace / status:** edit `[env]` in `fly.toml` and run `fly deploy` (or set overrides via `fly secrets set POLL_INTERVAL_SEC=5`).

## Rotating tokens later

Because existing files on `/data` are never overwritten by `*_TOKENS_B64`, if you ever re-run `npm run auth` or `npm run trakt-auth` locally:

```bash
# Option A: replace the file directly via SFTP
fly sftp put tokens.json /data/tokens.json
fly sftp put trakt-tokens.json /data/trakt-tokens.json
fly restart
```

Or remove the old file inside `fly ssh console` (`rm /data/tokens.json`), update `DISCORD_TOKENS_B64` with `fly secrets set`, and restart.

## Useful Fly commands

```bash
fly status            # machine state and count (confirm only 1 machine is running)
fly logs              # live logs
fly restart           # restart the worker
fly ssh console       # shell inside the container (tokens live in /data)
fly scale count 1     # enforce a single machine if needed
fly volumes list      # verify the nuvio_data volume is attached
```

## Tearing down

```bash
fly apps destroy nuvio-trakt-rpc
```

This deletes the app, machine, secrets, and attached volume.

Back to [main README](../README.md).
