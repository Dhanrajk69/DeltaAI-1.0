import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {
  ExchangeStopLossSynchronizer,
  StopLossWatchdogStore,
  buildProtectiveStopClientOrderId,
  resolveMandatoryStopLossPrice,
  syncNativeExchangeStopLoss,
  type ExchangeStopSyncRequest,
  type ExchangeStopSyncState,
  type ExchangeStopSyncStatus,
} from '../src/server/stopLossWatchdog';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    throw err;
  }
}

function makeTempStore(): StopLossWatchdogStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-sl-sync-'));
  return new StopLossWatchdogStore(dir);
}

function baseRequest(overrides: Partial<ExchangeStopSyncRequest> = {}): ExchangeStopSyncRequest {
  return {
    apiKey: 'test-key',
    apiSecret: 'test-secret',
    environment: 'PROD',
    symbol: 'BTCUSD',
    productId: 27,
    side: 'LONG',
    entryPrice: 70000,
    remainingContracts: 5,
    intendedStopLoss: 70300,
    tickSize: 0.5,
    initialRiskPerUnit: 400,
    requireBeyondEntry: true,
    ...overrides,
  };
}

async function runAll() {
  console.log('Running Delta Exchange India v2 Stop-Loss Synchronization Tests...');

  // ---------------------------------------------------------------------------
  // 1. SUCCESSFUL IN-PLACE UPDATE (PUT /v2/orders)
  // ---------------------------------------------------------------------------
  await test('1. Successful in-place update via PUT /v2/orders transitions SYNCING -> SYNCED and confirms price + size', async () => {
    const statuses: ExchangeStopSyncStatus[] = [];
    const openOrders: any[] = [
      {
        id: 1001,
        product_id: 27,
        product_symbol: 'BTCUSD',
        side: 'sell',
        order_type: 'market_order',
        stop_order_type: 'stop_loss_order',
        stop_price: '69600.0',
        size: 5,
        unfilled_size: 5,
        reduce_only: true,
      },
    ];
    let editCalls = 0;
    let postCalls = 0;
    let deleteCalls = 0;

    const syncer = new ExchangeStopLossSynchronizer(
      {
        fetchSignedGet: async () => ({ ok: true, status: 200, json: { success: true, result: [...openOrders] } }),
        editOrder: async (params) => {
          editCalls += 1;
          assert.equal(params.orderId, 1001);
          assert.equal(params.stopPrice, '70300.0');
          assert.equal(params.size, 5);
          assert.equal(params.isBracketOrder, false);
          openOrders[0] = { ...openOrders[0], stop_price: params.stopPrice, size: params.size, unfilled_size: params.size };
          return { ok: true, httpStatus: 200, orderId: 1001, upstreamJson: { result: openOrders[0] } };
        },
        dispatchOrder: async () => {
          postCalls += 1;
          return { ok: true, httpStatus: 200, orderId: 2002 };
        },
        cancelOrder: async () => {
          deleteCalls += 1;
          return { ok: true, status: 200 };
        },
        stopLossStore: makeTempStore(),
        onStateChange: (st) => statuses.push(st.status),
      },
      { requestTimeoutMs: 5000, maxRetries: 3, baseBackoffMs: 10 }
    );

    const res = await syncer.syncStopLoss(baseRequest());
    assert.equal(res.ok, true);
    assert.equal(res.status, 'SYNCED');
    assert.equal(res.action, 'EDITED_IN_PLACE');
    assert.equal(res.intendedStopLoss, 70300);
    assert.equal(res.confirmedStopLoss, 70300);
    assert.equal(res.confirmedContracts, 5);
    assert.equal(editCalls, 1);
    assert.equal(postCalls, 0);
    assert.equal(deleteCalls, 0);
    assert.ok(statuses.includes('SYNCING'));
    assert.equal(statuses[statuses.length - 1], 'SYNCED');
  });

  // ---------------------------------------------------------------------------
  // 2. BRACKET open_order_not_found FALLBACK -> STRICT PLACE-BEFORE-CANCEL
  // ---------------------------------------------------------------------------
  await test('2. Bracket open_order_not_found falls back to Place-Before-Cancel POST /v2/orders with idempotent <=32 char client_order_id', async () => {
    const callOrder: string[] = [];
    const openOrders: any[] = [
      {
        id: 1010,
        product_id: 27,
        product_symbol: 'BTCUSD',
        side: 'sell',
        order_type: 'market_order',
        stop_order_type: 'stop_loss_order',
        stop_price: '69600.0',
        size: 5,
        unfilled_size: 5,
        reduce_only: true,
      },
    ];
    const capturedPayloads: Record<string, any>[] = [];

    const syncer = new ExchangeStopLossSynchronizer(
      {
        fetchSignedGet: async () => ({ ok: true, status: 200, json: { success: true, result: [...openOrders] } }),
        editOrder: async () => {
          callOrder.push('PUT');
          return { ok: false, httpStatus: 400, errorMessage: 'open_order_not_found' };
        },
        dispatchOrder: async ({ orderPayload }) => {
          callOrder.push('POST');
          capturedPayloads.push(orderPayload);
          const created = {
            id: 2020,
            ...orderPayload,
            unfilled_size: orderPayload.size,
          };
          openOrders.push(created);
          return { ok: true, httpStatus: 200, orderId: 2020, orderResult: created };
        },
        cancelOrder: async ({ orderId }) => {
          callOrder.push(`DELETE:${orderId}`);
          const idx = openOrders.findIndex((o) => o.id === orderId);
          if (idx >= 0) openOrders.splice(idx, 1);
          return { ok: true, status: 200 };
        },
        stopLossStore: makeTempStore(),
      },
      { requestTimeoutMs: 5000, maxRetries: 3, baseBackoffMs: 10 }
    );

    const res = await syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70600, remainingContracts: 5 }));
    assert.equal(res.ok, true);
    assert.equal(res.status, 'SYNCED');
    assert.equal(res.action, 'REPLACED_PLACE_BEFORE_CANCEL');
    assert.equal(res.orderId, 2020);
    assert.equal(res.confirmedStopLoss, 70600);
    // Strict Place-Before-Cancel ordering: POST must complete BEFORE DELETE!
    assert.deepEqual(callOrder, ['PUT', 'POST', 'DELETE:1010']);
    assert.equal(capturedPayloads.length, 1);
    const capturedPayload = capturedPayloads[0];
    assert.equal(capturedPayload.reduce_only, true);
    assert.equal(capturedPayload.stop_order_type, 'stop_loss_order');
    assert.equal(capturedPayload.side, 'sell');
    assert.equal(capturedPayload.size, 5);
    assert.ok(typeof capturedPayload.client_order_id === 'string' && capturedPayload.client_order_id.length > 0 && capturedPayload.client_order_id.length <= 32);
  });

  // ---------------------------------------------------------------------------
  // 3A. TIMEOUT + POST-TIMEOUT RECONCILIATION (STOP ACTUALLY LANDED ON EXCHANGE)
  // ---------------------------------------------------------------------------
  await test('3A. Timeout on POST triggers RECONCILING and detects stop that landed via client_order_id without placing duplicate', async () => {
    const statuses: ExchangeStopSyncStatus[] = [];
    const openOrders: any[] = [
      {
        id: 1030,
        product_id: 27,
        product_symbol: 'BTCUSD',
        side: 'sell',
        order_type: 'market_order',
        stop_order_type: 'stop_loss_order',
        stop_price: '69600.0',
        size: 5,
        unfilled_size: 5,
        reduce_only: true,
      },
    ];
    let postCalls = 0;
    let cancelledIds: Array<string | number> = [];

    const syncer = new ExchangeStopLossSynchronizer(
      {
        fetchSignedGet: async () => ({ ok: true, status: 200, json: { success: true, result: [...openOrders] } }),
        editOrder: async () => ({ ok: false, httpStatus: 400, errorMessage: 'open_order_not_found' }),
        dispatchOrder: async ({ orderPayload }) => {
          postCalls += 1;
          // Simulate exchange actually accepting the order right as the client 5s timeout fires!
          openOrders.push({
            id: 2030,
            ...orderPayload,
            unfilled_size: orderPayload.size,
          });
          await new Promise((r) => setTimeout(r, 150)); // exceeds 60ms test timeout
          return { ok: true, httpStatus: 200, orderId: 2030 };
        },
        cancelOrder: async ({ orderId }) => {
          cancelledIds.push(orderId);
          return { ok: true, status: 200 };
        },
        stopLossStore: makeTempStore(),
        onStateChange: (st) => statuses.push(st.status),
      },
      { requestTimeoutMs: 60, maxRetries: 3, baseBackoffMs: 10 }
    );

    const res = await syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70600 }));
    assert.equal(res.ok, true);
    assert.equal(res.status, 'SYNCED');
    assert.equal(res.reconciledAfterTimeout, true);
    assert.equal(res.action, 'RECONCILED_SYNCED');
    assert.equal(res.orderId, 2030);
    assert.equal(res.confirmedStopLoss, 70600);
    assert.equal(postCalls, 1, 'Must NOT blindly submit a duplicate POST after reconciliation confirms landing');
    assert.deepEqual(cancelledIds, [1030], 'Old superseded stop cancelled only AFTER reconciliation confirmed new stop');
    assert.ok(statuses.includes('RECONCILING'));
    assert.equal(statuses[statuses.length - 1], 'SYNCED');
  });

  // ---------------------------------------------------------------------------
  // 3B. TIMEOUT + POST-TIMEOUT RECONCILIATION (STOP DID NOT LAND -> RETRY -> SYNCED)
  // ---------------------------------------------------------------------------
  await test('3B. Timeout where stop did NOT land transitions RECONCILING -> RETRYING -> SYNCED (never assumes success)', async () => {
    const statuses: ExchangeStopSyncStatus[] = [];
    const openOrders: any[] = [
      {
        id: 1040,
        product_id: 27,
        product_symbol: 'BTCUSD',
        side: 'sell',
        order_type: 'market_order',
        stop_order_type: 'stop_loss_order',
        stop_price: '69600.0',
        size: 5,
        unfilled_size: 5,
        reduce_only: true,
      },
    ];
    let editAttempts = 0;

    const syncer = new ExchangeStopLossSynchronizer(
      {
        fetchSignedGet: async () => ({ ok: true, status: 200, json: { success: true, result: [...openOrders] } }),
        editOrder: async (params) => {
          editAttempts += 1;
          if (editAttempts === 1) {
            // Timed out and did NOT apply on exchange
            return { ok: false, httpStatus: 504, isTimeout: true, errorMessage: 'Upstream request timeout' };
          }
          openOrders[0] = { ...openOrders[0], stop_price: params.stopPrice, size: params.size, unfilled_size: params.size };
          return { ok: true, httpStatus: 200, orderId: 1040, upstreamJson: { result: openOrders[0] } };
        },
        dispatchOrder: async () => ({ ok: false, httpStatus: 500 }),
        cancelOrder: async () => ({ ok: true, status: 200 }),
        stopLossStore: makeTempStore(),
        onStateChange: (st) => statuses.push(st.status),
      },
      { requestTimeoutMs: 500, maxRetries: 3, baseBackoffMs: 10 }
    );

    const res = await syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70300 }));
    assert.equal(res.ok, true);
    assert.equal(res.status, 'SYNCED');
    assert.equal(res.attempts, 2);
    assert.equal(editAttempts, 2);
    assert.ok(statuses.includes('RECONCILING'));
    assert.ok(statuses.includes('RETRYING'));
    assert.equal(statuses[statuses.length - 1], 'SYNCED');
  });

  // ---------------------------------------------------------------------------
  // 4. DUPLICATE & CONCURRENT REQUESTS (SINGLE-FLIGHT LOCK + COALESCING)
  // ---------------------------------------------------------------------------
  await test('4. Single-flight lock dedupes duplicate simultaneous calls and coalesces tighter updates without overlapping writes', async () => {
    const openOrders: any[] = [
      {
        id: 1050,
        product_id: 27,
        product_symbol: 'BTCUSD',
        side: 'sell',
        order_type: 'market_order',
        stop_order_type: 'stop_loss_order',
        stop_price: '69600.0',
        size: 5,
        unfilled_size: 5,
        reduce_only: true,
      },
    ];
    let activeWrites = 0;
    let maxConcurrentWrites = 0;
    const writtenPrices: string[] = [];

    const syncer = new ExchangeStopLossSynchronizer(
      {
        fetchSignedGet: async () => ({ ok: true, status: 200, json: { success: true, result: [...openOrders] } }),
        editOrder: async (params) => {
          activeWrites += 1;
          maxConcurrentWrites = Math.max(maxConcurrentWrites, activeWrites);
          writtenPrices.push(params.stopPrice);
          await new Promise((r) => setTimeout(r, 35));
          openOrders[0] = { ...openOrders[0], stop_price: params.stopPrice, size: params.size, unfilled_size: params.size };
          activeWrites -= 1;
          return { ok: true, httpStatus: 200, orderId: 1050, upstreamJson: { result: openOrders[0] } };
        },
        dispatchOrder: async () => ({ ok: false }),
        cancelOrder: async () => ({ ok: true, status: 200 }),
        stopLossStore: makeTempStore(),
      },
      { requestTimeoutMs: 5000, maxRetries: 3, baseBackoffMs: 10 }
    );

    // Fire 2 identical requests + 2 progressively tighter requests simultaneously
    const p1 = syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70300 }));
    const pDup = syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70300 })); // duplicate -> coalesced onto p1
    const pTight1 = syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70600 })); // tighter -> queued
    const pTight2 = syncer.syncStopLoss(baseRequest({ intendedStopLoss: 71000 })); // even tighter -> replaces queued pendingNext

    const [r1, rDup, rTight1, rTight2] = await Promise.all([p1, pDup, pTight1, pTight2]);
    assert.equal(maxConcurrentWrites, 1, 'Single-flight lock must NEVER allow overlapping writes');
    assert.equal(r1.ok, true);
    assert.equal(rDup.coalesced, true);
    assert.equal(rTight1.confirmedStopLoss, 71000);
    assert.equal(rTight2.confirmedStopLoss, 71000);
    // Only TWO exchange writes total: initial 70300 and final coalesced 71000 (70600 was coalesced away!)
    assert.deepEqual(writtenPrices, ['70300.0', '71000.0']);
  });

  // ---------------------------------------------------------------------------
  // 5. API FAILURE (5XX): PRESERVES OLD STOP, SEPARATES INTENDED VS CONFIRMED, TRIGGERS FAIL-SAFE
  // ---------------------------------------------------------------------------
  await test('5. API failure exhausts retries -> FAILED, NEVER cancels existing stop, separates intended vs confirmed, triggers fail-safe hook', async () => {
    const openOrders: any[] = [
      {
        id: 1060,
        product_id: 27,
        product_symbol: 'BTCUSD',
        side: 'sell',
        order_type: 'market_order',
        stop_order_type: 'stop_loss_order',
        stop_price: '69600.0',
        size: 5,
        unfilled_size: 5,
        reduce_only: true,
      },
    ];
    let deleteCalls = 0;
    let failSafeCalled = false;
    let failSafeState: ExchangeStopSyncState | null = null;

    const syncer = new ExchangeStopLossSynchronizer(
      {
        fetchSignedGet: async () => ({ ok: true, status: 200, json: { success: true, result: [...openOrders] } }),
        editOrder: async () => ({ ok: false, httpStatus: 503, errorMessage: 'Delta exchange temporarily unavailable' }),
        dispatchOrder: async () => ({ ok: false, httpStatus: 503, errorMessage: 'Delta exchange temporarily unavailable' }),
        cancelOrder: async () => {
          deleteCalls += 1;
          return { ok: true, status: 200 };
        },
        stopLossStore: makeTempStore(),
        onVerificationFailed: (st) => {
          failSafeCalled = true;
          failSafeState = st;
        },
      },
      { requestTimeoutMs: 500, maxRetries: 3, baseBackoffMs: 10 }
    );

    const res = await syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70600 }));
    assert.equal(res.ok, false);
    assert.equal(res.status, 'FAILED');
    assert.equal(res.attempts, 3);
    assert.equal(deleteCalls, 0, 'CRITICAL: Must NEVER cancel old protective stop on failure');
    assert.equal(res.oldStopPreserved, true);
    assert.equal(res.intendedStopLoss, 70600);
    assert.equal(res.confirmedStopLoss, 69600, 'Confirmed stop must reflect actual exchange stop, NOT intended stop');
    assert.equal(failSafeCalled, true, 'Fail-safe alert hook must fire on verification failure');
    assert.equal(failSafeState!.status, 'FAILED');
    assert.equal(failSafeState!.intendedStopLoss, 70600);
    assert.equal(failSafeState!.confirmedStopLoss, 69600);
  });

  // ---------------------------------------------------------------------------
  // 6. DISCONNECTION (NETWORK ERRORS): NEVER FABRICATES SYNCED
  // ---------------------------------------------------------------------------
  await test('6. Network disconnection fails safely without fabricating SYNCED and triggers fail-safe hook', async () => {
    let failSafeCalls = 0;
    const syncer = new ExchangeStopLossSynchronizer(
      {
        fetchSignedGet: async () => {
          throw new Error('ECONNRESET: socket hang up');
        },
        editOrder: async () => {
          throw new Error('ECONNRESET: socket hang up');
        },
        dispatchOrder: async () => {
          throw new Error('ECONNRESET: socket hang up');
        },
        cancelOrder: async () => ({ ok: false, status: 0 }),
        stopLossStore: makeTempStore(),
        onVerificationFailed: () => {
          failSafeCalls += 1;
        },
      },
      { requestTimeoutMs: 500, maxRetries: 2, baseBackoffMs: 10 }
    );

    const res = await syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70300 }));
    assert.equal(res.ok, false);
    assert.equal(res.status, 'FAILED');
    assert.equal(res.confirmedStopLoss, null);
    assert.equal(res.attempts, 2);
    assert.equal(failSafeCalls, 1);
  });

  // ---------------------------------------------------------------------------
  // 7. QUANTITY RECONCILIATION AFTER MANUAL PARTIAL CLOSE (5 -> 3 CONTRACTS)
  // ---------------------------------------------------------------------------
  await test('7. Reconciles exchange stop size from 5 -> 3 contracts after manual partial close even when price matches', async () => {
    const openOrders: any[] = [
      {
        id: 1070,
        product_id: 27,
        product_symbol: 'BTCUSD',
        side: 'sell',
        order_type: 'market_order',
        stop_order_type: 'stop_loss_order',
        stop_price: '70300.0',
        size: 5,
        unfilled_size: 5,
        reduce_only: true,
      },
    ];
    let editedSize = 0;

    const syncer = new ExchangeStopLossSynchronizer(
      {
        fetchSignedGet: async () => ({ ok: true, status: 200, json: { success: true, result: [...openOrders] } }),
        editOrder: async (params) => {
          editedSize = Number(params.size || 0);
          openOrders[0] = { ...openOrders[0], size: params.size, unfilled_size: params.size };
          return { ok: true, httpStatus: 200, orderId: 1070, upstreamJson: { result: openOrders[0] } };
        },
        dispatchOrder: async () => ({ ok: false }),
        cancelOrder: async () => ({ ok: true, status: 200 }),
        stopLossStore: makeTempStore(),
      },
      { requestTimeoutMs: 5000, maxRetries: 3, baseBackoffMs: 10 }
    );

    const res = await syncer.syncStopLoss(baseRequest({ intendedStopLoss: 70300, remainingContracts: 3 }));
    assert.equal(res.ok, true);
    assert.equal(res.status, 'SYNCED');
    assert.equal(editedSize, 3);
    assert.equal(res.confirmedContracts, 3);
  });

  // ---------------------------------------------------------------------------
  // 8. syncNativeExchangeStopLoss PLACE-BEFORE-CANCEL & resolveMandatoryStopLossPrice
  // ---------------------------------------------------------------------------
  await test('8. syncNativeExchangeStopLoss enforces Place-Before-Cancel & resolveMandatoryStopLossPrice preserves profit-side stops', async () => {
    // Profit-side stops must be preserved when allowProfitSide = true
    assert.equal(
      resolveMandatoryStopLossPrice({
        side: 'LONG',
        entryPrice: 70000,
        requestedStopLoss: 71000,
        allowProfitSide: true,
      }),
      71000
    );
    assert.equal(
      resolveMandatoryStopLossPrice({
        side: 'SHORT',
        entryPrice: 70000,
        requestedStopLoss: 69000,
        allowProfitSide: true,
      }),
      69000
    );

    // Client order ID must always stay <= 32 chars even for long decimal prices
    const cid = buildProtectiveStopClientOrderId({
      productId: 999999,
      symbol: 'BTCUSD',
      side: 'SHORT',
      stopPriceStr: '123456.789012345',
      remainingContracts: 10000,
    });
    assert.ok(cid.length <= 32, `client_order_id length ${cid.length} exceeds 32 chars: ${cid}`);

    // If POST fails in syncNativeExchangeStopLoss, old stop must NOT be cancelled
    let cancelCalledOnFail = false;
    const failRes = await syncNativeExchangeStopLoss({
      apiKey: 'k',
      apiSecret: 's',
      environment: 'PROD',
      productId: 27,
      productSymbol: 'BTCUSD',
      canonicalSymbol: 'BTCUSDT',
      positionSide: 'LONG',
      remainingContracts: 5,
      stopLossPrice: 70600,
      entryPrice: 70000,
      store: makeTempStore(),
      fetchSignedGet: async () => ({
        ok: true,
        status: 200,
        json: {
          result: [
            {
              id: 5001,
              product_id: 27,
              product_symbol: 'BTCUSD',
              side: 'sell',
              stop_order_type: 'stop_loss_order',
              stop_price: '69600',
              size: 5,
              reduce_only: true,
            },
          ],
        },
      }),
      dispatchOrder: async () => ({ ok: false, httpStatus: 500, errorMessage: 'exchange error' }),
      cancelOrder: async () => {
        cancelCalledOnFail = true;
        return { ok: true, status: 200 };
      },
    });
    assert.equal(failRes.ok, false);
    assert.equal(cancelCalledOnFail, false, 'Place-Before-Cancel must NEVER cancel existing stop when replacement fails');
    assert.equal(failRes.oldStopPreserved, true);
  });

  console.log(`\nAll ${passed} Exchange Stop-Loss Synchronization tests PASSED!`);
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
