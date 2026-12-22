import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OrderSafetyEngine } from '../src/server/orderSafetyEngine';
import { loadEngineState, saveEngineState } from '../src/server/engineStateStore';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

async function main() {
  console.log('\n=== ORDER SAFETY, RECONCILIATION & STATE SYNC TESTS ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-safety-'));

  await test('1. Idempotency deduplication blocks duplicate active orders', () => {
    const engine = new OrderSafetyEngine(tmpDir);
    const first = engine.registerOrDeduplicateOrder({
      idempotencyKey: 'KEY-FVG-001',
      symbol: 'BTCUSD',
      strategyId: 'SMC_FVG_SWEEP',
      side: 'LONG',
      requestedContracts: 20,
      orderType: 'limit_order',
      limitPrice: 80000,
    });
    assert.equal(first.duplicate, false);

    engine.transitionState('KEY-FVG-001', 'SUBMITTED');
    const dup = engine.registerOrDeduplicateOrder({
      idempotencyKey: 'KEY-FVG-001',
      symbol: 'BTCUSD',
      strategyId: 'SMC_FVG_SWEEP',
      side: 'LONG',
      requestedContracts: 20,
      orderType: 'limit_order',
      limitPrice: 80000,
    });
    assert.equal(dup.duplicate, true);
    assert.equal(engine.getPublicSnapshot().duplicateBlocksCount, 1);
  });

  await test('2. Concurrent symbol/account lock strictly serializes racing order submissions', async () => {
    const engine = new OrderSafetyEngine(tmpDir);
    const orderSeq: string[] = [];

    const runWorker = async (label: string, delayMs: number) => {
      const release = await engine.acquireSymbolOrderLock('LIVE:ABC123', 'BTCUSD');
      orderSeq.push(`${label}:start`);
      await new Promise((r) => setTimeout(r, delayMs));
      orderSeq.push(`${label}:end`);
      release();
    };

    await Promise.all([runWorker('mac', 35), runWorker('android', 10)]);
    assert.deepEqual(orderSeq, ['mac:start', 'mac:end', 'android:start', 'android:end']);
  });

  await test('3. Uncertain timeout queries live exchange orders BEFORE permitting retry & reconciles partial fill', async () => {
    const engine = new OrderSafetyEngine(tmpDir);
    const reg = engine.registerOrDeduplicateOrder({
      idempotencyKey: 'KEY-TIMEOUT-PARTIAL',
      clientOrderId: 'cl-timeout-99',
      symbol: 'ETHUSD',
      strategyId: 'CAMARILLA_SNAPBACK_25',
      side: 'SHORT',
      requestedContracts: 50,
      orderType: 'market_order',
    });
    assert.equal(reg.duplicate, false);
    engine.transitionState('KEY-TIMEOUT-PARTIAL', 'SUBMITTED');

    const reconciledFound = await engine.reconcileUncertainOrderTimeout({
      idempotencyKey: 'KEY-TIMEOUT-PARTIAL',
      fetchOpenOrders: async () => [
        {
          id: 987654,
          client_order_id: 'cl-timeout-99',
          product_symbol: 'ETHUSD',
          state: 'open',
          size: 50,
          unfilled_size: 20,
          average_fill_price: 2950.5,
        },
      ],
    });
    assert.equal(reconciledFound.foundOnExchange, true);
    assert.equal(reconciledFound.resolvedState, 'PARTIALLY_FILLED');
    assert.equal(reconciledFound.allowRetry, false);
    assert.equal(reconciledFound.record?.filledContracts, 30);
    assert.equal(reconciledFound.record?.remainingContracts, 20);
    assert.equal(reconciledFound.record?.avgFillPrice, 2950.5);

    // Case when order never reached exchange
    engine.registerOrDeduplicateOrder({
      idempotencyKey: 'KEY-TIMEOUT-MISSING',
      clientOrderId: 'cl-missing-01',
      symbol: 'ETHUSD',
      side: 'LONG',
      requestedContracts: 10,
      orderType: 'limit_order',
    });
    engine.transitionState('KEY-TIMEOUT-MISSING', 'SUBMITTED');
    const reconciledMissing = await engine.reconcileUncertainOrderTimeout({
      idempotencyKey: 'KEY-TIMEOUT-MISSING',
      fetchOpenOrders: async () => [],
      fetchOrderHistory: async () => [],
    });
    assert.equal(reconciledMissing.foundOnExchange, false);
    assert.equal(reconciledMissing.resolvedState, 'FAILED');
    assert.equal(reconciledMissing.allowRetry, true);
  });

  await test('4. Rate limit 429 exponential backoff activates and clears cleanly', () => {
    const engine = new OrderSafetyEngine(tmpDir);
    const now = 1_700_000_000_000;
    const d1 = engine.recordRateLimit429(undefined, now);
    const d2 = engine.recordRateLimit429(undefined, now);
    assert.ok(d2 > d1);
    assert.ok(engine.getRateLimitBackoffRemainingMs(now) >= d2);
    engine.clearRateLimit429();
    assert.equal(engine.getRateLimitBackoffRemainingMs(now), 0);
  });

  await test('5. Authoritative engineStateStore persists independent FVG target & Options lock', () => {
    const saved = saveEngineState(tmpDir, {
      activeStrategyMode: 'SMC_FVG_SWEEP',
      strategyTargets: {
        micro15Usd: 15,
        snapback25Usd: 25,
        swing50Usd: 50,
        fvgSweepUsd: 15,
        extendedRunnerEnabled: true,
      },
      optionsStrategyLock: {
        activeStrategyName: 'Short Strangle',
        strategyGroupId: 'OPT-BTC-1',
        acquiredAt: Date.now(),
        status: 'LOCKED',
        lifecycleState: 'POSITION_ACTIVE',
      },
    });
    const reloaded = loadEngineState(tmpDir);
    assert.equal(reloaded.activeStrategyMode, 'SMC_FVG_SWEEP');
    assert.equal(reloaded.strategyTargets?.fvgSweepUsd, 15);
    assert.equal(reloaded.strategyTargets?.extendedRunnerEnabled, true);
    assert.equal(reloaded.optionsStrategyLock?.activeStrategyName, 'Short Strangle');
    assert.equal(saved.activeStrategyMode, reloaded.activeStrategyMode);
  });

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`ALL ${passed} ORDER SAFETY & SYNC TESTS PASSED.\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
