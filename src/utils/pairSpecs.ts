export type PairSpecMetadataSource =
  | 'STATIC_VERIFIED'
  | 'DELTA_LIVE_CATALOG'
  | 'PAPER_SIMULATION'
  | 'UNKNOWN_UNVERIFIED';

export type QuantityUnit = 'CONTRACTS' | 'BASE_COIN' | 'NOTIONAL_USD';

export type SizingReasonCode =
  | 'CLAMPED_BY_RISK_LIMIT'
  | 'CLAMPED_BY_AVAILABLE_MARGIN'
  | 'CLAMPED_BY_MARGIN_CAP'
  | 'CLAMPED_BY_MAX_EXPOSURE'
  | 'CLAMPED_BY_EXCHANGE_QUANTITY_LIMIT'
  | 'BLOCKED_BY_INVALID_CONTRACT_SPEC'
  | 'BLOCKED_BY_AMBIGUOUS_QUANTITY_UNIT'
  | 'BLOCKED_BY_RISK_ENGINE'
  | 'BLOCKED_BY_MINIMUM_QUANTITY'
  | 'BLOCKED_BY_STALE_METADATA';

export interface PairSpec {
  pair: string; // Canonical Delta Exchange India pair key (alias of symbol, e.g. BTCUSD, PAXGUSD, NVDAXUSD)
  symbol: string; // Delta Exchange India symbol (e.g. BTCUSD, PAXGUSD, NVDAXUSD, MSTRBUSD)
  canonicalSymbol: string; // App canonical symbol (e.g. BTCUSDT, PAXGUSDT, NVDAXUSD, MSTRBUSD)
  baseAsset: string;
  quoteAsset?: string; // Quote currency (e.g. USD)
  settlingAsset?: string; // Settlement currency (e.g. USD)
  contractType?: string; // e.g. 'perpetual_futures' | 'call_options' | 'put_options'
  contractDenomination?: string; // Human-readable denomination (e.g. "0.001 BTC / contract")
  productId?: number; // Verified Delta Exchange India product_id (undefined until known)
  contractSize: number; // Underlying asset units per 1 Delta contract (contract_value)
  tickSize: number; // Exchange price increment
  decimals: number; // Price display precision
  minContracts: number; // Minimum exchange order quantity
  maxContracts?: number; // Maximum exchange order quantity
  stepSize?: number; // Quantity step size (1 integer contract for Delta perps/options)
  qtyPrecision?: number; // Decimal precision derived from stepSize
  minNotionalUsd?: number; // Minimum notional order value in USD
  maxLeverage: number;
  initialMarginPct?: number; // Exchange initial margin requirement (%) if known
  category?: PerpetualCategory;
  metadataSource?: PairSpecMetadataSource;
  metadataVersion?: string;
  metadataUpdatedAt?: number;
  metadataComplete?: boolean;
  missingMetadataFields?: string[];
}

export type PerpetualCategory = 'TOP_CRYPTO' | 'COMMODITIES' | 'US_STOCKS_RWA' | 'CRYPTO';

export const DELTA_MAKER_FEE_RATE = 0.0002; // 0.02% post_only maker fee
export const DELTA_TAKER_FEE_RATE = 0.00059; // 0.059% taker fee
export const DELTA_GST_RATE = 0.18; // 18% GST on trading fees
export const FEE_BUFFERED_BREAKEVEN_PCT = 0.0028; // Entry ± 0.28% fee-buffered breakeven (guarantees >= +$0.10 net after fees + 18% GST)

// Institutional Anti-Whipsaw & Risk Guardrail Constants
export const TIER1_PERP_LIQUIDITY_WHITELIST: readonly string[] = [
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
] as const;
export const MAJOR_ATR_SL_PAIRS = new Set<string>(['BTCUSD', 'ETHUSD']);
export const MAJOR_MIN_SL_ATR_MULT = 1.5;
export const MAJOR_MIN_SL_PCT = 0.0045; // 0.45% minimum SL floor for BTCUSD / ETHUSD
export const ALTCOIN_MIN_SL_ATR_MULT = 1.8;
export const ALTCOIN_MIN_SL_PCT = 0.008; // 0.80% minimum SL floor for altcoins
export const MAX_AUTO_PERP_SPREAD_PCT = 0.04; // 0.04% hard live bid-ask spread cap
export const PER_SYMBOL_PERP_COOLDOWN_MS = 15 * 60 * 1000; // 15-minute per-symbol cooldown after ANY closed perpetual trade
export const MAX_CONCURRENT_PERP_POSITIONS = 2; // Maximum concurrent perpetual positions allowed
export const MAX_EQUITY_RISK_PER_TRADE_PCT = 1.0; // Hard 1.0% wallet equity 1R ceiling
export const DEFAULT_RISK_PER_TRADE_PCT = 0.5; // Default 0.50% risk per trade (~$2.50 on $513 wallet)
export const DEAD_CHOP_ADX_VETO_THRESHOLD = 15.0; // Strict dead-chop veto: 15m ADX(14) < 15 blocks ALL perpetual entries -> route to Options Lab Iron Condor 2-DTE
export const DEFAULT_MAX_DAILY_PERP_TRADES = 3; // Max 3 automated perpetual entries per UTC day
export const DEFAULT_MAX_CONSECUTIVE_LOSSES = 2; // Halt automated perpetual entries for rest of UTC day after 2 consecutive SL hits
export const MIN_AI_COMMAND_CONVICTION_SCORE = 75; // Minimum AI Command conviction score (>= 75) required for perpetual auto-entries

export const STRATEGY_DEFAULT_FIXED_LOTS = {
  EMA_9_21_MOMENTUM_5M: 50,
  PA_SNIPER_25: 75,
  CAMARILLA_SNAPBACK_25: 75,
  UNIFIED_MTF_PULLBACK: 100,
  SMC_FVG_SWEEP: 100,
} as const;

export function resolveStrategyDefaultFixedLots(strategyMode?: string | null): number {
  const raw = String(strategyMode || '').trim().toUpperCase();
  if (!raw) return STRATEGY_DEFAULT_FIXED_LOTS.EMA_9_21_MOMENTUM_5M;
  if (raw === 'SMC_FVG_SWEEP' || raw === 'SMC_FVG' || raw.includes('SMC') || raw.includes('FVG')) {
    return STRATEGY_DEFAULT_FIXED_LOTS.SMC_FVG_SWEEP;
  }
  if (
    raw === 'UNIFIED_MTF_PULLBACK' ||
    raw === 'SWING_50' ||
    raw === 'STANDARD_50' ||
    raw === 'TIER_50' ||
    raw === 'MICRO_50' ||
    raw.includes('SWING') ||
    raw.includes('50')
  ) {
    return STRATEGY_DEFAULT_FIXED_LOTS.UNIFIED_MTF_PULLBACK;
  }
  if (
    raw === 'PA_SNIPER_25' ||
    raw === 'CAMARILLA_SNAPBACK_25' ||
    raw === 'SNAP_25' ||
    raw === 'PA_SNIPER' ||
    raw === 'TIER_25' ||
    raw === 'MICRO_25' ||
    raw.includes('PA_SNIPER') ||
    raw.includes('PA SNIPER') ||
    raw.includes('CAMARILLA') ||
    raw.includes('SNAP') ||
    raw.includes('25')
  ) {
    return STRATEGY_DEFAULT_FIXED_LOTS.PA_SNIPER_25;
  }
  return STRATEGY_DEFAULT_FIXED_LOTS.EMA_9_21_MOMENTUM_5M;
}

export const TOP_CRYPTO_BASES = new Set([
  'BTC',
  'ETH',
  'SOL',
  'XRP',
  'BNB',
  'DOGE',
  'ADA',
  'AVAX',
  'SUI',
  'LINK',
  'TON',
  'LTC',
]);

export const COMMODITY_BASES = new Set([
  'PAXG',
  'XAU',
  'XAG',
  'GOLD',
  'SILVER',
  'WTI',
  'BRENT',
]);

export const US_STOCK_RWA_SYMBOLS = new Set([
  'NVDAXUSD',
  'TSLAXUSD',
  'AAPLXUSD',
  'AMZNXUSD',
  'GOOGLXUSD',
  'METAXUSD',
  'COINXUSD',
  'MSTRBUSD',
  'MSFTXUSD',
  'SPYXUSD',
  'QQQXUSD',
  'HOODXUSD',
  'CRCLXUSD',
  'PLTRXUSD',
  'AMDXXUSD',
  'AMDXUSD',
  'NFLXXUSD',
]);

export function isUsStockRwaSymbol(symbol?: string, description?: string): boolean {
  const clean = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!clean || clean.startsWith('C-') || clean.startsWith('P-')) return false;
  const noTrailingT = clean.endsWith('USDT') ? clean.slice(0, -1) : clean;
  if (US_STOCK_RWA_SYMBOLS.has(noTrailingT) || US_STOCK_RWA_SYMBOLS.has(clean)) return true;
  if (/^[A-Z]{2,6}XUSD$/.test(noTrailingT)) return true;
  if (noTrailingT === 'MSTRBUSD') return true;
  const desc = String(description || '').toLowerCase();
  if (desc.includes('stock') || desc.includes('tokenized') || desc.includes('rwa') || desc.includes('equity')) {
    return true;
  }
  return false;
}

export function isCommoditySymbol(symbol?: string, description?: string): boolean {
  const clean = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!clean || clean.startsWith('C-') || clean.startsWith('P-')) return false;
  const base = clean.replace(/(USDT|BUSD|USD)$/i, '');
  if (COMMODITY_BASES.has(base)) return true;
  const desc = String(description || '').toLowerCase();
  if (desc.includes('gold') || desc.includes('silver') || desc.includes('paxg') || desc.includes('commodity')) {
    return true;
  }
  return false;
}

export function classifyPerpetualCategory(symbol?: string, description?: string): PerpetualCategory {
  if (isUsStockRwaSymbol(symbol, description)) return 'US_STOCKS_RWA';
  if (isCommoditySymbol(symbol, description)) return 'COMMODITIES';
  const base = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/(USDT|BUSD|USD)$/i, '');
  if (TOP_CRYPTO_BASES.has(base)) return 'TOP_CRYPTO';
  return 'CRYPTO';
}

/**
 * Maps any frontend/exchange symbol to the exact Delta Exchange India product symbol:
 * - BTCUSDT -> BTCUSD
 * - PAXGUSDT -> PAXGUSD
 * - NVDAXUSD / NVDAXUSDT -> NVDAXUSD
 * - MSTRBUSD / MSTRBUSDT -> MSTRBUSD
 * - C-BTC-... -> C-BTC-...
 */
export function toDeltaExchangeSymbol(symbol?: string): string {
  const raw = String(symbol || 'BTCUSD').trim().toUpperCase();
  if (!raw) return 'BTCUSD';
  if (raw.startsWith('C-') || raw.startsWith('P-')) return raw;
  const clean = raw.replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSD';
  if (clean.endsWith('XUSDT')) return clean.slice(0, -1); // NVDAXUSDT -> NVDAXUSD
  if (clean === 'MSTRBUSDT') return 'MSTRBUSD';
  if (clean.endsWith('USDT')) return `${clean.slice(0, -4)}USD`;
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

/**
 * Maps any Delta Exchange India symbol to the app's canonical perpetual symbol:
 * - BTCUSD -> BTCUSDT, PAXGUSD -> PAXGUSDT, BNBUSD -> BNBUSDT, SUIUSD -> SUIUSDT
 * - US Stocks RWA (NVDAXUSD, TSLAXUSD, MSTRBUSD, etc.) keep their exact Delta symbol (NVDAXUSD, MSTRBUSD)
 * - Options (C-..., P-...) stay untouched
 */
export function toAppCanonicalSymbol(symbol?: string): string {
  const raw = String(symbol || 'BTCUSDT').trim().toUpperCase();
  if (!raw) return 'BTCUSDT';
  if (raw.startsWith('C-') || raw.startsWith('P-')) return raw;
  const clean = raw.replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSDT';
  if (isUsStockRwaSymbol(clean)) {
    return toDeltaExchangeSymbol(clean);
  }
  if (clean.endsWith('USDT')) return clean;
  if (clean.endsWith('USD')) return `${clean}T`;
  return `${clean}USDT`;
}

/**
 * Formats a clean human-readable pair label:
 * - BTCUSDT / BTCUSD -> BTC/USDT
 * - PAXGUSDT / PAXGUSD -> PAXG/USDT
 * - NVDAXUSD -> NVDAX/USD
 * - MSTRBUSD -> MSTRB/USD
 */
export function formatPairDisplayLabel(symbol?: string): string {
  const canonical = toAppCanonicalSymbol(symbol);
  if (canonical.startsWith('C-') || canonical.startsWith('P-')) return canonical;
  if (canonical.endsWith('USDT')) {
    return `${canonical.slice(0, -4)}/USDT`;
  }
  if (canonical.endsWith('USD')) {
    return `${canonical.slice(0, -3)}/USD`;
  }
  return canonical;
}

/**
 * Extracts the target perpetual symbol from any position (perpetual OR option).
 * - PAXGUSD -> PAXGUSDT
 * - NVDAXUSD -> NVDAXUSD
 * - C-BTC-90000-150526 -> BTCUSDT
 */
export function resolvePerpSymbolFromPosition(pos: {
  symbol?: string;
  rawSymbol?: string;
  product_symbol?: string;
  underlyingAsset?: string;
}): string {
  const raw = String(pos?.rawSymbol || pos?.product_symbol || pos?.symbol || '').trim().toUpperCase();
  if (!raw) return 'BTCUSDT';
  if (raw.startsWith('C-') || raw.startsWith('P-')) {
    const parts = raw.split('-');
    const underlying = (pos?.underlyingAsset || parts[1] || 'BTC').toUpperCase().replace(/(USDT|USD)$/i, '');
    return toAppCanonicalSymbol(`${underlying}USD`);
  }
  return toAppCanonicalSymbol(raw);
}

export function getTickDecimals(tickSize: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) return 2;
  const str = tickSize.toString();
  if (str.includes('e-')) {
    const exp = parseInt(str.split('e-')[1], 10);
    return Number.isFinite(exp) ? Math.min(8, Math.max(0, exp)) : 2;
  }
  const dotIdx = str.indexOf('.');
  return dotIdx === -1 ? 0 : Math.min(8, str.length - dotIdx - 1);
}

export const deriveDecimalsFromTickSize = getTickDecimals;

export const STATIC_PAIR_SPECS_METADATA_VERSION = 'static-v2';
export const DEFAULT_MAX_MARKET_DATA_AGE_MS = 120_000;
export const DEFAULT_MAX_METADATA_AGE_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Floors a raw quantity strictly to the instrument's stepSize using scaled integer math
 * to prevent IEEE-754 floating-point drift (e.g. 0.3 / 0.1 === 2.9999999999999996).
 */
export function floorQuantityToStep(rawQty: number, stepSize = 1): {
  roundedQty: number;
  roundingAdjustment: number;
  qtyPrecision: number;
} {
  if (!Number.isFinite(rawQty) || rawQty <= 0) {
    return {
      roundedQty: 0,
      roundingAdjustment: 0,
      qtyPrecision: getTickDecimals(stepSize > 0 ? stepSize : 1),
    };
  }
  const safeStep = Number.isFinite(stepSize) && stepSize > 0 ? stepSize : 1;
  const qtyPrecision = getTickDecimals(safeStep);
  const scale = Math.pow(10, Math.min(8, Math.max(0, qtyPrecision)));
  const scaledQty = Math.floor(rawQty * scale + 1e-9);
  const scaledStep = Math.max(1, Math.round(safeStep * scale));
  const stepped = Math.floor(scaledQty / scaledStep) * scaledStep;
  const roundedQty = Number((stepped / scale).toFixed(qtyPrecision));
  const roundingAdjustment = Number((roundedQty - rawQty).toFixed(Math.min(8, qtyPrecision + 6)));
  return { roundedQty, roundingAdjustment, qtyPrecision };
}

/**
 * Ensures every PAIR_SPECS entry carries complete default exchange metadata fields.
 */
function hydrateStaticSpecDefaults(raw: PairSpec, productId?: number, maxContracts = 50000): PairSpec {
  const stepSize = Number.isFinite(Number(raw.stepSize)) && Number(raw.stepSize) > 0 ? Number(raw.stepSize) : 1;
  return {
    ...raw,
    quoteAsset: raw.quoteAsset || 'USD',
    settlingAsset: raw.settlingAsset || 'USD',
    contractType: raw.contractType || 'perpetual_futures',
    contractDenomination: raw.contractDenomination || `${raw.contractSize} ${raw.baseAsset} / contract`,
    productId: productId ?? raw.productId,
    stepSize,
    qtyPrecision: raw.qtyPrecision ?? getTickDecimals(stepSize),
    maxContracts: raw.maxContracts ?? maxContracts,
    minNotionalUsd: raw.minNotionalUsd ?? 0.1,
    metadataSource: raw.metadataSource || 'STATIC_VERIFIED',
    metadataVersion: raw.metadataVersion || STATIC_PAIR_SPECS_METADATA_VERSION,
    metadataUpdatedAt: raw.metadataUpdatedAt,
    metadataComplete: true,
    missingMetadataFields: [],
  };
}

export const PAIR_SPECS: Record<string, PairSpec> = {
  // Core Top Crypto Perpetuals
  BTCUSD: hydrateStaticSpecDefaults(
    {
      pair: 'BTCUSD',
      symbol: 'BTCUSD',
      canonicalSymbol: 'BTCUSDT',
      baseAsset: 'BTC',
      contractSize: 0.001,
      tickSize: 0.5,
      decimals: 1,
      minContracts: 1,
      maxLeverage: 200,
      category: 'TOP_CRYPTO',
    },
    27,
    100000
  ),
  ETHUSD: hydrateStaticSpecDefaults(
    {
      pair: 'ETHUSD',
      symbol: 'ETHUSD',
      canonicalSymbol: 'ETHUSDT',
      baseAsset: 'ETH',
      contractSize: 0.01,
      tickSize: 0.05,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 200,
      category: 'TOP_CRYPTO',
    },
    3136,
    100000
  ),
  SOLUSD: hydrateStaticSpecDefaults(
    {
      pair: 'SOLUSD',
      symbol: 'SOLUSD',
      canonicalSymbol: 'SOLUSDT',
      baseAsset: 'SOL',
      contractSize: 0.1,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    13965,
    50000
  ),
  XRPUSD: hydrateStaticSpecDefaults(
    {
      pair: 'XRPUSD',
      symbol: 'XRPUSD',
      canonicalSymbol: 'XRPUSDT',
      baseAsset: 'XRP',
      contractSize: 1,
      tickSize: 0.0001,
      decimals: 4,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    13966,
    50000
  ),
  BNBUSD: hydrateStaticSpecDefaults(
    {
      pair: 'BNBUSD',
      symbol: 'BNBUSD',
      canonicalSymbol: 'BNBUSDT',
      baseAsset: 'BNB',
      contractSize: 0.01,
      tickSize: 0.05,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    undefined,
    50000
  ),
  DOGEUSD: hydrateStaticSpecDefaults(
    {
      pair: 'DOGEUSD',
      symbol: 'DOGEUSD',
      canonicalSymbol: 'DOGEUSDT',
      baseAsset: 'DOGE',
      contractSize: 10,
      tickSize: 0.00001,
      decimals: 5,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    13967,
    50000
  ),
  ADAUSD: hydrateStaticSpecDefaults(
    {
      pair: 'ADAUSD',
      symbol: 'ADAUSD',
      canonicalSymbol: 'ADAUSDT',
      baseAsset: 'ADA',
      contractSize: 1,
      tickSize: 0.0001,
      decimals: 4,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    undefined,
    50000
  ),
  AVAXUSD: hydrateStaticSpecDefaults(
    {
      pair: 'AVAXUSD',
      symbol: 'AVAXUSD',
      canonicalSymbol: 'AVAXUSDT',
      baseAsset: 'AVAX',
      contractSize: 0.1,
      tickSize: 0.001,
      decimals: 3,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    13968,
    50000
  ),
  SUIUSD: hydrateStaticSpecDefaults(
    {
      pair: 'SUIUSD',
      symbol: 'SUIUSD',
      canonicalSymbol: 'SUIUSDT',
      baseAsset: 'SUI',
      contractSize: 1,
      tickSize: 0.0001,
      decimals: 4,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    undefined,
    50000
  ),
  LINKUSD: hydrateStaticSpecDefaults(
    {
      pair: 'LINKUSD',
      symbol: 'LINKUSD',
      canonicalSymbol: 'LINKUSDT',
      baseAsset: 'LINK',
      contractSize: 0.1,
      tickSize: 0.001,
      decimals: 3,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    undefined,
    50000
  ),
  TONUSD: hydrateStaticSpecDefaults(
    {
      pair: 'TONUSD',
      symbol: 'TONUSD',
      canonicalSymbol: 'TONUSDT',
      baseAsset: 'TON',
      contractSize: 1,
      tickSize: 0.0001,
      decimals: 4,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    undefined,
    50000
  ),
  LTCUSD: hydrateStaticSpecDefaults(
    {
      pair: 'LTCUSD',
      symbol: 'LTCUSD',
      canonicalSymbol: 'LTCUSDT',
      baseAsset: 'LTC',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 100,
      category: 'TOP_CRYPTO',
    },
    undefined,
    50000
  ),

  // Commodities / Gold Perpetuals
  PAXGUSD: hydrateStaticSpecDefaults(
    {
      pair: 'PAXGUSD',
      symbol: 'PAXGUSD',
      canonicalSymbol: 'PAXGUSDT',
      baseAsset: 'PAXG',
      contractSize: 0.001,
      tickSize: 0.1,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 100,
      category: 'COMMODITIES',
    },
    13969,
    50000
  ),

  // US Stocks (RWA) Perpetuals on Delta Exchange India
  NVDAXUSD: hydrateStaticSpecDefaults(
    {
      pair: 'NVDAXUSD',
      symbol: 'NVDAXUSD',
      canonicalSymbol: 'NVDAXUSD',
      baseAsset: 'NVDAX',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 20,
      category: 'US_STOCKS_RWA',
    },
    undefined,
    25000
  ),
  TSLAXUSD: hydrateStaticSpecDefaults(
    {
      pair: 'TSLAXUSD',
      symbol: 'TSLAXUSD',
      canonicalSymbol: 'TSLAXUSD',
      baseAsset: 'TSLAX',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 20,
      category: 'US_STOCKS_RWA',
    },
    undefined,
    25000
  ),
  AAPLXUSD: hydrateStaticSpecDefaults(
    {
      pair: 'AAPLXUSD',
      symbol: 'AAPLXUSD',
      canonicalSymbol: 'AAPLXUSD',
      baseAsset: 'AAPLX',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 20,
      category: 'US_STOCKS_RWA',
    },
    undefined,
    25000
  ),
  AMZNXUSD: hydrateStaticSpecDefaults(
    {
      pair: 'AMZNXUSD',
      symbol: 'AMZNXUSD',
      canonicalSymbol: 'AMZNXUSD',
      baseAsset: 'AMZNX',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 20,
      category: 'US_STOCKS_RWA',
    },
    undefined,
    25000
  ),
  GOOGLXUSD: hydrateStaticSpecDefaults(
    {
      pair: 'GOOGLXUSD',
      symbol: 'GOOGLXUSD',
      canonicalSymbol: 'GOOGLXUSD',
      baseAsset: 'GOOGLX',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 20,
      category: 'US_STOCKS_RWA',
    },
    undefined,
    25000
  ),
  METAXUSD: hydrateStaticSpecDefaults(
    {
      pair: 'METAXUSD',
      symbol: 'METAXUSD',
      canonicalSymbol: 'METAXUSD',
      baseAsset: 'METAX',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 20,
      category: 'US_STOCKS_RWA',
    },
    undefined,
    25000
  ),
  COINXUSD: hydrateStaticSpecDefaults(
    {
      pair: 'COINXUSD',
      symbol: 'COINXUSD',
      canonicalSymbol: 'COINXUSD',
      baseAsset: 'COINX',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 20,
      category: 'US_STOCKS_RWA',
    },
    undefined,
    25000
  ),
  MSTRBUSD: hydrateStaticSpecDefaults(
    {
      pair: 'MSTRBUSD',
      symbol: 'MSTRBUSD',
      canonicalSymbol: 'MSTRBUSD',
      baseAsset: 'MSTRB',
      contractSize: 0.01,
      tickSize: 0.01,
      decimals: 2,
      minContracts: 1,
      maxLeverage: 20,
      category: 'US_STOCKS_RWA',
    },
    undefined,
    25000
  ),
};

export const SUPPORTED_PERP_PAIRS: string[] = [
  'BTCUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'BNBUSD',
  'PAXGUSD',
  'DOGEUSD',
  'ADAUSD',
  'AVAXUSD',
  'SUIUSD',
  'LINKUSD',
  'TONUSD',
  'LTCUSD',
  'NVDAXUSD',
  'TSLAXUSD',
  'AAPLXUSD',
  'AMZNXUSD',
  'GOOGLXUSD',
  'METAXUSD',
  'COINXUSD',
  'MSTRBUSD',
];

export const DEFAULT_LOT_SIZE_BY_PAIR: Record<string, number> = {
  BTCUSD: 10,
  ETHUSD: 10,
  SOLUSD: 10,
  XRPUSD: 10,
  BNBUSD: 10,
  PAXGUSD: 10,
  DOGEUSD: 10,
  ADAUSD: 10,
  AVAXUSD: 10,
  SUIUSD: 10,
  LINKUSD: 10,
  TONUSD: 10,
  LTCUSD: 10,
  NVDAXUSD: 10,
  TSLAXUSD: 10,
  AAPLXUSD: 10,
  AMZNXUSD: 10,
  GOOGLXUSD: 10,
  METAXUSD: 10,
  COINXUSD: 10,
  MSTRBUSD: 10,
};

export interface DynamicPairSpecInput {
  id?: number;
  productId?: number;
  symbol: string;
  canonicalSymbol?: string;
  underlyingAsset?: string;
  quoteAsset?: string;
  settlingAsset?: string;
  contractValue?: number;
  tickSize?: number | string;
  minContracts?: number;
  maxContracts?: number;
  stepSize?: number;
  minNotionalUsd?: number;
  maxLeverage?: number;
  initialMarginPct?: number;
  contractType?: string;
  description?: string;
  metadataVersion?: string;
  metadataUpdatedAt?: number;
  /** Optional explicit source (defaults to DELTA_LIVE_CATALOG only when required fields are valid) */
  metadataSource?: PairSpecMetadataSource;
}

export interface ContractSpecValidationResult {
  valid: boolean;
  isStale: boolean;
  isLiveExchangeReady: boolean;
  missingFields: string[];
  reasonCode: SizingReasonCode | null;
  legacyRejectionCode: 'INVALID_CONTRACT_METADATA' | 'STALE_INSTRUMENT_METADATA' | null;
  reason: string | null;
}

/**
 * Validates instrument contract metadata completeness, provenance, and freshness.
 * Fails closed for LIVE execution whenever required fields are missing, unverified,
 * sourced from simulation metadata, or stale.
 */
export function validateContractSpec(
  spec: PairSpec | undefined | null,
  options?: {
    mode?: 'PAPER' | 'LIVE';
    requireVerifiedMetadata?: boolean;
    requireProductId?: boolean;
    maxMetadataAgeMs?: number;
    nowMs?: number;
  }
): ContractSpecValidationResult {
  const mode: 'PAPER' | 'LIVE' = options?.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const requireVerified = options?.requireVerifiedMetadata ?? mode === 'LIVE';
  const requireProductId = options?.requireProductId === true;
  const nowMs =
    typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs) && options.nowMs > 0
      ? options.nowMs
      : Date.now();

  if (!spec) {
    return {
      valid: false,
      isStale: false,
      isLiveExchangeReady: false,
      missingFields: ['spec'],
      reasonCode: 'BLOCKED_BY_INVALID_CONTRACT_SPEC',
      legacyRejectionCode: 'INVALID_CONTRACT_METADATA',
      reason: 'Instrument contract specification is missing.',
    };
  }

  const missing: string[] = Array.isArray(spec.missingMetadataFields)
    ? [...spec.missingMetadataFields]
    : [];
  const pushMissing = (field: string) => {
    if (!missing.includes(field)) missing.push(field);
  };

  const contractSize = Number(spec.contractSize);
  const tickSize = Number(spec.tickSize);
  const stepSize = Number(spec.stepSize);
  const minContracts = Number(spec.minContracts);
  const maxContracts = Number(spec.maxContracts);
  const maxLeverage = Number(spec.maxLeverage);
  const productId = Number(spec.productId);
  const source: PairSpecMetadataSource = spec.metadataSource || 'UNKNOWN_UNVERIFIED';

  if (!Number.isFinite(contractSize) || contractSize <= 0) pushMissing('contractSize');
  if (!Number.isFinite(tickSize) || tickSize <= 0) pushMissing('tickSize');
  if (!Number.isFinite(stepSize) || stepSize <= 0) pushMissing('stepSize');
  if (!Number.isFinite(minContracts) || minContracts <= 0) pushMissing('minContracts');
  if (!Number.isFinite(maxContracts) || maxContracts <= 0 || maxContracts < minContracts) {
    pushMissing('maxContracts');
  }
  if (!spec.baseAsset || !String(spec.baseAsset).trim()) pushMissing('baseAsset');
  if (!spec.quoteAsset || !String(spec.quoteAsset).trim()) pushMissing('quoteAsset');
  if (!Number.isFinite(maxLeverage) || maxLeverage <= 0) pushMissing('maxLeverage');
  if (
    spec.minNotionalUsd !== undefined &&
    (!Number.isFinite(Number(spec.minNotionalUsd)) || Number(spec.minNotionalUsd) < 0)
  ) {
    pushMissing('minNotionalUsd');
  }

  const hasValidProductId = Number.isFinite(productId) && Number.isInteger(productId) && productId > 0;
  if (requireProductId && !hasValidProductId) {
    pushMissing('productId');
  }

  const metadataTimestampMs =
    typeof spec.metadataUpdatedAt === 'number' &&
    Number.isFinite(spec.metadataUpdatedAt) &&
    spec.metadataUpdatedAt > 0
      ? spec.metadataUpdatedAt
      : null;
  const maxMetaAgeMs = options?.maxMetadataAgeMs ?? DEFAULT_MAX_METADATA_AGE_MS;
  const isStale = Boolean(
    metadataTimestampMs !== null &&
      options?.maxMetadataAgeMs !== undefined &&
      nowMs - metadataTimestampMs > maxMetaAgeMs
  );

  const isSourceInvalidForMode =
    (requireVerified && source === 'UNKNOWN_UNVERIFIED') ||
    (mode === 'LIVE' && source === 'PAPER_SIMULATION');
  const isComplete = spec.metadataComplete !== false && missing.length === 0;
  const isLiveExchangeReady =
    isComplete &&
    !isStale &&
    hasValidProductId &&
    (source === 'DELTA_LIVE_CATALOG' || source === 'STATIC_VERIFIED');

  if (isStale && metadataTimestampMs !== null) {
    const ageSec = Math.round((nowMs - metadataTimestampMs) / 1000);
    return {
      valid: false,
      isStale: true,
      isLiveExchangeReady: false,
      missingFields: missing,
      reasonCode: 'BLOCKED_BY_STALE_METADATA',
      legacyRejectionCode: 'STALE_INSTRUMENT_METADATA',
      reason: `Instrument metadata for ${spec.pair} is stale (${ageSec}s old > max ${Math.round(maxMetaAgeMs / 1000)}s).`,
    };
  }

  if (isSourceInvalidForMode || !isComplete) {
    return {
      valid: false,
      isStale: false,
      isLiveExchangeReady: false,
      missingFields: missing,
      reasonCode: 'BLOCKED_BY_INVALID_CONTRACT_SPEC',
      legacyRejectionCode: 'INVALID_CONTRACT_METADATA',
      reason: `Invalid or incomplete contract metadata for ${spec.pair} (source=${source}, missing=[${missing.join(', ')}], contractSize=${contractSize}, tickSize=${tickSize}, stepSize=${stepSize}, min=${minContracts}, max=${maxContracts}).`,
    };
  }

  return {
    valid: true,
    isStale: false,
    isLiveExchangeReady,
    missingFields: missing,
    reasonCode: null,
    legacyRejectionCode: null,
    reason: null,
  };
}

/**
 * Hydrates PAIR_SPECS dynamically from live Delta Exchange India `/v2/products` responses.
 * Never silently fabricates missing critical fields (contractSize, tickSize, stepSize,
 * min/maxContracts, maxLeverage) or mislabels incomplete/assumed specs as DELTA_LIVE_CATALOG.
 * Incomplete instruments are isolated with UNKNOWN_UNVERIFIED / metadataComplete=false
 * without affecting valid instruments.
 */
export function registerDynamicPairSpecs(products: DynamicPairSpecInput[]): void {
  if (!Array.isArray(products)) return;
  const nowMs = Date.now();
  for (const item of products) {
    if (!item?.symbol) continue;
    const deltaKey = toDeltaExchangeSymbol(item.symbol);
    if (!deltaKey || deltaKey.startsWith('C-') || deltaKey.startsWith('P-')) continue;

    const existing = PAIR_SPECS[deltaKey];
    const missingFields: string[] = [];

    const parsedPid = Number(item.productId ?? item.id);
    const hasPid = Number.isFinite(parsedPid) && Number.isInteger(parsedPid) && parsedPid > 0;
    const productId = hasPid ? parsedPid : undefined;
    if (!hasPid) missingFields.push('productId');

    const parsedTick = Number(item.tickSize);
    const hasTick = Number.isFinite(parsedTick) && parsedTick > 0;
    if (!hasTick) missingFields.push('tickSize');

    const parsedContractSize = Number(item.contractValue);
    const hasContractSize = Number.isFinite(parsedContractSize) && parsedContractSize > 0;
    if (!hasContractSize) missingFields.push('contractSize');

    const rawBaseAsset = String(item.underlyingAsset || '').trim().toUpperCase();
    const hasBaseAsset = rawBaseAsset.length > 0;
    if (!hasBaseAsset) missingFields.push('baseAsset');

    const rawQuoteAsset = String(item.quoteAsset || '').trim().toUpperCase();
    const hasQuoteAsset = rawQuoteAsset.length > 0;
    if (!hasQuoteAsset) missingFields.push('quoteAsset');

    const rawSettlingAsset = String(item.settlingAsset || '').trim().toUpperCase();

    const parsedMaxLev = Number(item.maxLeverage);
    const hasMaxLev = Number.isFinite(parsedMaxLev) && parsedMaxLev > 0;
    if (!hasMaxLev) missingFields.push('maxLeverage');

    const parsedMin = Number(item.minContracts);
    const hasMin = Number.isFinite(parsedMin) && parsedMin > 0;
    if (!hasMin) missingFields.push('minContracts');

    const parsedMax = Number(item.maxContracts);
    const hasMax = Number.isFinite(parsedMax) && parsedMax > 0 && (!hasMin || parsedMax >= parsedMin);
    if (!hasMax) missingFields.push('maxContracts');

    const parsedStep = Number(item.stepSize);
    const hasStep = Number.isFinite(parsedStep) && parsedStep > 0;
    if (!hasStep) missingFields.push('stepSize');

    const hasMinNotionalInput = item.minNotionalUsd !== undefined && item.minNotionalUsd !== null;
    const parsedMinNotional = hasMinNotionalInput ? Number(item.minNotionalUsd) : undefined;
    if (hasMinNotionalInput && (!Number.isFinite(parsedMinNotional) || (parsedMinNotional ?? -1) < 0)) {
      missingFields.push('minNotionalUsd');
    }

    const parsedInitMargin = Number(item.initialMarginPct);
    const initialMarginPct =
      Number.isFinite(parsedInitMargin) && parsedInitMargin > 0 ? parsedInitMargin : undefined;

    const updatedAt =
      Number.isFinite(Number(item.metadataUpdatedAt)) && Number(item.metadataUpdatedAt) > 0
        ? Number(item.metadataUpdatedAt)
        : nowMs;
    const canonicalSymbol = item.canonicalSymbol
      ? toAppCanonicalSymbol(item.canonicalSymbol)
      : toAppCanonicalSymbol(deltaKey);

    const requestedSource = item.metadataSource;
    const isComplete = missingFields.length === 0;
    const isPaperSim = requestedSource === 'PAPER_SIMULATION';

    // Never overwrite a verified existing spec with an incomplete/corrupt dynamic payload
    if (!isComplete && existing && existing.metadataComplete !== false && existing.metadataSource !== 'UNKNOWN_UNVERIFIED' && !isPaperSim) {
      PAIR_SPECS[deltaKey] = {
        ...existing,
        metadataComplete: false,
        missingMetadataFields: missingFields,
        metadataSource: 'UNKNOWN_UNVERIFIED',
        metadataVersion: item.metadataVersion || `incomplete-${updatedAt}`,
        metadataUpdatedAt: updatedAt,
      };
      continue;
    }

    const contractSize = hasContractSize ? parsedContractSize : 0;
    const tickSize = hasTick ? parsedTick : 0;
    const minContracts = hasMin ? parsedMin : 0;
    const maxContracts = hasMax ? parsedMax : 0;
    const stepSize = hasStep ? parsedStep : 0;
    const maxLeverage = hasMaxLev ? parsedMaxLev : 0;
    const baseAsset = hasBaseAsset ? rawBaseAsset : deltaKey.replace(/(USDT|USD)$/i, '');
    const quoteAsset = hasQuoteAsset ? rawQuoteAsset : '';
    const settlingAsset = rawSettlingAsset || quoteAsset;
    const resolvedSource: PairSpecMetadataSource = isPaperSim
      ? 'PAPER_SIMULATION'
      : isComplete
      ? requestedSource || 'DELTA_LIVE_CATALOG'
      : 'UNKNOWN_UNVERIFIED';

    PAIR_SPECS[deltaKey] = {
      pair: deltaKey,
      symbol: deltaKey,
      canonicalSymbol,
      baseAsset,
      quoteAsset,
      settlingAsset,
      contractType: item.contractType || 'perpetual_futures',
      contractDenomination:
        contractSize > 0 ? `${contractSize} ${baseAsset} / contract` : `UNVERIFIED (${baseAsset})`,
      productId,
      contractSize,
      tickSize,
      decimals: tickSize > 0 ? getTickDecimals(tickSize) : 2,
      minContracts,
      maxContracts,
      stepSize,
      qtyPrecision: stepSize > 0 ? getTickDecimals(stepSize) : 0,
      minNotionalUsd: hasMinNotionalInput && Number.isFinite(parsedMinNotional) && (parsedMinNotional ?? -1) >= 0
        ? parsedMinNotional
        : undefined,
      maxLeverage,
      initialMarginPct,
      category: classifyPerpetualCategory(deltaKey, item.description),
      metadataSource: resolvedSource,
      metadataVersion: item.metadataVersion || `${resolvedSource === 'DELTA_LIVE_CATALOG' ? 'live' : 'unverified'}-${updatedAt}`,
      metadataUpdatedAt: updatedAt,
      metadataComplete: isComplete || (isPaperSim && contractSize > 0 && tickSize > 0),
      missingMetadataFields: missingFields,
    };

    if (!SUPPORTED_PERP_PAIRS.includes(deltaKey)) {
      SUPPORTED_PERP_PAIRS.push(deltaKey);
    }
    if (DEFAULT_LOT_SIZE_BY_PAIR[deltaKey] === undefined) {
      DEFAULT_LOT_SIZE_BY_PAIR[deltaKey] = 10;
    }
  }
}

export function hasVerifiedContractSpec(
  symbol?: string,
  options?: {
    mode?: 'PAPER' | 'LIVE';
    requireProductId?: boolean;
    maxMetadataAgeMs?: number;
    nowMs?: number;
  }
): boolean {
  const key = normalizePairSpecKey(symbol);
  const spec = PAIR_SPECS[key];
  if (!spec) return false;
  return validateContractSpec(spec, {
    mode: options?.mode ?? 'LIVE',
    requireVerifiedMetadata: true,
    requireProductId: options?.requireProductId,
    maxMetadataAgeMs: options?.maxMetadataAgeMs,
    nowMs: options?.nowMs,
  }).valid;
}

/**
 * Normalizes any Delta symbol variant (BTCUSDT, BTCUSD, BTC/USDT, PAXGUSDT, PAXGUSD, NVDAXUSD, MSTRBUSD)
 * into its canonical PAIR_SPECS key (e.g. BTCUSD, PAXGUSD, NVDAXUSD, MSTRBUSD).
 */
export function normalizePairSpecKey(symbol?: string): string {
  const deltaSym = toDeltaExchangeSymbol(symbol);
  if (PAIR_SPECS[deltaSym]) return deltaSym;
  return deltaSym || 'BTCUSD';
}

export function getPairSpec(symbol?: string): PairSpec {
  const rawUpper = String(symbol || '').trim().toUpperCase();
  const optMatch = rawUpper.match(/^(?:C|P)-([A-Z0-9]+)-/);
  if (optMatch && optMatch[1]) {
    const underlying = optMatch[1];
    const underlyingKey = `${underlying}USD`;
    const underlyingSpec = PAIR_SPECS[underlyingKey];
    const hasVerifiedUnderlying =
      underlying === 'BTC' || underlying === 'ETH' || Boolean(underlyingSpec);
    const optContractSize =
      underlying === 'BTC'
        ? 0.001
        : underlying === 'ETH'
        ? 0.01
        : underlyingSpec?.contractSize ?? 0;
    return {
      pair: rawUpper,
      symbol: rawUpper,
      canonicalSymbol: rawUpper,
      baseAsset: underlying,
      quoteAsset: underlyingSpec?.quoteAsset || (hasVerifiedUnderlying ? 'USD' : ''),
      settlingAsset: underlyingSpec?.settlingAsset || (hasVerifiedUnderlying ? 'USD' : ''),
      contractType: rawUpper.startsWith('C-') ? 'call_options' : 'put_options',
      contractDenomination:
        optContractSize > 0
          ? `${optContractSize} ${underlying} / contract`
          : `UNVERIFIED (${underlying} option)`,
      contractSize: optContractSize,
      tickSize: underlyingSpec?.tickSize ?? (hasVerifiedUnderlying ? 0.1 : 0),
      decimals: underlyingSpec?.decimals ?? 2,
      minContracts: hasVerifiedUnderlying ? 1 : 0,
      maxContracts: hasVerifiedUnderlying ? 50000 : 0,
      stepSize: hasVerifiedUnderlying ? 1 : 0,
      qtyPrecision: 0,
      minNotionalUsd: 0,
      maxLeverage: 1,
      category: 'CRYPTO',
      metadataSource: hasVerifiedUnderlying ? 'STATIC_VERIFIED' : 'UNKNOWN_UNVERIFIED',
      metadataVersion: underlyingSpec?.metadataVersion || (hasVerifiedUnderlying ? STATIC_PAIR_SPECS_METADATA_VERSION : 'unknown-unverified'),
      metadataUpdatedAt: underlyingSpec?.metadataUpdatedAt,
      metadataComplete: hasVerifiedUnderlying && optContractSize > 0,
      missingMetadataFields: hasVerifiedUnderlying ? [] : ['productId', 'contractSize', 'tickSize'],
    };
  }

  const key = normalizePairSpecKey(symbol);
  if (PAIR_SPECS[key]) return PAIR_SPECS[key];

  const base = key.replace(/(USDT|USD)$/i, '') || 'UNKNOWN';
  return {
    pair: key,
    symbol: key,
    canonicalSymbol: toAppCanonicalSymbol(key),
    baseAsset: base,
    quoteAsset: '',
    settlingAsset: '',
    contractType: 'perpetual_futures',
    contractDenomination: `UNVERIFIED (${base})`,
    contractSize: 0,
    tickSize: 0,
    decimals: 2,
    minContracts: 0,
    maxContracts: 0,
    stepSize: 0,
    qtyPrecision: 0,
    minNotionalUsd: undefined,
    maxLeverage: 0,
    category: classifyPerpetualCategory(key),
    metadataSource: 'UNKNOWN_UNVERIFIED',
    metadataVersion: 'unknown-unverified',
    metadataComplete: false,
    missingMetadataFields: [
      'productId',
      'contractSize',
      'tickSize',
      'quoteAsset',
      'minContracts',
      'maxContracts',
      'stepSize',
      'maxLeverage',
    ],
  };
}

/**
 * Converts integer Delta contracts to underlying coin/asset quantity using the pair's contractSize.
 */
export function computePairCoinQty(contracts: number, symbol?: string): number {
  const spec = getPairSpec(symbol);
  const absCts = Number.isFinite(contracts) ? Math.max(0, Math.abs(contracts)) : 0;
  const mult = Number.isFinite(spec.contractSize) && spec.contractSize > 0 ? spec.contractSize : 0;
  return +(absCts * mult).toFixed(6);
}

export interface QuantityConversionResult {
  ok: boolean;
  originalQuantity: number;
  inputUnit: QuantityUnit | 'AMBIGUOUS';
  contractSize: number;
  rawConvertedContracts: number;
  contracts: number;
  stepSize: number;
  roundingAdjustment: number;
  reasonCode: SizingReasonCode | null;
  reason: string | null;
}

/**
 * Strict, explicit quantity-unit converter.
 * - Never infers quantity unit from `value < 1`.
 * - Preserves full floating-point precision until final step-size flooring.
 * - Never rounds upward.
 * - Rejects ambiguous non-integer inputs when unit is not explicitly declared.
 */
export function convertQuantityToContracts(params: {
  quantity: unknown;
  unit?: QuantityUnit;
  symbol?: string;
  markPrice?: number;
  overrideSpec?: Partial<PairSpec>;
}): QuantityConversionResult {
  const baseSpec = getPairSpec(params.symbol);
  const spec: PairSpec = params.overrideSpec ? { ...baseSpec, ...params.overrideSpec } : baseSpec;
  const rawNum = Number(params.quantity);
  const contractSize = Number(spec.contractSize);
  const stepSize = Number(spec.stepSize);
  const minContracts = Number(spec.minContracts);

  const fail = (
    inputUnit: QuantityUnit | 'AMBIGUOUS',
    reasonCode: SizingReasonCode,
    reason: string,
    rawConverted = 0
  ): QuantityConversionResult => ({
    ok: false,
    originalQuantity: Number.isFinite(rawNum) ? rawNum : 0,
    inputUnit,
    contractSize: Number.isFinite(contractSize) ? contractSize : 0,
    rawConvertedContracts: rawConverted,
    contracts: 0,
    stepSize: Number.isFinite(stepSize) && stepSize > 0 ? stepSize : 0,
    roundingAdjustment: 0,
    reasonCode,
    reason,
  });

  if (!Number.isFinite(rawNum) || rawNum <= 0) {
    return fail(
      params.unit || 'AMBIGUOUS',
      'BLOCKED_BY_AMBIGUOUS_QUANTITY_UNIT',
      `Invalid non-positive quantity (${String(params.quantity)}) for ${spec.pair}.`
    );
  }

  if (!Number.isFinite(stepSize) || stepSize <= 0 || !Number.isFinite(minContracts) || minContracts <= 0) {
    return fail(
      params.unit || 'AMBIGUOUS',
      'BLOCKED_BY_INVALID_CONTRACT_SPEC',
      `Invalid stepSize (${stepSize}) or minContracts (${minContracts}) for ${spec.pair}.`
    );
  }

  // When unit is omitted, accept strictly valid step-aligned contract counts; reject ambiguous fractional numbers.
  if (!params.unit) {
    const { roundedQty, roundingAdjustment } = floorQuantityToStep(rawNum, stepSize);
    const isExactStepAligned = Math.abs(rawNum - roundedQty) <= 1e-9;
    if (!Number.isInteger(rawNum) && !isExactStepAligned) {
      return fail(
        'AMBIGUOUS',
        'BLOCKED_BY_AMBIGUOUS_QUANTITY_UNIT',
        `Ambiguous fractional quantity (${rawNum}) for ${spec.pair} without explicit unit ('CONTRACTS' | 'BASE_COIN' | 'NOTIONAL_USD').`
      );
    }
    if (roundedQty < minContracts) {
      return fail(
        'CONTRACTS',
        'BLOCKED_BY_MINIMUM_QUANTITY',
        `Quantity ${roundedQty} ct for ${spec.pair} is below minimum ${minContracts} ct.`,
        rawNum
      );
    }
    return {
      ok: true,
      originalQuantity: rawNum,
      inputUnit: 'CONTRACTS',
      contractSize: Number.isFinite(contractSize) ? contractSize : 0,
      rawConvertedContracts: rawNum,
      contracts: roundedQty,
      stepSize,
      roundingAdjustment,
      reasonCode: null,
      reason: null,
    };
  }

  let rawConvertedContracts = 0;
  if (params.unit === 'CONTRACTS') {
    rawConvertedContracts = rawNum;
  } else if (params.unit === 'BASE_COIN') {
    if (!Number.isFinite(contractSize) || contractSize <= 0) {
      return fail(
        'BASE_COIN',
        'BLOCKED_BY_INVALID_CONTRACT_SPEC',
        `Cannot convert BASE_COIN quantity (${rawNum}) for ${spec.pair}: invalid contractSize (${contractSize}).`
      );
    }
    rawConvertedContracts = rawNum / contractSize;
  } else if (params.unit === 'NOTIONAL_USD') {
    const markPrice = Number(params.markPrice);
    if (!Number.isFinite(contractSize) || contractSize <= 0) {
      return fail(
        'NOTIONAL_USD',
        'BLOCKED_BY_INVALID_CONTRACT_SPEC',
        `Cannot convert NOTIONAL_USD quantity ($${rawNum}) for ${spec.pair}: invalid contractSize (${contractSize}).`
      );
    }
    if (!Number.isFinite(markPrice) || markPrice <= 0) {
      return fail(
        'NOTIONAL_USD',
        'BLOCKED_BY_AMBIGUOUS_QUANTITY_UNIT',
        `Cannot convert NOTIONAL_USD quantity ($${rawNum}) for ${spec.pair}: missing valid markPrice.`
      );
    }
    rawConvertedContracts = rawNum / (markPrice * contractSize);
  } else {
    return fail(
      'AMBIGUOUS',
      'BLOCKED_BY_AMBIGUOUS_QUANTITY_UNIT',
      `Unsupported quantity unit '${String(params.unit)}' for ${spec.pair}.`
    );
  }

  const { roundedQty, roundingAdjustment } = floorQuantityToStep(rawConvertedContracts, stepSize);
  if (roundedQty < minContracts) {
    return fail(
      params.unit,
      'BLOCKED_BY_MINIMUM_QUANTITY',
      `Converted quantity ${rawConvertedContracts.toFixed(6)} -> ${roundedQty} ct for ${spec.pair} (unit=${params.unit}, original=${rawNum}, contractSize=${contractSize}) is below minimum ${minContracts} ct.`,
      rawConvertedContracts
    );
  }

  return {
    ok: true,
    originalQuantity: rawNum,
    inputUnit: params.unit,
    contractSize: Number.isFinite(contractSize) ? contractSize : 0,
    rawConvertedContracts: +rawConvertedContracts.toFixed(8),
    contracts: roundedQty,
    stepSize,
    roundingAdjustment,
    reasonCode: null,
    reason: null,
  };
}

/**
 * Normalizes user/config contract input into a safe positive integer/step-aligned contract count.
 * - Does NOT infer coin quantity solely from `rawValue < 1`.
 * - Does NOT silently round upward (`Math.floor` / `floorQuantityToStep` only).
 * - Requires explicit `explicitUnit = 'BASE_COIN'` to convert underlying coin quantities.
 * - For order-entry paths, prefer `convertQuantityToContracts()` to fail closed on ambiguous inputs.
 */
export function normalizeContractsInput(
  rawValue: unknown,
  symbol?: string,
  fallbackContracts = 10,
  explicitUnit?: QuantityUnit
): number {
  const spec = getPairSpec(symbol);
  const safeMin = Number.isFinite(spec.minContracts) && spec.minContracts > 0 ? spec.minContracts : 1;
  const safeStep = Number.isFinite(spec.stepSize) && (spec.stepSize ?? 0) > 0 ? Number(spec.stepSize) : 1;
  const safeFallbackRaw = Number.isFinite(fallbackContracts) && fallbackContracts > 0 ? fallbackContracts : safeMin;
  const safeFallback = Math.max(safeMin, floorQuantityToStep(safeFallbackRaw, safeStep).roundedQty || safeMin);

  const conv = convertQuantityToContracts({
    quantity: rawValue,
    unit: explicitUnit,
    symbol,
  });
  if (conv.ok) {
    return conv.contracts;
  }
  return safeFallback;
}

/**
 * Normalizes a persisted per-pair lotSizeByPair dictionary into canonical PAIR_SPECS keys.
 */
export function normalizeLotSizeByPair(
  rawMap?: unknown,
  fallbackContracts = 10
): Record<string, number> {
  const safeFallback = Math.max(1, Math.floor(Number(fallbackContracts) || 10));
  const out: Record<string, number> = {};
  for (const key of SUPPORTED_PERP_PAIRS) {
    out[key] = DEFAULT_LOT_SIZE_BY_PAIR[key] ?? safeFallback;
  }
  if (rawMap && typeof rawMap === 'object') {
    for (const [rawKey, rawVal] of Object.entries(rawMap as Record<string, unknown>)) {
      const normKey = normalizePairSpecKey(rawKey);
      out[normKey] = normalizeContractsInput(rawVal, normKey, safeFallback);
    }
  }
  return out;
}

/**
 * Computes round-trip Delta Exchange India fee per 1 underlying unit (including 18% GST).
 */
export function computeRoundTripFeePerUnit(
  referencePrice: number,
  options?: {
    isMakerEntry?: boolean;
    isTakerStopExit?: boolean;
    makerFeeRate?: number;
    takerFeeRate?: number;
    gstRate?: number;
  }
): number {
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) return 0;
  const makerRate = options?.makerFeeRate ?? DELTA_MAKER_FEE_RATE;
  const takerRate = options?.takerFeeRate ?? DELTA_TAKER_FEE_RATE;
  const gst = options?.gstRate ?? DELTA_GST_RATE;
  const entryRate = options?.isMakerEntry === false ? takerRate : makerRate;
  const exitRate = options?.isTakerStopExit === false ? makerRate : takerRate;
  return referencePrice * (entryRate + exitRate) * (1 + gst);
}

export interface AutoRiskMarginContractsResult {
  pair: string;
  effectiveContracts: number;
  riskContracts: number;
  marginContracts: number;
  coinQty: number;
  contractSize: number;
  baseAsset: string;
  notionalUsd: number;
  requiredMarginUsd: number;
  marginUtilPct: number;
  projectedRiskUsd: number;
  limitingFactor:
    | 'RISK'
    | 'MARGIN'
    | 'EXPOSURE'
    | 'LIQUIDITY'
    | 'VOLATILITY'
    | 'MIN_ONE'
    | 'FIXED_OVERRIDE';
  /** True when even spec.minContracts (1) exceeds the configured equity risk budget */
  minQtyViolatesRiskLimit?: boolean;
  /** True when even spec.minContracts (1) exceeds available/capped margin */
  minQtyViolatesMarginLimit?: boolean;
  /** True when even spec.minContracts (1) exceeds remaining portfolio exposure budget */
  minQtyViolatesExposureLimit?: boolean;
  /** True when even spec.minContracts (1) exceeds available order-book liquidity cap */
  minQtyViolatesLiquidityLimit?: boolean;
  /** Worst-case loss in USD at Stop Loss including round-trip fees & GST */
  totalWorstCaseLossUsd?: number;
  /** Configured maximum acceptable risk budget in USD */
  maxAllowedRiskUsd?: number;
  /** Effective equity risk percentage after strategy multiplier & volatility scaling */
  effectiveRiskPct?: number;
  /** Strategy risk multiplier applied (<= 1.0, never exceeds TI ceiling) */
  strategyRiskMultiplier?: number;
  /** Volatility scaling factor applied (<= 1.0) */
  volatilityScale?: number;
  /** Maximum contracts allowed by remaining portfolio notional exposure cap */
  exposureContracts?: number;
  /** Maximum contracts allowed by order-book liquidity cap (when provided) */
  liquidityContracts?: number;
  /** Remaining portfolio notional exposure budget in USD */
  remainingExposureBudgetUsd?: number;
  /** Non-null reason when trade must be rejected due to min-qty risk, margin, exposure, or liquidity breach */
  rejectionReason?: string | null;
  /** Strategy default fixed lot count used as base size prior to safety-guard clamping */
  baseDefaultContracts?: number;
  /** True when strategy default fixed lot count was clamped down by a hard safety guard */
  wasSafetyClamped?: boolean;
  /** Exact safety-guard clamp reason for Sniper Audit Log */
  clampReason?: string | null;
  /** Authoritative structured audit record for this sizing decision */
  sizingAudit?: InstrumentSizingAuditRecord;
  /** True when sizing passed metadata, staleness, min-qty, and min-notional checks */
  approved?: boolean;
  /** Structured rejection code when approved === false */
  rejectionCode?: string | null;
  /** Maximum contracts allowed by exchange maxContracts & liquidity caps */
  exchangePermittedContracts?: number;
  /** Raw quantity before step-size flooring */
  rawQuantityBeforeRounding?: number;
  /** Adjustment applied by step-size rounding (final - raw) */
  roundingAdjustment?: number;
}

export interface InstrumentSizingAuditRecord {
  symbol: string;
  canonicalSymbol: string;
  exchangeInstrumentId: number | null;
  strategyId: string;
  mode: 'PAPER' | 'LIVE';
  defaultRequestedLots: number;
  contractMultiplier: number;
  contractDenomination: string;
  convertedExchangeQty: number;
  riskPermittedQty: number;
  marginPermittedQty: number;
  exposurePermittedQty: number | null;
  exchangePermittedQty: number;
  rawFinalQty: number;
  finalQty: number;
  roundingAdjustment: number;
  stepSize: number;
  qtyPrecision: number;
  minContracts: number;
  maxContracts: number;
  minNotionalUsd: number;
  notionalUsd: number;
  requiredMarginUsd: number;
  leverage: number;
  availableMarginUsd: number;
  availableEquityUsd: number;
  projectedRiskUsd: number;
  maxAllowedRiskUsd: number;
  approved: boolean;
  limitingFactor: string;
  reductionReason: string | null;
  rejectionCode: string | null;
  metadataSource: PairSpecMetadataSource;
  metadataVersion: string;
  metadataTimestampMs: number | null;
  marketDataTimestampMs: number | null;
  /** Structured safety reason codes (CLAMPED_BY_* / BLOCKED_BY_*) */
  reasonCodes?: SizingReasonCode[];
  /** All constraints evaluated that reduced or blocked the requested quantity */
  applicableConstraints?: string[];
  /** Single tightest constraint that bound finalQty */
  bindingConstraint?: string | null;
  /** Original requested quantity and explicit unit before conversion */
  inputQuantity?: number;
  inputUnit?: QuantityUnit | 'AMBIGUOUS';
  originalConvertedQty?: number;
  metadataValid?: boolean;
  missingMetadataFields?: string[];
  riskCapBypassAttempted?: boolean;
  timestamp: number;
}

export interface InstrumentAwareOrderSizeInput {
  pair: string;
  strategyMode?: string;
  mode?: 'PAPER' | 'LIVE';
  defaultFixedContracts?: number;
  /** Optional explicit unit when caller passes a raw quantity instead of strategy defaults */
  quantityUnit?: QuantityUnit;
  maxContracts?: number;
  availableMarginUsd: number;
  availableEquityUsd?: number;
  markPrice: number;
  slDistanceUsd: number;
  atr14?: number;
  leverage: number;
  maxRiskPerTradePct?: number;
  maxMarginUtilPct?: number;
  strategyRiskMultiplier?: number;
  volatilityScale?: number;
  currentMarginUsedUsd?: number;
  existingExposureUsd?: number;
  maxPortfolioExposureUsd?: number;
  maxLiquidityContracts?: number;
  /** Optional explicit override spec for testing invalid/custom exchange specs */
  overrideSpec?: Partial<PairSpec>;
  /** Require verified metadata (defaults to true in LIVE mode) */
  requireVerifiedMetadata?: boolean;
  /** Require verified exchange productId (positive integer) for real LIVE submission */
  requireProductId?: boolean;
  /** Timestamp of market mark price quote (ms); checked when provided */
  marketDataTimestampMs?: number;
  maxMarketDataAgeMs?: number;
  /** Check spec.metadataUpdatedAt staleness when provided */
  maxMetadataAgeMs?: number;
  /** Reference clock for deterministic testing */
  nowMs?: number;
  /**
   * @deprecated Safety invariant: risk-cap enforcement is ALWAYS active on all sizing paths.
   * Passing `false` is ignored and recorded in `sizingAudit.riskCapBypassAttempted`.
   */
  enforceRiskCap?: boolean;
}

export interface InstrumentAwareOrderSizeResult extends AutoRiskMarginContractsResult {
  approved: boolean;
  rejectionCode: string | null;
  exchangePermittedContracts: number;
  rawQuantityBeforeRounding: number;
  roundingAdjustment: number;
  stepSize: number;
  qtyPrecision: number;
  minNotionalUsd: number;
  sizingAudit: InstrumentSizingAuditRecord;
}

/**
 * Returns true for Tier-1 BTC/ETH majors (0.45% / 1.5x ATR14 floor); false for altcoins (0.80% / 1.8x ATR14 floor).
 */
export function isMajorAtrPair(symbol?: string): boolean {
  const key = normalizePairSpecKey(symbol);
  return MAJOR_ATR_SL_PAIRS.has(key);
}

/**
 * Checks whether a perpetual pair belongs to the Tier-1 high-liquidity whitelist
 * (default: BTCUSD, ETHUSD, SOLUSD, XRPUSD — blocks thin-book pairs like PAXGUSD / ADAUSD / ANTBUSD).
 */
export function isTier1WhitelistedPerp(
  symbol?: string,
  customWhitelist?: ReadonlyArray<string> | null
): boolean {
  const key = normalizePairSpecKey(symbol);
  const allowed =
    Array.isArray(customWhitelist) && customWhitelist.length > 0
      ? customWhitelist.map((s) => normalizePairSpecKey(s))
      : TIER1_PERP_LIQUIDITY_WHITELIST;
  return allowed.includes(key);
}

/**
 * Computes the hard anti-whipsaw minimum Stop-Loss distance:
 * - BTCUSD / ETHUSD: Math.max(1.5 * atr14, entryPrice * 0.0045)
 * - Altcoins (SOLUSD, XRPUSD, etc.): Math.max(1.8 * atr14, entryPrice * 0.008)
 * Always rounds up to the pair's tickSize so rounding never dips below the hard floor.
 */
export function computeAntiWhipsawMinSlDistance(params: {
  symbol?: string;
  entryPrice: number;
  atr14?: number;
}): {
  pair: string;
  isMajor: boolean;
  atrMultiplier: number;
  floorPct: number;
  rawFloorDistance: number;
  minSlDistance: number;
} {
  const pair = normalizePairSpecKey(params.symbol);
  const spec = getPairSpec(pair);
  const entry = Number.isFinite(params.entryPrice) && params.entryPrice > 0 ? params.entryPrice : 1;
  const safeAtr = Number.isFinite(params.atr14) && (params.atr14 ?? 0) > 0 ? Number(params.atr14) : 0;
  const isMajor = MAJOR_ATR_SL_PAIRS.has(pair);
  const atrMultiplier = isMajor ? MAJOR_MIN_SL_ATR_MULT : ALTCOIN_MIN_SL_ATR_MULT;
  const floorPct = isMajor ? MAJOR_MIN_SL_PCT : ALTCOIN_MIN_SL_PCT;
  const rawFloorDistance = Math.max(atrMultiplier * safeAtr, entry * floorPct, spec.tickSize);
  const tick = spec.tickSize > 0 ? spec.tickSize : 0.01;
  const ceilTicks = Math.ceil(rawFloorDistance / tick - 1e-12);
  const minSlDistance = Number((Math.max(1, ceilTicks) * tick).toFixed(spec.decimals));
  return {
    pair,
    isMajor,
    atrMultiplier,
    floorPct,
    rawFloorDistance,
    minSlDistance,
  };
}

/**
 * Computes live top-of-book bid-ask spread in percent: ((bestAsk - bestBid) / mid) * 100.
 * Returns null if live quotes are unavailable.
 */
export function computeLiveBidAskSpreadPct(
  bestBid: number,
  bestAsk: number,
  markPrice?: number
): number | null {
  const bid = Number(bestBid);
  const ask = Number(bestAsk);
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) {
    return null;
  }
  if (ask < bid) {
    return 0;
  }
  const mid = (bid + ask) / 2;
  const denom = mid > 0 ? mid : Number(markPrice || 0);
  if (!Number.isFinite(denom) || denom <= 0) return null;
  return +(((ask - bid) / denom) * 100).toFixed(4);
}

/**
 * SINGLE AUTHORITATIVE INSTRUMENT-AWARE SIZING ENGINE
 *
 * Implements the mandatory safety hierarchy:
 *   finalQuantity = floorToStep(min(
 *     strategyDefaultQuantity,
 *     riskPermittedQuantity,
 *     marginPermittedQuantity,
 *     exposurePermittedQuantity,
 *     exchangePermittedQuantity
 *   ))
 *
 * Risk-cap enforcement is ALWAYS enabled — `enforceRiskCap: false` is ignored and audited.
 *
 * Validates:
 * - Instrument contract metadata integrity (multiplier, tickSize, stepSize, min/max qty, minNotional, source, freshness)
 * - Market data freshness when timestamps are supplied
 * - Exact instrument contract multiplier conversion to exchange base quantity
 * - Step-size flooring with exact rounding adjustment audit (never rounds upward)
 * - Minimum quantity and minimum notional thresholds (never upsizes to meet min qty)
 * - Complete Paper/Live isolation via explicit mode tagging in sizingAudit
 */
export function computeInstrumentAwareOrderSize(
  params: InstrumentAwareOrderSizeInput
): InstrumentAwareOrderSizeResult {
  const nowMs =
    typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) && params.nowMs > 0
      ? params.nowMs
      : Date.now();
  const mode: 'PAPER' | 'LIVE' = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const strategyId = String(params.strategyMode || '').trim() || 'EMA_9_21_MOMENTUM_5M';
  const pair = normalizePairSpecKey(params.pair);
  const baseSpec = getPairSpec(pair);
  const spec: PairSpec = params.overrideSpec ? { ...baseSpec, ...params.overrideSpec } : baseSpec;
  const riskCapBypassAttempted = params.enforceRiskCap === false;

  const contractSize = Number(spec.contractSize);
  const tickSize = Number(spec.tickSize);
  const stepSize = Number(spec.stepSize);
  const minContracts = Number(spec.minContracts);
  const maxContracts = Number(spec.maxContracts);
  const minNotionalUsd = spec.minNotionalUsd !== undefined ? Number(spec.minNotionalUsd) : 0;
  const metadataSource: PairSpecMetadataSource = spec.metadataSource || 'UNKNOWN_UNVERIFIED';
  const metadataVersion = spec.metadataVersion || 'unknown-unverified';
  const metadataTimestampMs =
    typeof spec.metadataUpdatedAt === 'number' && Number.isFinite(spec.metadataUpdatedAt) && spec.metadataUpdatedAt > 0
      ? spec.metadataUpdatedAt
      : null;
  const marketDataTimestampMs =
    typeof params.marketDataTimestampMs === 'number' &&
    Number.isFinite(params.marketDataTimestampMs) &&
    params.marketDataTimestampMs > 0
      ? params.marketDataTimestampMs
      : null;

  const inputUnit: QuantityUnit = params.quantityUnit || 'CONTRACTS';
  const rawDefaultCandidate =
    typeof params.defaultFixedContracts === 'number' &&
    Number.isFinite(params.defaultFixedContracts) &&
    params.defaultFixedContracts > 0
      ? params.defaultFixedContracts
      : resolveStrategyDefaultFixedLots(strategyId);
  const requestedDefaultLots = Math.max(
    Number.isFinite(minContracts) && minContracts > 0 ? minContracts : 1,
    Math.floor(rawDefaultCandidate)
  );
  const hasMaxContractsCap =
    typeof params.maxContracts === 'number' &&
    Number.isFinite(params.maxContracts) &&
    params.maxContracts > 0;
  const callerMaxCap = hasMaxContractsCap ? Number(params.maxContracts) : Infinity;

  const availMargin =
    Number.isFinite(params.availableMarginUsd) && params.availableMarginUsd > 0
      ? Number(params.availableMarginUsd)
      : 0;
  const rawEquity = Number(params.availableEquityUsd ?? 0);
  const availEquity = Number.isFinite(rawEquity) && rawEquity > 0 ? rawEquity : availMargin;
  const rawLev = Number(params.leverage);
  const effLev =
    Number.isFinite(rawLev) && rawLev > 0
      ? Math.min(Math.max(1, spec.maxLeverage || 200), rawLev)
      : 10;

  const buildRejected = (
    rejectionCode: string,
    reason: string,
    opts?: {
      riskContracts?: number;
      marginContracts?: number;
      exposureContracts?: number;
      exchangeContracts?: number;
      liquidityContracts?: number;
      remainingExposureBudgetUsd?: number;
      limitingFactor?: AutoRiskMarginContractsResult['limitingFactor'];
      minQtyViolatesRiskLimit?: boolean;
      minQtyViolatesMarginLimit?: boolean;
      minQtyViolatesExposureLimit?: boolean;
      minQtyViolatesLiquidityLimit?: boolean;
      rawQty?: number;
      roundingAdjustment?: number;
      effectiveRiskPct?: number;
      strategyRiskMultiplier?: number;
      volatilityScale?: number;
      maxAllowedRiskUsd?: number;
      reasonCodes?: SizingReasonCode[];
      applicableConstraints?: string[];
      bindingConstraint?: string | null;
      metadataValid?: boolean;
      missingMetadataFields?: string[];
    }
  ): InstrumentAwareOrderSizeResult => {
    const qtyPrecision = getTickDecimals(Number.isFinite(stepSize) && stepSize > 0 ? stepSize : 1);
    const audit: InstrumentSizingAuditRecord = {
      symbol: pair,
      canonicalSymbol: spec.canonicalSymbol || toAppCanonicalSymbol(pair),
      exchangeInstrumentId: spec.productId ?? null,
      strategyId,
      mode,
      defaultRequestedLots: requestedDefaultLots,
      contractMultiplier: Number.isFinite(contractSize) ? contractSize : 0,
      contractDenomination: spec.contractDenomination || `${contractSize} ${spec.baseAsset} / contract`,
      convertedExchangeQty: 0,
      riskPermittedQty: Math.max(0, opts?.riskContracts ?? 0),
      marginPermittedQty: Math.max(0, opts?.marginContracts ?? 0),
      exposurePermittedQty: opts?.exposureContracts !== undefined ? Math.max(0, opts.exposureContracts) : null,
      exchangePermittedQty: Math.max(0, opts?.exchangeContracts ?? 0),
      rawFinalQty: opts?.rawQty ?? 0,
      finalQty: 0,
      roundingAdjustment: opts?.roundingAdjustment ?? 0,
      stepSize: Number.isFinite(stepSize) && stepSize > 0 ? stepSize : 0,
      qtyPrecision,
      minContracts: Number.isFinite(minContracts) && minContracts > 0 ? minContracts : 0,
      maxContracts: Number.isFinite(maxContracts) && maxContracts > 0 ? maxContracts : 0,
      minNotionalUsd: Number.isFinite(minNotionalUsd) && minNotionalUsd >= 0 ? minNotionalUsd : 0,
      notionalUsd: 0,
      requiredMarginUsd: 0,
      leverage: effLev,
      availableMarginUsd: +availMargin.toFixed(2),
      availableEquityUsd: +availEquity.toFixed(2),
      projectedRiskUsd: 0,
      maxAllowedRiskUsd: +(opts?.maxAllowedRiskUsd ?? 0).toFixed(4),
      approved: false,
      limitingFactor: opts?.limitingFactor ?? 'MIN_ONE',
      reductionReason: reason,
      rejectionCode,
      metadataSource,
      metadataVersion,
      metadataTimestampMs,
      marketDataTimestampMs,
      reasonCodes: opts?.reasonCodes ?? [],
      applicableConstraints: opts?.applicableConstraints ?? [],
      bindingConstraint: opts?.bindingConstraint ?? rejectionCode,
      inputQuantity: rawDefaultCandidate,
      inputUnit,
      originalConvertedQty: rawDefaultCandidate,
      metadataValid: opts?.metadataValid ?? true,
      missingMetadataFields: opts?.missingMetadataFields ?? [],
      riskCapBypassAttempted,
      timestamp: nowMs,
    };
    return {
      pair,
      effectiveContracts: 0,
      riskContracts: Math.max(0, opts?.riskContracts ?? 0),
      marginContracts: Math.max(0, opts?.marginContracts ?? 0),
      coinQty: 0,
      contractSize: Number.isFinite(contractSize) ? contractSize : 0,
      baseAsset: spec.baseAsset,
      notionalUsd: 0,
      requiredMarginUsd: 0,
      marginUtilPct: 0,
      projectedRiskUsd: 0,
      limitingFactor: opts?.limitingFactor ?? 'MIN_ONE',
      minQtyViolatesRiskLimit: Boolean(opts?.minQtyViolatesRiskLimit),
      minQtyViolatesMarginLimit: Boolean(opts?.minQtyViolatesMarginLimit),
      minQtyViolatesExposureLimit: Boolean(opts?.minQtyViolatesExposureLimit),
      minQtyViolatesLiquidityLimit: Boolean(opts?.minQtyViolatesLiquidityLimit),
      totalWorstCaseLossUsd: 0,
      maxAllowedRiskUsd: +(opts?.maxAllowedRiskUsd ?? 0).toFixed(4),
      effectiveRiskPct: opts?.effectiveRiskPct ?? 0,
      strategyRiskMultiplier: opts?.strategyRiskMultiplier ?? 1,
      volatilityScale: opts?.volatilityScale ?? 1,
      exposureContracts: opts?.exposureContracts,
      liquidityContracts: opts?.liquidityContracts,
      remainingExposureBudgetUsd: opts?.remainingExposureBudgetUsd,
      rejectionReason: reason,
      baseDefaultContracts: requestedDefaultLots,
      wasSafetyClamped: true,
      clampReason: reason,
      approved: false,
      rejectionCode,
      exchangePermittedContracts: Math.max(0, opts?.exchangeContracts ?? 0),
      rawQuantityBeforeRounding: opts?.rawQty ?? 0,
      roundingAdjustment: opts?.roundingAdjustment ?? 0,
      stepSize: Number.isFinite(stepSize) && stepSize > 0 ? stepSize : 0,
      qtyPrecision,
      minNotionalUsd: Number.isFinite(minNotionalUsd) && minNotionalUsd >= 0 ? minNotionalUsd : 0,
      sizingAudit: audit,
    };
  };

  // 1. Validate contract metadata integrity (source, completeness, freshness)
  const metaValidation = validateContractSpec(spec, {
    mode,
    requireVerifiedMetadata: params.requireVerifiedMetadata ?? mode === 'LIVE',
    requireProductId: params.requireProductId === true,
    maxMetadataAgeMs: params.maxMetadataAgeMs,
    nowMs,
  });
  if (!metaValidation.valid && !metaValidation.isStale) {
    return buildRejected(
      metaValidation.legacyRejectionCode || 'INVALID_CONTRACT_METADATA',
      metaValidation.reason || `Invalid contract metadata for ${pair}.`,
      {
        reasonCodes: ['BLOCKED_BY_INVALID_CONTRACT_SPEC'],
        applicableConstraints: ['BLOCKED_BY_INVALID_CONTRACT_SPEC'],
        bindingConstraint: 'BLOCKED_BY_INVALID_CONTRACT_SPEC',
        metadataValid: false,
        missingMetadataFields: metaValidation.missingFields,
      }
    );
  }
  if (metaValidation.isStale) {
    return buildRejected(
      'STALE_INSTRUMENT_METADATA',
      metaValidation.reason || `Instrument metadata for ${pair} is stale.`,
      {
        reasonCodes: ['BLOCKED_BY_STALE_METADATA'],
        applicableConstraints: ['BLOCKED_BY_STALE_METADATA'],
        bindingConstraint: 'BLOCKED_BY_STALE_METADATA',
        metadataValid: false,
        missingMetadataFields: metaValidation.missingFields,
      }
    );
  }

  // 2. Validate market price & staleness guards
  const rawMark = Number(params.markPrice);
  if (!Number.isFinite(rawMark) || rawMark <= 0) {
    return buildRejected(
      'INVALID_MARKET_PRICE',
      `Invalid or missing mark price (${params.markPrice}) for ${pair}.`,
      {
        applicableConstraints: ['INVALID_MARKET_PRICE'],
        bindingConstraint: 'INVALID_MARKET_PRICE',
        metadataValid: true,
      }
    );
  }
  const safeMark = rawMark;

  const maxMarketAgeMs = params.maxMarketDataAgeMs ?? DEFAULT_MAX_MARKET_DATA_AGE_MS;
  if (marketDataTimestampMs !== null && nowMs - marketDataTimestampMs > maxMarketAgeMs) {
    const ageSec = Math.round((nowMs - marketDataTimestampMs) / 1000);
    return buildRejected(
      'STALE_MARKET_DATA',
      `Market data for ${pair} is stale (${ageSec}s old > max ${Math.round(maxMarketAgeMs / 1000)}s).`,
      {
        reasonCodes: ['BLOCKED_BY_STALE_METADATA'],
        applicableConstraints: ['STALE_MARKET_DATA'],
        bindingConstraint: 'STALE_MARKET_DATA',
        metadataValid: true,
      }
    );
  }

  // 3. Anti-whipsaw stop distance & risk/margin/exposure/exchange ceilings
  const antiWhipsawFloor = computeAntiWhipsawMinSlDistance({
    symbol: pair,
    entryPrice: safeMark,
    atr14: params.atr14,
  }).minSlDistance;
  const rawSlDist =
    Number.isFinite(params.slDistanceUsd) && params.slDistanceUsd > 0
      ? params.slDistanceUsd
      : antiWhipsawFloor;
  const safeSlDist = Math.max(rawSlDist, antiWhipsawFloor);

  const baseRiskPct =
    Number.isFinite(params.maxRiskPerTradePct) && (params.maxRiskPerTradePct ?? 0) > 0
      ? Math.min(MAX_EQUITY_RISK_PER_TRADE_PCT, Number(params.maxRiskPerTradePct))
      : DEFAULT_RISK_PER_TRADE_PCT;
  const strategyRiskMultiplier =
    Number.isFinite(params.strategyRiskMultiplier) && (params.strategyRiskMultiplier ?? 0) > 0
      ? Math.min(1.0, Math.max(0.1, Number(params.strategyRiskMultiplier)))
      : 1.0;
  const volatilityScale =
    Number.isFinite(params.volatilityScale) && (params.volatilityScale ?? 0) > 0
      ? Math.min(1.0, Math.max(0.25, Number(params.volatilityScale)))
      : 1.0;
  const effectiveRiskPct = Math.min(
    MAX_EQUITY_RISK_PER_TRADE_PCT,
    +(baseRiskPct * strategyRiskMultiplier * volatilityScale).toFixed(4)
  );
  const marginCapPct =
    Number.isFinite(params.maxMarginUtilPct) && (params.maxMarginUtilPct ?? 0) > 0
      ? Math.min(90, Number(params.maxMarginUtilPct))
      : 50;

  const riskBudgetUsd = availEquity * (effectiveRiskPct / 100);
  const currentMarginUsedUsd = Math.max(0, Number(params.currentMarginUsedUsd || 0));
  const maxMarginBudgetUsd =
    params.currentMarginUsedUsd !== undefined
      ? Math.max(0, Math.min(availMargin, availEquity * (marginCapPct / 100) - currentMarginUsedUsd))
      : availMargin * (marginCapPct / 100);

  const feePerUnit = computeRoundTripFeePerUnit(safeMark, { isMakerEntry: true, isTakerStopExit: true });
  const riskPerContractUsd = Math.max(1e-10, (safeSlDist + feePerUnit) * contractSize);
  const notionalPerContractUsd = Math.max(1e-10, safeMark * contractSize);
  const marginPerContractUsd = Math.max(1e-10, notionalPerContractUsd / effLev);

  const riskPermittedQuantity =
    riskBudgetUsd > 0 ? floorQuantityToStep(riskBudgetUsd / riskPerContractUsd, stepSize).roundedQty : 0;
  const marginPermittedQuantity =
    maxMarginBudgetUsd > 0
      ? floorQuantityToStep(maxMarginBudgetUsd / marginPerContractUsd, stepSize).roundedQty
      : 0;

  const hasExposureCap =
    (typeof params.maxPortfolioExposureUsd === 'number' &&
      Number.isFinite(params.maxPortfolioExposureUsd) &&
      params.maxPortfolioExposureUsd > 0) ||
    (typeof params.existingExposureUsd === 'number' &&
      Number.isFinite(params.existingExposureUsd) &&
      params.existingExposureUsd > 0);
  const existingExposureUsd = Math.max(0, Number(params.existingExposureUsd || 0));
  const maxPortfolioExposureUsd =
    typeof params.maxPortfolioExposureUsd === 'number' &&
    Number.isFinite(params.maxPortfolioExposureUsd) &&
    params.maxPortfolioExposureUsd > 0
      ? params.maxPortfolioExposureUsd
      : availEquity * effLev * (marginCapPct / 100);
  const remainingExposureBudgetUsd = hasExposureCap
    ? Math.max(0, maxPortfolioExposureUsd - existingExposureUsd)
    : undefined;
  const exposurePermittedQuantity =
    hasExposureCap && remainingExposureBudgetUsd !== undefined
      ? floorQuantityToStep(remainingExposureBudgetUsd / notionalPerContractUsd, stepSize).roundedQty
      : undefined;

  const hasLiquidityCap =
    typeof params.maxLiquidityContracts === 'number' &&
    Number.isFinite(params.maxLiquidityContracts) &&
    params.maxLiquidityContracts >= 0;
  const liquidityContracts = hasLiquidityCap
    ? floorQuantityToStep(Number(params.maxLiquidityContracts), stepSize).roundedQty
    : undefined;

  const rawExchangeCap = Math.min(maxContracts, liquidityContracts ?? Infinity, callerMaxCap);
  const exchangePermittedQuantity = floorQuantityToStep(rawExchangeCap, stepSize).roundedQty;

  // SAFETY INVARIANT: Risk-cap enforcement is ALWAYS active on every sizing path.
  // Passing `enforceRiskCap: false` is ignored and recorded in audit.riskCapBypassAttempted.
  const rawAvailMarginContracts =
    availMargin > 0 ? availMargin / marginPerContractUsd : 0;
  const rawMarginCapContracts =
    maxMarginBudgetUsd > 0 ? maxMarginBudgetUsd / marginPerContractUsd : 0;
  const isRawAvailableMarginBinding = rawAvailMarginContracts <= rawMarginCapContracts;
  const marginReasonCode: SizingReasonCode = isRawAvailableMarginBinding
    ? 'CLAMPED_BY_AVAILABLE_MARGIN'
    : 'CLAMPED_BY_MARGIN_CAP';

  // 4. Authoritative formula (MANDATORY hierarchy):
  //    finalQuantity = floorToStep(min(
  //      strategyDefaultQuantity,
  //      riskPermittedQuantity,
  //      marginPermittedQuantity,
  //      exposurePermittedQuantity,
  //      exchangePermittedQuantity
  //    ))
  const bounds: Array<{
    tag: 'DEFAULT' | 'RISK' | 'MARGIN' | 'EXPOSURE' | 'LIQUIDITY' | 'EXCHANGE';
    raw: number;
    stepped: number;
    reasonCode?: SizingReasonCode;
  }> = [
    { tag: 'DEFAULT', raw: requestedDefaultLots, stepped: floorQuantityToStep(requestedDefaultLots, stepSize).roundedQty },
    {
      tag: 'RISK',
      raw: riskBudgetUsd > 0 ? riskBudgetUsd / riskPerContractUsd : 0,
      stepped: riskPermittedQuantity,
      reasonCode: 'CLAMPED_BY_RISK_LIMIT',
    },
    {
      tag: 'MARGIN',
      raw: rawMarginCapContracts,
      stepped: marginPermittedQuantity,
      reasonCode: marginReasonCode,
    },
  ];
  if (exposurePermittedQuantity !== undefined) {
    bounds.push({
      tag: 'EXPOSURE',
      raw: (remainingExposureBudgetUsd ?? 0) / notionalPerContractUsd,
      stepped: exposurePermittedQuantity,
      reasonCode: 'CLAMPED_BY_MAX_EXPOSURE',
    });
  }
  if (liquidityContracts !== undefined && liquidityContracts <= maxContracts) {
    bounds.push({
      tag: 'LIQUIDITY',
      raw: Number(params.maxLiquidityContracts),
      stepped: liquidityContracts,
      reasonCode: 'CLAMPED_BY_EXCHANGE_QUANTITY_LIMIT',
    });
  }
  bounds.push({
    tag: 'EXCHANGE',
    raw: Math.min(maxContracts, callerMaxCap),
    stepped: floorQuantityToStep(Math.min(maxContracts, callerMaxCap), stepSize).roundedQty,
    reasonCode: 'CLAMPED_BY_EXCHANGE_QUANTITY_LIMIT',
  });

  // Collect ALL applicable constraints that tighten requestedDefaultLots
  const applicableConstraints: string[] = [];
  const reasonCodes: SizingReasonCode[] = [];
  for (const b of bounds) {
    if (b.tag === 'DEFAULT') continue;
    if (b.stepped < requestedDefaultLots && b.reasonCode) {
      applicableConstraints.push(b.reasonCode);
      if (!reasonCodes.includes(b.reasonCode)) {
        reasonCodes.push(b.reasonCode);
      }
    }
  }

  let tightest = bounds[0];
  for (let i = 1; i < bounds.length; i++) {
    if (bounds[i].raw < tightest.raw) {
      tightest = bounds[i];
    }
  }

  const rawFinalQty = tightest.raw;
  const { roundedQty: finalQty, roundingAdjustment, qtyPrecision } = floorQuantityToStep(
    rawFinalQty,
    stepSize
  );

  const minQtyViolatesRiskLimit = riskPermittedQuantity < minContracts;
  const minQtyViolatesMarginLimit = marginPermittedQuantity < minContracts;
  const minQtyViolatesExposureLimit =
    exposurePermittedQuantity !== undefined && exposurePermittedQuantity < minContracts;
  const minQtyViolatesLiquidityLimit =
    liquidityContracts !== undefined && liquidityContracts < minContracts;

  // 5. Reject cleanly if finalQuantity < minContracts (NEVER upsize above risk/margin/exposure)
  if (finalQty < minContracts) {
    const code = minQtyViolatesRiskLimit
      ? 'RISK_CAP'
      : minQtyViolatesMarginLimit
      ? 'MARGIN_CAP'
      : minQtyViolatesExposureLimit
      ? 'EXPOSURE_CAP'
      : minQtyViolatesLiquidityLimit
      ? 'LIQUIDITY_CAP'
      : 'MIN_QUANTITY_VIOLATION';
    const rejectReasonCodes: SizingReasonCode[] = [...reasonCodes];
    if (!rejectReasonCodes.includes('BLOCKED_BY_MINIMUM_QUANTITY')) {
      rejectReasonCodes.push('BLOCKED_BY_MINIMUM_QUANTITY');
    }
    if (minQtyViolatesRiskLimit && !rejectReasonCodes.includes('BLOCKED_BY_RISK_ENGINE')) {
      rejectReasonCodes.push('BLOCKED_BY_RISK_ENGINE');
    }
    const minNotionalAtOne = +(minContracts * notionalPerContractUsd).toFixed(2);
    const minRiskAtOne = +(minContracts * riskPerContractUsd).toFixed(2);
    const minMarginAtOne = +(minContracts * marginPerContractUsd).toFixed(2);
    const reason = minQtyViolatesRiskLimit
      ? `Minimum quantity (${minContracts} ${pair} contract, multiplier=${contractSize}) worst-case loss $${minRiskAtOne.toFixed(2)} exceeds max risk limit $${riskBudgetUsd.toFixed(2)} (${effectiveRiskPct.toFixed(2)}% of $${availEquity.toFixed(2)} equity).`
      : minQtyViolatesMarginLimit
      ? `Minimum quantity (${minContracts} ${pair} contract, multiplier=${contractSize}) margin $${minMarginAtOne.toFixed(2)} exceeds remaining margin cap $${maxMarginBudgetUsd.toFixed(2)}.`
      : minQtyViolatesExposureLimit
      ? `Minimum quantity (${minContracts} ${pair} contract, multiplier=${contractSize}) notional $${minNotionalAtOne.toFixed(2)} exceeds remaining exposure budget $${(remainingExposureBudgetUsd ?? 0).toFixed(2)}.`
      : minQtyViolatesLiquidityLimit
      ? `Minimum quantity (${minContracts} ${pair} contract) exceeds liquidity cap (${liquidityContracts ?? 0} ct).`
      : `Computed quantity ${finalQty} for ${pair} is below exchange minimum ${minContracts} ct.`;
    return buildRejected(code, reason, {
      riskContracts: riskPermittedQuantity,
      marginContracts: marginPermittedQuantity,
      exposureContracts: exposurePermittedQuantity,
      exchangeContracts: exchangePermittedQuantity,
      liquidityContracts,
      remainingExposureBudgetUsd:
        remainingExposureBudgetUsd !== undefined ? +remainingExposureBudgetUsd.toFixed(2) : undefined,
      limitingFactor: 'MIN_ONE',
      minQtyViolatesRiskLimit,
      minQtyViolatesMarginLimit,
      minQtyViolatesExposureLimit,
      minQtyViolatesLiquidityLimit,
      rawQty: rawFinalQty,
      roundingAdjustment,
      effectiveRiskPct,
      strategyRiskMultiplier,
      volatilityScale,
      maxAllowedRiskUsd: riskBudgetUsd,
      reasonCodes: rejectReasonCodes,
      applicableConstraints,
      bindingConstraint: minQtyViolatesRiskLimit
        ? 'BLOCKED_BY_RISK_ENGINE'
        : minQtyViolatesMarginLimit
        ? marginReasonCode
        : minQtyViolatesExposureLimit
        ? 'CLAMPED_BY_MAX_EXPOSURE'
        : 'BLOCKED_BY_MINIMUM_QUANTITY',
      metadataValid: true,
    });
  }

  // 6. Validate minimum notional
  const coinQty = +(finalQty * contractSize).toFixed(8);
  const notionalUsd = +(coinQty * safeMark).toFixed(2);
  if (minNotionalUsd > 0 && notionalUsd < minNotionalUsd) {
    const rejectReasonCodes: SizingReasonCode[] = [...reasonCodes];
    if (!rejectReasonCodes.includes('BLOCKED_BY_MINIMUM_QUANTITY')) {
      rejectReasonCodes.push('BLOCKED_BY_MINIMUM_QUANTITY');
    }
    return buildRejected(
      'MIN_NOTIONAL_VIOLATION',
      `Order notional $${notionalUsd.toFixed(2)} for ${finalQty} ${pair} ct (${coinQty} ${spec.baseAsset}) is below exchange minimum notional $${minNotionalUsd.toFixed(2)}.`,
      {
        riskContracts: riskPermittedQuantity,
        marginContracts: marginPermittedQuantity,
        exposureContracts: exposurePermittedQuantity,
        exchangeContracts: exchangePermittedQuantity,
        liquidityContracts,
        remainingExposureBudgetUsd:
          remainingExposureBudgetUsd !== undefined ? +remainingExposureBudgetUsd.toFixed(2) : undefined,
        limitingFactor: 'MIN_ONE',
        rawQty: rawFinalQty,
        roundingAdjustment,
        effectiveRiskPct,
        strategyRiskMultiplier,
        volatilityScale,
        maxAllowedRiskUsd: riskBudgetUsd,
        reasonCodes: rejectReasonCodes,
        applicableConstraints,
        bindingConstraint: 'BLOCKED_BY_MINIMUM_QUANTITY',
        metadataValid: true,
      }
    );
  }

  const requiredMarginUsd = +(notionalUsd / effLev).toFixed(2);
  const marginUtilPct = availMargin > 0 ? +((requiredMarginUsd / availMargin) * 100).toFixed(1) : 0;
  const projectedRiskUsd = +(coinQty * safeSlDist).toFixed(2);
  const totalWorstCaseLossUsd = +(finalQty * riskPerContractUsd).toFixed(4);
  const maxAllowedRiskUsd = +riskBudgetUsd.toFixed(4);

  const limitingFactor: AutoRiskMarginContractsResult['limitingFactor'] =
    tightest.tag === 'DEFAULT' || tightest.tag === 'EXCHANGE'
      ? 'FIXED_OVERRIDE'
      : tightest.tag === 'RISK' && volatilityScale < 1.0
      ? 'VOLATILITY'
      : tightest.tag;
  const bindingConstraint =
    tightest.tag === 'DEFAULT' ? 'STRATEGY_DEFAULT' : tightest.reasonCode || tightest.tag;

  const wasSafetyClamped = finalQty < requestedDefaultLots;
  let clampReason: string | null = null;
  if (wasSafetyClamped) {
    if (tightest.tag === 'RISK') {
      clampReason = `${pair} default ${requestedDefaultLots} cts reduced to ${finalQty} cts (RISK: ${effectiveRiskPct.toFixed(2)}% budget $${riskBudgetUsd.toFixed(2)} / $${riskPerContractUsd.toFixed(4)} per ct at multiplier ${contractSize})`;
    } else if (tightest.tag === 'MARGIN') {
      const reqMargin = +(requestedDefaultLots * marginPerContractUsd).toFixed(2);
      clampReason = `${pair} default ${requestedDefaultLots} cts reduced to ${finalQty} cts (MARGIN: required $${reqMargin.toFixed(2)} exceeds ${isRawAvailableMarginBinding ? `available margin $${availMargin.toFixed(2)}` : `${marginCapPct}% cap $${maxMarginBudgetUsd.toFixed(2)}`} at ${effLev}x)`;
    } else if (tightest.tag === 'EXPOSURE') {
      const reqNotional = +(requestedDefaultLots * notionalPerContractUsd).toFixed(2);
      clampReason = `${pair} default ${requestedDefaultLots} cts reduced to ${finalQty} cts (EXPOSURE: required $${reqNotional.toFixed(2)} exceeds remaining exposure $${(remainingExposureBudgetUsd ?? 0).toFixed(2)})`;
    } else if (tightest.tag === 'LIQUIDITY') {
      clampReason = `${pair} default ${requestedDefaultLots} cts reduced to ${finalQty} cts (LIQUIDITY: exceeds liquidity cap ${liquidityContracts ?? 0} cts)`;
    } else if (tightest.tag === 'EXCHANGE') {
      clampReason = `${pair} default ${requestedDefaultLots} cts reduced to ${finalQty} cts (EXCHANGE: maxContracts=${maxContracts})`;
    } else if (Math.abs(roundingAdjustment) > 0) {
      clampReason = `${pair} default ${requestedDefaultLots} cts rounded down to ${finalQty} cts (STEP_SIZE=${stepSize})`;
    }
  }

  const sizingAudit: InstrumentSizingAuditRecord = {
    symbol: pair,
    canonicalSymbol: spec.canonicalSymbol || toAppCanonicalSymbol(pair),
    exchangeInstrumentId: spec.productId ?? null,
    strategyId,
    mode,
    defaultRequestedLots: requestedDefaultLots,
    contractMultiplier: contractSize,
    contractDenomination: spec.contractDenomination || `${contractSize} ${spec.baseAsset} / contract`,
    convertedExchangeQty: coinQty,
    riskPermittedQty: riskPermittedQuantity,
    marginPermittedQty: marginPermittedQuantity,
    exposurePermittedQty: exposurePermittedQuantity !== undefined ? exposurePermittedQuantity : null,
    exchangePermittedQty: exchangePermittedQuantity,
    rawFinalQty: +rawFinalQty.toFixed(8),
    finalQty,
    roundingAdjustment,
    stepSize,
    qtyPrecision,
    minContracts,
    maxContracts,
    minNotionalUsd,
    notionalUsd,
    requiredMarginUsd,
    leverage: effLev,
    availableMarginUsd: +availMargin.toFixed(2),
    availableEquityUsd: +availEquity.toFixed(2),
    projectedRiskUsd,
    maxAllowedRiskUsd,
    approved: true,
    limitingFactor,
    reductionReason: clampReason,
    rejectionCode: null,
    metadataSource,
    metadataVersion,
    metadataTimestampMs,
    marketDataTimestampMs,
    reasonCodes,
    applicableConstraints,
    bindingConstraint,
    inputQuantity: rawDefaultCandidate,
    inputUnit,
    originalConvertedQty: rawDefaultCandidate,
    metadataValid: true,
    missingMetadataFields: metaValidation.missingFields,
    riskCapBypassAttempted,
    timestamp: nowMs,
  };

  return {
    pair,
    effectiveContracts: finalQty,
    riskContracts: riskPermittedQuantity,
    marginContracts: marginPermittedQuantity,
    coinQty,
    contractSize,
    baseAsset: spec.baseAsset,
    notionalUsd,
    requiredMarginUsd,
    marginUtilPct,
    projectedRiskUsd,
    limitingFactor,
    minQtyViolatesRiskLimit,
    minQtyViolatesMarginLimit,
    minQtyViolatesExposureLimit,
    minQtyViolatesLiquidityLimit,
    totalWorstCaseLossUsd,
    maxAllowedRiskUsd,
    effectiveRiskPct,
    strategyRiskMultiplier,
    volatilityScale,
    exposureContracts: exposurePermittedQuantity,
    liquidityContracts,
    remainingExposureBudgetUsd:
      remainingExposureBudgetUsd !== undefined ? +remainingExposureBudgetUsd.toFixed(2) : undefined,
    rejectionReason: null,
    baseDefaultContracts: requestedDefaultLots,
    wasSafetyClamped,
    clampReason,
    approved: true,
    rejectionCode: null,
    exchangePermittedContracts: exchangePermittedQuantity,
    rawQuantityBeforeRounding: +rawFinalQty.toFixed(8),
    roundingAdjustment,
    stepSize,
    qtyPrecision,
    minNotionalUsd,
    sizingAudit,
  };
}

/**
 * Formats an authoritative sizing audit record for Sniper Audit Log / server logs.
 */
export function formatInstrumentSizingAuditEntry(audit: InstrumentSizingAuditRecord): {
  type: string;
  category: string;
  title: string;
  message: string;
  symbol: string;
  status: string;
  blockCode: string | null;
  reason: string | null;
  mode: 'PAPER' | 'LIVE';
  metadata: InstrumentSizingAuditRecord;
  timestamp: number;
} {
  const status = !audit.approved
    ? 'REJECTED'
    : audit.finalQty < audit.defaultRequestedLots
    ? 'CLAMPED'
    : 'APPROVED';
  const title = `[SIZING:${status}] ${audit.mode} ${audit.symbol}${audit.exchangeInstrumentId ? ` (#${audit.exchangeInstrumentId})` : ''} ${audit.defaultRequestedLots}→${audit.finalQty} cts`;
  const reasonCodesTag =
    Array.isArray(audit.reasonCodes) && audit.reasonCodes.length > 0
      ? ` · codes=[${audit.reasonCodes.join(',')}]`
      : '';
  const bypassTag = audit.riskCapBypassAttempted ? ' · riskCapBypassIgnored=true' : '';
  const baseMessage =
    audit.reductionReason ||
    `${audit.strategyId} · unit=${audit.inputUnit || 'CONTRACTS'} orig=${audit.inputQuantity ?? audit.defaultRequestedLots} · mult=${audit.contractMultiplier} ${audit.contractDenomination} · exQty=${audit.convertedExchangeQty} · limits[risk=${audit.riskPermittedQty}, margin=${audit.marginPermittedQty}, exp=${audit.exposurePermittedQty ?? '∞'}, ex=${audit.exchangePermittedQty}] · bind=${audit.bindingConstraint || audit.limitingFactor} · round=${audit.roundingAdjustment} · meta=${audit.metadataVersion}`;
  const message = `${baseMessage}${reasonCodesTag}${bypassTag}`;
  return {
    type: status === 'APPROVED' ? 'LOT_SIZE_SIZED' : status === 'CLAMPED' ? 'LOT_SIZE_CLAMPED' : 'LOT_SIZE_REJECTED',
    category: 'AUTO_PILOT',
    title,
    message,
    symbol: audit.symbol,
    status,
    blockCode: status === 'APPROVED' ? null : audit.rejectionCode || audit.bindingConstraint || audit.limitingFactor,
    reason: audit.reductionReason,
    mode: audit.mode,
    metadata: audit,
    timestamp: audit.timestamp,
  };
}

/**
 * Institutional Auto Risk-Margin sizing calculator shared by serverAutoEngine, server.ts,
 * and CapitalAllocationContext. Delegates directly to the single authoritative
 * `computeInstrumentAwareOrderSize` engine with mandatory risk-cap enforcement.
 */
export function computeAutoRiskMarginContracts(params: {
  pair: string;
  availableMarginUsd: number;
  availableEquityUsd?: number;
  markPrice: number;
  slDistanceUsd: number;
  atr14?: number;
  leverage: number;
  maxRiskPerTradePct?: number;
  maxMarginUtilPct?: number;
  strategyRiskMultiplier?: number;
  volatilityScale?: number;
  currentMarginUsedUsd?: number;
  existingExposureUsd?: number;
  maxPortfolioExposureUsd?: number;
  maxLiquidityContracts?: number;
  maxContracts?: number;
  defaultFixedContracts?: number;
  strategyMode?: string;
  mode?: 'PAPER' | 'LIVE';
  overrideSpec?: Partial<PairSpec>;
  requireVerifiedMetadata?: boolean;
  requireProductId?: boolean;
  marketDataTimestampMs?: number;
  maxMarketDataAgeMs?: number;
  maxMetadataAgeMs?: number;
  nowMs?: number;
  /** @deprecated Ignored for safety; risk-cap enforcement is always active. */
  enforceRiskCap?: boolean;
}): AutoRiskMarginContractsResult {
  const hasExplicitDefault =
    (typeof params.defaultFixedContracts === 'number' &&
      Number.isFinite(params.defaultFixedContracts) &&
      params.defaultFixedContracts > 0) ||
    (typeof params.strategyMode === 'string' && params.strategyMode.trim().length > 0);

  const specMax = getPairSpec(params.pair).maxContracts ?? 50000;
  const effectiveDefault = hasExplicitDefault
    ? params.defaultFixedContracts
    : typeof params.maxContracts === 'number' && Number.isFinite(params.maxContracts) && params.maxContracts > 0
    ? params.maxContracts
    : specMax > 0
    ? specMax
    : 50000;

  return computeInstrumentAwareOrderSize({
    pair: params.pair,
    strategyMode: params.strategyMode,
    mode: params.mode,
    defaultFixedContracts: effectiveDefault,
    maxContracts: params.maxContracts,
    availableMarginUsd: params.availableMarginUsd,
    availableEquityUsd: params.availableEquityUsd,
    markPrice: params.markPrice,
    slDistanceUsd: params.slDistanceUsd,
    atr14: params.atr14,
    leverage: params.leverage,
    maxRiskPerTradePct: params.maxRiskPerTradePct,
    maxMarginUtilPct: params.maxMarginUtilPct,
    strategyRiskMultiplier: params.strategyRiskMultiplier,
    volatilityScale: params.volatilityScale,
    currentMarginUsedUsd: params.currentMarginUsedUsd,
    existingExposureUsd: params.existingExposureUsd,
    maxPortfolioExposureUsd: params.maxPortfolioExposureUsd,
    maxLiquidityContracts: params.maxLiquidityContracts,
    overrideSpec: params.overrideSpec,
    requireVerifiedMetadata: params.requireVerifiedMetadata,
    requireProductId: params.requireProductId,
    marketDataTimestampMs: params.marketDataTimestampMs,
    maxMarketDataAgeMs: params.maxMarketDataAgeMs,
    maxMetadataAgeMs: params.maxMetadataAgeMs,
    nowMs: params.nowMs,
    enforceRiskCap: params.enforceRiskCap === false ? false : true,
  });
}

/**
 * Computes exact USD dollar value of 1 Delta contract at current markPrice.
 */
export function getContractNotionalUsd(symbol: string, markPrice: number): number {
  const spec = getPairSpec(symbol);
  if (!Number.isFinite(markPrice) || markPrice <= 0) return 0;
  return +(spec.contractSize * markPrice).toFixed(6);
}

/**
 * Computes exact USD Risk at Stop Loss for a given integer contract count.
 */
export function computeDollarRiskUsd(
  symbol: string,
  contracts: number,
  entryPrice: number,
  stopLossPrice: number
): number {
  const spec = getPairSpec(symbol);
  const absContracts = Math.max(0, Math.abs(contracts));
  const slDist = Math.abs(entryPrice - stopLossPrice);
  if (absContracts <= 0 || slDist <= 0) return 0;
  return +(absContracts * spec.contractSize * slDist).toFixed(4);
}

/**
 * Computes exact unrealized or projected PnL in USD for a given integer contract count.
 */
export function computePairPnlUsd(
  symbol: string,
  side: 'LONG' | 'SHORT',
  contracts: number,
  entryPrice: number,
  exitPrice: number
): number {
  const spec = getPairSpec(symbol);
  const absContracts = Math.max(0, Math.abs(contracts));
  if (absContracts <= 0 || entryPrice <= 0 || exitPrice <= 0) return 0;
  const priceDiff = side === 'LONG' ? exitPrice - entryPrice : entryPrice - exitPrice;
  return +(priceDiff * absContracts * spec.contractSize).toFixed(4);
}

/**
 * Rounds any price cleanly to the pair's official Delta Exchange India tickSize.
 */
export function roundPriceToPairTick(price: number, symbol?: string): number {
  const spec = getPairSpec(symbol);
  if (!Number.isFinite(price)) return 0;
  const tick = spec.tickSize > 0 ? spec.tickSize : 0.01;
  const rounded = Math.round(price / tick) * tick;
  return Number(rounded.toFixed(spec.decimals));
}

/**
 * Formats any price using the pair's official Delta Exchange India decimal precision.
 */
export function formatPairPrice(price: number, symbol?: string): string {
  const spec = getPairSpec(symbol);
  if (!Number.isFinite(price)) return '0';
  return price.toLocaleString('en-US', {
    minimumFractionDigits: spec.decimals,
    maximumFractionDigits: spec.decimals,
  });
}

/**
 * Resolves the active pair's current mark price safely from the markets map,
 * checking exact symbol, canonical symbol, and Delta exchange symbol.
 */
export function resolvePairMarkPrice(
  markets: Record<string, { markPrice?: number } | undefined>,
  symbol?: string
): number {
  const raw = String(symbol || 'BTCUSDT').trim().toUpperCase();
  const canonical = toAppCanonicalSymbol(raw);
  const deltaKey = toDeltaExchangeSymbol(raw);
  const direct =
    markets[raw]?.markPrice ??
    markets[canonical]?.markPrice ??
    markets[deltaKey]?.markPrice ??
    markets[raw.replace(/USD$/, 'USDT')]?.markPrice ??
    markets[raw.replace(/USDT$/, 'USD')]?.markPrice;
  if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) {
    return direct;
  }
  return 0;
}
