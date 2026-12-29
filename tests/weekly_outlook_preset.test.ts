import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWeeklyOutlookAnalysis,
  detectConfirmedSwingPivots,
  computeLastCompletedWeekPivots,
  normalizeCompletedCandles,
  type OutlookCandle,
} from '../src/utils/weeklyOutlookPresetEngine.ts';
import {
  STRATEGY_CHART_PRESETS,
  loadSavedChartPresetForSymbol,
  saveChartPresetForSymbol,
  loadSavedChartOverlayPrefsForSymbol,
  saveChartOverlayPrefsForSymbol,
  type ChartOverlayPreferences,
} from '../src/utils/chartPresets.ts';

const DAY_MS = 86_400_000;

function makeWaveDailyCandles(basePrice: number, startUtcMs: number, count: number): OutlookCandle[] {
  const out: OutlookCandle[] = [];
  let px = basePrice;
  for (let i = 0; i < count; i++) {
    // Smooth periodic swing wave with gentle upward drift so HH/HL & LH/LL pivots form clearly
    const wave = Math.sin((i / 14) * Math.PI * 2) * basePrice * 0.045;
    const drift = i * basePrice * 0.0014;
    const close = basePrice + drift + wave;
    const open = px;
    const high = Math.max(open, close) + basePrice * 0.012;
    const low = Math.min(open, close) - basePrice * 0.011;
    out.push({
      time: startUtcMs + i * DAY_MS,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 7 === 0 ? 900 : 120),
    });
    px = close;
  }
  return out;
}

test('TREND_SR_WEEKLY_OUTLOOK preset is registered alongside all existing presets', () => {
  const ids = STRATEGY_CHART_PRESETS.map((p) => p.id);
  assert.ok(ids.includes('MICRO_15'));
  assert.ok(ids.includes('SNAPBACK_25'));
  assert.ok(ids.includes('SWING_50'));
  assert.ok(ids.includes('SMC_FVG_SWEEP'));
  assert.ok(ids.includes('TREND_SR_WEEKLY_OUTLOOK'));
  const weekly = STRATEGY_CHART_PRESETS.find((p) => p.id === 'TREND_SR_WEEKLY_OUTLOOK')!;
  assert.equal(weekly.label, 'Trend & S/R | Next Week Outlook');
  assert.equal(weekly.overlays.showAutoTrendlines, true);
  assert.equal(weekly.overlays.showSrZones, true);
  assert.equal(weekly.overlays.showWeeklyPivots, true);
  assert.equal(weekly.overlays.showPrevWeekExtremes, true);
  assert.equal(weekly.overlays.showWeeklyOutlook, true);
});

test('Confirmed swing pivots enforce pivotStrength=5 with zero look-ahead repainting', () => {
  const startMs = Date.UTC(2026, 8, 1); // Tue Sep 1 2026
  const bars = makeWaveDailyCandles(50000, startMs, 60);
  const pivots = detectConfirmedSwingPivots(bars, 5);
  assert.ok(pivots.length >= 2, 'Should detect confirmed swing pivots');
  for (const p of pivots) {
    assert.ok(p.index >= 5 && p.index <= bars.length - 6, 'Pivot must have 5 completed bars on both sides');
    assert.ok(p.confirmedAtMs > p.timeMs, 'Confirmation timestamp must be strictly after pivot candle');
  }

  // Appending an unclosed forming candle must NOT change completed output
  const nowMs = startMs + 60 * DAY_MS + 3600_000; // 1h into forming day 60
  const withForming: OutlookCandle[] = [
    ...bars,
    {
      time: startMs + 60 * DAY_MS,
      open: 55000,
      high: 99999, // wild unclosed wick spike!
      low: 10000,
      close: 56000,
      volume: 50000,
    },
  ];
  const cleanCompleted = normalizeCompletedCandles(withForming, DAY_MS, nowMs, true);
  assert.equal(cleanCompleted.length, bars.length, 'Forming candle must be stripped');
  const snapA = computeWeeklyOutlookAnalysis({ symbol: 'BTCUSD', candles1d: bars, nowMs });
  const snapB = computeWeeklyOutlookAnalysis({ symbol: 'BTCUSD', candles1d: withForming, nowMs });
  assert.ok(snapA && snapB);
  assert.equal(snapA.pivots.length, snapB.pivots.length);
  assert.equal(snapA.supportZones.length, snapB.supportZones.length);
  assert.equal(snapA.resistanceZones.length, snapB.resistanceZones.length);
  assert.equal(snapA.weeklyPivots?.pp, snapB.weeklyPivots?.pp);
});

test('Weekly pivots (PP/R1-R3/S1-S3) and PWH/PWL use strictly the last completed UTC week', () => {
  // Start Monday Nov 2 2026 UTC; now is Wednesday Nov 18 2026 UTC
  // Completed previous week is Mon Nov 9 -> Sun Nov 15 2026
  const monNov2 = Date.UTC(2026, 10, 2);
  const bars: Array<{ time: number; high: number; low: number; close: number }> = [];
  for (let i = 0; i < 16; i++) {
    const t = monNov2 + i * DAY_MS;
    const isPrevWeek = i >= 7 && i <= 13;
    bars.push({
      time: t,
      high: isPrevWeek ? 120 : 105,
      low: isPrevWeek ? 80 : 95,
      close: isPrevWeek ? 100 : 100,
    });
  }
  const nowMs = Date.UTC(2026, 10, 18, 12, 0);
  const wp = computeLastCompletedWeekPivots(bars, nowMs);
  assert.ok(wp);
  assert.equal(wp.weekStartIso, '2026-11-09');
  assert.equal(wp.weekEndIso, '2026-11-15');
  assert.equal(wp.pwh, 120);
  assert.equal(wp.pwl, 80);
  assert.equal(wp.pwc, 100);
  assert.equal(wp.pp, 100);
  assert.equal(wp.r1, 120);
  assert.equal(wp.s1, 80);
  assert.equal(wp.r2, 140);
  assert.equal(wp.s2, 60);
});

test('Computes independent S/R, trendlines & probability-free Next Week Outlook for BTCUSD, ETHUSD, SOLUSD, XRPUSD', () => {
  const startMs = Date.UTC(2026, 6, 1);
  const nowMs = startMs + 95 * DAY_MS;
  const pairs: Array<{ sym: string; base: number }> = [
    { sym: 'BTCUSD', base: 85000 },
    { sym: 'ETHUSD', base: 3200 },
    { sym: 'SOLUSD', base: 185 },
    { sym: 'XRPUSD', base: 2.35 },
  ];

  const snapshots = pairs.map(({ sym, base }) => {
    const c1d = makeWaveDailyCandles(base, startMs, 95);
    const snap = computeWeeklyOutlookAnalysis({ symbol: sym, candles1d: c1d, nowMs });
    assert.ok(snap, `${sym} should produce a valid snapshot`);
    assert.equal(snap.symbol, sym);
    assert.ok(snap.supportZones.length <= 3, `${sym} max 3 support zones`);
    assert.ok(snap.resistanceZones.length <= 3, `${sym} max 3 resistance zones`);
    assert.ok(snap.trendlines.length >= 1, `${sym} should detect at least one auto trendline`);
    assert.ok(snap.weeklyPivots, `${sym} should compute weekly pivots`);

    // Probability-free scenario assertions
    assert.equal(snap.scenarios.bullish.id, 'BULLISH');
    assert.equal(snap.scenarios.bearish.id, 'BEARISH');
    assert.equal(snap.scenarios.sideways.id, 'SIDEWAYS');
    assert.match(snap.disclaimer, /not a guaranteed prediction/i);
    assert.doesNotMatch(
      JSON.stringify(snap.scenarios),
      /\d+%\s*(chance|probability|likelihood)/i,
      'Must remain strictly probability-free'
    );
    return snap;
  });

  // Verify zero cross-pair level leakage
  assert.ok(snapshots[0].currentPrice > snapshots[1].currentPrice * 10);
  assert.ok(snapshots[1].currentPrice > snapshots[2].currentPrice * 5);
  assert.ok(snapshots[2].currentPrice > snapshots[3].currentPrice * 20);
});

test('Per-pair chart preset & overlay preferences persist independently in localStorage', () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };
  try {
    saveChartPresetForSymbol('BTCUSD', 'TREND_SR_WEEKLY_OUTLOOK');
    saveChartPresetForSymbol('ETHUSD', 'SWING_50');
    assert.equal(loadSavedChartPresetForSymbol('BTCUSD'), 'TREND_SR_WEEKLY_OUTLOOK');
    assert.equal(loadSavedChartPresetForSymbol('ETHUSD'), 'SWING_50');

    const prefs: ChartOverlayPreferences = {
      showEma7d: false,
      showEma9: false,
      showEma21: false,
      showEma50: false,
      showEma200: false,
      showVwap: false,
      showBollinger: false,
      showCpr: false,
      showVirginCpr: false,
      showCamarilla: false,
      showVpvr: false,
      showPatterns: false,
      showFib: false,
      showVolume: true,
      showRsi: false,
      showSentimentTrend: false,
      showFvg: false,
      showCrtSweeps: false,
      showLiveOrders: true,
      showBosChoch: false,
      showStructureSwings: true,
      showLiquidityCritical: false,
      showOrderBlocks: false,
      showDisplacement: false,
      showAutoTrendlines: true,
      showSrZones: true,
      showWeeklyPivots: false,
      showWeeklyOutlook: true,
    };
    saveChartOverlayPrefsForSymbol('SOLUSD', prefs);
    const loaded = loadSavedChartOverlayPrefsForSymbol('SOLUSD');
    assert.equal(loaded?.showAutoTrendlines, true);
    assert.equal(loaded?.showWeeklyPivots, false);
  } finally {
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
});
