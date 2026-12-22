/**
 * Authoritative Perpetual & Option Contract Value + WebSocket Ticker Mark-Price Sanitizer.
 *
 * Shared across server.ts, PortfolioContext.tsx, useDeltaWebSocket.ts,
 * useOptionsStrategyEngine.ts, useSniperScalpingEngine.ts, and App.tsx so neither
 * BTC/ETH/altcoin perpetuals NOR call/put options ever jump 10x/100x/1000x from
 * missing/poisoned `contract_value` or transient empty-orderbook WebSocket flashes
 * (`<= 0`, `NaN`, or `> 80%` single-tick spikes).
 */

import { getPairSpec } from './pairSpecs';

export const MAX_SINGLE_TICK_MARK_DEVIATION = 0.8; // 80% max single-tick move
export const MAX_OPTION_SINGLE_TICK_DEVIATION = 0.35; // 35% max single-tick move for options

/**
 * Returns true if the given symbol or contract_type represents a Delta Exchange
 * India call or put option (e.g. C-BTC-..., P-BTC-..., C-ETH-..., P-ETH-...).
 */
export function isOptionContractSymbol(symbol?: string | null, contractType?: string | null): boolean {
  const ct = String(contractType || '').trim().toLowerCase();
  if (ct === 'call_options' || ct === 'put_options' || ct.includes('option')) {
    return true;
  }
  const sym = String(symbol || '').trim().toUpperCase();
  return sym.startsWith('C-') || sym.startsWith('P-');
}

/**
 * Extracts the underlying asset from a Delta Exchange option symbol (e.g. P-ETH-2000-141226 -> ETH).
 */
export function extractOptionUnderlying(symbol?: string | null): string {
  const sym = String(symbol || '').trim().toUpperCase();
  const match = sym.match(/^(?:C|P)-([A-Z0-9]+)-/);
  if (match && match[1]) return match[1];
  if (sym.includes('BTC')) return 'BTC';
  if (sym.includes('ETH')) return 'ETH';
  if (sym.includes('SOL')) return 'SOL';
  return '';
}

/**
 * Resolves the authoritative Delta Exchange India `contract_value` for an option contract.
 * - Uses `product.contract_value` when valid and consistent with the underlying.
 * - Defaults strictly to `0.001` for BTC options (`C-BTC-*`, `P-BTC-*`) and `0.01` for ETH
 *   options (`C-ETH-*`, `P-ETH-*`) — NEVER raw `1` / unscaled contracts.
 * - Rejects poisoned `contract_value >= 0.1` on BTC options or `>= 0.5` on ETH options
 *   that previously occurred when perpetual/default fallbacks leaked `1`.
 */
export function resolveOptionContractValue(
  symbol?: string | null,
  rawContractValue?: unknown,
  contractType?: string | null
): number {
  const underlying = extractOptionUnderlying(symbol);
  const parsed = Number(rawContractValue);
  const isPositiveFinite = Number.isFinite(parsed) && parsed > 0;

  if (underlying === 'BTC') {
    if (isPositiveFinite && parsed < 0.1) return parsed;
    return 0.001;
  }

  if (underlying === 'ETH') {
    if (isPositiveFinite && parsed < 0.5) return parsed;
    return 0.01;
  }

  if (isPositiveFinite) {
    return parsed;
  }

  if (isOptionContractSymbol(symbol, contractType)) {
    return underlying === 'ETH' ? 0.01 : 0.001;
  }

  return 1;
}

/**
 * Resolves the authoritative Delta Exchange India `contract_value` for ANY contract
 * (both Call/Put Options AND Perpetual Futures such as BTCUSD, ETHUSD, SOLUSD, BNBUSD, PAXGUSD, etc.).
 *
 * - For options: delegates strictly to `resolveOptionContractValue` (`0.001` BTC / `0.01` ETH).
 * - For perpetuals: uses `product.contract_value` when valid, falling back to `getPairSpec(symbol).contractSize`,
 *   and rejects a poisoned `1` whenever the pair's authoritative Delta `contractSize` is fractional (`< 1`,
 *   e.g. BTCUSD `0.001`, ETHUSD `0.01`, SOLUSD `0.1`, BNBUSD `0.01`, PAXGUSD `0.01`).
 */
export function resolveContractValue(
  symbol?: string | null,
  rawContractValue?: unknown,
  contractType?: string | null
): number {
  if (isOptionContractSymbol(symbol, contractType)) {
    return resolveOptionContractValue(symbol, rawContractValue, contractType);
  }

  const spec = getPairSpec(symbol || undefined);
  const specContractSize = Number(spec?.contractSize);
  const defaultVal = Number.isFinite(specContractSize) && specContractSize > 0 ? specContractSize : 1;
  const parsed = Number(rawContractValue);

  if (Number.isFinite(parsed) && parsed > 0) {
    // Guard against a poisoned fallback `1` overriding fractional perpetual contracts (BTC 0.001, ETH 0.01, SOL 0.1, PAXG 0.01, etc.)
    if (defaultVal < 1 && Math.abs(parsed - 1) < 1e-9) {
      return defaultVal;
    }
    return parsed;
  }

  return defaultVal;
}

/**
 * Validates an incoming WebSocket or REST `mark_price` for ANY contract (perpetual OR option):
 * - Rejects `<= 0`, `NaN`, or non-finite values.
 * - When a previous valid mark price exists (`> 0`), rejects any single-tick
 *   deviation strictly greater than `maxSingleTickDeviation` (default `0.80` = 80%)
 *   so transient empty-orderbook flashes never spike SYNCED UPNL, TOTAL UPNL, or trigger false SL alerts.
 */

export function isValidOptionMarkPrice(
  candidateMark: unknown,
  prevValidMark?: unknown,
  maxSingleTickDeviation: number = MAX_OPTION_SINGLE_TICK_DEVIATION
): boolean {
  const next = Number(candidateMark);
  if (!Number.isFinite(next) || next <= 0) {
    return false;
  }
  const prev = Number(prevValidMark);
  if (Number.isFinite(prev) && prev > 0) {
    const relativeMove = Math.abs(next - prev) / prev;
    if (relativeMove > maxSingleTickDeviation) {
      return false;
    }
  }
  return true;
}

export function isValidLiveMarkPrice(
  candidateMark: unknown,
  prevValidMark?: unknown,
  maxSingleTickDeviation: number = MAX_SINGLE_TICK_MARK_DEVIATION,
  isOption: boolean = false
): boolean {
  if (isOption) {
    return isValidOptionMarkPrice(candidateMark, prevValidMark, MAX_OPTION_SINGLE_TICK_DEVIATION);
  }
  const next = Number(candidateMark);
  if (!Number.isFinite(next) || next <= 0) {
    return false;
  }
  const prev = Number(prevValidMark);
  if (Number.isFinite(prev) && prev > 0) {
    const relativeMove = Math.abs(next - prev) / prev;
    if (relativeMove > maxSingleTickDeviation) {
      return false;
    }
  }
  return true;
}

/**
 * Computes authoritative Option Unrealized PnL in USD:
 *   `(markPrice - entryPrice) * signedSize * contractValue`
 * Always enforces `resolveOptionContractValue(...)` (`0.001` BTC / `0.01` ETH / `product.contract_value`)
 * and NEVER uses raw `size` without `contractValue`.
 */
export function computeOptionUnrealizedPnlUsd(params: {
  entryPrice: number;
  markPrice: number;
  signedSize: number;
  contractValue?: unknown;
  symbol?: string | null;
  contractType?: string | null;
}): number {
  const entry = Number(params.entryPrice);
  const mark = Number(params.markPrice);
  const signedContracts = Number(params.signedSize);

  if (
    !Number.isFinite(entry) ||
    entry <= 0 ||
    !Number.isFinite(mark) ||
    mark <= 0 ||
    !Number.isFinite(signedContracts) ||
    signedContracts === 0
  ) {
    return 0;
  }

  const cVal = resolveOptionContractValue(params.symbol, params.contractValue, params.contractType);
  return +((mark - entry) * signedContracts * cVal).toFixed(4);
}

/**
 * Computes authoritative Unrealized PnL in USD for ANY position (Perpetual OR Option):
 *   `(markPrice - entryPrice) * signedContracts * contractValue`
 *
 * Always resolves `contractValue` via `resolveContractValue` and safely distinguishes
 * contract counts (`contracts` / integer `signedSize`) from coin-denominated paper `size`
 * so perpetuals and options NEVER jump 10x/100x/1000x on live WebSocket mark updates.
 */
export function computePositionUnrealizedPnlUsd(params: {
  entryPrice: number;
  markPrice: number;
  side?: string | null;
  size?: unknown;
  signedSize?: unknown;
  contracts?: unknown;
  contractValue?: unknown;
  productContractValue?: unknown;
  symbol?: string | null;
  contractType?: string | null;
}): {
  unrealizedPnlUsd: number;
  contractValue: number;
  signedCoinQty: number;
  absCoinQty: number;
  contracts: number;
} {
  const isOpt = isOptionContractSymbol(params.symbol, params.contractType);
  const cVal = resolveContractValue(
    params.symbol,
    params.productContractValue ?? params.contractValue,
    params.contractType
  );
  const entry = Number(params.entryPrice);
  const mark = Number(params.markPrice);

  const rawSignedField = Number(params.signedSize ?? NaN);
  const rawSizeField = Number(params.size ?? 0);
  const rawContractsField = Math.abs(Number(params.contracts ?? 0));
  const sideStr = String(params.side || '').trim().toUpperCase();
  const isShort =
    sideStr === 'SHORT' ||
    sideStr === 'SELL' ||
    (sideStr !== 'LONG' &&
      sideStr !== 'BUY' &&
      ((Number.isFinite(rawSignedField) && rawSignedField < 0) || rawSizeField < 0));

  let contracts = 0;
  let absCoinQty = 0;

  if (isOpt) {
    contracts =
      rawContractsField > 0
        ? rawContractsField
        : Number.isFinite(rawSignedField) && Math.abs(rawSignedField) > 0
        ? Math.abs(rawSignedField)
        : Math.abs(rawSizeField);
    absCoinQty = +(contracts * cVal).toFixed(8);
  } else if (rawContractsField > 0) {
    // Authoritative Delta Exchange perpetual: always derive coin qty from contracts * contractValue
    contracts = rawContractsField;
    absCoinQty = +(contracts * cVal).toFixed(8);
  } else if (Number.isFinite(rawSignedField) && Math.abs(rawSignedField) > 0) {
    const absSigned = Math.abs(rawSignedField);
    if (cVal < 1 && Number.isInteger(absSigned) && absSigned >= 1) {
      contracts = absSigned;
      absCoinQty = +(absSigned * cVal).toFixed(8);
    } else {
      absCoinQty = absSigned;
      contracts = cVal > 0 ? Math.max(1, Math.round(absCoinQty / cVal)) : absCoinQty;
    }
  } else {
    const absRaw = Math.abs(rawSizeField);
    if (cVal < 1 && Number.isInteger(absRaw) && absRaw >= 1) {
      contracts = absRaw;
      absCoinQty = +(absRaw * cVal).toFixed(8);
    } else {
      absCoinQty = absRaw;
      contracts = cVal > 0 ? Math.max(1, Math.round(absCoinQty / cVal)) : absCoinQty;
    }
  }

  const signedCoinQty = isShort ? -absCoinQty : absCoinQty;

  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(mark) || mark <= 0 || signedCoinQty === 0) {
    return {
      unrealizedPnlUsd: 0,
      contractValue: cVal,
      signedCoinQty,
      absCoinQty,
      contracts,
    };
  }

  const unrealizedPnlUsd = +((mark - entry) * signedCoinQty).toFixed(4);
  return {
    unrealizedPnlUsd,
    contractValue: cVal,
    signedCoinQty,
    absCoinQty,
    contracts,
  };
}
