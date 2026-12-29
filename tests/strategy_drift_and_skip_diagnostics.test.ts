import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ClosedTrade } from '../src/types';
import {
  buildStrategyScorecards,
  compareBacktestVsLive,
  type BacktestBaselineInput,
} from '../src/utils/strategyDriftComparison';
import {
  deriveLiveExecutionReadiness,
  normalizeSkipCategory,
  summarizeSkipReasons,
} from '../src/utils/skipReasonDiagnostics';

function makeClosedTrade(overrides: Partial<ClosedTrade> & Record<string, any> = {}): ClosedTrade {
  const id = overrides.id || `tr-${Math.random().toString(36).slice(2, 8)}`;
  const closedAt = overrides.closedAt ?? Date.now();
  const mode = overrides.mode ?? 'LIVE';
  return {
    id,
    symbol: 'BTCUSD',
    side: 'LONG',
    entryPrice: 90000,
    exitPrice: 90500,
    size: 10,
    realisedPnl: 12.5,
    netPnlUsd: 12.5,
    feesUsd: 1.2,
    openedAt: closedAt - 180_000,
    closedAt,
    durationSec: 180,
    exitReason: 'TP_HIT',
    mode,
    strategyType: '$15_MICRO',
    ...overrides,
  } as ClosedTrade;
}

test('buildStrategyScorecards isolates LIVE vs PAPER and computes accurate stats & sample confidence', () => {
  const liveWins = Array.from({ length: 12 }, (_, idx) =>
    makeClosedTrade({
      id: `lw-${idx}`,
      symbol: 'BTCUSDT',
      netPnlUsd: 10,
      realisedPnl: 10,
      feesUsd: 1,
      mode: 'LIVE',
      strategyType: '$15_MICRO',
      closedAt: 1_700_000_000_000 + idx * 60_000,
    })
  );
  const liveLosses = Array.from({ length: 4 }, (_, idx) =>
    makeClosedTrade({
      id: `ll-${idx}`,
      symbol: 'BTCUSD',
      netPnlUsd: -5,
      realisedPnl: -5,
      feesUsd: 1,
      mode: 'LIVE',
      strategyType: 'MICRO_15',
      closedAt: 1_700_001_000_000 + idx * 60_000,
    })
  );
  const liveScratch = makeClosedTrade({
    id: 'ls-0',
    symbol: 'BTCUSD',
    netPnlUsd: 0.1,
    realisedPnl: 0.1,
    feesUsd: 0.2,
    mode: 'LIVE',
    strategyType: '$15_MICRO',
  });
  const paperNoise = Array.from({ length: 20 }, (_, idx) =>
    makeClosedTrade({
      id: `p-${idx}`,
      symbol: 'BTCUSD',
      netPnlUsd: -50,
      realisedPnl: -50,
      mode: 'PAPER',
      strategyType: 'MICRO_15',
    })
  );

  const scorecards = buildStrategyScorecards(
    [...liveWins, ...liveLosses, liveScratch, ...paperNoise],
    'LIVE',
    'BTCUSD'
  );
  const microRow = scorecards.find((r) => r.strategyKey === 'EMA_9_21_MOMENTUM_5M');
  assert.ok(microRow, 'Micro row should exist');
  assert.equal(microRow.tradesCount, 17);
  assert.equal(microRow.wins, 12);
  assert.equal(microRow.losses, 4);
  assert.equal(microRow.scratches, 1);
  assert.equal(microRow.winRatePct, 75.0);
  assert.equal(microRow.netPnlUsd, 100.1);
  assert.equal(microRow.profitFactor, 6.0);
  assert.equal(microRow.sampleConfidence, 'DEVELOPING');
  assert.equal(microRow.driftStatus, 'HEALTHY');
});

test('compareBacktestVsLive flags INSUFFICIENT_SAMPLE under 15 trades and SIGNIFICANT_DRIFT when live edge breaks down', () => {
  const backtest: BacktestBaselineInput = {
    symbol: 'BTCUSD',
    timeframe: '5m',
    days: 14,
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    totalTrades: 30,
    wins: 20,
    losses: 10,
    winRatePct: 66.7,
    profitFactor: 2.1,
    netProfitUsd: 180,
    maxDrawdownPct: 4.5,
    maxDrawdownUsd: 45,
    totalFeesUsd: 15,
    totalGstUsd: 2.7,
    totalSlippageUsd: 6,
    expectancyUsd: 6.0,
  };

  const smallSample = Array.from({ length: 5 }, (_, i) =>
    makeClosedTrade({ id: `s-${i}`, netPnlUsd: 5, realisedPnl: 5, tradingMode: 'LIVE' })
  );
  const insufficient = compareBacktestVsLive({
    backtest,
    closedTrades: smallSample,
    tradingMode: 'LIVE',
  });
  assert.equal(insufficient.calibrationStatus, 'INSUFFICIENT_SAMPLE');

  const degradedTrades = Array.from({ length: 18 }, (_, i) =>
    makeClosedTrade({
      id: `d-${i}`,
      symbol: 'BTCUSD',
      netPnlUsd: i < 6 ? 8 : -7,
      realisedPnl: i < 6 ? 8 : -7,
      feesUsd: 2.5,
      tradingMode: 'LIVE',
      strategyType: '$15_MICRO',
      closedAt: 1_700_000_000_000 + i * 60_000,
    })
  );
  const drift = compareBacktestVsLive({
    backtest,
    closedTrades: degradedTrades,
    tradingMode: 'LIVE',
  });
  assert.equal(drift.calibrationStatus, 'SIGNIFICANT_DRIFT');
  assert.ok(drift.winRateDeltaPp < -12);
  assert.ok(drift.feeDragDeltaUsd > 0.35);
  assert.ok(drift.advisoryFindings.length >= 2);
});

test('deriveLiveExecutionReadiness enforces deterministic safety guard precedence', () => {
  const killBlocked = deriveLiveExecutionReadiness({
    symbol: 'BTCUSD',
    isAutoPilotArmed: true,
    killSwitchActive: true,
    threeSlLocked: true,
    hasOpenPosition: true,
    entriesAuthorized: false,
  });
  assert.equal(killBlocked.category, 'KILL_SWITCH');
  assert.equal(killBlocked.severity, 'BLOCK');

  const guardBlocked = deriveLiveExecutionReadiness({
    symbol: 'ETHUSD',
    isAutoPilotArmed: true,
    killSwitchActive: false,
    threeSlLocked: false,
    hasOpenPosition: false,
    entriesAuthorized: false,
    engineBlockReason: 'Engine heartbeat stale',
  });
  assert.equal(guardBlocked.category, 'SAFE_TRADING_GUARD');
  assert.equal(guardBlocked.detail, 'Engine heartbeat stale');

  const inPos = deriveLiveExecutionReadiness({
    symbol: 'SOLUSD',
    isAutoPilotArmed: true,
    killSwitchActive: false,
    threeSlLocked: false,
    hasOpenPosition: true,
    entriesAuthorized: true,
  });
  assert.equal(inPos.state, 'IN_POSITION');

  const ready = deriveLiveExecutionReadiness({
    symbol: 'BTCUSD',
    isAutoPilotArmed: true,
    killSwitchActive: false,
    threeSlLocked: false,
    hasOpenPosition: false,
    entriesAuthorized: true,
    marketDataStatus: 'HEALTHY',
    allGatesPassed: true,
  });
  assert.equal(ready.state, 'READY');
});

test('summarizeSkipReasons aggregates and ranks blocker categories accurately', () => {
  assert.equal(normalizeSkipCategory('BLOCKED [ANTI-CHOP] 3/3 hourly trades reached'), 'Anti-Chop Hourly Cap');
  assert.equal(normalizeSkipCategory('BLOCKED: Safe Trading Guard paused entries'), 'Safe Trading Guard');

  const buckets = summarizeSkipReasons([
    { type: 'BLOCKED', message: 'Anti-chop 3/3 cap hit on BTCUSD', timestamp: 100 },
    { type: 'BLOCKED', message: 'Anti-chop cap active on ETHUSD', timestamp: 300 },
    { type: 'EXECUTED', message: 'Order filled cleanly', timestamp: 400 },
    { status: 'BLOCKED_GATE', blockedReason: 'Post-SL cooldown 9m remaining', ts: 250 },
  ]);

  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].category, 'Anti-Chop Hourly Cap');
  assert.equal(buckets[0].count, 2);
  assert.equal(buckets[0].latestTimestamp, 300);
  assert.equal(buckets[1].category, 'Post-SL Cooldown');
  assert.equal(buckets[1].count, 1);
});
