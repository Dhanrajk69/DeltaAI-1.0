import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSqueezeMomentum,
  type BasicOhlcvBar,
} from '../src/utils/swingChartIndicators.ts';

describe('computeSqueezeMomentum', () => {
  it('detects sqzOn during tight compression (BB inside KC) and sqzOff on volatility breakout', () => {
    const candles: BasicOhlcvBar[] = [];
    const baseTime = Date.UTC(2025, 0, 6, 0, 0, 0);

    // 30 bars of ultra-tight close consolidation with wide high-low wicks -> BB stdDev << KC True Range -> sqzOn
    for (let i = 0; i < 30; i++) {
      candles.push({
        time: baseTime + i * 3600_000,
        high: 105,
        low: 95,
        close: 100 + (i % 2 === 0 ? 0.2 : -0.2),
        volume: 100,
      });
    }

    // 25 bars of accelerating directional breakout -> BB expands outside KC -> sqzOff & rising momentum (LIME)
    for (let i = 0; i < 25; i++) {
      const price = 100 + (i + 1) * 4 + i * i * 0.2;
      candles.push({
        time: baseTime + (30 + i) * 3600_000,
        high: price + 0.5,
        low: price - 0.5,
        close: price,
        volume: 500,
      });
    }

    const res = computeSqueezeMomentum(candles, {
      bbLength: 20,
      bbMult: 2.0,
      kcLength: 20,
      kcMult: 1.5,
    });

    assert.equal(res.length, candles.length);
    // Compression phase
    assert.equal(res[29].sqzOn, true);
    assert.equal(res[29].sqzOff, false);
    assert.equal(res[29].state, 'ON');

    // Breakout release phase
    assert.equal(res[res.length - 1].sqzOff, true);
    assert.equal(res[res.length - 1].sqzOn, false);
    assert.equal(res[res.length - 1].state, 'OFF');
    assert.ok((res[res.length - 1].value ?? 0) > 0);
    assert.equal(res[res.length - 1].color, 'LIME');
  });

  it('classifies LIME, GREEN, RED, and MAROON momentum bars accurately across a sine cycle', () => {
    const candles: BasicOhlcvBar[] = [];
    const baseTime = Date.UTC(2025, 0, 6, 0, 0, 0);
    for (let i = 0; i < 120; i++) {
      const close = 100 + Math.sin(i * 0.25) * 15;
      candles.push({
        time: baseTime + i * 3600_000,
        high: close + 1,
        low: close - 1,
        close,
        volume: 100,
      });
    }

    const res = computeSqueezeMomentum(candles);
    const colors = new Set(res.map((p) => p.color).filter(Boolean));
    assert.ok(colors.has('LIME'), 'expected LIME (positive rising)');
    assert.ok(colors.has('GREEN'), 'expected GREEN (positive falling)');
    assert.ok(colors.has('RED'), 'expected RED (negative falling)');
    assert.ok(colors.has('MAROON'), 'expected MAROON (negative rising)');
  });

  it('keeps initial warmup bars undefined until the 20-bar linear regression window fills', () => {
    const candles: BasicOhlcvBar[] = [];
    const baseTime = Date.UTC(2025, 0, 6, 0, 0, 0);
    for (let i = 0; i < 40; i++) {
      candles.push({
        time: baseTime + i * 3600_000,
        high: 101 + i,
        low: 99 + i,
        close: 100 + i,
        volume: 100,
      });
    }

    const res = computeSqueezeMomentum(candles);
    assert.equal(res[0].value, undefined);
    assert.equal(res[37].value, undefined);
    assert.ok(res[38].value !== undefined && Number.isFinite(res[38].value));
    assert.ok(res[39].value !== undefined && Number.isFinite(res[39].value));
  });
});
