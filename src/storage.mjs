import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.mjs';
import { errorLog, log } from './config.mjs';

// In-memory cache keyed by file path so the hot poll loop never hits disk
const memoryCache = new Map();
let dataDirReady = false;

function ensureDataDir() {
  if (dataDirReady) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  dataDirReady = true;
}

export function readJsonToken(filePath) {
  if (memoryCache.has(filePath)) return memoryCache.get(filePath);
  if (!fs.existsSync(filePath)) {
    memoryCache.set(filePath, null);
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    memoryCache.set(filePath, parsed);
    return parsed;
  } catch {
    memoryCache.set(filePath, null);
    return null;
  }
}

// Atomic write (tmp + rename) avoids corrupt token files on crash/restart
export function writeJsonToken(filePath, data) {
  ensureDataDir();
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
  memoryCache.set(filePath, data);
  return data;
}

// Seed token files on first boot in headless hosts (never overwrites existing files)
export function seedTokenFileFromEnv(filePath, envVar) {
  const b64 = (process.env[envVar] || '').trim();
  if (!b64 || fs.existsSync(filePath)) return;
  try {
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    writeJsonToken(filePath, parsed);
    log('bootstrap', `Seeded ${filePath} from ${envVar}`);
  } catch (err) {
    errorLog('bootstrap', `Failed to decode ${envVar}: ${err.message}`);
  }
}
