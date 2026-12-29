import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {
  PAIR_SPECS,
  SUPPORTED_PERP_PAIRS,
} from '../src/utils/pairSpecs';
import { resolveCentralizedServerOrderSize } from '../src/server/serverAutoEngine';
import {
  authorizeCentralTradeExecution,
  getOrCreateReliabilityHub,
  reconcileExchangeState,
} from '../src/server/reliabilityEngine';

const REFERENCE_PRICES: Record<string, number> = {
  BTCUSD: 90000,
  ETHUSD: 3000,
  SOLUSD: 150,
  XRPUSD: 2.2,
  BNBUSD: 600,
  PAXGUSD: 2700,
  DOGEUSD: 0.25,
  ADAUSD: 0.75,
  AVAXUSD: 30,
  SUIUSD: 3.0,
  LINKUSD: 18,
  TONUSD: 5.0,
  LTCUSD: 100,
  NVDAXUSD: 130,
  TSLAXUSD: 320,
  AAPLXUSD: 230,
  AMZNXUSD: 210,
  GOOGLXUSD: 185,
  METAXUSD: 600,
  COINXUSD: 250,
  MSTRBUSD: 350,
};

const STRATEGIES = [
  { id: 'EMA_9_21_MOMENTUM_5M', expected: 50 },
  { id: 'PA_SNIPER_25', expected: 75 },
  { id: 'UNIFIED_MTF_PULLBACK', expected: 100 },
  { id: 'SMC_FVG_SWEEP', expected: 100 },
] as const;

test('ServerAutoEngine: resolveCentralizedServerOrderSize applies 50/75/100/100 defaults across all 21 perpetuals (Paper & Live)', () => {
  assert.equal(SUPPORTED_PERP_PAIRS.length, 21);

  for (const mode of ['PAPER', 'LIVE'] as const) {
    for (const pair of SUPPORTED_PERP_PAIRS) {
      const spec = PAIR_SPECS[pair];
      const markPrice = REFERENCE_PRICES[pair];
      for (const s of STRATEGIES) {
        const res = resolveCentralizedServerOrderSize({
          symbol: pair,
          strategyMode: s.id,
          mode,
          availableMarginUsd: 100_000,
          availableEquityUsd: 100_000,
          markPrice,
          slDistanceUsd: markPrice * 0.01,
          leverage: Math.min(10, spec.maxLeverage),
          maxRiskPerTradePct: 1.0, // $1,000 risk budget permits all 50/75/100/100 defaults
          maxMarginUtilPct: 50,
        });
        assert.equal(res.approved, true, `${mode} ${pair} ${s.id}`);
        assert.equal(res.contracts, s.expected, `${mode} ${pair} ${s.id} expected ${s.expected}`);
        assert.equal(res.defaultRequestedLots, s.expected);
        assert.equal(res.contractMultiplier, spec.contractSize);
        assert.equal(res.coinQty, +(s.expected * spec.contractSize).toFixed(8));
        assert.equal(res.auditEntry.mode, mode);
        assert.equal(res.auditEntry.symbol, pair);
        assert.equal(res.auditEntry.status, 'APPROVED');
      }
    }
  }
});

test('ServerAutoEngine: tight risk budget strictly clamps resolveCentralizedServerOrderSize below strategy default', () => {
  const res = resolveCentralizedServerOrderSize({
    symbol: 'BTCUSD',
    strategyMode: 'SMC_FVG_SWEEP',
    mode: 'LIVE',
    availableMarginUsd: 10_000,
    availableEquityUsd: 1_000,
    markPrice: 90_000,
    slDistanceUsd: 900,
    leverage: 10,
    maxRiskPerTradePct: 0.5, // $5 risk budget -> strictly < 100 cts
    maxMarginUtilPct: 50,
  });
  assert.equal(res.approved, true);
  assert.ok(res.contracts < 100 && res.contracts >= 1);
  assert.equal(res.limitingFactor, 'RISK');
  assert.equal(res.auditEntry.status, 'CLAMPED');
  assert.ok(res.sizingResult.sizingAudit.reasonCodes?.includes('CLAMPED_BY_RISK_LIMIT'));
});

test('ServerAutoEngine: openPositions dynamically deduct margin & exposure across mixed instruments', () => {
  // Equity = $2,000, 50% margin cap = $1,000.
  // Open ETHUSD 100 cts @ $3,000 (mult 0.01 -> 1 ETH -> $3,000 notional -> $300 margin @ 10x)
  // Open SOLUSD 200 cts @ $150   (mult 0.1  -> 20 SOL -> $3,000 notional -> $300 margin @ 10x)
  // Total margin used = $600 -> Remaining margin under 50% cap = $400.
  // New BTCUSD $50 SWING @ $90,000 (mult 0.001 -> $90 notional -> $9 margin/ct @ 10x).
  // Remaining $400 / $9 = 44 cts (clamped from 100 default strictly by MARGIN!).
  // 1) With tight default risk budget on $2,000 equity (0.5% = $10), RISK clamps tighter than MARGIN (44 cts)
  const riskTight = resolveCentralizedServerOrderSize({
    symbol: 'BTCUSD',
    strategyMode: 'UNIFIED_MTF_PULLBACK',
    mode: 'PAPER',
    availableMarginUsd: 1_400,
    availableEquityUsd: 2_000,
    markPrice: 90_000,
    slDistanceUsd: 900,
    leverage: 10,
    maxMarginUtilPct: 50,
    openPositions: [
      { symbol: 'ETHUSD', contracts: 100, entryPrice: 3_000, leverage: 10 },
      { symbol: 'SOLUSD', contracts: 200, entryPrice: 150, leverage: 10 },
    ],
  });
  assert.equal(riskTight.approved, true);
  assert.equal(riskTight.currentMarginUsedUsd, 600);
  assert.equal(riskTight.existingExposureUsd, 6000);
  assert.equal(riskTight.contracts, riskTight.sizingResult.riskContracts);
  assert.ok(riskTight.contracts < 44);
  assert.equal(riskTight.limitingFactor, 'RISK');
  assert.equal(riskTight.auditEntry.status, 'CLAMPED');

  // 2) When remaining margin cap ($800 - $600 = $200 -> 22 cts) is tighter than anti-whipsaw 1% risk (40 cts), MARGIN binds cleanly
  const marginTight = resolveCentralizedServerOrderSize({
    symbol: 'BTCUSD',
    strategyMode: 'UNIFIED_MTF_PULLBACK',
    mode: 'PAPER',
    availableMarginUsd: 1_400,
    availableEquityUsd: 2_000,
    markPrice: 90_000,
    slDistanceUsd: 100,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    maxMarginUtilPct: 40,
    openPositions: [
      { symbol: 'ETHUSD', contracts: 100, entryPrice: 3_000, leverage: 10 },
      { symbol: 'SOLUSD', contracts: 200, entryPrice: 150, leverage: 10 },
    ],
  });
  assert.equal(marginTight.approved, true);
  assert.equal(marginTight.currentMarginUsedUsd, 600);
  assert.equal(marginTight.existingExposureUsd, 6000);
  assert.equal(marginTight.contracts, 22);
  assert.equal(marginTight.limitingFactor, 'MARGIN');
  assert.equal(marginTight.auditEntry.status, 'CLAMPED');
});

test('ServerAutoEngine: fixed_lots override obeys pair-specific request while still enforcing margin safety & LIVE metadata verification', () => {
  // fixed_lots requests 120 cts on BTCUSD; equity $20k permits > 120 risk cts, margin $1,800 @ 50% cap permits 100 cts @ 10x
  const clampedFixed = resolveCentralizedServerOrderSize({
    symbol: 'BTCUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'PAPER',
    lotConfig: {
      capitalAllocationMode: 'fixed_lots',
      lotSizeByPair: { BTCUSD: 120 },
    },
    availableMarginUsd: 1_800,
    availableEquityUsd: 20_000,
    markPrice: 90_000,
    slDistanceUsd: 900,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    maxMarginUtilPct: 50,
  });
  assert.equal(clampedFixed.isFixedLotsOverride, true);
  assert.equal(clampedFixed.defaultRequestedLots, 120);
  assert.equal(clampedFixed.contracts, 100);
  assert.equal(clampedFixed.limitingFactor, 'MARGIN');

  // Same fixed_lots request with tight equity ($1,800) MUST clamp to RISK (< 100 cts)
  const riskClampedFixed = resolveCentralizedServerOrderSize({
    symbol: 'BTCUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'PAPER',
    lotConfig: {
      capitalAllocationMode: 'fixed_lots',
      lotSizeByPair: { BTCUSD: 120 },
    },
    availableMarginUsd: 1_800,
    availableEquityUsd: 1_800,
    markPrice: 90_000,
    slDistanceUsd: 900,
    leverage: 10,
    maxMarginUtilPct: 50,
  });
  assert.equal(riskClampedFixed.limitingFactor, 'RISK');
  assert.ok(riskClampedFixed.contracts < 100 && riskClampedFixed.contracts >= 1);

  // Unknown unverified symbol in LIVE mode fails closed
  const unverifiedLive = resolveCentralizedServerOrderSize({
    symbol: 'FAKEPAIRUSD',
    strategyMode: 'SMC_FVG_SWEEP',
    mode: 'LIVE',
    availableMarginUsd: 50_000,
    availableEquityUsd: 50_000,
    markPrice: 100,
    slDistanceUsd: 1,
    leverage: 10,
  });
  assert.equal(unverifiedLive.approved, false);
  assert.equal(unverifiedLive.contracts, 0);
  assert.equal(unverifiedLive.rejectionCode, 'INVALID_CONTRACT_METADATA');
});

test('Orchestrator: preserveRequestedContracts can NEVER override a lower Risk Engine quantity, while acting as upper bound when smaller', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-central-sizing-'));
  try {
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
    const now = Date.now();
    const strategyId = 'SMC_FVG_SWEEP' as const;
    const candles = Array.from({ length: 60 }, (_, idx) => {
      const tsSec = Math.floor(now / 1000) - (60 - idx) * 300;
      const base = 49_950 + (idx % 5) * 10;
      return {
        time: tsSec,
        open: base,
        high: base + 40,
        low: base - 40,
        close: base + 10,
        volume: 100,
      };
    });

    const baseReq = {
      hub,
      tradeId: 'trade-test-1',
      signalId: 'sig-test-1',
      symbol: 'BTCUSD',
      side: 'LONG' as const,
      strategyId,
      candleCloseTs: now - 5_000,
      maxSignalAgeMs: 90_000,
      mode: 'PAPER' as const,
      callerModule: 'SERVER_AUTO_ENGINE' as const,
      marketData: {
        symbol: 'BTCUSD',
        timeframeSec: 300,
        candles,
        markPrice: 50_000,
        bestBid: 49_999,
        bestAsk: 50_001,
        volume24hUsd: 50_000_000,
        lastTickTimestampMs: now - 1_000,
        nowMs: now,
      },
      conflictGuard: {
        symbol: 'BTCUSD',
        side: 'LONG' as const,
        strategyId,
        signalId: 'sig-test-1',
        activePositions: [],
        pendingOrders: [],
        recentSignalIds: [],
        maxPositionsPerSymbol: 1,
        allowAutoReversal: false,
        actionType: 'NEW_ENTRY' as const,
      },
      riskGuardian: {
        symbol: 'BTCUSD',
        strategyId,
        side: 'LONG' as const,
        entryPrice: 50_000,
        stopLossPrice: 49_450, // $550 SL -> 1% risk on $1,000 ($10) allows only ~16 cts
        accountEquityUsd: 1_000,
        availableMarginUsd: 1_000,
        contractMultiplier: 0.001,
        minContracts: 1,
        leverage: 10,
        maxAllowedLeverage: 20,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
        atr14: 250,
        killSwitchActive: false,
        autoTradeEnabled: true,
        dailyNetPnlUsd: 0,
        consecutiveLosses: 0,
        maxConsecutiveLosses: 2,
        exchangeConnected: true,
        marketDataAgeMs: 1_000,
      },
      capitalExposure: {
        openPositions: [],
        equityUsd: 1_000,
        availableMarginUsd: 1_000,
        btcEthCorrelation: null,
        correlationReliable: false,
        maxExposureUsd: 10_000,
        maxMarginUtilPct: 60,
        maxAggregateStopRiskPct: 10,
      },
      nowMs: now,
    };

    // Even with preserveRequestedContracts: true, 100 requested cts MUST be clamped down to riskValidation.recommendedContracts
    const clampedByRisk = authorizeCentralTradeExecution({
      ...baseReq,
      requestedContracts: 100,
      preserveRequestedContracts: true,
    });
    assert.equal(clampedByRisk.authorized, true, clampedByRisk.reason);
    assert.ok(clampedByRisk.riskValidation && clampedByRisk.riskValidation.recommendedContracts < 100);
    assert.equal(clampedByRisk.approvedContracts, clampedByRisk.riskValidation!.recommendedContracts);

    // Lower requestedContracts (e.g. 5 cts < risk recommended) still acts as upper bound
    const boundedByDefault = authorizeCentralTradeExecution({
      ...baseReq,
      tradeId: 'trade-test-upper',
      signalId: 'sig-test-upper',
      requestedContracts: 5,
      preserveRequestedContracts: true,
      conflictGuard: { ...baseReq.conflictGuard, signalId: 'sig-test-upper' },
    });
    assert.equal(boundedByDefault.authorized, true, boundedByDefault.reason);
    assert.equal(boundedByDefault.approvedContracts, 5);

    // Kill switch still blocks even when preserveRequestedContracts: true
    const killed = authorizeCentralTradeExecution({
      ...baseReq,
      tradeId: 'trade-test-2',
      signalId: 'sig-test-2',
      requestedContracts: 100,
      preserveRequestedContracts: true,
      conflictGuard: { ...baseReq.conflictGuard, signalId: 'sig-test-2' },
      riskGuardian: { ...baseReq.riskGuardian, killSwitchActive: true },
    });
    assert.equal(killed.authorized, false);
    assert.equal(killed.code, 'KILL_SWITCH_ACTIVE');

    // Legacy caller without preserveRequestedContracts keeps riskMaxContracts capping
    const legacy = authorizeCentralTradeExecution({
      ...baseReq,
      tradeId: 'trade-test-3',
      signalId: 'sig-test-3',
      conflictGuard: { ...baseReq.conflictGuard, signalId: 'sig-test-3' },
    });
    assert.equal(legacy.authorized, true, legacy.reason);
    assert.ok(legacy.approvedContracts < 100);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
