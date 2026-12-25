import { CONFIG, errorLog, log } from './config.mjs';
import { peekCachedAsset, resolveExternalAsset } from './discord/assets.mjs';
import { DiscordGatewayClient } from './discord/gateway.mjs';
import { buildWatchingDescriptor, toGatewayActivity } from './discord/presence.mjs';
import { getValidTraktToken, hasTraktAuth } from './trakt/auth.mjs';
import {
  fetchLatestHistoryAsWatching,
  fetchTraktLatestPaused,
  fetchTraktWatching,
} from './trakt/client.mjs';

const PAUSED_CHECK_TRANSITION_MS = 2000;
const PAUSED_CHECK_IDLE_MS = 4000;

export async function runBridge({ testMode = false } = {}) {
  let lastKey = null;
  let wasWatchingActive = false;
  let lastPausedCheckAt = 0;
  let pollTimer = null;
  let clearTimer = null;
  let stopping = false;
  let pendingRetryMs = null;

  function cancelClearTimer() {
    if (!clearTimer) return;
    clearTimeout(clearTimer);
    clearTimer = null;
  }

  function clearPresenceNow(reason = 'Nothing watching') {
    cancelClearTimer();
    lastKey = 'IDLE';
    log('rpc', `${reason} — clearing Discord activity.`);
    client.pushPresence([]);
  }

  async function applyDescriptor(desc, force = false) {
    if (!client.ready) return;

    if (!desc) {
      if (force || lastKey === null || lastKey === 'IDLE') {
        if (force || lastKey !== 'IDLE') clearPresenceNow();
        else cancelClearTimer();
        return;
      }
      if (clearTimer) return;
      if (CONFIG.clearGraceMs === 0) {
        clearPresenceNow();
        return;
      }
      log(
        'rpc',
        `Watching dropped (204) — waiting ${CONFIG.clearGraceMs / 1000}s before clearing.`,
      );
      clearTimer = setTimeout(() => {
        clearTimer = null;
        if (!client.ready) return;
        clearPresenceNow(`Nothing watching (after ${CONFIG.clearGraceMs / 1000}s grace)`);
      }, CONFIG.clearGraceMs);
      return;
    }

    if (clearTimer) {
      cancelClearTimer();
      if (!force && desc.key === lastKey) {
        log('rpc', 'Watching resumed within grace window — keeping card up.');
        return;
      }
    }

    const nextKey = desc.key;
    if (!force && nextKey === lastKey) return;
    lastKey = nextKey;

    const cachedLarge = peekCachedAsset(desc.largeImageUrl);
    const cachedSmall = peekCachedAsset(desc.smallImageUrl);
    const needLarge = Boolean(desc.largeImageUrl && !cachedLarge);
    const needSmall = Boolean(desc.smallImageUrl && !cachedSmall);
    const cacheTag = !needLarge && !needSmall && (cachedLarge || cachedSmall) ? ' (cached art)' : '';

    log(
      'rpc',
      `Updating: Watching ${desc.name} | ${desc.details || ''} | ${desc.state || ''}${cacheTag}`,
    );
    client.pushPresence([toGatewayActivity(desc, cachedLarge, cachedSmall)]);

    if (!needLarge && !needSmall) return;

    const [largeAsset, smallAsset] = await Promise.all([
      needLarge
        ? resolveExternalAsset(
            desc.largeImageUrl,
            client.accessToken,
            desc.largeImageFallback,
          )
        : cachedLarge,
      needSmall
        ? resolveExternalAsset(
            desc.smallImageUrl,
            client.accessToken,
            desc.smallImageFallback,
          )
        : cachedSmall,
    ]);

    const gotNew = (needLarge && largeAsset) || (needSmall && smallAsset);
    if (gotNew && lastKey === nextKey && client.ready) {
      log(
        'rpc',
        `Artwork resolved (large=${largeAsset ? 'ok' : 'none'}, small=${smallAsset ? 'ok' : 'none'})`,
      );
      client.pushPresence([toGatewayActivity(desc, largeAsset, smallAsset)]);
    }
  }

  async function pollOnce(force = false) {
    pendingRetryMs = null;
    try {
      if (testMode) {
        const watching = await fetchLatestHistoryAsWatching();
        await applyDescriptor(buildWatchingDescriptor(watching), force);
        return;
      }

      const traktToken = await getValidTraktToken();
      const watching = await fetchTraktWatching(traktToken);

      if (watching) {
        wasWatchingActive = true;
        await applyDescriptor(buildWatchingDescriptor(watching), force);
        return;
      }

      const hasPausedSupport = Boolean(traktToken && CONFIG.pauseKeepMs > 0);
      const now = Date.now();
      const pausedInterval = clearTimer ? PAUSED_CHECK_TRANSITION_MS : PAUSED_CHECK_IDLE_MS;
      const shouldCheckPaused =
        hasPausedSupport && (wasWatchingActive || force || now - lastPausedCheckAt >= pausedInterval);
      wasWatchingActive = false;

      if (shouldCheckPaused) {
        lastPausedCheckAt = now;
        const pausedItem = await fetchTraktLatestPaused(traktToken);
        if (pausedItem) {
          await applyDescriptor(buildWatchingDescriptor(pausedItem), force);
          return;
        }
      } else if (hasPausedSupport && lastKey && lastKey.includes('-paused:')) {
        return;
      }

      await applyDescriptor(null, force);
    } catch (err) {
      errorLog('trakt', `Poll error: ${err.message}`);
      if (err.retryAfterMs) pendingRetryMs = err.retryAfterMs;
    }
  }

  function scheduleNextPoll() {
    if (stopping || testMode) return;
    const waitMs = pendingRetryMs || CONFIG.pollIntervalMs;
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      await pollOnce(false);
      scheduleNextPoll();
    }, waitMs);
  }

  const client = new DiscordGatewayClient(async () => {
    lastKey = null;
    cancelClearTimer();
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    await pollOnce(true);
    if (testMode) {
      log('test', 'Check your Discord profile! Press Ctrl+C to clear and exit.');
      return;
    }
    const pausedLabel =
      hasTraktAuth() && CONFIG.pauseKeepMs > 0
        ? `on / ${CONFIG.pauseKeepMs / 60_000}m`
        : 'off';
    log(
      'trakt',
      `Polling every ${CONFIG.pollIntervalMs / 1000}s (clear grace ${CONFIG.clearGraceMs / 1000}s, paused state ${pausedLabel})`,
    );
    scheduleNextPoll();
  });

  const shutdown = () => {
    stopping = true;
    console.log('\n[main] Clearing presence and exiting...');
    if (pollTimer) clearTimeout(pollTimer);
    cancelClearTimer();
    client.close();
    setTimeout(() => process.exit(0), 300);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await client.connect(false);
}
