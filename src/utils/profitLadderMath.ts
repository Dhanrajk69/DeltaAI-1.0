import {
  getPairSpec,
  roundPriceToPairTick,
  formatPairPrice,
  getTickDecimals,
} from './pairSpecs';

export type ProfitLadderDirectionSide = 'LONG' | 'SHORT';

export const DEFAULT_ESTIMATED_SLIPPAGE_PCT = 0.0002; // 2 bps (0.02%) stop-market exit slippage estimate

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

/**
 * Returns true ONLY when the live Stop-Loss is strictly on the profit side of entry:
 * - LONG: stopLoss > entryPrice
 * - SHORT: stopLoss < entryPrice
 */
export function isSlStrictlyBeyondEntry(
  side: ProfitLadderDirectionSide,
  stopLoss: number | null | undefined,
  entryPrice: number
): boolean {
  if (!Number.isFinite(stopLoss as number) || !Number.isFinite(entryPrice) || entryPrice <= 0) {
    return false;
  }
  const sl = Number(stopLoss);
  if (sl <= 0) return false;
  return side === 'SHORT' ? sl < entryPrice : sl > entryPrice;
}

/**
 * Returns true when a confirmed live exchange Stop-Loss is at least as protective as `targetSl`
 * (within 1 tick tolerance), and when `requireBeyondEntry` is true also strictly beyond `entryPrice`.
 */
export function isExchangeSlConfirmedForTarget(params: {
  side: ProfitLadderDirectionSide;
  exchangeSl: number | null | undefined;
  targetSl: number;
  entryPrice: number;
  tickSize?: number;
  requireBeyondEntry?: boolean;
}): boolean {
  const { side, exchangeSl, targetSl, entryPrice, tickSize = 0.5, requireBeyondEntry = false } = params;
  if (!Number.isFinite(exchangeSl as number) || Number(exchangeSl) <= 0) return false;
  if (!Number.isFinite(targetSl) || targetSl <= 0 || !Number.isFinite(entryPrice) || entryPrice <= 0) {
    return false;
  }
  const sl = Number(exchangeSl);
  if (requireBeyondEntry && !isSlStrictlyBeyondEntry(side, sl, entryPrice)) {
    return false;
  }
  const tol = Math.max(tickSize * 1.05, entryPrice * 0.00005);
  return side === 'SHORT' ? sl <= targetSl + tol : sl >= targetSl - tol;
}

export function getPriceDecimals(price: number, symbol?: string): number {
  if (symbol) {
    const spec = getPairSpec(symbol);
    return Math.max(2, spec.decimals, getTickDecimals(spec.tickSize));
  }
  const abs = Math.abs(price || 0);
  if (abs >= 1000) return 2;
  if (abs >= 10) return 2;
  if (abs >= 1) return 3;
  if (abs >= 0.1) return 4;
  return 5;
}

export function resolveEffectiveTickSize(
  symbol?: string,
  explicitTickSize?: number,
  referencePrice?: number
): number {
  if (typeof explicitTickSize === 'number' && Number.isFinite(explicitTickSize) && explicitTickSize > 0) {
    return explicitTickSize;
  }
  if (symbol) {
    const specTick = getPairSpec(symbol).tickSize;
    if (Number.isFinite(specTick) && specTick > 0) return specTick;
  }
  const abs = Math.abs(referencePrice ?? 0);
  if (abs >= 10) return 0.01;
  if (abs >= 1) return 0.001;
  if (abs >= 0.1) return 0.0001;
  return 0.00001;
}

export function roundPriceToTickSize(price: number, tickSize: number): number {
  if (!Number.isFinite(price)) return 0;
  const tick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  const decimals = Math.max(0, getTickDecimals(tick));
  const rounded = Math.round(price / tick) * tick;
  return Number(rounded.toFixed(decimals));
}

export function roundPriceUpToTick(price: number, tickSize: number): number {
  if (!Number.isFinite(price)) return 0;
  const tick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  const decimals = Math.max(0, getTickDecimals(tick));
  const ceiled = Math.ceil(price / tick - 1e-12) * tick;
  return Number(ceiled.toFixed(decimals));
}

export function roundPriceDownToTick(price: number, tickSize: number): number {
  if (!Number.isFinite(price)) return 0;
  const tick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  const decimals = Math.max(0, getTickDecimals(tick));
  const floored = Math.floor(price / tick + 1e-12) * tick;
  return Number(Math.max(tick, floored).toFixed(decimals));
}

export function roundPrice(
  price: number,
  referencePrice?: number,
  symbol?: string,
  explicitTickSize?: number
): number {
  if (typeof explicitTickSize === 'number' && Number.isFinite(explicitTickSize) && explicitTickSize > 0) {
    return roundPriceToTickSize(price, explicitTickSize);
  }
  if (symbol) {
    return roundPriceToPairTick(price, symbol);
  }
  const decimals = getPriceDecimals(referencePrice ?? price);
  const factor = 10 ** decimals;
  return Math.round(price * factor) / factor;
}

export function formatLadderPriceValue(price: number, symbol?: string): string {
  if (!Number.isFinite(price)) return '0.00';
  if (symbol) {
    return formatPairPrice(price, symbol);
  }
  const decimals = getPriceDecimals(price);
  return price.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatSignedUsd(amount: number, _currencyPrefix = '$'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (safe === 0 || Object.is(safe, -0)) return '$0.00';
  const sign = safe > 0 ? '+' : '-';
  return `${sign}$${Math.abs(safe).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatSignedInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (safe === 0 || Object.is(safe, -0)) return '₹0.00';
  const sign = safe > 0 ? '+' : '-';
  return `${sign}₹${Math.abs(safe).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function computeCanonicalCprWidthPct(tc: number, bc: number, pivot: number): number {
  if (!pivot || pivot <= 0) return 0;
  return +((Math.abs(tc - bc) / pivot) * 100).toFixed(3);
}
