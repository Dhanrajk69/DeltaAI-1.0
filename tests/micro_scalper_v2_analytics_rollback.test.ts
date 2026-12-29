import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClosedTrade } from '../src/types';
import type { OhlcCandle } from '../src/utils/aiMatrixEngine';
import {
  DEFAULT_MICRO_UPGRADE_FLAGS,
  MICRO_15_CANONICAL_STRATEGY_ID,
  MICRO_HEALTH_MIN_SCREENING_TRADES,
  MicroSignalCoordinator,
  computeMicroPerformanceAnalytics,
  evaluateMicroHealth,
  generateMicroOptimizationRecommendations,
  validateMicroOptimizationProposal,
  type MicroAnalyticsSignalLog,
} from '../src/micro';
import { MICRO_15_RISK_RULES, evaluateStrictMicro15EmaCross, getStrategyContextProfile } from '../src/utils/strategyContext';
import { resolveStrategyTargetUsd } from '../src/utils/profitLadder';

function makeClosedTrades(count: number, opts?: { mode?: 'PAPER' | 'LIVE'; winRatio?: number; quickSl?: boolean }): ClosedTrade[] {
  const mode = opts?.mode ?? 'PAPER';
  const winRatio = opts?.winRatio ?? 0.6;
  const out: ClosedTrade[] = [];
  const startMs = Date.UTC(2026, 2, 1, 9, 0, 0);

  for (let i = 0; i < count; i += 1) {
    const isWin = (i % 10) / 10 < winRatio;
    const openedAt = startMs + i * 35 * 60_000;
    const holdMs = !isWin && opts?.quickSl ? 2 * 60_000 : 14 * 60_000;
    const closedAt = openedAt + holdMs;
    const pnl = isWin ? 15 : -7.5;
    out.push({
      id: `${mode.toLowerCase()}-t-${i}`,
      symbol: i % 2 === 0 ? 'BTCUSD' : 'ETHUSD',
      side: i % 3 === 0 ? 'SHORT' : 'LONG',
      size: 10,
      entryPrice: 90000,
      exitPrice: isWin ? 90450 : 89750,
      realisedPnl: pnl,
      pnlPercent: isWin ? 0.5 : -0.25,
      openedAt,
      closedAt,
      commission: 0.45,
      source: mode === 'LIVE' ? 'DELTA_FILL' : 'PAPER_SIM',
      reason: isWin ? '$15 MICRO Profit Target' : 'SL Hit (5m Structural)',
      mode,
      strategyMode: '$15 Target · 5m EMA',
      clientOrderId: `cid-${mode}-${i}`,
      marketBias4H: i % 3 === 0 ? 'BEARISH' : 'BULLISH',
      marketStructure1H: 'ALIGNED',
      setup15M: 'PULLBACK',
      confirmation5M: 'EMA_CROSSOVER',
      sqsScore: isWin ? 86 : 68,
    } as ClosedTrade & Record<string, unknown>);
  }
  return out;
}

function makeSynthetic5mHistory(count: number, stepSec = 300): OhlcCandle[] {
  const out: OhlcCandle[] = [];
  const start = 1_735_000_000;
  let px = 85000;
  for (let i = 0; i < count; i += 1) {
    const phase = Math.floor(i / 60) % 3;
    const drift = phase === 0 ? 18 : phase === 1 ? -16 : (i % 2 === 0 ? 8 : -8);
    const open = px;
    const close = Math.max(1000, open + drift);
    out.push({
      time: start + i * stepSec,
      open: +open.toFixed(2),
      high: +((Math.max(open, close) + 25).toFixed(2)),
      low: +((Math.min(open, close) - 25).toFixed(2)),
      close: +close.toFixed(2),
      volume: 1000 + (i % 7) * 140,
    });
    px = close;
  }
  return out;
}

test('MicroPerformanceAnalytics computes reconciled metrics, validated-only missed opportunities & strict Live/Paper separation', () => {
  const paperTrades = makeClosedTrades(12, { mode: 'PAPER', winRatio: 0.7 });
  const liveTrades = makeClosedTrades(4, { mode: 'LIVE', winRatio: 0.25 });
  const allTrades = [...paperTrades, ...liveTrades];

  const logs: MicroAnalyticsSignalLog[] = [
    { symbol: 'BTCUSD', mode: 'PAPER', state: 'QUALIFIED', sqsScore: 86, marketBias4H: 'BULLISH', timestamp: paperTrades[0].openedAt },
    { symbol: 'ETHUSD', mode: 'PAPER', state: 'REJECTED', rejected: true, counterfactualValidatedProfitable: true, timestamp: paperTrades[1].openedAt + 10_000 },
    { symbol: 'ETHUSD', mode: 'PAPER', state: 'REJECTED', rejected: true, counterfactualValidatedProfitable: false, timestamp: paperTrades[2].openedAt + 10_000 },
    { symbol: 'BTCUSD', mode: 'LIVE', state: 'REJECTED', rejected: true, counterfactualValidatedProfitable: true, timestamp: liveTrades[0].openedAt + 10_000 },
  ];

  const paperSummary = computeMicroPerformanceAnalytics({
    environment: 'PAPER',
    closedTrades: allTrades,
    signalLogs: logs,
  });
  const liveSummary = computeMicroPerformanceAnalytics({
    environment: 'LIVE',
    closedTrades: allTrades,
    signalLogs: logs,
  });

  // Strict environment isolation
  assert.equal(paperSummary.environment, 'PAPER');
  assert.equal(paperSummary.canonicalStrategyId, MICRO_15_CANONICAL_STRATEGY_ID);
  assert.equal(paperSummary.dataSourceClassification, 'ACTUAL');
  assert.equal(paperSummary.executedTrades, 12);
  assert.equal(paperSummary.missedOpportunitiesCount, 1); // Only validated PAPER counterfactual counted
  assert.equal(paperSummary.tradingFeesUsd, +(12 * 0.45).toFixed(2));
  assert.equal(paperSummary.mtfBreakdown.by4HBias.length > 0, true);
  assert.equal(paperSummary.byTradingSession.length > 0, true);
  assert.equal(paperSummary.bySqsRange.length > 0, true);

  assert.equal(liveSummary.environment, 'LIVE');
  assert.equal(liveSummary.executedTrades, 4);
  assert.equal(liveSummary.missedOpportunitiesCount, 1);
  assert.notEqual(paperSummary.netRealizedPnlUsd, liveSummary.netRealizedPnlUsd);
});

test('MicroHealthMonitor tags < 30 closed trades as INSUFFICIENT_EVIDENCE and detects degradation >= 30 trades strictly read-only', () => {
  const smallSample = makeClosedTrades(18, { mode: 'PAPER', winRatio: 0.7 });
  const smallSummary = computeMicroPerformanceAnalytics({ environment: 'PAPER', closedTrades: smallSample });
  const smallHealth = evaluateMicroHealth({ environment: 'PAPER', summary: smallSummary, closedTrades: smallSample });

  assert.equal(smallHealth.status, 'INSUFFICIENT_EVIDENCE');
  assert.equal(smallHealth.closedTradesCount, 18);
  assert.equal(smallHealth.minimumScreeningTrades, MICRO_HEALTH_MIN_SCREENING_TRADES);
  assert.equal(smallHealth.statisticallyReliableProof, false);
  assert.equal(smallHealth.readOnly, true);

  // Degraded >= 30 trade sample
  const degradedTrades = makeClosedTrades(34, { mode: 'PAPER', winRatio: 0.25, quickSl: true });
  const degradedSummary = computeMicroPerformanceAnalytics({ environment: 'PAPER', closedTrades: degradedTrades });
  const degradedHealth = evaluateMicroHealth({
    environment: 'PAPER',
    summary: degradedSummary,
    closedTrades: degradedTrades,
  });

  assert.equal(degradedHealth.status, 'DEGRADED');
  assert.equal(degradedHealth.statisticallyReliableProof, false);
  assert.equal(degradedHealth.warnings.some((w) => w.code === 'DECLINING_WIN_RATE'), true);
  assert.equal(degradedHealth.warnings.some((w) => w.code === 'DETERIORATING_PROFIT_FACTOR'), true);
  assert.equal(degradedHealth.warnings.some((w) => w.code === 'EXCESSIVE_SL_HITS'), true);
  assert.equal(degradedHealth.readOnly, true);
});

test('MicroOptimizationAdvisor & MicroValidationService never auto-activate and enforce Paper/OOS/cost safeguards', () => {
  const degradedTrades = makeClosedTrades(35, { mode: 'PAPER', winRatio: 0.3, quickSl: true });
  const summary = computeMicroPerformanceAnalytics({ environment: 'PAPER', closedTrades: degradedTrades });
  const health = evaluateMicroHealth({ environment: 'PAPER', summary, closedTrades: degradedTrades });
  const recs = generateMicroOptimizationRecommendations({ summary, health });

  assert.equal(recs.length > 0, true);
  for (const r of recs) {
    assert.equal(r.autoActivated, false);
    assert.equal(r.requiresExplicitUserApproval, true);
    assert.equal(r.protectedParametersUnchanged, true);
  }

  const history5m = makeSynthetic5mHistory(240);
  const report = validateMicroOptimizationProposal({
    recommendation: recs[0],
    symbol: 'BTCUSD',
    environment: 'PAPER',
    candles5m: history5m,
    closedPaperTradesCount: degradedTrades.length,
  });

  assert.equal(report.dataSourceClassification, 'SIMULATED');
  assert.equal(report.requiresExplicitLiveApproval, true);
  assert.equal(report.approvedForAutoActivation, false);
  assert.equal(report.checks.feeSimulation.included, true);
  assert.equal(report.checks.slippageSimulation.included, true);
  assert.equal(report.checks.paperTradingGate.passed, true);
  assert.equal(report.antiBiasSafeguards.noLookAheadBias, true);
  assert.equal(report.antiBiasSafeguards.noDataLeakage, true);
});

test('Feature flag rollback defaults to disabled/shadow and leaves baseline MICRO_15 rules untouched', () => {
  assert.equal(DEFAULT_MICRO_UPGRADE_FLAGS.microUpgradeEnabled, false);
  assert.equal(DEFAULT_MICRO_UPGRADE_FLAGS.microShadowMode, true);
  assert.equal(resolveStrategyTargetUsd('EMA_9_21_MOMENTUM_5M'), 15);
  assert.equal(getStrategyContextProfile('EMA_9_21_MOMENTUM_5M').requiredGateCount, 3);
  assert.equal(MICRO_15_RISK_RULES.slMinPct, 0.0025);
  assert.equal(MICRO_15_RISK_RULES.slMaxPct, 0.0045);

  const history5m = makeSynthetic5mHistory(40);
  const coord = new MicroSignalCoordinator({ mode: 'LIVE' });
  const disabledEval = coord.evaluateCandidate(
    { symbol: 'BTCUSD', candles5m: history5m, candlesAreClosed: true },
    DEFAULT_MICRO_UPGRADE_FLAGS
  );
  assert.equal(disabledEval.state, 'REJECTED');
  assert.equal(disabledEval.shadowOnly, true);

  // Baseline strict evaluator continues operating deterministically regardless of upgrade flags
  const baselineCross = evaluateStrictMicro15EmaCross(history5m, { useLastClosedBar: true });
  assert.equal(baselineCross.isValid, true);
  assert.equal(typeof baselineCross.summaryReason, 'string');
  assert.equal(MICRO_15_RISK_RULES.max5mCprWidthPct, 0.40);
});
