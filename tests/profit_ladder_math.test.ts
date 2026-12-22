import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clamp,
  isSlStrictlyBeyondEntry,
  isExchangeSlConfirmedForTarget,
  resolveEffectiveTickSize,
  roundPriceToTickSize,
  roundPriceUpToTick,
  roundPriceDownToTick,
  formatLadderPriceValue,
  formatSignedUsd,
  formatSignedInr,
  computeCanonicalCprWidthPct,
} from '../src/utils/profitLadderMath.ts';

test('clamp constrains values and handles non-finite inputs', () => {
  assert.equal(clamp(50, 0, 100), 50);
  assert.equal(clamp(-5, 0, 100), 0);
  assert.equal(clamp(150, 0, 100), 100);
  assert.equal(clamp(Number.NaN, 10, 20), 10);
});

test('isSlStrictlyBeyondEntry enforces profit-side SL for LONG and SHORT', () => {
  assert.equal(isSlStrictlyBeyondEntry('LONG', 105, 100), true);
  assert.equal(isSlStrictlyBeyondEntry('LONG', 100, 100), false);
  assert.equal(isSlStrictlyBeyondEntry('LONG', 95, 100), false);
  assert.equal(isSlStrictlyBeyondEntry('SHORT', 95, 100), true);
  assert.equal(isSlStrictlyBeyondEntry('SHORT', 100, 100), false);
  assert.equal(isSlStrictlyBeyondEntry('SHORT', 105, 100), false);
});

test('isExchangeSlConfirmedForTarget respects 1-tick tolerance and beyond-entry rule', () => {
  assert.equal(
    isExchangeSlConfirmedForTarget({
      side: 'LONG',
      exchangeSl: 90100,
      targetSl: 90100.5,
      entryPrice: 90000,
      tickSize: 0.5,
      requireBeyondEntry: true,
    }),
    true
  );
  assert.equal(
    isExchangeSlConfirmedForTarget({
      side: 'LONG',
      exchangeSl: 89950,
      targetSl: 90100,
      entryPrice: 90000,
      tickSize: 0.5,
      requireBeyondEntry: true,
    }),
    false
  );
  assert.equal(
    isExchangeSlConfirmedForTarget({
      side: 'SHORT',
      exchangeSl: 89900,
      targetSl: 89900.5,
      entryPrice: 90000,
      tickSize: 0.5,
      requireBeyondEntry: true,
    }),
    true
  );
});

test('tick-size rounding, formatting, and CPR width helpers stay exact', () => {
  assert.equal(resolveEffectiveTickSize(undefined, 0.25, 1000), 0.25);
  assert.equal(roundPriceToTickSize(90123.37, 0.5), 90123.5);
  assert.equal(roundPriceUpToTick(90123.1, 0.5), 90123.5);
  assert.equal(roundPriceDownToTick(90123.9, 0.5), 90123.5);
  assert.equal(formatSignedUsd(0), '$0.00');
  assert.equal(formatSignedUsd(15.5), '+$15.50');
  assert.equal(formatSignedUsd(-4.25), '-$4.25');
  assert.equal(formatSignedInr(-100), '-₹100.00');
  assert.equal(formatLadderPriceValue(123.4), '123.40');
  assert.equal(computeCanonicalCprWidthPct(101, 99, 100), 2);
  assert.equal(computeCanonicalCprWidthPct(101, 99, 0), 0);
});
