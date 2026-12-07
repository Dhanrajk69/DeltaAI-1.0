import React from 'react';
import { ProfitLadder, CircularProgress as BaseCircularProgress } from './ProfitLadder';
import type { ContinuousProfitPalette } from '../utils/optionsProfitLadder';
import type { ProfitLadderStrategyType } from '../utils/profitLadder';

export interface LegacyCircularProgressProps {
  progress: number;
  displayLabel?: string;
  palette?: ContinuousProfitPalette;
  isHit?: boolean;
  isActive?: boolean;
  isDormant?: boolean;
  isReversing?: boolean;
  size?: number;
}

/**
 * Compatibility adapter over the lightweight 60fps SVG CircularProgress ring
 * for existing callers (e.g. OptionsLivePriceTracker).
 */
export const CircularProgress: React.FC<LegacyCircularProgressProps> = React.memo(({
  progress,
  displayLabel,
  palette,
  isHit = false,
  isDormant = false,
  isReversing = false,
  size = 44,
}) => {
  const color = isReversing
    ? '#F43F5E'
    : isHit
    ? '#10B981'
    : palette?.solid || '#38BDF8';

  return (
    <BaseCircularProgress
      percentage={progress}
      size={size}
      strokeWidth={4}
      color={color}
      trackColor="rgba(148, 163, 184, 0.14)"
      glowColor={palette?.ringGlow || palette?.glow}
      label={displayLabel}
      isReversing={isReversing}
      isCompleted={isHit && !isReversing}
      isLocked={isDormant}
    />
  );
});

CircularProgress.displayName = 'CircularProgress';

export interface ProfitLadderDashdarkProps {
  isShort: boolean;
  entryPrice: number;
  markPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
  activeTrade: any;
  activeTargetIndex?: number;
  unrealizedPnl?: number;
  isMicro15?: boolean;
  lotSize?: number;
  contracts?: number;
  symbol?: string;
  liveUsdInrRate?: number;
  currencyPrefix?: string;
  netBreakevenPrice?: number;
  totalFrictionUsd?: number;
  sniperStrategyMode?: string;
  strategyType?: ProfitLadderStrategyType;
}

/**
 * Compatibility wrapper forwarding directly to the global `ProfitLadder`
 * component backed by `src/utils/profitLadder.ts`.
 */
export const ProfitLadderDashdark: React.FC<ProfitLadderDashdarkProps> = React.memo(({
  isShort,
  entryPrice,
  markPrice,
  stopLoss,
  activeTrade,
  unrealizedPnl,
  isMicro15 = false,
  lotSize = 0.006,
  contracts,
  symbol,
  liveUsdInrRate = 85.0,
  currencyPrefix = '$',
  netBreakevenPrice,
  totalFrictionUsd,
  strategyType,
}) => {
  const isTradeActive = Boolean(
    activeTrade &&
      !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus)
  );

  const resolvedSide = activeTrade
    ? activeTrade.side === 'SHORT' || activeTrade.signal === 'SHORT'
      ? 'SHORT'
      : 'LONG'
    : isShort
    ? 'SHORT'
    : 'LONG';

  const resolvedStrategyType: ProfitLadderStrategyType =
    strategyType ||
    (activeTrade?.adoptedFromExchange && activeTrade?.strategy === 'Manual Terminal Order'
      ? 'MANUAL'
      : isMicro15
      ? 'PERP_MICRO_15'
      : 'PERP_STANDARD_50');

  const resolvedContracts =
    contracts ??
    activeTrade?.contractsCount ??
    activeTrade?.contracts ??
    undefined;

  const hitFlags: [boolean, boolean, boolean, boolean] = [
    Boolean(activeTrade?.tp1Hit),
    Boolean(activeTrade?.tp2Hit),
    Boolean(activeTrade?.tp3Hit),
    Boolean(activeTrade?.tp4Hit),
  ];

  return (
    <ProfitLadder
      side={resolvedSide}
      entryPrice={entryPrice}
      stopLoss={activeTrade?.initialStopLoss || stopLoss}
      activeStopLoss={activeTrade?.hybridRunnerTrailSl || activeTrade?.currentStopLoss || stopLoss}
      markPrice={markPrice}
      size={lotSize}
      contracts={resolvedContracts}
      strategyType={resolvedStrategyType}
      symbol={symbol}
      isTradeActive={isTradeActive}
      unrealizedPnlUsd={unrealizedPnl}
      hitFlags={hitFlags}
      usdInrRate={liveUsdInrRate}
      currencyPrefix={currencyPrefix}
      netBreakevenPrice={netBreakevenPrice}
      totalFrictionUsd={totalFrictionUsd}
    />
  );
});

ProfitLadderDashdark.displayName = 'ProfitLadderDashdark';
