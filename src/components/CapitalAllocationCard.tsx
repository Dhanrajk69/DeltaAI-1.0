import React, { useMemo, useState } from 'react';
import {
  Sliders,
  DollarSign,
  Percent,
  Plus,
  Minus,
  ShieldCheck,
  AlertTriangle,
  Layers,
  CheckCircle2,
  RotateCcw,
  Shield,
} from 'lucide-react';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { usePortfolio } from '../context/PortfolioContext';
import { calculateSniperFriction } from '../utils/frictionUtils';
import {
  SUPPORTED_PERP_PAIRS,
  getPairSpec,
  normalizePairSpecKey,
  computePairCoinQty,
  formatPairPrice,
} from '../utils/pairSpecs';

export interface CapitalAllocationCardProps {
  availableBalance?: number;
  totalEquity?: number;
  markPrice?: number;
  markets?: Record<string, { markPrice?: number }>;
  selectedSymbol?: string;
  leverage?: number;
  activeStopLossDistance?: number;
  className?: string;
}

const FIXED_CONTRACT_PRESETS = [1, 5, 10, 25, 50, 100] as const;
const RISK_PCT_PRESETS = [0.5, 1.0, 1.5, 2.0, 3.0] as const;

const FALLBACK_PAIR_PRICES: Record<string, number> = {
  BTCUSD: 81702.5,
  PAXGUSD: 3756.0,
  ETHUSD: 2200.0,
  SOLUSD: 145.0,
  XRPUSD: 2.15,
  AVAXUSD: 18.5,
  DOGEUSD: 0.17,
};

function resolvePairMarkPrice(
  pair: string,
  markets?: Record<string, { markPrice?: number }>,
  propMarkPrice?: number,
  propSelectedSymbol?: string
): number {
  const canonical = normalizePairSpecKey(pair);
  const usdtKey = `${canonical}T`;
  const fromMarkets =
    Number(markets?.[usdtKey]?.markPrice) ||
    Number(markets?.[canonical]?.markPrice) ||
    Number(markets?.[canonical.replace(/USD$/, '')]?.markPrice) ||
    0;
  if (fromMarkets > 0) return fromMarkets;
  if (
    propMarkPrice &&
    propMarkPrice > 0 &&
    propSelectedSymbol &&
    normalizePairSpecKey(propSelectedSymbol) === canonical
  ) {
    return propMarkPrice;
  }
  return FALLBACK_PAIR_PRICES[canonical] || 100;
}

export const CapitalAllocationCard: React.FC<CapitalAllocationCardProps> = ({
  availableBalance,
  totalEquity,
  markPrice,
  markets,
  selectedSymbol = 'BTCUSD',
  leverage: propLeverage,
  activeStopLossDistance,
  className = '',
}) => {
  const {
    capitalAllocationMode,
    allocationMode,
    lotSizeByPair,
    fixedRiskUsd,
    equityPercent,
    maxRiskPerTradePct,
    maxDailyLossPct,
    leverage: contextLeverage,
    lastServerSyncAt,
    setAllocationMode,
    setPairFixedContracts,
    getPairFixedContracts,
    resetToAutoRiskMargin,
    resolveEffectiveContractsForPair,
    setFixedRiskUsd,
    setEquityPercent,
    setMaxRiskPerTradePct,
  } = useCapitalAllocation();

  const {
    usdInrRate,
    positions,
    availableBalance: portfolioAvailBal,
    availableMargin: portfolioAvailMargin,
    totalEquity: portfolioTotalEquity,
  } = usePortfolio();

  const [selectedPair, setSelectedPair] = useState<string>(() =>
    normalizePairSpecKey(selectedSymbol || 'BTCUSD')
  );
  const [notificationMsg, setNotificationMsg] = useState<string | null>(null);

  const fxRate = Number.isFinite(usdInrRate) && usdInrRate > 0 ? usdInrRate : 85;
  const activeLeverage = propLeverage || contextLeverage || 10;

  const liveAvailableMargin =
    typeof availableBalance === 'number' && availableBalance > 0
      ? availableBalance
      : portfolioAvailMargin > 0
      ? portfolioAvailMargin
      : portfolioAvailBal > 0
      ? portfolioAvailBal
      : 135.95;

  const liveTotalEquity =
    typeof totalEquity === 'number' && totalEquity > 0
      ? Math.max(totalEquity, liveAvailableMargin)
      : portfolioTotalEquity > 0
      ? Math.max(portfolioTotalEquity, liveAvailableMargin)
      : liveAvailableMargin;

  const pairSpec = getPairSpec(selectedPair);
  const pairMarkPrice = useMemo(
    () => resolvePairMarkPrice(selectedPair, markets, markPrice, selectedSymbol),
    [selectedPair, markets, markPrice, selectedSymbol]
  );

  const matchingPosition = positions?.find(
    (p) =>
      normalizePairSpecKey(String(p.product_symbol || p.symbol || '')) === selectedPair &&
      Number(p.stopLoss) > 0 &&
      Number(p.entryPrice) > 0
  );

  const derivedSlDistance =
    typeof activeStopLossDistance === 'number' &&
    activeStopLossDistance > 0 &&
    normalizePairSpecKey(selectedSymbol) === selectedPair
      ? activeStopLossDistance
      : matchingPosition && matchingPosition.stopLoss && matchingPosition.entryPrice
      ? Math.abs(Number(matchingPosition.entryPrice) - Number(matchingPosition.stopLoss))
      : pairMarkPrice * 0.005;

  const activeSlPct = pairMarkPrice > 0 ? (derivedSlDistance / pairMarkPrice) * 100 : 0.5;
  const isLivePositionSl = Boolean(matchingPosition && matchingPosition.stopLoss);

  const isFixedLotsMode =
    capitalAllocationMode === 'fixed_lots' || allocationMode === 'fixed_lots';
  const isRiskMarginPrimary = !isFixedLotsMode && allocationMode === 'risk_margin';
  const isRiskUsdSubMode = !isFixedLotsMode && allocationMode === 'risk_usd';
  const isEquityPctSubMode = !isFixedLotsMode && allocationMode === 'risk_pct';

  const sized = useMemo(
    () =>
      resolveEffectiveContractsForPair({
        pair: selectedPair,
        availableMarginUsd: liveAvailableMargin,
        availableEquityUsd: liveTotalEquity,
        markPrice: pairMarkPrice,
        slDistanceUsd: derivedSlDistance,
        leverage: activeLeverage,
      }),
    [
      resolveEffectiveContractsForPair,
      selectedPair,
      liveAvailableMargin,
      liveTotalEquity,
      pairMarkPrice,
      derivedSlDistance,
      activeLeverage,
    ]
  );

  const savedPairContracts = getPairFixedContracts(selectedPair);
  const activeContracts = sized.effectiveContracts;
  const activeCoinQty = sized.coinQty;
  const requiredMargin = sized.requiredMarginUsd;
  const notionalValue = sized.notionalUsd;
  const estimatedSlRiskUsd = sized.projectedRiskUsd;
  const estimatedSlRiskInr = +(estimatedSlRiskUsd * fxRate).toFixed(0);
  const utilizationPct = sized.marginUtilPct;
  const isMarginExceeded = requiredMargin > liveAvailableMargin || utilizationPct > 100;

  const friction = calculateSniperFriction({
    entryPrice: pairMarkPrice,
    direction: 'LONG',
    lotSize: activeCoinQty,
    isTaker: true,
  });

  const flashNotice = (msg: string) => {
    setNotificationMsg(msg);
    setTimeout(() => setNotificationMsg(null), 3200);
  };

  const handleStepPairContracts = (delta: number) => {
    const next = Math.max(1, Math.min(10000, Math.round(savedPairContracts + delta)));
    setPairFixedContracts(selectedPair, next);
  };

  const handleResetToAuto = () => {
    resetToAutoRiskMargin();
    flashNotice('Switched to Auto Risk-Margin (Default) — dynamic sizing synced to config.json.');
  };

  const riskUsdPresets = [15, 25, 50, 100, 200, 500];
  const equityPresets = [1, 2, 5, 10, 15, 25];

  return (
    <div
      className={`panel-delta p-4 sm:p-5 space-y-4 font-mono-numbers relative overflow-hidden ${className}`}
    >
      {/* Card Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#23324B]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-md bg-[#0E1626] border border-[#23324B] flex items-center justify-center text-[#38BDF8] shrink-0">
            <Sliders className="w-4 h-4 text-[#38BDF8]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="panel-delta-title text-[#E2E8F0]">
                Global Capital Sizing &amp; Lot Configuration
              </h3>
              <span
                className={`badge-delta ${
                  isFixedLotsMode ? 'badge-delta-paper' : 'badge-delta-live'
                }`}
              >
                {isFixedLotsMode
                  ? `FIXED OVERRIDE · ${selectedPair}`
                  : isEquityPctSubMode
                  ? 'AUTO RISK-MARGIN · % EQUITY'
                  : isRiskUsdSubMode
                  ? 'AUTO RISK-MARGIN · $ RISK'
                  : 'AUTO RISK-MARGIN (DEFAULT)'}
              </span>
              <span className="badge-delta badge-delta-standby tabular-nums">
                {activeContracts} cts ({activeCoinQty} {pairSpec.baseAsset})
              </span>
              {lastServerSyncAt && (
                <span className="badge-delta badge-delta-armed text-[10px]">
                  CONFIG.JSON SYNCED
                </span>
              )}
            </div>
            <p className="text-[11px] text-[#94A3B8] mt-0.5">
              Single source of truth for Cockpit, Profit Ladder &amp; 24/7 Auto-Pilot · {selectedPair} (1 ct = {pairSpec.contractSize} {pairSpec.baseAsset} · Max Risk {maxRiskPerTradePct}% · Daily Loss {maxDailyLossPct}%)
            </p>
          </div>
        </div>

        {/* Live Active Margin Badge */}
        <div className="flex items-center gap-2 shrink-0">
          <div
            className={`badge-delta tabular-nums ${
              utilizationPct > 80
                ? 'badge-delta-danger'
                : utilizationPct >= 50
                ? 'badge-delta-paper'
                : 'badge-delta-live'
            }`}
          >
            {isMarginExceeded ? (
              <AlertTriangle className="w-3.5 h-3.5 text-[#F87171]" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
            )}
            <span>
              {isMarginExceeded
                ? `MARGIN DEFICIT (${utilizationPct.toFixed(1)}%)`
                : `${utilizationPct.toFixed(1)}% MARGIN UTIL`}
            </span>
          </div>
        </div>
      </div>

      {notificationMsg && (
        <div className="p-2.5 bg-[#1B283E] border border-[#38BDF8]/50 rounded-md text-xs text-[#38BDF8] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-[#38BDF8]" />
          <span>{notificationMsg}</span>
        </div>
      )}

      {/* Sizing Mode Tabs & Active Controls Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Column: Mode Tabs, Pair Selector & Dynamic Inputs */}
        <div className="lg:col-span-7 space-y-4">
          {/* Mode Tabs */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <label className="text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider">
                Capital Allocation Mode
              </label>
              <div className="flex items-center gap-2">
                <label
                  htmlFor="capital-pair-select"
                  className="text-[10px] font-bold text-[#94A3B8] uppercase tracking-wider"
                >
                  Pair:
                </label>
                <select
                  id="capital-pair-select"
                  value={selectedPair}
                  onChange={(e) => setSelectedPair(normalizePairSpecKey(e.target.value))}
                  className="h-7 bg-[#060B14] border border-[#23324B] focus:border-[#38BDF8] rounded-md px-2 text-xs text-[#E2E8F0] font-semibold focus:outline-none cursor-pointer"
                >
                  {SUPPORTED_PERP_PAIRS.map((p) => {
                    const spec = getPairSpec(p);
                    const savedCts = lotSizeByPair?.[p] ?? 10;
                    return (
                      <option key={p} value={p}>
                        {p} ({spec.contractSize} {spec.baseAsset}/ct{isFixedLotsMode ? ` · ${savedCts} cts` : ''})
                      </option>
                    );
                  })}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5 p-1.5 bg-[#060B14] rounded-md border border-[#23324B] min-w-0">
              <button
                type="button"
                onClick={() => setAllocationMode('risk_margin')}
                className={`btn-delta shrink-0 whitespace-nowrap text-xs flex-1 min-w-[130px] ${
                  isRiskMarginPrimary ? 'btn-toggle-active' : 'btn-secondary'
                }`}
              >
                <Shield className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                <span>Auto Risk-Margin</span>
              </button>

              <button
                type="button"
                onClick={() => setAllocationMode('risk_usd')}
                className={`btn-delta shrink-0 whitespace-nowrap text-xs flex-1 min-w-[80px] ${
                  isRiskUsdSubMode ? 'btn-toggle-active' : 'btn-secondary'
                }`}
              >
                <DollarSign className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span>$ Risk</span>
              </button>

              <button
                type="button"
                onClick={() => setAllocationMode('risk_pct')}
                className={`btn-delta shrink-0 whitespace-nowrap text-xs flex-1 min-w-[95px] ${
                  isEquityPctSubMode ? 'btn-toggle-active' : 'btn-secondary'
                }`}
              >
                <Percent className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span>% Equity</span>
              </button>

              <button
                type="button"
                onClick={() => setAllocationMode('fixed_lots')}
                className={`btn-delta shrink-0 whitespace-nowrap text-xs flex-1 min-w-[95px] ${
                  isFixedLotsMode ? 'btn-toggle-active' : 'btn-secondary'
                }`}
              >
                <Layers className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                <span>Fixed Lots</span>
              </button>
            </div>
          </div>

          {/* Mode 0 (Default): Auto Risk-Margin Dynamic Sizing */}
          {isRiskMarginPrimary && (
            <div className="p-3.5 bg-[#0E1626] border border-[#23324B] rounded-md space-y-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-[#E2E8F0] font-bold">
                  Max Risk per Trade (% of Equity) · ≤ 50% Green Margin Cap
                </span>
                <span className="text-[#10B981] font-bold text-sm tabular-nums shrink-0">
                  {maxRiskPerTradePct.toFixed(2)}% Risk → {sized.effectiveContracts} cts
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px] bg-[#060B14] border border-[#23324B] rounded-md p-2.5 tabular-nums">
                <div>
                  <div className="text-[10px] text-[#94A3B8] uppercase">Risk Limit</div>
                  <div className="text-[#E2E8F0] font-bold mt-0.5">{sized.riskContracts} cts</div>
                  <div className="text-[10px] text-[#64748B]">
                    ${(liveTotalEquity * (maxRiskPerTradePct / 100)).toFixed(2)} max SL
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#94A3B8] uppercase">50% Margin Cap</div>
                  <div className="text-[#E2E8F0] font-bold mt-0.5">{sized.marginContracts} cts</div>
                  <div className="text-[10px] text-[#64748B]">
                    ≤ ${(liveAvailableMargin * 0.5).toFixed(2)} @ {activeLeverage}x
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#10B981] uppercase">Safe Effective</div>
                  <div className="text-[#10B981] font-bold mt-0.5">
                    {sized.effectiveContracts} cts
                  </div>
                  <div className="text-[10px] text-[#94A3B8]">
                    {sized.coinQty} {pairSpec.baseAsset}
                  </div>
                </div>
              </div>

              <div>
                <span className="text-[10px] text-[#94A3B8] font-bold uppercase tracking-wider block mb-1.5">
                  Max Risk Per Trade Presets:
                </span>
                <div className="flex flex-wrap gap-1.5 min-w-0">
                  {RISK_PCT_PRESETS.map((pct) => {
                    const isSelected = Math.abs(maxRiskPerTradePct - pct) < 0.01;
                    return (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setMaxRiskPerTradePct(pct)}
                        className={`btn-delta-sm shrink-0 whitespace-nowrap flex-1 min-w-[50px] tabular-nums ${
                          isSelected ? 'btn-toggle-active' : 'btn-secondary'
                        }`}
                      >
                        {pct.toFixed(1)}%
                      </button>
                    );
                  })}
                </div>
              </div>

              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                Automatically computes safe contracts across all 7 pairs using live Delta India available margin (${liveAvailableMargin.toFixed(2)}), equity (${liveTotalEquity.toFixed(2)}), {activeLeverage}x leverage, and {selectedPair} tick/contract specs.
              </p>
            </div>
          )}

          {/* Sub-Mode 1: Risk Dollar Amount (synced with <= 50% margin cap) */}
          {isRiskUsdSubMode && (
            <div className="p-3.5 bg-[#0E1626] border border-[#23324B] rounded-md space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#E2E8F0] font-bold">
                  Maximum Dollar Risk per Trade (≤ 50% Margin Cap):
                </span>
                <span className="text-[#38BDF8] font-bold text-sm tabular-nums">
                  ${fixedRiskUsd.toFixed(2)} → {sized.effectiveContracts} cts
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFixedRiskUsd(Math.max(5, fixedRiskUsd - 5))}
                  className="btn-delta btn-secondary w-9 px-0 shrink-0"
                  title="Decrease $5"
                >
                  <Minus className="w-4 h-4 text-[#E2E8F0]" />
                </button>

                <div className="relative flex-1">
                  <input
                    type="number"
                    step="5"
                    min="5"
                    max="5000"
                    value={fixedRiskUsd}
                    onChange={(e) => setFixedRiskUsd(Math.max(5, parseFloat(e.target.value) || 25))}
                    className="w-full h-9 bg-[#060B14] border border-[#23324B] focus:border-[#38BDF8] rounded-md px-4 text-center text-[#E2E8F0] font-bold text-sm focus:outline-none transition tabular-nums"
                  />
                  <span className="absolute right-3 top-2 text-xs text-[#38BDF8] pointer-events-none font-bold">
                    USD ($)
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setFixedRiskUsd(fixedRiskUsd + 5)}
                  className="btn-delta btn-secondary w-9 px-0 shrink-0"
                  title="Increase $5"
                >
                  <Plus className="w-4 h-4 text-[#E2E8F0]" />
                </button>
              </div>

              <div>
                <span className="text-[10px] text-[#94A3B8] font-bold uppercase tracking-wider block mb-1.5">
                  Risk Presets ($):
                </span>
                <div className="flex flex-wrap gap-1.5 min-w-0">
                  {riskUsdPresets.map((val) => {
                    const isSelected = fixedRiskUsd === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setFixedRiskUsd(val)}
                        className={`btn-delta-sm shrink-0 whitespace-nowrap flex-1 min-w-[45px] tabular-nums ${
                          isSelected ? 'btn-toggle-active' : 'btn-secondary'
                        }`}
                      >
                        ${val}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Sub-Mode 2: Percentage of Equity (synced with <= 50% margin cap) */}
          {isEquityPctSubMode && (
            <div className="p-3.5 bg-[#0E1626] border border-[#23324B] rounded-md space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[#E2E8F0] font-bold">
                  Margin Allocation (% of Equity, ≤ 50% Cap):
                </span>
                <span className="text-[#38BDF8] font-bold text-sm tabular-nums">
                  {equityPercent}% → {sized.effectiveContracts} cts
                </span>
              </div>

              <input
                type="range"
                min="0.5"
                max="50"
                step="0.5"
                value={Math.min(50, equityPercent)}
                onChange={(e) => setEquityPercent(parseFloat(e.target.value))}
                className="w-full accent-[#38BDF8] cursor-pointer h-2 bg-[#060B14] rounded-md"
              />

              <div>
                <span className="text-[10px] text-[#94A3B8] font-bold uppercase tracking-wider block mb-1.5">
                  Equity Presets (%):
                </span>
                <div className="flex flex-wrap gap-1.5 min-w-0">
                  {equityPresets.map((val) => {
                    const isSelected = equityPercent === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setEquityPercent(val)}
                        className={`btn-delta-sm shrink-0 whitespace-nowrap flex-1 min-w-[45px] tabular-nums ${
                          isSelected ? 'btn-toggle-active' : 'btn-secondary'
                        }`}
                      >
                        {val}%
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Mode 3 (Optional Override): Per-Pair Fixed Lots in Integer Contracts */}
          {isFixedLotsMode && (
            <div className="p-3.5 bg-[#0E1626] border border-[#23324B] rounded-md space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#E2E8F0] font-bold">
                  Manual Fixed Contracts Override ({selectedPair}):
                </span>
                <span className="text-[#F59E0B] font-bold text-sm tabular-nums shrink-0">
                  {savedPairContracts} cts ({computePairCoinQty(savedPairContracts, selectedPair)} {pairSpec.baseAsset})
                </span>
              </div>

              {/* Explicit Per-Pair Selector + Reset Button Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="fixed-lot-pair-dropdown"
                    className="block text-[10px] text-[#94A3B8] font-bold uppercase tracking-wider mb-1"
                  >
                    Select Pair to Override
                  </label>
                  <select
                    id="fixed-lot-pair-dropdown"
                    value={selectedPair}
                    onChange={(e) => setSelectedPair(normalizePairSpecKey(e.target.value))}
                    className="w-full h-9 bg-[#060B14] border border-[#23324B] focus:border-[#F59E0B] rounded-md px-2.5 text-xs text-[#E2E8F0] font-semibold focus:outline-none cursor-pointer"
                  >
                    {SUPPORTED_PERP_PAIRS.map((p) => {
                      const sp = getPairSpec(p);
                      const cts = lotSizeByPair?.[p] ?? 10;
                      const qty = computePairCoinQty(cts, p);
                      return (
                        <option key={p} value={p}>
                          {p} — {cts} cts ({qty} {sp.baseAsset})
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] text-[#94A3B8] font-bold uppercase tracking-wider mb-1">
                    Integer Contracts (1 ct = {pairSpec.contractSize} {pairSpec.baseAsset})
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleStepPairContracts(savedPairContracts <= 10 ? -1 : -5)}
                      className="btn-delta btn-secondary w-9 h-9 px-0 shrink-0"
                      title="Decrease contracts"
                    >
                      <Minus className="w-4 h-4 text-[#E2E8F0]" />
                    </button>

                    <div className="relative flex-1">
                      <input
                        type="number"
                        step="1"
                        min="1"
                        max="10000"
                        value={savedPairContracts}
                        onChange={(e) => {
                          const parsed = parseInt(e.target.value, 10);
                          if (Number.isFinite(parsed) && parsed >= 1) {
                            setPairFixedContracts(selectedPair, parsed);
                          }
                        }}
                        className="w-full h-9 bg-[#060B14] border border-[#23324B] focus:border-[#F59E0B] rounded-md pl-3 pr-12 text-center text-[#E2E8F0] font-bold text-sm focus:outline-none transition tabular-nums"
                      />
                      <span className="absolute right-2.5 top-2.5 text-[11px] text-[#F59E0B] pointer-events-none font-bold">
                        cts
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleStepPairContracts(savedPairContracts < 10 ? 1 : 5)}
                      className="btn-delta btn-secondary w-9 h-9 px-0 shrink-0"
                      title="Increase contracts"
                    >
                      <Plus className="w-4 h-4 text-[#E2E8F0]" />
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <span className="text-[10px] text-[#94A3B8] font-bold uppercase tracking-wider block mb-1.5">
                  Quick {selectedPair} Contract Presets:
                </span>
                <div className="flex flex-wrap gap-1.5 min-w-0">
                  {FIXED_CONTRACT_PRESETS.map((cts) => {
                    const isSelected = savedPairContracts === cts;
                    const coinEq = computePairCoinQty(cts, selectedPair);
                    return (
                      <button
                        key={cts}
                        type="button"
                        onClick={() => {
                          setPairFixedContracts(selectedPair, cts);
                          flashNotice(`Saved ${selectedPair} Fixed Override: ${cts} cts (${coinEq} ${pairSpec.baseAsset}).`);
                        }}
                        className={`btn-delta-sm shrink-0 whitespace-nowrap flex-1 min-w-[60px] px-1.5 text-[10px] tabular-nums ${
                          isSelected ? 'btn-toggle-active' : 'btn-secondary'
                        }`}
                        title={`${cts} contracts = ${coinEq} ${pairSpec.baseAsset}`}
                      >
                        {cts} cts
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-2 border-t border-[#23324B] flex items-center justify-between gap-2">
                <span className="text-[10px] text-[#94A3B8]">
                  Auto Risk-Margin recommended for {selectedPair}: <strong className="text-[#10B981] tabular-nums">{Math.max(1, Math.min(sized.riskContracts, sized.marginContracts))} cts</strong>
                </span>
                <button
                  type="button"
                  onClick={handleResetToAuto}
                  className="btn-delta-sm btn-primary whitespace-nowrap text-[10px] uppercase tracking-wider"
                >
                  <RotateCcw className="w-3 h-3 shrink-0" />
                  <span>Reset to Auto Risk-Margin</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Live Pair Telemetry, Formula Limits & Margin Gauge */}
        <div className="lg:col-span-5 bg-[#060B14] border border-[#23324B] rounded-md p-4 flex flex-col justify-between space-y-3.5">
          <div className="space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-[#23324B]">
              <span className="panel-delta-title text-[#E2E8F0]">
                {selectedPair} Live Telemetry
              </span>
              <span className="badge-delta badge-delta-armed tabular-nums">
                {activeLeverage}x LEVERAGE
              </span>
            </div>

            <div className="space-y-2 text-xs tabular-nums">
              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8] text-[11px]">Mark Price ({selectedPair}):</span>
                <span className="text-[#E2E8F0] font-bold">
                  ${formatPairPrice(pairMarkPrice, selectedPair)}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8] text-[11px]">
                  Effective Size ({pairSpec.contractSize} {pairSpec.baseAsset}/ct):
                </span>
                <span className="text-[#10B981] font-bold">
                  {activeContracts} cts ({activeCoinQty} {pairSpec.baseAsset})
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8] text-[11px]">Notional Exposure:</span>
                <span className="text-[#E2E8F0] font-bold">
                  ${notionalValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8] text-[11px]">Required Margin:</span>
                <span
                  className={`font-bold ${
                    utilizationPct > 80
                      ? 'text-[#F87171]'
                      : utilizationPct >= 50
                      ? 'text-[#F59E0B]'
                      : 'text-[#10B981]'
                  }`}
                >
                  ${requiredMargin.toFixed(2)}{' '}
                  <span className="text-[#64748B] font-normal">
                    / ${liveAvailableMargin.toFixed(2)}
                  </span>
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span
                  className="text-[#94A3B8] text-[11px]"
                  title={`Estimated loss at active stop-loss distance (${activeSlPct.toFixed(2)}% / $${derivedSlDistance.toFixed(2)} move)`}
                >
                  Est. Stop-Loss Risk ({isLivePositionSl ? 'Live SL' : `${activeSlPct.toFixed(2)}% SL`}):
                </span>
                <span className="text-[#F87171] font-bold">
                  ${estimatedSlRiskUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{' '}
                  <span className="text-[#94A3B8] text-[10px] font-normal">
                    (₹{estimatedSlRiskInr.toLocaleString('en-IN')})
                  </span>
                </span>
              </div>

              {/* Margin Utilization Progress Bar (<50% Green, 50-80% Amber, >80% Red) */}
              <div className="space-y-1.5 py-1.5 px-2.5 rounded-md bg-[#0E1626] border border-[#23324B]">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[#94A3B8] font-bold uppercase tracking-wider">
                    Margin Utilization
                  </span>
                  <span
                    className={`font-bold px-1.5 py-0.5 rounded text-[10px] border ${
                      utilizationPct > 80
                        ? 'text-[#F87171] bg-[#0E1626] border-[#23324B]'
                        : utilizationPct >= 50
                        ? 'text-[#F59E0B] bg-[#0E1626] border-[#23324B]'
                        : 'text-[#10B981] bg-[#0E1626] border-[#23324B]'
                    }`}
                  >
                    {utilizationPct.toFixed(1)}% {utilizationPct > 80 ? 'RED' : utilizationPct >= 50 ? 'AMBER' : 'GREEN ≤50%'}
                  </span>
                </div>

                <div className="w-full bg-[#060B14] border border-[#23324B] rounded-full h-2 overflow-hidden p-0.5">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      utilizationPct > 80
                        ? 'bg-[#F87171]'
                        : utilizationPct >= 50
                        ? 'bg-[#F59E0B]'
                        : 'bg-[#10B981]'
                    }`}
                    style={{ width: `${Math.min(100, Math.max(utilizationPct > 0 ? 3 : 0, utilizationPct))}%` }}
                  />
                </div>

                <div className="flex justify-between items-center text-[9px] text-[#64748B] pt-0.5">
                  <span className={utilizationPct < 50 ? 'text-[#10B981] font-bold' : ''}>
                    &lt;50% Green Cap
                  </span>
                  <span className={utilizationPct >= 50 && utilizationPct <= 80 ? 'text-[#F59E0B] font-bold' : ''}>
                    50–80% Amber
                  </span>
                  <span className={utilizationPct > 80 ? 'text-[#F87171] font-bold' : ''}>
                    &gt;80% Red
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1 border-t border-[#23324B]">
                <span className="text-[#94A3B8] text-[11px]">Est. Friction Drag:</span>
                <span className="text-[#F59E0B] font-bold">
                  ${friction.totalFrictionUsd.toFixed(2)}{' '}
                  <span className="text-[#94A3B8] text-[10px] font-normal">
                    (₹{friction.totalFrictionInr.toFixed(2)})
                  </span>
                </span>
              </div>
            </div>
          </div>

          {/* Bottom Safety Action */}
          <div className="pt-2 border-t border-[#23324B]">
            {isFixedLotsMode ? (
              <button
                type="button"
                onClick={handleResetToAuto}
                className={`btn-delta w-full uppercase tracking-wider text-xs ${
                  isMarginExceeded ? 'btn-danger' : 'btn-primary'
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>Reset to Auto Risk-Margin (≤ 50% Cap)</span>
              </button>
            ) : (
              <div className="flex items-center justify-between px-3 py-2 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] text-[#10B981]">
                <span className="flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
                  <span>Auto Risk-Margin Governing All 7 Pairs</span>
                </span>
                <span className="font-bold tabular-nums">{sized.limitingFactor}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
