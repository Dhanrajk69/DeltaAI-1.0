import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PAPER_DAILY_GUARD_MAX_LOSSES,
  PAPER_DAILY_GUARD_MAX_TRADES,
  PAPER_DAILY_GUARD_SOURCE_LABEL,
  applyPaperDailyGuardReset,
  computePaperDailyGuardSnapshot,
  createEmptyPaperDailyGuardState,
  normalizePaperDailyGuardState,
  recordPaperGuardClosedOutcome,
  recordPaperGuardExecutedTrade,
  registerPaperGuardPendingOrder,
  shouldAcceptIncomingGuardVersion,
} from '../src/utils/paperDailyGuard.ts';
import { PaperDailyGuardService } from '../src/server/dailyGuardService.ts';
import { evaluateDailyRiskLockout } from '../src/utils/dailyRiskLockout.ts';

const DAY_1_BASE = Date.UTC(2026, 11, 26, 10, 0, 0); // 2026-12-26T10:00:00Z
const DAY_2_BASE = Date.UTC(2026, 11, 27, 0, 5, 0); // 2026-12-27T00:05:00Z

test('1-2. Paper Daily Guard enforces 3 daily trades and 2 consecutive losses limits', () => {
  assert.equal(PAPER_DAILY_GUARD_MAX_TRADES, 3);
  assert.equal(PAPER_DAILY_GUARD_MAX_LOSSES, 2);

  let state = createEmptyPaperDailyGuardState(DAY_1_BASE, null);
  state = recordPaperGuardExecutedTrade(state, { id: 't1', positionId: 'p1', symbol: 'BTCUSD', timestamp: DAY_1_BASE + 1000 }, DAY_1_BASE + 1000);
  state = recordPaperGuardExecutedTrade(state, { id: 't2', positionId: 'p2', symbol: 'ETHUSD', timestamp: DAY_1_BASE + 2000 }, DAY_1_BASE + 2000);
  state = recordPaperGuardExecutedTrade(state, { id: 't3', positionId: 'p3', symbol: 'SOLUSD', timestamp: DAY_1_BASE + 3000 }, DAY_1_BASE + 3000);

  const snap = computePaperDailyGuardSnapshot(state, { nowMs: DAY_1_BASE + 5000 });
  assert.equal(snap.tradesToday, 3);
  assert.equal(snap.remainingTrades, 0);
  assert.equal(snap.isDailyCapReached, true);
  assert.equal(snap.isLocked, true);
  assert.equal(snap.status, 'BLOCKED');
  assert.equal(snap.source, PAPER_DAILY_GUARD_SOURCE_LABEL);
  assert.equal(snap.lockType, 'DAILY_TRADE_CAP');
  assert.match(String(snap.lockReason), /3\/3/);
  assert.deepEqual(snap.qualifyingTradeIds, ['p1', 'p2', 'p3']);
});

test('3-5. Clear History / Reset Paper Data sets watermark, clears counts to 0/3 & 0/2, and excludes old archived trades', () => {
  let state = createEmptyPaperDailyGuardState(DAY_1_BASE, null);
  const archivedPaperTrades = [
    { id: 'old-1', positionId: 'p-old-1', symbol: 'BTCUSD', mode: 'PAPER', openedAt: DAY_1_BASE - 60_000, closedAt: DAY_1_BASE - 30_000, realisedPnl: -12 },
    { id: 'old-2', positionId: 'p-old-2', symbol: 'ETHUSD', mode: 'PAPER', openedAt: DAY_1_BASE - 50_000, closedAt: DAY_1_BASE - 20_000, realisedPnl: -8 },
    { id: 'old-3', positionId: 'p-old-3', symbol: 'SOLUSD', mode: 'PAPER', openedAt: DAY_1_BASE - 40_000, closedAt: DAY_1_BASE - 10_000, realisedPnl: 15 },
  ];

  state = recordPaperGuardExecutedTrade(state, { id: 'old-1', positionId: 'p-old-1', timestamp: DAY_1_BASE - 60_000 }, DAY_1_BASE);
  state = recordPaperGuardExecutedTrade(state, { id: 'old-2', positionId: 'p-old-2', timestamp: DAY_1_BASE - 50_000 }, DAY_1_BASE);
  state = recordPaperGuardExecutedTrade(state, { id: 'old-3', positionId: 'p-old-3', timestamp: DAY_1_BASE - 40_000 }, DAY_1_BASE);
  const before = computePaperDailyGuardSnapshot(state, { nowMs: DAY_1_BASE, archivedPaperTrades });
  assert.equal(before.tradesToday, 3);
  assert.equal(before.isDailyCapReached, true);

  const resetAt = DAY_1_BASE + 10_000;
  const resetState = applyPaperDailyGuardReset(resetAt, resetAt, state);
  assert.equal(resetState.dailyGuardResetAt, resetAt);
  assert.ok(resetState.guardVersion > state.guardVersion);

  const after = computePaperDailyGuardSnapshot(resetState, {
    nowMs: resetAt + 5000,
    archivedPaperTrades,
  });
  assert.equal(after.tradesToday, 0);
  assert.equal(after.lossesToday, 0);
  assert.equal(after.dailyLosses, 0);
  assert.equal(after.consecutiveLosses, 0);
  assert.equal(after.isDailyCapReached, false);
  assert.equal(after.isLossStreakLocked, false);
  assert.equal(after.isLocked, false);
  assert.equal(after.status, 'READY');
  assert.equal(after.lockType, 'NONE');
  assert.equal(after.lockReason, null);
  assert.equal(after.blockingReason, null);
});

test('6-8. Qualifying trade lifecycle filtering & partial-fill deduplication', () => {
  const resetAt = DAY_1_BASE;
  let state = applyPaperDailyGuardReset(resetAt, resetAt);

  // Non-qualifying lifecycle & blocked events must NOT count
  for (const status of [
    'SIGNAL_GENERATED',
    'TRIGGER_APPROVED',
    'ORDER_SUBMITTED',
    'PENDING',
    'SKIPPED',
    'REJECTED',
    'BLOCKED',
    'CANCELLED',
  ]) {
    state = recordPaperGuardExecutedTrade(
      state,
      { id: `nonq-${status}`, status, timestamp: resetAt + 1000 },
      resetAt + 1000
    );
  }
  state = recordPaperGuardExecutedTrade(state, { id: 'no-ord-1', isOrderPlaced: false, timestamp: resetAt + 4000 }, resetAt + 4000);
  state = recordPaperGuardExecutedTrade(state, { id: 'live-1', mode: 'LIVE', timestamp: resetAt + 5000 }, resetAt + 5000);
  assert.equal(computePaperDailyGuardSnapshot(state, { nowMs: resetAt + 6000 }).tradesToday, 0);

  // Partial fills sharing tradeGroupId / positionId count ONCE
  state = recordPaperGuardExecutedTrade(
    state,
    { id: 'fill-1', tradeGroupId: 'grp-101', positionId: 'pos-101', orderId: 'ord-101', symbol: 'BTCUSD', timestamp: resetAt + 7000, status: 'EXECUTED', isPartialFill: true },
    resetAt + 7000
  );
  state = recordPaperGuardExecutedTrade(
    state,
    { id: 'fill-2', tradeGroupId: 'grp-101', positionId: 'pos-101', orderId: 'ord-101', symbol: 'BTCUSD', timestamp: resetAt + 7200, status: 'EXECUTED', isPartialFill: true },
    resetAt + 7200
  );
  const archived = [
    { id: 'closed-101', tradeGroupId: 'grp-101', positionId: 'pos-101', symbol: 'BTCUSD', mode: 'PAPER', openedAt: resetAt + 7000, closedAt: resetAt + 9000, realisedPnl: 22.5 },
  ];

  const snap = computePaperDailyGuardSnapshot(state, {
    nowMs: resetAt + 10_000,
    archivedPaperTrades: archived,
  });
  assert.equal(snap.tradesToday, 1);
  assert.equal(snap.remainingTrades, 2);
  assert.equal(snap.todayRealisedPnl, 22.5);
});

test('9-10. Paper loss counter resets to 0 on watermark and tracks lossesToday + consecutiveLosses', () => {
  const resetAt = DAY_1_BASE;
  let state = applyPaperDailyGuardReset(resetAt, resetAt);

  state = recordPaperGuardClosedOutcome(state, { id: 'old-loss', positionId: 'p-old-l', pnl: -20, timestamp: resetAt - 5000 }, resetAt + 1000);
  assert.equal(computePaperDailyGuardSnapshot(state, { nowMs: resetAt + 1000 }).lossesToday, 0);

  state = recordPaperGuardClosedOutcome(state, { id: 'loss-1', positionId: 'p-l1', pnl: -10, timestamp: resetAt + 5000 }, resetAt + 5000);
  let snap = computePaperDailyGuardSnapshot(state, { nowMs: resetAt + 6000 });
  assert.equal(snap.lossesToday, 1);
  assert.equal(snap.consecutiveLosses, 1);
  assert.equal(snap.isLossStreakLocked, false);

  state = recordPaperGuardClosedOutcome(state, { id: 'loss-2', positionId: 'p-l2', pnl: -15, timestamp: resetAt + 7000 }, resetAt + 7000);
  snap = computePaperDailyGuardSnapshot(state, { nowMs: resetAt + 8000 });
  assert.equal(snap.lossesToday, 2);
  assert.equal(snap.consecutiveLosses, 2);
  assert.equal(snap.isLossStreakLocked, true);
  assert.equal(snap.isLocked, true);
  assert.equal(snap.lockType, 'CONSECUTIVE_LOSS_LIMIT');
  assert.equal(snap.qualifyingLossIds.length, 2);

  state = recordPaperGuardClosedOutcome(state, { id: 'win-1', positionId: 'p-w1', pnl: 30, timestamp: resetAt + 9000 }, resetAt + 9000);
  snap = computePaperDailyGuardSnapshot(state, { nowMs: resetAt + 10_000 });
  assert.equal(snap.lossesToday, 2);
  assert.equal(snap.consecutiveLosses, 0);
  assert.equal(snap.isLossStreakLocked, false);
});

test('11. P0 Reset Race-Condition Protection: pre-reset pending order fill cannot flip 0/3 to 1/3', () => {
  let state = createEmptyPaperDailyGuardState(DAY_1_BASE, null);
  // 12:00:00 — Paper order submitted and registered as pending
  state = registerPaperGuardPendingOrder(
    state,
    { orderId: 'ord-pre-reset-1', symbol: 'BTCUSD', submittedAt: DAY_1_BASE },
    DAY_1_BASE
  );
  assert.equal(state.pendingOrders.length, 1);

  // 12:00:01 — User resets Paper Data
  const resetAt = DAY_1_BASE + 1000;
  state = applyPaperDailyGuardReset(resetAt, resetAt, state);
  assert.equal(state.pendingOrders.length, 0);
  assert.ok(state.invalidatedOrderIds.includes('ord-pre-reset-1'));

  // 12:00:03 — Previous order reports delayed fill after reset
  state = recordPaperGuardExecutedTrade(
    state,
    {
      id: 'pos-stale-fill',
      orderId: 'ord-pre-reset-1',
      submittedAt: DAY_1_BASE,
      timestamp: DAY_1_BASE + 3000,
      status: 'EXECUTED',
    },
    DAY_1_BASE + 3000
  );
  assert.equal(computePaperDailyGuardSnapshot(state, { nowMs: DAY_1_BASE + 4000 }).tradesToday, 0);

  // 12:00:05 — Brand-new post-reset order fills and properly increments 0 -> 1
  state = recordPaperGuardExecutedTrade(
    state,
    {
      id: 'pos-fresh-fill',
      orderId: 'ord-post-reset-2',
      submittedAt: DAY_1_BASE + 4500,
      timestamp: DAY_1_BASE + 5000,
      status: 'EXECUTED',
    },
    DAY_1_BASE + 5000
  );
  const snap = computePaperDailyGuardSnapshot(state, { nowMs: DAY_1_BASE + 6000 });
  assert.equal(snap.tradesToday, 1);
  assert.deepEqual(snap.qualifyingTradeIds, ['pos-fresh-fill']);
});

test('12. Monotonic guardVersion rejects stale async snapshots', () => {
  assert.equal(shouldAcceptIncomingGuardVersion(12, 11), false);
  assert.equal(shouldAcceptIncomingGuardVersion(12, 12), true);
  assert.equal(shouldAcceptIncomingGuardVersion(12, 13), true);
  assert.equal(shouldAcceptIncomingGuardVersion(0, 1), true);
});

test('13. PaperDailyGuardService: restart recovery, interrupted reset unlock, cached reads & SSE update callbacks', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-dgs-'));
  const filePath = path.join(tmpDir, 'paper_daily_guard.json');
  try {
    let archiveReads = 0;
    const preResetArchive = [
      { id: 'pre-1', positionId: 'pre-1', mode: 'PAPER', openedAt: DAY_1_BASE, closedAt: DAY_1_BASE + 1000, realisedPnl: -5 },
      { id: 'pre-2', positionId: 'pre-2', mode: 'PAPER', openedAt: DAY_1_BASE + 1000, closedAt: DAY_1_BASE + 2000, realisedPnl: -5 },
      { id: 'pre-3', positionId: 'pre-3', mode: 'PAPER', openedAt: DAY_1_BASE + 2000, closedAt: DAY_1_BASE + 3000, realisedPnl: -5 },
    ];
    const events: string[] = [];

    const service1 = new PaperDailyGuardService({
      filePath,
      loadArchivedPaperTrades: () => {
        archiveReads += 1;
        return preResetArchive;
      },
      onUpdate: (_snap, reason) => events.push(reason),
    });

    const resetSnap = service1.resetAtomic(DAY_1_BASE + 10_000, DAY_1_BASE + 10_000);
    assert.equal(resetSnap.tradesToday, 0);
    assert.equal(resetSnap.lossesToday, 0);
    assert.ok(events.includes('RESET'));
    const versionAfterReset = resetSnap.guardVersion;

    // Repeated getSnapshot() reads hit materialized cache without re-scanning archive
    const readsBefore = archiveReads;
    service1.getSnapshot(DAY_1_BASE + 11_000);
    service1.getSnapshot(DAY_1_BASE + 12_000);
    service1.getSnapshot(DAY_1_BASE + 13_000);
    assert.equal(archiveReads, readsBefore);

    // Simulate interrupted reset persisted with resetInProgress: true
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    raw.resetInProgress = true;
    fs.writeFileSync(filePath, JSON.stringify(raw, null, 2), 'utf8');

    // Restarted service clears stuck resetInProgress, preserves watermark, stays 0/3 & 0/2
    const service2 = new PaperDailyGuardService({
      filePath,
      loadArchivedPaperTrades: () => preResetArchive,
      onUpdate: (_snap, reason) => events.push(reason),
    });
    const recovered = service2.recoverFromDisk(DAY_1_BASE + 20_000, true);
    assert.equal(recovered.resetInProgress, false);
    assert.equal(recovered.tradesToday, 0);
    assert.equal(recovered.lossesToday, 0);
    assert.equal(recovered.isLocked, false);
    assert.ok(recovered.guardVersion > versionAfterReset);

    // Verify automatic UTC day rollover emits UTC_ROLLOVER and preserves dailyGuardResetAt
    const rollover = service2.checkUtcRollover(DAY_2_BASE);
    assert.equal(rollover.rolledOver, true);
    assert.equal(rollover.snapshot.utcDate, '2026-12-27');
    assert.equal(rollover.snapshot.tradesToday, 0);
    assert.equal(rollover.snapshot.dailyGuardResetAt, DAY_1_BASE + 10_000);
    assert.ok(events.includes('UTC_ROLLOVER'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('14. Live Daily Guard evaluation remains completely unchanged by Paper resets', () => {
  const liveTrades = [
    { id: 'live-1', mode: 'LIVE', closedAt: DAY_1_BASE + 1000, realisedPnl: -15 },
    { id: 'live-2', mode: 'LIVE', closedAt: DAY_1_BASE + 2000, realisedPnl: -10 },
    { id: 'live-3', mode: 'LIVE', closedAt: DAY_1_BASE + 3000, realisedPnl: 5 },
  ];

  const paperReset = applyPaperDailyGuardReset(DAY_1_BASE + 10_000, DAY_1_BASE + 10_000);
  assert.equal(paperReset.mode, 'PAPER');

  const liveLockout = evaluateDailyRiskLockout({
    trades: liveTrades,
    maxDailyTrades: 3,
    maxConsecutiveLosses: 2,
    serverConsecutiveSlCount: 2,
    serverThreeSlLocked: true,
    nowMs: DAY_1_BASE + 12_000,
  });
  assert.equal(liveLockout.tradesToday, 3);
  assert.equal(liveLockout.consecutiveLosses, 2);
  assert.equal(liveLockout.isDailyCapReached, true);
  assert.equal(liveLockout.isLossStreakLocked, true);
  assert.equal(liveLockout.isLocked, true);
  assert.equal(liveLockout.lockType, 'BOTH');
});
