import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluateOpenPositionsValidation,
  scanGlobalMarketsAndCompatibility,
  type CandleFetchResult,
} from '../src/server/copilotTradingIntelligence';
import {
  buildCopilotEventsIntelligence,
  saveCopilotEventPreferences,
  sanitizeExternalUrl,
} from '../src/server/copilotEventsIntelligence';

function makeTrendingCandles(
  count: number,
  stepSec: number,
  startPrice: number,
  deltaPerBar: number,
  nowSec: number
): CandleFetchResult {
  const candles = [];
  let price = startPrice;
  const startSec = nowSec - count * stepSec;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = +(open + deltaPerBar).toFixed(2);
    const high = +(Math.max(open, close) + Math.abs(deltaPerBar) * 0.6 + 15).toFixed(2);
    const low = +(Math.min(open, close) - Math.abs(deltaPerBar) * 0.4 - 12).toFixed(2);
    candles.push({
      time: startSec + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 420 + (i === count - 2 ? 950 : (i % 5) * 35),
    });
    price = close;
  }
  return { source: 'delta_rest', candles };
}

test('Part 3A: Preserves strategy ownership, isolates Live vs Paper, and separates missing SL from thesis invalidation', async () => {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const res = await evaluateOpenPositionsValidation({
    mode: 'LIVE',
    positions: [
      {
        id: 'live-btc-1',
        symbol: 'BTCUSDT',
        rawSymbol: 'BTCUSD',
        mode: 'LIVE',
        side: 'LONG',
        contracts: 10,
        entryPrice: 90000,
        markPrice: 90250,
        stopLoss: 89400,
        activeStopLoss: 89400,
        initialStopLoss: 89200,
        exchangeStopLoss: null,
        activeStopOrderId: null,
        profitLadderStage: 1,
        unrealizedPnl: 2.5,
        ownerStrategyId: 'UNIFIED_MTF_PULLBACK',
      },
      {
        id: 'paper-eth-ignored',
        symbol: 'ETHUSDT',
        rawSymbol: 'ETHUSD',
        mode: 'PAPER',
        side: 'SHORT',
        contracts: 5,
        entryPrice: 3100,
        markPrice: 3090,
        stopLoss: 3150,
      },
    ],
    markets: {
      BTCUSDT: { symbol: 'BTCUSDT', markPrice: 90250, lastTickAt: nowMs - 2000, bestBid: 90245, bestAsk: 90255 },
      ETHUSDT: { symbol: 'ETHUSDT', markPrice: 3090, lastTickAt: nowMs - 2000 },
    },
    fetchCandles: async (_sym, tf) => {
      const step = tf === '5m' ? 300 : tf === '15m' ? 900 : tf === '1h' ? 3600 : 14400;
      return makeTrendingCandles(65, step, 88000, 35, nowSec);
    },
  });

  assert.equal(res.mode, 'LIVE');
  assert.equal(res.totalOpenPositions, 1, 'PAPER positions must never leak into LIVE validation');
  const rep = res.reports[0];
  assert.equal(rep.ownerStrategyId, 'UNIFIED_MTF_PULLBACK');
  assert.equal(rep.strategyOwnershipPreserved, true);
  assert.equal(rep.exchangeSlStatus, 'MISSING');
  assert.equal(rep.status, 'NEEDS_ATTENTION');
  assert.equal(rep.primaryIssueCategory, 'PROTECTIVE_ORDER_FAILURE');
  assert.equal(rep.thesisValid, true, 'Missing exchange SL must not falsely mark market thesis invalid');
  assert.equal(rep.isAdvisoryOnly, true);
});

test('Part 3B: Ordinary drawdown inside SL does not mark position INVALIDATED', async () => {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const res = await evaluateOpenPositionsValidation({
    mode: 'PAPER',
    positions: [
      {
        id: 'paper-btc-pullback',
        symbol: 'BTCUSDT',
        rawSymbol: 'BTCUSD',
        mode: 'PAPER',
        side: 'LONG',
        contracts: 10,
        entryPrice: 90300,
        markPrice: 90120,
        stopLoss: 89500,
        activeStopLoss: 89500,
        initialStopLoss: 89500,
        unrealizedPnl: -1.8,
        ownerStrategyId: 'UNIFIED_MTF_PULLBACK',
      },
    ],
    markets: {
      BTCUSDT: { symbol: 'BTCUSDT', markPrice: 90120, lastTickAt: nowMs - 1500, bestBid: 90115, bestAsk: 90125 },
    },
    fetchCandles: async (_sym, tf) => {
      const step = tf === '5m' ? 300 : tf === '15m' ? 900 : tf === '1h' ? 3600 : 14400;
      return makeTrendingCandles(65, step, 88000, 34, nowSec);
    },
  });

  const rep = res.reports[0];
  assert.equal(rep.status, 'VALID');
  assert.equal(rep.primaryIssueCategory, 'ORDINARY_VOLATILITY');
  assert.equal(rep.thesisValid, true);
});

test('Part 3C: Global Market Scanner skips stale or synthetic instruments and builds 5-strategy compatibility', async () => {
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const scanner = await scanGlobalMarketsAndCompatibility({
    mode: 'PAPER',
    positions: [],
    markets: {
      BTCUSDT: {
        symbol: 'BTCUSDT',
        markPrice: 90500,
        lastTickAt: nowMs - 2000,
        bestBid: 90495,
        bestAsk: 90505,
        fundingRate: 0.042,
        openInterestUsd: 45_000_000,
      },
      ETHUSDT: {
        symbol: 'ETHUSDT',
        markPrice: 3100,
        lastTickAt: nowMs - 300_000, // Stale (> 120s)
      },
      SOLUSDT: {
        symbol: 'SOLUSDT',
        markPrice: 185,
        lastTickAt: nowMs - 1000, // Real tick, but synthetic candles returned below
      },
    },
    fetchCandles: async (sym, tf) => {
      if (sym.startsWith('SOL')) {
        return { source: 'Synthetic-Live Synchronized', candles: [] };
      }
      const step = tf === '5m' ? 300 : tf === '15m' ? 900 : tf === '1h' ? 3600 : 14400;
      return makeTrendingCandles(65, step, 87500, 45, nowSec);
    },
  });

  assert.equal(scanner.scannedInstrumentsCount, 1);
  assert.ok(scanner.skippedStaleOrUnavailable.some((s) => s.instrument === 'ETHUSDT'));
  assert.ok(scanner.skippedStaleOrUnavailable.some((s) => s.instrument === 'SOLUSDT'));
  assert.ok(scanner.opportunities.length >= 2);
  assert.ok(scanner.opportunities.every((o) => o.isAdvisoryOnly === true));
  const compat = scanner.compatibilityByInstrument.BTCUSDT;
  assert.equal(compat.length, 5, 'Must include all 4 perp strategies + Options Lab');
});

test('Part 4: Economic calendar formats IST + original TZ, refuses unverified consensus fabrication, exposes open positions, and sanitizes URLs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-events-'));
  try {
    assert.equal(sanitizeExternalUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeExternalUrl('https://www.federalreserve.gov'), 'https://www.federalreserve.gov/');

    const prefs = saveCopilotEventPreferences(tmpDir, {
      reminderLeadMinutes: 60,
      positionExposureAlertsEnabled: true,
    });
    assert.equal(prefs.reminderLeadMinutes, 60);

    const payload = await buildCopilotEventsIntelligence({
      dataDir: tmpDir,
      mode: 'LIVE',
      openPositions: [
        { symbol: 'BTCUSDT', rawSymbol: 'BTCUSD', mode: 'LIVE', side: 'LONG', contracts: 5 },
      ],
      markets: {
        BTCUSDT: {
          symbol: 'BTCUSDT',
          markPrice: 90500,
          change24h: -3.2,
          fundingRate: 0.045,
          openInterestUsd: 35_000_000,
          lastTickAt: Date.now(),
        },
      },
      skipExternalNetwork: true,
    });

    assert.equal(payload.isAdvisoryOnly, true);
    assert.ok(payload.economicCalendar.length >= 8);
    const rbi = payload.economicCalendar.find((e) => e.id.includes('macro-rbi-mpc'));
    const fomc = payload.economicCalendar.find((e) => e.id.includes('macro-fomc'));
    assert.ok(rbi, 'Includes India RBI MPC event');
    assert.ok(fomc, 'Includes US FOMC event');
    assert.ok(fomc!.scheduledIst.includes('IST'));
    assert.equal(fomc!.originalTimezone, 'America/New_York');
    assert.equal(fomc!.forecast, null, 'Unverified forecast must remain null instead of fabricated');
    assert.equal(fomc!.actual, null, 'Unreleased actual must remain null instead of fabricated');
    assert.ok(fomc!.exposedOpenPositions.some((p) => p.symbol === 'BTCUSD' && p.mode === 'LIVE'));
    assert.ok(payload.disagreements.length >= 1, 'Detects spot drop vs elevated funding divergence');
    assert.ok(payload.cryptoEvents.some((c) => c.category === 'DERIVATIVES_ANOMALY' && c.verificationStatus === 'CONFIRMED'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
