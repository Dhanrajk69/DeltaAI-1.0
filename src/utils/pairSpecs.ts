export interface PairSpec {
  pair: string;
  baseAsset: string;
  contractSize: number;
  tickSize: number;
  decimals: number;
}

/**
 * Canonical Delta Exchange India perpetual contract sizes and tick sizes.
 * Shared across Frontend (Cockpit, Profit Ladder, GlobalTradingContext) and Backend (server.ts, serverAutoEngine.ts).
 */
export const PAIR_SPECS: Record<string, PairSpec> = {
  BTCUSD: { pair: 'BTCUSD', baseAsset: 'BTC', contractSize: 0.001, tickSize: 0.5, decimals: 2 },
  PAXGUSD: { pair: 'PAXGUSD', baseAsset: 'PAXG', contractSize: 0.001, tickSize: 0.1, decimals: 2 },
  ETHUSD: { pair: 'ETHUSD', baseAsset: 'ETH', contractSize: 0.01, tickSize: 0.05, decimals: 2 },
  SOLUSD: { pair: 'SOLUSD', baseAsset: 'SOL', contractSize: 0.1, tickSize: 0.01, decimals: 2 },
  AVAXUSD: { pair: 'AVAXUSD', baseAsset: 'AVAX', contractSize: 1, tickSize: 0.001, decimals: 3 },
  XRPUSD: { pair: 'XRPUSD', baseAsset: 'XRP', contractSize: 1, tickSize: 0.0001, decimals: 4 },
  DOGEUSD: { pair: 'DOGEUSD', baseAsset: 'DOGE', contractSize: 10, tickSize: 0.00001, decimals: 5 },
};

export function normalizePairSpecKey(symbol?: string): string {
  const clean = String(symbol || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSD';
  if (clean.endsWith('USDT')) return clean.slice(0, -1);
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

export function getPairSpec(symbol?: string): PairSpec {
  const canonical = normalizePairSpecKey(symbol);
  if (PAIR_SPECS[canonical]) {
    return PAIR_SPECS[canonical];
  }
  if (canonical.startsWith('BTC')) return PAIR_SPECS.BTCUSD;
  if (canonical.startsWith('PAXG')) return PAIR_SPECS.PAXGUSD;
  if (canonical.startsWith('ETH')) return PAIR_SPECS.ETHUSD;
  if (canonical.startsWith('SOL')) return PAIR_SPECS.SOLUSD;
  if (canonical.startsWith('AVAX')) return PAIR_SPECS.AVAXUSD;
  if (canonical.startsWith('XRP')) return PAIR_SPECS.XRPUSD;
  if (canonical.startsWith('DOGE')) return PAIR_SPECS.DOGEUSD;
  return {
    pair: canonical,
    baseAsset: canonical.replace(/USD$/, '') || 'BTC',
    contractSize: 1,
    tickSize: 0.01,
    decimals: 2,
  };
}

export function getTickDecimals(tickSize: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) return 2;
  const str = tickSize.toString();
  if (str.includes('e-')) {
    const exp = parseInt(str.split('e-')[1], 10);
    return Number.isFinite(exp) ? Math.min(8, Math.max(0, exp)) : 2;
  }
  const dotIdx = str.indexOf('.');
  return dotIdx === -1 ? 0 : str.length - dotIdx - 1;
}

export function roundPriceToPairTick(price: number, symbol?: string): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  const spec = getPairSpec(symbol);
  const tick = spec.tickSize > 0 ? spec.tickSize : 0.01;
  const tickDecimals = getTickDecimals(tick);
  return Number((Math.round(price / tick) * tick).toFixed(tickDecimals));
}

export function formatPairPrice(price: number, symbol?: string): string {
  if (!Number.isFinite(price)) return '0.00';
  const spec = getPairSpec(symbol);
  const decimals = Math.max(2, spec.decimals, getTickDecimals(spec.tickSize));
  return price.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function computePairCoinQty(contracts: number, symbol?: string): number {
  const safeContracts = Math.max(1, Math.round(Number(contracts) || 1));
  const spec = getPairSpec(symbol);
  return +(safeContracts * spec.contractSize).toFixed(6);
}

export const SUPPORTED_PERP_PAIRS = [
  'BTCUSD',
  'PAXGUSD',
  'ETHUSD',
  'SOLUSD',
  'XRPUSD',
  'AVAXUSD',
  'DOGEUSD',
] as const;

export type SupportedPerpPair = (typeof SUPPORTED_PERP_PAIRS)[number];

export const DEFAULT_LOT_SIZE_BY_PAIR: Record<string, number> = {
  BTCUSD: 10,
  PAXGUSD: 10,
  ETHUSD: 10,
  SOLUSD: 10,
  XRPUSD: 10,
  AVAXUSD: 10,
  DOGEUSD: 10,
};

/**
 * Normalizes a persisted or user-entered fixed lot value strictly into an INTEGER contract count.
 * - Legacy fractional coin lots (0 < val < 1 when contractSize < 1, e.g. 0.05 BTC) convert cleanly to integer contracts (50 cts).
 * - Integer contract counts (>= 1, e.g. 10, 5, 25) are NEVER multiplied by 1000.
 */
export function normalizeContractsInput(rawVal: unknown, symbol?: string, fallback = 10): number {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) {
    return Math.max(1, Math.round(fallback));
  }
  const spec = getPairSpec(symbol);
  if (num < 1 && spec.contractSize > 0 && spec.contractSize < 1) {
    return Math.max(1, Math.min(10000, Math.round(num / spec.contractSize)));
  }
  return Math.max(1, Math.min(10000, Math.round(num)));
}

export function normalizeLotSizeByPair(
  raw?: unknown,
  fallbackContracts = 10
): Record<string, number> {
  const safeFallback = Math.max(1, Math.min(10000, Math.round(Number(fallbackContracts) || 10)));
  const out: Record<string, number> = {};
  for (const pair of SUPPORTED_PERP_PAIRS) {
    out[pair] = safeFallback;
  }
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const canonical = normalizePairSpecKey(k);
      if (Number.isFinite(Number(v)) && Number(v) > 0) {
        out[canonical] = normalizeContractsInput(v, canonical, safeFallback);
      }
    }
  }
  return out;
}

export interface AutoRiskMarginParams {
  pair: string;
  availableMarginUsd: number;
  availableEquityUsd?: number;
  markPrice: number;
  slDistanceUsd: number;
  leverage?: number;
  maxRiskPerTradePct?: number;
  maxMarginUtilPct?: number;
}

export interface AutoRiskMarginResult {
  pair: string;
  baseAsset: string;
  contractSize: number;
  riskContracts: number;
  marginContracts: number;
  effectiveContracts: number;
  coinQty: number;
  notionalUsd: number;
  requiredMarginUsd: number;
  marginUtilPct: number;
  projectedRiskUsd: number;
  limitingFactor: 'RISK' | 'MARGIN' | 'MIN_ONE';
}

/**
 * Risk- & Margin-Governed Dynamic Lot Sizing formula (Default 'risk_margin' mode):
 * - riskContracts   = Math.floor((availableEquity * (maxRiskPct / 100)) / (slDistanceUsd * contractSize))
 * - marginContracts = Math.floor((availableMargin * 0.50 * leverage) / (markPrice * contractSize))
 * - effectiveContracts = Math.max(1, Math.min(riskContracts, marginContracts))
 */
export function computeAutoRiskMarginContracts(
  params: AutoRiskMarginParams
): AutoRiskMarginResult {
  const canonicalPair = normalizePairSpecKey(params.pair);
  const spec = getPairSpec(canonicalPair);
  const contractSize = spec.contractSize > 0 ? spec.contractSize : 0.001;
  const safeMark = Number(params.markPrice) > 0 ? Number(params.markPrice) : 0;
  const safeSlDist =
    Number(params.slDistanceUsd) > 0
      ? Number(params.slDistanceUsd)
      : safeMark > 0
      ? safeMark * 0.005
      : 1;
  const safeLeverage = Math.max(1, Math.min(100, Number(params.leverage) || 10));
  const safeMaxRiskPct = Math.max(0.1, Math.min(10, Number(params.maxRiskPerTradePct) || 1.0));
  const safeMarginCapPct = Math.max(5, Math.min(50, Number(params.maxMarginUtilPct) || 50));
  const availMargin = Math.max(0, Number(params.availableMarginUsd) || 0);
  const availEquity = Math.max(availMargin, Number(params.availableEquityUsd ?? availMargin) || 0);

  const riskBudgetUsd = availEquity * (safeMaxRiskPct / 100);
  const riskPerContractUsd = safeSlDist * contractSize;
  const riskContracts =
    riskPerContractUsd > 0 && riskBudgetUsd > 0
      ? Math.floor(riskBudgetUsd / riskPerContractUsd)
      : 0;

  const marginPerContractUsd = safeMark > 0 ? (safeMark * contractSize) / safeLeverage : 0;
  const marginContracts =
    safeMark > 0 && contractSize > 0 && availMargin > 0
      ? Math.floor((availMargin * (safeMarginCapPct / 100) * safeLeverage) / (safeMark * contractSize))
      : 0;

  const minRaw = Math.min(riskContracts, marginContracts);
  const effectiveContracts = Math.max(1, Number.isFinite(minRaw) ? minRaw : 1);
  const limitingFactor: 'RISK' | 'MARGIN' | 'MIN_ONE' =
    minRaw < 1 ? 'MIN_ONE' : riskContracts <= marginContracts ? 'RISK' : 'MARGIN';

  const coinQty = +(effectiveContracts * contractSize).toFixed(6);
  const notionalUsd = +(coinQty * safeMark).toFixed(2);
  const requiredMarginUsd = +(effectiveContracts * marginPerContractUsd).toFixed(2);
  const marginUtilPct = availMargin > 0 ? +((requiredMarginUsd / availMargin) * 100).toFixed(1) : 0;
  const projectedRiskUsd = +(coinQty * safeSlDist).toFixed(2);

  return {
    pair: canonicalPair,
    baseAsset: spec.baseAsset,
    contractSize,
    riskContracts: Math.max(0, riskContracts),
    marginContracts: Math.max(0, marginContracts),
    effectiveContracts,
    coinQty,
    notionalUsd,
    requiredMarginUsd,
    marginUtilPct,
    projectedRiskUsd,
    limitingFactor,
  };
}

