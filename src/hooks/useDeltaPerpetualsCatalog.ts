import { useEffect, useState } from 'react';
import {
  PAIR_SPECS,
  PerpetualCategory,
  classifyPerpetualCategory,
  formatPairDisplayLabel,
  registerDynamicPairSpecs,
  toAppCanonicalSymbol,
  toDeltaExchangeSymbol,
} from '../utils/pairSpecs';

export interface DeltaPerpetualProduct {
  id: number;
  symbol: string; // Delta Exchange India symbol (e.g. BTCUSD, PAXGUSD, NVDAXUSD, MSTRBUSD)
  canonicalSymbol: string; // App canonical symbol (e.g. BTCUSDT, PAXGUSDT, NVDAXUSD, MSTRBUSD)
  displayLabel: string; // e.g. BTC/USDT, PAXG/USDT, NVDAX/USD, MSTRB/USD
  underlyingAsset: string;
  description: string;
  contractType: string;
  contractValue: number;
  tickSize: number;
  maxLeverage: number;
  category: PerpetualCategory;
  markPrice?: number;
  change24h?: number;
  volume24hUsd?: number;
  fundingRate?: number;
}

const CURATED_FALLBACK_PERPETUALS: Array<{
  symbol: string;
  description: string;
  category: PerpetualCategory;
}> = [
  // Top Crypto
  { symbol: 'BTCUSD', description: 'Bitcoin Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'ETHUSD', description: 'Ethereum Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'SOLUSD', description: 'Solana Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'XRPUSD', description: 'Ripple Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'BNBUSD', description: 'BNB Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'DOGEUSD', description: 'Dogecoin Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'ADAUSD', description: 'Cardano Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'AVAXUSD', description: 'Avalanche Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'SUIUSD', description: 'Sui Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'LINKUSD', description: 'Chainlink Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'TONUSD', description: 'Toncoin Perpetual', category: 'TOP_CRYPTO' },
  { symbol: 'LTCUSD', description: 'Litecoin Perpetual', category: 'TOP_CRYPTO' },
  // Commodities / PAXG
  { symbol: 'PAXGUSD', description: 'PAX Gold Perpetual', category: 'COMMODITIES' },
  // US Stocks (RWA)
  { symbol: 'NVDAXUSD', description: 'NVIDIA Tokenized Stock Perpetual (RWA)', category: 'US_STOCKS_RWA' },
  { symbol: 'TSLAXUSD', description: 'Tesla Tokenized Stock Perpetual (RWA)', category: 'US_STOCKS_RWA' },
  { symbol: 'AAPLXUSD', description: 'Apple Tokenized Stock Perpetual (RWA)', category: 'US_STOCKS_RWA' },
  { symbol: 'AMZNXUSD', description: 'Amazon Tokenized Stock Perpetual (RWA)', category: 'US_STOCKS_RWA' },
  { symbol: 'GOOGLXUSD', description: 'Alphabet Tokenized Stock Perpetual (RWA)', category: 'US_STOCKS_RWA' },
  { symbol: 'METAXUSD', description: 'Meta Platforms Tokenized Stock Perpetual (RWA)', category: 'US_STOCKS_RWA' },
  { symbol: 'COINXUSD', description: 'Coinbase Tokenized Stock Perpetual (RWA)', category: 'US_STOCKS_RWA' },
  { symbol: 'MSTRBUSD', description: 'MicroStrategy Tokenized Stock Perpetual (RWA)', category: 'US_STOCKS_RWA' },
];

const PRIORITY_RANK = new Map<string, number>(
  CURATED_FALLBACK_PERPETUALS.map((item, idx) => [item.symbol, idx])
);

function buildDefaultPerpetualsList(): DeltaPerpetualProduct[] {
  return CURATED_FALLBACK_PERPETUALS.map((item, idx) => {
    const spec = PAIR_SPECS[item.symbol];
    const canonicalSymbol = toAppCanonicalSymbol(item.symbol);
    return {
      id: -(idx + 1),
      symbol: item.symbol,
      canonicalSymbol,
      displayLabel: formatPairDisplayLabel(canonicalSymbol),
      underlyingAsset: spec?.baseAsset || item.symbol.replace(/USD$/, ''),
      description: item.description,
      contractType: 'perpetual_futures',
      contractValue: spec?.contractSize ?? 1,
      tickSize: spec?.tickSize ?? 0.01,
      maxLeverage: spec?.maxLeverage ?? (item.category === 'US_STOCKS_RWA' ? 20 : 50),
      category: item.category,
    };
  });
}

let cachedCatalog: DeltaPerpetualProduct[] = buildDefaultPerpetualsList();
let lastFetchedAt = 0;
let inFlightPromise: Promise<DeltaPerpetualProduct[]> | null = null;
const listeners = new Set<(items: DeltaPerpetualProduct[]) => void>();

function notifyListeners(items: DeltaPerpetualProduct[]) {
  listeners.forEach((cb) => {
    try {
      cb(items);
    } catch {}
  });
}

function mergePerpetualsCatalog(rawProducts: any[]): DeltaPerpetualProduct[] {
  const byDeltaSym = new Map<string, DeltaPerpetualProduct>();

  // Start with curated defaults so core pairs & US Stocks RWA are always present even during upstream hiccups
  for (const fallback of buildDefaultPerpetualsList()) {
    byDeltaSym.set(fallback.symbol, fallback);
  }

  for (const raw of rawProducts) {
    if (!raw || !raw.symbol) continue;
    const rawSym = String(raw.symbol).trim().toUpperCase();
    if (!rawSym || rawSym.startsWith('C-') || rawSym.startsWith('P-')) continue;
    const cType = String(raw.contractType || raw.contract_type || 'perpetual_futures').toLowerCase();
    if (cType && cType !== 'perpetual_futures') continue;

    const deltaSym = toDeltaExchangeSymbol(rawSym);
    const canonicalSymbol = raw.canonicalSymbol
      ? toAppCanonicalSymbol(raw.canonicalSymbol)
      : toAppCanonicalSymbol(deltaSym);
    const existing = byDeltaSym.get(deltaSym);
    const description = String(raw.description || existing?.description || `${deltaSym} Perpetual`);
    const category =
      (raw.category as PerpetualCategory) ||
      existing?.category ||
      classifyPerpetualCategory(deltaSym, description);
    const tickSize = Number(raw.tickSize ?? raw.tick_size ?? existing?.tickSize ?? 0.01);
    const contractValue = Number(raw.contractValue ?? raw.contract_value ?? existing?.contractValue ?? 1);
    const maxLeverage = Number(raw.maxLeverage ?? raw.max_leverage ?? existing?.maxLeverage ?? 50);

    byDeltaSym.set(deltaSym, {
      id: Number(raw.id || raw.productId || existing?.id || 0),
      symbol: deltaSym,
      canonicalSymbol,
      displayLabel: formatPairDisplayLabel(canonicalSymbol),
      underlyingAsset: String(
        raw.underlyingAsset || raw.underlying_asset?.symbol || existing?.underlyingAsset || deltaSym.replace(/USD$/, '')
      ).toUpperCase(),
      description,
      contractType: 'perpetual_futures',
      contractValue: Number.isFinite(contractValue) && contractValue > 0 ? contractValue : 1,
      tickSize: Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01,
      maxLeverage: Number.isFinite(maxLeverage) && maxLeverage > 0 ? maxLeverage : 50,
      category,
      markPrice: Number(raw.markPrice ?? raw.mark_price ?? 0) > 0 ? Number(raw.markPrice ?? raw.mark_price) : existing?.markPrice,
      change24h: raw.change24h !== undefined && Number.isFinite(Number(raw.change24h)) ? Number(raw.change24h) : existing?.change24h,
      volume24hUsd: Number(raw.volume24hUsd ?? raw.turnover_usd ?? 0) > 0 ? Number(raw.volume24hUsd ?? raw.turnover_usd) : existing?.volume24hUsd,
      fundingRate: raw.fundingRate !== undefined && Number.isFinite(Number(raw.fundingRate)) ? Number(raw.fundingRate) : existing?.fundingRate,
    });
  }

  const merged = Array.from(byDeltaSym.values());
  registerDynamicPairSpecs(
    merged.map((p) => ({
      symbol: p.symbol,
      canonicalSymbol: p.canonicalSymbol,
      underlyingAsset: p.underlyingAsset,
      contractValue: p.contractValue,
      tickSize: p.tickSize,
      maxLeverage: p.maxLeverage,
      description: p.description,
    }))
  );

  // Sort: prioritized curated pairs first, then highest 24h volume, then alphabetical
  merged.sort((a, b) => {
    const rankA = PRIORITY_RANK.has(a.symbol) ? PRIORITY_RANK.get(a.symbol)! : 999;
    const rankB = PRIORITY_RANK.has(b.symbol) ? PRIORITY_RANK.get(b.symbol)! : 999;
    if (rankA !== rankB) return rankA - rankB;
    const volA = a.volume24hUsd || 0;
    const volB = b.volume24hUsd || 0;
    if (volA !== volB) return volB - volA;
    return a.symbol.localeCompare(b.symbol);
  });

  return merged;
}

export async function refreshDeltaPerpetualsCatalog(force = false): Promise<DeltaPerpetualProduct[]> {
  const now = Date.now();
  if (!force && lastFetchedAt > 0 && now - lastFetchedAt < 45_000) {
    return cachedCatalog;
  }
  if (inFlightPromise) return inFlightPromise;

  inFlightPromise = (async () => {
    try {
      const res = await fetch('/api/delta/products?contract_type=perpetual_futures', {
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) return cachedCatalog;
      const json = await res.json();
      if (json?.status === 'success' && Array.isArray(json.products) && json.products.length > 0) {
        cachedCatalog = mergePerpetualsCatalog(json.products);
        lastFetchedAt = Date.now();
        notifyListeners(cachedCatalog);
      }
    } catch {
      // Retain cached/fallback perpetuals silently
    } finally {
      inFlightPromise = null;
    }
    return cachedCatalog;
  })();

  return inFlightPromise;
}

export function getCachedDeltaPerpetualsCatalog(): DeltaPerpetualProduct[] {
  return cachedCatalog;
}

export function useDeltaPerpetualsCatalog(): {
  products: DeltaPerpetualProduct[];
  isLoading: boolean;
  refresh: () => Promise<DeltaPerpetualProduct[]>;
} {
  const [products, setProducts] = useState<DeltaPerpetualProduct[]>(cachedCatalog);
  const [isLoading, setIsLoading] = useState<boolean>(lastFetchedAt === 0);

  useEffect(() => {
    let mounted = true;
    const handleUpdate = (items: DeltaPerpetualProduct[]) => {
      if (mounted) {
        setProducts(items);
        setIsLoading(false);
      }
    };
    listeners.add(handleUpdate);

    refreshDeltaPerpetualsCatalog(false).finally(() => {
      if (mounted) setIsLoading(false);
    });

    const interval = setInterval(() => {
      void refreshDeltaPerpetualsCatalog(true);
    }, 60_000);

    return () => {
      mounted = false;
      listeners.delete(handleUpdate);
      clearInterval(interval);
    };
  }, []);

  return {
    products,
    isLoading,
    refresh: () => refreshDeltaPerpetualsCatalog(true),
  };
}
