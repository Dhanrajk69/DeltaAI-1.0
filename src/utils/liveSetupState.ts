/**
 * Single Authoritative Live Setup State Builder (DeltaAI Unified Source of Truth)
 * Shared across:
 * - Top LIVE PULSE Marquee (FlashLiveStream.tsx)
 * - Trading Intelligence ACTION Strip & Telemetry Pills (App.tsx)
 * - Candlestick Chart Staged LONG / SHORT Overlays (InteractiveChart.tsx)
 * - PERPETUALS EXECUTION CONTROL Inputs (ExecutionCockpit.tsx & ProDeskTerminal.tsx)
 * - 4-Stage Profit Ladder & Auto-Hedge Shield (ProfitLadder.tsx & profitLadder.ts)
 * - 24/7 Headless Server Authority (serverAutoEngine.ts)
 * - Historical Backtester (DeltaHistoricalBacktester.tsx & backtestEngine.ts)
 */

import { computeInstrumentAwareOrderSize, getPairSpec, roundPriceToPairTick } from './pairSpecs';
import { evaluateMarketRegime, type UnifiedMarketRegime } from './regimeGates';
import {
  computeDynamicAtrSlAndContracts,
  computeStrategyTargetLadderLevels,
  type ProfitLadderSide,
} from './profitLadder';
import {
  clampStrategyAutoHedgeTriggerR,
  compute5mMicroCrossStructure,
  computeMicro15StructuralSl,
  evaluateMicro15AntiChasePullback,
  evaluateStrictMicro15EmaCross,
  getStrategyContextProfile,
  resolveEffectiveDailyRiskCap,
} from './strategyContext';
import { resolveUnifiedMicroGate01Direction } from './unifiedConfluence';

export interface BuildLiveSetupStateParams {
  symbol: string;
  side?: 'LONG' | 'SHORT' | 'NEUTRAL';
  directionalBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  markPrice: number;
  activeTrade?: any;
  currentSignal?: any;
  candles5m?: any[];
  fvgCe?: number;
  atr5m?: number;
  walletEquityUsd?: number;
  dailyNetPnlUsd?: number;
  configuredMaxRiskPct?: number;
  strategyMode?: string;
  autoHedgeTriggerR?: number;
  cpr5mWidthPct?: number;
  allGatesPassed?: boolean;
}

export type RecommendedStrategyMode =
  | 'EMA_9_21_MOMENTUM_5M'
  | 'PA_SNIPER_25'
  | 'CAMARILLA_SNAPBACK_25'
  | 'UNIFIED_MTF_PULLBACK';

export interface CprRouteTierInfo {
  cpr5mWidthPct: number;
  cprRegime: 'Narrow' | 'Average' | 'Wide';
  cprTargetRoute: '$15 Target' | '$25 Target' | '$50 Target';
  targetTierLabel: '$15 Target' | '$25 Target' | '$50 Target';
  shortTierBadge: '$15' | '$25' | '$50';
  recommendedStrategyMode: RecommendedStrategyMode;
  cprRoutePillLabel: string;
  camarillaDisabledByTrend: boolean;
}

export function resolveCprRouteTier(
  rawWidthPct?: number,
  opts?: { adx14?: number; is15mMtfAligned?: boolean }
): CprRouteTierInfo {
  const numeric = Number(rawWidthPct);
  const cpr5mWidthPct =
    Number.isFinite(numeric) && numeric > 0 ? +numeric.toFixed(2) : 0.14;
  const cprRegime: 'Narrow' | 'Average' | 'Wide' =
    cpr5mWidthPct < 0.2 ? 'Narrow' : cpr5mWidthPct <= 0.45 ? 'Average' : 'Wide';

  const hasValidAdx =
    typeof opts?.adx14 === 'number' && Number.isFinite(opts.adx14) && opts.adx14 > 0;
  const adx14 = hasValidAdx ? Number(opts!.adx14) : 0;
  const is15mMtfAligned = opts?.is15mMtfAligned === true;

  // STRICT REGIME ROUTING RULE:
  // - Restrict Camarilla Snapback ($25 Target) strictly to low-volatility range regimes (ADX(14) < 18).
  // - Whenever ADX(14) >= 18, automatically disable Camarilla Snapback and route Auto-Regime to
  //   trend-following pullbacks ($15 Target when 5M CPR is Narrow, or $50 Target when 15M MTF trend is aligned).
  if (hasValidAdx && adx14 < 18) {
    return {
      cpr5mWidthPct,
      cprRegime,
      cprTargetRoute: '$25 Target',
      targetTierLabel: '$25 Target',
      shortTierBadge: '$25',
      recommendedStrategyMode: 'PA_SNIPER_25',
      cprRoutePillLabel: `${cprRegime.toUpperCase()} STRUCTURE · $25 PA SNIPER (Pure Price Action)`,
      camarillaDisabledByTrend: false,
    };
  }

  if (hasValidAdx && adx14 >= 18) {
    if (cpr5mWidthPct >= 0.40 || cprRegime === 'Wide') {
      return {
        cpr5mWidthPct,
        cprRegime,
        cprTargetRoute: '$50 Target',
        targetTierLabel: '$50 Target',
        shortTierBadge: '$50',
        recommendedStrategyMode: 'UNIFIED_MTF_PULLBACK',
        cprRoutePillLabel: `5M CPR ${cpr5mWidthPct.toFixed(2)}% (≥0.40%) · ADX ${adx14.toFixed(1)} → $50 Swing`,
        camarillaDisabledByTrend: true,
      };
    }
    if (is15mMtfAligned && adx14 > 25) {
      return {
        cpr5mWidthPct,
        cprRegime,
        cprTargetRoute: '$50 Target',
        targetTierLabel: '$50 Target',
        shortTierBadge: '$50',
        recommendedStrategyMode: 'UNIFIED_MTF_PULLBACK',
        cprRoutePillLabel: `TREND ADX ${adx14.toFixed(1)} (15M MTF) → $50 Target`,
        camarillaDisabledByTrend: true,
      };
    }
    return {
      cpr5mWidthPct,
      cprRegime,
      cprTargetRoute: '$15 Target',
      targetTierLabel: '$15 Target',
      shortTierBadge: '$15',
      recommendedStrategyMode: 'EMA_9_21_MOMENTUM_5M',
      cprRoutePillLabel: `5M CPR ${cpr5mWidthPct.toFixed(2)}% (<0.40%) · ADX ${adx14.toFixed(1)} → $15 Micro`,
      camarillaDisabledByTrend: true,
    };
  }

  // Fallback when ADX is not provided
  if (cprRegime === 'Narrow') {
    return {
      cpr5mWidthPct,
      cprRegime,
      cprTargetRoute: '$15 Target',
      targetTierLabel: '$15 Target',
      shortTierBadge: '$15',
      recommendedStrategyMode: 'EMA_9_21_MOMENTUM_5M',
      cprRoutePillLabel: `NARROW CPR (${cpr5mWidthPct.toFixed(2)}%) → $15 Target`,
      camarillaDisabledByTrend: false,
    };
  }
  if (cprRegime === 'Average') {
    return {
      cpr5mWidthPct,
      cprRegime,
      cprTargetRoute: '$25 Target',
      targetTierLabel: '$25 Target',
      shortTierBadge: '$25',
      recommendedStrategyMode: 'PA_SNIPER_25',
      cprRoutePillLabel: `$25 PA SNIPER (Pure Price Action) → $25 Target`,
      camarillaDisabledByTrend: false,
    };
  }
  return {
    cpr5mWidthPct,
    cprRegime,
    cprTargetRoute: '$50 Target',
    targetTierLabel: '$50 Target',
    shortTierBadge: '$50',
    recommendedStrategyMode: 'UNIFIED_MTF_PULLBACK',
    cprRoutePillLabel: `WIDE CPR (${cpr5mWidthPct.toFixed(2)}%) → $50 Target`,
    camarillaDisabledByTrend: false,
  };
}

export interface LiveSetupState {
  symbol: string;
  side: 'LONG' | 'SHORT';
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  isTradeActive: boolean;
  entryPrice: number;
  stopLossPrice: number;
  oneRDistance: number;
  tp1Price: number; // 1.5R (40% bank, BE buffer)
  tp2Price: number; // 2.5R (30% bank, ratchet SL to TP1)
  tp3Price: number; // 3.5R (20% bank, 10% runner)
  tp4Price: number; // 4.5R / runner floor
  autoHedgePrice: number; // strictly entryPrice - 0.35 * oneRDistance for LONG, entryPrice + 0.35 * oneRDistance for SHORT
  autoHedgeTriggerR: number; // default -0.35
  contractSize: number; // strictly capped at 1.0% wallet equity risk budget
  coinSize: number;
  riskBudgetUsd: number;
  cpr5mWidthPct: number;
  cprRegime: 'Narrow' | 'Average' | 'Wide';
  cprTargetRoute: '$15 Target' | '$25 Target' | '$50 Target';
  targetTierLabel: '$15 Target' | '$25 Target' | '$50 Target';
  shortTierBadge: '$15' | '$25' | '$50';
  recommendedStrategyMode: RecommendedStrategyMode;
  cprRoutePillLabel: string;
  emaDistanceAtr: number;
  maxAtrMultiplier: number;
  antiExhaustionPass: boolean;
  pullbackTargetText: string;
  adx: number;
  adxRising: boolean;
  regime: UnifiedMarketRegime;
  regimeLabel: string;
  isStagedDiverged: boolean;
}

/**
 * Builds the authoritative LiveSetupState ensuring 100% telemetry and price parity across the app.
 */
export function buildLiveSetupState(params: BuildLiveSetupStateParams): LiveSetupState {
  const symbol = String(params.symbol || 'BTCUSD').toUpperCase();
  const spec = getPairSpec(symbol);
  const markPrice = Number(params.markPrice) > 0 ? Number(params.markPrice) : 80000;

  const isTradeActive = Boolean(
    params.activeTrade?.entryPrice && Number(params.activeTrade.entryPrice) > 0
  );

  const activeTradeDir: 'LONG' | 'SHORT' | null =
    params.activeTrade?.side === 'SHORT' || params.activeTrade?.direction === 'SHORT'
      ? 'SHORT'
      : params.activeTrade?.side === 'LONG' || params.activeTrade?.direction === 'LONG'
      ? 'LONG'
      : null;

  const signalDir: 'LONG' | 'SHORT' | null =
    params.currentSignal?.signal === 'SHORT'
      ? 'SHORT'
      : params.currentSignal?.signal === 'LONG'
      ? 'LONG'
      : null;

  const explicitParamSide: 'LONG' | 'SHORT' | 'NEUTRAL' | null =
    params.side === 'SHORT' || params.side === 'LONG' || params.side === 'NEUTRAL'
      ? params.side
      : null;

  const biasDir: 'LONG' | 'SHORT' | 'NEUTRAL' | null =
    params.directionalBias === 'BULLISH'
      ? 'LONG'
      : params.directionalBias === 'BEARISH'
      ? 'SHORT'
      : params.directionalBias === 'NEUTRAL'
      ? 'NEUTRAL'
      : null;

  const preliminaryStrategyProfile = getStrategyContextProfile(
    params.strategyMode || params.currentSignal?.sniperStrategyMode
  );
  const isMicro15Precheck = preliminaryStrategyProfile.id === 'EMA_9_21_MOMENTUM_5M';
  const strictMicroPrecheck =
    isMicro15Precheck && Array.isArray(params.candles5m) && params.candles5m.length >= 23
      ? evaluateStrictMicro15EmaCross(params.candles5m, {
          useLastClosedBar: true,
          atr5mOverride: Number(params.atr5m || params.currentSignal?.camarilla?.atr5m || 0) || undefined,
        })
      : null;
  const unifiedMicroGate01 =
    isMicro15Precheck && Array.isArray(params.candles5m) && params.candles5m.length >= 23
      ? resolveUnifiedMicroGate01Direction(
          params.candles5m,
          params.currentSignal?.unifiedGatesResult?.sharedMetrics?.rsi14
        )
      : null;
  const unifiedAllPassed = Boolean(
    params.allGatesPassed ??
      params.currentSignal?.allGatesPassed ??
      params.currentSignal?.unifiedGatesResult?.allPassed
  );

  const direction: 'LONG' | 'SHORT' | 'NEUTRAL' =
    isTradeActive && activeTradeDir
      ? activeTradeDir
      : isMicro15Precheck
      ? unifiedMicroGate01?.gate01Passed && unifiedMicroGate01.direction !== 'NEUTRAL'
        ? unifiedMicroGate01.direction
        : unifiedAllPassed
        ? explicitParamSide === 'LONG' || explicitParamSide === 'SHORT'
          ? explicitParamSide
          : signalDir || (unifiedMicroGate01?.emaAlignedDirection !== 'NEUTRAL' ? unifiedMicroGate01?.emaAlignedDirection : 'LONG') || 'LONG'
        : 'NEUTRAL'
      : explicitParamSide === 'NEUTRAL'
      ? 'NEUTRAL'
      : explicitParamSide === 'LONG' || explicitParamSide === 'SHORT'
      ? explicitParamSide
      : signalDir
      ? signalDir
      : biasDir
      ? biasDir
      : 'NEUTRAL';

  const side: 'LONG' | 'SHORT' =
    isTradeActive && activeTradeDir
      ? activeTradeDir
      : isMicro15Precheck && unifiedMicroGate01?.direction && unifiedMicroGate01.direction !== 'NEUTRAL'
      ? unifiedMicroGate01.direction
      : isMicro15Precheck && unifiedMicroGate01?.emaAlignedDirection && unifiedMicroGate01.emaAlignedDirection !== 'NEUTRAL'
      ? unifiedMicroGate01.emaAlignedDirection
      : activeTradeDir === 'SHORT' ||
        explicitParamSide === 'SHORT' ||
        signalDir === 'SHORT' ||
        biasDir === 'SHORT'
      ? 'SHORT'
      : 'LONG';

  // Maker post_only reference prices (0.02% offset)
  const bestBid = +(markPrice * 0.9998);
  const bestAsk = +(markPrice * 1.0002);
  const fvgCe = Number(params.fvgCe || 0);
  const isFvgNear = fvgCe > 0 && Math.abs(markPrice - fvgCe) / markPrice <= 0.02;

  const autoSyncMakerEntry =
    side === 'SHORT'
      ? isFvgNear
        ? Math.max(bestAsk, fvgCe)
        : bestAsk
      : isFvgNear
      ? Math.min(bestBid, fvgCe)
      : bestBid;

  const candidateEntry = Number(
    (isTradeActive ? params.activeTrade.entryPrice : 0) ||
      params.currentSignal?.entryPrice ||
      autoSyncMakerEntry
  );

  // Divergence check: if candidate price diverges > 2% from live spot for unexecuted staged order
  const isStagedDiverged =
    !isTradeActive &&
    markPrice > 0 &&
    candidateEntry > 0 &&
    Math.abs(markPrice - candidateEntry) / markPrice > 0.02;

  const resolvedRawEntry = isTradeActive
    ? params.activeTrade.entryPrice
    : isStagedDiverged
    ? autoSyncMakerEntry
    : candidateEntry > 0
    ? candidateEntry
    : autoSyncMakerEntry;

  const entryPrice = roundPriceToPairTick(resolvedRawEntry, symbol);

  // ATR & default 1R Distance fallback
  const safeAtr = Number(
    params.atr5m ||
      params.currentSignal?.camarilla?.atr5m ||
      params.currentSignal?.atr14_5m ||
      markPrice * 0.003
  );
  const defaultOneR = roundPriceToPairTick(
    Math.max(1.5 * safeAtr, entryPrice * 0.0045, spec.tickSize),
    symbol
  );

  // 4-Stage Profit Ladder: strategy-isolated R-multiples (Camarilla honors VWAP/EMA21 TP1 & Central Pivot P TP2 when valid)
  const activeStrategyProfile = getStrategyContextProfile(
    params.strategyMode || params.currentSignal?.sniperStrategyMode
  );
  const isMicro15Active = activeStrategyProfile.id === 'EMA_9_21_MOMENTUM_5M';
  const isPaSniperActive = activeStrategyProfile.id === 'PA_SNIPER_25';
  const isCamarillaActive = !isPaSniperActive && activeStrategyProfile.id === 'CAMARILLA_SNAPBACK_25';
  const camH3 = Number(params.currentSignal?.camarilla?.h3 || 0);
  const camL3 = Number(params.currentSignal?.camarilla?.l3 || 0);

  // Stop Loss calculation (1.0R risk)
  const candidateInitialSl = Number(
    (isTradeActive && params.activeTrade?.initialStopLoss) ||
      params.currentSignal?.initialStopLoss ||
      0
  );
  const candidateActiveSl = Number(
    (isTradeActive && (params.activeTrade?.currentStopLoss || params.activeTrade?.initialStopLoss)) ||
      params.currentSignal?.initialStopLoss ||
      0
  );
  const slDiverged =
    !isTradeActive &&
    candidateActiveSl > 0 &&
    Math.abs(entryPrice - candidateActiveSl) > defaultOneR * 2.5;

  let rawSl =
    isTradeActive && candidateActiveSl > 0
      ? candidateActiveSl
      : !slDiverged && candidateActiveSl > 0
      ? candidateActiveSl
      : side === 'SHORT'
      ? entryPrice + defaultOneR
      : Math.max(spec.tickSize, entryPrice - defaultOneR);

  // Hard 1.5x ATR minimum SL floor + beyond FVG 50% CE / H3 / L3 structural boundary for $15 Target
  if (!isTradeActive && isMicro15Active) {
    const structSl = computeMicro15StructuralSl({
      entryPrice,
      side,
      atr5m: safeAtr,
      calculatedSlDistance: Math.abs(entryPrice - rawSl),
      fvg50Ce: fvgCe,
      camarillaH3: camH3,
      camarillaL3: camL3,
      tickSize: spec.tickSize,
    });
    rawSl = structSl.stopLoss;
  }

  const stopLossPrice = roundPriceToPairTick(rawSl, symbol);

  // Authoritative 1R distance MUST equal |entryPrice - initialStopLoss| (and >= 1.5x ATR for $15 Target)
  const anchorSlForOneR =
    isTradeActive && candidateInitialSl > 0
      ? roundPriceToPairTick(candidateInitialSl, symbol)
      : stopLossPrice;
  const actualSlDistance = Math.abs(entryPrice - anchorSlForOneR);
  const oneRDistance = roundPriceToPairTick(
    isMicro15Active && !isTradeActive
      ? Math.max(actualSlDistance, 1.5 * safeAtr, spec.tickSize)
      : actualSlDistance >= spec.tickSize
      ? actualSlDistance
      : defaultOneR,
    symbol
  );

  // Position Sizing strictly capped at recovery-adjusted Max Risk % (0.5% if daily PnL < 0, else 1.0%)
  // and dynamically sized from widened 1R Distance = Math.max(calculatedSlDistance, 1.5 * atr5m)
  const walletEquityUsd = Math.max(50, Number(params.walletEquityUsd || 1000));
  const dailyRiskCap = resolveEffectiveDailyRiskCap({
    dailyNetPnlUsd: Number(params.dailyNetPnlUsd ?? 0),
    walletEquityUsd,
    configuredMaxRiskPct: params.configuredMaxRiskPct,
  });
  const riskBudgetUsd = +((walletEquityUsd * dailyRiskCap.effectiveMaxRiskPct) / 100).toFixed(2);
  const authoritativeSized = computeInstrumentAwareOrderSize({
    pair: symbol,
    strategyMode: params.strategyMode,
    mode: (params as { tradingMode?: string }).tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
    availableMarginUsd: walletEquityUsd,
    availableEquityUsd: walletEquityUsd,
    markPrice: entryPrice,
    slDistanceUsd: oneRDistance,
    atr14: safeAtr,
    leverage: Number((params as { leverage?: number }).leverage || 10),
    maxRiskPerTradePct: dailyRiskCap.effectiveMaxRiskPct,
    maxMarginUtilPct: 50,
  });
  const contractSize = Math.max(1, authoritativeSized.effectiveContracts || 1);
  const coinSize = +(contractSize * spec.contractSize).toFixed(8);

  const camSnapTargets = params.currentSignal?.camarillaSnapback;
  const [tp1Mult, tp2Mult, tp3Mult, tp4Mult] = activeStrategyProfile.tpRMultiples;
  const sign = side === 'LONG' ? 1 : -1;

  const microLadderLevels = isMicro15Active
    ? computeStrategyTargetLadderLevels({
        side: side as ProfitLadderSide,
        entryPrice,
        contracts: contractSize,
        strategyType: 'PERP_MICRO_15',
        symbol,
        stopLoss: stopLossPrice,
        slDistance: oneRDistance,
        atr5m: safeAtr,
      })
    : null;

  const defaultTp1 = microLadderLevels
    ? microLadderLevels.tp1
    : Math.max(spec.tickSize, entryPrice + sign * (oneRDistance * tp1Mult));
  const defaultTp2 = microLadderLevels
    ? microLadderLevels.tp2
    : Math.max(spec.tickSize, entryPrice + sign * (oneRDistance * tp2Mult));
  const defaultTp3 = microLadderLevels
    ? microLadderLevels.tp3
    : Math.max(spec.tickSize, entryPrice + sign * (oneRDistance * tp3Mult));
  const defaultTp4 = microLadderLevels
    ? microLadderLevels.tp4
    : Math.max(spec.tickSize, entryPrice + sign * (oneRDistance * tp4Mult));

  const camTp1Valid =
    isCamarillaActive &&
    Number(camSnapTargets?.tp1Price) > 0 &&
    (side === 'LONG'
      ? Number(camSnapTargets.tp1Price) > entryPrice
      : Number(camSnapTargets.tp1Price) < entryPrice);
  const camTp2Valid =
    isCamarillaActive &&
    Number(camSnapTargets?.tp2Price) > 0 &&
    (side === 'LONG'
      ? Number(camSnapTargets.tp2Price) > (camTp1Valid ? Number(camSnapTargets.tp1Price) : defaultTp1)
      : Number(camSnapTargets.tp2Price) < (camTp1Valid ? Number(camSnapTargets.tp1Price) : defaultTp1));

  const tp1Price = roundPriceToPairTick(
    camTp1Valid ? Number(camSnapTargets.tp1Price) : defaultTp1,
    symbol
  );
  const tp2Price = roundPriceToPairTick(
    camTp2Valid ? Number(camSnapTargets.tp2Price) : defaultTp2,
    symbol
  );
  const tp3Price = roundPriceToPairTick(defaultTp3, symbol);
  const tp4Price = roundPriceToPairTick(defaultTp4, symbol);

  // Auto-Hedge trigger price: strictly floored at -0.65R on $15 Target (never -0.25R or -0.35R)
  const autoHedgeTriggerR = clampStrategyAutoHedgeTriggerR(
    params.autoHedgeTriggerR,
    activeStrategyProfile.id
  );
  const hedgeTriggerMag = Math.abs(autoHedgeTriggerR);
  const autoHedgePrice = roundPriceToPairTick(
    side === 'SHORT'
      ? entryPrice + hedgeTriggerMag * oneRDistance
      : Math.max(spec.tickSize, entryPrice - hedgeTriggerMag * oneRDistance),
    symbol
  );

  // Dynamic Anti-Exhaustion & ADX Regime Evaluation
  const rawLiveAdx = Number(
    params.currentSignal?.adx14 ??
      params.currentSignal?.riskChecks?.adx15m ??
      params.currentSignal?.regimeRouter?.adx14_15m ??
      params.currentSignal?.ema921Cross?.adx14_5m ??
      0
  );
  const adx = rawLiveAdx > 0 ? rawLiveAdx : 22.4;
  const prevAdx = Number(params.currentSignal?.prevAdx14 ?? (adx - 0.5));
  const is15mMtfAligned = Boolean(
    params.currentSignal?.riskChecks?.mtf15mUptrend ||
      params.currentSignal?.riskChecks?.mtf15mDowntrend ||
      params.currentSignal?.riskChecks?.ema15mAligned ||
      (params.currentSignal?.regimeRouter?.mtfBias?.bias15m &&
        params.currentSignal.regimeRouter.mtfBias.bias15m !== 'NEUTRAL')
  );

  // Unified CPR & Route Telemetry (ADX-aware: disables Camarilla Snapback when ADX >= 18)
  const rawCprWidth = Number(
    params.cpr5mWidthPct ??
      params.currentSignal?.cpr?.widthPct ??
      params.currentSignal?.cpr5mWidthPct ??
      ((params.currentSignal?.camarilla?.cprWidthRatio || 0) * 100 || 0.14)
  );
  const {
    cpr5mWidthPct,
    cprRegime,
    cprTargetRoute,
    targetTierLabel,
    shortTierBadge,
    recommendedStrategyMode,
    cprRoutePillLabel,
  } = resolveCprRouteTier(rawCprWidth, {
    adx14: rawLiveAdx > 0 ? rawLiveAdx : undefined,
    is15mMtfAligned,
  });

  const liveEma9 = Number(
    params.currentSignal?.ema9 ||
      params.currentSignal?.ema921Cross?.ema9_5m ||
      params.currentSignal?.ema20 ||
      entryPrice
  );

  const regimeEval = evaluateMarketRegime({
    adx,
    prevAdx,
    price: markPrice,
    ema9: liveEma9,
    atr: safeAtr,
  });

  const microCrossStruct =
    Array.isArray(params.candles5m) && params.candles5m.length >= 5
      ? compute5mMicroCrossStructure(params.candles5m, side)
      : null;
  const resolvedBarsSinceCross =
    microCrossStruct && microCrossStruct.barsSinceEmaCross < 99
      ? microCrossStruct.barsSinceEmaCross
      : typeof params.currentSignal?.ema921Cross?.barsSinceEmaCross === 'number'
      ? params.currentSignal.ema921Cross.barsSinceEmaCross
      : typeof params.currentSignal?.riskChecks?.barsSinceEmaCross === 'number'
      ? params.currentSignal.riskChecks.barsSinceEmaCross
      : 99;

  const microAntiChase = evaluateMicro15AntiChasePullback({
    price: markPrice,
    side,
    ema9_5m: liveEma9,
    atr5m: safeAtr,
    barsSinceEmaCross: resolvedBarsSinceCross,
    fvg50Ce: fvgCe,
    camarillaH3: camH3,
    camarillaL3: camL3,
  });

  const emaDistanceAtr =
    isMicro15Active && strictMicroPrecheck?.isValid
      ? strictMicroPrecheck.emaDistanceAtr
      : +(Math.abs(markPrice - liveEma9) / Math.max(safeAtr, 0.0001)).toFixed(2);
  const maxAtrMultiplier: number =
    isCamarillaActive
      ? activeStrategyProfile.antiExhaustionAtrLimit.normal
      : isMicro15Active
      ? activeStrategyProfile.antiExhaustionAtrLimit.normal
      : regimeEval.regime === 'STRONG_TREND'
      ? activeStrategyProfile.antiExhaustionAtrLimit.strongTrend
      : activeStrategyProfile.antiExhaustionAtrLimit.normal;
  const antiExhaustionPass = isMicro15Active
    ? strictMicroPrecheck?.isValid
      ? strictMicroPrecheck.longEntryValid || strictMicroPrecheck.shortEntryValid
      : microAntiChase.passed
    : emaDistanceAtr <= maxAtrMultiplier;

  const pullbackTargetThreshold =
    side === 'LONG'
      ? liveEma9 + maxAtrMultiplier * safeAtr
      : liveEma9 - maxAtrMultiplier * safeAtr;

  const pullbackTargetText = isMicro15Active
    ? strictMicroPrecheck?.isValid
      ? strictMicroPrecheck.summaryReason
      : microAntiChase.pullbackTargetText
    : side === 'LONG'
    ? `Pullback target <= $${pullbackTargetThreshold.toFixed(2)}`
    : `Pullback target >= $${pullbackTargetThreshold.toFixed(2)}`;

  return {
    symbol,
    side,
    direction,
    isTradeActive,
    entryPrice,
    stopLossPrice,
    oneRDistance,
    tp1Price,
    tp2Price,
    tp3Price,
    tp4Price,
    autoHedgePrice,
    autoHedgeTriggerR,
    contractSize,
    coinSize,
    riskBudgetUsd,
    cpr5mWidthPct,
    cprRegime,
    cprTargetRoute,
    targetTierLabel,
    shortTierBadge,
    recommendedStrategyMode,
    cprRoutePillLabel,
    emaDistanceAtr,
    maxAtrMultiplier,
    antiExhaustionPass,
    pullbackTargetText,
    adx: regimeEval.adx,
    adxRising: regimeEval.adxRising,
    regime: regimeEval.regime,
    regimeLabel: regimeEval.regimeLabel,
    isStagedDiverged,
  };
}
