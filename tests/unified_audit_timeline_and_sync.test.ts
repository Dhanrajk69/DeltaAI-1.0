import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnifiedAuditTimeline,
  evaluateCombinedExchangeSyncHealth,
  type OptionStrategyLockState,
} from '../src/utils/unifiedAuditTimeline';
import { isOptionContractSymbol } from '../src/utils/optionPnlSanitizer';
import { reconcileExchangeState } from '../src/server/reliabilityEngine';
import type { ClosedTrade, OptionsTradeDnaRecord, Position } from '../src/types';

test('buildUnifiedAuditTimeline merges Futures & Options chronologically with strict PAPER vs LIVE isolation', () => {
  const closedTrades = [
    {
      id: 'trd-live-fut-1',
      mode: 'LIVE',
      symbol: 'BTCUSDT',
      side: 'LONG',
      size: 10,
      entryPrice: 64000,
      exitPrice: 64850,
      realisedPnl: 8.5,
      pnlPercent: 2.1,
      openedAt: 1_700_000_000_000,
      closedAt: 1_700_000_300_000,
      reason: 'RATCHET_SL',
      initialStopLoss: 63500,
      activeStopLoss: 64700,
    },
    {
      id: 'trd-paper-fut-1',
      mode: 'PAPER',
      symbol: 'ETHUSDT',
      side: 'SHORT',
      size: 5,
      entryPrice: 3200,
      exitPrice: 3150,
      realisedPnl: 4.2,
      pnlPercent: 1.5,
      openedAt: 1_700_000_100_000,
      closedAt: 1_700_000_400_000,
      reason: 'TP1',
      initialStopLoss: 3250,
      activeStopLoss: 3200,
    },
  ] as unknown as ClosedTrade[];

  const optionsDnaRecords: OptionsTradeDnaRecord[] = [
    {
      dnaId: 'dna-live-ic-1',
      strategyGroupId: 'grp-live-ic-1',
      mode: 'LIVE',
      underlying: 'BTC',
      strategyName: 'Iron Condor',
      expiry: '270126',
      expiryMode: '2-DTE',
      lifecycleState: 'CLOSED',
      openedAt: 1_700_000_350_000,
      closedAt: 1_700_000_500_000,
      entrySpot: 64200,
      exitSpot: 64350,
      maxPossibleNetProfitUsd: 24,
      targetBasis: 'PCT_OF_MAX_PROFIT',
      configuredTargetPct: 50,
      configuredTargetUsd: 12,
      partialFillsCount: 0,
      grossRealizedPnlUsd: 14.5,
      totalFeesAndGstUsd: 1.25,
      realizedNetPnlUsd: 13.25,
      roiPctOfMargin: 4.2,
      triggerReason: 'PROFIT_TARGET_50PCT',
      recoveryTriggered: false,
      legs: [
        {
          symbol: 'C-BTC-66000-270126',
          type: 'CALL',
          action: 'SELL',
          strike: 66000,
          contracts: 2,
          contractValue: 0.001,
          entryFillPrice: 180,
          exitFillPrice: 90,
          entryFeeUsd: 0.3,
          exitFeeUsd: 0.3,
          slippageUsd: 0,
          partialFillOccurred: false,
        },
        {
          symbol: 'P-BTC-62000-270126',
          type: 'PUT',
          action: 'SELL',
          strike: 62000,
          contracts: 2,
          contractValue: 0.001,
          entryFillPrice: 170,
          exitFillPrice: 85,
          entryFeeUsd: 0.3,
          exitFeeUsd: 0.35,
          slippageUsd: 0,
          partialFillOccurred: false,
        },
      ],
      volatilityRegime: 'NORMAL',
      configSnapshot: {},
    },
    {
      dnaId: 'dna-paper-ic-1',
      strategyGroupId: 'grp-paper-ic-1',
      mode: 'PAPER',
      underlying: 'ETH',
      strategyName: 'Iron Condor',
      expiry: '270126',
      expiryMode: '2-DTE',
      lifecycleState: 'POSITION_ACTIVE',
      openedAt: 1_700_000_600_000,
      closedAt: null,
      entrySpot: 3200,
      exitSpot: null,
      maxPossibleNetProfitUsd: 18,
      targetBasis: 'PCT_OF_MAX_PROFIT',
      configuredTargetPct: 50,
      configuredTargetUsd: 9,
      partialFillsCount: 0,
      grossRealizedPnlUsd: 0,
      totalFeesAndGstUsd: 0.5,
      realizedNetPnlUsd: 0,
      roiPctOfMargin: 0,
      triggerReason: null,
      recoveryTriggered: false,
      legs: [],
      volatilityRegime: 'LOW',
      configSnapshot: {},
    },
  ];

  const timelineLive = buildUnifiedAuditTimeline({
    mode: 'LIVE',
    closedTrades,
    orderSafetyOrders: [
      {
        idempotencyKey: 'key-live-1',
        clientOrderId: 'cl-live-1',
        exchangeOrderId: '88001122',
        symbol: 'BTCUSDT',
        mode: 'LIVE',
        side: 'buy',
        requestedContracts: 10,
        filledContracts: 10,
        avgFillPrice: 64000,
        state: 'FILLED',
        strategyId: 'SNIPER_MICRO',
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_010_000,
      },
      {
        idempotencyKey: 'key-paper-1',
        symbol: 'ETHUSDT',
        mode: 'PAPER',
        side: 'sell',
        requestedContracts: 5,
        filledContracts: 5,
        state: 'FILLED',
        updatedAtMs: 1_700_000_200_000,
      },
    ],
    journalRows: [
      {
        journalId: 'j-live-ratchet',
        timestampMs: 1_700_000_250_000,
        timestampUtc: '2026-01-01 00:04:10 UTC',
        eventType: 'TRAILING_STOP_UPDATED',
        symbol: 'BTCUSDT',
        strategyId: 'SNIPER_MICRO',
        side: 'LONG',
        mode: 'LIVE',
        initialStopLoss: 63500,
        activeStopLoss: 64700,
        summary: 'Ratchet SL tightened to +$700 profit lock',
      },
    ],
    optionsDnaRecords,
    optionsAuditLogs: [
      {
        id: 'opt-block-1',
        timestamp: 1_700_000_550_000,
        type: 'RISK_TRIGGER',
        title: 'Spread Guard Blocked Iron Condor',
        description: 'Bid/Ask spread 1.9% exceeded 1.5% limit on ETH options chain.',
        mode: 'LIVE',
      },
    ],
  });

  // Strict LIVE isolation: no PAPER entries leaked
  assert.equal(timelineLive.every((e) => e.mode === 'LIVE'), true);
  assert.equal(timelineLive.some((e) => e.symbol.includes('ETHUSDT')), false);
  assert.equal(timelineLive.some((e) => e.id.includes('dna-paper')), false);

  // Descending chronological order
  assert.equal(timelineLive[0].id, 'optlog-opt-block-1');
  assert.equal(timelineLive[0].domain, 'OPTIONS');
  assert.equal(timelineLive[0].actionSpec?.actionId, 'REFRESH_OPTIONS_CHAIN');

  // Options DNA settled entry preserves SL: NONE (null stop fields) and fee/pnl
  const optSettled = timelineLive.find((e) => e.id === 'dna-dna-live-ic-1-closed');
  assert.ok(optSettled);
  assert.equal(optSettled.domain, 'OPTIONS');
  assert.equal(optSettled.initialStopLoss, null);
  assert.equal(optSettled.activeStopLoss, null);
  assert.equal(optSettled.netPnlUsd, 13.25);

  // Closed Futures trade preserves Initial SL vs Active Ratchet SL
  const futClosed = timelineLive.find((e) => e.id === 'trd-trd-live-fut-1');
  assert.ok(futClosed);
  assert.equal(futClosed.domain, 'FUTURES');
  assert.equal(futClosed.initialStopLoss, 63500);
  assert.equal(futClosed.activeStopLoss, 64700);
  assert.equal(futClosed.netPnlUsd, 8.5);
});

test('evaluateCombinedExchangeSyncHealth flags RECOVERY_REQUIRED and DESYNC cleanly without cross-domain interference', () => {
  const recoveryLock: OptionStrategyLockState = {
    status: 'LOCKED',
    lifecycleState: 'RECOVERY_REQUIRED',
    mode: 'LIVE',
    underlying: 'BTC',
    strategyGroupId: 'grp-rec-99',
    activeStrategyName: 'Iron Condor',
    lastError: '1 of 4 legs failed close order due to transient margin lock.',
    legs: [
      { symbol: 'C-BTC-65000-270126', orderedQty: 2, filledQty: 2, status: 'FILLED' },
    ],
  };

  const healthRecovery = evaluateCombinedExchangeSyncHealth({
    mode: 'LIVE',
    reconciliation: {
      status: 'CLEAN',
      internalPositionCount: 1,
      exchangePositionCount: 1,
      protectiveStopCount: 1,
      discrepancies: [],
    },
    futuresPositions: [
      { symbol: 'BTCUSDT' } as Position,
    ],
    optionsLocks: [recoveryLock],
    exchangeOptionLegs: [{ symbol: 'C-BTC-65000-270126', contracts: 2, side: 'short' }],
  });

  assert.equal(healthRecovery.futures.status, 'CLEAN');
  assert.equal(healthRecovery.options.status, 'RECOVERY_REQUIRED');
  assert.equal(healthRecovery.options.recoveryRequired, true);
  assert.equal(healthRecovery.overallState, 'ACTION_REQUIRED');
  assert.equal(healthRecovery.blockers[0].actionId, 'RETRY_OPTIONS_EXIT');
  assert.deepEqual(healthRecovery.options.residualSymbols, ['C-BTC-65000-270126']);

  // Untracked option legs on exchange without local lock -> DESYNC (LIVE)
  const healthDesync = evaluateCombinedExchangeSyncHealth({
    mode: 'LIVE',
    reconciliation: { status: 'CLEAN', discrepancies: [], exchangePositionCount: 0, protectiveStopCount: 0 },
    optionsLocks: [],
    exchangeOptionLegs: [{ symbol: 'P-ETH-3100-270126', contracts: 4 }],
  });
  assert.equal(healthDesync.options.status, 'DESYNC');
  assert.equal(healthDesync.blockers[0].code, 'OPTIONS_UNTRACKED_EXCHANGE_LEGS');
  assert.equal(healthDesync.blockers[0].actionId, 'RECONCILE_EXCHANGE');
});

test('Futures reconciliation excludes Option contracts so live Iron Condor legs never trigger false Futures pauses', () => {
  const mixedExchangePositions = [
    { symbol: 'BTCUSDT', side: 'LONG' as const, contracts: 5, entryPrice: 64000 },
    { symbol: 'C-BTC-66000-270126', side: 'SHORT' as const, contracts: 2, entryPrice: 120 },
    { symbol: 'P-BTC-62000-270126', side: 'SHORT' as const, contracts: 2, entryPrice: 115 },
  ];
  const futuresOnlyExchangePositions = mixedExchangePositions.filter(
    (p) => !isOptionContractSymbol(p.symbol)
  );
  assert.equal(futuresOnlyExchangePositions.length, 1);

  const rec = reconcileExchangeState({
    internalPositions: [
      {
        symbol: 'BTCUSDT',
        side: 'LONG',
        contracts: 5,
        entryPrice: 64000,
        initialStopLoss: 63500,
        activeStopLoss: 63500,
        highestStageReached: 0,
        ownerStrategyId: 'SNIPER_MICRO',
      },
    ],
    exchangePositions: futuresOnlyExchangePositions,
    exchangeOpenOrders: [
      {
        orderId: 'sl-1',
        symbol: 'BTCUSDT',
        side: 'sell',
        size: 5,
        reduceOnly: true,
        stopPrice: 63500,
        state: 'open',
      },
    ],
    exchangeReachable: true,
  });

  assert.equal(rec.status, 'CLEAN');
  assert.equal(rec.discrepancies.length, 0);
  assert.equal(rec.newEntriesPaused, false);
});
