import { CONFIG, DISCORD_CONSTANTS, errorLog, log, warn } from '../config.mjs';
import { sleep } from '../utils.mjs';
import { getValidDiscordTokens } from './auth.mjs';

const OP = {
  DISPATCH: 0,
  HEARTBEAT: 1,
  IDENTIFY: 2,
  PRESENCE_UPDATE: 3,
  RESUME: 6,
  RECONNECT: 7,
  INVALID_SESSION: 9,
  HELLO: 10,
  HEARTBEAT_ACK: 11,
};

const RESUMABLE_CLOSE_CODES = new Set([4000, 4007, 4009]);
const RECONNECT_DELAY_MS = 1500;
const MAX_RECONNECT_ATTEMPTS = 7;
const PRESENCE_WINDOW_MS = 20_000;
const MAX_UPDATES_PER_WINDOW = 4;

export class DiscordGatewayClient {
  constructor(onReady) {
    this.onReady = onReady;
    this.ws = null;
    this.gatewayUrl = DISCORD_CONSTANTS.gatewayUrl;
    this.sessionId = null;
    this.seq = 0;
    this.heartbeatTimer = null;
    this.lastAckAt = 0;
    this.lastSentAt = 0;
    this.reconnectAttempts = 0;
    this.closedByUser = false;
    this.ready = false;
    this.accessToken = null;

    // Trailing rate-limiter state for OP 3 (Discord allows ~5 per 20s)
    this.presenceTimestamps = [];
    this.pendingPresenceTimer = null;
    this.pendingActivities = null;
  }

  async connect(forceRefresh = false) {
    const tok = await getValidDiscordTokens({ forceRefresh });
    this.accessToken = tok.access_token;

    log('gateway', `Connecting to ${this.gatewayUrl}`);
    const ws = new WebSocket(this.gatewayUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.lastAckAt = Date.now();
      this.lastSentAt = 0;
    });

    ws.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : event.data.toString();
      this.handleFrame(text).catch((err) =>
        errorLog('gateway', `Frame error: ${err.message}`),
      );
    });

    ws.addEventListener('close', (event) => {
      this.handleClose(event.code, event.reason || '').catch((err) =>
        errorLog('gateway', `Close handler error: ${err.message}`),
      );
    });

    ws.addEventListener('error', (event) => {
      errorLog('gateway', `WebSocket error: ${event?.message || 'unknown'}`);
    });
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  sendIdentify() {
    this.send({
      op: OP.IDENTIFY,
      d: {
        token: `Bearer ${this.accessToken}`,
        intents: 0,
        properties: {
          os: process.platform,
          browser: 'nuvio-discord-presence',
          device: CONFIG.discordAppId,
        },
        compress: false,
      },
    });
  }

  sendResume() {
    this.send({
      op: OP.RESUME,
      d: {
        token: `Bearer ${this.accessToken}`,
        session_id: this.sessionId,
        seq: this.seq,
      },
    });
  }

  sendHeartbeat() {
    this.send({ op: OP.HEARTBEAT, d: this.seq > 0 ? this.seq : null });
  }

  startHeartbeat(intervalMs) {
    this.stopHeartbeat();
    const jitter = Math.floor(intervalMs * 0.05);
    const delay = intervalMs + Math.floor(Math.random() * jitter * 2) - jitter;
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (this.lastSentAt > 0 && this.lastAckAt < this.lastSentAt) {
        warn('gateway', 'Heartbeat ACK missed; reconnecting.');
        this.ws.close(4000, 'heartbeat timeout');
        return;
      }
      this.lastSentAt = Date.now();
      this.sendHeartbeat();
    }, delay);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  sendPresenceImmediate(activities) {
    return this.send({
      op: OP.PRESENCE_UPDATE,
      d: {
        since: 0,
        activities,
        status: CONFIG.discordStatus,
        afk: false,
      },
    });
  }

  pushPresence(activities) {
    if (!this.ready) return;
    const now = Date.now();
    while (
      this.presenceTimestamps.length &&
      now - this.presenceTimestamps[0] > PRESENCE_WINDOW_MS
    ) {
      this.presenceTimestamps.shift();
    }

    if (this.presenceTimestamps.length < MAX_UPDATES_PER_WINDOW) {
      if (this.pendingPresenceTimer) {
        clearTimeout(this.pendingPresenceTimer);
        this.pendingPresenceTimer = null;
        this.pendingActivities = null;
      }
      this.presenceTimestamps.push(now);
      this.sendPresenceImmediate(activities);
      return;
    }

    this.pendingActivities = activities;
    if (!this.pendingPresenceTimer) {
      const waitMs = Math.max(
        250,
        PRESENCE_WINDOW_MS + 100 - (now - this.presenceTimestamps[0]),
      );
      this.pendingPresenceTimer = setTimeout(() => {
        this.pendingPresenceTimer = null;
        const latest = this.pendingActivities;
        this.pendingActivities = null;
        if (latest !== null) this.pushPresence(latest);
      }, waitMs);
    }
  }

  async handleFrame(text) {
    const frame = JSON.parse(text);
    if (typeof frame.s === 'number' && frame.s > 0) this.seq = frame.s;

    switch (frame.op) {
      case OP.HELLO: {
        this.startHeartbeat(frame.d?.heartbeat_interval || 41_250);
        if (this.sessionId && this.seq > 0) {
          log('gateway', 'Sending RESUME');
          this.sendResume();
        } else {
          log('gateway', 'Sending IDENTIFY');
          this.sendIdentify();
        }
        break;
      }
      case OP.HEARTBEAT_ACK:
        this.lastAckAt = Date.now();
        break;
      case OP.HEARTBEAT:
        this.sendHeartbeat();
        break;
      case OP.RECONNECT:
        warn('gateway', 'Server requested RECONNECT');
        this.ws?.close(4000, 'reconnect requested');
        break;
      case OP.INVALID_SESSION:
        warn('gateway', `INVALID_SESSION (resumable=${Boolean(frame.d)})`);
        if (!frame.d) {
          this.sessionId = null;
          this.seq = 0;
        }
        setTimeout(() => {
          if (this.sessionId) this.sendResume();
          else this.sendIdentify();
        }, 1000 + Math.random() * 2000);
        break;
      case OP.DISPATCH:
        if (frame.t === 'READY') {
          this.sessionId = frame.d?.session_id || null;
          if (frame.d?.resume_gateway_url) {
            this.gatewayUrl = `${frame.d.resume_gateway_url.replace(/\/+$/, '')}/?v=10&encoding=json`;
          }
          this.reconnectAttempts = 0;
          this.ready = true;
          const user = frame.d?.user;
          log('gateway', `READY as ${user?.username || 'unknown'} (${user?.id || '?'})`);
          await this.onReady();
        } else if (frame.t === 'RESUMED') {
          this.reconnectAttempts = 0;
          this.ready = true;
          log('gateway', 'RESUMED');
          await this.onReady();
        }
        break;
      default:
        break;
    }
  }

  async handleClose(code, reason) {
    this.stopHeartbeat();
    this.ready = false;
    this.ws = null;
    if (this.closedByUser) return;

    warn('gateway', `Closed (code=${code}, reason="${reason}")`);

    if (code === 4014) {
      errorLog('gateway', 'Fatal close code 4014 (disallowed intent/scope). Stopping.');
      process.exit(1);
    }

    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      errorLog('gateway', 'Max reconnect attempts reached. Exiting.');
      process.exit(1);
    }
    this.reconnectAttempts++;

    const shouldResume = RESUMABLE_CLOSE_CODES.has(code) && this.sessionId;
    if (!shouldResume) {
      this.sessionId = null;
      this.seq = 0;
      this.gatewayUrl = DISCORD_CONSTANTS.gatewayUrl;
    }

    const forceRefresh = code === 4004;
    await sleep(RECONNECT_DELAY_MS * this.reconnectAttempts);
    try {
      await this.connect(forceRefresh);
    } catch (err) {
      errorLog('gateway', `Reconnect failed: ${err.message}`);
      await this.handleClose(code, err.message);
    }
  }

  close() {
    this.closedByUser = true;
    this.stopHeartbeat();
    if (this.pendingPresenceTimer) {
      clearTimeout(this.pendingPresenceTimer);
      this.pendingPresenceTimer = null;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendPresenceImmediate([]);
      this.ws.close(1000, 'shutdown');
    }
  }
}
