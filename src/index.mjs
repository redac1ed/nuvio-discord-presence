import { runBridge } from './bridge.mjs';
import {
  CONFIG,
  DISCORD_TOKEN_PATH,
  ENV_PATH,
  TRAKT_TOKEN_PATH,
  errorLog,
  requireConfig,
} from './config.mjs';
import { authorizeDiscordInteractive } from './discord/auth.mjs';
import { seedTokenFileFromEnv } from './storage.mjs';
import { authorizeTraktDevice } from './trakt/auth.mjs';

async function main() {
  const args = new Set(process.argv.slice(2));

  if (args.has('--auth')) {
    requireConfig({ needDiscord: true, needTrakt: false });
    await authorizeDiscordInteractive();
    return;
  }

  if (args.has('--trakt-auth')) {
    if (!CONFIG.traktClientId) {
      console.error(`Missing TRAKT_CLIENT_ID in ${ENV_PATH}.`);
      process.exit(1);
    }
    await authorizeTraktDevice();
    return;
  }

  seedTokenFileFromEnv(DISCORD_TOKEN_PATH, 'DISCORD_TOKENS_B64');
  seedTokenFileFromEnv(TRAKT_TOKEN_PATH, 'TRAKT_TOKENS_B64');

  requireConfig({ needDiscord: true, needTrakt: true });
  await runBridge({ testMode: args.has('--test') });
}

main().catch((err) => {
  errorLog('fatal', err.message);
  process.exit(1);
});
