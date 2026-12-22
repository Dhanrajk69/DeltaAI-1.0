import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import { getHighPriorityMacroCatalysts, type MarketCatalystEvent } from './marketEvents';
import { sendPushAlert } from './pushNotificationService';
import { DEFAULT_USD_INR_RATE } from '../utils/frictionUtils';

export const NOTIFICATION_USD_TO_INR = DEFAULT_USD_INR_RATE;
export const MAX_PERSISTED_NOTIFICATIONS = 100;

export type NotificationCategory = 'EXECUTIONS' | 'LADDER' | 'MACRO';
export type NotificationSeverity = 'NORMAL' | 'WARNING' | 'CRITICAL';

export interface ServerNotificationItem {
  id: string;
  title: string;
  message: string;
  type: 'SIGNAL' | 'TRADE' | 'RISK' | 'SYSTEM';
  category: NotificationCategory;
  severity: NotificationSeverity;
  timestamp: number;
  read: boolean;
  symbol?: string;
  strategy?: string;
  rung?: string;
  pnlUsd?: number;
  pnlInr?: number;
  macroBadge?: string;
  fingerprint?: string;
}

export interface UpcomingHighImpactEvent {
  id: string;
  shortLabel: string;
  title: string;
  timestampMs: number;
  minutesUntil: number;
  status: 'LIVE' | 'IMMINENT' | 'UPCOMING';
  badgeText: string;
  source: string;
}

export interface PushNotificationInput {
  title: string;
  message: string;
  type?: 'SIGNAL' | 'TRADE' | 'RISK' | 'SYSTEM';
  category: NotificationCategory;
  severity?: NotificationSeverity;
  symbol?: string;
  strategy?: string;
  rung?: string;
  pnlUsd?: number;
  pnlInr?: number;
  macroBadge?: string;
  fingerprint?: string;
  cooldownMs?: number;
  permanentDedup?: boolean;
}

interface PersistedNotificationStore {
  notifications: ServerNotificationItem[];
  firedFingerprints: Record<string, number>;
  updatedAt: number;
}

export interface NotificationHubDeps {
  deltaFetch?: (url: string, init?: any) => Promise<any>;
}

export interface NotificationHubHandle {
  pushNotification: (input: PushNotificationInput) => ServerNotificationItem | null;
  getNotifications: () => ServerNotificationItem[];
  getUpcomingHighImpactEvent: () => UpcomingHighImpactEvent | null;
  markAllRead: () => void;
  markRead: (id: string) => void;
  clearAll: () => void;
}

const TRACKED_FUNDING_SYMBOLS = [
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'AVAXUSD',
  'DOGEUSD',
];

const DELTA_PUBLIC_BASE = 'https://api.india.delta.exchange';
const BTC_VOL_SPIKE_THRESHOLD_PCT = 2.5;
const EXTREME_FUNDING_THRESHOLD_PCT = 0.08; // 0.08% (0.0008 decimal)

export function formatUsdInr(usd: number): string {
  const safeUsd = Number.isFinite(usd) ? usd : 0;
  const inr = Math.round(safeUsd * NOTIFICATION_USD_TO_INR);
  const sign = safeUsd >= 0 ? '+' : '-';
  const absUsd = Math.abs(safeUsd).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const absInr = Math.abs(inr).toLocaleString('en-IN');
  return `${sign}$${absUsd} (${sign}₹${absInr})`;
}

function getMacroShortLabel(ev: MarketCatalystEvent): string {
  const titleUpper = ev.title.toUpperCase();
  if (titleUpper.includes('MINUTES') || titleUpper.includes('POWELL SPEECH')) return 'FOMC MINUTES';
  if (titleUpper.includes('FOMC') || titleUpper.includes('FED RATE')) return 'FOMC';
  if (titleUpper.includes('CPI')) return 'US CPI';
  if (titleUpper.includes('NON-FARM') || titleUpper.includes('NFP')) return 'US NFP';
  if (titleUpper.includes('SEC') || titleUpper.includes('ETF')) return 'SEC / SPOT ETF';
  return 'MACRO EVENT';
}

function formatCountdownShort(minutesUntil: number): string {
  if (minutesUntil <= 0) return 'LIVE NOW';
  if (minutesUntil < 60) return `IN ${minutesUntil}M`;
  const hours = Math.floor(minutesUntil / 60);
  const remMins = minutesUntil % 60;
  return remMins > 0 ? `IN ${hours}H ${remMins}M` : `IN ${hours}H`;
}

function buildUpcomingHighImpactEvent(nowMs: number): UpcomingHighImpactEvent | null {
  const catalysts = getHighPriorityMacroCatalysts(nowMs);
  const horizonMs = 24 * 60 * 60 * 1000;
  const liveTailMs = 15 * 60 * 1000;

  let nearest: MarketCatalystEvent | null = null;
  let nearestDiff = Infinity;

  for (const ev of catalysts) {
    const diffMs = ev.timestampMs - nowMs;
    if (diffMs >= -liveTailMs && diffMs <= horizonMs && Math.abs(diffMs) < Math.abs(nearestDiff)) {
      nearest = ev;
      nearestDiff = diffMs;
    }
  }

  if (!nearest) return null;

  const minutesUntil = Math.round(nearestDiff / 60000);
  const shortLabel = getMacroShortLabel(nearest);
  const status: 'LIVE' | 'IMMINENT' | 'UPCOMING' =
    minutesUntil <= 1 && minutesUntil >= -15
      ? 'LIVE'
      : minutesUntil <= 60
      ? 'IMMINENT'
      : 'UPCOMING';

  const badgeText =
    status === 'LIVE'
      ? `HIGH-IMPACT: ${shortLabel} LIVE RELEASE`
      : `HIGH-IMPACT: ${shortLabel} ${formatCountdownShort(minutesUntil)}`;

  return {
    id: nearest.id,
    shortLabel,
    title: nearest.title,
    timestampMs: nearest.timestampMs,
    minutesUntil,
    status,
    badgeText,
    source: nearest.source,
  };
}

let activeHubHandle: NotificationHubHandle | null = null;

export function getNotificationHub(): NotificationHubHandle | null {
  return activeHubHandle;
}

export function initNotificationHub(
  app: Express,
  dataDir: string,
  deps: NotificationHubDeps = {}
): NotificationHubHandle {
  const storePath = path.join(dataDir, 'notifications.json');
  const sseClients = new Set<Response>();

  let store: PersistedNotificationStore = {
    notifications: [],
    firedFingerprints: {},
    updatedAt: Date.now(),
  };

  let currentUpcomingMacro: UpcomingHighImpactEvent | null = buildUpcomingHighImpactEvent(Date.now());

  const ensureDir = () => {
    try {
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
    } catch {}
  };

  const loadStore = () => {
    try {
      if (!fs.existsSync(storePath)) return;
      const raw = fs.readFileSync(storePath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.notifications)) {
        store = {
          notifications: parsed.notifications.slice(0, MAX_PERSISTED_NOTIFICATIONS),
          firedFingerprints:
            parsed.firedFingerprints && typeof parsed.firedFingerprints === 'object'
              ? parsed.firedFingerprints
              : {},
          updatedAt: Number(parsed.updatedAt) || Date.now(),
        };
      }
    } catch (err: any) {
      console.warn('[NotificationHub] Failed to read notifications.json, starting fresh:', err?.message || err);
    }
  };

  const persistStoreAtomic = () => {
    try {
      ensureDir();
      const now = Date.now();
      // Prune non-permanent fingerprints older than 7 days to keep file compact
      const cutoff = now - 7 * 24 * 60 * 60 * 1000;
      const prunedFingerprints: Record<string, number> = {};
      for (const [k, ts] of Object.entries(store.firedFingerprints)) {
        if (ts >= cutoff) {
          prunedFingerprints[k] = ts;
        }
      }
      store.firedFingerprints = prunedFingerprints;
      store.updatedAt = now;
      store.notifications = store.notifications.slice(0, MAX_PERSISTED_NOTIFICATIONS);

      const tmpPath = `${storePath}.tmp-${process.pid}-${now}`;
      fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf-8');
      fs.renameSync(tmpPath, storePath);
    } catch (err: any) {
      console.warn('[NotificationHub] Failed to persist notifications.json:', err?.message || err);
    }
  };

  const getUnreadCount = () => store.notifications.filter((n) => !n.read).length;

  const broadcastSse = (eventName: string, payload: unknown) => {
    const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(serialized);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const pushNotification = (input: PushNotificationInput): ServerNotificationItem | null => {
    const title = String(input.title || '').trim();
    const message = String(input.message || '').trim();
    if (!title || !message) return null;

    const now = Date.now();
    const fp = input.fingerprint?.trim();
    if (fp) {
      const lastTs = store.firedFingerprints[fp];
      const cooldownMs = input.permanentDedup ? Number.MAX_SAFE_INTEGER : (input.cooldownMs ?? 60_000);
      if (lastTs && now - lastTs < cooldownMs) {
        return null;
      }
      store.firedFingerprints[fp] = now;
    }

    const pnlUsd =
      typeof input.pnlUsd === 'number' && Number.isFinite(input.pnlUsd)
        ? +input.pnlUsd.toFixed(2)
        : undefined;
    const pnlInr =
      typeof input.pnlInr === 'number' && Number.isFinite(input.pnlInr)
        ? Math.round(input.pnlInr)
        : pnlUsd !== undefined
        ? Math.round(pnlUsd * NOTIFICATION_USD_TO_INR)
        : undefined;

    const item: ServerNotificationItem = {
      id: `srv-ntf-${now}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      message,
      type:
        input.type ||
        (input.category === 'MACRO' ? 'RISK' : 'TRADE'),
      category: input.category,
      severity:
        input.severity ||
        (input.category === 'MACRO' ? 'WARNING' : 'NORMAL'),
      timestamp: now,
      read: false,
      symbol: input.symbol ? String(input.symbol).toUpperCase() : undefined,
      strategy: input.strategy,
      rung: input.rung,
      pnlUsd,
      pnlInr,
      macroBadge: input.macroBadge,
      fingerprint: fp,
    };

    store.notifications = [item, ...store.notifications].slice(0, MAX_PERSISTED_NOTIFICATIONS);
    persistStoreAtomic();

    broadcastSse('notification', {
      type: 'NEW_NOTIFICATION',
      notification: item,
      unreadCount: getUnreadCount(),
      upcomingHighImpactEvent: currentUpcomingMacro,
    });

    void sendPushAlert({
      title: item.title,
      body: item.message,
      tag: item.symbol || 'deltaai-alert',
      url: '/?tab=dashboard',
    }).catch(() => {});

    return item;
  };

  const markAllRead = () => {
    let changed = false;
    store.notifications = store.notifications.map((n) => {
      if (!n.read) changed = true;
      return { ...n, read: true };
    });
    if (changed) {
      persistStoreAtomic();
      broadcastSse('sync', {
        type: 'SYNC_STATE',
        notifications: store.notifications,
        unreadCount: 0,
        upcomingHighImpactEvent: currentUpcomingMacro,
      });
    }
  };

  const markRead = (id: string) => {
    let changed = false;
    store.notifications = store.notifications.map((n) => {
      if (n.id === id && !n.read) {
        changed = true;
        return { ...n, read: true };
      }
      return n;
    });
    if (changed) {
      persistStoreAtomic();
      broadcastSse('sync', {
        type: 'SYNC_STATE',
        notifications: store.notifications,
        unreadCount: getUnreadCount(),
        upcomingHighImpactEvent: currentUpcomingMacro,
      });
    }
  };

  const clearAll = () => {
    store.notifications = [];
    persistStoreAtomic();
    broadcastSse('sync', {
      type: 'SYNC_STATE',
      notifications: [],
      unreadCount: 0,
      upcomingHighImpactEvent: currentUpcomingMacro,
    });
  };

  loadStore();

  // ═══════════════════════════════════════════════════════════════════════
  // HIGH-PRIORITY MACRO & CRYPTO MARKET SHOCK WATCHER (60s CADENCE)
  // Strictly HIGH PRIORITY ONLY: FOMC, FOMC Minutes/Powell, CPI, NFP, SEC/Spot ETF
  // + BTC >= 2.5% 15m Volatility Spike + Extreme Funding (|funding| >= 0.08%)
  // ═══════════════════════════════════════════════════════════════════════
  const fetcher = deps.deltaFetch || (globalThis.fetch ? globalThis.fetch.bind(globalThis) : null);

  const checkHighPriorityMacroEvents = () => {
    const nowMs = Date.now();
    const highPriorityEvents = getHighPriorityMacroCatalysts(nowMs);
    const nextUpcoming = buildUpcomingHighImpactEvent(nowMs);

    const prevKey = currentUpcomingMacro
      ? `${currentUpcomingMacro.id}:${currentUpcomingMacro.minutesUntil}:${currentUpcomingMacro.status}`
      : 'NONE';
    const nextKey = nextUpcoming
      ? `${nextUpcoming.id}:${nextUpcoming.minutesUntil}:${nextUpcoming.status}`
      : 'NONE';

    currentUpcomingMacro = nextUpcoming;

    if (prevKey !== nextKey) {
      broadcastSse('macro', {
        type: 'UPCOMING_MACRO',
        upcomingHighImpactEvent: currentUpcomingMacro,
      });
    }

    for (const ev of highPriorityEvents) {
      const diffMinutes = (ev.timestampMs - nowMs) / 60000;
      const shortLabel = getMacroShortLabel(ev);

      // T-60 min warning window (55m to 65m prior)
      if (diffMinutes <= 65 && diffMinutes >= 55) {
        pushNotification({
          title: `HIGH-IMPACT EVENT: ${shortLabel} IN 60M`,
          message: `${ev.title} releases in approximately 60 minutes. Expect widening spreads and elevated volatility across BTC and perpetual pairs.`,
          type: 'RISK',
          category: 'MACRO',
          severity: 'WARNING',
          symbol: 'BTCUSD',
          macroBadge: `HIGH-IMPACT EVENT: ${shortLabel} IN 60M — ELEVATED VOLATILITY`,
          fingerprint: `MACRO_WARN:${ev.id}:T60`,
          permanentDedup: true,
        });
      }

      // T-15 min warning window (10m to 20m prior)
      if (diffMinutes <= 20 && diffMinutes >= 10) {
        pushNotification({
          title: `HIGH-IMPACT EVENT: ${shortLabel} IN 15M`,
          message: `${ev.title} releases in 15 minutes. High liquidation sweep risk — tighten stops and manage open leverage carefully.`,
          type: 'RISK',
          category: 'MACRO',
          severity: 'CRITICAL',
          symbol: 'BTCUSD',
          macroBadge: `HIGH-IMPACT EVENT: ${shortLabel} IN 15M — ELEVATED VOLATILITY`,
          fingerprint: `MACRO_WARN:${ev.id}:T15`,
          permanentDedup: true,
        });
      }

      // LIVE RELEASE window (-2m to +5m around exact scheduled timestamp)
      if (diffMinutes <= 2 && diffMinutes >= -5) {
        pushNotification({
          title: `HIGH-IMPACT EVENT LIVE: ${shortLabel} RELEASE`,
          message: `${ev.title} is LIVE NOW. Extreme two-way volatility expected across BTCUSD, ETHUSD, and altcoin perpetuals.`,
          type: 'RISK',
          category: 'MACRO',
          severity: 'CRITICAL',
          symbol: 'BTCUSD',
          macroBadge: `HIGH-IMPACT EVENT: ${shortLabel} LIVE RELEASE — EXTREME VOLATILITY`,
          fingerprint: `MACRO_WARN:${ev.id}:LIVE`,
          permanentDedup: true,
        });
      }
    }
  };

  let shockWatcherBusy = false;
  const checkCryptoMarketShocks = async () => {
    if (!fetcher || shockWatcherBusy) return;
    shockWatcherBusy = true;
    try {
      const nowSec = Math.floor(Date.now() / 1000);
      const startSec = nowSec - 45 * 60; // last 45m -> 2-3 15m candles

      // 1. BTC 15m Volatility Spike (>= 2.5% move/range)
      try {
        const candleUrl = `${DELTA_PUBLIC_BASE}/v2/history/candles?resolution=15m&symbol=BTCUSD&start=${startSec}&end=${nowSec}`;
        const candleRes = await fetcher(candleUrl, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
        if (candleRes?.ok) {
          const candleJson = await candleRes.json().catch(() => null);
          const rows = Array.isArray(candleJson?.result) ? candleJson.result : [];
          const latest = rows[0];
          if (latest) {
            const open = Number(latest.open || 0);
            const high = Number(latest.high || 0);
            const low = Number(latest.low || 0);
            const close = Number(latest.close || 0);
            const candleTime = Number(latest.time || 0);
            if (open > 0 && close > 0) {
              const bodyPct = Math.abs((close - open) / open) * 100;
              const rangePct = high > low ? ((high - low) / open) * 100 : bodyPct;
              const spikePct = Math.max(bodyPct, rangePct);
              if (spikePct >= BTC_VOL_SPIKE_THRESHOLD_PCT) {
                const direction = close >= open ? 'SURGE' : 'DROP';
                pushNotification({
                  title: `CRYPTO SHOCK: BTC 15M ${direction} (${spikePct.toFixed(2)}%)`,
                  message: `BTCUSD recorded a ${spikePct.toFixed(2)}% 15-minute volatility spike ($${low.toLocaleString('en-US', { maximumFractionDigits: 1 })} – $${high.toLocaleString('en-US', { maximumFractionDigits: 1 })}). Elevated liquidation risk across all pairs.`,
                  type: 'RISK',
                  category: 'MACRO',
                  severity: 'CRITICAL',
                  symbol: 'BTCUSD',
                  macroBadge: `CRYPTO SHOCK: BTC 15M VOLATILITY ${spikePct.toFixed(2)}%`,
                  fingerprint: `SHOCK_BTC_15M:${candleTime || Math.floor(Date.now() / (15 * 60 * 1000))}`,
                  cooldownMs: 30 * 60 * 1000,
                });
              }
            }
          }
        }
      } catch {
        // Non-fatal network timeout on public candle check
      }

      // 2. Extreme Funding-Rate Anomaly (|funding_rate| >= 0.08%)
      try {
        const tickerRes = await fetcher(`${DELTA_PUBLIC_BASE}/v2/tickers`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
        if (tickerRes?.ok) {
          const tickerJson = await tickerRes.json().catch(() => null);
          const tickers = Array.isArray(tickerJson?.result) ? tickerJson.result : [];
          for (const t of tickers) {
            const sym = String(t?.symbol || '').toUpperCase();
            if (!TRACKED_FUNDING_SYMBOLS.includes(sym)) continue;
            const rawRate = Number(t?.funding_rate);
            if (!Number.isFinite(rawRate) || rawRate === 0) continue;

            // Delta Exchange India returns funding_rate in percentage points (e.g. 0.01 = 0.01%).
            // Guard against decimal representation if value is tiny (< 0.005 when expected > 0.08%):
            // 0.08% as percent is 0.08; as decimal is 0.0008. Standard Delta /v2/tickers uses percent (0.01 = 0.01%).
            const fundingPct = Math.abs(rawRate);
            if (fundingPct >= EXTREME_FUNDING_THRESHOLD_PCT && fundingPct < 5) {
              const bias = rawRate > 0 ? 'OVERLEVERAGED LONGS' : 'OVERLEVERAGED SHORTS';
              const signedStr = `${rawRate > 0 ? '+' : ''}${rawRate.toFixed(4)}%`;
              pushNotification({
                title: `FUNDING ANOMALY: ${sym} ${signedStr}`,
                message: `${sym} perpetual funding rate reached ${signedStr} (${bias}). High squeeze and mean-reversion volatility risk.`,
                type: 'RISK',
                category: 'MACRO',
                severity: 'WARNING',
                symbol: sym,
                macroBadge: `EXTREME FUNDING ANOMALY: ${sym} ${signedStr}`,
                fingerprint: `SHOCK_FUNDING:${sym}`,
                cooldownMs: 60 * 60 * 1000,
              });
            }
          }
        }
      } catch {
        // Non-fatal network timeout on public ticker check
      }
    } finally {
      shockWatcherBusy = false;
    }
  };

  // Run macro & shock watcher immediately on boot and every 60s
  setTimeout(() => {
    checkHighPriorityMacroEvents();
    void checkCryptoMarketShocks();
  }, 4000);

  setInterval(() => {
    checkHighPriorityMacroEvents();
    void checkCryptoMarketShocks();
  }, 60_000);

  // ═══════════════════════════════════════════════════════════════════════
  // HTTP & SSE ENDPOINTS
  // ═══════════════════════════════════════════════════════════════════════
  app.get('/api/notifications', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    currentUpcomingMacro = buildUpcomingHighImpactEvent(Date.now());
    return res.json({
      success: true,
      notifications: store.notifications,
      unreadCount: getUnreadCount(),
      upcomingHighImpactEvent: currentUpcomingMacro,
      serverTimeMs: Date.now(),
    });
  });

  app.get('/api/notifications/stream', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    sseClients.add(res);
    currentUpcomingMacro = buildUpcomingHighImpactEvent(Date.now());

    // Initial snapshot on connect
    res.write(
      `event: snapshot\ndata: ${JSON.stringify({
        type: 'SNAPSHOT',
        notifications: store.notifications,
        unreadCount: getUnreadCount(),
        upcomingHighImpactEvent: currentUpcomingMacro,
        serverTimeMs: Date.now(),
      })}\n\n`
    );

    const heartbeat = setInterval(() => {
      try {
        res.write(`: ping ${Date.now()}\n\n`);
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  app.post('/api/notifications/mark-read', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    if (id) {
      markRead(id);
    } else {
      markAllRead();
    }
    return res.json({
      success: true,
      unreadCount: getUnreadCount(),
    });
  });

  app.post('/api/notifications/clear', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    clearAll();
    return res.json({
      success: true,
      unreadCount: 0,
    });
  });

  app.post('/api/notifications/push', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const body = req.body || {};
    const categoryRaw = String(body.category || 'EXECUTIONS').toUpperCase();
    const category: NotificationCategory =
      categoryRaw === 'LADDER' || categoryRaw === 'MACRO' ? categoryRaw : 'EXECUTIONS';

    const created = pushNotification({
      title: String(body.title || ''),
      message: String(body.message || ''),
      type: body.type,
      category,
      severity: body.severity,
      symbol: body.symbol,
      strategy: body.strategy,
      rung: body.rung,
      pnlUsd: typeof body.pnlUsd === 'number' ? body.pnlUsd : undefined,
      pnlInr: typeof body.pnlInr === 'number' ? body.pnlInr : undefined,
      macroBadge: body.macroBadge,
      fingerprint: body.fingerprint,
      cooldownMs: typeof body.cooldownMs === 'number' ? body.cooldownMs : 30_000,
    });

    return res.json({
      success: true,
      deduplicated: !created,
      notification: created,
      unreadCount: getUnreadCount(),
    });
  });

  const handle: NotificationHubHandle = {
    pushNotification,
    getNotifications: () => store.notifications,
    getUpcomingHighImpactEvent: () => currentUpcomingMacro,
    markAllRead,
    markRead,
    clearAll,
  };

  activeHubHandle = handle;
  console.log(`[NotificationHub] Initialized persistent feed (${store.notifications.length} stored at ${storePath}) + High-Priority Macro Watcher`);
  return handle;
}
