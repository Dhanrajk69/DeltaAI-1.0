import React from 'react';
import {
  Activity,
  Compass,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Clock,
  TrendingUp,
  TrendingDown,
  Minus,
} from 'lucide-react';
import type { SniperStrategyMode } from '../types';
import {
  classifyMarketRegimePhase,
  type DirectionalBias,
  type MarketRegimePhase,
  type RegimeTimeframe,
  type SignalLifecycleStatus,
} from '../utils/regimeGates';
import { formatLadderPriceValue } from '../utils/profitLadder';
import { computePairCoinQty, getPairSpec } from '../utils/pairSpecs';

/* ============================================================================
 * 1. UNIFIED SNIPER ENGINE MODE BAR
 * Displays: AUTO REGIME | $15 MICRO | $25 SNAPBACK | $50 SWING | SMC FVG SWEEP
 * - Manual strategy selection explicitly disables AUTO REGIME.
 * - Re-enabling AUTO REGIME requires clicking AUTO REGIME explicitly.
 * - Responsive for Mac desktop & Android PWA (>=44px touch targets on mobile).
 * ============================================================================ */

export interface SniperModeBarProps {
  activeStrategyMode: SniperStrategyMode;
  autoRegimeEnabled: boolean;
  onSelectAutoRegime: () => void;
  onSelectStrategy: (mode: SniperStrategyMode) => void;
  compact?: boolean;
  feasibilityByStrategy?: Partial<
    Record<
      SniperStrategyMode,
      { status: 'FEASIBLE' | 'EXTENDED' | 'INFEASIBLE'; summary?: string }
    >
  >;
}

const MODE_BUTTONS: Array<{
  id: SniperStrategyMode;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    id: 'EMA_9_21_MOMENTUM_5M',
    label: '$15 MICRO',
    shortLabel: '$15 MICRO',
    hint: '5m EMA9/21 + CPR Scalp (AUTO band: ADX 18–25 inclusive)',
  },
  {
    id: 'PA_SNIPER_25',
    label: '$25 PA SNIPER',
    shortLabel: '$25 PA',
    hint: '4H/1H/15M/5M Pure Price Action (Liquidity Sweep + BOS/CHoCH + Displacement + FVG)',
  },
  {
    id: 'UNIFIED_MTF_PULLBACK',
    label: '$50 SWING',
    shortLabel: '$50 SWING',
    hint: '15m/1H MTF Pullback Breakout (AUTO band: ADX > 25)',
  },
  {
    id: 'SMC_FVG_SWEEP',
    label: 'SMC FVG SWEEP',
    shortLabel: 'SMC FVG',
    hint: 'Independent 24H Liquidity Sweep + 50% FVG CE (never forced into AUTO REGIME)',
  },
];

export const SniperModeBar: React.FC<SniperModeBarProps> = ({
  activeStrategyMode,
  autoRegimeEnabled,
  onSelectAutoRegime,
  onSelectStrategy,
  compact = false,
  feasibilityByStrategy,
}) => {
  const heightCls = compact
    ? 'min-h-[26px] py-0.5 px-1.5 text-[10px]'
    : 'min-h-[40px] sm:min-h-[30px] py-1 px-2 text-[10.5px]';

  return (
    <div
      className={`flex items-center ${compact ? 'flex-nowrap overflow-x-auto gap-0.5 p-0.5' : 'flex-wrap gap-1 p-1'} rounded-lg bg-[#0E1626] border border-[#23324B] max-w-full shrink-0`}
      role="tablist"
      aria-label="Sniper Engine Strategy Mode Bar"
      data-testid="sniper-mode-bar"
    >
      <button
        type="button"
        role="tab"
        aria-selected={autoRegimeEnabled}
        onClick={onSelectAutoRegime}
        title="AUTO REGIME Router: ADX < 18 → $25 PA SNIPER | 18–25 → $15 Micro | > 25 → $50 Swing (2 closed-bar confirmation + hysteresis + 15m min hold)"
        className={`inline-flex items-center justify-center gap-1 rounded font-mono font-semibold uppercase tracking-wide border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${heightCls} ${
          autoRegimeEnabled
            ? 'bg-[#38BDF8] text-[#082F49] border-[#38BDF8]'
            : 'bg-[#141E30] text-[#94A3B8] border-[#23324B] hover:text-[#E2E8F0]'
        }`}
      >
        <Compass className="w-3 h-3 shrink-0" />
        <span>AUTO REGIME</span>
      </button>

      <span className="hidden sm:inline-block h-3.5 w-px bg-[#23324B] mx-0.5 shrink-0" aria-hidden="true" />

      {MODE_BUTTONS.map((btn) => {
        const isManualSelected = !autoRegimeEnabled && activeStrategyMode === btn.id;
        const isAutoRoutedTarget = autoRegimeEnabled && activeStrategyMode === btn.id;
        const feas = feasibilityByStrategy?.[btn.id];
        const feasDot =
          feas?.status === 'FEASIBLE'
            ? 'bg-[#10B981]'
            : feas?.status === 'EXTENDED'
            ? 'bg-[#F59E0B]'
            : feas?.status === 'INFEASIBLE'
            ? 'bg-[#F87171]'
            : '';
        const feasHint = feas ? ` | Target: ${feas.status}${feas.summary ? ` (${feas.summary})` : ''}` : '';
        return (
          <button
            key={btn.id}
            type="button"
            role="tab"
            aria-selected={isManualSelected || isAutoRoutedTarget}
            onClick={() => onSelectStrategy(btn.id)}
            title={`${btn.hint}${feasHint} — Click to manually override AUTO REGIME`}
            className={`inline-flex items-center justify-center gap-1 rounded font-mono font-semibold uppercase tracking-wide border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${heightCls} ${
              isManualSelected
                ? 'bg-[#38BDF8] text-[#082F49] border-[#38BDF8]'
                : isAutoRoutedTarget
                ? 'bg-[#1B283E] text-[#E2E8F0] border-[#38BDF8]/70'
                : 'bg-[#141E30] text-[#94A3B8] border-[#23324B] hover:text-[#E2E8F0]'
            }`}
          >
            {feasDot && (
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${feasDot}`}
                aria-label={`Target ${feas?.status}`}
              />
            )}
            <span>{compact ? btn.shortLabel : btn.label}</span>
            {isAutoRoutedTarget && (
              <span className="text-[8.5px] font-mono font-bold text-[#38BDF8]">AUTO</span>
            )}
          </button>
        );
      })}
    </div>
  );
};

/* ============================================================================
 * 2. MARKET REGIME PANEL + SIGNAL STATUS
 * Displays:
 * - Phases: RANGING | TRANSITION | MOMENTUM | TRENDING
 * - ADX value & configurable timeframe (5m / 15m / 1h)
 * - Directional Bias (BULLISH | BEARISH | NEUTRAL — decoupled from ADX)
 * - Selected Strategy & Eligibility (ELIGIBLE / NO TRADE)
 * - Authoritative Signal Status: WAITING | LONG SIGNAL | SHORT SIGNAL |
 *   VALIDATING | ORDER PENDING | POSITION ACTIVE | NO TRADE | INVALIDATED
 * ============================================================================ */

export interface MarketRegimePanelProps {
  adx: number;
  regimeTimeframe: RegimeTimeframe;
  onChangeRegimeTimeframe?: (tf: RegimeTimeframe) => void;
  directionalBias: DirectionalBias;
  selectedStrategy: SniperStrategyMode;
  autoRegimeEnabled: boolean;
  isEligible: boolean;
  eligibilityReason: string;
  signalStatus: SignalLifecycleStatus;
  signalDetail?: string;
  pendingCandidate?: SniperStrategyMode | null;
  consecutiveConfirmations?: number;
  requiredConfirmations?: number;
}

const REGIME_PHASES: Array<{ id: MarketRegimePhase; band: string }> = [
  { id: 'RANGING', band: '<15' },
  { id: 'TRANSITION', band: '15–18' },
  { id: 'MOMENTUM', band: '18–25' },
  { id: 'TRENDING', band: '>25' },
];

const STRATEGY_DISPLAY_NAME: Record<SniperStrategyMode, string> = {
  EMA_9_21_MOMENTUM_5M: '$15 MICRO',
  PA_SNIPER_25: '$25 PA SNIPER',
  CAMARILLA_SNAPBACK_25: '$25 PA SNIPER',
  UNIFIED_MTF_PULLBACK: '$50 SWING',
  SMC_FVG_SWEEP: 'SMC FVG SWEEP',
};

function getSignalStatusTone(status: SignalLifecycleStatus): string {
  switch (status) {
    case 'LONG SIGNAL':
      return 'text-[#10B981] border-[#10B981]/50';
    case 'SHORT SIGNAL':
      return 'text-[#F87171] border-[#F87171]/50';
    case 'POSITION ACTIVE':
      return 'text-[#38BDF8] border-[#38BDF8]/50';
    case 'ORDER PENDING':
    case 'VALIDATING':
      return 'text-[#F59E0B] border-[#F59E0B]/50';
    case 'INVALIDATED':
      return 'text-[#F87171] border-[#23324B]';
    case 'NO TRADE':
    case 'WAITING':
    default:
      return 'text-[#94A3B8] border-[#23324B]';
  }
}

export const MarketRegimePanel: React.FC<MarketRegimePanelProps> = ({
  adx,
  regimeTimeframe,
  onChangeRegimeTimeframe,
  directionalBias,
  selectedStrategy,
  autoRegimeEnabled,
  isEligible,
  eligibilityReason,
  signalStatus,
  signalDetail,
  pendingCandidate,
  consecutiveConfirmations = 0,
  requiredConfirmations = 2,
}) => {
  const activePhase = classifyMarketRegimePhase(adx);
  const safeAdx = Number.isFinite(adx) && adx > 0 ? adx : 0;

  return (
    <section
      className="rounded-lg border border-[#23324B] bg-[#141E30] p-3.5 space-y-3 min-w-0 max-w-full"
      aria-label="Market Regime and Signal Status"
      data-testid="market-regime-panel"
    >
      {/* Top Row: Regime Phases + Signal Lifecycle Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#23324B] min-w-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0] whitespace-nowrap">
            <Activity className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
            <span>Market Regime</span>
          </div>

          {/* 4-Phase Regime Strip */}
          <div className="inline-flex flex-wrap items-center gap-1 bg-[#0E1626] border border-[#23324B] rounded-md p-0.5 font-mono tabular-nums text-[10px]">
            {REGIME_PHASES.map((phase) => {
              const isCurrent = activePhase === phase.id;
              return (
                <span
                  key={phase.id}
                  className={`px-2 py-0.5 rounded font-semibold whitespace-nowrap ${
                    isCurrent
                      ? 'bg-[#1B283E] text-[#E2E8F0] border border-[#38BDF8]/60'
                      : 'text-[#64748B] border border-transparent'
                  }`}
                >
                  {phase.id} <span className="text-[9px] opacity-75">{phase.band}</span>
                </span>
              );
            })}
          </div>
        </div>

        {/* Authoritative Signal Lifecycle Readout */}
        <div
          className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#0E1626] border font-mono tabular-nums text-[11px] font-bold tracking-wide whitespace-nowrap ${getSignalStatusTone(
            signalStatus
          )}`}
          data-testid="signal-lifecycle-status"
          title={signalDetail || signalStatus}
        >
          <span className="text-[10px] font-medium text-[#64748B] uppercase">Signal:</span>
          <span>{signalStatus}</span>
        </div>
      </div>

      {/* Metrics Grid: ADX + Timeframe | Directional Bias | Selected Strategy | Eligibility */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5 font-mono tabular-nums">
        {/* 1. ADX & Configurable Timeframe */}
        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-3 py-2 flex flex-col justify-between gap-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
              ADX(14) · Strength Only
            </span>
            <div className="inline-flex items-center gap-0.5 bg-[#141E30] border border-[#23324B] rounded p-0.5">
              {(['5m', '15m', '1h'] as RegimeTimeframe[]).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => onChangeRegimeTimeframe?.(tf)}
                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase cursor-pointer transition-colors ${
                    regimeTimeframe === tf
                      ? 'bg-[#38BDF8] text-[#082F49]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                  title={`Evaluate AUTO REGIME ADX on closed ${tf} candles`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-base font-bold text-[#F8FAFC]">
              {safeAdx > 0 ? safeAdx.toFixed(1) : '--'}
            </span>
            <span className="text-[10px] text-[#94A3B8] truncate">
              {pendingCandidate
                ? `Shift ${consecutiveConfirmations}/${requiredConfirmations} → ${STRATEGY_DISPLAY_NAME[pendingCandidate]}`
                : `${regimeTimeframe.toUpperCase()} Closed`}
            </span>
          </div>
        </div>

        {/* 2. Directional Bias (Decoupled from ADX) */}
        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-3 py-2 flex flex-col justify-between gap-1 min-w-0">
          <span className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
            Directional Bias (EMA + Structure)
          </span>
          <div className="flex items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1 text-sm font-bold ${
                directionalBias === 'BULLISH'
                  ? 'text-[#10B981]'
                  : directionalBias === 'BEARISH'
                  ? 'text-[#F87171]'
                  : 'text-[#94A3B8]'
              }`}
            >
              {directionalBias === 'BULLISH' ? (
                <TrendingUp className="w-3.5 h-3.5 shrink-0" />
              ) : directionalBias === 'BEARISH' ? (
                <TrendingDown className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Minus className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{directionalBias}</span>
            </span>
            <span className="text-[10px] text-[#64748B]">Non-ADX</span>
          </div>
        </div>

        {/* 3. Selected Strategy */}
        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-3 py-2 flex flex-col justify-between gap-1 min-w-0">
          <span className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
            Selected Strategy
          </span>
          <div className="flex items-baseline justify-between gap-2 min-w-0">
            <span className="text-sm font-bold text-[#E2E8F0] truncate">
              {STRATEGY_DISPLAY_NAME[selectedStrategy]}
            </span>
            <span className="text-[10px] font-semibold text-[#38BDF8] shrink-0">
              {selectedStrategy === 'SMC_FVG_SWEEP'
                ? 'INDEPENDENT'
                : autoRegimeEnabled
                ? 'AUTO'
                : 'MANUAL'}
            </span>
          </div>
        </div>

        {/* 4. Strategy Eligibility */}
        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-3 py-2 flex flex-col justify-between gap-1 min-w-0">
          <span className="text-[10px] uppercase tracking-wider text-[#94A3B8]">
            Strategy Eligibility
          </span>
          <div className="flex items-center justify-between gap-2 min-w-0">
            <span
              className={`text-sm font-bold whitespace-nowrap ${
                isEligible ? 'text-[#10B981]' : 'text-[#F59E0B]'
              }`}
            >
              {isEligible ? 'ELIGIBLE' : 'NO TRADE'}
            </span>
            <span
              className="text-[10px] text-[#94A3B8] truncate"
              title={eligibilityReason}
            >
              {eligibilityReason}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};

/* ============================================================================
 * 3. ACTIVE POSITION PANEL
 * Displays authoritative synchronized position telemetry:
 * Entry, Initial SL, Active Trailed SL, TP1/TP2/TP3, Current Stage,
 * Protected Floor, Actual Quantity, Owner Strategy, Signal ID, Exchange Sync.
 * ============================================================================ */

export interface ActivePositionPanelProps {
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  initialStopLoss: number;
  activeStopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  currentStageLabel: string;
  protectedFloorPrice: number;
  protectedFloorR?: number;
  contracts: number;
  coinQty?: number;
  ownerStrategyId?: string;
  signalId?: string;
  exchangeSyncStatus: string;
  exchangeSyncError?: string | null;
  isReconciling?: boolean;
  onReconcile?: () => void;
}

export const ActivePositionPanel: React.FC<ActivePositionPanelProps> = ({
  symbol,
  side,
  entryPrice,
  initialStopLoss,
  activeStopLoss,
  tp1,
  tp2,
  tp3,
  currentStageLabel,
  protectedFloorPrice,
  protectedFloorR,
  contracts,
  coinQty,
  ownerStrategyId,
  signalId,
  exchangeSyncStatus,
  exchangeSyncError,
  isReconciling = false,
  onReconcile,
}) => {
  const spec = getPairSpec(symbol);
  const resolvedCoinQty =
    typeof coinQty === 'number' && coinQty > 0 ? coinQty : computePairCoinQty(contracts, symbol);
  const isShort = side === 'SHORT';
  const normalizedSync = String(exchangeSyncStatus || 'SYNCED').toUpperCase();
  const isSyncHealthy = normalizedSync === 'SYNCED';
  const isSyncFailed = normalizedSync === 'FAILED';

  return (
    <section
      className="rounded-lg border border-[#23324B] bg-[#141E30] p-3.5 space-y-3 min-w-0 max-w-full"
      aria-label="Active Position Overview"
      data-testid="active-position-panel"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B] min-w-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0 font-mono tabular-nums">
          <span className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wide">
            Active Position
          </span>
          <span
            className={`px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[11px] font-bold ${
              isShort ? 'text-[#F87171]' : 'text-[#10B981]'
            }`}
          >
            {symbol} · {side}
          </span>
          {ownerStrategyId && (
            <span className="text-[10.5px] text-[#94A3B8]">
              Owner: <strong className="text-[#E2E8F0]">{ownerStrategyId}</strong>
            </span>
          )}
          {signalId && (
            <span className="text-[10px] text-[#64748B] truncate max-w-[200px]" title={signalId}>
              ID: {signalId}
            </span>
          )}
        </div>

        {/* Exchange Sync Status & Reconcile Action */}
        <div className="flex items-center gap-2 font-mono tabular-nums text-[10.5px]">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B] font-semibold ${
              isSyncHealthy
                ? 'text-[#10B981]'
                : isSyncFailed
                ? 'text-[#F87171]'
                : 'text-[#F59E0B]'
            }`}
            title={exchangeSyncError || `Exchange sync status: ${normalizedSync}`}
          >
            {isSyncHealthy ? (
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            ) : isSyncFailed ? (
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Clock className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>EXCHANGE: {normalizedSync}</span>
          </span>

          {onReconcile && (
            <button
              type="button"
              onClick={onReconcile}
              disabled={isReconciling}
              className="min-h-[32px] px-2.5 py-1 rounded-md bg-[#0E1626] border border-[#23324B] text-[#E2E8F0] hover:border-[#38BDF8] text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              title="Reconcile internal position ownership and protective stops with live Delta Exchange"
            >
              <RefreshCw className={`w-3 h-3 ${isReconciling ? 'animate-spin' : ''}`} />
              <span>Reconcile</span>
            </button>
          )}
        </div>
      </div>

      {/* Primary Data Grid: 9 Authoritative Position Readouts */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 font-mono tabular-nums">
        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-[#94A3B8] uppercase">Entry Price</div>
          <div className="text-sm font-bold text-[#F8FAFC] mt-0.5 truncate">
            ${formatLadderPriceValue(entryPrice, symbol)}
          </div>
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-[#F87171] uppercase">Initial SL</div>
          <div className="text-sm font-bold text-[#E2E8F0] mt-0.5 truncate">
            ${formatLadderPriceValue(initialStopLoss, symbol)}
          </div>
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-[#10B981] uppercase">Active Trailed SL</div>
          <div className="text-sm font-bold text-[#10B981] mt-0.5 truncate">
            ${formatLadderPriceValue(activeStopLoss, symbol)}
          </div>
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-[#94A3B8] uppercase">Current Stage</div>
          <div className="text-xs font-bold text-[#38BDF8] mt-1 truncate">
            {currentStageLabel}
          </div>
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-[#94A3B8] uppercase">Actual Quantity</div>
          <div className="text-sm font-bold text-[#F8FAFC] mt-0.5 truncate">
            {contracts} cts{' '}
            <span className="text-[10.5px] font-normal text-[#94A3B8]">
              ({resolvedCoinQty.toFixed(4)} {spec.baseAsset})
            </span>
          </div>
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-[#38BDF8] uppercase">TP1 (1.5R)</div>
          <div className="text-xs font-bold text-[#E2E8F0] mt-0.5 truncate">
            ${formatLadderPriceValue(tp1, symbol)}
          </div>
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-[#10B981] uppercase">TP2 (2.5R)</div>
          <div className="text-xs font-bold text-[#E2E8F0] mt-0.5 truncate">
            ${formatLadderPriceValue(tp2, symbol)}
          </div>
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0">
          <div className="text-[10px] text-[#34D399] uppercase">TP3 (3.5R)</div>
          <div className="text-xs font-bold text-[#E2E8F0] mt-0.5 truncate">
            ${formatLadderPriceValue(tp3, symbol)}
          </div>
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#0E1626] px-2.5 py-2 min-w-0 col-span-2">
          <div className="text-[10px] text-[#94A3B8] uppercase">Protected Floor</div>
          <div className="text-xs font-bold text-[#E2E8F0] mt-0.5 truncate">
            ${formatLadderPriceValue(protectedFloorPrice, symbol)}
            {typeof protectedFloorR === 'number' && Number.isFinite(protectedFloorR) && (
              <span
                className={`ml-1.5 ${
                  protectedFloorR >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                }`}
              >
                ({protectedFloorR >= 0 ? '+' : ''}
                {protectedFloorR.toFixed(2)}R)
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
