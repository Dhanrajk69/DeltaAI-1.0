/**
 * DELTAAI — MARKET DATA RELIABILITY ENGINE
 * Continuous evaluation of price freshness, candle completeness, timestamp consistency,
 * spread bounds, WebSocket telemetry, and price jump anomalies.
 *
 * Exposes authoritative health states:
 * HEALTHY | DEGRADED | STALE | DISCONNECTED | RECOVERING
 */

import { WsConnectionStatus } from '../hooks/useDeltaWebSocket';

export type MarketDataHealthState =
  | 'HEALTHY'
  | 'DEGRADED'
  | 'STALE'
  | 'DISCONNECTED'
  | 'RECOVERING';

export interface MarketDataReliabilityInput {
  wsStatus: WsConnectionStatus;
  lastTickTimestamp: number;
  lastCandleTimestamp?: number;
  latencyMs: number;
  restLatencyMs?: number;
  consecutiveRestFailures?: number;
  packetGapMs: number;
  markPrice?: number;
  bidPrice?: number;
  askPrice?: number;
  candlesCount?: number;
  hasPriceJumpAnomaly?: boolean;
  maxSpreadCapPct?: number;
  nowMs?: number;
}

export interface MarketDataReliabilityReport {
  status: MarketDataHealthState;
  statusLabel: string;
  badgeClass: string;
  pillBorderClass: string;
  tickAgeMs: number;
  tickAgeFormatted: string;
  latencyMs: number;
  restLatencyMs: number;
  consecutiveRestFailures: number;
  packetGapMs: number;
  spreadPct: number;
  isSpreadElevated: boolean;
  isPriceJumpAnomalous: boolean;
  allowNewEntries: boolean;
  restrictionReason: string | null;
  candleCount: number;
  summary: string;
  evaluatedAtMs: number;
}

export const DATA_HEALTH_THRESHOLDS = {
  STALE_TICK_THRESHOLD_MS: 15_000, // >= 15s tick silence is hard STALE
  DEGRADED_TICK_THRESHOLD_MS: 15_000, // Aligned to 15s so < 15s streaming WS remains HEALTHY
  HIGH_LATENCY_THRESHOLD_MS: 650, // Informational latency reference only (never flips status to DEGRADED)
  CRITICAL_LATENCY_THRESHOLD_MS: 15_000, // >= 15s silence is STALE
  HIGH_PACKET_GAP_MS: 15_000, // Aligned to 15s so brief polling/frame gaps do not degrade live WS health
  MAX_CONSECUTIVE_REST_FAILURES: 3, // 3 consecutive REST API failures/timeouts triggers DEGRADED and pauses entries
  MAX_DEFAULT_SPREAD_PCT: 0.04, // 0.04% maximum institutional spread cap
  PRICE_JUMP_ANOMALY_PCT: 0.035, // 3.5% tick-to-tick instant anomaly without volume
} as const;

export function evaluateMarketDataReliability(
  input: MarketDataReliabilityInput
): MarketDataReliabilityReport {
  const nowMs = input.nowMs || Date.now();
  const tickAgeMs = Math.max(0, nowMs - (input.lastTickTimestamp || nowMs));
  const latencyMs = Math.max(0, input.latencyMs || 0);
  const restLatencyMs = Math.max(0, input.restLatencyMs ?? 0);
  const consecutiveRestFailures = Math.max(0, Math.floor(input.consecutiveRestFailures ?? 0));
  const packetGapMs = Math.max(0, input.packetGapMs || 0);
  const candleCount = input.candlesCount || 0;

  // Spread evaluation
  const mark = Number(input.markPrice || 0);
  const bid = Number(input.bidPrice || 0);
  const ask = Number(input.askPrice || 0);
  let spreadPct = 0;
  if (bid > 0 && ask >= bid && mark > 0) {
    spreadPct = +((ask - bid) / mark).toFixed(6);
  }
  const maxSpreadCap = input.maxSpreadCapPct || DATA_HEALTH_THRESHOLDS.MAX_DEFAULT_SPREAD_PCT;
  const isSpreadElevated = spreadPct > maxSpreadCap;
  const isPriceJumpAnomalous = Boolean(input.hasPriceJumpAnomaly);

  // Format tick age human-readable
  const tickAgeSec = Math.floor(tickAgeMs / 1000);
  const tickAgeFormatted =
    tickAgeSec < 60
      ? `${tickAgeSec}s ago`
      : `${Math.floor(tickAgeSec / 60)}m ${tickAgeSec % 60}s ago`;

  // 1. Connection-level DISCONNECTED or RECOVERING
  if (input.wsStatus === 'DISCONNECTED') {
    return {
      status: 'DISCONNECTED',
      statusLabel: 'FEED DISCONNECTED',
      badgeClass: 'bg-[#450A0A] text-[#F87171] border border-[#F87171]/40',
      pillBorderClass: 'border-[#F87171]/50 text-[#F87171]',
      tickAgeMs,
      tickAgeFormatted,
      latencyMs,
      restLatencyMs,
      consecutiveRestFailures,
      packetGapMs,
      spreadPct,
      isSpreadElevated,
      isPriceJumpAnomalous,
      allowNewEntries: false,
      restrictionReason: 'Market data WebSocket is disconnected. New automated entries suspended.',
      candleCount,
      summary: 'WebSocket disconnected — awaiting network reconnection.',
      evaluatedAtMs: nowMs,
    };
  }

  if (input.wsStatus === 'CONNECTING' || input.wsStatus === 'RECONNECTING') {
    return {
      status: 'RECOVERING',
      statusLabel: 'FEED RECOVERING',
      badgeClass: 'bg-[#082F49] text-[#38BDF8] border border-[#38BDF8]/40 animate-pulse',
      pillBorderClass: 'border-[#38BDF8]/50 text-[#38BDF8]',
      tickAgeMs,
      tickAgeFormatted,
      latencyMs,
      restLatencyMs,
      consecutiveRestFailures,
      packetGapMs,
      spreadPct,
      isSpreadElevated,
      isPriceJumpAnomalous,
      allowNewEntries: false,
      restrictionReason: 'Market data feed is reconnecting and syncing state. New entries paused.',
      candleCount,
      summary: 'Reconnecting WebSocket and retrieving snapshot.',
      evaluatedAtMs: nowMs,
    };
  }

  // 2. Data-level STALE check (strictly WebSocket tick silence >= 15s — never brief REST spikes)
  if (tickAgeMs >= DATA_HEALTH_THRESHOLDS.STALE_TICK_THRESHOLD_MS) {
    const reason = `Last WebSocket tick was ${tickAgeFormatted} (≥ 15s threshold). Feed is stale.`;
    return {
      status: 'STALE',
      statusLabel: 'DATA STALE',
      badgeClass: 'bg-[#431407] text-[#FB923C] border border-[#FB923C]/40',
      pillBorderClass: 'border-[#FB923C]/50 text-[#FB923C]',
      tickAgeMs,
      tickAgeFormatted,
      latencyMs,
      restLatencyMs,
      consecutiveRestFailures,
      packetGapMs,
      spreadPct,
      isSpreadElevated,
      isPriceJumpAnomalous,
      allowNewEntries: false,
      restrictionReason: `Safe Trading Guard: ${reason} New automated entries paused.`,
      candleCount,
      summary: reason,
      evaluatedAtMs: nowMs,
    };
  }

  // 3. Consecutive REST API failures (>= 3) OR true market anomalies (spread / price jump)
  // NOTE: Slow 1-3s REST polling spikes are informational only and do NOT trigger DEGRADED.
  const isRestFailureThresholdBreached =
    consecutiveRestFailures >= DATA_HEALTH_THRESHOLDS.MAX_CONSECUTIVE_REST_FAILURES;

  if (isRestFailureThresholdBreached || isSpreadElevated || isPriceJumpAnomalous) {
    const reasons: string[] = [];
    if (isRestFailureThresholdBreached) {
      reasons.push(`${consecutiveRestFailures} consecutive REST API failures`);
    }
    if (isSpreadElevated) {
      reasons.push(`Spread ${(spreadPct * 100).toFixed(3)}% > ${(maxSpreadCap * 100).toFixed(2)}%`);
    }
    if (isPriceJumpAnomalous) {
      reasons.push('Price jump anomaly detected');
    }

    const restrictionReason = isRestFailureThresholdBreached
      ? `Safe Trading Guard: ${consecutiveRestFailures} consecutive REST API calls failed or timed out. New automated entries held back.`
      : `Feed degraded (${reasons.join(', ')}). High slippage risk.`;

    return {
      status: 'DEGRADED',
      statusLabel: 'FEED DEGRADED',
      badgeClass: 'bg-[#2E1A05] text-[#FBBF24] border border-[#FBBF24]/40',
      pillBorderClass: 'border-[#FBBF24]/50 text-[#FBBF24]',
      tickAgeMs,
      tickAgeFormatted,
      latencyMs,
      restLatencyMs,
      consecutiveRestFailures,
      packetGapMs,
      spreadPct,
      isSpreadElevated,
      isPriceJumpAnomalous,
      allowNewEntries: false,
      restrictionReason,
      candleCount,
      summary: `Feed degraded: ${reasons.join(', ')}`,
      evaluatedAtMs: nowMs,
    };
  }

  // 4. HEALTHY state (WS CONNECTED, tickAge < 15s, consecutive REST failures < 3)
  // Raw REST latency is displayed as informational telemetry only.
  const restInfo = restLatencyMs > 0 ? ` · REST ${restLatencyMs}ms (info)` : '';
  return {
    status: 'HEALTHY',
    statusLabel: 'FEED HEALTHY',
    badgeClass: 'bg-[#062419] text-[#34D399] border border-[#34D399]/40',
    pillBorderClass: 'border-[#34D399]/40 text-[#34D399]',
    tickAgeMs,
    tickAgeFormatted,
    latencyMs,
    restLatencyMs,
    consecutiveRestFailures,
    packetGapMs,
    spreadPct,
    isSpreadElevated: false,
    isPriceJumpAnomalous: false,
    allowNewEntries: true,
    restrictionReason: null,
    candleCount,
    summary: `WebSocket feed healthy · tick age ${tickAgeFormatted}${restInfo}`,
    evaluatedAtMs: nowMs,
  };
}

// ============================================================================
// Development 1 — Per-Pair Real-Time Market Data Health Monitor
// Independent pair-level validation for WS, timestamps, missing/duplicate/
// out-of-order candles, candle closure, indicator readiness & 1H/5M sync.
// ============================================================================

export interface PairCandleSample {
  openTimeMs: number;
  closeTimeMs?: number;
  closed?: boolean;
}

export interface PairMarketDataHealthInput {
  symbol: string;
  wsStatus: WsConnectionStatus;
  lastMarketDataTimestampMs: number;
  maxStaleAgeMs?: number;
  candles5m?: ReadonlyArray<PairCandleSample>;
  candles1h?: ReadonlyArray<PairCandleSample>;
  expected5mIntervalMs?: number;
  expected1hIntervalMs?: number;
  requireConfirmedClosedCandle?: boolean;
  latestCandleClosed?: boolean;
  indicatorsReady?: boolean;
  maxFeedSkewMs?: number;
  wasRecovering?: boolean;
  lastProcessedCandleTsMs?: number;
  nowMs?: number;
}

export interface PairFeedIssue {
  code:
    | 'WS_DISCONNECTED'
    | 'WS_RECOVERING'
    | 'STALE_TIMESTAMP'
    | 'MISSING_CANDLES'
    | 'DUPLICATE_CANDLES'
    | 'OUT_OF_ORDER_CANDLES'
    | 'CANDLE_NOT_CLOSED'
    | 'INDICATORS_NOT_READY'
    | 'FEED_OUT_OF_SYNC';
  severity: 'WARNING' | 'CRITICAL';
  timeframe?: '5m' | '1h' | 'SYNC';
  message: string;
}

export interface PairMarketDataHealthReport {
  symbol: string;
  state: MarketDataHealthState;
  allowNewEntries: boolean;
  restrictAffectedCalculations: boolean;
  preserveProtectiveManagement: true;
  recoveryComplete: boolean;
  suppressDuplicateRecoverySignal: boolean;
  dataAgeMs: number;
  missing5mCandles: number;
  missing1hCandles: number;
  duplicateCandles: number;
  outOfOrderCandles: number;
  feedSkewMs: number | null;
  indicatorsReady: boolean;
  candleClosedConfirmed: boolean;
  issues: PairFeedIssue[];
  summary: string;
  evaluatedAtMs: number;
}

function inspectCandleSeries(
  candles: ReadonlyArray<PairCandleSample> | undefined,
  expectedIntervalMs: number,
  timeframe: '5m' | '1h'
): {
  missing: number;
  duplicates: number;
  outOfOrder: number;
  latestTs: number | null;
  issues: PairFeedIssue[];
} {
  if (!candles || candles.length === 0) {
    return { missing: 0, duplicates: 0, outOfOrder: 0, latestTs: null, issues: [] };
  }
  let missing = 0;
  let duplicates = 0;
  let outOfOrder = 0;
  let latestTs = Number(candles[0]?.openTimeMs || 0);
  const seen = new Set<number>([latestTs]);

  for (let i = 1; i < candles.length; i += 1) {
    const prevTs = Number(candles[i - 1]?.openTimeMs || 0);
    const curTs = Number(candles[i]?.openTimeMs || 0);
    if (!Number.isFinite(curTs) || curTs <= 0) continue;
    if (seen.has(curTs)) {
      duplicates += 1;
    } else {
      seen.add(curTs);
    }
    if (curTs < prevTs) {
      outOfOrder += 1;
    } else if (expectedIntervalMs > 0 && curTs - prevTs > expectedIntervalMs * 1.5) {
      const gapCount = Math.floor((curTs - prevTs) / expectedIntervalMs) - 1;
      if (gapCount > 0) missing += gapCount;
    }
    if (curTs > latestTs) latestTs = curTs;
  }

  const issues: PairFeedIssue[] = [];
  if (missing > 0) {
    issues.push({
      code: 'MISSING_CANDLES',
      severity: missing >= 2 ? 'CRITICAL' : 'WARNING',
      timeframe,
      message: `${missing} missing ${timeframe} candle(s) detected`,
    });
  }
  if (duplicates > 0) {
    issues.push({
      code: 'DUPLICATE_CANDLES',
      severity: 'WARNING',
      timeframe,
      message: `${duplicates} duplicate ${timeframe} candle timestamp(s) detected`,
    });
  }
  if (outOfOrder > 0) {
    issues.push({
      code: 'OUT_OF_ORDER_CANDLES',
      severity: 'CRITICAL',
      timeframe,
      message: `${outOfOrder} out-of-order ${timeframe} candle update(s) detected`,
    });
  }

  return { missing, duplicates, outOfOrder, latestTs: latestTs > 0 ? latestTs : null, issues };
}

/**
 * Pair-independent Development 1 health monitor.
 * Guarantees protective order management is NEVER interrupted even on STALE/DISCONNECTED feeds.
 */
export function validatePairMarketDataHealth(
  input: PairMarketDataHealthInput
): PairMarketDataHealthReport {
  const nowMs = input.nowMs ?? Date.now();
  const symbol = String(input.symbol || 'BTCUSD')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/USDT$/, 'USD');
  const maxStaleAgeMs = input.maxStaleAgeMs ?? DATA_HEALTH_THRESHOLDS.STALE_TICK_THRESHOLD_MS;
  const maxFeedSkewMs = input.maxFeedSkewMs ?? 90 * 60 * 1000; // 90m default tolerance between 5m and 1h series
  const dataAgeMs =
    input.lastMarketDataTimestampMs > 0
      ? Math.max(0, nowMs - input.lastMarketDataTimestampMs)
      : Number.POSITIVE_INFINITY;

  const check5m = inspectCandleSeries(input.candles5m, input.expected5mIntervalMs ?? 5 * 60 * 1000, '5m');
  const check1h = inspectCandleSeries(input.candles1h, input.expected1hIntervalMs ?? 60 * 60 * 1000, '1h');
  const issues: PairFeedIssue[] = [...check5m.issues, ...check1h.issues];

  let feedSkewMs: number | null = null;
  if (check5m.latestTs !== null && check1h.latestTs !== null) {
    feedSkewMs = Math.abs(check5m.latestTs - check1h.latestTs);
    if (feedSkewMs > maxFeedSkewMs) {
      issues.push({
        code: 'FEED_OUT_OF_SYNC',
        severity: 'CRITICAL',
        timeframe: 'SYNC',
        message: `1H and 5M feeds skewed by ${Math.round(feedSkewMs / 60_000)}m`,
      });
    }
  }

  const indicatorsReady = input.indicatorsReady !== false;
  const candleClosedConfirmed =
    input.requireConfirmedClosedCandle === true ? input.latestCandleClosed === true : input.latestCandleClosed !== false;

  if (!indicatorsReady) {
    issues.push({
      code: 'INDICATORS_NOT_READY',
      severity: 'WARNING',
      message: 'Indicators not yet synchronized/ready after feed update',
    });
  }
  if (input.requireConfirmedClosedCandle === true && !candleClosedConfirmed) {
    issues.push({
      code: 'CANDLE_NOT_CLOSED',
      severity: 'WARNING',
      timeframe: '5m',
      message: 'Awaiting confirmed candle closure',
    });
  }

  let state: MarketDataHealthState = 'HEALTHY';
  let allowNewEntries = true;
  let restrictAffectedCalculations = false;

  if (input.wsStatus === 'DISCONNECTED') {
    state = 'DISCONNECTED';
    allowNewEntries = false;
    restrictAffectedCalculations = true;
    issues.unshift({
      code: 'WS_DISCONNECTED',
      severity: 'CRITICAL',
      message: `${symbol} WebSocket disconnected — new entries blocked`,
    });
  } else if (input.wsStatus === 'CONNECTING' || input.wsStatus === 'RECONNECTING') {
    state = 'RECOVERING';
    allowNewEntries = false;
    restrictAffectedCalculations = true;
    issues.unshift({
      code: 'WS_RECOVERING',
      severity: 'WARNING',
      message: `${symbol} feed reconnecting — restoring snapshots & indicators`,
    });
  } else if (!Number.isFinite(dataAgeMs) || dataAgeMs >= maxStaleAgeMs) {
    state = 'STALE';
    allowNewEntries = false;
    restrictAffectedCalculations = true;
    issues.unshift({
      code: 'STALE_TIMESTAMP',
      severity: 'CRITICAL',
      message: Number.isFinite(dataAgeMs)
        ? `${symbol} market data stale (${Math.round(dataAgeMs / 1000)}s >= ${Math.round(maxStaleAgeMs / 1000)}s)`
        : `${symbol} market data timestamp missing`,
    });
  } else if (input.wasRecovering && !indicatorsReady) {
    state = 'RECOVERING';
    allowNewEntries = false;
    restrictAffectedCalculations = true;
  } else if (issues.length > 0) {
    state = 'DEGRADED';
    restrictAffectedCalculations = true;
    const hasCritical = issues.some((i) => i.severity === 'CRITICAL');
    allowNewEntries = !hasCritical && indicatorsReady && candleClosedConfirmed;
  }

  const recoveryComplete = Boolean(input.wasRecovering && state === 'HEALTHY' && indicatorsReady);
  const latest5mTs = check5m.latestTs ?? 0;
  const suppressDuplicateRecoverySignal = Boolean(
    input.wasRecovering &&
      typeof input.lastProcessedCandleTsMs === 'number' &&
      input.lastProcessedCandleTsMs > 0 &&
      latest5mTs > 0 &&
      latest5mTs <= input.lastProcessedCandleTsMs
  );

  const summary =
    state === 'HEALTHY'
      ? `${symbol} HEALTHY · data age ${Math.round(dataAgeMs)}ms`
      : `${symbol} ${state}: ${issues.map((i) => i.message).join(' | ')}`;

  return {
    symbol,
    state,
    allowNewEntries: allowNewEntries && !suppressDuplicateRecoverySignal,
    restrictAffectedCalculations,
    preserveProtectiveManagement: true,
    recoveryComplete,
    suppressDuplicateRecoverySignal,
    dataAgeMs: Number.isFinite(dataAgeMs) ? dataAgeMs : -1,
    missing5mCandles: check5m.missing,
    missing1hCandles: check1h.missing,
    duplicateCandles: check5m.duplicates + check1h.duplicates,
    outOfOrderCandles: check5m.outOfOrder + check1h.outOfOrder,
    feedSkewMs,
    indicatorsReady,
    candleClosedConfirmed,
    issues,
    summary,
    evaluatedAtMs: nowMs,
  };
}

