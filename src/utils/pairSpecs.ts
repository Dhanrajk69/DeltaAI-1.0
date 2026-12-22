export interface PairSpec {
  pair: string; // Canonical Delta Exchange India pair key (alias of symbol, e.g. BTCUSD, PAXGUSD, NVDAXUSD)
  symbol: string; // Delta Exchange India symbol (e.g. BTCUSD, PAXGUSD, NVDAXUSD, MSTRBUSD)
  canonicalSymbol: string; // App canonical symbol (e.g. BTCUSDT, PAXGUSDT, NVDAXUSD, MSTRBUSD)
  baseAsset: string;
  contractSize: number; // Underlying asset units per 1 Delta contract (contract_value)
  tickSize: number; // Exchange price increment
  decimals: number; // Price display precision
  minContracts: number;
  maxLeverage: number;
  category?: PerpetualCategory;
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

export const PAIR_SPECS: Record<string, PairSpec> = {
  // Core Top Crypto Perpetuals
  BTCUSD: {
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
  ETHUSD: {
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
  SOLUSD: {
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
  XRPUSD: {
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
  BNBUSD: {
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
  DOGEUSD: {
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
  ADAUSD: {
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
  AVAXUSD: {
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
  SUIUSD: {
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
  LINKUSD: {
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
  TONUSD: {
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
  LTCUSD: {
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

  // Commodities / Gold Perpetuals
  PAXGUSD: {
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

  // US Stocks (RWA) Perpetuals on Delta Exchange India
  NVDAXUSD: {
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
  TSLAXUSD: {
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
  AAPLXUSD: {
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
  AMZNXUSD: {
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
  GOOGLXUSD: {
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
  METAXUSD: {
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
  COINXUSD: {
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
  MSTRBUSD: {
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
  symbol: string;
  canonicalSymbol?: string;
  underlyingAsset?: string;
  contractValue?: number;
  tickSize?: number | string;
  maxLeverage?: number;
  description?: string;
}

/**
 * Hydrates PAIR_SPECS dynamically from live Delta Exchange India `/v2/products` responses
 * so every active perpetual gets accurate contract_value, tick_size, decimals, and category.
 */
export function registerDynamicPairSpecs(products: DynamicPairSpecInput[]): void {
  if (!Array.isArray(products)) return;
  for (const item of products) {
    if (!item?.symbol) continue;
    const deltaKey = toDeltaExchangeSymbol(item.symbol);
    if (!deltaKey || deltaKey.startsWith('C-') || deltaKey.startsWith('P-')) continue;
    const existing = PAIR_SPECS[deltaKey];
    const parsedTick = Number(item.tickSize);
    const tickSize =
      Number.isFinite(parsedTick) && parsedTick > 0
        ? parsedTick
        : existing?.tickSize ?? 0.01;
    const parsedContractSize = Number(item.contractValue);
    const contractSize =
      Number.isFinite(parsedContractSize) && parsedContractSize > 0
        ? parsedContractSize
        : existing?.contractSize ?? 1;
    const canonicalSymbol = item.canonicalSymbol
      ? toAppCanonicalSymbol(item.canonicalSymbol)
      : toAppCanonicalSymbol(deltaKey);
    const baseAsset =
      String(item.underlyingAsset || existing?.baseAsset || deltaKey.replace(/(USDT|USD)$/i, '')).toUpperCase();
    const maxLeverage =
      Number.isFinite(Number(item.maxLeverage)) && Number(item.maxLeverage) > 0
        ? Number(item.maxLeverage)
        : existing?.maxLeverage ?? (isUsStockRwaSymbol(deltaKey, item.description) ? 20 : 50);

    PAIR_SPECS[deltaKey] = {
      pair: deltaKey,
      symbol: deltaKey,
      canonicalSymbol,
      baseAsset,
      contractSize,
      tickSize,
      decimals: getTickDecimals(tickSize),
      minContracts: existing?.minContracts ?? 1,
      maxLeverage,
      category: classifyPerpetualCategory(deltaKey, item.description),
    };

    if (!SUPPORTED_PERP_PAIRS.includes(deltaKey)) {
      SUPPORTED_PERP_PAIRS.push(deltaKey);
    }
    if (DEFAULT_LOT_SIZE_BY_PAIR[deltaKey] === undefined) {
      DEFAULT_LOT_SIZE_BY_PAIR[deltaKey] = 10;
    }
  }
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
    const optContractSize =
      underlying === 'BTC'
        ? 0.001
        : underlying === 'ETH'
        ? 0.01
        : underlyingSpec?.contractSize ?? 1;
    return {
      pair: rawUpper,
      symbol: rawUpper,
      canonicalSymbol: rawUpper,
      baseAsset: underlying,
      contractSize: optContractSize,
      tickSize: underlyingSpec?.tickSize ?? 0.1,
      decimals: underlyingSpec?.decimals ?? 2,
      minContracts: 1,
      maxLeverage: 1,
      category: 'CRYPTO',
    };
  }

  const key = normalizePairSpecKey(symbol);
  if (PAIR_SPECS[key]) return PAIR_SPECS[key];

  const base = key.replace(/(USDT|USD)$/i, '') || 'BTC';
  return {
    pair: key,
    symbol: key,
    canonicalSymbol: toAppCanonicalSymbol(key),
    baseAsset: base,
    contractSize: 1,
    tickSize: 0.01,
    decimals: 2,
    minContracts: 1,
    maxLeverage: isUsStockRwaSymbol(key) ? 20 : 50,
    category: classifyPerpetualCategory(key),
  };
}

/**
 * Converts integer Delta contracts to underlying coin/asset quantity using the pair's contractSize.
 */
export function computePairCoinQty(contracts: number, symbol?: string): number {
  const spec = getPairSpec(symbol);
  const absCts = Number.isFinite(contracts) ? Math.max(0, Math.abs(contracts)) : 0;
  return +(absCts * spec.contractSize).toFixed(6);
}

/**
 * Normalizes user/config input (which might be fractional coin quantity or integer contracts)
 * into a safe positive integer contract count for the given pair.
 */
export function normalizeContractsInput(
  rawValue: unknown,
  symbol?: string,
  fallbackContracts = 10
): number {
  const spec = getPairSpec(symbol);
  const num = Number(rawValue);
  if (!Number.isFinite(num) || num <= 0) {
    return Math.max(spec.minContracts, Math.round(fallbackContracts));
  }
  // If user passed fractional coin quantity smaller than 1 when contractSize < 1 (e.g. 0.01 BTC -> 10 cts)
  if (num < 1 && spec.contractSize > 0 && spec.contractSize < 1) {
    const converted = Math.round(num / spec.contractSize);
    return Math.max(spec.minContracts, converted);
  }
  return Math.max(spec.minContracts, Math.round(num));
}

/**
 * Normalizes a persisted per-pair lotSizeByPair dictionary into canonical PAIR_SPECS keys.
 */
export function normalizeLotSizeByPair(
  rawMap?: unknown,
  fallbackContracts = 10
): Record<string, number> {
  const safeFallback = Math.max(1, Math.round(Number(fallbackContracts) || 10));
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
  limitingFactor: 'RISK' | 'MARGIN' | 'MIN_ONE' | 'FIXED_OVERRIDE';
  /** True when even spec.minContracts (1) exceeds the configured equity risk budget */
  minQtyViolatesRiskLimit?: boolean;
  /** True when even spec.minContracts (1) exceeds available/capped margin */
  minQtyViolatesMarginLimit?: boolean;
  /** Worst-case loss in USD at Stop Loss including round-trip fees & GST */
  totalWorstCaseLossUsd?: number;
  /** Configured maximum acceptable risk budget in USD */
  maxAllowedRiskUsd?: number;
  /** Non-null reason when trade must be rejected due to min-qty risk or margin breach */
  rejectionReason?: string | null;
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
 * Institutional Auto Risk-Margin sizing calculator shared by serverAutoEngine, server.ts,
 * and CapitalAllocationContext. Bounds contracts by BOTH hard <= 1.0% Max Equity Risk
 * (inversely scaled against widened SL distance) AND <= maxMarginUtilPct (50%).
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
}): AutoRiskMarginContractsResult {
  const pair = normalizePairSpecKey(params.pair);
  const spec = getPairSpec(pair);
  const safeMark = Number.isFinite(params.markPrice) && params.markPrice > 0 ? params.markPrice : 1;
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
  const effLev = Number.isFinite(params.leverage) && params.leverage > 0 ? params.leverage : 10;
  const availMargin = Number.isFinite(params.availableMarginUsd) && params.availableMarginUsd > 0 ? params.availableMarginUsd : 0;
  const rawEquity = Number(params.availableEquityUsd ?? 0);
  const availEquity: number =
    Number.isFinite(rawEquity) && rawEquity > 0 ? rawEquity : availMargin;
  // Default 0.50% wallet equity 1R risk (hard ceiling 1.0%): wider SL scales contracts down inversely
  const riskPct =
    Number.isFinite(params.maxRiskPerTradePct) && (params.maxRiskPerTradePct ?? 0) > 0
      ? Math.min(MAX_EQUITY_RISK_PER_TRADE_PCT, Number(params.maxRiskPerTradePct))
      : DEFAULT_RISK_PER_TRADE_PCT;
  const marginCapPct =
    Number.isFinite(params.maxMarginUtilPct) && (params.maxMarginUtilPct ?? 0) > 0
      ? Math.min(90, Number(params.maxMarginUtilPct))
      : 50;

  const riskBudgetUsd = availEquity * (riskPct / 100);
  const maxMarginBudgetUsd = availMargin * (marginCapPct / 100);

  const feePerUnit = computeRoundTripFeePerUnit(safeMark, { isMakerEntry: true, isTakerStopExit: true });
  const riskPerContractUsd = Math.max(1e-8, (safeSlDist + feePerUnit) * spec.contractSize);
  const marginPerContractUsd = Math.max(1e-8, (safeMark * spec.contractSize) / effLev);

  const riskContracts = riskBudgetUsd > 0 ? Math.floor(riskBudgetUsd / riskPerContractUsd) : 0;
  const marginContracts = maxMarginBudgetUsd > 0 ? Math.floor(maxMarginBudgetUsd / marginPerContractUsd) : 0;

  const minBound = Math.min(riskContracts, marginContracts);
  const minQtyViolatesRiskLimit = riskContracts < spec.minContracts;
  const minQtyViolatesMarginLimit = marginContracts < spec.minContracts;
  const effectiveContracts = Math.max(spec.minContracts, minBound);
  const limitingFactor: 'RISK' | 'MARGIN' | 'MIN_ONE' =
    minBound < spec.minContracts
      ? 'MIN_ONE'
      : riskContracts <= marginContracts
      ? 'RISK'
      : 'MARGIN';

  const coinQty = computePairCoinQty(effectiveContracts, pair);
  const notionalUsd = +(coinQty * safeMark).toFixed(2);
  const requiredMarginUsd = +(notionalUsd / effLev).toFixed(2);
  const marginUtilPct = availMargin > 0 ? +((requiredMarginUsd / availMargin) * 100).toFixed(1) : 0;
  const projectedRiskUsd = +(coinQty * safeSlDist).toFixed(2);
  const totalWorstCaseLossUsd = +(effectiveContracts * riskPerContractUsd).toFixed(4);
  const maxAllowedRiskUsd = +riskBudgetUsd.toFixed(4);
  const rejectionReason = minQtyViolatesRiskLimit
    ? `Minimum quantity (${spec.minContracts} ${pair} contract) worst-case loss $${totalWorstCaseLossUsd.toFixed(2)} exceeds max risk limit $${maxAllowedRiskUsd.toFixed(2)} (${riskPct.toFixed(2)}% of $${availEquity.toFixed(2)} equity).`
    : minQtyViolatesMarginLimit
    ? `Minimum quantity (${spec.minContracts} ${pair} contract) margin $${requiredMarginUsd.toFixed(2)} exceeds margin cap $${maxMarginBudgetUsd.toFixed(2)}.`
    : null;

  return {
    pair,
    effectiveContracts,
    riskContracts: Math.max(0, riskContracts),
    marginContracts: Math.max(0, marginContracts),
    coinQty,
    contractSize: spec.contractSize,
    baseAsset: spec.baseAsset,
    notionalUsd,
    requiredMarginUsd,
    marginUtilPct,
    projectedRiskUsd,
    limitingFactor,
    minQtyViolatesRiskLimit,
    minQtyViolatesMarginLimit,
    totalWorstCaseLossUsd,
    maxAllowedRiskUsd,
    rejectionReason,
  };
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
