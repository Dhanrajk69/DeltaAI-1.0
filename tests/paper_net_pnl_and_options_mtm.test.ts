import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveOptionContractValue,
  computeOptionUnrealizedPnlUsd,
} from '../src/utils/optionPnlSanitizer';
import {
  computeReconciledDailyPnlSnapshot,
  collectReconciledClosedTrades,
} from '../src/utils/dailyPnlBucketing';
import {
  savePaperAccountState,
  resetPaperAccountState,
  loadPaperAccountState,
} from '../src/server/paperAccountStore';

test('Paper Options Lab Iron Condor leg MTM uses actual contractValue (0.001 BTC / 0.01 ETH) and rejects poisoned 1', () => {
  // BTC Iron Condor: 4 legs x 50 contracts with poisoned raw contractValue = 1
  const btcLegs = [
    { symbol: 'P-BTC-84000-301226', action: 'SELL' as const, contracts: 50, entry: 400, mark: 520, rawCVal: 1 },
    { symbol: 'P-BTC-82000-301226', action: 'BUY' as const, contracts: 50, entry: 180, mark: 240, rawCVal: 1 },
    { symbol: 'C-BTC-92000-301226', action: 'SELL' as const, contracts: 50, entry: 390, mark: 110, rawCVal: 1 },
    { symbol: 'C-BTC-94000-301226', action: 'BUY' as const, contracts: 50, entry: 150, mark: 40, rawCVal: 1 },
  ];

  let unscaledBuggySum = 0;
  let correctedMtmSum = 0;
  for (const leg of btcLegs) {
    const cVal = resolveOptionContractValue(leg.symbol, leg.rawCVal);
    assert.equal(cVal, 0.001, `${leg.symbol} must resolve to 0.001, not poisoned 1`);
    const sideSign = leg.action === 'BUY' ? 1 : -1;
    unscaledBuggySum += (leg.mark - leg.entry) * leg.contracts * sideSign;
    correctedMtmSum += computeOptionUnrealizedPnlUsd({
      symbol: leg.symbol,
      signedSize: leg.contracts * sideSign,
      entryPrice: leg.entry,
      markPrice: leg.mark,
      contractValue: leg.rawCVal,
    });
  }

  // Without contractValue multiplier the move would look like +$5,500; with 0.001 it is strictly +$5.50
  assert.equal(+unscaledBuggySum.toFixed(2), 5500);
  assert.equal(+correctedMtmSum.toFixed(2), 5.5);

  // ETH option rejects poisoned 1 and resolves to 0.01
  assert.equal(resolveOptionContractValue('C-ETH-3200-301226', 1), 0.01);
  const ethMtm = computeOptionUnrealizedPnlUsd({
    symbol: 'C-ETH-3200-301226',
    signedSize: -100,
    entryPrice: 120,
    markPrice: 145,
    contractValue: 1,
  });
  assert.equal(+ethMtm.toFixed(2), -25.0);
});

test('PAPER Net P&L is strictly $0.00 when open positions = 0 and trade history = 0, even if LIVE historicalPnl exists', () => {
  const staleLiveHistoricalPnl = {
    ok: true,
    dailyBucketsIST: {
      '2026-12-28': { fillsCount: 5, netPnlUsd: -21653.32, wins: 0, losses: 5 },
    },
    dailyBucketsUTC: {
      '2026-12-28': { fillsCount: 5, netPnlUsd: -21653.32, wins: 0, losses: 5 },
    },
    closedTrades: [
      {
        id: 'live-fill-1',
        symbol: 'BTCUSD',
        side: 'LONG' as const,
        size: 10,
        entryPrice: 90000,
        exitPrice: 88000,
        realisedPnl: -21653.32,
        pnlPercent: -10,
        openedAt: Date.now() - 3600_000,
        closedAt: Date.now() - 1800_000,
        reason: 'SL',
        mode: 'LIVE' as const,
        source: 'DELTA_FILL' as const,
      },
    ],
  };

  const snap = computeReconciledDailyPnlSnapshot({
    portfolio: {
      initialCapital: 1000,
      dailyPnl: -21653.32,
      unrealisedPnlTotal: 0,
      tradesToday: 0,
      winRate: 0,
    },
    history: [],
    positions: [],
    tradingMode: 'PAPER',
    isLiveApiAuthenticated: false,
    days: 30,
    timezone: 'IST',
    historicalPnl: staleLiveHistoricalPnl,
    instrumentScope: 'ALL',
  });

  assert.equal(snap.todayRealizedUsd, 0);
  assert.equal(snap.todayUnrealizedUsd, 0);
  assert.equal(snap.todayNetPnlUsd, 0);
  assert.equal(snap.total30dRealizedUsd, 0);
  assert.equal(snap.total30dNetUsd, 0);

  // PAPER trade collection ignores LIVE / DELTA_FILL trades strictly
  const paperOnly = collectReconciledClosedTrades({
    history: staleLiveHistoricalPnl.closedTrades,
    historicalClosedTrades: staleLiveHistoricalPnl.closedTrades,
    tradingMode: 'PAPER',
    instrumentScope: 'ALL',
    symbolFilter: 'ALL',
  });
  assert.equal(paperOnly.length, 0);
});

test('Reset Paper Data clears persisted Paper realized/unrealized/daily P&L and open positions back to $0.00', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-paper-reset-pnl-'));
  savePaperAccountState(dir, {
    portfolio: {
      totalEquity: -20653.32,
      availableBalance: -20653.32,
      marginUsed: 250,
      initialCapital: 1000,
      dailyPnl: -21653.32,
      dailyPnlPercent: -2165.33,
      realisedPnlTotal: -20000,
      unrealisedPnlTotal: -1653.32,
      tradesToday: 4,
      winRate: 25,
    },
    activePositions: [{ symbol: 'P-BTC-84000-301226', size: 50 }],
    pendingOrders: [],
  });

  const reset = resetPaperAccountState(dir, 1000.0);
  assert.equal(reset.portfolio.totalEquity, 1000);
  assert.equal(reset.portfolio.availableBalance, 1000);
  assert.equal(reset.portfolio.marginUsed, 0);
  assert.equal(reset.portfolio.dailyPnl, 0);
  assert.equal(reset.portfolio.dailyPnlPercent, 0);
  assert.equal(reset.portfolio.realisedPnlTotal, 0);
  assert.equal(reset.portfolio.unrealisedPnlTotal, 0);
  assert.equal(reset.portfolio.tradesToday, 0);
  assert.equal(reset.activePositions.length, 0);

  const reloaded = loadPaperAccountState(dir);
  assert.equal(reloaded.portfolio.realisedPnlTotal, 0);
  assert.equal(reloaded.portfolio.unrealisedPnlTotal, 0);
  assert.equal(reloaded.portfolio.dailyPnl, 0);
  assert.equal(reloaded.activePositions.length, 0);
});
