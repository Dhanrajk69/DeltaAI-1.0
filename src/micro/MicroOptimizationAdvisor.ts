import { DEFAULT_MICRO_SQS_CONFIG } from './config';
import { MICRO_HEALTH_MIN_SCREENING_TRADES } from './MicroHealthMonitor';
import type {
  MicroHealthReport,
  MicroOptimizationRecommendation,
  MicroPerformanceSummary,
} from './types';
import { MICRO_UPGRADE_CONFIG_VERSION } from './types';

/**
 * MicroOptimizationAdvisor — Strictly Advisory Optimization Generator for MICRO_15.
 *
 * Hard Safety Rules:
 * - AI recommendations are ADVISORY ONLY (`autoActivated: false`, `requiresExplicitUserApproval: true`).
 * - NEVER modifies active configuration, $15 objective, 0.25%-0.45% SL rules, Profit Ladder,
 *   trailing SL, position sizing, leverage, Risk Engine, Intelligent Gate, or Execution Engine.
 */
export function generateMicroOptimizationRecommendations(params: {
  summary: MicroPerformanceSummary;
  health: MicroHealthReport;
  nowMs?: number;
}): MicroOptimizationRecommendation[] {
  const nowMs = params.nowMs ?? Date.now();
  const { summary, health } = params;
  const recs: MicroOptimizationRecommendation[] = [];

  if (summary.executedTrades < MICRO_HEALTH_MIN_SCREENING_TRADES) {
    return recs; // Refuse generating parameter tuning recommendations below minimum screening threshold
  }

  const baseComparison = {
    baselineNetPnlUsd: summary.netRealizedPnlUsd,
    baselineWinRatePct: summary.winRatePct,
    baselineProfitFactor: summary.profitFactor,
    projectedNote: 'Advisory hypothesis only — requires full historical, OOS, walk-forward, and Paper Trading validation.',
  };

  const warningCodes = new Set(health.warnings.map((w) => w.code));

  if (warningCodes.has('EXCESSIVE_FALSE_BREAKOUTS') || warningCodes.has('POOR_ENTRY_TIMING')) {
    recs.push({
      id: `adv-entry-confirm-${nowMs}`,
      category: 'ENTRY_CONFIRMATION',
      currentConfiguration: { sqsQualifiedMin: DEFAULT_MICRO_SQS_CONFIG.thresholds.qualifiedMin, requireRetestOnBreakout: false },
      proposedConfiguration: { sqsQualifiedMin: 74, requireRetestOnBreakout: true },
      reason: 'High rate of early stop-outs (<5m) or false breakout rejections detected in rolling sample.',
      supportingTradeSample: summary.executedTrades,
      historicalPerformanceComparison: baseComparison,
      expectedBenefit: 'Filters premature breakout chases by requiring 5M closed candle breakout/retest alignment.',
      potentialDisadvantages: 'Reduces signal frequency during sharp V-shaped breakouts that do not retest.',
      validationStatus: 'PENDING_VALIDATION',
      configurationVersion: MICRO_UPGRADE_CONFIG_VERSION,
      autoActivated: false,
      requiresExplicitUserApproval: true,
      protectedParametersUnchanged: true,
      generatedAt: nowMs,
    });
  }

  if (warningCodes.has('POOR_TRADING_SESSIONS') && health.weakSessions.length > 0) {
    recs.push({
      id: `adv-session-filter-${nowMs}`,
      category: 'SESSION_FILTERING',
      currentConfiguration: { restrictedSessions: [] },
      proposedConfiguration: { waitThresholdOverrideForWeakSessions: 78, flaggedWeakSessions: health.weakSessions },
      reason: `Historically negative net expectancy observed during ${health.weakSessions.join(', ')}.`,
      supportingTradeSample: summary.executedTrades,
      historicalPerformanceComparison: baseComparison,
      expectedBenefit: 'Raises qualification bar only during low-expectancy UTC sessions while keeping strong sessions open.',
      potentialDisadvantages: 'May skip occasional trend breakouts occurring in flagged session hours.',
      validationStatus: 'PENDING_VALIDATION',
      configurationVersion: MICRO_UPGRADE_CONFIG_VERSION,
      autoActivated: false,
      requiresExplicitUserApproval: true,
      protectedParametersUnchanged: true,
      generatedAt: nowMs,
    });
  }

  if (warningCodes.has('WEAK_MARKET_REGIME') && health.weakRegimes.length > 0) {
    recs.push({
      id: `adv-regime-avoid-${nowMs}`,
      category: 'WEAK_CONDITION_AVOIDANCE',
      currentConfiguration: { weakRegimePenaltyPts: 0 },
      proposedConfiguration: { weakRegimePenaltyPts: 8, flaggedRegimes: health.weakRegimes },
      reason: `Profit factor dropped below 0.95x in market regimes: ${health.weakRegimes.join(', ')}.`,
      supportingTradeSample: summary.executedTrades,
      historicalPerformanceComparison: baseComparison,
      expectedBenefit: 'Deprioritizes marginal setups inside choppy/weak regimes via SQS qualification threshold.',
      potentialDisadvantages: 'Could filter early regime transitions before ADX stabilizes.',
      validationStatus: 'PENDING_VALIDATION',
      configurationVersion: MICRO_UPGRADE_CONFIG_VERSION,
      autoActivated: false,
      requiresExplicitUserApproval: true,
      protectedParametersUnchanged: true,
      generatedAt: nowMs,
    });
  }

  if (warningCodes.has('EXCESSIVE_SLIPPAGE') || warningCodes.has('WEAK_LIQUIDITY')) {
    recs.push({
      id: `adv-liquidity-check-${nowMs}`,
      category: 'LIQUIDITY_CHECK',
      currentConfiguration: { maxSpreadPct: 0.08, minLiquidityUsd: 50_000 },
      proposedConfiguration: { maxSpreadPct: 0.05, minLiquidityUsd: 100_000 },
      reason: 'Elevated slippage relative to realized gross volume or frequent spread blocks.',
      supportingTradeSample: summary.executedTrades,
      historicalPerformanceComparison: baseComparison,
      expectedBenefit: 'Protects net after-fee expectancy on $15 target scalps where spread friction compounds.',
      potentialDisadvantages: 'Skips valid moves on thinner altcoin pairs during sudden volatility spikes.',
      validationStatus: 'PENDING_VALIDATION',
      configurationVersion: MICRO_UPGRADE_CONFIG_VERSION,
      autoActivated: false,
      requiresExplicitUserApproval: true,
      protectedParametersUnchanged: true,
      generatedAt: nowMs,
    });
  }

  if (
    warningCodes.has('DECLINING_WIN_RATE') ||
    warningCodes.has('DETERIORATING_PROFIT_FACTOR') ||
    warningCodes.has('EXCESSIVE_SL_HITS')
  ) {
    recs.push({
      id: `adv-sqs-weights-${nowMs}`,
      category: 'SQS_WEIGHT_ADJUSTMENT',
      currentConfiguration: { ...DEFAULT_MICRO_SQS_CONFIG.weights },
      proposedConfiguration: {
        ...DEFAULT_MICRO_SQS_CONFIG.weights,
        tf1h: { bosChoch: 12, swing: 8, liquidity: 5 },
        tf5m: { ema: 4, candleClose: 6, breakoutRetest: 5, entryVsInvalidation: 5 },
      },
      reason: 'Rolling win rate or profit factor underperformed MICRO_15 baseline.',
      supportingTradeSample: summary.executedTrades,
      historicalPerformanceComparison: baseComparison,
      expectedBenefit: 'Shifts SQS weighting modestly toward 1H BOS/CHoCH and 5M candle-close confirmation.',
      potentialDisadvantages: 'Weight shift requires fresh walk-forward verification to guard against overfitting.',
      validationStatus: 'PENDING_VALIDATION',
      configurationVersion: MICRO_UPGRADE_CONFIG_VERSION,
      autoActivated: false,
      requiresExplicitUserApproval: true,
      protectedParametersUnchanged: true,
      generatedAt: nowMs,
    });
  }

  return recs;
}
