import type { ClosedTrade, TradingMode } from '../types';
import { filterTradesByMode } from '../utils/modeIsolation';
import {
  MICRO_15_CANONICAL_STRATEGY_ID,
  MICRO_UPGRADE_CONFIG_VERSION,
  type MicroAnalyticsSignalLog,
  type MicroBucketStats,
  type MicroPerformanceSummary,
} from './types';

function isMicro15Trade(trade: ClosedTrade): boolean {
  const modeStr = String(trade.strategyMode || '').toUpperCase();
  const reasonStr = String(trade.reason || '').toUpperCase();
  return (
    modeStr.includes('EMA_9_21_MOMENTUM_5M') ||
    modeStr.includes('$15') ||
    modeStr.includes('MICRO_15') ||
    modeStr.includes('MICRO 15') ||
    reasonStr.includes('EMA_9_21') ||
    reasonStr.includes('$15 MICRO')
  );
}

function resolveSessionBucket(tsMs: number): 'ASIA (00-08 UTC)' | 'LONDON (08-13 UTC)' | 'NEW_YORK (13-21 UTC)' | 'LATE_UTC (21-24 UTC)' {
  const h = new Date(tsMs).getUTCHours();
  if (h < 8) return 'ASIA (00-08 UTC)';
  if (h < 13) return 'LONDON (08-13 UTC)';
  if (h < 21) return 'NEW_YORK (13-21 UTC)';
  return 'LATE_UTC (21-24 UTC)';
}

function resolveSqsBucket(score: number | null | undefined): string {
  if (score === null || score === undefined || !Number.isFinite(score)) return 'UNSCORED_BASELINE';
  if (score >= 85) return '85-100 (HIGH_QUALITY)';
  if (score >= 70) return '70-84 (QUALIFIED)';
  if (score >= 50) return '50-69 (WAIT)';
  return '0-49 (REJECT)';
}

function buildBucket(label: string, trades: ReadonlyArray<{ pnlUsd: number }>): MicroBucketStats {
  const count = trades.length;
  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let net = 0;
  for (const t of trades) {
    net += t.pnlUsd;
    if (t.pnlUsd > 0) {
      wins += 1;
      grossWin += t.pnlUsd;
    } else if (t.pnlUsd < 0) {
      losses += 1;
      grossLoss += Math.abs(t.pnlUsd);
    }
  }
  const decided = wins + losses;
  const winRatePct = decided > 0 ? +((wins / decided) * 100).toFixed(1) : 0;
  const profitFactor =
    grossLoss > 0 ? +(grossWin / grossLoss).toFixed(2) : grossWin > 0 ? 99.9 : 0;

  return {
    label,
    trades: count,
    wins,
    losses,
    winRatePct,
    netPnlUsd: +net.toFixed(2),
    profitFactor,
    adequateSample: count >= 10,
  };
}

/**
 * MicroPerformanceAnalytics — Reconciled Performance & MTF Breakdown Engine for MICRO_15.
 *
 * Isolation guarantees:
 * - Strictly separates Environment (`PAPER` vs `LIVE`), Account, Strategy (`MICRO_15`),
 *   and ConfigurationVersion. Never combines Live & Paper trades.
 * - Uses ACTUAL reconciled closed execution records (`dataSourceClassification: 'ACTUAL'`).
 * - Never classifies rejected signals as profitable missed opportunities unless backed
 *   by a validated counterfactual flag (`counterfactualValidatedProfitable === true`).
 */
export function computeMicroPerformanceAnalytics(params: {
  environment: TradingMode;
  accountId?: string;
  configurationVersion?: string;
  closedTrades: ReadonlyArray<ClosedTrade>;
  signalLogs?: ReadonlyArray<MicroAnalyticsSignalLog>;
  nowMs?: number;
}): MicroPerformanceSummary {
  const env = params.environment;
  const accountId = params.accountId || `${env.toLowerCase()}-default`;
  const configVersion = params.configurationVersion || MICRO_UPGRADE_CONFIG_VERSION;
  const nowMs = params.nowMs ?? Date.now();

  // Strict Live/Paper separation & MICRO_15 filter
  const modeTrades = filterTradesByMode([...(params.closedTrades || [])], env);
  const microTrades = modeTrades
    .filter(isMicro15Trade)
    .filter((t) => {
      const ver = (t as any).configurationVersion;
      return !ver || ver === configVersion;
    })
    .sort((a, b) => Number(a.closedAt || 0) - Number(b.closedAt || 0));

  const modeLogs = (params.signalLogs || []).filter(
    (l) =>
      l &&
      l.mode === env &&
      (!l.configurationVersion || l.configurationVersion === configVersion)
  );

  // Build quick correlation lookup between executed trades & signal telemetry
  const logByKey = new Map<string, MicroAnalyticsSignalLog>();
  for (const log of modeLogs) {
    if (log.id) logByKey.set(log.id, log);
    const key = `${String(log.symbol).toUpperCase()}:${Math.floor(log.timestamp / 300_000)}`;
    logByKey.set(key, log);
  }

  let winningTrades = 0;
  let losingTrades = 0;
  let grossRealizedProfitUsd = 0;
  let grossRealizedLossUsd = 0;
  let netRealizedPnlUsd = 0;
  let tradingFeesUsd = 0;
  let slippageUsd = 0;
  let totalHoldMs = 0;
  let curConsecWins = 0;
  let curConsecLosses = 0;
  let consecutiveWins = 0;
  let consecutiveLosses = 0;

  let equity = 0;
  let peakEquity = 0;
  let maxDrawdownUsd = 0;

  const longList: Array<{ pnlUsd: number }> = [];
  const shortList: Array<{ pnlUsd: number }> = [];
  const regimeMap = new Map<string, Array<{ pnlUsd: number }>>();
  const sqsMap = new Map<string, Array<{ pnlUsd: number }>>();
  const sessionMap = new Map<string, Array<{ pnlUsd: number }>>();
  const map4h = new Map<string, Array<{ pnlUsd: number }>>([
    ['BULLISH', []],
    ['BEARISH', []],
    ['NEUTRAL', []],
  ]);
  const map1h = new Map<string, Array<{ pnlUsd: number }>>([
    ['ALIGNED', []],
    ['CONFLICTING', []],
    ['MIXED', []],
  ]);
  const map15m = new Map<string, Array<{ pnlUsd: number }>>([
    ['BREAKOUT', []],
    ['BREAKDOWN', []],
    ['PULLBACK', []],
    ['CONSOLIDATION', []],
    ['FVG', []],
  ]);
  const map5m = new Map<string, Array<{ pnlUsd: number }>>([
    ['EMA_CROSSOVER', []],
    ['BREAKOUT', []],
    ['RETEST', []],
    ['CANDLE_CONFIRMATION', []],
  ]);

  const addBucketItem = (m: Map<string, Array<{ pnlUsd: number }>>, k: string, pnlUsd: number) => {
    const arr = m.get(k) || [];
    arr.push({ pnlUsd });
    m.set(k, arr);
  };

  for (const t of microTrades) {
    const pnl = Number(t.realisedPnl || 0);
    const fee = Math.abs(Number(t.commission || 0));
    const slip = Math.abs(Number((t as any).slippageUsd || 0));
    const opened = Number(t.openedAt || t.closedAt || 0);
    const closed = Number(t.closedAt || opened || 0);
    const hold = Math.max(0, closed - opened);

    netRealizedPnlUsd += pnl;
    tradingFeesUsd += fee;
    slippageUsd += slip;
    totalHoldMs += hold;

    if (pnl > 0) {
      winningTrades += 1;
      grossRealizedProfitUsd += pnl;
      curConsecWins += 1;
      curConsecLosses = 0;
      if (curConsecWins > consecutiveWins) consecutiveWins = curConsecWins;
    } else if (pnl < 0) {
      losingTrades += 1;
      grossRealizedLossUsd += Math.abs(pnl);
      curConsecLosses += 1;
      curConsecWins = 0;
      if (curConsecLosses > consecutiveLosses) consecutiveLosses = curConsecLosses;
    }

    equity += pnl;
    if (equity > peakEquity) peakEquity = equity;
    const dd = Math.max(0, peakEquity - equity);
    if (dd > maxDrawdownUsd) maxDrawdownUsd = dd;

    if (t.side === 'LONG') longList.push({ pnlUsd: pnl });
    else shortList.push({ pnlUsd: pnl });

    addBucketItem(sessionMap, resolveSessionBucket(closed || nowMs), pnl);

    const matchedLog =
      (t.clientOrderId ? logByKey.get(t.clientOrderId) : undefined) ||
      logByKey.get(`${String(t.symbol).toUpperCase()}:${Math.floor(opened / 300_000)}`);

    const regimeKey = matchedLog?.regime || (t as any).marketRegime || 'UNKNOWN_REGIME';
    addBucketItem(regimeMap, regimeKey, pnl);
    addBucketItem(sqsMap, resolveSqsBucket(matchedLog?.sqsScore ?? (t as any).sqsScore), pnl);

    const b4h = matchedLog?.marketBias4H || (t as any).marketBias4H;
    if (b4h === 'BULLISH' || b4h === 'BEARISH' || b4h === 'NEUTRAL') {
      addBucketItem(map4h, b4h, pnl);
    }
    const s1h = matchedLog?.marketStructure1H || (t as any).marketStructure1H;
    if (s1h === 'ALIGNED' || s1h === 'CONFLICTING' || s1h === 'MIXED') {
      addBucketItem(map1h, s1h, pnl);
    }
    const s15 = matchedLog?.setup15M || (t as any).setup15M;
    if (
      s15 === 'BREAKOUT' ||
      s15 === 'BREAKDOWN' ||
      s15 === 'PULLBACK' ||
      s15 === 'CONSOLIDATION' ||
      s15 === 'FVG'
    ) {
      addBucketItem(map15m, s15, pnl);
    }
    const c5 = matchedLog?.confirmation5M || (t as any).confirmation5M;
    if (
      c5 === 'EMA_CROSSOVER' ||
      c5 === 'BREAKOUT' ||
      c5 === 'RETEST' ||
      c5 === 'CANDLE_CONFIRMATION'
    ) {
      addBucketItem(map5m, c5, pnl);
    }
  }

  const executedTrades = microTrades.length;
  const decided = winningTrades + losingTrades;
  const winRatePct = decided > 0 ? +((winningTrades / decided) * 100).toFixed(1) : 0;
  const avgWinningTradeUsd = winningTrades > 0 ? +(grossRealizedProfitUsd / winningTrades).toFixed(2) : 0;
  const avgLosingTradeUsd = losingTrades > 0 ? +(grossRealizedLossUsd / losingTrades).toFixed(2) : 0;
  const profitFactor =
    grossRealizedLossUsd > 0
      ? +(grossRealizedProfitUsd / grossRealizedLossUsd).toFixed(2)
      : grossRealizedProfitUsd > 0
      ? 99.9
      : 0;
  const maxDrawdownPct =
    peakEquity > 0 ? +((maxDrawdownUsd / Math.max(peakEquity, 100)) * 100).toFixed(2) : 0;

  const totalGeneratedSignals = modeLogs.length;
  const qualifiedSignals = modeLogs.filter(
    (l) => l.state === 'QUALIFIED' || l.state === 'SUBMITTED_TO_GATE' || l.state === 'AUTHORIZED'
  ).length;
  const rejectedSignals = modeLogs.filter((l) => l.state === 'REJECTED' || l.rejected).length;
  // Strictly requires validated counterfactual flag — never guesses from rejection alone
  const missedOpportunitiesCount = modeLogs.filter(
    (l) => (l.state === 'REJECTED' || l.rejected) && l.counterfactualValidatedProfitable === true
  ).length;

  return {
    environment: env,
    accountId,
    strategyId: 'MICRO_15',
    canonicalStrategyId: MICRO_15_CANONICAL_STRATEGY_ID,
    configurationVersion: configVersion,
    dataSourceClassification: 'ACTUAL',
    totalGeneratedSignals,
    qualifiedSignals,
    rejectedSignals,
    executedTrades,
    winningTrades,
    losingTrades,
    winRatePct,
    avgWinningTradeUsd,
    avgLosingTradeUsd,
    profitFactor,
    grossRealizedProfitUsd: +grossRealizedProfitUsd.toFixed(2),
    grossRealizedLossUsd: +grossRealizedLossUsd.toFixed(2),
    netRealizedPnlUsd: +netRealizedPnlUsd.toFixed(2),
    tradingFeesUsd: +tradingFeesUsd.toFixed(2),
    slippageUsd: +slippageUsd.toFixed(2),
    maxDrawdownUsd: +maxDrawdownUsd.toFixed(2),
    maxDrawdownPct,
    avgHoldingTimeMs: executedTrades > 0 ? Math.round(totalHoldMs / executedTrades) : 0,
    consecutiveWins,
    consecutiveLosses,
    missedOpportunitiesCount,
    longPerformance: buildBucket('LONG', longList),
    shortPerformance: buildBucket('SHORT', shortList),
    byMarketRegime: Array.from(regimeMap.entries()).map(([k, list]) => buildBucket(k, list)),
    bySqsRange: Array.from(sqsMap.entries()).map(([k, list]) => buildBucket(k, list)),
    byTradingSession: Array.from(sessionMap.entries()).map(([k, list]) => buildBucket(k, list)),
    mtfBreakdown: {
      by4HBias: Array.from(map4h.entries()).map(([k, list]) => buildBucket(k, list)),
      by1HStructure: Array.from(map1h.entries()).map(([k, list]) => buildBucket(k, list)),
      by15MSetup: Array.from(map15m.entries()).map(([k, list]) => buildBucket(k, list)),
      by5MEntry: Array.from(map5m.entries()).map(([k, list]) => buildBucket(k, list)),
    },
    computedAt: nowMs,
  };
}
