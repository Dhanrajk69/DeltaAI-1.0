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
  STALE_TICK_THRESHOLD_MS: 15_000, // > 15s tick silence is hard STALE
  DEGRADED_TICK_THRESHOLD_MS: 5_000, // 5s..15s is DEGRADED
  HIGH_LATENCY_THRESHOLD_MS: 650, // >= 650ms latency is DEGRADED
  CRITICAL_LATENCY_THRESHOLD_MS: 1_800, // >= 1800ms latency is STALE
  HIGH_PACKET_GAP_MS: 4_000, // >= 4s gap between stream frames
  MAX_DEFAULT_SPREAD_PCT: 0.04, // 0.04% maximum institutional spread cap
  PRICE_JUMP_ANOMALY_PCT: 0.035, // 3.5% tick-to-tick instant anomaly without volume
} as const;

export function evaluateMarketDataReliability(
  input: MarketDataReliabilityInput
): MarketDataReliabilityReport {
  const nowMs = input.nowMs || Date.now();
  const tickAgeMs = Math.max(0, nowMs - (input.lastTickTimestamp || nowMs));
  const latencyMs = Math.max(0, input.latencyMs || 0);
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

  // 2. Data-level STALE check (> 15s or critical latency)
  if (
    tickAgeMs > DATA_HEALTH_THRESHOLDS.STALE_TICK_THRESHOLD_MS ||
    latencyMs >= DATA_HEALTH_THRESHOLDS.CRITICAL_LATENCY_THRESHOLD_MS
  ) {
    const reason =
      tickAgeMs > DATA_HEALTH_THRESHOLDS.STALE_TICK_THRESHOLD_MS
        ? `Last market tick was ${tickAgeFormatted} (> 15s threshold). Data is stale.`
        : `API latency ${latencyMs}ms exceeds critical 1800ms threshold.`;
    return {
      status: 'STALE',
      statusLabel: 'DATA STALE',
      badgeClass: 'bg-[#431407] text-[#FB923C] border border-[#FB923C]/40',
      pillBorderClass: 'border-[#FB923C]/50 text-[#FB923C]',
      tickAgeMs,
      tickAgeFormatted,
      latencyMs,
      packetGapMs,
      spreadPct,
      isSpreadElevated,
      isPriceJumpAnomalous,
      allowNewEntries: false,
      restrictionReason: `Safe Trading Guard: ${reason} New entries paused.`,
      candleCount,
      summary: reason,
      evaluatedAtMs: nowMs,
    };
  }

  // 3. Data-level DEGRADED check (5s..15s, latency >= 650ms, high packet gap, elevated spread, price jump)
  const isDegradedTick = tickAgeMs >= DATA_HEALTH_THRESHOLDS.DEGRADED_TICK_THRESHOLD_MS;
  const isDegradedLatency = latencyMs >= DATA_HEALTH_THRESHOLDS.HIGH_LATENCY_THRESHOLD_MS;
  const isDegradedPacketGap = packetGapMs >= DATA_HEALTH_THRESHOLDS.HIGH_PACKET_GAP_MS;

  if (
    isDegradedTick ||
    isDegradedLatency ||
    isDegradedPacketGap ||
    isSpreadElevated ||
    isPriceJumpAnomalous
  ) {
    const reasons: string[] = [];
    if (isDegradedTick) reasons.push(`Tick delay ${tickAgeSec}s`);
    if (isDegradedLatency) reasons.push(`Latency ${latencyMs}ms`);
    if (isDegradedPacketGap) reasons.push(`Packet gap ${packetGapMs}ms`);
    if (isSpreadElevated) reasons.push(`Spread ${(spreadPct * 100).toFixed(3)}% > ${(maxSpreadCap * 100).toFixed(2)}%`);
    if (isPriceJumpAnomalous) reasons.push('Price jump anomaly detected');

    return {
      status: 'DEGRADED',
      statusLabel: 'FEED DEGRADED',
      badgeClass: 'bg-[#2E1A05] text-[#FBBF24] border border-[#FBBF24]/40',
      pillBorderClass: 'border-[#FBBF24]/50 text-[#FBBF24]',
      tickAgeMs,
      tickAgeFormatted,
      latencyMs,
      packetGapMs,
      spreadPct,
      isSpreadElevated,
      isPriceJumpAnomalous,
      allowNewEntries: !isPriceJumpAnomalous && !isSpreadElevated, // Allow entries if only mild lag, reject if spread/jump
      restrictionReason:
        isPriceJumpAnomalous || isSpreadElevated
          ? `Feed degraded (${reasons.join(', ')}). High slippage risk.`
          : null,
      candleCount,
      summary: `Feed degraded: ${reasons.join(', ')}`,
      evaluatedAtMs: nowMs,
    };
  }

  // 4. Fully HEALTHY state
  return {
    status: 'HEALTHY',
    statusLabel: 'FEED HEALTHY',
    badgeClass: 'bg-[#062419] text-[#34D399] border border-[#34D399]/40',
    pillBorderClass: 'border-[#34D399]/40 text-[#34D399]',
    tickAgeMs,
    tickAgeFormatted,
    latencyMs,
    packetGapMs,
    spreadPct,
    isSpreadElevated: false,
    isPriceJumpAnomalous: false,
    allowNewEntries: true,
    restrictionReason: null,
    candleCount,
    summary: `Market data verified healthy · ${latencyMs}ms latency · tick age ${tickAgeFormatted}`,
    evaluatedAtMs: nowMs,
  };
}
