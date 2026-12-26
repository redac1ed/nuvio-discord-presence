# Host on Fly.io

You can also, like me, run this on Fly.io instead. Finish the [setup](../README.md#setup) locally first so you already have `tokens.json`. The included `fly.toml` runs one small worker (`shared-cpu-1x`, `256mb`) in `iad` with a `1GB` volume at `/data`, which comes out to around $2.35/month.

## Deploy

1. Install `flyctl` and sign in:
   ```bash
   curl -L https://fly.io/install.sh | sh
   fly auth login
   ```

2. Change `app` in `fly.toml` to change the name for your app
   ```bash
   app = 'meowmoe'
   ```
   and create:
   ```bash
   fly apps create nuvio-discord-presence
   ```

3. Upload your secrets and tokens. Make sure the base64 string stays on one line (on macOS, use `base64 -i tokens.json | tr -d '\n'` instead of `base64 -w0`):
   ```bash
   set -a && source .env && set +a
   fly secrets set \
     DISCORD_APP_ID="$DISCORD_APP_ID" \
     TRAKT_USERNAME="$TRAKT_USERNAME" \
     TRAKT_CLIENT_ID="$TRAKT_CLIENT_ID" \
     DISCORD_TOKENS_B64="$(base64 -w0 tokens.json)" \
     TRAKT_TOKENS_B64="$(base64 -w0 trakt-tokens.json)"
   ```
   Leave out `TRAKT_TOKENS_B64` if you didn't run `trakt-auth`, and only add `DISCORD_CLIENT_SECRET` or `TRAKT_CLIENT_SECRET` if you actually set them in `.env`.

4. Deploy a single machine (using `--ha=false` on the first deploy keeps Fly from spinning up two copies):
   ```bash
   fly deploy --ha=false
   ```

5. Watch the logs until you see `[gateway] READY as ...`, then stop whatever copy is running on your computer:
   ```bash
   fly logs
   ```

