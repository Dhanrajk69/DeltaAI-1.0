import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildMarketIntelligenceSnapshot,
  computeMultiFactorStrategyQuality,
} from '../src/server/marketIntelligenceService';
import {
  analyzeMarketWithAi,
  clampAndValidateAdaptiveProposal,
  LOCKED_AI_PERMISSIONS,
} from '../src/server/aiAnalystService';
import { evaluateSmartExecution } from '../src/utils/smartExecutionEngine';
import {
  evaluateStrategyDrift,
  generatePeriodicPerformanceReport,
  runWhatIfSimulation,
  evaluatePortfolioRiskController,
} from '../src/server/strategyDriftMonitor';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

async function main() {
  console.log('\n=== MARKET INTELLIGENCE, AI ANALYST, SMART EXECUTION & DRIFT TESTS ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-intel-'));

  await test('1. Stale market intelligence feed flags isStale=true and blocks trading eligibility', () => {
    const now = 1_700_000_000_000;
    const staleSnap = buildMarketIntelligenceSnapshot({
      symbol: 'BTCUSDT',
      markPrice: 80000,
      bestBid: 79995,
      bestAsk: 80005,
      bidDepthUsd: 200_000,
      askDepthUsd: 200_000,
      sourceTimestampMs: now - 120_000, // 2 mins stale
      nowMs: now,
      maxStaleMs: 60_000,
    });
    assert.equal(staleSnap.isStale, true);
    assert.equal(staleSnap.eligibleForTrading, false);
    assert.equal(staleSnap.liquidations.sourceMode, 'ESTIMATED');

    const observedSnap = buildMarketIntelligenceSnapshot({
      symbol: 'BTCUSDT',
      markPrice: 80000,
      bestBid: 79995,
      bestAsk: 80005,
      bidDepthUsd: 300_000,
      askDepthUsd: 300_000,
      observedLiquidations: [{ side: 'sell', notionalUsd: 42000 }],
      sourceTimestampMs: now - 1500,
      nowMs: now,
    });
    assert.equal(observedSnap.isStale, false);
    assert.equal(observedSnap.eligibleForTrading, true);
    assert.equal(observedSnap.liquidations.sourceMode, 'OBSERVED');
    assert.equal(observedSnap.liquidations.observedPrintCount, 1);
  });

  await test('2. Multi-factor strategy quality ranking never forces entries that failed deterministic gates', () => {
    const now = 1_700_000_000_000;
    const snap = buildMarketIntelligenceSnapshot({
      symbol: 'BTCUSDT',
      markPrice: 80000,
      bestBid: 79998,
      bestAsk: 80002,
      bidDepthUsd: 300_000,
      askDepthUsd: 300_000,
      sourceTimestampMs: now - 1000,
      nowMs: now,
    });
    const ranked = computeMultiFactorStrategyQuality({
      snapshot: snap,
      candidates: [
        {
          strategyId: 'UNIFIED_MTF_PULLBACK',
          label: '$50 Swing',
          deterministicPassed: false,
          deterministicReason: 'ADX below 25',
          regimeFitScore: 30,
          setupConfluenceScore: 30,
        },
        {
          strategyId: 'SMC_FVG_SWEEP',
          label: 'SMC FVG Sweep',
          deterministicPassed: true,
          regimeFitScore: 22,
          setupConfluenceScore: 21,
        },
      ],
    });
    assert.equal(ranked[0].strategyId, 'SMC_FVG_SWEEP');
    const swingRow = ranked.find((r) => r.strategyId === 'UNIFIED_MTF_PULLBACK')!;
    assert.equal(swingRow.blockedByDeterministicGate, true);
    assert.equal(swingRow.eligible, false);
    assert.equal(swingRow.tier, 'BLOCKED');
  });

  await test('3. AI Analyst enforces read-only permissions, bounded adaptive limits, and deterministic offline fallback', async () => {
    const now = Date.now();
    const snap = buildMarketIntelligenceSnapshot({
      symbol: 'BTCUSDT',
      markPrice: 80000,
      bestBid: 79996,
      bestAsk: 80004,
      bidDepthUsd: 250_000,
      askDepthUsd: 240_000,
      sourceTimestampMs: now - 1000,
      nowMs: now,
    });
    const ranked = computeMultiFactorStrategyQuality({
      snapshot: snap,
      candidates: [
        { strategyId: 'SMC_FVG_SWEEP', label: 'SMC FVG Sweep', deterministicPassed: true },
      ],
    });
    const analysis = await analyzeMarketWithAi({
      dataDir: tmpDir,
      snapshot: snap,
      rankedStrategies: ranked,
      apiKey: '', // Force deterministic offline fallback
      requestedMode: 'SHADOW_ADAPTIVE',
    });
    assert.equal(analysis.isFallback, true);
    assert.deepEqual(analysis.permissions, LOCKED_AI_PERMISSIONS);
    assert.ok(analysis.facts.length > 0 && analysis.estimates.length > 0);
    assert.equal(analysis.adaptiveProposal?.applied, false);
    assert.equal(analysis.adaptiveProposal?.shadowLoggedOnly, true);

    const clamped = clampAndValidateAdaptiveProposal(
      { minConfidenceScore: 10, maxSpreadPct: 0.05, rationale: 'Extreme out-of-bounds test' },
      'APPROVED_ADAPTIVE',
      true
    );
    assert.ok(clamped!.rejectedOutOfBounds.length === 2);
    assert.equal(clamped!.clampedValues.minConfidenceScore, 65);
    assert.equal(clamped!.clampedValues.maxSpreadPct, 0.0006);
  });

  await test('4. Smart execution blocks Market fallback when spread/R:R fail and enforces SMC FVG no-chase rule', () => {
    const postOnly = evaluateSmartExecution({
      symbol: 'BTCUSD',
      side: 'LONG',
      referencePrice: 80000,
      bestBid: 79996,
      bestAsk: 80004,
      bidDepthUsd: 250_000,
      askDepthUsd: 250_000,
      orderNotionalUsd: 1000,
      originalSetupValid: true,
      remainingRewardToRisk: 2.2,
      allowMarketFallback: false,
    });
    assert.equal(postOnly.action, 'POST_ONLY_LIMIT');
    assert.equal(postOnly.postOnly, true);

    const wideSpreadBlocked = evaluateSmartExecution({
      symbol: 'BTCUSD',
      side: 'LONG',
      referencePrice: 80000,
      bestBid: 79950,
      bestAsk: 80050, // 0.125% > 0.06% limit
      bidDepthUsd: 250_000,
      askDepthUsd: 250_000,
      orderNotionalUsd: 1000,
      originalSetupValid: true,
      remainingRewardToRisk: 2.2,
      allowMarketFallback: true,
    });
    assert.equal(wideSpreadBlocked.marketFallbackPermitted, false);
    assert.equal(wideSpreadBlocked.action, 'REJECT_EXECUTION');

    const fvgNoChase = evaluateSmartExecution({
      symbol: 'BTCUSD',
      side: 'LONG',
      referencePrice: 80000,
      bestBid: 79996,
      bestAsk: 80004,
      bidDepthUsd: 250_000,
      askDepthUsd: 250_000,
      orderNotionalUsd: 1000,
      originalSetupValid: true,
      remainingRewardToRisk: 2.5,
      isSmcFvgStrategy: true,
      isPriceNearFvgCe: false,
      allowMarketFallback: true,
    });
    assert.equal(fvgNoChase.action, 'REJECT_EXECUTION');
    assert.ok(fvgNoChase.reason.includes('no-chase'));
  });

  await test('5. Strategy drift enforces min sample size (<15), emits deduplicated alerts, and What-If does not mutate live records', () => {
    const smallSample = Array.from({ length: 8 }, (_, i) => ({
      id: `t-${i}`,
      realisedPnl: -10,
      commission: 0.5,
      strategyMode: 'SMC_FVG_SWEEP',
      closedAt: Date.now() - i * 60_000,
    }));
    const ins = evaluateStrategyDrift({
      closedTrades: smallSample,
      strategyId: 'SMC_FVG_SWEEP',
      minSampleSize: 15,
      resetDedupCache: true,
    });
    assert.equal(ins.status, 'INSUFFICIENT_DATA');
    assert.equal(ins.alerts.length, 0);

    const largeLosingSample = Array.from({ length: 18 }, (_, i) => ({
      id: `loss-${i}`,
      realisedPnl: -12,
      commission: 0.5,
      strategyMode: 'SMC_FVG_SWEEP',
      closedAt: Date.now() - i * 60_000,
    }));
    const snapshotBefore = JSON.stringify(largeLosingSample);

    const alertRun1 = evaluateStrategyDrift({
      closedTrades: largeLosingSample,
      strategyId: 'SMC_FVG_SWEEP',
      minSampleSize: 15,
      cooldownMs: 60_000,
      nowMs: 1_700_000_000_000,
      resetDedupCache: true,
    });
    assert.equal(alertRun1.status, 'DRIFT_ALERT');
    assert.ok(alertRun1.alerts.length >= 1);

    // Same cooldown bucket -> deduplicated
    const alertRun2 = evaluateStrategyDrift({
      closedTrades: largeLosingSample,
      strategyId: 'SMC_FVG_SWEEP',
      minSampleSize: 15,
      cooldownMs: 60_000,
      nowMs: 1_700_000_010_000,
    });
    assert.equal(alertRun2.alerts.length, 0);

    const whatIf = runWhatIfSimulation({
      closedTrades: largeLosingSample,
      scenario: { targetUsd: 50, slippageBps: 3, extendedRunnerEnabled: true },
    });
    assert.equal(whatIf.isolatedFromLiveRecords, true);
    assert.equal(JSON.stringify(largeLosingSample), snapshotBefore, 'What-If must never mutate live trade array');

    const report = generatePeriodicPerformanceReport({ period: 'WEEKLY', closedTrades: largeLosingSample });
    assert.equal(report.tradesCount, 18);
    assert.equal(report.insufficientDataNotice, null);
  });

  await test('6. Portfolio Risk Controller blocks daily loss cap, consecutive loss cooldown, and excessive margin utilization', () => {
    const decision = evaluatePortfolioRiskController({
      openPositions: [
        { symbol: 'BTCUSD', side: 'LONG', notionalUsd: 5000, marginUsd: 350 },
        { symbol: 'ETHUSD', side: 'LONG', notionalUsd: 4000, marginUsd: 320 },
      ],
      dailyRealizedPnlUsd: -45,
      equityUsd: 1000,
      consecutiveLosses: 3,
      btcEthCorrelation: 0.91,
    });
    assert.equal(decision.approved, false);
    assert.equal(decision.cooldownActive, true);
    assert.equal(decision.correlationConcentrationWarning, true);
    assert.ok(decision.blockedReasons.length >= 2);
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`ALL ${passed} INTELLIGENCE, EXECUTION & DRIFT TESTS PASSED.\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
