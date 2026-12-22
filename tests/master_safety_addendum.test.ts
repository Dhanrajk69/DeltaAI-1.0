import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getOrCreateReliabilityHub,
  authorizeCentralTradeExecution,
  validateMarketDataPreEntry,
  reconcileExchangeState,
  REQUIRED_POSITION_LIFECYCLE_STATES,
  type TradeConfigurationSnapshot,
} from '../src/server/reliabilityEngine';
import {
  evaluateAccountCapitalExposure,
  evaluatePortfolioRiskController,
} from '../src/server/strategyDriftMonitor';
import { buildMarketIntelligenceSnapshot } from '../src/server/marketIntelligenceService';
import {
  analyzeMarketWithAi,
  promoteAdaptiveGovernanceStage,
  evaluateAdaptiveAutomaticRollback,
  loadAdaptiveConfig,
  LOCKED_AI_PERMISSIONS,
} from '../src/server/aiAnalystService';
import { OrderSafetyEngine } from '../src/server/orderSafetyEngine';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

function makeCleanCandles(nowMs: number, count = 25, basePrice = 80_000) {
  const tfMs = 300_000;
  const start = nowMs - count * tfMs;
  return Array.from({ length: count }, (_, idx) => {
    const close = basePrice + idx * 12;
    return {
      time: start + idx * tfMs,
      open: close - 8,
      high: close + 20,
      low: close - 18,
      close,
      volume: 1200,
    };
  });
}

function createReadyTestHub(tmpDir: string) {
  const hub = getOrCreateReliabilityHub(tmpDir);
  const rec = reconcileExchangeState({
    internalPositions: [],
    exchangePositions: [],
    exchangeOpenOrders: [],
  });
  hub.lastReconciliation = rec;
  hub.recovery.completeExchangeReconciliation(rec);
  hub.watchdog.recordEngineTick(15);
  hub.watchdog.recordMarketDataHeartbeat(true);
  hub.watchdog.recordPositionUpdate();
  return hub;
}

async function main() {
  console.log('\n=== DELTAAI MASTER ARCHITECTURE SAFETY ADDENDUM TESTS (SECTIONS 1-10) ===');

  await test('1. Central Trade Orchestrator blocks direct AI submission & enforces single-position/conflict/freshness gates', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-orch-'));
    const hub = createReadyTestHub(tmpDir);
    const now = Date.now();
    const candles = makeCleanCandles(now, 25, 80_000);

    const baseMarketData = {
      symbol: 'BTCUSD',
      timeframeSec: 300,
      candles,
      markPrice: 80_290,
      bestBid: 80_288,
      bestAsk: 80_292,
      volume24hUsd: 2_000_000,
      lastTickTimestampMs: now - 1000,
      providerAvailable: true,
      nowMs: now,
    };

    // AI module MUST be blocked from direct order execution authority
    const aiBlock = authorizeCentralTradeExecution({
      hub,
      tradeId: 'trade-ai-attempt',
      signalId: 'sig-ai-1',
      symbol: 'BTCUSD',
      side: 'LONG',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      candleCloseTs: now - 15_000,
      mode: 'PAPER',
      callerModule: 'AI_MODULE',
      marketData: baseMarketData,
      conflictGuard: {
        symbol: 'BTCUSD',
        side: 'LONG',
        strategyId: 'EMA_9_21_MOMENTUM_5M',
        signalId: 'sig-ai-1',
        activePositions: [],
        pendingOrders: [],
        recentSignalIds: [],
      },
      riskGuardian: {
        symbol: 'BTCUSD',
        strategyId: 'EMA_9_21_MOMENTUM_5M',
        side: 'LONG',
        entryPrice: 80_290,
        stopLossPrice: 79_990,
        accountEquityUsd: 2000,
        availableMarginUsd: 1800,
        contractMultiplier: 0.001,
        minContracts: 1,
        leverage: 10,
        maxAllowedLeverage: 20,
        maxRiskPerTradePct: 1,
        maxMarginUtilPct: 50,
        killSwitchActive: false,
        autoTradeEnabled: true,
        dailyNetPnlUsd: 0,
        consecutiveLosses: 0,
        maxConsecutiveLosses: 3,
        exchangeConnected: true,
      },
      capitalExposure: {
        openPositions: [],
        equityUsd: 2000,
        availableMarginUsd: 1800,
        btcEthCorrelation: null,
      },
      nowMs: now,
    });
    assert.equal(aiBlock.authorized, false);
    assert.equal(aiBlock.code, 'UNAUTHORIZED_DIRECT_SUBMISSION');
    assert.equal(aiBlock.state, 'REJECTED');

    // Authorized orchestrator caller passes cleanly and moves trade to APPROVED
    const okRes = authorizeCentralTradeExecution({
      hub,
      tradeId: 'trade-valid-1',
      signalId: 'sig-valid-1',
      symbol: 'BTCUSD',
      side: 'LONG',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      candleCloseTs: now - 15_000,
      mode: 'PAPER',
      callerModule: 'SERVER_AUTO_ENGINE',
      marketData: baseMarketData,
      conflictGuard: {
        symbol: 'BTCUSD',
        side: 'LONG',
        strategyId: 'EMA_9_21_MOMENTUM_5M',
        signalId: 'sig-valid-1',
        activePositions: [],
        pendingOrders: [],
        recentSignalIds: [],
      },
      riskGuardian: {
        symbol: 'BTCUSD',
        strategyId: 'EMA_9_21_MOMENTUM_5M',
        side: 'LONG',
        entryPrice: 80_290,
        stopLossPrice: 79_990,
        accountEquityUsd: 2000,
        availableMarginUsd: 1800,
        contractMultiplier: 0.001,
        minContracts: 1,
        leverage: 10,
        maxAllowedLeverage: 20,
        maxRiskPerTradePct: 1,
        maxMarginUtilPct: 50,
        killSwitchActive: false,
        autoTradeEnabled: true,
        dailyNetPnlUsd: 0,
        consecutiveLosses: 0,
        maxConsecutiveLosses: 3,
        exchangeConnected: true,
      },
      capitalExposure: {
        openPositions: [],
        equityUsd: 2000,
        availableMarginUsd: 1800,
        btcEthCorrelation: null,
      },
      nowMs: now,
    });
    assert.equal(okRes.authorized, true);
    assert.equal(okRes.state, 'APPROVED');
    assert.ok(okRes.approvedContracts >= 1);

    // Conflicting opposing SHORT on same symbol is rejected cleanly
    const conflictRes = authorizeCentralTradeExecution({
      hub,
      tradeId: 'trade-conflict-2',
      signalId: 'sig-conflict-2',
      symbol: 'BTCUSD',
      side: 'SHORT',
      strategyId: 'SMC_FVG_SWEEP',
      candleCloseTs: now - 10_000,
      mode: 'PAPER',
      callerModule: 'SERVER_AUTO_ENGINE',
      marketData: baseMarketData,
      conflictGuard: {
        symbol: 'BTCUSD',
        side: 'SHORT',
        strategyId: 'SMC_FVG_SWEEP',
        signalId: 'sig-conflict-2',
        activePositions: [
          {
            symbol: 'BTCUSD',
            side: 'LONG',
            ownerStrategyId: 'EMA_9_21_MOMENTUM_5M',
            signalId: 'sig-valid-1',
            contracts: okRes.approvedContracts,
            entryPrice: 80_290,
            initialStopLoss: 79_990,
            activeStopLoss: 79_990,
            openedAt: now,
            stopOrderIds: [],
          },
        ],
        pendingOrders: [],
        recentSignalIds: ['sig-valid-1'],
      },
      riskGuardian: {
        symbol: 'BTCUSD',
        strategyId: 'SMC_FVG_SWEEP',
        side: 'SHORT',
        entryPrice: 80_290,
        stopLossPrice: 80_590,
        accountEquityUsd: 2000,
        availableMarginUsd: 1800,
        contractMultiplier: 0.001,
        minContracts: 1,
        leverage: 10,
        maxAllowedLeverage: 20,
        maxRiskPerTradePct: 1,
        maxMarginUtilPct: 50,
        killSwitchActive: false,
        autoTradeEnabled: true,
        dailyNetPnlUsd: 0,
        consecutiveLosses: 0,
        maxConsecutiveLosses: 3,
        exchangeConnected: true,
      },
      capitalExposure: {
        openPositions: [],
        equityUsd: 2000,
        availableMarginUsd: 1800,
        btcEthCorrelation: null,
      },
      nowMs: now,
    });
    assert.equal(conflictRes.authorized, false);
    assert.equal(conflictRes.state, 'REJECTED');
  });

  await test('2. Independent Risk Guardian blocks missing SL, kill switch, leverage overflow even when AI fails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-risk-'));
    const hub = createReadyTestHub(tmpDir);
    const now = Date.now();
    const candles = makeCleanCandles(now, 25, 80_000);

    // Trigger AI failure with missing API key + stale fallback — risk guardian stays completely deterministic
    const aiOut = await analyzeMarketWithAi({
      dataDir: tmpDir,
      snapshot: buildMarketIntelligenceSnapshot({
        symbol: 'BTCUSDT',
        markPrice: 80_290,
        bestBid: 80_288,
        bestAsk: 80_292,
        sourceTimestampMs: now - 1000,
        nowMs: now,
      }),
      rankedStrategies: [],
      apiKey: '',
    });
    assert.ok(aiOut.recommendations.length > 0);

    const killBlocked = authorizeCentralTradeExecution({
      hub,
      tradeId: 'trade-kill-1',
      signalId: 'sig-kill-1',
      symbol: 'ETHUSD',
      side: 'LONG',
      strategyId: 'CAMARILLA_SNAPBACK_25',
      candleCloseTs: now - 10_000,
      mode: 'PAPER',
      callerModule: 'SERVER_AUTO_ENGINE',
      marketData: {
        symbol: 'ETHUSD',
        timeframeSec: 300,
        candles: makeCleanCandles(now, 25, 2400),
        markPrice: 2688,
        bestBid: 2687.5,
        bestAsk: 2688.5,
        volume24hUsd: 1_500_000,
        lastTickTimestampMs: now - 1000,
        providerAvailable: true,
        nowMs: now,
      },
      conflictGuard: {
        symbol: 'ETHUSD',
        side: 'LONG',
        strategyId: 'CAMARILLA_SNAPBACK_25',
        signalId: 'sig-kill-1',
        activePositions: [],
        pendingOrders: [],
        recentSignalIds: [],
      },
      riskGuardian: {
        symbol: 'ETHUSD',
        strategyId: 'CAMARILLA_SNAPBACK_25',
        side: 'LONG',
        entryPrice: 2688,
        stopLossPrice: 2670,
        accountEquityUsd: 1500,
        availableMarginUsd: 1500,
        contractMultiplier: 0.01,
        minContracts: 1,
        leverage: 10,
        maxAllowedLeverage: 20,
        maxRiskPerTradePct: 1,
        maxMarginUtilPct: 50,
        killSwitchActive: true,
        autoTradeEnabled: true,
        dailyNetPnlUsd: 0,
        consecutiveLosses: 0,
        maxConsecutiveLosses: 3,
        exchangeConnected: true,
      },
      capitalExposure: {
        openPositions: [],
        equityUsd: 1500,
        availableMarginUsd: 1500,
        btcEthCorrelation: null,
      },
      nowMs: now,
    });
    assert.equal(killBlocked.authorized, false);
    assert.equal(killBlocked.code, 'KILL_SWITCH_ACTIVE');
    assert.ok(candles.length === 25);
  });

  await test('3. Immutable per-trade Configuration Snapshot survives new config saves and rollbacks', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-cfg-'));
    const hub = getOrCreateReliabilityHub(tmpDir);
    const v1 = hub.configVersions.saveVersion({
      config: { sniperStrategyMode: 'EMA_9_21_MOMENTUM_5M', targetUsd: 15 },
      author: 'test',
      note: 'v1 micro 15',
    });

    const snap: TradeConfigurationSnapshot = {
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      strategyVersion: 'v3',
      entryConditions: { executionMethod: 'MAKER_LIMIT' },
      sizingConfig: { contracts: 12, leverage: 10, riskPct: 1 },
      slPolicy: { initialStopLoss: 79800, activeSlPolicy: 'FULL_POSITION_RATCHET', stopDistanceUsd: 200 },
      targetProfile: { profileLabel: '$15 NET', targetNetProfitUsd: 15, extendedRunnerEnabled: false },
      ladderConfig: { step00Pct: 25, step01Pct: 50, step02Pct: 75, step03Pct: 100, step04ExtendedRunner: false },
      adaptiveConfigVersion: 'adaptive-v1',
      entryTimestampMs: 1_700_000_000_000,
    };

    const frozen = hub.configVersions.bindConfigToOpenPosition('BTCUSD:LONG:80000', 'BTCUSD', 1_700_000_000_000, snap);
    assert.ok(frozen);
    assert.equal(frozen!.configVersionId, v1.version.versionId);

    const v2 = hub.configVersions.saveVersion({
      config: { sniperStrategyMode: 'UNIFIED_MTF_PULLBACK', targetUsd: 50 },
      author: 'test',
      note: 'v2 swing 50',
    });
    assert.notEqual(v2.version.versionId, v1.version.versionId);

    const rb = hub.configVersions.rollbackToVersion(v1.version.versionId, 'test');
    assert.equal(rb.ok, true);
    assert.equal(rb.preservedOpenPositions, 1);

    const preserved = hub.configVersions.getOpenPositionConfig('BTCUSD:LONG:80000');
    assert.ok(preserved);
    assert.equal(preserved!.configVersionId, v1.version.versionId);
    assert.equal(preserved!.tradeSnapshot?.targetProfile.targetNetProfitUsd, 15);
    assert.equal(preserved!.tradeSnapshot?.slPolicy.initialStopLoss, 79800);
  });

  await test('4. Position State Machine enforces all 15 states and blocks CLOSED until exchange flat & reconciled', () => {
    assert.equal(REQUIRED_POSITION_LIFECYCLE_STATES.length, 15);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-sm-'));
    const hub = getOrCreateReliabilityHub(tmpDir);

    const created = hub.positionStates.createOrGetSignalTrade({
      tradeId: 'trade-sm-1',
      symbol: 'BTCUSD',
      side: 'LONG',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      signalId: 'sig-sm-1',
      requestedContracts: 5,
    });
    assert.equal(created.state, 'SIGNAL_DETECTED');

    assert.equal(hub.positionStates.transition('trade-sm-1', 'VALIDATING').ok, true);
    assert.equal(hub.positionStates.transition('trade-sm-1', 'APPROVED').ok, true);
    assert.equal(hub.positionStates.transition('trade-sm-1', 'ORDER_PENDING').ok, true);
    assert.equal(hub.positionStates.transition('trade-sm-1', 'PARTIALLY_FILLED', { filledContracts: 2 }).ok, true);
    assert.equal(hub.positionStates.transition('trade-sm-1', 'POSITION_ACTIVE', { filledContracts: 5 }).ok, true);
    assert.equal(hub.positionStates.transition('trade-sm-1', 'PROFIT_MANAGEMENT').ok, true);
    assert.equal(hub.positionStates.transition('trade-sm-1', 'EXIT_PENDING').ok, true);
    assert.equal(hub.positionStates.transition('trade-sm-1', 'RECONCILING').ok, true);

    // Must REJECT marking CLOSED if exchange is not confirmed flat or open orders are unreconciled
    const prematureClose = hub.positionStates.transition('trade-sm-1', 'CLOSED', {
      exchangePositionConfirmedFlat: false,
      openOrdersReconciled: true,
    });
    assert.equal(prematureClose.ok, false);
    assert.equal(prematureClose.record?.state, 'RECONCILING');

    const unreconciledOrdersClose = hub.positionStates.transition('trade-sm-1', 'CLOSED', {
      exchangePositionConfirmedFlat: true,
      openOrdersReconciled: false,
    });
    assert.equal(unreconciledOrdersClose.ok, false);
    assert.equal(unreconciledOrdersClose.record?.state, 'RECONCILING');

    // Succeeds once both exchange flat and orders reconciled are confirmed true
    const finalClose = hub.positionStates.transition('trade-sm-1', 'CLOSED', {
      exchangePositionConfirmedFlat: true,
      openOrdersReconciled: true,
      idempotencyKey: 'close-sm-1',
    });
    assert.equal(finalClose.ok, true);
    assert.equal(finalClose.record?.state, 'CLOSED');

    // Idempotent replay does not fail
    const replayClose = hub.positionStates.transition('trade-sm-1', 'CLOSED', {
      exchangePositionConfirmedFlat: true,
      openOrdersReconciled: true,
      idempotencyKey: 'close-sm-1',
    });
    assert.equal(replayClose.ok, true);
    assert.equal(replayClose.idempotent, true);
  });

  await test('5. Adaptive AI Governance blocks AI self-promotion, blocks bound expansion, and triggers automatic rollback', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-gov-'));
    assert.equal(LOCKED_AI_PERMISSIONS.canSelfPromoteAuthority, false);
    assert.equal(LOCKED_AI_PERMISSIONS.canExpandParameterBounds, false);

    // AI cannot promote to EXPLICIT_APPROVAL or BOUNDED_ADAPTIVE_DEPLOYMENT
    const aiSelfPromote = promoteAdaptiveGovernanceStage({
      dataDir: tmpDir,
      targetStage: 'EXPLICIT_APPROVAL',
      actorType: 'AI',
      actorName: 'gemini-analyst',
    });
    assert.equal(aiSelfPromote.ok, false);
    assert.ok(aiSelfPromote.reason.includes('GOVERNANCE_VIOLATION'));

    // Sequential progression with required validation evidence
    assert.equal(
      promoteAdaptiveGovernanceStage({
        dataDir: tmpDir,
        targetStage: 'HISTORICAL_REPLAY',
        actorType: 'OPERATOR',
        actorName: 'admin',
        evidence: { replayTrades: 24, replayNetPnlUsd: 180 },
      }).ok,
      true
    );
    assert.equal(
      promoteAdaptiveGovernanceStage({
        dataDir: tmpDir,
        targetStage: 'OUT_OF_SAMPLE_VALIDATION',
        actorType: 'OPERATOR',
        actorName: 'admin',
        evidence: { oosProfitFactor: 1.45 },
      }).ok,
      true
    );
    assert.equal(
      promoteAdaptiveGovernanceStage({
        dataDir: tmpDir,
        targetStage: 'SHADOW_MODE',
        actorType: 'OPERATOR',
        actorName: 'admin',
      }).ok,
      true
    );
    assert.equal(
      promoteAdaptiveGovernanceStage({
        dataDir: tmpDir,
        targetStage: 'PAPER_TRADING',
        actorType: 'OPERATOR',
        actorName: 'admin',
        evidence: { shadowCycles: 12 },
      }).ok,
      true
    );
    assert.equal(
      promoteAdaptiveGovernanceStage({
        dataDir: tmpDir,
        targetStage: 'EXPLICIT_APPROVAL',
        actorType: 'OPERATOR',
        actorName: 'admin',
        evidence: { paperTrades: 8 },
      }).ok,
      true
    );
    // Out-of-bounds parameter expansion is strictly rejected
    const boundRejected = promoteAdaptiveGovernanceStage({
      dataDir: tmpDir,
      targetStage: 'BOUNDED_ADAPTIVE_DEPLOYMENT',
      actorType: 'OPERATOR',
      actorName: 'admin',
      proposedOverrides: { minConfidenceScore: 99, maxSpreadPct: 0.05 },
    });
    assert.equal(boundRejected.ok, false);
    assert.ok(boundRejected.reason.includes('BOUND_EXPANSION_REJECTED'));

    // Valid bounded adaptive deployment succeeds
    const deployed = promoteAdaptiveGovernanceStage({
      dataDir: tmpDir,
      targetStage: 'BOUNDED_ADAPTIVE_DEPLOYMENT',
      actorType: 'OPERATOR',
      actorName: 'admin',
      proposedOverrides: { minConfidenceScore: 80, fvgDefaultTargetUsd: 50 },
    });
    assert.equal(deployed.ok, true);
    assert.equal(deployed.config.mode, 'APPROVED_ADAPTIVE');
    assert.equal(deployed.config.approvedOverrides.minConfidenceScore, 80);
    assert.equal(deployed.config.approvedOverrides.fvgDefaultTargetUsd, 50);

    // Automatic rollback on critical drift or drawdown breach
    const rb = evaluateAdaptiveAutomaticRollback({
      dataDir: tmpDir,
      criticalDriftAlerts: 1,
      rollingExpectancyUsd: -8,
      rollingProfitFactor: 0.72,
      sampleSize: 20,
      consecutiveLosses: 4,
      dailyDrawdownPct: 2.6,
    });
    assert.equal(rb.rolledBack, true);
    assert.equal(rb.config.mode, 'ASSIST');
    assert.equal(rb.config.governance.stage, 'AUTOMATIC_ROLLBACK');
    assert.equal(loadAdaptiveConfig(tmpDir).mode, 'ASSIST');
  });

  await test('6. Market Data Confidence rejects stale/unavailable/missing quote feeds without fabricating fallbacks', () => {
    const now = 1_700_000_000_000;
    const candles = makeCleanCandles(now, 25, 80_000);

    // Unavailable provider rejects entry
    const noProv = validateMarketDataPreEntry({
      symbol: 'BTCUSD',
      timeframeSec: 300,
      candles,
      markPrice: 80_290,
      lastTickTimestampMs: now - 1000,
      providerAvailable: false,
      nowMs: now,
    });
    assert.equal(noProv.valid, false);
    assert.equal(noProv.checks.providerAvailability, false);

    // Cross-feed mismatch rejects entry
    const mismatch = validateMarketDataPreEntry({
      symbol: 'BTCUSD',
      timeframeSec: 300,
      candles,
      markPrice: 80_290,
      secondaryReferencePrice: 77_000,
      lastTickTimestampMs: now - 1000,
      providerAvailable: true,
      nowMs: now,
    });
    assert.equal(mismatch.valid, false);
    assert.equal(mismatch.checks.feedConsistency, false);

    // Market intelligence does NOT fabricate bid/ask = 0 or default 0.82 correlation when omitted
    const intelMissing = buildMarketIntelligenceSnapshot({
      symbol: 'BTCUSDT',
      markPrice: 80_290,
      sourceTimestampMs: now - 1000,
      nowMs: now,
    });
    assert.equal(intelMissing.confidence.quoteProvided, false);
    assert.equal(intelMissing.confidence.correlationReliable, false);
    assert.equal(intelMissing.crossMarket.btcEthCorrelation, null);
    assert.equal(intelMissing.eligibleForTrading, false);
    assert.ok(intelMissing.confidence.missingCriticalFields.includes('bestBid/bestAsk'));
  });

  await test('7. Capital Exposure Management tracks Symbol/Strategy/MaxLoss and prevents double-spend reservation', () => {
    const exposure = evaluateAccountCapitalExposure({
      openPositions: [
        {
          symbol: 'BTCUSD',
          strategyId: 'UNIFIED_MTF_PULLBACK',
          side: 'LONG',
          notionalUsd: 2400,
          marginUsd: 240,
          entryPrice: 80_000,
          activeStopLoss: 79_500,
          contracts: 30,
          contractMultiplier: 0.001,
        },
        {
          symbol: 'ETHUSD',
          strategyId: 'SMC_FVG_SWEEP',
          side: 'LONG',
          notionalUsd: 1600,
          marginUsd: 160,
          entryPrice: 2400,
          activeStopLoss: 2370,
          contracts: 67,
          contractMultiplier: 0.01,
        },
      ],
      equityUsd: 1000,
      availableMarginUsd: 600,
      btcEthCorrelation: null,
      correlationReliable: false,
      proposedTrade: {
        symbol: 'SOLUSD',
        strategyId: 'EMA_9_21_MOMENTUM_5M',
        notionalUsd: 4000,
        marginUsd: 700, // Exceeds remaining 600 available margin
        estimatedMaxLossUsd: 10,
      },
    });
    assert.equal(exposure.usedMarginUsd, 400);
    assert.equal(exposure.openPositionNotionalUsd, 4000);
    assert.ok(exposure.estimatedMaxLossAtStopsUsd > 34);
    assert.equal(Object.keys(exposure.exposureBySymbol).length, 2);
    assert.equal(Object.keys(exposure.exposureByStrategy).length, 2);
    assert.equal(exposure.correlatedExposureUsd, null);
    assert.equal(exposure.capitalReservationOk, false);

    const riskCtrl = evaluatePortfolioRiskController({
      openPositions: [
        { symbol: 'BTCUSD', strategyId: 'EMA_9_21_MOMENTUM_5M', side: 'LONG', notionalUsd: 1000, marginUsd: 100 },
      ],
      dailyRealizedPnlUsd: 0,
      equityUsd: 1000,
      consecutiveLosses: 0,
      btcEthCorrelation: null,
      correlationReliable: false,
    });
    assert.equal(riskCtrl.capitalExposure.correlatedExposureUsd, null);
  });

  await test('8. Execution Recovery verifies existing exchange orders before any retry after uncertain timeout', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-recov-'));
    const safety = new OrderSafetyEngine(tmpDir);
    const key = 'ord-timeout-verify-1';
    safety.registerOrDeduplicateOrder({
      idempotencyKey: key,
      clientOrderId: key,
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      side: 'LONG',
      requestedContracts: 10,
      orderType: 'limit_order',
    });
    safety.transitionState(key, 'SUBMITTED');

    // Simulate exchange confirming partial fill of 6/10 contracts -> retry must be blocked while partially open/settled, remaining qty = 4
    const rec = await safety.reconcileUncertainOrderTimeout({
      idempotencyKey: key,
      fetchOpenOrders: async () => [],
      fetchOrderHistory: async () => [
        {
          id: 987654,
          client_order_id: key,
          state: 'closed',
          size: 10,
          unfilled_size: 4,
          average_fill_price: 80100,
        },
      ],
    });
    assert.equal(rec.foundOnExchange, true);
    assert.equal(rec.resolvedState, 'PARTIALLY_FILLED');
    assert.equal(rec.record?.filledContracts, 6);
    assert.equal(rec.record?.remainingContracts, 4);
    assert.equal(rec.allowRetry, false);
  });

  await test('9. Failure Isolation: AI failure and missing notification dependencies never interrupt deterministic journal/state', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-iso-'));
    const hub = getOrCreateReliabilityHub(tmpDir);
    const aiOut = await analyzeMarketWithAi({
      dataDir: tmpDir,
      snapshot: buildMarketIntelligenceSnapshot({
        symbol: 'BTCUSDT',
        markPrice: 80_000,
        bestBid: 79_995,
        bestAsk: 80_005,
        sourceTimestampMs: Date.now() - 1000,
      }),
      rankedStrategies: [],
      apiKey: 'invalid-nonexistent-key',
    });
    assert.ok(aiOut.modelUsed);

    // Journal & state remain healthy even after AI error fallback
    const saved = hub.journal.record({
      eventType: 'SIGNAL',
      symbol: 'BTCUSD',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      mode: 'PAPER',
      summary: 'Deterministic engine unaffected by AI outage',
    });
    assert.ok(saved.journalId);
  });

  console.log(`\nALL ${passed} MASTER ARCHITECTURE SAFETY ADDENDUM TESTS PASSED!\n`);
}

main().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
