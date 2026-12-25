import { execFile } from 'node:child_process';

export function base64url(buf) {
  return buf.toString('base64url');
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clamp(str, max = 128) {
  if (!str) return undefined;
  const clean = String(str).trim();
  if (clean.length < 2) return undefined;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function normalizeUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
  return `https://${raw.replace(/^\/+/, '')}`;
}

export function openBrowser(url) {
  if (process.platform === 'linux') {
    execFile('xdg-open', [url], () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  }
}

export function createRateLimitError(label, res) {
  const retrySec = Math.max(1, Number(res.headers.get('retry-after') || 5));
  const err = new Error(`${label} rate limited (429), retry in ${retrySec}s`);
  err.retryAfterMs = retrySec * 1000;
  return err;
}
