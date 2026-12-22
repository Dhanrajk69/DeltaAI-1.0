import { getPairSpec, normalizePairSpecKey } from './pairSpecs';
import { deriveDualCurrencyPnl, getPnlSentiment } from './formatters';

export interface CalculateMarginParams {
  side?: 'LONG' | 'SHORT' | 'BUY' | 'SELL' | string;
  instrumentType?: 'perpetual_futures' | 'futures' | 'options' | 'call_options' | 'put_options' | string;
  symbol?: string;
  contracts: number;
  contractValue?: number;
  entryPrice?: number;
  underlyingPrice?: number;
  premium?: number;
  leverage?: number;
  walletBalanceUsd?: number;
  /** Optional max loss per contract for defined-risk spreads (credit spreads/condors) */
  spreadMaxLossUsd?: number;
}

export interface UsedMarginResult {
  marginUsd: number;
  marginInr: number;
  walletPct: number;
  notionalUsd: number;
  effectiveContracts: number;
  contractValue: number;
  effectiveLeverage: number;
  instrumentCategory: 'PERPETUAL' | 'OPTION_LONG' | 'OPTION_SHORT';
}

/**
 * Standardized Used Margin Calculator across DeltaAI:
 * - Perpetual Futures: (contracts * contractValue * entryPrice) / Math.max(1, leverage)
 * - Options Long (BUY): contracts * contractValue * premium
 * - Options Short (SELL): (contracts * contractValue * underlyingPrice * 0.10) / Math.max(1, leverage)
 *   (capped by spreadMaxLossUsd when defined in spread / condor)
 * - Dual currency aligned with 1 USD = 85 INR.
 */
export function calculateUsedMargin(params: CalculateMarginParams): UsedMarginResult {
  const safeContracts = Math.max(1, Math.round(Number(params.contracts) || 1));
  const rawSide = String(params.side || 'LONG').toUpperCase();
  const isShort = rawSide === 'SHORT' || rawSide === 'SELL';
  const rawType = String(params.instrumentType || '').toLowerCase();
  const symbol = params.symbol || '';

  const isOption =
    rawType.includes('option') ||
    symbol.startsWith('C-') ||
    symbol.startsWith('P-') ||
    symbol.includes('-C-') ||
    symbol.includes('-P-');

  // Determine contract size from spec or param
  let contractValue = Number(params.contractValue) || 0;
  if (contractValue <= 0) {
    if (symbol) {
      const spec = getPairSpec(normalizePairSpecKey(symbol));
      contractValue = spec.contractSize > 0 ? spec.contractSize : 0.001;
    } else {
      contractValue = 0.001;
    }
  }

  const effectiveLeverage = Math.max(1, Math.min(100, Number(params.leverage) || 10));
  const entryPrice = Math.max(0, Number(params.entryPrice) || 0);
  const underlyingPrice = Math.max(
    0,
    Number(params.underlyingPrice ?? entryPrice) || 0
  );
  const premium = Math.max(0, Number(params.premium ?? entryPrice) || 0);

  let marginUsd = 0;
  let notionalUsd = 0;
  let instrumentCategory: 'PERPETUAL' | 'OPTION_LONG' | 'OPTION_SHORT' = 'PERPETUAL';

  if (isOption) {
    if (!isShort) {
      // Long option: Buyer pays premium upfront -> used margin is 100% of premium
      instrumentCategory = 'OPTION_LONG';
      marginUsd = safeContracts * contractValue * premium;
      notionalUsd = safeContracts * contractValue * underlyingPrice;
    } else {
      // Short option: Seller margin requirement (standard Delta Exchange initial margin: 10% underlying notional / leverage)
      instrumentCategory = 'OPTION_SHORT';
      notionalUsd = safeContracts * contractValue * underlyingPrice;
      const baseShortMargin = (notionalUsd * 0.10) / Math.max(1, effectiveLeverage);

      // If part of a defined risk spread (e.g. credit spread or condor), cap margin by spread max loss
      if (params.spreadMaxLossUsd && params.spreadMaxLossUsd > 0) {
        marginUsd = Math.min(baseShortMargin, params.spreadMaxLossUsd * safeContracts);
      } else {
        marginUsd = baseShortMargin;
      }
    }
  } else {
    // Perpetual Futures
    instrumentCategory = 'PERPETUAL';
    notionalUsd = safeContracts * contractValue * entryPrice;
    marginUsd = notionalUsd / effectiveLeverage;
  }

  marginUsd = +Math.max(0, marginUsd).toFixed(2);
  const marginInr = +(marginUsd * 85).toFixed(2);

  const walletUsd = Number(params.walletBalanceUsd) || 0;
  const walletPct =
    walletUsd > 0 ? +Math.min(100, Math.max(0, (marginUsd / walletUsd) * 100)).toFixed(1) : 0;

  return {
    marginUsd,
    marginInr,
    walletPct,
    notionalUsd: +notionalUsd.toFixed(2),
    effectiveContracts: safeContracts,
    contractValue,
    effectiveLeverage,
    instrumentCategory,
  };
}

/**
 * Returns formatted dual currency Used Margin representation (USD / INR).
 */
export function formatDualCurrencyMargin(
  marginUsd: number | null | undefined,
  walletBalanceUsd?: number
): {
  usdText: string;
  inrText: string;
  walletPctText: string;
  fullBadgeText: string;
} {
  const safeUsd = Math.max(0, Number(marginUsd) || 0);
  const safeInr = +(safeUsd * 85).toFixed(2);

  const usdText = `$${safeUsd.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

  const inrText = `₹${safeInr.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

  const walletUsd = Number(walletBalanceUsd) || 0;
  const pct = walletUsd > 0 ? +((safeUsd / walletUsd) * 100).toFixed(1) : 0;
  const walletPctText = `${pct.toFixed(1)}%`;
  const fullBadgeText = `${usdText} · ${inrText}${pct > 0 ? ` (${walletPctText})` : ''}`;

  return {
    usdText,
    inrText,
    walletPctText,
    fullBadgeText,
  };
}

/**
 * Return On Margin (ROM %):
 * Net PnL divided by Used Margin.
 */
export function calculateRom(pnlUsd: number | null | undefined, marginUsd: number | null | undefined): {
  romPct: number;
  formattedRomPct: string;
  sentiment: ReturnType<typeof getPnlSentiment>;
} {
  const pnl = Number(pnlUsd) || 0;
  const margin = Math.max(0, Number(marginUsd) || 0);
  const romPct = margin > 0 ? +((pnl / margin) * 100).toFixed(1) : 0;
  const sentiment = getPnlSentiment(pnl);

  const prefix = sentiment.prefix;
  const absRom = Math.abs(romPct).toFixed(1);
  const formattedRomPct = `${prefix}${absRom}%`;

  return {
    romPct,
    formattedRomPct,
    sentiment,
  };
}
