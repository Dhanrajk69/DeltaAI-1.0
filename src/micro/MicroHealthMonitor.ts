import type { ClosedTrade, TradingMode } from '../types';
import { filterTradesByMode } from '../utils/modeIsolation';
import type {
  MicroAnalyticsSignalLog,
  MicroHealthReport,
  MicroPerformanceSummary,
} from './types';

export const MICRO_HEALTH_MIN_SCREENING_TRADES = 30;
export const MICRO_BASELINE_WIN_RATE_PCT = 52;
export const MICRO_BASELINE_PROFIT_FACTOR = 1.25;

/**
 * MicroHealthMonitor — Strictly Read-Only Rolling Health & Statistical Screening Monitor.
 *
 * - Evaluates rolling execution & signal quality vs MICRO_15 baseline.
 * - Initial screening rule: < 30 closed trades is tagged `INSUFFICIENT_EVIDENCE`.
 * - Never treats 30 trades as statistical proof (`statisticallyReliableProof` remains false
 *   until robust multi-regime/OOS volume exists).
 * - Strictly read-only (never alters positions, stops, targets, or active parameters).
 */
export function evaluateMicroHealth(params: {
  environment: TradingMode;
  summary: MicroPerformanceSummary;
  closedTrades: ReadonlyArray<ClosedTrade>;
  signalLogs?: ReadonlyArray<MicroAnalyticsSignalLog>;
  rollingWindowSize?: number;
  nowMs?: number;
}): MicroHealthReport {
  const env = params.environment;
  const nowMs = params.nowMs ?? Date.now();
  const windowSize = Math.max(10, params.rollingWindowSize ?? 20);

  const modeTrades = filterTradesByMode([...(params.closedTrades || [])], env).filter((t) => {
    const m = String(t.strategyMode || '').toUpperCase();
    return m.includes('EMA_9_21') || m.includes('$15') || m.includes('MICRO_15');
  });

  const closedCount = modeTrades.length;
  const recent = modeTrades.slice(-windowSize);
  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let slHits = 0;
  let quickLosses = 0;

  let eq = 0;
  let peak = 0;
  let maxDd = 0;

  for (const t of recent) {
    const pnl = Number(t.realisedPnl || 0);
    const holdMs = Math.max(0, Number(t.closedAt || 0) - Number(t.openedAt || t.closedAt || 0));
    const reason = String(t.reason || '').toUpperCase();
    if (pnl > 0) {
      wins += 1;
      grossWin += pnl;
    } else if (pnl < 0) {
      losses += 1;
      grossLoss += Math.abs(pnl);
      if (reason.includes('SL') || reason.includes('STOP')) slHits += 1;
      if (holdMs > 0 && holdMs < 5 * 60_000) quickLosses += 1;
    }
    eq += pnl;
    if (eq > peak) peak = eq;
    maxDd = Math.max(maxDd, peak - eq);
  }

  const decided = wins + losses;
  const rollingWinRatePct = decided > 0 ? +((wins / decided) * 100).toFixed(1) : 0;
  const rollingProfitFactor =
    grossLoss > 0 ? +(grossWin / grossLoss).toFixed(2) : grossWin > 0 ? 99.9 : 0;
  const rollingDrawdownPct =
    peak > 0 ? +((maxDd / Math.max(peak, 100)) * 100).toFixed(2) : 0;

  const warnings: MicroHealthReport['warnings'] = [];

  if (closedCount < MICRO_HEALTH_MIN_SCREENING_TRADES) {
    return {
      environment: env,
      strategyId: 'MICRO_15',
      status: 'INSUFFICIENT_EVIDENCE',
      closedTradesCount: closedCount,
      minimumScreeningTrades: MICRO_HEALTH_MIN_SCREENING_TRADES,
      statisticallyReliableProof: false,
      rollingWindowSize: windowSize,
      rollingWinRatePct,
      rollingProfitFactor,
      rollingDrawdownPct,
      baselineWinRatePct: MICRO_BASELINE_WIN_RATE_PCT,
      baselineProfitFactor: MICRO_BASELINE_PROFIT_FACTOR,
      warnings: [
        {
          code: 'DECLINING_WIN_RATE',
          severity: 'INFO',
          message: `Insufficient sample (${closedCount}/${MICRO_HEALTH_MIN_SCREENING_TRADES} closed trades required for initial screening; never treat small samples as reliable).`,
        },
      ],
      weakSessions: [],
      weakRegimes: [],
      readOnly: true,
      evaluatedAt: nowMs,
    };
  }

  if (rollingWinRatePct < MICRO_BASELINE_WIN_RATE_PCT - 8) {
    warnings.push({
      code: 'DECLINING_WIN_RATE',
      severity: rollingWinRatePct < 38 ? 'CRITICAL' : 'WARN',
      message: `Rolling win rate ${rollingWinRatePct}% below ${MICRO_BASELINE_WIN_RATE_PCT}% baseline.`,
    });
  }
  if (rollingProfitFactor < 1.0) {
    warnings.push({
      code: 'DETERIORATING_PROFIT_FACTOR',
      severity: 'CRITICAL',
      message: `Rolling profit factor ${rollingProfitFactor}x < 1.0x expectancy floor.`,
    });
  } else if (rollingProfitFactor < MICRO_BASELINE_PROFIT_FACTOR) {
    warnings.push({
      code: 'DETERIORATING_PROFIT_FACTOR',
      severity: 'WARN',
      message: `Rolling profit factor ${rollingProfitFactor}x trails ${MICRO_BASELINE_PROFIT_FACTOR}x baseline.`,
    });
  }
  if (rollingDrawdownPct >= 10) {
    warnings.push({
      code: 'INCREASING_DRAWDOWN',
      severity: rollingDrawdownPct >= 18 ? 'CRITICAL' : 'WARN',
      message: `Rolling drawdown reached ${rollingDrawdownPct}%.`,
    });
  }
  if (recent.length >= 10 && slHits / recent.length >= 0.45) {
    warnings.push({
      code: 'EXCESSIVE_SL_HITS',
      severity: 'WARN',
      message: `${slHits}/${recent.length} recent trades exited at SL.`,
    });
  }
  if (recent.length >= 10 && quickLosses / recent.length >= 0.3) {
    warnings.push({
      code: 'POOR_ENTRY_TIMING',
      severity: 'WARN',
      message: `${quickLosses}/${recent.length} recent trades stopped out under 5 minutes (early entry timing / pullback chase).`,
    });
  }

  const modeLogs = (params.signalLogs || []).filter((l) => l.mode === env);
  const falseBrkLogs = modeLogs.filter((l) =>
    String(l.rejectionReason || '').toUpperCase().includes('FALSE_BREAKOUT')
  );
  if (modeLogs.length >= 15 && falseBrkLogs.length / modeLogs.length >= 0.25) {
    warnings.push({
      code: 'EXCESSIVE_FALSE_BREAKOUTS',
      severity: 'WARN',
      message: `High false-breakout rejection rate (${falseBrkLogs.length}/${modeLogs.length} signals).`,
    });
  }

  const weakLiqLogs = modeLogs.filter((l) =>
    String(l.rejectionReason || '').toUpperCase().includes('LIQUIDITY') ||
    String(l.rejectionReason || '').toUpperCase().includes('SPREAD')
  );
  if (modeLogs.length >= 15 && weakLiqLogs.length / modeLogs.length >= 0.2) {
    warnings.push({
      code: 'WEAK_LIQUIDITY',
      severity: 'INFO',
      message: `Spread/liquidity friction blocked ${weakLiqLogs.length} recent setups.`,
    });
  }

  const grossPlusSlip = Math.max(1, params.summary.grossRealizedProfitUsd + params.summary.grossRealizedLossUsd);
  if (params.summary.slippageUsd / grossPlusSlip > 0.12) {
    warnings.push({
      code: 'EXCESSIVE_SLIPPAGE',
      severity: 'WARN',
      message: `Cumulative slippage ($${params.summary.slippageUsd.toFixed(2)}) > 12% of gross volume.`,
    });
  }

  const weakSessions = params.summary.byTradingSession
    .filter((b) => b.adequateSample && (b.winRatePct < 42 || b.profitFactor < 0.95))
    .map((b) => b.label);
  if (weakSessions.length > 0) {
    warnings.push({
      code: 'POOR_TRADING_SESSIONS',
      severity: 'WARN',
      message: `Weak session net expectancy: ${weakSessions.join(', ')}.`,
    });
  }

  const weakRegimes = params.summary.byMarketRegime
    .filter((b) => b.adequateSample && b.profitFactor < 0.95)
    .map((b) => b.label);
  if (weakRegimes.length > 0) {
    warnings.push({
      code: 'WEAK_MARKET_REGIME',
      severity: 'WARN',
      message: `Underperforming market regimes: ${weakRegimes.join(', ')}.`,
    });
  }

  const hasCritical = warnings.some((w) => w.severity === 'CRITICAL');
  const hasWarn = warnings.some((w) => w.severity === 'WARN');

  return {
    environment: env,
    strategyId: 'MICRO_15',
    status: hasCritical ? 'DEGRADED' : hasWarn ? 'WATCH' : 'HEALTHY',
    closedTradesCount: closedCount,
    minimumScreeningTrades: MICRO_HEALTH_MIN_SCREENING_TRADES,
    statisticallyReliableProof: false, // Conservative guard: 30 trades is screening only, never proof
    rollingWindowSize: windowSize,
    rollingWinRatePct,
    rollingProfitFactor,
    rollingDrawdownPct,
    baselineWinRatePct: MICRO_BASELINE_WIN_RATE_PCT,
    baselineProfitFactor: MICRO_BASELINE_PROFIT_FACTOR,
    warnings,
    weakSessions,
    weakRegimes,
    readOnly: true,
    evaluatedAt: nowMs,
  };
}
