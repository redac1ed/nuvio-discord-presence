import { CONFIG } from '../config.mjs';
import { clamp, normalizeUrl } from '../utils.mjs';

function buildButtons(ids, mediaType, ep) {
  const buttons = [];
  if (ids?.imdb) {
    buttons.push({
      label: 'View on IMDb',
      url: `https://www.imdb.com/title/${ids.imdb}/`,
    });
  }
  if (ids?.slug) {
    const url =
      mediaType === 'episode'
        ? `https://trakt.tv/shows/${ids.slug}/seasons/${ep.season ?? 1}/episodes/${ep.number ?? 1}`
        : `https://trakt.tv/movies/${ids.slug}`;
    buttons.push({ label: 'View on Trakt', url });
  }
  return buttons.slice(0, 2);
}

function buildTimestamps(watching, isPaused) {
  if (isPaused) return undefined;
  const startMs = watching.started_at ? Date.parse(watching.started_at) : NaN;
  const endMs = watching.expires_at ? Date.parse(watching.expires_at) : NaN;
  const timestamps = {};
  if (Number.isFinite(startMs)) timestamps.start = startMs;
  if (Number.isFinite(endMs) && (!Number.isFinite(startMs) || endMs > startMs)) {
    timestamps.end = endMs;
  }
  return timestamps.start || timestamps.end ? timestamps : undefined;
}

export function buildWatchingDescriptor(watching) {
  if (!watching) return null;

  const isPaused = Boolean(watching.paused);
  const pct =
    isPaused && Number.isFinite(Number(watching.progress))
      ? `${Math.round(Number(watching.progress))}%`
      : null;
  const pausedTag = isPaused ? (pct ? `Paused (${pct})` : 'Paused') : null;
  const timestamps = buildTimestamps(watching, isPaused);

  if (watching.type === 'episode' && watching.show && watching.episode) {
    const { show, episode: ep } = watching;
    const hasEpCode = ep.season != null && ep.number != null;
    const code = hasEpCode
      ? `S${String(ep.season).padStart(2, '0')}E${String(ep.number).padStart(2, '0')}`
      : null;

    const headerText = clamp(ep.title || code || show.title, 128) || 'Nuvio';
    const stateParts = [];
    if (code) stateParts.push(code);
    if (isPaused) stateParts.push(pct ? `⏸ Paused · ${pct}` : '⏸ Paused');
    const stateText = stateParts.length ? clamp(stateParts.join(' · '), 128) : undefined;

    const traktEpScreenshot = normalizeUrl(ep.images?.screenshot?.[0]);
    const traktShowPoster = normalizeUrl(
      show.images?.poster?.[0] || show.images?.thumb?.[0],
    );
    const imdbId = show.ids?.imdb;
    const metahubEpUrl =
      imdbId && hasEpCode
        ? `https://episodes.metahub.space/${imdbId}/${ep.season}/${ep.number}/w780.jpg`
        : null;
    const metahubPosterUrl = imdbId
      ? `https://images.metahub.space/poster/small/${imdbId}/img`
      : null;

    const largeImageUrl = metahubEpUrl || traktEpScreenshot || traktShowPoster;
    const largeImageFallback = metahubEpUrl
      ? traktEpScreenshot || traktShowPoster
      : traktShowPoster;
    const smallImageUrl = metahubPosterUrl || traktShowPoster;
    const smallImageFallback = metahubPosterUrl ? traktShowPoster : null;

    const idPart = ep.ids?.trakt || `${show.title}-${code || ep.title || ''}`;
    const key = isPaused
      ? `ep-paused:${idPart}:${pct || ''}`
      : `ep:${idPart}:${timestamps?.start || 0}:${timestamps?.end || 0}`;

    return {
      key,
      name: headerText,
      type: 3, // Watching
      details: clamp(show.title, 128),
      state: stateText,
      timestamps,
      largeImageUrl,
      largeImageFallback,
      largeText: clamp(show.title, 128),
      smallImageUrl,
      smallImageFallback,
      smallText: clamp(pausedTag ? `${pausedTag} · Nuvio` : 'Watching via Nuvio', 128),
      buttons: buildButtons(show.ids, 'episode', ep),
    };
  }

  if (watching.type === 'movie' && watching.movie) {
    const { movie } = watching;
    const stateText = isPaused
      ? pct
        ? `⏸ Paused · ${pct}`
        : '⏸ Paused'
      : movie.year
        ? String(movie.year)
        : undefined;
    const largeImageUrl = normalizeUrl(
      movie.images?.poster?.[0] || movie.images?.thumb?.[0] || movie.images?.fanart?.[0],
    );
    const idPart = movie.ids?.trakt || movie.title;
    const key = isPaused
      ? `movie-paused:${idPart}:${pct || ''}`
      : `movie:${idPart}:${timestamps?.start || 0}:${timestamps?.end || 0}`;

    return {
      key,
      name: clamp(movie.title, 128) || 'Nuvio',
      type: 3, // Watching
      details: clamp(movie.title, 128),
      state: clamp(stateText, 128),
      timestamps,
      largeImageUrl,
      largeImageFallback: null,
      largeText: clamp(movie.title, 128),
      smallImageUrl: null,
      smallImageFallback: null,
      smallText: clamp(pausedTag ? `${pausedTag} · Nuvio` : 'Watching via Nuvio', 128),
      buttons: buildButtons(movie.ids, 'movie'),
    };
  }

  return null;
}

export function toGatewayActivity(desc, largeAsset, smallAsset) {
  const activity = {
    name: desc.name,
    type: desc.type,
    application_id: CONFIG.discordAppId,
  };
  if (desc.details) activity.details = desc.details;
  if (desc.state) activity.state = desc.state;
  if (desc.timestamps) activity.timestamps = desc.timestamps;

  if (largeAsset || smallAsset) {
    activity.assets = {};
    if (largeAsset) {
      activity.assets.large_image = largeAsset;
      if (desc.largeText) activity.assets.large_text = desc.largeText;
    }
    if (smallAsset) {
      activity.assets.small_image = smallAsset;
      if (desc.smallText) activity.assets.small_text = desc.smallText;
    }
  }

  // Gateway OP 3 takes labels in `buttons` and aligned URLs in `metadata.button_urls`
  if (desc.buttons?.length) {
    activity.buttons = desc.buttons.map((b) => b.label.slice(0, 32));
    activity.metadata = { button_urls: desc.buttons.map((b) => b.url) };
  }

  return activity;
}
