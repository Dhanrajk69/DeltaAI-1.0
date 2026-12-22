import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeContractSymbol,
  matchesPositionIdentifier,
  resolvePositionCloseKey,
} from '../src/utils/positionMatcher.ts';

test('normalizeContractSymbol maps USDT perp aliases to USD and preserves options', () => {
  assert.equal(normalizeContractSymbol('BTCUSDT'), 'BTCUSD');
  assert.equal(normalizeContractSymbol('btcusd'), 'BTCUSD');
  assert.equal(normalizeContractSymbol('ETHUSDT'), 'ETHUSD');
  assert.equal(normalizeContractSymbol('solusdt'), 'SOLUSD');
  assert.equal(normalizeContractSymbol('C-BTC-92000-201226'), 'C-BTC-92000-201226');
  assert.equal(normalizeContractSymbol('p-eth-3000-201226'), 'P-ETH-3000-201226');
  assert.equal(normalizeContractSymbol(''), '');
});

test('matchesPositionIdentifier matches by id, product_id, and BTCUSDT<->BTCUSD aliases', () => {
  const perpPos = {
    id: 'pos-btc-1',
    product_id: 27,
    symbol: 'BTCUSDT',
    rawSymbol: 'BTCUSD',
    product_symbol: 'BTCUSD',
  };

  assert.equal(matchesPositionIdentifier(perpPos, 'pos-btc-1'), true);
  assert.equal(matchesPositionIdentifier(perpPos, '27'), true);
  assert.equal(matchesPositionIdentifier(perpPos, 'BTCUSD'), true);
  assert.equal(matchesPositionIdentifier(perpPos, 'BTCUSDT'), true);
  assert.equal(matchesPositionIdentifier(perpPos, 'ethusd'), false);
  assert.equal(
    matchesPositionIdentifier(perpPos, 'unknown-id', { product_id: 27 }),
    true
  );
  assert.equal(
    matchesPositionIdentifier(perpPos, 'unknown-id', { symbol: 'BTCUSD' }),
    true
  );

  const optionPos = {
    id: 'opt-1',
    product_id: 19901,
    symbol: 'C-BTC-92000-201226',
  };
  assert.equal(matchesPositionIdentifier(optionPos, 'c-btc-92000-201226'), true);
  assert.equal(matchesPositionIdentifier(optionPos, '19901'), true);
  assert.equal(matchesPositionIdentifier(optionPos, 'BTCUSD'), false);
});

test('resolvePositionCloseKey prefers id, then product_id, then raw/product/display symbol', () => {
  assert.equal(
    resolvePositionCloseKey({ id: 'p-1', product_id: 27, symbol: 'BTCUSDT' }),
    'p-1'
  );
  assert.equal(
    resolvePositionCloseKey({ product_id: 27, rawSymbol: 'BTCUSD', symbol: 'BTCUSDT' }),
    '27'
  );
  assert.equal(
    resolvePositionCloseKey({ rawSymbol: 'BTCUSD', symbol: 'BTCUSDT' }),
    'BTCUSD'
  );
  assert.equal(
    resolvePositionCloseKey({ product_symbol: 'ETHUSD', symbol: 'ETHUSDT' }),
    'ETHUSD'
  );
  assert.equal(resolvePositionCloseKey({ symbol: 'SOLUSDT' }), 'SOLUSDT');
});
