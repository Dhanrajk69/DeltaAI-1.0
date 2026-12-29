import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeMarketStructure,
  analyzeLiquidity,
  analyzeOrderBlocks,
  analyzeCandlestickIntelligence,
  evaluatePriceActionIntelligence,
} from '../src/utils/priceActionEngine';
import { STRATEGY_CHART_PRESETS, resolveChartPresetForStrategy } from '../src/utils/chartPresets';
import type { OhlcCandle } from '../src/utils/aiMatrixEngine';

function buildBaseCandles(): OhlcCandle[] {
  const start = 1730000000;
  const rows: OhlcCandle[] = [];
  // Build a clear uptrend -> swing high -> pullback -> higher high -> breakdown sequence
  const closes = [
    100, 101, 103, 105, 104, 102, 101, // SH1 ~106, SL1 ~100
    103, 106, 109, 108, 106, 104, 105, // SH2 ~110 (HH), SL2 ~103 (HL)
    108, 112, 115, 113, 110, 106, 102, // BOS up, then strong drop below SL2 -> CHoCH bear
    101, 102, 101.5, 100, 99, 98, 97,
  ];
  for (let i = 0; i < closes.length; i++) {
    const prev = i === 0 ? closes[0] - 0.5 : closes[i - 1];
    const close = closes[i];
    const high = Math.max(prev, close) + 1;
    const low = Math.min(prev, close) - 1;
    rows.push({
      time: start + i * 300,
      open: prev,
      high,
      low,
      close,
      volume: 1000 + i * 50,
    });
  }
  return rows;
}

test('returns honest insufficient-data standby when < 15 closed candles', () => {
  const result = evaluatePriceActionIntelligence({
    symbol: 'BTCUSDT',
    markPrice: 90000,
    candles5m: buildBaseCandles().slice(0, 8),
  });
  assert.equal(result.isInsufficientData, true);
  assert.equal(result.aiAuthorityVerdict, 'ADAPTIVE_HOLD');
  assert.equal(result.recommendedStrategy, 'NO_TRADE');
  assert.equal(result.confluenceScore, 0);
});

test('strict closed-candle mode prevents repainting when forming candle mutates wildly', () => {
  const candlesA = buildBaseCandles();
  const candlesB = buildBaseCandles();
  const last = candlesB[candlesB.length - 1];
  // Mutate the live forming bar massively
  candlesB[candlesB.length - 1] = {
    ...last,
    high: last.high + 500,
    low: Math.max(1, last.low - 500),
    close: last.close + 400,
  };

  assert.deepEqual(
    analyzeMarketStructure(candlesA, { useLastClosedBar: true }),
    analyzeMarketStructure(candlesB, { useLastClosedBar: true })
  );
  assert.deepEqual(
    analyzeLiquidity(candlesA, { useLastClosedBar: true }),
    analyzeLiquidity(candlesB, { useLastClosedBar: true })
  );
  assert.deepEqual(
    analyzeOrderBlocks(candlesA, { useLastClosedBar: true }),
    analyzeOrderBlocks(candlesB, { useLastClosedBar: true })
  );
  assert.deepEqual(
    analyzeCandlestickIntelligence(candlesA, { useLastClosedBar: true }),
    analyzeCandlestickIntelligence(candlesB, { useLastClosedBar: true })
  );

  const evalA = evaluatePriceActionIntelligence({ symbol: 'BTCUSDT', markPrice: 97, candles5m: candlesA });
  const evalB = evaluatePriceActionIntelligence({ symbol: 'BTCUSDT', markPrice: 97, candles5m: candlesB });
  assert.equal(evalA.confluenceScore, evalB.confluenceScore);
  assert.equal(evalA.lastClosedCandleTime, evalB.lastClosedCandleTime);
  assert.equal(evalA.aiAuthorityVerdict, evalB.aiAuthorityVerdict);
  assert.equal(evalA.recommendedStrategy, evalB.recommendedStrategy);
});

test('detects causal HH/HL/LH/LL swing labels and BOS/CHoCH events', () => {
  const ms = analyzeMarketStructure(buildBaseCandles(), { useLastClosedBar: true });
  assert.ok(ms.swingHighs.length >= 2);
  assert.ok(ms.swingLows.length >= 2);
  assert.ok(ms.swingHighs.some((s) => s.label === 'HH' || s.label === 'LH'));
  assert.ok(ms.swingLows.some((s) => s.label === 'HL' || s.label === 'LL'));
  assert.ok(ms.bosEvents.length + ms.chochEvents.length >= 1);
});

test('defines all 5 required presentation-only strategy chart presets', () => {
  const ids = STRATEGY_CHART_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, ['MICRO_15', 'SNAPBACK_25', 'SWING_50', 'SMC_FVG_SWEEP', 'TREND_SR_WEEKLY_OUTLOOK']);
  for (const preset of STRATEGY_CHART_PRESETS) {
    assert.ok(preset.label.length > 0);
    assert.ok(preset.overlays.showLiveOrders === true);
  }

  const micro = resolveChartPresetForStrategy('EMA_9_21_MOMENTUM_5M');
  assert.equal(micro.id, 'MICRO_15');
  assert.equal(micro.overlays.showEma9, true);
  assert.equal(micro.overlays.showEma21, true);
  assert.equal(micro.overlays.showVwap, true);
  assert.equal(micro.overlays.showCpr, true);
  assert.equal(micro.overlays.showVolume, true);
  assert.equal(micro.overlays.showLiveOrders, true);
  assert.equal(micro.overlays.showCamarilla, false);

  const snap = resolveChartPresetForStrategy('CAMARILLA_SNAPBACK_25');
  assert.equal(snap.id, 'SNAPBACK_25');
  assert.equal(snap.overlays.showCamarilla, false);
  assert.equal(snap.overlays.showRsi, false);
  assert.equal(snap.overlays.showVwap, false);
  assert.equal(snap.overlays.showFvg, true);
  assert.equal(snap.overlays.showBosChoch, true);
  assert.equal(snap.overlays.showLiquidityCritical, true);
  assert.equal(snap.overlays.showStructureSwings, true);
  assert.equal(snap.overlays.showLiveOrders, true);
  assert.equal(snap.overlays.showEma9, false);

  const swing = resolveChartPresetForStrategy('UNIFIED_MTF_PULLBACK');
  assert.equal(swing.id, 'SWING_50');
  assert.equal(swing.overlays.showEma9, true);
  assert.equal(swing.overlays.showEma21, true);
  assert.equal(swing.overlays.showEma50, true);
  assert.equal(swing.overlays.showBosChoch, true);
  assert.equal(swing.overlays.showStructureSwings, true);
  assert.equal(swing.overlays.showLiveOrders, true);
  assert.equal(swing.overlays.showCamarilla, false);

  const smc = resolveChartPresetForStrategy('SMC_FVG_SWEEP');
  assert.equal(smc.id, 'SMC_FVG_SWEEP');
  assert.equal(smc.overlays.showFvg, true);
  assert.equal(smc.overlays.showLiquidityCritical, true);
  assert.equal(smc.overlays.showOrderBlocks, true);
  assert.equal(smc.overlays.showBosChoch, true);
  assert.equal(smc.overlays.showLiveOrders, true);
  assert.equal(smc.overlays.showEma9, false);
});
