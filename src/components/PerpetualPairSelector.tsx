import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X, Pin, Flame, Coins, Landmark, Layers } from 'lucide-react';
import { MarketTicker, Position } from '../types';
import { PortalPopover } from './PortalPopover';
import {
  DeltaPerpetualProduct,
  useDeltaPerpetualsCatalog,
} from '../hooks/useDeltaPerpetualsCatalog';
import {
  PerpetualCategory,
  formatPairDisplayLabel,
  formatPairPrice,
  getPairSpec,
  resolvePerpSymbolFromPosition,
  toAppCanonicalSymbol,
  toDeltaExchangeSymbol,
} from '../utils/pairSpecs';

type CategoryFilter = 'ALL' | 'TOP_CRYPTO' | 'COMMODITIES' | 'US_STOCKS_RWA';

interface OpenPositionSummary {
  canonicalSymbol: string;
  deltaSymbol: string;
  displayLabel: string;
  side: 'LONG' | 'SHORT';
  pnlUsd: number;
  contracts: number;
  markPrice: number;
  count: number;
}

export interface PerpetualPairSelectorProps {
  selectedSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  markets?: Record<string, MarketTicker>;
  positions?: Position[];
  autoPilotByPair?: Record<string, boolean>;
  variant?: 'header' | 'chart' | 'command';
  isArmed?: boolean;
  align?: 'left' | 'right' | 'center';
}

const CATEGORY_TABS: Array<{
  id: CategoryFilter;
  label: string;
  shortLabel: string;
}> = [
  { id: 'ALL', label: 'All', shortLabel: 'All' },
  { id: 'TOP_CRYPTO', label: 'Top Crypto', shortLabel: 'Top Crypto' },
  { id: 'COMMODITIES', label: 'Commodities', shortLabel: 'Commodities' },
  { id: 'US_STOCKS_RWA', label: 'US Stocks RWA', shortLabel: 'US Stocks RWA' },
];

export const PerpetualPairSelector: React.FC<PerpetualPairSelectorProps> = ({
  selectedSymbol,
  onSelectSymbol,
  markets,
  positions = [],
  autoPilotByPair,
  variant = 'header',
  isArmed = false,
  align = 'left',
}) => {
  const { products, isLoading } = useDeltaPerpetualsCatalog();
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<CategoryFilter>('ALL');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedCanonical = toAppCanonicalSymbol(selectedSymbol);
  const selectedDelta = toDeltaExchangeSymbol(selectedSymbol);
  const selectedLabel = formatPairDisplayLabel(selectedCanonical);

  useEffect(() => {
    if (!isOpen) {
      setSearchQuery('');
      return;
    }
    const timer = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 30);
    return () => clearTimeout(timer);
  }, [isOpen]);

  // Build pinned open positions map (keyed by canonical perpetual symbol)
  const openPositionsByCanonical = useMemo(() => {
    const map = new Map<string, OpenPositionSummary>();
    for (const pos of positions) {
      if (!pos) continue;
      const sizeVal = Math.abs(Number(pos.size ?? 0));
      const ctsVal = Math.abs(Number(pos.contracts ?? 0));
      if (sizeVal <= 0 && ctsVal <= 0) continue;

      const canonical = resolvePerpSymbolFromPosition(pos);
      const deltaSym = toDeltaExchangeSymbol(canonical);
      const pnlUsd = Number(pos.unrealisedPnl ?? pos.unrealized_pnl ?? 0);
      const liveMark =
        markets?.[canonical]?.markPrice ||
        markets?.[deltaSym]?.markPrice ||
        Number(pos.markPrice || pos.entryPrice || 0);
      const existing = map.get(canonical);
      if (existing) {
        existing.pnlUsd += pnlUsd;
        existing.contracts += ctsVal || sizeVal;
        existing.count += 1;
        if (liveMark > 0) existing.markPrice = liveMark;
      } else {
        map.set(canonical, {
          canonicalSymbol: canonical,
          deltaSymbol: deltaSym,
          displayLabel: formatPairDisplayLabel(canonical),
          side: pos.side === 'SHORT' ? 'SHORT' : 'LONG',
          pnlUsd,
          contracts: ctsVal || sizeVal,
          markPrice: liveMark,
          count: 1,
        });
      }
    }
    return map;
  }, [positions, markets]);

  const pinnedOpenPositions = useMemo(
    () => Array.from(openPositionsByCanonical.values()),
    [openPositionsByCanonical]
  );

  // Merge live products + any open position symbol that might not yet be in the catalog
  const allProducts = useMemo(() => {
    const byCanonical = new Map<string, DeltaPerpetualProduct>();
    for (const p of products) {
      byCanonical.set(p.canonicalSymbol, p);
    }
    for (const open of pinnedOpenPositions) {
      if (!byCanonical.has(open.canonicalSymbol)) {
        const spec = getPairSpec(open.deltaSymbol);
        byCanonical.set(open.canonicalSymbol, {
          id: 0,
          symbol: open.deltaSymbol,
          canonicalSymbol: open.canonicalSymbol,
          displayLabel: open.displayLabel,
          underlyingAsset: spec.baseAsset,
          description: `${open.deltaSymbol} Perpetual`,
          contractType: 'perpetual_futures',
          contractValue: spec.contractSize,
          tickSize: spec.tickSize,
          maxLeverage: spec.maxLeverage,
          category: spec.category || 'CRYPTO',
          markPrice: open.markPrice,
        });
      }
    }
    return Array.from(byCanonical.values());
  }, [products, pinnedOpenPositions]);

  // Category counts for tab pills
  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = {
      ALL: allProducts.length,
      TOP_CRYPTO: 0,
      COMMODITIES: 0,
      US_STOCKS_RWA: 0,
    };
    for (const p of allProducts) {
      if (p.category === 'TOP_CRYPTO') counts.TOP_CRYPTO += 1;
      else if (p.category === 'COMMODITIES') counts.COMMODITIES += 1;
      else if (p.category === 'US_STOCKS_RWA') counts.US_STOCKS_RWA += 1;
    }
    return counts;
  }, [allProducts]);

  // Filtered & sorted list (open positions always float to top!)
  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allProducts.filter((p) => {
      if (activeCategory !== 'ALL' && p.category !== activeCategory) {
        return false;
      }
      if (!q) return true;
      return (
        p.symbol.toLowerCase().includes(q) ||
        p.canonicalSymbol.toLowerCase().includes(q) ||
        p.displayLabel.toLowerCase().includes(q) ||
        p.underlyingAsset.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
      );
    });

    // Pin open-position pairs to the very top of the filtered list as well
    return [...list].sort((a, b) => {
      const aOpen = openPositionsByCanonical.has(a.canonicalSymbol) ? 1 : 0;
      const bOpen = openPositionsByCanonical.has(b.canonicalSymbol) ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      return 0;
    });
  }, [allProducts, activeCategory, searchQuery, openPositionsByCanonical]);

  const isSelectedAutoArmed =
    isArmed ||
    Boolean(
      autoPilotByPair?.[selectedCanonical] ||
        autoPilotByPair?.[selectedDelta] ||
        autoPilotByPair?.[selectedSymbol]
    );

  const selectedHasOpenPos = openPositionsByCanonical.has(selectedCanonical);

  const handlePick = (canonicalSymbol: string) => {
    onSelectSymbol(canonicalSymbol);
    setIsOpen(false);
  };

  const renderCategoryBadge = (category: PerpetualCategory, maxLeverage: number) => {
    if (category === 'US_STOCKS_RWA') {
      return (
        <span className="px-1 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#38BDF8] text-[8.5px] font-bold uppercase tracking-wider">
          RWA
        </span>
      );
    }
    if (category === 'COMMODITIES') {
      return (
        <span className="px-1 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#F59E0B] text-[8.5px] font-bold uppercase tracking-wider">
          GOLD
        </span>
      );
    }
    return (
      <span className="px-1 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[#94A3B8] text-[8.5px] font-mono">
        {maxLeverage}x
      </span>
    );
  };

  return (
    <div className="relative flex items-center shrink-0">
      {variant === 'header' ? (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          title={`Switch Perpetual Pair (${selectedDelta} · ${allProducts.length} live Delta India perpetuals)`}
          className="flex items-center gap-2 px-3 h-8 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
        >
          <span className="text-[13px] font-bold text-[#E2E8F0] tracking-tight whitespace-nowrap">
            {selectedLabel}
          </span>
          {isSelectedAutoArmed && (
            <span className="px-1.5 py-0.5 rounded bg-[#1B283E] text-[#10B981] text-[10px] font-bold tracking-wider uppercase shrink-0 leading-none">
              AUTO
            </span>
          )}
          <ChevronDown
            className={`w-3.5 h-3.5 text-[#94A3B8] transition-transform shrink-0 ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>
      ) : variant === 'command' ? (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          title={`Search all ${allProducts.length} Delta Exchange India perpetuals (${selectedDelta} active)`}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono font-semibold bg-[#141E30] hover:bg-[#1B283E] border-[#23324B] hover:border-[#38BDF8]/60 text-[#E2E8F0] transition cursor-pointer shrink-0 whitespace-nowrap"
        >
          <Search className="w-3 h-3 text-[#38BDF8] shrink-0" />
          <span>All Pairs ({allProducts.length})</span>
          <span className="text-[10px] text-[#94A3B8] hidden sm:inline">Search…</span>
          <ChevronDown
            className={`w-3 h-3 text-[#94A3B8] transition-transform ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setIsOpen((v) => !v)}
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          title={`Switch Chart Pair (${selectedDelta} · ${allProducts.length} Delta India perpetuals)`}
          className={`flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-extrabold tracking-tight transition cursor-pointer shrink-0 ${
            selectedHasOpenPos
              ? 'bg-[#0E1626] hover:bg-[#1B283E] border-[#23324B] text-[#10B981]'
              : 'bg-[#141E30] hover:bg-[#1B283E] border-[#23324B] text-[#E2E8F0]'
          }`}
        >
          {selectedHasOpenPos && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] shrink-0" />
          )}
          <span className="whitespace-nowrap">{selectedLabel}</span>
          <span className="text-[9px] font-mono text-[#94A3B8] hidden sm:inline">
            {selectedDelta}
          </span>
          <ChevronDown
            className={`w-3 h-3 text-[#94A3B8] transition-transform ${isOpen ? 'rotate-180' : ''}`}
          />
        </button>
      )}

      <PortalPopover
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        triggerRef={triggerRef}
        align={align}
        offset={6}
        role="listbox"
        ariaLabel="Select Delta Exchange India Perpetual Pair"
        className="w-[385px] max-w-[94vw] rounded-lg bg-[#141E30] border border-[#23324B] shadow-none p-2 flex flex-col overflow-hidden"
      >
        {/* Top Header + Search Input */}
        <div className="space-y-2 pb-2 border-b border-[#23324B] shrink-0">
          <div className="flex items-center justify-between px-1">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#E2E8F0]">
              Delta Exchange India Perpetuals
            </span>
            <span className="text-[9.5px] font-mono text-[#38BDF8] bg-[#1B283E] border border-[#23324B] px-1.5 py-0.5 rounded">
              {isLoading ? 'Syncing…' : `${allProducts.length} live`}
            </span>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search BTC, PAXG, SUI, NVDAX, TSLAX, MSTRB..."
              className="w-full pl-8 pr-7 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] focus:border-[#38BDF8] focus:outline-none text-[11.5px] text-[#E2E8F0] placeholder:text-[#64748B]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#E2E8F0] cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Category Filter Pills */}
          <div className="flex flex-wrap items-center gap-1">
            {CATEGORY_TABS.map((tab) => {
              const active = activeCategory === tab.id;
              const Icon =
                tab.id === 'TOP_CRYPTO'
                  ? Flame
                  : tab.id === 'COMMODITIES'
                  ? Coins
                  : tab.id === 'US_STOCKS_RWA'
                  ? Landmark
                  : Layers;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveCategory(tab.id)}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-bold transition cursor-pointer border ${
                    active
                      ? 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/50'
                      : 'bg-[#060B14] text-[#94A3B8] hover:text-[#E2E8F0] border-[#23324B] hover:border-[#38BDF8]/40'
                  }`}
                >
                  <Icon className="w-3 h-3 opacity-85" />
                  <span>{tab.label}</span>
                  <span className="text-[9px] font-mono opacity-75">
                    {categoryCounts[tab.id]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Pinned Open Positions Strip (Always visible when open positions exist) */}
        {pinnedOpenPositions.length > 0 && (
          <div className="py-2 border-b border-[#23324B] shrink-0">
            <div className="flex items-center justify-between px-1 mb-1">
              <span className="inline-flex items-center gap-1 text-[9.5px] font-extrabold uppercase tracking-wider text-[#10B981]">
                <Pin className="w-3 h-3 text-[#10B981]" />
                Open Positions (Pinned)
              </span>
              <span className="text-[9px] font-mono text-[#94A3B8]">
                Click to jump chart
              </span>
            </div>
            <div className="space-y-1">
              {pinnedOpenPositions.map((open) => {
                const isSelected = open.canonicalSymbol === selectedCanonical;
                const pnlPositive = open.pnlUsd >= 0;
                return (
                  <button
                    key={`pinned-${open.canonicalSymbol}`}
                    type="button"
                    onClick={() => handlePick(open.canonicalSymbol)}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-left transition cursor-pointer border ${
                      isSelected
                        ? 'bg-[#0E1626] border-[#23324B] text-[#E2E8F0]'
                        : 'bg-[#060B14] hover:bg-[#1B283E] border-[#23324B] text-[#E2E8F0]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#10B981] shrink-0" />
                      <span className="text-[11.5px] font-extrabold tracking-tight">
                        {open.displayLabel}
                      </span>
                      <span className="text-[9.5px] font-mono text-[#94A3B8]">
                        {open.deltaSymbol}
                      </span>
                      <span
                        className={`px-1 py-0.5 rounded text-[8.5px] font-black uppercase ${
                          open.side === 'LONG'
                            ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
                            : 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                        }`}
                      >
                        {open.side}
                      </span>
                    </div>
                    <div className="text-right shrink-0 ml-2">
                      <div
                        className={`text-[10.5px] font-mono font-extrabold tabular-nums ${
                          pnlPositive ? 'text-[#10B981]' : 'text-[#F87171]'
                        }`}
                      >
                        {pnlPositive ? '+' : '-'}${Math.abs(open.pnlUsd).toFixed(2)}
                      </div>
                      {open.markPrice > 0 && (
                        <div className="text-[9px] font-mono text-[#94A3B8] tabular-nums">
                          ${formatPairPrice(open.markPrice, open.deltaSymbol)}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Scrollable Perpetuals Catalog List */}
        <div className="mt-1.5 overflow-y-auto max-h-[320px] pr-0.5 space-y-0.5">
          {filteredProducts.length === 0 ? (
            <div className="py-6 text-center text-[11px] text-[#94A3B8]">
              No Delta perpetual pairs match "{searchQuery}".
            </div>
          ) : (
            filteredProducts.map((item) => {
              const liveTicker =
                markets?.[item.canonicalSymbol] || markets?.[item.symbol];
              const markPrice =
                (liveTicker?.markPrice && liveTicker.markPrice > 0
                  ? liveTicker.markPrice
                  : item.markPrice) || 0;
              const change24h =
                liveTicker?.change24h !== undefined
                  ? liveTicker.change24h
                  : item.change24h ?? 0;
              const isSelected = item.canonicalSymbol === selectedCanonical;
              const openPos = openPositionsByCanonical.get(item.canonicalSymbol);
              const isPairAuto = Boolean(
                autoPilotByPair?.[item.canonicalSymbol] ||
                  autoPilotByPair?.[item.symbol]
              );

              return (
                <button
                  key={item.symbol}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handlePick(item.canonicalSymbol)}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-left transition cursor-pointer border ${
                    isSelected
                      ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#E2E8F0]'
                      : openPos
                      ? 'bg-[#0E1626] hover:bg-[#0E1626] border-[#23324B] text-[#E2E8F0]'
                      : 'bg-transparent hover:bg-[#1B283E] border-transparent text-[#E2E8F0]'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11.5px] font-bold tracking-tight">
                        {item.displayLabel}
                      </span>
                      <span className="text-[9.5px] font-mono text-[#94A3B8]">
                        {item.symbol}
                      </span>
                      {renderCategoryBadge(item.category, item.maxLeverage)}
                      {openPos && (
                        <span className="px-1 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#10B981] text-[8px] font-black uppercase">
                          OPEN · {openPos.side}
                        </span>
                      )}
                      {isPairAuto && (
                        <span className="px-1 py-0.5 rounded bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8] text-[8px] font-black uppercase">
                          AUTO
                        </span>
                      )}
                    </div>
                    <div className="text-[9.5px] text-[#94A3B8] truncate max-w-[225px]">
                      {item.description}
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="text-[11px] font-mono font-bold text-[#E2E8F0] tabular-nums">
                      {markPrice > 0 ? `$${formatPairPrice(markPrice, item.symbol)}` : '—'}
                    </div>
                    <div
                      className={`text-[9.5px] font-mono font-semibold tabular-nums ${
                        change24h > 0
                          ? 'text-[#10B981]'
                          : change24h < 0
                          ? 'text-[#F87171]'
                          : 'text-[#94A3B8]'
                      }`}
                    >
                      {change24h >= 0 ? '+' : ''}
                      {Number(change24h).toFixed(2)}%
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </PortalPopover>
    </div>
  );
};

export default PerpetualPairSelector;
