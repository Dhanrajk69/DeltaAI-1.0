import React, { useState } from 'react';
import { MarketTicker } from '../types';
import { Search, Flame, ArrowUpRight, ArrowDownRight, BarChart3, Clock, ShieldAlert, Radio, Activity } from 'lucide-react';
import { TelemetryProcessorPanel } from './TelemetryProcessorPanel';
import { SentimentVolatilityGatePanel } from './SentimentVolatilityGatePanel';
import { MarketCatalystTracker } from './MarketCatalystTracker';
import { WeeklyOutlookScreener } from './WeeklyOutlookScreener';

interface MarketCentreProps {
  markets: Record<string, MarketTicker>;
  selectedSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  currencyPrefix: string;
  exchangeRate: number;
  wsStatus?: string;
  wsLatency?: number;
  openWsModal?: () => void;
  livePulseNode?: React.ReactNode;
  onSendNotification?: (
    title: string,
    message: string,
    type: 'INFO' | 'TRADE' | 'RISK' | 'AI'
  ) => void;
}

export const MarketCentre: React.FC<MarketCentreProps> = ({
  markets,
  selectedSymbol,
  onSelectSymbol,
  currencyPrefix,
  exchangeRate,
  wsStatus,
  wsLatency,
  openWsModal,
  livePulseNode,
  onSendNotification,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterType, setFilterType] = useState<'ALL' | 'HOT' | 'HIGH_OI' | 'FUNDING'>('ALL');
  const [activeSubView, setActiveSubView] = useState<'MARKETS' | 'WEEKLY_OUTLOOK' | 'CATALYSTS' | 'TELEMETRY_PROCESSOR' | 'SENTIMENT_GATE'>('MARKETS');

  const marketList = Object.values(markets).filter((m) => {
    const matchesSearch = m.symbol.toLowerCase().includes(searchQuery.toLowerCase()) ||
      m.name.toLowerCase().includes(searchQuery.toLowerCase());
    if (!matchesSearch) return false;
    if (filterType === 'HOT') return Math.abs(m.change24h) >= 2.0;
    if (filterType === 'HIGH_OI') return m.openInterestUsd > 100000000;
    if (filterType === 'FUNDING') return m.fundingRate > 0.01;
    return true;
  });

  const totalMarketVolume = Object.values(markets).reduce((acc, m) => acc + m.volume24hUsd, 0);
  const totalOpenInterest = Object.values(markets).reduce((acc, m) => acc + m.openInterestUsd, 0);
  const totalLongLiq = Object.values(markets).reduce((acc, m) => acc + m.liquidationsLong24h, 0);
  const totalShortLiq = Object.values(markets).reduce((acc, m) => acc + m.liquidationsShort24h, 0);

  const allMarkets = Object.values(markets);
  const selectedMarket = markets[selectedSymbol] || allMarkets[0];
  const highVolCount = allMarkets.filter((m) => Math.abs(m.change24h) >= 2.0).length;

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5 min-w-0">
      {/* Subview Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div className="segmented-track max-w-full flex-wrap shrink-0">
          <button
            type="button"
            onClick={() => setActiveSubView('MARKETS')}
            className={`min-h-[44px] md:min-h-0 whitespace-nowrap ${
              activeSubView === 'MARKETS' ? 'segmented-tab-active' : 'segmented-tab'
            }`}
          >
            Markets &amp; Tickers
          </button>
          <button
            type="button"
            onClick={() => setActiveSubView('WEEKLY_OUTLOOK')}
            className={`min-h-[44px] md:min-h-0 whitespace-nowrap ${
              activeSubView === 'WEEKLY_OUTLOOK' ? 'segmented-tab-active' : 'segmented-tab'
            }`}
          >
            Weekly Outlook
          </button>
          <button
            type="button"
            onClick={() => setActiveSubView('CATALYSTS')}
            className={`min-h-[44px] md:min-h-0 whitespace-nowrap ${
              activeSubView === 'CATALYSTS' ? 'segmented-tab-active' : 'segmented-tab'
            }`}
          >
            Upcoming Catalysts
          </button>
          <button
            type="button"
            onClick={() => setActiveSubView('TELEMETRY_PROCESSOR')}
            className={`min-h-[44px] md:min-h-0 whitespace-nowrap ${
              activeSubView === 'TELEMETRY_PROCESSOR' ? 'segmented-tab-active' : 'segmented-tab'
            }`}
          >
            Telemetry Normalizer
          </button>
          <button
            type="button"
            onClick={() => setActiveSubView('SENTIMENT_GATE')}
            className={`min-h-[44px] md:min-h-0 whitespace-nowrap ${
              activeSubView === 'SENTIMENT_GATE' ? 'segmented-tab-active' : 'segmented-tab'
            }`}
          >
            Sentiment &amp; Alert Gate
          </button>
        </div>
      </div>

      {/* ROW 1: 3 Equal-Width Primary Summary Cards */}
      <section aria-label="Market Feed Summary" className="grid grid-cols-1 md:grid-cols-3 gap-4 font-mono-numbers">
        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>Delta India 24h Volume</span>
            <span className="font-mono text-[11px] text-[#38BDF8]">{selectedMarket?.symbol || selectedSymbol}</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold tabular-nums text-[#F8FAFC]">
              ${(totalMarketVolume / 1e6).toFixed(1)}M
            </span>
            <span className="text-xs font-semibold tabular-nums text-[#10B981]">
              +14.2% Session
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80">
            <span>Index ${(selectedMarket?.indexPrice || 0).toLocaleString()}</span>
            <span>8h Funding +{selectedMarket?.fundingRate ?? 0}%</span>
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>Delta WebSocket Feed</span>
            <span className="badge-delta badge-delta-live">
              <Radio className="w-3 h-3 text-[#34D399]" />
              <span>{wsStatus || 'Live'}</span>
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold tabular-nums text-[#10B981]">
              {wsLatency || 18}ms
            </span>
            {openWsModal && (
              <button
                type="button"
                onClick={openWsModal}
                className="btn-card-action px-3 py-1.5 text-xs font-sans"
              >
                Inspect Feed
              </button>
            )}
          </div>
          <div className="text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80 font-sans">
            L2 orderbook &amp; v2/ticker live telemetry stream
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>Tracked Perpetuals</span>
            <span className="font-mono text-[11px] text-[#64748B]">{marketList.length} filtered</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold tabular-nums text-[#F8FAFC]">
              {allMarkets.length}
            </span>
            <span className="text-xs font-semibold text-[#F59E0B]">
              {highVolCount} High Volatility
            </span>
          </div>
          <div className="text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80 font-sans">
            Delta Exchange India perpetual futures coverage
          </div>
        </div>
      </section>

      {/* ROW 2: 3 Equal-Width Secondary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8]">Aggregate Open Interest</div>
          <div className="text-2xl font-semibold font-mono-numbers tabular-nums text-[#38BDF8]">
            ${(totalOpenInterest / 1e6).toFixed(1)}M
          </div>
          <div className="text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">Institutional depth</div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8]">24h Total Liquidations</div>
          <div className="text-2xl font-semibold font-mono-numbers tabular-nums text-[#F87171]">
            ${((totalLongLiq + totalShortLiq) / 1e6).toFixed(2)}M
          </div>
          <div className="text-xs text-[#94A3B8] font-mono-numbers tabular-nums pt-1.5 border-t border-[#23324B]">
            L: ${(totalLongLiq / 1e6).toFixed(1)}M · S: ${(totalShortLiq / 1e6).toFixed(1)}M
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8]">Next Funding Settlement</div>
          <div className="text-2xl font-semibold font-mono-numbers tabular-nums text-[#F59E0B] flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#F59E0B] shrink-0" />
            <span>03h 42m 18s</span>
          </div>
          <div className="text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">Delta Exchange 8-hour cycle</div>
        </div>
      </div>

      {/* FULL-WIDTH LIVE PULSE TICKER */}
      {livePulseNode && (
        <div className="w-full rounded-xl overflow-hidden border border-[#23324B] min-w-0 max-w-full">
          {livePulseNode}
        </div>
      )}

      {activeSubView === 'WEEKLY_OUTLOOK' ? (
        <WeeklyOutlookScreener
          markets={markets}
          selectedSymbol={selectedSymbol}
          onOpenPairChart={onSelectSymbol}
          onSendNotification={onSendNotification}
        />
      ) : activeSubView === 'CATALYSTS' ? (
        <MarketCatalystTracker onSelectSymbol={onSelectSymbol} />
      ) : activeSubView === 'TELEMETRY_PROCESSOR' ? (
        <TelemetryProcessorPanel markets={markets} selectedSymbol={selectedSymbol} />
      ) : activeSubView === 'SENTIMENT_GATE' ? (
        <SentimentVolatilityGatePanel markets={markets} selectedSymbol={selectedSymbol} />
      ) : (
        <div className="space-y-5 min-w-0">
      {/* FULL-WIDTH SEARCH + PERPETUAL TICKER TABLE */}
      <div className="space-y-4 min-w-0">
      {/* Controls & Search Strip */}
      <div className="panel-delta p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-0 w-full sm:w-auto sm:min-w-[220px] max-w-sm">
          <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search BTC, ETH, SOL or Altcoins..."
            className="input-ref w-full min-h-[44px] md:min-h-0 pl-9 pr-3 py-2 text-xs placeholder-[#64748B]"
          />
        </div>

        {/* Filter Tabs */}
        <div className="segmented-track bg-[#060B14] flex-wrap max-w-full">
          <button
            type="button"
            onClick={() => setFilterType('ALL')}
            className={`min-h-[44px] md:min-h-0 ${filterType === 'ALL' ? 'segmented-tab-active' : 'segmented-tab'}`}
          >
            All Markets
          </button>
          <button
            type="button"
            onClick={() => setFilterType('HOT')}
            className={`min-h-[44px] md:min-h-0 ${filterType === 'HOT' ? 'segmented-tab-active' : 'segmented-tab'}`}
          >
            High Volatility
          </button>
          <button
            type="button"
            onClick={() => setFilterType('HIGH_OI')}
            className={`min-h-[44px] md:min-h-0 ${filterType === 'HIGH_OI' ? 'segmented-tab-active' : 'segmented-tab'}`}
          >
            Highest Open Interest
          </button>
          <button
            type="button"
            onClick={() => setFilterType('FUNDING')}
            className={`min-h-[44px] md:min-h-0 ${filterType === 'FUNDING' ? 'segmented-tab-active' : 'segmented-tab'}`}
          >
            Elevated Funding
          </button>
        </div>
      </div>

      {/* Ticker Table (Mobile Cards < 768px / Desktop Table >= 768px) */}
      <div className="panel-delta overflow-hidden">
        {/* Mobile Stacked Market Cards (< 768px) */}
        <div className="md:hidden grid grid-cols-1 gap-2.5 p-3">
          {marketList.map((m) => {
            const isSelected = m.symbol === selectedSymbol;
            const isBull = m.change24h >= 0;
            return (
              <div
                key={`mob-mkt-${m.symbol}`}
                onClick={() => onSelectSymbol(m.symbol)}
                className={`rounded-lg border p-3 space-y-2.5 font-mono-numbers cursor-pointer ${
                  isSelected
                    ? 'bg-[#141E30] border-[#38BDF8]/60'
                    : 'bg-[#0E1626] border-[#23324B]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-[#F8FAFC] tracking-wide">{m.symbol}</span>
                      {isSelected && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#38BDF8] text-[#082F49]">
                          Active
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#94A3B8] font-sans truncate">{m.name}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-sm font-bold text-[#F8FAFC]">
                      {currencyPrefix}
                      {(m.markPrice * exchangeRate).toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: m.markPrice > 10 ? 2 : 4,
                      })}
                    </div>
                    <div className={`text-xs font-semibold inline-flex items-center gap-0.5 ${isBull ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                      {isBull ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                      {isBull ? '+' : ''}{m.change24h}%
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#23324B] text-[11px]">
                  <div>
                    <div className="text-[10px] text-[#94A3B8] font-sans">Index / 8h Funding</div>
                    <div className="text-[#E2E8F0]">
                      ${m.indexPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: m.markPrice > 10 ? 2 : 4 })}
                      <span className="text-[#64748B] mx-1">·</span>
                      <span className={m.fundingRate > 0.015 ? 'text-[#F59E0B] font-semibold' : 'text-[#10B981]'}>
                        +{m.fundingRate}%
                      </span>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] text-[#94A3B8] font-sans">Open Interest</div>
                    <div className="text-[#E2E8F0]">
                      ${(m.openInterestUsd / 1e6).toFixed(1)}M
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#94A3B8] font-sans">24h High / Low</div>
                    <div>
                      <span className="text-[#10B981]">${m.high24h.toLocaleString()}</span>
                      <span className="text-[#64748B] mx-1">/</span>
                      <span className="text-[#F87171]">${m.low24h.toLocaleString()}</span>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] text-[#94A3B8] font-sans">24h Liquidations</div>
                    <div className="text-[#F87171]">
                      ${((m.liquidationsLong24h + m.liquidationsShort24h) / 1e6).toFixed(2)}M
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectSymbol(m.symbol);
                  }}
                  className={`w-full min-h-[44px] rounded-lg text-xs font-semibold flex items-center justify-center cursor-pointer ${
                    isSelected
                      ? 'bg-[#38BDF8] text-[#082F49] border border-[#38BDF8]'
                      : 'btn-card-action'
                  }`}
                >
                  {isSelected ? 'Active in Terminal' : 'Open in Terminal →'}
                </button>
              </div>
            );
          })}
        </div>

        {/* Desktop Dense Multi-Column Table (>= 768px) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#0E1626] text-[#94A3B8] border-b border-[#23324B]">
              <tr>
                <th className="py-2.5 px-4 font-medium">Contract / Pair</th>
                <th className="py-2.5 px-4 font-medium text-right">Mark Price</th>
                <th className="py-2.5 px-4 font-medium text-right">Index Price</th>
                <th className="py-2.5 px-4 font-medium text-right">24h Change</th>
                <th className="py-2.5 px-4 font-medium text-right hidden sm:table-cell">24h High / Low</th>
                <th className="py-2.5 px-4 font-medium text-right">Funding Rate (8h)</th>
                <th className="py-2.5 px-4 font-medium text-right hidden md:table-cell">Open Interest</th>
                <th className="py-2.5 px-4 font-medium text-right hidden lg:table-cell">24h Liquidations</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#23324B]/70 font-mono-numbers">
              {marketList.map((m) => {
                const isSelected = m.symbol === selectedSymbol;
                const isBull = m.change24h >= 0;
                return (
                  <tr
                    key={m.symbol}
                    className={`cursor-pointer ${
                      isSelected ? 'bg-[#1B283E]/65' : ''
                    }`}
                    onClick={() => onSelectSymbol(m.symbol)}
                  >
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-[#E2E8F0] tracking-wide">{m.symbol}</span>
                        <span className="text-[10px] text-[#64748B] hidden xl:inline">{m.name}</span>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-bold text-[#E2E8F0]">
                      {currencyPrefix}{(m.markPrice * exchangeRate).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: m.markPrice > 10 ? 2 : 4 })}
                    </td>
                    <td className="py-3 px-4 text-right text-[#94A3B8]">
                      ${m.indexPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: m.markPrice > 10 ? 2 : 4 })}
                    </td>
                    <td className="py-3 px-4 text-right font-bold">
                      <span className={`inline-flex items-center gap-0.5 ${isBull ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                        {isBull ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                        {isBull ? '+' : ''}{m.change24h}%
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right text-[#94A3B8] hidden sm:table-cell">
                      <span className="text-[#10B981]">${m.high24h.toLocaleString()}</span>
                      <span className="text-[#64748B] mx-1">/</span>
                      <span className="text-[#F87171]">${m.low24h.toLocaleString()}</span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <span className={m.fundingRate > 0.015 ? 'text-[#F59E0B] font-semibold' : 'text-[#10B981]'}>
                        +{m.fundingRate}%
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right hidden md:table-cell text-[#E2E8F0]">
                      <div>${(m.openInterestUsd / 1e6).toFixed(1)}M</div>
                      <div className="text-[10px] text-[#64748B]">{m.openInterestContracts.toLocaleString()} cont</div>
                    </td>
                    <td className="py-3 px-4 text-right hidden lg:table-cell text-[#E2E8F0]">
                      <div className="text-[#F87171]">${((m.liquidationsLong24h + m.liquidationsShort24h) / 1e6).toFixed(2)}M</div>
                      <div className="text-[10px] text-[#64748B]">
                        L: ${(m.liquidationsLong24h / 1e6).toFixed(1)}M · S: ${(m.liquidationsShort24h / 1e6).toFixed(1)}M
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectSymbol(m.symbol);
                        }}
                        className={
                          isSelected
                            ? 'px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#38BDF8] text-[#082F49] border border-[#38BDF8] cursor-pointer'
                            : 'btn-card-action px-3 py-1.5 text-xs'
                        }
                      >
                        {isSelected ? 'Active' : 'Open in Terminal →'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      </div>
        </div>
      )}
    </div>
  );
};
