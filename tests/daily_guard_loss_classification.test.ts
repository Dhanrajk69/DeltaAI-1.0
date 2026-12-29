import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  aggregateTradeLifecycles,
  classifyCompletedTradeOutcome,
  computeNetRealizedPnl,
  computeNetRealizedPnlBreakdown,
  processLiveExchangeFills,
} from '../src/utils/dailyGuardLossClassifier.ts';
import { PaperDailyGuardService } from '../src/server/dailyGuardService.ts';
import { evaluateDailyRiskLockout } from '../src/utils/dailyRiskLockout.ts';
import {
  evaluateFinalExecutionAuthorization,
  type FinalExecutionAuthorizationInput,
} from '../src/utils/finalExecutionAuthorization.ts';
import {
  mergePairExecutionAuthorization,
  type ModeDailyGuardSummary,
} from '../src/utils/pairExecutionDiagnostics.ts';
import {
  resetPaperDailyGuardLocalStorage,
  readDailyGuardCounter,
  writeDailyGuardCounter,
} from '../src/utils/modeStorage.ts';

const NOW_UTC_MS = Date.UTC(2026, 11, 27, 14, 0, 0);
const TODAY_UTC = '2026-12-27';

function createTempService(archivedTrades: any[] = []): {
  service: PaperDailyGuardService;
  cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-loss-cls-'));
  const filePath = path.join(tmpDir, 'paper-daily-guard.json');
  const service = new PaperDailyGuardService({
    filePath,
    loadArchivedPaperTrades: () => archivedTrades,
  });
  return {
    service,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function makeAuthInput(
  overrides: Partial<FinalExecutionAuthorizationInput> = {}
): FinalExecutionAuthorizationInput {
  return {
    signalId: 'sig-btcusd-1',
    pair: 'BTCUSD',
    mode: 'PAPER',
    strategy: 'EMA_9_21_MOMENTUM_5M',
    selectedStrategy: 'EMA_9_21_MOMENTUM_5M',
    signalStrategy: 'EMA_9_21_MOMENTUM_5M',
    nowMs: NOW_UTC_MS,
    visibleGatesPassed: true,
    tiApproved: true,
    autoModeEnabled: true,
    killSwitchActive: false,
    dailyGuardBlocked: false,
    dailyGuardResetInProgress: false,
    dailyGuardCounter: { label: 'PAPER Daily Trades', current: 0, limit: 3 },
    riskApproved: true,
    signalTimestampMs: NOW_UTC_MS - 5_000,
    signalExpiresAtMs: NOW_UTC_MS + 60_000,
    marketDataFresh: true,
    marketDataAgeMs: 1_000,
    maxMarketDataAgeMs: 90_000,
    exchangeConnected: true,
    hasOpenPosition: false,
    hasPendingOrder: false,
    reconciliationRequired: false,
    cooldownActive: false,
    duplicateLocked: false,
    conflictBlocked: false,
    ...overrides,
  };
}

test('1. Profitable Ratchet SL exit does NOT increase daily losses (PAPER, LIVE, and UI)', () => {
  // Pure classifier check + preserves RATCHET_SL reason
  const breakdown = computeNetRealizedPnlBreakdown({
    grossPnl: 4.5,
    fees: 0.8,
    fundingCosts: 0,
  });
  assert.equal(breakdown.netRealizedPnl, 3.7);
  const cls = classifyCompletedTradeOutcome({
    isLifecycleComplete: true,
    netRealizedPnl: breakdown.netRealizedPnl,
    exitReason: 'RATCHET_SL',
  });
  assert.equal(cls.outcome, 'WIN');
  assert.equal(cls.countsAsDailyLoss, false);
  assert.equal(cls.resetsConsecutiveStreak, true);
  assert.equal(cls.preservedExitReason, 'RATCHET_SL');

  // PAPER service check
  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade(
      { id: 't-ratchet-1', symbol: 'BTCUSD', timestamp: NOW_UTC_MS - 60_000 },
      NOW_UTC_MS
    );
    const snap = service.recordClosedOutcome(
      {
        id: 'o-ratchet-1',
        tradeGroupId: 'pos-ratchet-1',
        symbol: 'BTCUSD',
        grossPnl: 4.5,
        fees: 0.8,
        pnl: 3.7,
        reason: 'RATCHET_SL (Locked Profit Stop Hit)',
        timestamp: NOW_UTC_MS - 10_000,
        isLifecycleComplete: true,
      },
      NOW_UTC_MS
    );
    assert.equal(snap.tradesToday, 1);
    assert.equal(snap.lossesToday, 0);
    assert.equal(snap.dailyLosses, 0);
    assert.equal(snap.consecutiveLosses, 0);
    assert.equal(snap.isLossStreakLocked, false);
    assert.equal(snap.isLocked, false);

    // LIVE fills engine check
    const liveRes = processLiveExchangeFills({
      rawFills: [
        {
          id: 'fill-live-ratchet-1',
          product_symbol: 'BTCUSD',
          realized_pnl: 4.5,
          commission: 0.8,
          reason: 'RATCHET_SL',
          created_at: new Date(NOW_UTC_MS - 5_000).toISOString(),
        },
      ],
      openPerpSymbols: new Set(),
      normalizePair: (s) => s.toUpperCase(),
      processedFillIds: [],
      todayUtcDate: TODAY_UTC,
      dailyLossesUtcDate: TODAY_UTC,
      dailyLosses: 0,
      consecutiveSlCount: 1, // Previous loss streak should be reset by net profit!
      nowMs: NOW_UTC_MS,
    });
    assert.equal(liveRes.dailyLosses, 0);
    assert.equal(liveRes.consecutiveSlCount, 0);
    assert.equal(liveRes.finalizedLifecycles[0]?.classification.preservedExitReason, 'RATCHET_SL');
  } finally {
    cleanup();
  }
});

test('2. Losing Ratchet SL exit (negative net realized P&L) increases daily losses', () => {
  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade(
      { id: 't-ratchet-loss', symbol: 'ETHUSD', timestamp: NOW_UTC_MS - 60_000 },
      NOW_UTC_MS
    );
    const snap = service.recordClosedOutcome(
      {
        id: 'o-ratchet-loss',
        tradeGroupId: 'pos-ratchet-loss',
        symbol: 'ETHUSD',
        grossPnl: -1.5,
        fees: 0.4,
        reason: 'RATCHET_SL',
        timestamp: NOW_UTC_MS - 5_000,
        isLifecycleComplete: true,
      },
      NOW_UTC_MS
    );
    assert.equal(snap.lossesToday, 1);
    assert.equal(snap.dailyLosses, 1);
    assert.equal(snap.consecutiveLosses, 1);
  } finally {
    cleanup();
  }
});

test('3. Profitable trailing stop exit does NOT increase daily losses', () => {
  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade(
      { id: 't-trail-win', symbol: 'SOLUSD', timestamp: NOW_UTC_MS - 60_000 },
      NOW_UTC_MS
    );
    const snap = service.recordClosedOutcome(
      {
        id: 'o-trail-win',
        symbol: 'SOLUSD',
        grossPnl: 12.0,
        fees: 1.1,
        fundingCosts: 0.15,
        reason: 'TRAILING_STOP Triggered',
        timestamp: NOW_UTC_MS - 5_000,
        isLifecycleComplete: true,
      },
      NOW_UTC_MS
    );
    assert.equal(snap.lossesToday, 0);
    assert.equal(snap.consecutiveLosses, 0);
    assert.equal(snap.todayRealisedPnl, 10.75);
  } finally {
    cleanup();
  }
});

test('4. Losing trailing stop exit (negative net P&L) increases daily losses', () => {
  const liveRes = processLiveExchangeFills({
    rawFills: [
      {
        id: 'fill-trail-loss',
        product_symbol: 'ETHUSD',
        realized_pnl: -2.2,
        commission: 0.5,
        reason: 'TRAILING_STOP',
        created_at: new Date(NOW_UTC_MS - 5_000).toISOString(),
      },
    ],
    openPerpSymbols: new Set(),
    normalizePair: (s) => s.toUpperCase(),
    processedFillIds: [],
    todayUtcDate: TODAY_UTC,
    dailyLossesUtcDate: TODAY_UTC,
    dailyLosses: 0,
    consecutiveSlCount: 0,
    nowMs: NOW_UTC_MS,
  });
  assert.equal(liveRes.dailyLosses, 1);
  assert.equal(liveRes.consecutiveSlCount, 1);
});

test('5. Initial stop-loss with negative net realized P&L increases daily losses', () => {
  const cls = classifyCompletedTradeOutcome({
    isLifecycleComplete: true,
    netRealizedPnl: computeNetRealizedPnl({ grossPnl: -14.2, fees: 0.8 }),
    exitReason: 'INITIAL_SL',
  });
  assert.equal(cls.countsAsDailyLoss, true);
  assert.equal(cls.outcome, 'LOSS');
});

test('6. Manual close with negative net P&L increases daily losses; positive manual close does not', () => {
  const lockout = evaluateDailyRiskLockout({
    nowMs: NOW_UTC_MS,
    trades: [
      {
        id: 'manual-win',
        closedAt: NOW_UTC_MS - 30_000,
        grossPnl: 6.0,
        fees: 0.6,
        reason: 'Manual Close',
      },
      {
        id: 'manual-loss',
        closedAt: NOW_UTC_MS - 10_000,
        grossPnl: -4.0,
        fees: 0.5,
        reason: 'Manual Close',
      },
    ],
  });
  assert.equal(lockout.lossesToday, 1);
  assert.equal(lockout.dailyLosses, 1);
  assert.equal(lockout.consecutiveLosses, 1);
});

test('7. Gross profit with negative net realized P&L (fees + funding > gross) counts as daily loss', () => {
  const net = computeNetRealizedPnl({
    grossPnl: 1.0,
    fees: 0.8,
    fundingCosts: 0.4,
    otherCosts: 0.1,
  });
  assert.equal(net, -0.3);

  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade(
      { id: 't-fee-flip', symbol: 'BTCUSD', timestamp: NOW_UTC_MS - 60_000 },
      NOW_UTC_MS
    );
    const snap = service.recordClosedOutcome(
      {
        id: 'o-fee-flip',
        symbol: 'BTCUSD',
        grossPnl: 1.0,
        fees: 0.8,
        fundingCosts: 0.4,
        otherCosts: 0.1,
        reason: 'RATCHET_SL',
        timestamp: NOW_UTC_MS - 5_000,
        isLifecycleComplete: true,
      },
      NOW_UTC_MS
    );
    assert.equal(snap.lossesToday, 1);
    assert.equal(snap.consecutiveLosses, 1);
    assert.equal(snap.todayRealisedPnl, -0.3);
  } finally {
    cleanup();
  }
});

test('8. Break-even exit (netRealizedPnl === 0 after fees/funding) does NOT count as loss and leaves streak unchanged', () => {
  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade({ id: 't-1', symbol: 'BTCUSD', timestamp: NOW_UTC_MS - 120_000 }, NOW_UTC_MS);
    service.recordClosedOutcome(
      {
        id: 'o-1-loss',
        symbol: 'BTCUSD',
        grossPnl: -10.0,
        fees: 0.5,
        reason: 'INITIAL_SL',
        timestamp: NOW_UTC_MS - 90_000,
      },
      NOW_UTC_MS
    );
    service.recordExecutedTrade({ id: 't-2', symbol: 'BTCUSD', timestamp: NOW_UTC_MS - 60_000 }, NOW_UTC_MS);
    const snap = service.recordClosedOutcome(
      {
        id: 'o-2-be',
        symbol: 'BTCUSD',
        grossPnl: 0.8,
        fees: 0.6,
        fundingCosts: 0.2,
        reason: 'BREAK_EVEN_SL',
        timestamp: NOW_UTC_MS - 10_000,
      },
      NOW_UTC_MS
    );
    assert.equal(snap.lossesToday, 1);
    assert.equal(snap.consecutiveLosses, 1); // Unchanged on exact 0.00 break-even!
    assert.equal(snap.isLocked, false);

    // LIVE break-even preserves streak as well
    const liveBe = processLiveExchangeFills({
      rawFills: [
        {
          id: 'fill-live-be',
          product_symbol: 'ETHUSD',
          realized_pnl: 0.5,
          commission: 0.5,
          reason: 'RATCHET_SL',
          created_at: new Date(NOW_UTC_MS - 2_000).toISOString(),
        },
      ],
      openPerpSymbols: new Set(),
      normalizePair: (s) => s.toUpperCase(),
      processedFillIds: [],
      todayUtcDate: TODAY_UTC,
      dailyLossesUtcDate: TODAY_UTC,
      dailyLosses: 1,
      consecutiveSlCount: 1,
      nowMs: NOW_UTC_MS,
    });
    assert.equal(liveBe.dailyLosses, 1);
    assert.equal(liveBe.consecutiveSlCount, 1);
  } finally {
    cleanup();
  }
});

test('9. Partial TP + profitable runner closes lifecycle cleanly with ZERO daily loss', () => {
  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade({ id: 't-part-win', symbol: 'BTCUSD', timestamp: NOW_UTC_MS - 90_000 }, NOW_UTC_MS);
    service.recordClosedOutcome(
      {
        id: 'leg-tp1',
        tradeGroupId: 'grp-part-win',
        symbol: 'BTCUSD',
        grossPnl: 8.0,
        fees: 0.4,
        isPartial: true,
        isLifecycleComplete: false,
        reason: 'TP1',
        timestamp: NOW_UTC_MS - 60_000,
      },
      NOW_UTC_MS
    );
    const snap = service.recordClosedOutcome(
      {
        id: 'leg-runner',
        tradeGroupId: 'grp-part-win',
        symbol: 'BTCUSD',
        grossPnl: 6.0,
        fees: 0.4,
        isPartial: false,
        isFinalClose: true,
        isLifecycleComplete: true,
        reason: 'RATCHET_SL',
        timestamp: NOW_UTC_MS - 10_000,
      },
      NOW_UTC_MS
    );
    assert.equal(snap.lossesToday, 0);
    assert.equal(snap.consecutiveLosses, 0);
    assert.equal(snap.todayRealisedPnl, 13.2);
  } finally {
    cleanup();
  }
});

test('10. Partial TP (+5.00) + losing runner (-2.00) - fees/funding (0.75) = +2.25 net -> NOT a loss; net loss -> IS a loss', () => {
  const lifecycles = aggregateTradeLifecycles([
    {
      id: 'leg-1a',
      tradeGroupId: 'grp-mixed-win',
      symbol: 'ETHUSD',
      grossPnl: 5.0,
      fees: 0.35,
      isPartial: true,
      isLifecycleComplete: false,
      reason: 'TP1',
      timestamp: NOW_UTC_MS - 40_000,
    },
    {
      id: 'leg-1b',
      tradeGroupId: 'grp-mixed-win',
      symbol: 'ETHUSD',
      grossPnl: -2.0,
      fees: 0.25,
      fundingCosts: 0.15,
      isPartial: false,
      isFinalClose: true,
      isLifecycleComplete: true,
      reason: 'TRAILING_STOP',
      timestamp: NOW_UTC_MS - 20_000,
    },
    {
      id: 'leg-2a',
      tradeGroupId: 'grp-mixed-loss',
      symbol: 'SOLUSD',
      grossPnl: 1.5,
      fees: 0.4,
      isPartial: true,
      isLifecycleComplete: false,
      reason: 'TP1',
      timestamp: NOW_UTC_MS - 15_000,
    },
    {
      id: 'leg-2b',
      tradeGroupId: 'grp-mixed-loss',
      symbol: 'SOLUSD',
      grossPnl: -3.0,
      fees: 0.4,
      fundingCosts: 0.2,
      isPartial: false,
      isFinalClose: true,
      isLifecycleComplete: true,
      reason: 'TRAILING_STOP',
      timestamp: NOW_UTC_MS - 5_000,
    },
  ]);

  const mixedWin = lifecycles.find((l) => l.tradeGroupId === 'grp-mixed-win')!;
  const mixedLoss = lifecycles.find((l) => l.tradeGroupId === 'grp-mixed-loss')!;
  assert.equal(mixedWin.netRealizedPnl, 2.25);
  assert.equal(mixedWin.classification.countsAsDailyLoss, false);
  assert.equal(mixedLoss.netRealizedPnl, -2.5);
  assert.equal(mixedLoss.classification.countsAsDailyLoss, true);

  // Also test chronological accumulation in LIVE exchange fill engine across partial + runner
  const liveRes = processLiveExchangeFills({
    rawFills: [
      {
        id: 'live-tp1',
        tradeGroupId: 'live-grp-1',
        product_symbol: 'ETHUSD',
        realized_pnl: 5.0,
        commission: 0.35,
        isPartial: true,
        isLifecycleComplete: false,
        reason: 'TP1',
        created_at: new Date(NOW_UTC_MS - 30_000).toISOString(),
      },
      {
        id: 'live-runner',
        tradeGroupId: 'live-grp-1',
        product_symbol: 'ETHUSD',
        realized_pnl: -2.0,
        commission: 0.25,
        realized_funding: -0.15,
        isFinalClose: true,
        isLifecycleComplete: true,
        reason: 'RATCHET_SL',
        created_at: new Date(NOW_UTC_MS - 10_000).toISOString(),
      },
    ],
    openPerpSymbols: new Set(),
    normalizePair: (s) => s.toUpperCase(),
    processedFillIds: [],
    todayUtcDate: TODAY_UTC,
    dailyLossesUtcDate: TODAY_UTC,
    dailyLosses: 0,
    consecutiveSlCount: 0,
    nowMs: NOW_UTC_MS,
  });
  assert.equal(liveRes.dailyLosses, 0);
  assert.equal(liveRes.consecutiveSlCount, 0);
});

test('11. Duplicate fill events do NOT increment daily losses twice (PAPER & LIVE)', () => {
  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade({ id: 't-dup', symbol: 'BTCUSD', timestamp: NOW_UTC_MS - 60_000 }, NOW_UTC_MS);
    const snap1 = service.recordClosedOutcome(
      {
        id: 'o-dup-1',
        eventId: 'evt-dup-100',
        fillId: 'fill-dup-100',
        tradeGroupId: 'grp-dup',
        symbol: 'BTCUSD',
        grossPnl: -12.0,
        fees: 0.6,
        reason: 'INITIAL_SL',
        timestamp: NOW_UTC_MS - 10_000,
      },
      NOW_UTC_MS
    );
    const snap2 = service.recordClosedOutcome(
      {
        id: 'o-dup-1-retry',
        eventId: 'evt-dup-100',
        fillId: 'fill-dup-100',
        tradeGroupId: 'grp-dup',
        symbol: 'BTCUSD',
        grossPnl: -12.0,
        fees: 0.6,
        reason: 'INITIAL_SL',
        timestamp: NOW_UTC_MS - 9_000,
      },
      NOW_UTC_MS
    );
    assert.equal(snap1.lossesToday, 1);
    assert.equal(snap2.lossesToday, 1);
    assert.equal(snap2.consecutiveLosses, 1);

    const liveFirst = processLiveExchangeFills({
      rawFills: [
        {
          id: 'fill-999',
          product_symbol: 'BTCUSD',
          realized_pnl: -14.0,
          commission: 0.8,
          reason: 'INITIAL_SL',
          created_at: new Date(NOW_UTC_MS - 5_000).toISOString(),
        },
      ],
      openPerpSymbols: new Set(),
      normalizePair: (s) => s.toUpperCase(),
      processedFillIds: [],
      todayUtcDate: TODAY_UTC,
      dailyLossesUtcDate: TODAY_UTC,
      dailyLosses: 0,
      consecutiveSlCount: 0,
      nowMs: NOW_UTC_MS,
    });
    const liveDup = processLiveExchangeFills({
      rawFills: [
        {
          id: 'fill-999',
          product_symbol: 'BTCUSD',
          realized_pnl: -14.0,
          commission: 0.8,
          reason: 'INITIAL_SL',
          created_at: new Date(NOW_UTC_MS - 5_000).toISOString(),
        },
      ],
      openPerpSymbols: new Set(),
      normalizePair: (s) => s.toUpperCase(),
      processedFillIds: liveFirst.processedFillIds,
      lastProcessedFillId: liveFirst.lastProcessedFillId,
      todayUtcDate: TODAY_UTC,
      dailyLossesUtcDate: liveFirst.dailyLossesUtcDate,
      dailyLosses: liveFirst.dailyLosses,
      consecutiveSlCount: liveFirst.consecutiveSlCount,
      nowMs: NOW_UTC_MS,
    });
    assert.equal(liveFirst.dailyLosses, 1);
    assert.equal(liveDup.dailyLosses, 1);
    assert.equal(liveDup.consecutiveSlCount, 1);
  } finally {
    cleanup();
  }
});

test('12. Open positions (incomplete lifecycle or open perp symbol) do NOT increment daily loss', () => {
  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade({ id: 't-open', symbol: 'ETHUSD', timestamp: NOW_UTC_MS - 50_000 }, NOW_UTC_MS);
    const snap = service.recordClosedOutcome(
      {
        id: 'partial-only',
        tradeGroupId: 'grp-still-open',
        symbol: 'ETHUSD',
        grossPnl: -3.0,
        fees: 0.3,
        isPartial: true,
        isLifecycleComplete: false,
        reason: 'PARTIAL_SCALE',
        timestamp: NOW_UTC_MS - 5_000,
      },
      NOW_UTC_MS
    );
    assert.equal(snap.lossesToday, 0);
    assert.equal(snap.consecutiveLosses, 0);

    // LIVE fill while ETHUSD position is still open must stay pending, not finalized
    const liveOpen = processLiveExchangeFills({
      rawFills: [
        {
          id: 'fill-open-1',
          product_symbol: 'ETHUSD',
          realized_pnl: -2.0,
          commission: 0.2,
          isPartial: true,
          isLifecycleComplete: false,
          created_at: new Date(NOW_UTC_MS - 5_000).toISOString(),
        },
      ],
      openPerpSymbols: new Set(['ETHUSD']),
      normalizePair: (s) => s.toUpperCase(),
      processedFillIds: [],
      todayUtcDate: TODAY_UTC,
      dailyLossesUtcDate: TODAY_UTC,
      dailyLosses: 0,
      consecutiveSlCount: 0,
      nowMs: NOW_UTC_MS,
    });
    assert.equal(liveOpen.dailyLosses, 0);
    assert.equal(liveOpen.finalizedLifecycles.length, 0);
  } finally {
    cleanup();
  }
});

test('13. Paper reset preserves clean 0/3 & 0/2 counts and post-reset profitable Ratchet SL stays at 0/2', () => {
  const preResetTrades = [
    {
      id: 'old-loss-1',
      mode: 'PAPER',
      closedAt: NOW_UTC_MS - 3600_000,
      grossPnl: -14.0,
      fees: 0.8,
      reason: 'INITIAL_SL',
    },
    {
      id: 'old-loss-2',
      mode: 'PAPER',
      closedAt: NOW_UTC_MS - 1800_000,
      grossPnl: -14.0,
      fees: 0.8,
      reason: 'INITIAL_SL',
    },
  ];
  const { service, cleanup } = createTempService(preResetTrades);
  try {
    const before = service.getSnapshot(NOW_UTC_MS);
    assert.equal(before.lossesToday, 2);
    assert.equal(before.isLocked, true);

    const resetAt = NOW_UTC_MS + 1_000;
    const afterReset = service.resetAtomic(resetAt, resetAt);
    assert.equal(afterReset.tradesToday, 0);
    assert.equal(afterReset.lossesToday, 0);
    assert.equal(afterReset.dailyLosses, 0);
    assert.equal(afterReset.isLocked, false);

    // Post-reset profitable Ratchet SL
    service.recordExecutedTrade({ id: 'post-reset-t1', symbol: 'BTCUSD', timestamp: resetAt + 5_000 }, resetAt + 5_000);
    const afterRatchet = service.recordClosedOutcome(
      {
        id: 'post-reset-o1',
        symbol: 'BTCUSD',
        grossPnl: 5.0,
        fees: 0.6,
        reason: 'RATCHET_SL',
        timestamp: resetAt + 20_000,
      },
      resetAt + 20_000
    );
    assert.equal(afterRatchet.tradesToday, 1);
    assert.equal(afterRatchet.lossesToday, 0);
    assert.equal(afterRatchet.isLocked, false);
  } finally {
    cleanup();
  }
});

test('14. Paper and Live Daily Guard counters remain strictly isolated', () => {
  const storage = new Map<string, string>();
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
    },
    dispatchEvent: () => true,
  };
  try {
    const today = TODAY_UTC;
    writeDailyGuardCounter('dailyTrades', 'PAPER', today, 2);
    writeDailyGuardCounter('dailyLosses', 'PAPER', today, 1);
    writeDailyGuardCounter('dailyTrades', 'LIVE', today, 1);
    writeDailyGuardCounter('dailyLosses', 'LIVE', today, 2);

    resetPaperDailyGuardLocalStorage(today);
    assert.equal(readDailyGuardCounter('dailyTrades', 'PAPER', today), 0);
    assert.equal(readDailyGuardCounter('dailyLosses', 'PAPER', today), 0);
    assert.equal(readDailyGuardCounter('dailyTrades', 'LIVE', today), 1);
    assert.equal(readDailyGuardCounter('dailyLosses', 'LIVE', today), 2);
  } finally {
    (globalThis as any).window = prevWindow;
  }
});

test('15. UI (evaluateDailyRiskLockout) and Auto-Pilot (mergePairExecutionAuthorization) report identical counts & readiness', () => {
  const trades = [
    {
      id: 'ui-1',
      closedAt: NOW_UTC_MS - 100_000,
      grossPnl: 4.5,
      fees: 0.8,
      reason: 'RATCHET_SL',
    },
    {
      id: 'ui-2',
      closedAt: NOW_UTC_MS - 50_000,
      grossPnl: -10.0,
      fees: 0.5,
      reason: 'INITIAL_SL',
    },
  ];
  const lockout = evaluateDailyRiskLockout({ trades, nowMs: NOW_UTC_MS });
  assert.equal(lockout.tradesToday, 2);
  assert.equal(lockout.lossesToday, 1);
  assert.equal(lockout.dailyLosses, 1);
  assert.equal(lockout.consecutiveLosses, 1);
  assert.equal(lockout.isLocked, false);

  const guardSummary: ModeDailyGuardSummary = {
    mode: 'PAPER',
    utcDate: lockout.utcDateKey,
    tradesToday: lockout.tradesToday,
    maxDailyTrades: lockout.maxDailyTrades,
    remainingTrades: lockout.remainingTrades,
    lossesToday: lockout.lossesToday,
    dailyLosses: lockout.dailyLosses,
    maxDailyLosses: lockout.maxDailyLosses,
    consecutiveLosses: lockout.consecutiveLosses,
    maxConsecutiveLosses: lockout.maxConsecutiveLosses,
    isDailyCapReached: lockout.isDailyCapReached,
    isLossStreakLocked: lockout.isLossStreakLocked,
    isDrawdownLocked: false,
    isKillSwitchActive: false,
    isLocked: lockout.isLocked,
    resetInProgress: false,
    lockType: lockout.lockType,
    lockReason: lockout.lockReason,
    resetsInLabel: lockout.resetsInLabel,
    dailyDrawdownPct: null,
    maxDailyDrawdownPct: null,
  };
  const finalAuth = evaluateFinalExecutionAuthorization(
    makeAuthInput({
      dailyGuardBlocked: guardSummary.isLocked,
      dailyGuardCounter: {
        label: 'PAPER Daily Trades',
        current: guardSummary.tradesToday,
        limit: guardSummary.maxDailyTrades,
      },
    })
  );
  const merged = mergePairExecutionAuthorization({
    symbol: 'BTCUSD',
    mode: 'PAPER',
    armed: true,
    diagnosticState: 'READY',
    primaryBlocker: 'NONE',
    reason: 'All checks passed',
    riskValidationStatus: 'CLEAR',
    executionReadiness: 'READY',
    uncertainOrder: false,
    cooldownRemainingSec: 0,
    dataHealth: 'HEALTHY',
    dailyGuard: guardSummary,
    finalAuth,
  });
  assert.equal(merged.finalAuthorization, 'READY_TO_EXECUTE');
  assert.equal(merged.dailyGuardLocked, false);
  assert.match(merged.dailyGuardSummary, /Losses 1\/2/);
  assert.match(merged.dailyGuardSummary, /PAPER Trades 2\/3/);
});

test('16. Preserves 3/3 daily trade cap, 2/2 daily loss limit, UTC day rollover, and audit exit reasons', () => {
  const { service, cleanup } = createTempService();
  try {
    service.recordExecutedTrade({ id: 't1', symbol: 'BTCUSD', timestamp: NOW_UTC_MS - 300_000 }, NOW_UTC_MS);
    service.recordClosedOutcome(
      { id: 'o1', symbol: 'BTCUSD', grossPnl: -10.0, fees: 0.5, reason: 'INITIAL_SL', timestamp: NOW_UTC_MS - 250_000 },
      NOW_UTC_MS
    );
    service.recordExecutedTrade({ id: 't2', symbol: 'ETHUSD', timestamp: NOW_UTC_MS - 200_000 }, NOW_UTC_MS);
    service.recordClosedOutcome(
      { id: 'o2', symbol: 'ETHUSD', grossPnl: 4.5, fees: 0.8, reason: 'RATCHET_SL', timestamp: NOW_UTC_MS - 150_000 },
      NOW_UTC_MS
    );
    // Win resets streak, NOT daily loss count — second daily loss later hits 2/2 daily loss limit!
    service.recordExecutedTrade({ id: 't3', symbol: 'SOLUSD', timestamp: NOW_UTC_MS - 100_000 }, NOW_UTC_MS);
    const snap = service.recordClosedOutcome(
      { id: 'o3', symbol: 'SOLUSD', grossPnl: -8.0, fees: 0.4, reason: 'TRAILING_STOP', timestamp: NOW_UTC_MS - 50_000 },
      NOW_UTC_MS
    );
    assert.equal(snap.tradesToday, 3);
    assert.equal(snap.lossesToday, 2);
    assert.equal(snap.consecutiveLosses, 1);
    assert.equal(snap.isDailyCapReached, true);
    assert.equal(snap.isLossStreakLocked, false);
    assert.equal(snap.isLocked, true);

    // Next UTC day cleanly rolls over both 3/3 trade limit and 2/2 loss limit
    const nextUtcMs = Date.UTC(2026, 11, 28, 0, 5, 0);
    const rolled = service.getSnapshot(nextUtcMs);
    assert.equal(rolled.utcDate, '2026-12-28');
    assert.equal(rolled.tradesToday, 0);
    assert.equal(rolled.lossesToday, 0);
    assert.equal(rolled.consecutiveLosses, 0);
    assert.equal(rolled.isLocked, false);

    // Two consecutive net losses hit 2/2 loss lock directly even before 3/3 trades
    service.recordExecutedTrade({ id: 't4', symbol: 'BTCUSD', timestamp: nextUtcMs + 10_000 }, nextUtcMs + 10_000);
    service.recordClosedOutcome(
      { id: 'o4', symbol: 'BTCUSD', grossPnl: -6.0, fees: 0.5, reason: 'RATCHET_SL', timestamp: nextUtcMs + 20_000 },
      nextUtcMs + 20_000
    );
    service.recordExecutedTrade({ id: 't5', symbol: 'ETHUSD', timestamp: nextUtcMs + 30_000 }, nextUtcMs + 30_000);
    const twoLossLock = service.recordClosedOutcome(
      { id: 'o5', symbol: 'ETHUSD', grossPnl: -6.0, fees: 0.5, reason: 'INITIAL_SL', timestamp: nextUtcMs + 40_000 },
      nextUtcMs + 40_000
    );
    assert.equal(twoLossLock.tradesToday, 2);
    assert.equal(twoLossLock.lossesToday, 2);
    assert.equal(twoLossLock.consecutiveLosses, 2);
    assert.equal(twoLossLock.isLossStreakLocked, true);
    assert.equal(twoLossLock.isLocked, true);
  } finally {
    cleanup();
  }
});
