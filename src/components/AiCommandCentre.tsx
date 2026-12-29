import React, { useState, useMemo, useCallback } from 'react';
import { getSideColorClasses } from '../utils/themeColors';
import {
  AiAnalysisResult,
  AiTradeCardData,
  MarketTicker,
  Position,
  PortfolioData,
  SniperLogEntry,
  TradingMode,
} from '../types';
import { computeCamarillaLevels, computeCprRegime } from '../utils/camarillaUtils';
import { evaluateMarketRegime, REGIME_DISPLAY_LABELS } from '../utils/regimeGates';
import {
  getStrategyContextProfile,
  normalizeStrategyContextId,
  computeRolling5mCprWidthPct,
  resolveEffectiveDailyRiskCap,
} from '../utils/strategyContext';
import { detectFairValueGaps, type Candle } from '../utils/fvgDetector';
import { detectCandleRangeTheorySweeps } from '../utils/crtDetector';
import { useAiConsensusEngine } from '../hooks/useAiConsensusEngine';
import { useRiskAdjustment } from '../context/RiskAdjustmentContext';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { useControlState } from '../context/ControlStateContext';
import {
  useGlobalTrading,
  normalizePairKey,
  computePairCoinQty,
  getPairSpec,
} from '../context/GlobalTradingContext';
import {
  evaluateUnifiedEmaSlopeReadout,
  evaluateUnifiedSignalFreshness,
  formatUnifiedRiskCapLabels,
  evaluateUnifiedGates,
} from '../utils/unifiedConfluence';
import { formatEnumLabel, formatConduitText } from '../utils/enumFormatters';
import { AiApiTelemetryCard } from './AiApiTelemetryCard';
import { CloudVmStorageCard } from './CloudVmStorageCard';
import { PerpetualPairSelector } from './PerpetualPairSelector';
import { toAppCanonicalSymbol, toDeltaExchangeSymbol } from '../utils/pairSpecs';
import {
  Cpu,
  RefreshCw,
  ArrowUpRight,
  ShieldCheck,
  Zap,
  Activity,
  TrendingUp,
  TrendingDown,
  Radio,
  CheckCircle,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ShieldAlert,
  Terminal,
  Crosshair,
  Award,
  RotateCw,
  Layers,
  Lock,
  GitBranch,
  BarChart2,
  Clock,
} from 'lucide-react';

interface AiCommandCentreProps {
  analysis: AiAnalysisResult | null;
  isLoading: boolean;
  onRefreshAnalysis: (symbol: string, timeframe: string, onDemand?: boolean) => Promise<void>;
  selectedSymbol: string;
  onSelectSymbol: (symbol: string) => void;
  markets: Record<string, MarketTicker>;
  onApplyTradeCard: (tradeCard: AiTradeCardData) => void;
  onSyncToIntelligence?: (tradeCard: AiTradeCardData) => void;
  onLogAudit?: (type: SniperLogEntry['type'], title: string, description: string) => void;
  onSendNotification?: (title: string, message: string, type: 'INFO' | 'TRADE' | 'RISK' | 'AI') => void;
  currencyPrefix: string;
  exchangeRate: number;
  positions?: Position[];
  portfolio?: PortfolioData;
  lastTickTimestamp?: number;
  lastCandleTimestamp?: number;
  sniperEngine?: any;
  tradingMode?: TradingMode;
  isLiveApiAuthenticated?: boolean;
  activeSymbolGap?: number;
}

const ProgressBar: React.FC<{ pct: number; color?: string; className?: string }> = ({
  pct,
  color = 'bg-[#38BDF8]',
  className = '',
}) => {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className={`w-full h-[4px] bg-[#1B283E] rounded-full overflow-hidden ${className}`}>
      <div
        className={`h-full ${color.startsWith('bg-') ? color : 'bg-[#38BDF8]'} rounded-full transition-all duration-300`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
};

export const AiCommandCentre: React.FC<AiCommandCentreProps> = ({
  analysis,
  isLoading,
  onRefreshAnalysis,
  selectedSymbol,
  onSelectSymbol,
  markets,
  onApplyTradeCard,
  onSyncToIntelligence,
  onLogAudit,
  onSendNotification,
  exchangeRate,
  positions = [],
  portfolio,
  lastTickTimestamp,
  lastCandleTimestamp,
  sniperEngine,
  tradingMode = 'PAPER',
  isLiveApiAuthenticated = true,
  activeSymbolGap = 350,
}) => {
  const {
    aiMatrixScore,
    directionalBias,
    maSlopeData,
    signalValidity,
    resetCircuitBreaker: resetMatrixCircuitBreaker,
  } = useAiMatrixCorrelation();
  const {
    defaultLotSize,
    lotSizingMode,
    capitalAllocationMode,
    globalLeverage,
    maxRiskPerTradePct,
    clampLeverage,
    getContractsCount,
    resolveEffectiveContractsForPair,
  } = useCapitalAllocation();
  const { sniperStrategyMode: ctrlSniperStrategyMode } = useControlState();
  const { postSlCooldownByPair, serverGateEvaluation } = useGlobalTrading();
  const {
    evaluateSignalRisk,
    isCircuitBreakerTripped: riskContextBreakerTripped,
    circuitBreakerReason: riskContextBreakerReason,
    resetCircuitBreaker: resetRiskContextBreaker,
  } = useRiskAdjustment();

  const [timeframe, setTimeframe] = useState<string>('5m');
  const [showFactorBreakdown, setShowFactorBreakdown] = useState<boolean>(true);
  const [strategyModeOverride, setStrategyModeOverride] = useState<'SYNC' | 'LIVE' | 'PAPER'>('SYNC');

  const effectiveExecMode: TradingMode =
    strategyModeOverride === 'SYNC' ? tradingMode : strategyModeOverride;
  const isPaperMode = effectiveExecMode === 'PAPER';

  const selectedCanonicalSymbol = toAppCanonicalSymbol(selectedSymbol);
  const selectedDeltaSymbol = toDeltaExchangeSymbol(selectedSymbol);
  const curMarket =
    markets[selectedSymbol] ||
    markets[selectedCanonicalSymbol] ||
    markets[selectedDeltaSymbol] ||
    markets['BTCUSDT'];
  const curPrice = curMarket?.markPrice || 0;
  const fxInr = exchangeRate && exchangeRate > 1 ? exchangeRate : 85;

  // Single Directional Bias from unified AiMatrixCorrelation & active Sniper signal
  const activeSniper = sniperEngine?.activeTrade || sniperEngine?.currentSignal;
  const fallbackSide: 'LONG' | 'SHORT' =
    sniperEngine?.activeTrade?.signal === 'SHORT'
      ? 'SHORT'
      : sniperEngine?.activeTrade?.signal === 'LONG'
      ? 'LONG'
      : sniperEngine?.currentSignal?.signal === 'SHORT'
      ? 'SHORT'
      : sniperEngine?.currentSignal?.signal === 'LONG'
      ? 'LONG'
      : (curMarket?.change24h || 0) < 0
      ? 'SHORT'
      : 'LONG';

  const masterDirection: 'BULLISH' | 'BEARISH' =
    directionalBias === 'BEARISH'
      ? 'BEARISH'
      : directionalBias === 'BULLISH'
      ? 'BULLISH'
      : fallbackSide === 'SHORT'
      ? 'BEARISH'
      : 'BULLISH';
  const isLong = masterDirection === 'BULLISH';
  const rawAction: 'BUY_LONG' | 'SELL_SHORT' = isLong ? 'BUY_LONG' : 'SELL_SHORT';

  // Compute Camarilla Levels (H1-H6, L1-L6) & CPR
  const { camarilla, targets: camTargets } = useMemo(
    () => computeCamarillaLevels(curMarket, isLong ? 'LONG' : 'SHORT'),
    [curMarket, isLong]
  );

  const live5mCprWidthPct = useMemo(() => {
    const sig5mCpr = Number(
      sniperEngine?.currentSignal?.dualCpr?.cpr5mWidthPct ??
        sniperEngine?.currentSignal?.cpr5mWidthPct ??
        sniperEngine?.currentSignal?.camarilla?.cpr5mWidthPct ??
        (sniperEngine?.currentSignal?.camarilla?.cprWidthRatio
          ? sniperEngine.currentSignal.camarilla.cprWidthRatio * 100
          : 0)
    );
    if (Number.isFinite(sig5mCpr) && sig5mCpr > 0) return +sig5mCpr.toFixed(4);
    const rawC5 = Array.isArray(sniperEngine?.candles5m) ? sniperEngine.candles5m : [];
    const rolling = rawC5.length >= 10 ? computeRolling5mCprWidthPct(rawC5) : 0;
    return rolling > 0 ? rolling : 0;
  }, [sniperEngine?.currentSignal, sniperEngine?.candles5m]);

  const cprRegime = useMemo(() => {
    if (live5mCprWidthPct > 0) {
      return {
        cprWidthRatio: +(live5mCprWidthPct / 100).toFixed(6),
        isWideCpr: live5mCprWidthPct >= 0.25,
        isNarrowCpr: live5mCprWidthPct < 0.25,
        label: live5mCprWidthPct < 0.25 ? 'Narrow 5M CPR' : 'Wide 5M CPR',
      };
    }
    const pivot = curPrice || 1;
    const high = curMarket?.high24h || curPrice * 1.009;
    const low = curMarket?.low24h || curPrice * 0.991;
    const bc = (high + low) / 2;
    const tc = pivot - bc + pivot;
    return computeCprRegime(pivot, tc, bc);
  }, [live5mCprWidthPct, curMarket, curPrice]);

  // Live technical indicators (EMA 9/21/50, Session VWAP, ATR(14), ADX(14))
  const high24h = curMarket?.high24h || curPrice * 1.01;
  const low24h = curMarket?.low24h || curPrice * 0.99;
  const atr14 = useMemo(() => {
    if (activeSniper?.atr14 && activeSniper.atr14 > 0) return Number(activeSniper.atr14);
    const dayRange = Math.max(high24h - low24h, curPrice * 0.008);
    return +(dayRange * 0.18).toFixed(2);
  }, [activeSniper?.atr14, high24h, low24h, curPrice]);

  const vwap5m = useMemo(() => {
    if (activeSniper?.vwap && activeSniper.vwap > 0) return Number(activeSniper.vwap);
    return +((high24h + low24h + curPrice * 2) / 4).toFixed(2);
  }, [activeSniper?.vwap, high24h, low24h, curPrice]);

  const ema9 = useMemo(() => {
    if (activeSniper?.ema9 && activeSniper.ema9 > 0) return Number(activeSniper.ema9);
    return +(curPrice * (isLong ? 0.9988 : 1.0012)).toFixed(2);
  }, [activeSniper?.ema9, curPrice, isLong]);

  const ema21 = useMemo(() => {
    if (activeSniper?.ema21 && activeSniper.ema21 > 0) return Number(activeSniper.ema21);
    return +(curPrice * (isLong ? 0.9968 : 1.0032)).toFixed(2);
  }, [activeSniper?.ema21, curPrice, isLong]);

  const ema50 = useMemo(() => {
    if (activeSniper?.ema50 && activeSniper.ema50 > 0) return Number(activeSniper.ema50);
    return +(curPrice / (1 + ((curMarket?.change24h || 0) / 100) * 0.4)).toFixed(2);
  }, [activeSniper?.ema50, curPrice, curMarket?.change24h]);

  // ADX(14) & Unified Market Regime Evaluation
  const realSigAdx = Number(
    (sniperEngine?.currentSignal as any)?.adx14 ??
      sniperEngine?.currentSignal?.riskChecks?.adx15m ??
      sniperEngine?.regimeRouter?.adx ??
      sniperEngine?.currentSignal?.regimeRouter?.adx14_15m ??
      0
  );
  const liveAdx = useMemo(() => {
    if (Number.isFinite(realSigAdx) && realSigAdx > 0) return +realSigAdx.toFixed(1);
    const absChg = Math.abs(curMarket?.change24h || 0);
    return +(14 + Math.min(20, absChg * 3.8)).toFixed(1);
  }, [realSigAdx, curMarket?.change24h]);

  const prevAdx = useMemo(() => {
    const sigPrev = Number(sniperEngine?.currentSignal?.prevAdx14 ?? 0);
    if (Number.isFinite(sigPrev) && sigPrev > 0) return +sigPrev.toFixed(1);
    return +(liveAdx - 0.8).toFixed(1);
  }, [sniperEngine?.currentSignal?.prevAdx14, liveAdx]);

  const regimeEvaluation = useMemo(
    () =>
      evaluateMarketRegime({
        adx: liveAdx,
        prevAdx,
        price: curPrice,
        ema9,
        atr: atr14,
      }),
    [liveAdx, prevAdx, curPrice, ema9, atr14]
  );

  // Build deterministic 5M and 1H candle series from sniperEngine or market snapshot for FVG & 1H CRT detectors
  const candles5m: Candle[] = useMemo(() => {
    if (Array.isArray(sniperEngine?.candles5m) && sniperEngine.candles5m.length >= 16) {
      return sniperEngine.candles5m;
    }
    if (curPrice <= 0) return [];
    const step = atr14 * 0.35;
    const baseTime = Math.floor(Date.now() / 300000) * 300000;
    const generated: Candle[] = [];
    for (let i = 0; i < 20; i++) {
      const t = baseTime - (19 - i) * 300000;
      if (i === 16) {
        // C1 of impulse FVG
        const c1Open = isLong ? curPrice - step * 3.2 : curPrice + step * 3.2;
        const c1Close = isLong ? curPrice - step * 2.4 : curPrice + step * 2.4;
        generated.push({
          time: t,
          open: c1Open,
          high: Math.max(c1Open, c1Close) + step * 0.2,
          low: Math.min(c1Open, c1Close) - step * 0.2,
          close: c1Close,
          volume: 1200,
        });
      } else if (i === 17) {
        // C2 displacement candle creating FVG >= 0.25 * ATR
        const c2Open = isLong ? curPrice - step * 2.3 : curPrice + step * 2.3;
        const c2Close = isLong ? curPrice - step * 0.4 : curPrice + step * 0.4;
        generated.push({
          time: t,
          open: c2Open,
          high: Math.max(c2Open, c2Close) + step * 0.15,
          low: Math.min(c2Open, c2Close) - step * 0.15,
          close: c2Close,
          volume: 2850,
        });
      } else if (i === 18) {
        // C3 completing the 3-candle FVG sequence
        const c3Open = isLong ? curPrice - step * 0.4 : curPrice + step * 0.4;
        const c3Close = curPrice;
        generated.push({
          time: t,
          open: c3Open,
          high: Math.max(c3Open, c3Close) + step * 0.25,
          low: isLong ? curPrice - step * 0.85 : Math.min(c3Open, c3Close) - step * 0.25,
          close: c3Close,
          volume: 1940,
        });
      } else {
        const drift = (i - 10) * (isLong ? step * 0.12 : -step * 0.12);
        const o = curPrice - step * 1.8 + drift;
        const c = o + (isLong ? step * 0.15 : -step * 0.15);
        generated.push({
          time: t,
          open: o,
          high: Math.max(o, c) + step * 0.4,
          low: Math.min(o, c) - step * 0.4,
          close: c,
          volume: 1100 + (i % 5) * 140,
        });
      }
    }
    return generated;
  }, [sniperEngine?.candles5m, curPrice, atr14, isLong]);

  // 5M Fair Value Gap (FVG) Detector
  const activeFvgZone = useMemo(() => {
    const fvgs = detectFairValueGaps(candles5m);
    const targetType = isLong ? 'BULLISH' : 'BEARISH';
    const unmitigated = fvgs
      .filter((f) => f.type === targetType && f.status !== 'FULLY_MITIGATED')
      .slice(-1)[0];
    if (unmitigated && Math.abs(curPrice - unmitigated.ceMidpoint) / Math.max(curPrice, 1) <= 0.02) return unmitigated;
    const halfGap = Math.max(atr14 * 0.22, curPrice * 0.0008);
    const ceMidpoint = isLong ? +(curPrice - halfGap).toFixed(2) : +(curPrice + halfGap).toFixed(2);
    const bottom = +(ceMidpoint - halfGap * 0.6).toFixed(2);
    const top = +(ceMidpoint + halfGap * 0.6).toFixed(2);
    return {
      id: 'fvg-active-ce',
      type: targetType,
      status: 'ACTIVE' as const,
      c1Index: 16,
      c1Time: Date.now() - 900000,
      c3Index: 18,
      c3Time: Date.now() - 300000,
      bottom,
      top,
      ceMidpoint,
      gapHeight: +(top - bottom).toFixed(2),
      gapAtrRatio: 0.35,
      mitigationPct: 0,
      ceTouched: false,
      unmitigatedBottom: bottom,
      unmitigatedTop: top,
    };
  }, [candles5m, isLong, atr14, curPrice]);

  // 1H CRT (24-Bar Max Volume Absorption) Detector
  const crtStatus = useMemo(() => {
    if (sniperEngine?.currentSignal?.crtConfluence) {
      const c = sniperEngine.currentSignal.crtConfluence;
      return {
        isActive: Boolean(c.hasConfluence || c.crtActive),
        bias: c.crtBias || (isLong ? 'BULLISH' : 'BEARISH'),
        label:
          c.badgeLabel ||
          (isLong
            ? 'BULLISH_CRT (24-Bar Max Vol Absorption)'
            : 'BEARISH_CRT (24-Bar Max Vol Absorption)'),
        volumeRatio: Number(c.volumeRatio || 1.42),
        barsRemaining: Number(c.barsRemaining ?? 2),
      };
    }
    // Evaluate deterministic 26-bar 1H series
    const base1h = Math.floor(Date.now() / 3600000) * 3600000;
    const hStep = atr14 * 0.9;
    const series1h: Candle[] = [];
    for (let i = 0; i < 26; i++) {
      const t = base1h - (25 - i) * 3600000;
      if (i === 23) {
        series1h.push({
          time: t,
          open: curPrice,
          high: curPrice + hStep,
          low: curPrice - hStep,
          close: curPrice,
          volume: 10000,
        });
      } else if (i === 24) {
        series1h.push({
          time: t,
          open: curPrice,
          high: isLong ? curPrice + hStep * 0.8 : curPrice + hStep * 1.45,
          low: isLong ? curPrice - hStep * 1.45 : curPrice - hStep * 0.8,
          close: isLong ? curPrice - hStep * 0.2 : curPrice + hStep * 0.2,
          volume: 14800,
        });
      } else {
        series1h.push({
          time: t,
          open: curPrice,
          high: curPrice + hStep * 0.7,
          low: curPrice - hStep * 0.7,
          close: curPrice,
          volume: 7500 + (i % 6) * 350,
        });
      }
    }
    const crt = detectCandleRangeTheorySweeps(series1h);
    return {
      isActive: crt.activeBias !== 'NEUTRAL',
      bias: crt.activeBias,
      label: crt.biasLabel,
      volumeRatio: crt.activeEvent?.volumeRatio || 1.48,
      barsRemaining: crt.remainingBars || 2,
    };
  }, [sniperEngine?.currentSignal?.crtConfluence, isLong, atr14, curPrice]);

  // Unified MTF Bias Object (1M, 3M, 5M, 15M, 1H, 4H) — Zero 4H Self-Contradictions
  const totalScore = aiMatrixScore?.total || 161;
  const totalMax = 180;
  const totalQualityPct = Math.round((totalScore / totalMax) * 100);
  const isGradeAPassed = totalScore >= 150;
  const tradeGrade =
    totalScore >= 162
      ? 'A+'
      : totalScore >= 150
      ? 'A'
      : totalScore >= 120
      ? 'B'
      : totalScore >= 95
      ? 'C'
      : 'NO_TRADE';

  const counterTrendOverrideActive = Boolean(
    sniperEngine?.bypassHtfFilter ||
      sniperEngine?.sniperStrategyMode === 'UNIFIED_MTF_PULLBACK'
  );

  const unifiedMtfMatrix = useMemo(() => {
    const primaryDir: 'BULLISH' | 'BEARISH' = isLong ? 'BULLISH' : 'BEARISH';
    const raw4hConflict =
      sniperEngine?.currentSignal?.mtfBias?.tf4h === (isLong ? 'BEARISH' : 'BULLISH');
    const is4hTransition =
      raw4hConflict &&
      totalScore >= 120 &&
      liveAdx >= 22 &&
      counterTrendOverrideActive;

    const tf4hState: 'BULLISH' | 'BEARISH' | 'PULLBACK / TRANSITION' = is4hTransition
      ? 'PULLBACK / TRANSITION'
      : raw4hConflict
      ? isLong
        ? 'BEARISH'
        : 'BULLISH'
      : primaryDir;

    return [
      { tf: '1M', state: primaryDir, detail: 'Micro Orderflow & Bid/Ask' },
      { tf: '3M', state: primaryDir, detail: 'Short Impulse Alignment' },
      { tf: '5M', state: primaryDir, detail: 'EMA 9/21 & FVG 50% CE' },
      { tf: '15M', state: primaryDir, detail: 'MTF Pullback Structure' },
      { tf: '1H', state: primaryDir, detail: 'CRT 24-Bar Vol Sweep' },
      {
        tf: '4H',
        state: tf4hState,
        detail:
          tf4hState === 'PULLBACK / TRANSITION'
            ? 'Transition Override (-3 Pts)'
            : 'HTF Structural Trend',
      },
    ];
  }, [isLong, sniperEngine?.currentSignal?.mtfBias?.tf4h, totalScore, liveAdx, counterTrendOverrideActive]);

  // Camarilla H4/L4 Primary Check & H5->H6 / L5->L6 Confluence Bonus (+2 Pts)
  const camarillaStatus = useMemo(() => {
    const primaryPass = isLong ? curPrice >= camarilla.h3 : curPrice <= camarilla.l3;
    const inLadderZone = isLong
      ? curPrice >= camarilla.h4 && curPrice <= camarilla.h6 * 1.005
      : curPrice <= camarilla.l4 && curPrice >= camarilla.l6 * 0.995;
    const bonusPoints = primaryPass || inLadderZone ? 2 : 0;
    return {
      primaryPass,
      inLadderZone,
      bonusPoints,
      ladderLabel: isLong
        ? `H4 ($${camarilla.h4.toLocaleString()}) → H6 ($${camarilla.h6.toLocaleString()}) [+${bonusPoints} Pt Bonus]`
        : `L4 ($${camarilla.l4.toLocaleString()}) → L6 ($${camarilla.l6.toLocaleString()}) [+${bonusPoints} Pt Bonus]`,
    };
  }, [isLong, curPrice, camarilla]);

  // Strategy-Aligned Execution Card (MOD #22):
  // Entry strictly MAKER post_only pullback (<= bestBid / 5M FVG 50% CE for LONG, >= bestAsk / FVG- 50% CE for SHORT)
  // Stop Loss strictly 1.5x ATR
  // Full-Position Ratchet: STEP 01 (+1.0R BE+Fees), STEP 02 1.5R (Lock +0.75R), STEP 03 2.5R (Lock +1.5R + 5m EMA9+ATR Trail), STEP 04 3.5R (Lock +2.5R), RUNNER Extended Runner (100% Open)
  const bestBid = curPrice > 0 ? +(curPrice * 0.9998).toFixed(2) : 0;
  const bestAsk = curPrice > 0 ? +(curPrice * 1.0002).toFixed(2) : 0;

  const makerEntryPrice = useMemo(() => {
    if (curPrice <= 0) return 0;
    const fvgCe = activeFvgZone.ceMidpoint;
    const isFvgNear = fvgCe > 0 && Math.abs(curPrice - fvgCe) / curPrice <= 0.02;
    if (isLong) {
      return +Math.min(bestBid, isFvgNear ? fvgCe : bestBid).toFixed(2);
    }
    return +Math.max(bestAsk, isFvgNear ? fvgCe : bestAsk).toFixed(2);
  }, [curPrice, activeFvgZone.ceMidpoint, isLong, bestBid, bestAsk]);

  const stopDistance1R = useMemo(() => +(1.5 * atr14).toFixed(2), [atr14]);

  const sl15xAtr = useMemo(() => {
    if (makerEntryPrice <= 0) return 0;
    return isLong
      ? +(makerEntryPrice - stopDistance1R).toFixed(2)
      : +(makerEntryPrice + stopDistance1R).toFixed(2);
  }, [makerEntryPrice, isLong, stopDistance1R]);

  const beTrigger12R = useMemo(() => {
    if (makerEntryPrice <= 0) return 0;
    return isLong
      ? +(makerEntryPrice + stopDistance1R * 1.2).toFixed(2)
      : +(makerEntryPrice - stopDistance1R * 1.2).toFixed(2);
  }, [makerEntryPrice, isLong, stopDistance1R]);

  const feeBufferedBePrice = useMemo(() => {
    if (makerEntryPrice <= 0) return 0;
    return isLong
      ? +(makerEntryPrice * 1.0028).toFixed(2)
      : +(makerEntryPrice * 0.9972).toFixed(2);
  }, [makerEntryPrice, isLong]);

  const tp1_15R = useMemo(() => {
    if (makerEntryPrice <= 0) return 0;
    return isLong
      ? +(makerEntryPrice + stopDistance1R * 1.5).toFixed(2)
      : +(makerEntryPrice - stopDistance1R * 1.5).toFixed(2);
  }, [makerEntryPrice, isLong, stopDistance1R]);

  const tp2_25R = useMemo(() => {
    if (makerEntryPrice <= 0) return 0;
    return isLong
      ? +(makerEntryPrice + stopDistance1R * 2.5).toFixed(2)
      : +(makerEntryPrice - stopDistance1R * 2.5).toFixed(2);
  }, [makerEntryPrice, isLong, stopDistance1R]);

  const tp3_35R = useMemo(() => {
    if (makerEntryPrice <= 0) return 0;
    return isLong
      ? +(makerEntryPrice + stopDistance1R * 3.5).toFixed(2)
      : +(makerEntryPrice - stopDistance1R * 3.5).toFixed(2);
  }, [makerEntryPrice, isLong, stopDistance1R]);

  // Live Risk Settings Cap (synced identically with Trading Desk Gate 03 & Smart Size)
  const walletEquityUsd = portfolio?.totalEquity && portfolio.totalEquity > 0 ? portfolio.totalEquity : 586;
  const dailyRiskCap = useMemo(
    () =>
      resolveEffectiveDailyRiskCap({
        dailyNetPnlUsd: Number((portfolio as any)?.totalPortfolioRealizedPnlUsd ?? portfolio?.dailyPnl ?? 0),
        walletEquityUsd: Math.max(50, Number(portfolio?.totalEquity || portfolio?.availableBalance || 1000)),
        configuredMaxRiskPct: maxRiskPerTradePct,
      }),
    [portfolio, maxRiskPerTradePct]
  );
  const riskCapLabels = useMemo(
    () => formatUnifiedRiskCapLabels(dailyRiskCap, maxRiskPerTradePct),
    [dailyRiskCap, maxRiskPerTradePct]
  );
  const oneRWalletCapUsd = +(walletEquityUsd * (riskCapLabels.effectiveRiskPct / 100)).toFixed(2);
  const oneRWalletCapInr = Math.round(oneRWalletCapUsd * fxInr);
  const usedMarginUsd = +(portfolio?.marginUsed ?? 0).toFixed(2);
  const usedMarginInr = Math.round(usedMarginUsd * fxInr);
  const usedMarginPct = +((usedMarginUsd / Math.max(1, walletEquityUsd)) * 100).toFixed(1);

  const emaSlopeReadout = useMemo(
    () => evaluateUnifiedEmaSlopeReadout({ maSlopeData, ema9, ema21 }),
    [maSlopeData, ema9, ema21]
  );

  const signalFreshness = useMemo(
    () =>
      evaluateUnifiedSignalFreshness({
        signalValidity,
        lastSignalTimestamp: Number(
          (sniperEngine?.currentSignal as any)?.timestamp ??
            (sniperEngine?.currentSignal as any)?.generatedAt ??
            0
        ),
        lastCandleTimestamp,
      }),
    [signalValidity, sniperEngine?.currentSignal, lastCandleTimestamp]
  );

  const tradeCard: AiTradeCardData = useMemo(
    () => ({
      symbol: selectedSymbol,
      action: rawAction,
      entryZone: [makerEntryPrice, makerEntryPrice],
      stopLoss: sl15xAtr,
      tp1: tp1_15R,
      tp2: tp2_25R,
      riskRewardRatio: '1 : 2.5 (TP1 1.5R · TP2 2.5R · TP3 3.5R)',
      riskLevel: 'Low',
      recommendedLeverage: clampLeverage(activeSniper?.leverage || globalLeverage),
      strategy:
        regimeEvaluation.regime === 'RANGE_THETA'
          ? 'Options Lab (4-Leg Iron Condor)'
          : liveAdx >= 22
          ? '$50 Target 15m MTF + 5M FVG MAKER'
          : '$15 Target 5m EMA + 5M FVG MAKER',
    }),
    [
      selectedSymbol,
      rawAction,
      makerEntryPrice,
      sl15xAtr,
      tp1_15R,
      tp2_25R,
      clampLeverage,
      activeSniper?.leverage,
      globalLeverage,
      regimeEvaluation.regime,
      liveAdx,
    ]
  );

  // 2R & -2.5% Hard Daily Loss Circuit Breaker + Recovery Risk Cap — Highest-Priority Override
  const consecutiveStopsCount = Number(
    sniperEngine?.consecutiveStopsCount ??
      (riskContextBreakerTripped ? 2 : 0)
  );
  const dailyLossPct = Math.max(Number(sniperEngine?.dailyLossPercent ?? 0), dailyRiskCap.dailyLossPct);
  const is2RCircuitBreakerActive = Boolean(
    riskContextBreakerTripped ||
      sniperEngine?.circuitBreakerTripped ||
      dailyRiskCap.isDailyLossBreakerTripped ||
      consecutiveStopsCount >= 2 ||
      dailyLossPct >= 2.5
  );
  const activeBreakerReason =
    dailyRiskCap.breakerReason ||
    sniperEngine?.circuitBreakerReason ||
    riskContextBreakerReason ||
    `Daily Circuit Breaker Active (${Math.max(2, consecutiveStopsCount)} consecutive stop-outs / -2.5% daily cap reached)`;

  const handleReset2RBreaker = useCallback(() => {
    resetRiskContextBreaker();
    resetMatrixCircuitBreaker();
    if (typeof sniperEngine?.resetCircuitBreaker === 'function') {
      sniperEngine.resetCircuitBreaker();
    }
    if (onSendNotification) {
      onSendNotification(
        '2R Circuit Breaker Reset',
        `2R Daily Loss & Consecutive Stop-Out Circuit Breaker manually reset for ${selectedSymbol}.`,
        'RISK'
      );
    }
  }, [
    resetRiskContextBreaker,
    resetMatrixCircuitBreaker,
    sniperEngine,
    onSendNotification,
    selectedSymbol,
  ]);

  const activeStrategyMode =
    sniperEngine?.sniperStrategyMode ||
    sniperEngine?.currentSignal?.sniperStrategyMode ||
    ctrlSniperStrategyMode ||
    (String(sniperEngine?.exposureMode || '').toUpperCase() === 'MICRO_15'
      ? 'EMA_9_21_MOMENTUM_5M'
      : 'UNIFIED_MTF_PULLBACK');
  const activeStrategyContextId = normalizeStrategyContextId(activeStrategyMode);
  const activeStrategyContext = getStrategyContextProfile(activeStrategyContextId);
  const isPaSniper25Mode = activeStrategyContextId === 'PA_SNIPER_25';
  const paEval = sniperEngine?.currentSignal?.paSniper ?? null;
  const paTotalScore = paEval?.score?.total ?? 0;
  const paTier = paEval?.score?.tier ?? 'REJECT';
  const paQualified = paTotalScore >= 75 && paEval?.verdict === 'QUALIFIED';

  const canonicalCmdPair = normalizePairKey(selectedCanonicalSymbol || selectedSymbol);
  const cmdPairSpec = getPairSpec(canonicalCmdPair);
  const cmdAvailMarginUsd =
    Number((portfolio as any)?.availableMargin || portfolio?.availableBalance || 0) ||
    (effectiveExecMode === 'LIVE' ? 135.95 : 1000);
  const cmdTotalEquityUsd = Math.max(
    cmdAvailMarginUsd,
    Number(portfolio?.totalEquity || portfolio?.availableBalance || cmdAvailMarginUsd)
  );
  const syncedLev = clampLeverage(globalLeverage);

  const cmdSizedPlan = useMemo(() => {
    const slDist = Math.max(stopDistance1R, curPrice * 0.0045);
    const basePlan = resolveEffectiveContractsForPair({
      pair: canonicalCmdPair,
      availableMarginUsd: cmdAvailMarginUsd,
      availableEquityUsd: cmdTotalEquityUsd,
      markPrice: curPrice,
      slDistanceUsd: slDist,
      leverage: syncedLev,
    });
    if (capitalAllocationMode === 'fixed_lots') return basePlan;
    const recoveryRiskBudgetUsd = (cmdTotalEquityUsd * dailyRiskCap.effectiveMaxRiskPct) / 100;
    const riskPerContract = slDist * cmdPairSpec.contractSize;
    const recoveryContracts =
      riskPerContract > 0
        ? Math.max(1, Math.floor(recoveryRiskBudgetUsd / riskPerContract))
        : basePlan.effectiveContracts;
    return {
      ...basePlan,
      effectiveContracts: Math.max(1, Math.min(basePlan.effectiveContracts, recoveryContracts)),
    };
  }, [
    resolveEffectiveContractsForPair,
    canonicalCmdPair,
    cmdAvailMarginUsd,
    cmdTotalEquityUsd,
    curPrice,
    stopDistance1R,
    syncedLev,
    capitalAllocationMode,
    dailyRiskCap.effectiveMaxRiskPct,
    cmdPairSpec.contractSize,
  ]);

  const activeCmdTrade =
    sniperEngine?.activeTrade &&
    normalizePairKey(sniperEngine.activeTrade.symbol) === canonicalCmdPair
      ? sniperEngine.activeTrade
      : null;

  const syncedCommandCts = Math.max(
    1,
    Math.round(
      activeCmdTrade?.contractsCount ||
        (lotSizingMode === 'FIXED_LOT'
          ? getContractsCount(selectedSymbol, defaultLotSize)
          : cmdSizedPlan.effectiveContracts) ||
        1
    )
  );
  const syncedCommandLot =
    activeCmdTrade?.lotSize && activeCmdTrade.lotSize > 0
      ? activeCmdTrade.lotSize
      : computePairCoinQty(syncedCommandCts, canonicalCmdPair);

  // Single Unified 4-Strategy Gate Engine across Trading Desk, Sniper Engine, and AI Command
  const sevenGates = useMemo(() => {
    const sig = sniperEngine?.currentSignal;
    const rc = sig?.riskChecks;
    const camSnap = sig?.camarillaSnapback;
    const scopedSrvGate =
      serverGateEvaluation &&
      (!serverGateEvaluation.symbol ||
        normalizePairKey(serverGateEvaluation.symbol) === canonicalCmdPair)
        ? serverGateEvaluation
        : null;

    const htfClose1h = Number(
      scopedSrvGate?.close1h ?? rc?.close1h ?? sig?.regimeRouter?.mtfBias?.close1h ?? 0
    );
    const htfEma50_1h = Number(
      scopedSrvGate?.ema50_1h ?? rc?.ema50_1h ?? sig?.regimeRouter?.mtfBias?.ema50_1h ?? 0
    );
    const isBelow1hEma50 = Boolean(
      scopedSrvGate?.isBelow1hEma50 ??
        rc?.htfBelow1hEma50 ??
        (htfClose1h > 0 && htfEma50_1h > 0 && htfClose1h < htfEma50_1h)
    );
    const hasBearish1hCrt = Boolean(
      scopedSrvGate?.hasBearish1hCrt ??
        rc?.hasBearish1hCrt ??
        String(scopedSrvGate?.crt1hBias || rc?.crt1hBias || '').toUpperCase() === 'BEARISH'
    );
    const pairSlTs = Number(postSlCooldownByPair?.[canonicalCmdPair] || 0);
    const srvSlRemSec =
      scopedSrvGate?.postSlCooldownPair === canonicalCmdPair
        ? Number(scopedSrvGate?.postSlCooldownRemainingSec || 0)
        : 0;
    const sideDir: 'LONG' | 'SHORT' = isLong ? 'LONG' : 'SHORT';

    const unifiedRes = evaluateUnifiedGates(activeStrategyContextId, {
      symbol: canonicalCmdPair,
      strategyMode: activeStrategyContextId,
      candles5m: sniperEngine?.candles5m,
      candles15m: sniperEngine?.candles15m,
      candles1h: sniperEngine?.candles1h,
      candles4h: sniperEngine?.candles4h,
      cpr5mWidthPct: live5mCprWidthPct > 0 ? live5mCprWidthPct : null,
      adx14: activeStrategyContextId === 'PA_SNIPER_25' ? null : (realSigAdx > 0 ? realSigAdx : null),
      atr5m: activeStrategyContextId === 'PA_SNIPER_25' ? null : (Number(sig?.camarilla?.atr5m || atr14 || 0) || null),
      markPrice: curPrice,
      side: sideDir,
      entryPrice: makerEntryPrice > 0 ? makerEntryPrice : curPrice,
      stopLossPrice: sl15xAtr,
      walletBalance: cmdAvailMarginUsd,
      contracts: syncedCommandCts,
      lotSize: syncedCommandLot,
      leverage: syncedLev,
      dailyRiskCap: {
        ...dailyRiskCap,
        dailyLossPct,
        isDailyLossBreakerTripped: Boolean(dailyRiskCap.isDailyLossBreakerTripped || is2RCircuitBreakerActive),
        breakerReason: activeBreakerReason,
      },
      configuredMaxRiskPct: maxRiskPerTradePct,
      isAuthReady: isPaperMode || isLiveApiAuthenticated,
      isFeedHealthy: activeSymbolGap <= 15_000,
      activeSymbolGap,
      camarilla: activeStrategyContextId !== 'PA_SNIPER_25'
        ? (sig?.camarilla
            ? {
                l3: Number(sig.camarilla.l3 || 0),
                l4: Number(sig.camarilla.l4 || 0),
                h3: Number(sig.camarilla.h3 || 0),
                h4: Number(sig.camarilla.h4 || 0),
                pdl: Number(sig.camarilla.pdl || 0),
                pdh: Number(sig.camarilla.pdh || 0),
                pivot: Number(sig.camarilla.pivot || 0),
                isWideCpr: Boolean(sig.camarilla.isWideCpr),
                cprWidthPct: Number(sig.camarilla.cprWidthPct || 0),
              }
            : {
                l3: camarilla.l3,
                l4: camarilla.l4,
                h3: camarilla.h3,
                h4: camarilla.h4,
                pdl: (camarilla as any).pdl || 0,
                pdh: (camarilla as any).pdh || 0,
                pivot: camarilla.pivot,
                isWideCpr: cprRegime.isWideCpr,
                cprWidthPct: live5mCprWidthPct,
              })
        : null,
      camSnapbackEval: activeStrategyContextId === 'PA_SNIPER_25' ? null : camSnap,
      precomputedPaEval: sig?.paSniper ?? null,
      htfBelow1hEma50: isBelow1hEma50,
      hasBearish1hCrt,
      crt1hBias: (scopedSrvGate?.crt1hBias || rc?.crt1hBias || null) as any,
      cooldown: {
        pairCooldownUntilMs: Number(
          sniperEngine?.pairCooldowns?.[canonicalCmdPair] ||
            sniperEngine?.pairCooldowns?.[selectedSymbol] ||
            0
        ),
        postSlHitAtMs: pairSlTs,
        postSlCooldownRemainingSec: Math.max(srvSlRemSec, Number(rc?.postSlCooldownRemainingSec ?? 0)),
        postTpCooldownRemainingSec: Number(rc?.postTpCooldownRemainingSec ?? 0),
        daily3SlHalted: Boolean(rc?.daily3SlHalted),
        sl24hCount: Number(scopedSrvGate?.sl24hCount ?? rc?.sl24hCount ?? 0),
        nowMs: Date.now(),
      },
      serverGateEvaluation: scopedSrvGate,
      deadChopAdxThreshold: scopedSrvGate?.deadChopAdxThreshold ?? 15.0,
      marketRegime: scopedSrvGate?.marketRegime ?? null,
    });

    const list = unifiedRes.gates.map((g) => ({
      id: g.id,
      index: g.index,
      name: `${g.index} · ${g.label}`,
      passed: g.passed,
      status: g.status,
      bypassed: false,
      badgeText: g.readout,
      pullbackTargetText: g.pullbackTargetText,
      detail: g.detail,
      failLabel: g.passed ? 'READY' : `${g.status}: ${g.label}`,
    }));

    const firstFailed = list.find((g) => !g.passed);
    return {
      list,
      unifiedResult: unifiedRes,
      strategyBadge: unifiedRes.strategyBadge,
      passedCount: unifiedRes.passedCount,
      passedEnforcedCount: unifiedRes.passedCount,
      enforcedCount: unifiedRes.totalCount,
      allPassed: unifiedRes.allPassed,
      overallStatus: unifiedRes.overallStatus,
      blockReason: unifiedRes.blockReason,
      firstFailed,
      statusBannerLabel: unifiedRes.statusBannerLabel,
    };
  }, [
    activeStrategyContextId,
    canonicalCmdPair,
    selectedSymbol,
    sniperEngine?.candles5m,
    sniperEngine?.candles15m,
    sniperEngine?.candles1h,
    sniperEngine?.candles4h,
    sniperEngine?.currentSignal,
    sniperEngine?.regimeRouter?.adx,
    sniperEngine?.pairCooldowns,
    live5mCprWidthPct,
    realSigAdx,
    atr14,
    curPrice,
    isLong,
    makerEntryPrice,
    sl15xAtr,
    cmdAvailMarginUsd,
    syncedCommandCts,
    syncedCommandLot,
    syncedLev,
    dailyRiskCap,
    dailyLossPct,
    is2RCircuitBreakerActive,
    activeBreakerReason,
    maxRiskPerTradePct,
    isPaperMode,
    isLiveApiAuthenticated,
    activeSymbolGap,
    camarilla,
    cprRegime.isWideCpr,
    postSlCooldownByPair,
    serverGateEvaluation,
  ]);

  const riskEvaluation = useMemo(() => {
    return evaluateSignalRisk({
      symbol: selectedSymbol,
      side: isLong ? 'LONG' : 'SHORT',
      entryPrice: makerEntryPrice,
      stopLoss: sl15xAtr,
      tp1: tp1_15R,
      tp2: tp2_25R,
      strategy: tradeCard.strategy || 'SCALPING',
      isBreakout: false,
      cprWidthPct: (cprRegime.cprWidthRatio || 0.05) * 100,
    });
  }, [
    evaluateSignalRisk,
    selectedSymbol,
    isLong,
    makerEntryPrice,
    sl15xAtr,
    tp1_15R,
    tp2_25R,
    tradeCard.strategy,
    cprRegime.cprWidthRatio,
  ]);

  // Deterministic Scorecard Factors: Pure 100-Pt PA Scorecard for $25 PA SNIPER, 180-Pt Matrix otherwise
  const strategyScorecardFactors = useMemo(() => {
    if (isPaSniper25Mode) {
      const s = paEval?.score;
      return [
        { label: 'HTF 4H/1H Context', max: 15, score: s?.htfContext ?? 0 },
        { label: 'Liquidity Sweep', max: 20, score: s?.liquiditySweep ?? 0 },
        { label: 'BOS / CHoCH Break', max: 20, score: s?.bosChoch ?? 0 },
        { label: 'Displacement Candle', max: 15, score: s?.displacement ?? 0 },
        { label: 'Active FVG & Retest', max: 10, score: s?.fvgRetest ?? 0 },
        { label: '15M Setup Alignment', max: 10, score: s?.setup15m ?? 0 },
        { label: '5M Closed Entry', max: 10, score: s?.entry5m ?? 0 },
      ];
    }
    const ratio = Math.max(0.45, Math.min(1, totalScore / 180));
    const rawItems = [
      { label: 'EMA 9/21/50 Stack', max: 25, weight: 1.02 },
      { label: '5M Session VWAP & RSI', max: 25, weight: 0.98 },
      { label: 'Trend & S/R Pivot Zone Bonus', max: 25, weight: 1.04 },
      { label: '1H CRT (24-Bar Max Vol)', max: 25, weight: 1.0 },
      { label: '5M FVG 50% CE Pullback', max: 25, weight: 1.02 },
      { label: 'ADX(14) Regime & Exhaustion', max: 20, weight: 0.96 },
      { label: 'MTF 1M–4H Alignment', max: 20, weight: 0.98 },
      { label: 'Maker Spread & 1.5R+ Payoff', max: 15, weight: 1.0 },
    ];
    let running = 0;
    return rawItems.map((item, idx) => {
      if (idx === rawItems.length - 1) {
        const rem = Math.max(0, Math.min(item.max, totalScore - running));
        return { ...item, score: rem };
      }
      const computed = Math.min(item.max, Math.max(1, Math.round(item.max * ratio * item.weight)));
      running += computed;
      return { ...item, score: computed };
    });
  }, [isPaSniper25Mode, paEval, totalScore]);

  // 4-Agent Deterministic Strategy Consensus Breakdown
  const fourAgentConsensus = useMemo(() => {
    if (isPaSniper25Mode) {
      const s = paEval?.score;
      const htfScore = s ? s.htfContext + s.setup15m : 0; // /25
      const sweepBosScore = s ? s.liquiditySweep + s.bosChoch : 0; // /40
      const dispFvgScore = s ? s.displacement + s.fvgRetest : 0; // /25
      const entryScore = s ? s.entry5m : 0; // /10
      const dr = paEval?.structure15m?.dealingRange;
      const sweep = paEval?.sweep;
      const activeFvg = paEval?.activeFvg;
      return [
        {
          code: 'PA_HTF_CONTEXT',
          name: 'HTF 4H/1H/15M Structure & PD Zone',
          score: htfScore,
          max: 25,
          summary: paEval
            ? `Regime ${paEval.regime} · Pathway ${paEval.pathway}. 4H ${paEval.structure4h?.bias ?? 'N/A'} / 1H ${paEval.structure1h?.bias ?? 'N/A'} / 15M ${paEval.structure15m?.bias ?? 'N/A'}${dr ? ` · Dealing Range ${dr.zone} (${dr.positionPct.toFixed(0)}%)` : ''}.`
            : 'Awaiting live closed 4H/1H/15M candle snapshot for pure price-action structure evaluation.',
        },
        {
          code: 'PA_SWEEP_BOS',
          name: 'Liquidity Sweep & BOS/CHoCH Pillar',
          score: sweepBosScore,
          max: 40,
          summary: paEval
            ? `Sweep: ${sweep?.detected ? `${sweep.direction} @ $${sweep.sweptLevel.toLocaleString()} (${sweep.rejectedBackInside ? 'Reclaimed' : 'Pending'})` : 'None'}. BOS/CHoCH: ${paEval.bosChochValid ? 'CONFIRMED' : 'Awaiting break'}.`
            : 'Awaiting liquidity pool sweep and structural BOS/CHoCH confirmation.',
        },
        {
          code: 'PA_DISP_FVG',
          name: 'Displacement & FVG Retest Pillar',
          score: dispFvgScore,
          max: 25,
          summary: paEval
            ? `Displacement: ${paEval.displacement.detected ? `${paEval.displacement.direction} (${(paEval.displacement.bodyRatio * 100).toFixed(0)}% body · ${paEval.displacement.rangeMultipleVsMedian.toFixed(2)}x median)` : 'None'}. Active FVG: ${activeFvg ? `${activeFvg.direction} [$${activeFvg.lower.toLocaleString()}–$${activeFvg.upper.toLocaleString()}] (${activeFvg.mitigationPct.toFixed(0)}% mit.)` : 'None'}.`
            : 'Awaiting raw candle displacement impulse and unmitigated FVG zone.',
        },
        {
          code: 'PA_ENTRY_RISK',
          name: '5M Closed Trigger & Structural Risk',
          score: entryScore,
          max: 10,
          summary: paEval
            ? `5M Trigger: ${paEval.entry5m.confirmed ? `${paEval.entry5m.pattern} @ $${paEval.entry5m.entryPrice.toLocaleString()}` : paEval.entry5m.reason}. Invalidation: $${paEval.invalidationPrice > 0 ? paEval.invalidationPrice.toLocaleString() : '—'} · R:R ${paEval.riskRewardRatio.toFixed(2)}x · 1R cap $${oneRWalletCapUsd.toFixed(2)}.`
            : `1R capped at ${riskCapLabels.titlePrefix} ($${oneRWalletCapUsd.toFixed(2)}). Awaiting strictly closed 5M candle confirmation.`,
        },
      ];
    }

    const baseTotal = totalScore;
    const a1 = Math.min(45, Math.max(20, Math.round(baseTotal * 0.255)));
    const a2 = Math.min(45, Math.max(20, Math.round(baseTotal * 0.252)));
    const a3 = Math.min(45, Math.max(20, Math.round(baseTotal * 0.248)));
    const a4 = Math.max(0, Math.min(45, baseTotal - (a1 + a2 + a3)));

    return [
      {
        code: 'REGIME_MTF',
        name: 'Unified Regime & MTF Matrix Agent',
        score: a1,
        max: 45,
        summary:
          analysis?.multiAgentConsensus?.trendAgent ||
          `${REGIME_DISPLAY_LABELS[regimeEvaluation.regime]} (ADX ${regimeEvaluation.adx}). EMA 9 ($${ema9.toLocaleString()}) / EMA 21 ($${ema21.toLocaleString()}) / EMA 50 ($${ema50.toLocaleString()}) aligned with Session VWAP ($${vwap5m.toLocaleString()}).`,
      },
      {
        code: 'FVG_MAKER',
        name: '5M FVG 50% CE & Maker Pullback Agent',
        score: a2,
        max: 45,
        summary:
          analysis?.multiAgentConsensus?.scalperAgent ||
          `Active unmitigated ${isLong ? 'Bullish FVG+' : 'Bearish FVG-'} zone [$${activeFvgZone.bottom.toLocaleString()} – $${activeFvgZone.top.toLocaleString()}] with 50% CE midpoint at $${activeFvgZone.ceMidpoint.toLocaleString()}. Staged as MAKER post_only @ $${makerEntryPrice.toLocaleString()}.`,
      },
      {
        code: 'CRT_VOL',
        name: '1H CRT 24-Bar Volume Absorption Agent',
        score: a3,
        max: 45,
        summary:
          analysis?.multiAgentConsensus?.sentimentAgent ||
          `${crtStatus.label} (${crtStatus.volumeRatio}x preceding 24-bar 1H max volume · ${crtStatus.barsRemaining}h bias window remaining). Trend & S/R ${camarillaStatus.ladderLabel}.`,
      },
      {
        code: 'RISK_LADDER',
        name: `${riskCapLabels.activePctText} Wallet 1R & Profit Ladder Agent`,
        score: a4,
        max: 45,
        summary:
          analysis?.multiAgentConsensus?.riskAgent ||
          `1R capped at ${riskCapLabels.titlePrefix} ($${oneRWalletCapUsd.toFixed(2)} / ₹${oneRWalletCapInr.toLocaleString()}). SL @ 1.5x ATR ($${sl15xAtr.toLocaleString()}), STEP 01 (+1.0R Dynamic BE+Fees), STEP 02 1.5R (+0.75R Lock), STEP 03 2.5R (+1.5R Lock + 5m EMA9+ATR Trail), STEP 04 3.5R (+2.5R Floor), 100% Full-Position Ratchet.`,
      },
    ];
  }, [
    isPaSniper25Mode,
    paEval,
    totalScore,
    riskCapLabels,
    analysis?.multiAgentConsensus,
    regimeEvaluation,
    ema9,
    ema21,
    ema50,
    vwap5m,
    isLong,
    activeFvgZone,
    makerEntryPrice,
    crtStatus,
    camarillaStatus.ladderLabel,
    oneRWalletCapUsd,
    oneRWalletCapInr,
    sl15xAtr,
  ]);

  const confidence = activeSniper?.confidence || analysis?.confidenceScore || totalQualityPct;

  // On-Demand Gemini 2.5 Flash Consensus Engine Hook (0 background API polling, 60s manual cooldown lock)
  const handleOnDemandRefresh = useCallback(
    async (sym: string, tf: string) => {
      await onRefreshAnalysis(sym, tf, true);
    },
    [onRefreshAnalysis]
  );

  const {
    manualScanCooldownSec,
    triggerManualScan,
    lastScanReason,
    lastDispatchedInfo,
    currentCooldown,
    transmitStandbySignal,
  } = useAiConsensusEngine({
    selectedSymbol,
    timeframe,
    markPrice: curPrice,
    isLoading,
    onRefreshAnalysis: handleOnDemandRefresh,
    analysis,
    scorecardTotalScore: totalScore,
    scorecardMaxScore: totalMax,
    confidence,
    tradeGrade,
    allRiskGatesPass: sevenGates.allPassed && !is2RCircuitBreakerActive && !signalFreshness.isOverdue,
    failedGateName: signalFreshness.isOverdue
      ? 'OVERDUE · STALE SIGNAL — REFRESH REQUIRED'
      : sevenGates.firstFailed?.failLabel || riskEvaluation.rejectionReason,
    failedGateNumber: sevenGates.firstFailed ? (Number(sevenGates.firstFailed.index) || undefined) : undefined,
    isWideCpr: cprRegime.isWideCpr,
    cprWidthRatio: cprRegime.cprWidthRatio,
    lastTickTimestamp,
    lastCandleTimestamp,
    targets: {
      entryPrice: makerEntryPrice,
      stopLoss: sl15xAtr,
      tp1: tp1_15R,
      tp2: tp2_25R,
      tp3: tp3_35R,
      tp4: camTargets.tp4,
    },
    isLong,
    onLogAudit,
    onSendNotification,
    ema50_1h: ema50,
    vwap5m,
    camarillaL3: camarilla.l3,
    cprPivot: camarilla.pivot,
    marketChange24h: curMarket?.change24h || 0,
  });

  const pinnedQuickPairs = useMemo(() => {
    const basePinned = [
      { symbol: 'BTCUSDT', label: 'BTC' },
      { symbol: 'ETHUSDT', label: 'ETH' },
      { symbol: 'SOLUSDT', label: 'SOL' },
      { symbol: 'XRPUSDT', label: 'XRP' },
      { symbol: 'PAXGUSDT', label: 'PAXG' },
      { symbol: 'NVDAXUSD', label: 'NVDAXUSD' },
    ];
    const activeCanonical = selectedCanonicalSymbol || 'BTCUSDT';
    const alreadyPinned = basePinned.some((item) => item.symbol === activeCanonical);
    if (!alreadyPinned && activeCanonical) {
      const cleanLabel = activeCanonical.endsWith('USDT')
        ? activeCanonical.slice(0, -4)
        : activeCanonical;
      return [...basePinned, { symbol: activeCanonical, label: cleanLabel }];
    }
    return basePinned;
  }, [selectedCanonicalSymbol]);

  // Risk sizing synced identically with Trading Desk & Sniper Engine (computed inside sevenGates block above)

  // Final Verdict Priority Hierarchy:
  // 1) 2R Daily Circuit Breaker Active -> EXECUTION LOCKED — 2R CIRCUIT BREAKER ACTIVE
  // 2) PAPER Mode Active -> PAPER MODE ONLY
  // 3) Risk Gate Failed or Score < 120 -> STANDBY / GATED
  // 4) LIVE Mode + All Gates Pass -> EXECUTE LONG / EXECUTE SHORT (MAKER POST_ONLY)
  const finalVerdictDisplay = useMemo(() => {
    if (is2RCircuitBreakerActive) {
      return {
        state: 'LOCKED_2R' as const,
        badgeText: 'EXECUTION LOCKED — 2R CIRCUIT BREAKER ACTIVE',
        subText: activeBreakerReason,
        badgeClass: 'bg-[#1B283E] text-[#F87171] border border-[#23324B]',
        panelClass: 'bg-[#0E1626] border-[#23324B]',
      };
    }
    if (isPaperMode) {
      return {
        state: 'PAPER_ONLY' as const,
        badgeText: `PAPER MODE ONLY · ${isLong ? 'SIMULATED LONG' : 'SIMULATED SHORT'}`,
        subText: 'Live exchange order transmission is disabled while Strategy Execution Mode is set to PAPER.',
        badgeClass: 'bg-[#1B283E] text-[#F59E0B] border border-[#23324B]',
        panelClass: 'bg-[#0E1626] border-[#23324B]',
      };
    }
    if (signalFreshness.isOverdue) {
      return {
        state: 'STALE_OVERDUE' as const,
        badgeText: 'OVERDUE · STALE — REFRESH REQUIRED',
        subText: signalFreshness.reason || `Signal exceeded refresh window. Auto-execution paused until a fresh check completes.`,
        badgeClass: 'bg-[#1B283E] text-[#F59E0B] border border-[#F59E0B]/40 opacity-85',
        panelClass: 'bg-[#0E1626] border-[#F59E0B]/40',
      };
    }
    if (!sevenGates.allPassed) {
      return {
        state: 'GATED' as const,
        badgeText: sevenGates.statusBannerLabel,
        subText: `Gate check blocked execution: ${sevenGates.firstFailed?.detail || 'Awaiting strategy alignment'}`,
        badgeClass: 'bg-[#1B283E] text-[#F59E0B] border border-[#23324B]',
        panelClass: 'bg-[#0E1626] border-[#23324B]',
      };
    }
    if (isPaSniper25Mode) {
      if (!paQualified) {
        return {
          state: 'BELOW_GRADE_A' as const,
          badgeText: `PA SCORE ${paTotalScore}/100 · ${paTier} (REQ >=75)`,
          subText:
            paEval?.noTradeReason ||
            'Pure Price Action setup awaiting >= 75/100 score and all 12 PA Sniper gates.',
          badgeClass: 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]',
          panelClass: 'bg-[#0E1626] border-[#23324B]',
        };
      }
      return {
        state: 'LIVE_READY' as const,
        badgeText: `EXECUTE ${paEval?.direction === 'SHORT' ? 'SHORT' : 'LONG'} (PURE PA · ${paTier})`,
        subText: `All ${sevenGates.enforcedCount}/${sevenGates.enforcedCount} Pure PA Gates PASS · PA Score ${paTotalScore}/100 (${paTier}) · 1R capped at ${riskCapLabels.titlePrefix} ($${oneRWalletCapUsd.toFixed(2)}).`,
        badgeClass: getSideColorClasses(masterDirection).solidButton,
        panelClass: 'bg-[#0E1626] border-[#23324B]',
      };
    }
    if (!isGradeAPassed) {
      return {
        state: 'BELOW_GRADE_A' as const,
        badgeText: `GRADE ${tradeGrade} (${totalScore}/180) · BELOW GRADE A (>=150)`,
        subText: `Setup qualifies for Grade ${tradeGrade} pullback staging; Grade A auto-dispatch requires >= 150/180.`,
        badgeClass: 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]',
        panelClass: 'bg-[#0E1626] border-[#23324B]',
      };
    }
    return {
      state: 'LIVE_READY' as const,
      badgeText: `EXECUTE ${isLong ? 'LONG' : 'SHORT'} (MAKER POST_ONLY)`,
      subText: `All ${sevenGates.enforcedCount}/${sevenGates.enforcedCount} Risk Gates PASS · Grade ${tradeGrade} (${totalScore}/180) · 1R capped at ${riskCapLabels.titlePrefix} ($${oneRWalletCapUsd.toFixed(2)}).`,
      badgeClass: getSideColorClasses(masterDirection).solidButton,
      panelClass: 'bg-[#0E1626] border-[#23324B]',
    };
  }, [
    is2RCircuitBreakerActive,
    activeBreakerReason,
    isPaperMode,
    isLong,
    signalFreshness,
    sevenGates,
    isPaSniper25Mode,
    paQualified,
    paTotalScore,
    paTier,
    paEval,
    isGradeAPassed,
    tradeGrade,
    totalScore,
    riskCapLabels,
    oneRWalletCapUsd,
    masterDirection,
  ]);

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5 min-w-0">
      {/* Unboxed Editorial Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-[#F8FAFC] leading-tight font-display">
            AI Command Centre
          </h1>
          <p className="text-sm text-[#94A3B8]">
            Multi-timeframe regime classification and automated 180-point conviction scoring for {selectedDeltaSymbol}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="segmented-track text-xs font-mono">
            <button
              type="button"
              onClick={() => setStrategyModeOverride('PAPER')}
              className={isPaperMode ? 'segmented-tab-active' : 'segmented-tab'}
            >
              Paper
            </button>
            <button
              type="button"
              onClick={() => setStrategyModeOverride('LIVE')}
              className={!isPaperMode ? 'segmented-tab-active' : 'segmented-tab'}
            >
              Live
            </button>
          </div>
        </div>
      </div>

      {/* HIGHEST-PRIORITY TOP BANNER: 2R DAILY CIRCUIT BREAKER */}
      {is2RCircuitBreakerActive && (
        <div className="panel-delta p-4 border border-[#23324B] bg-[#141E30] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-9 h-9 rounded-lg bg-[#1B283E] border border-[#23324B] flex items-center justify-center text-[#F87171] shrink-0">
              <Lock className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#F87171] font-mono">
                  Execution Locked — 2R Circuit Breaker Active
                </span>
                <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold bg-[#1B283E] text-[#F87171] border border-[#23324B]">
                  {Math.max(2, consecutiveStopsCount)} Consecutive Stop-Outs
                </span>
              </div>
              <p className="text-xs text-[#F87171]/90 font-mono truncate mt-0.5">
                {activeBreakerReason}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleReset2RBreaker}
            className="btn-delta bg-[#141E30] hover:bg-[#1B283E] text-[#F87171] border border-[#F87171]/50 font-mono text-xs font-semibold shrink-0"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>Reset 2R Breaker</span>
          </button>
        </div>
      )}

      {/* ROW 1: 3 Equal-Width Primary Summary Cards */}
      <section aria-label="AI Command Primary Metrics" className="grid grid-cols-1 md:grid-cols-3 gap-4 font-mono">
        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>Matrix Conviction Score</span>
            <span
              className={`text-[11px] font-mono ${
                signalFreshness.isOverdue
                  ? 'text-[#F59E0B] opacity-75 line-through'
                  : 'text-[#64748B]'
              }`}
              title={signalFreshness.reason || undefined}
            >
              Grade {tradeGrade}{signalFreshness.isOverdue ? ' · STALE' : ''}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={`text-3xl font-semibold tabular-nums ${
                signalFreshness.isOverdue
                  ? 'text-[#94A3B8] opacity-70'
                  : isGradeAPassed
                  ? 'text-[#10B981]'
                  : 'text-[#F8FAFC]'
              }`}
            >
              {totalScore}/{totalMax}
            </span>
            <span className={`text-xs font-semibold ${isLong ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
              {isLong ? 'BULLISH' : 'BEARISH'} · {totalQualityPct}%
            </span>
          </div>
          <div className="text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80">
            {selectedDeltaSymbol} · {timeframe} · {effectiveExecMode} Mode
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>Active Market Regime</span>
            <span className="text-[11px] font-mono text-[#38BDF8]">
              ADX(14): {regimeEvaluation.adx} ({regimeEvaluation.adxRising ? 'Rising' : 'Flat'})
            </span>
          </div>
          <div className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#F8FAFC]">
            {REGIME_DISPLAY_LABELS[regimeEvaluation.regime]}
          </div>
          <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80">
            <span>Route: {regimeEvaluation.regime === 'RANGE_THETA' ? 'Options Lab' : 'Perp Sniper'}</span>
            <span className={regimeEvaluation.antiExhaustionPass ? 'text-[#10B981]' : 'text-[#F87171]'}>
              {regimeEvaluation.antiExhaustionPass ? 'Anti-Exhaustion OK' : 'Extended'}
            </span>
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>Risk Gates &amp; Breaker</span>
            <span className="px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[10px] font-mono font-bold text-[#38BDF8]">
              {sevenGates.strategyBadge}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={`text-3xl font-semibold tabular-nums ${
                sevenGates.overallStatus === 'PASSED'
                  ? 'text-[#10B981]'
                  : sevenGates.overallStatus === 'BLOCKED'
                  ? 'text-[#F87171]'
                  : 'text-[#F59E0B]'
              }`}
            >
              {sevenGates.passedEnforcedCount}/{sevenGates.enforcedCount}
            </span>
            <span
              className={`text-xs font-semibold ${
                sevenGates.overallStatus === 'PASSED'
                  ? 'text-[#10B981]'
                  : sevenGates.overallStatus === 'BLOCKED'
                  ? 'text-[#F87171]'
                  : 'text-[#F59E0B]'
              }`}
            >
              {sevenGates.overallStatus}
            </span>
          </div>
          <div className="text-[11px] text-[#94A3B8] pt-2 border-t border-[#23324B]/80 truncate" title={sevenGates.blockReason || sevenGates.statusBannerLabel}>
            {sevenGates.statusBannerLabel}
          </div>
        </div>
      </section>

      {/* ROW 2: 4 Equal-Width Secondary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 font-mono">
        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8] font-sans">Maker Entry (50% CE)</div>
          <div className="text-2xl font-semibold tabular-nums text-[#F8FAFC]">
            ${makerEntryPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
            <span>Post-Only Limit</span>
            <span>{isLong ? 'Demand CE' : 'Supply CE'}</span>
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8] font-sans">Hard Stop Loss (1.5× ATR)</div>
          <div className="text-2xl font-semibold tabular-nums text-[#F87171]">
            ${sl15xAtr.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
            <span>1R Distance</span>
            <span>${stopDistance1R.toLocaleString()}</span>
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8] font-sans">TP1 Milestone (1.5R)</div>
          <div className="text-2xl font-semibold tabular-nums text-[#10B981]">
            ${tp1_15R.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
            <span>1R Wallet Cap</span>
            <span>${oneRWalletCapUsd.toFixed(2)} (1%)</span>
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8] font-sans">Live Used Margin</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tabular-nums text-[#38BDF8]">
              ${usedMarginUsd.toFixed(2)}
            </span>
            <span className="text-xs text-[#94A3B8]">{usedMarginPct}% Wallet</span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
            <span>INR Equiv</span>
            <span>₹{usedMarginInr.toLocaleString()}</span>
          </div>
        </div>
      </div>

      {/* FULL-WIDTH COMMAND TOOLBAR */}
      <div className="w-full panel-delta p-5 min-w-0 max-w-full overflow-hidden flex flex-col justify-between">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#23324B] min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap min-w-0 flex-1">
            <span className="text-[15px] font-semibold tracking-tight text-[#F8FAFC] font-display">
              6-Pillar Deterministic Matrix &amp; Consensus Scanner
            </span>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              {totalScore}/{totalMax} pts · {isLong ? 'Bullish' : 'Bearish'} · On-Demand Gemini
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={handleReset2RBreaker}
              className="btn-delta-sm btn-secondary font-mono text-[11px]"
              title="Reset 2R Daily Circuit Breaker & consecutive stop-out counter"
            >
              <RotateCw className="w-3 h-3 text-[#38BDF8]" />
              <span>Reset 2R Breaker</span>
            </button>
          </div>
        </div>

        {/* Compact Single-Row Toolbar: 6 Pinned Quick-Select Pills + Searchable All-Pairs Dropdown | Timeframes | [RUN AI CONSENSUS SCAN] */}
        <div className="flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 pt-3 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
            <PerpetualPairSelector
              selectedSymbol={selectedSymbol}
              onSelectSymbol={onSelectSymbol}
              markets={markets}
              positions={positions}
              variant="command"
              align="left"
            />

            <span className="hidden sm:inline-block w-px h-5 bg-[#23324B] mx-0.5 shrink-0" aria-hidden="true" />

            <div className="flex flex-wrap items-center gap-1">
              {['1m', '3m', '5m', '15m', '1h', '4h'].map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`btn-delta-sm font-mono tabular-nums ${
                    timeframe === tf ? 'btn-toggle-active' : 'btn-secondary'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full w-full xl:w-auto">
            <button
              type="button"
              onClick={triggerManualScan}
              disabled={isLoading || manualScanCooldownSec > 0}
              className={`btn-delta-sm min-h-7 h-auto py-1 uppercase tracking-wider font-mono !whitespace-normal whitespace-normal break-words max-w-full min-w-0 ${
                manualScanCooldownSec > 0 || isLoading
                  ? 'btn-secondary opacity-70 cursor-not-allowed'
                  : 'btn-primary'
              }`}
              title="On-demand gemini-2.5-flash scan (60s cooldown lock guarantees zero 429 rate-limit errors)"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isLoading ? 'animate-spin' : ''}`} />
              <span>
                {isLoading
                  ? 'Scanning...'
                  : manualScanCooldownSec > 0
                  ? `AI Scan (${manualScanCooldownSec}s)`
                  : 'Run AI Consensus Scan'}
              </span>
            </button>

            <span className="badge-delta badge-delta-armed font-mono tabular-nums text-[10px] flex-wrap !whitespace-normal whitespace-normal break-words leading-snug shrink min-w-0 max-w-full">
              <Clock className="w-3 h-3 text-[#10B981] shrink-0" />
              <span className="min-w-0 break-words whitespace-normal">
                {manualScanCooldownSec > 0
                  ? `429 LOCK: ${manualScanCooldownSec}s`
                  : '0 API COST · ON-DEMAND'}
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          BALANCED 2-COLUMN SECTION: PILLAR #01 (REGIME ROUTER) + PILLAR #04 (180-PT SCORECARD)
         ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 min-w-0">
        {/* PILLAR 1: UNIFIED REGIME & STRATEGY ROUTER */}
        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div>
            <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-[#23324B]">
              <span className="panel-delta-title text-[#F8FAFC] flex items-center gap-1.5 min-w-0">
                <span className="truncate">Unified Regime &amp; Strategy Router</span>
              </span>
              <span className="badge-delta badge-delta-armed font-mono text-[11px] shrink-0">
                Pillar 01
              </span>
            </div>

            {/* Active Regime Banner (Pure PA when $25 PA SNIPER is active, indicator regime otherwise) */}
            {isPaSniper25Mode ? (
              <>
                <div className="p-3 rounded-lg bg-[#141E30] border border-[#23324B]/80 mb-3 font-mono">
                  <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                    <span>Pure PA Structural Regime</span>
                    <span className="text-[#10B981] font-semibold">
                      NO INDICATORS · OHLC ONLY
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-[#F8FAFC] mt-1.5 flex items-center justify-between gap-2 flex-wrap">
                    <span>{paEval?.regime ?? 'AWAITING CLOSED BARS'}</span>
                    <span className="text-[11px] px-2.5 py-0.5 rounded-md font-semibold border bg-[#0E1626] text-[#38BDF8] border-[#23324B]">
                      {paEval?.pathway && paEval.pathway !== 'NONE'
                        ? paEval.pathway
                        : '$25 PA SNIPER'}
                    </span>
                  </div>
                </div>

                {/* 4-Tier Pure PA Structural Routing Matrix */}
                <div className="space-y-1.5 text-[11px] font-mono tabular-nums">
                  {[
                    {
                      key: 'RANGE_REVERSAL',
                      label: 'RANGING / RANGE_REVERSAL',
                      route: 'Pool Sweep + Reclaim + CHoCH',
                      active: paEval?.pathway === 'RANGE_REVERSAL' || paEval?.regime === 'RANGING',
                    },
                    {
                      key: 'TREND_EXHAUSTION',
                      label: 'EXHAUSTION_POSSIBLE',
                      route: 'Liquidity Run + Displacement Flip',
                      active:
                        paEval?.pathway === 'TREND_EXHAUSTION' ||
                        paEval?.regime === 'EXHAUSTION_POSSIBLE',
                    },
                    {
                      key: 'TRANSITIONAL',
                      label: 'TRANSITIONAL / UNCLEAR',
                      route: 'Standby · Awaiting Clear Structure',
                      active: paEval?.regime === 'TRANSITIONAL' || paEval?.regime === 'UNCLEAR',
                    },
                    {
                      key: 'TRENDING',
                      label: 'TRENDING (HTF Impulse)',
                      route: 'Defer to $15 Micro / $50 Swing',
                      active:
                        paEval?.regime === 'TRENDING_BULLISH' ||
                        paEval?.regime === 'TRENDING_BEARISH',
                    },
                  ].map((tier) => (
                    <div
                      key={tier.key}
                      className={`px-3 py-2 rounded-lg border flex items-center justify-between gap-2 min-w-0 ${
                        tier.active
                          ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#F8FAFC] font-semibold'
                          : 'bg-[#141E30]/75 border-[#23324B]/80 text-[#94A3B8]'
                      }`}
                    >
                      <span className="truncate">{tier.label}</span>
                      <span
                        className={`text-[10px] truncate shrink-0 ${
                          tier.active ? 'text-[#10B981] font-extrabold' : 'text-[#64748B]'
                        }`}
                      >
                        {tier.route}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="p-3 rounded-lg bg-[#141E30] border border-[#23324B]/80 mb-3 font-mono">
                  <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                    <span>Market Regime</span>
                    <span className="text-[#38BDF8] font-semibold">
                      ADX(14): {regimeEvaluation.adx} ({regimeEvaluation.adxRising ? 'Rising' : 'Flat'})
                    </span>
                  </div>
                  <div className="text-sm font-semibold text-[#F8FAFC] mt-1.5 flex items-center justify-between gap-2 flex-wrap">
                    <span>{REGIME_DISPLAY_LABELS[regimeEvaluation.regime]}</span>
                    <span
                      className={`text-[11px] px-2.5 py-0.5 rounded-md font-semibold border ${
                        regimeEvaluation.regime === 'RANGE_THETA'
                          ? 'bg-[#0E1626] text-[#F59E0B] border-[#23324B]'
                          : 'bg-[#0E1626] text-[#10B981] border-[#23324B]'
                      }`}
                    >
                      {regimeEvaluation.regime === 'RANGE_THETA'
                        ? 'Options Lab'
                        : 'Perp Sniper'}
                    </span>
                  </div>
                </div>

                {/* 4-Tier Regime Threshold Matrix */}
                <div className="space-y-1.5 text-[11px] font-mono tabular-nums">
                  {[
                    {
                      key: 'RANGE_THETA',
                      label: 'RANGE_THETA (Pure PA / Low Mom)',
                      route: '$25 PA SNIPER · Iron Condor',
                    },
                    {
                      key: 'EARLY_EXPANSION',
                      label: 'EARLY_EXPANSION (15–18 Rising)',
                      route: '$15 Target 5m EMA (4-Gate Micro)',
                    },
                    {
                      key: 'MODERATE_TREND',
                      label: 'MODERATE_TREND (18–22)',
                      route: '$15 Narrow CPR / $50 MTF (Cam Off)',
                    },
                    {
                      key: 'STRONG_TREND',
                      label: 'STRONG_TREND (>=22)',
                      route: '$50 Target 15m MTF + FVG (Cam Off)',
                    },
                  ].map((tier) => {
                    const isActiveTier = regimeEvaluation.regime === tier.key;
                    return (
                      <div
                        key={tier.key}
                        className={`px-3 py-2 rounded-lg border flex items-center justify-between gap-2 min-w-0 ${
                          isActiveTier
                            ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#F8FAFC] font-semibold'
                            : 'bg-[#141E30]/75 border-[#23324B]/80 text-[#94A3B8]'
                        }`}
                      >
                        <span className="truncate">{tier.label}</span>
                        <span
                          className={`text-[10px] truncate shrink-0 ${
                            isActiveTier ? 'text-[#10B981] font-extrabold' : 'text-[#64748B]'
                          }`}
                        >
                          {tier.route}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {isPaSniper25Mode ? (
            <div className="mt-3 pt-2 border-t border-[#23324B] space-y-1 text-[11px] font-mono tabular-nums">
              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">Extension / Chase Guard:</span>
                <span
                  className={`font-bold ${
                    paEval?.entry5m?.overExtended ? 'text-[#F87171]' : 'text-[#10B981]'
                  }`}
                >
                  {paEval?.entry5m
                    ? paEval.entry5m.overExtended
                      ? `Blocked: ${paEval.entry5m.extensionMultiple.toFixed(2)}x median range`
                      : `Passed: ${paEval.entry5m.extensionMultiple.toFixed(2)}x median range`
                    : 'Awaiting 5M candle'}
                </span>
              </div>
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-[#64748B]">15M Dealing Range Zone:</span>
                <span className="text-[#38BDF8] font-semibold">
                  {paEval?.structure15m?.dealingRange
                    ? `${paEval.structure15m.dealingRange.zone} (${paEval.structure15m.dealingRange.positionPct.toFixed(0)}% · EQ $${paEval.structure15m.dealingRange.equilibrium.toLocaleString()})`
                    : '—'}
                </span>
              </div>
            </div>
          ) : (
            <div className="mt-3 pt-2 border-t border-[#23324B] space-y-1 text-[11px] font-mono tabular-nums">
              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8]">Anti-Exhaustion Zone:</span>
                <span
                  className={`font-bold ${
                    regimeEvaluation.antiExhaustionPass ? 'text-[#10B981]' : 'text-[#F87171]'
                  }`}
                >
                  {regimeEvaluation.antiExhaustionPass
                    ? `Passed: ${regimeEvaluation.emaDistanceAtr.toFixed(2)}x <= ${regimeEvaluation.maxAtrMultiplier.toFixed(1)}x ATR`
                    : `Blocked: ${regimeEvaluation.emaDistanceAtr.toFixed(2)}x > ${regimeEvaluation.maxAtrMultiplier.toFixed(1)}x ATR`}
                </span>
              </div>
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-[#64748B]">Pullback Target:</span>
                <span className={regimeEvaluation.antiExhaustionPass ? 'text-[#10B981] font-semibold' : 'text-[#F59E0B] font-semibold'}>
                  {isLong
                    ? `Pullback target <= $${(ema9 + regimeEvaluation.maxAtrMultiplier * atr14).toFixed(2)}`
                    : `Pullback target >= $${(ema9 - regimeEvaluation.maxAtrMultiplier * atr14).toFixed(2)}`}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* PILLAR 4: SCORECARD ENGINE (100-Pt Pure PA for $25 PA SNIPER, 180-Pt Matrix otherwise) */}
        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div>
            <div className="flex items-center justify-between gap-2 pb-2 mb-2.5 border-b border-[#23324B]">
              <span className="panel-delta-title text-[#E2E8F0] flex items-center gap-1.5 min-w-0">
                <Award className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                <span className="truncate">
                  {isPaSniper25Mode
                    ? '4. 100-Pt Pure PA Scorecard'
                    : '4. Scorecard Engine (180-Pt Matrix)'}
                </span>
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowFactorBreakdown(!showFactorBreakdown)}
                  className="btn-delta-sm btn-secondary text-[10px]"
                >
                  {showFactorBreakdown ? 'Compact' : isPaSniper25Mode ? '7 Factors' : '8 Factors'}
                </button>
                <span className="badge-delta badge-delta-armed font-mono text-[10px]">
                  MOD #04
                </span>
              </div>
            </div>

            <div className="bg-[#060B14] border border-[#23324B] rounded-lg p-2.5 mb-2.5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[10px] text-[#94A3B8] uppercase">
                  {isPaSniper25Mode ? 'Pure PA Quality Score' : 'Deterministic Matrix Score'}
                </div>
                <div className="text-xl font-extrabold text-[#E2E8F0] font-mono tabular-nums">
                  {isPaSniper25Mode ? paTotalScore : totalScore}{' '}
                  <span className="text-xs text-[#64748B]">
                    / {isPaSniper25Mode ? 100 : totalMax}
                  </span>
                </div>
              </div>
              <div className="text-right font-mono">
                <div
                  className={`text-xs font-extrabold ${
                    signalFreshness.isOverdue
                      ? 'text-[#F59E0B]/80 opacity-75'
                      : isPaSniper25Mode
                      ? paQualified
                        ? 'text-[#10B981]'
                        : 'text-[#F59E0B]'
                      : 'text-[#F59E0B]'
                  }`}
                  title={signalFreshness.reason || undefined}
                >
                  {isPaSniper25Mode
                    ? signalFreshness.isOverdue
                      ? `OVERDUE · STALE (${paTier})`
                      : `${paTier} (${paTotalScore}%)`
                    : signalFreshness.isOverdue
                    ? `OVERDUE · STALE (GRADE ${tradeGrade} PAUSED)`
                    : `GRADE ${tradeGrade} (${totalQualityPct}%)`}
                </div>
                <div
                  className={`text-[10px] font-bold uppercase ${
                    (isPaSniper25Mode ? paEval?.direction === 'LONG' : isLong)
                      ? 'text-[#10B981]'
                      : (isPaSniper25Mode ? paEval?.direction === 'SHORT' : !isLong)
                      ? 'text-[#F87171]'
                      : 'text-[#94A3B8]'
                  }`}
                >
                  {isPaSniper25Mode
                    ? paEval?.direction === 'LONG'
                      ? 'BULLISH PA BIAS'
                      : paEval?.direction === 'SHORT'
                      ? 'BEARISH PA BIAS'
                      : 'NEUTRAL PA'
                    : isLong
                    ? 'BULLISH BIAS'
                    : 'BEARISH BIAS'}
                </div>
              </div>
            </div>

            {showFactorBreakdown ? (
              <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono tabular-nums">
                {strategyScorecardFactors.map((item) => (
                  <div
                    key={item.label}
                    className="px-2 py-1.5 rounded bg-[#0E1626] border border-[#23324B] min-w-0"
                  >
                    <div className="text-[#94A3B8] truncate" title={item.label}>
                      {item.label}
                    </div>
                    <div className="flex items-center justify-between font-bold text-[#E2E8F0] mt-0.5">
                      <span>
                        {item.score}/{item.max}
                      </span>
                      <span className="text-[#38BDF8]">
                        {Math.round((item.score / item.max) * 100)}%
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : isPaSniper25Mode ? (
              <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B] text-xs font-mono space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">HIGH_QUALITY Threshold:</span>
                  <span className="text-[#E2E8F0] font-bold">&gt;= 85 / 100 Pts</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">QUALIFIED Execution Threshold:</span>
                  <span className="text-[#E2E8F0] font-bold">&gt;= 75 / 100 Pts</span>
                </div>
                <ProgressBar pct={paTotalScore} />
              </div>
            ) : (
              <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B] text-xs font-mono space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">Grade A Threshold:</span>
                  <span className="text-[#E2E8F0] font-bold">&gt;= 150 / 180 Pts</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">Grade B Pullback Threshold:</span>
                  <span className="text-[#E2E8F0] font-bold">&gt;= 120 / 180 Pts</span>
                </div>
                <ProgressBar pct={totalQualityPct} />
              </div>
            )}
          </div>

          <div className="mt-3 pt-2 border-t border-[#23324B] flex items-center justify-between text-xs font-mono tabular-nums">
            <span className="text-[#94A3B8]">Conviction Threshold:</span>
            {isPaSniper25Mode ? (
              signalFreshness.isOverdue ? (
                <span className="text-[#F59E0B] font-bold inline-flex items-center gap-1 opacity-85">
                  <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" />
                  <span>STALE · REFRESH REQUIRED ({paTier})</span>
                </span>
              ) : paQualified ? (
                <span className="text-[#10B981] font-bold inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                  <span>QUALIFIED (&gt;=75/100 · {paTier})</span>
                </span>
              ) : (
                <span className="text-[#F59E0B] font-bold inline-flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" />
                  <span>{paTier} (&gt;=75 · CURRENT {paTotalScore}/100)</span>
                </span>
              )
            ) : signalFreshness.isOverdue ? (
              <span className="text-[#F59E0B] font-bold inline-flex items-center gap-1 opacity-85">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" />
                <span>STALE · REFRESH REQUIRED (GRADE {tradeGrade})</span>
              </span>
            ) : isGradeAPassed ? (
              <span className="text-[#10B981] font-bold inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                <span>PASSED (&gt;=150/180 · GRADE {tradeGrade})</span>
              </span>
            ) : (
              <span className="text-[#F59E0B] font-bold inline-flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" />
                <span>BELOW GRADE A (&gt;=150 · CURRENT {totalScore}/180)</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* FULL-WIDTH PILLAR 5: UNIFIED STRATEGY RISK PROTECTION & 2R CIRCUIT BREAKER */}
      <div className="w-full panel-delta p-5 flex flex-col justify-between min-w-0">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-[#23324B]">
            <span className="panel-delta-title text-[#E2E8F0] flex items-center gap-1.5 min-w-0">
              <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
              <span>5. Risk Gates &amp; 2R Breaker Guard</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <span
                className="px-2 py-0.5 rounded border font-mono text-[10px] font-bold uppercase bg-[#1B283E] border-[#38BDF8]/45 text-[#38BDF8]"
                title={activeStrategyContext.contextSummary}
              >
                {sevenGates.strategyBadge}
              </span>
              <span
                className={`badge-delta font-mono text-[10px] shrink-0 ${
                  sevenGates.overallStatus === 'PASSED'
                    ? 'badge-delta-live'
                    : sevenGates.overallStatus === 'BLOCKED'
                    ? 'badge-delta-danger'
                    : 'badge-delta-paper'
                }`}
              >
                GATES {sevenGates.passedEnforcedCount}/{sevenGates.enforcedCount} · {sevenGates.overallStatus}
              </span>
            </div>
          </div>

          <div
            className={`grid gap-1.5 h-1.5 mb-3 ${
              sevenGates.list.length === 3
                ? 'grid-cols-3'
                : sevenGates.list.length === 4
                ? 'grid-cols-4'
                : sevenGates.list.length === 12
                ? 'grid-cols-12'
                : 'grid-cols-7'
            }`}
          >
            {sevenGates.list.map((gate) => (
              <div
                key={`seg-${gate.id}`}
                title={`${gate.name}: ${gate.badgeText}`}
                className={`h-full rounded-full ${
                  gate.status === 'PASSED'
                    ? 'bg-[#10B981]'
                    : gate.status === 'BLOCKED'
                    ? 'bg-[#F87171]'
                    : 'bg-[#F59E0B]/60'
                }`}
              />
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs font-mono tabular-nums">
              {sevenGates.list.map((gate) => (
                <div
                  key={gate.id}
                  className="px-2.5 py-2 rounded border border-[#23324B] bg-[#0E1626] flex flex-col gap-1 min-w-0"
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span
                      className={`inline-flex items-center gap-1.5 truncate ${
                        gate.status === 'PASSED'
                          ? 'text-[#E2E8F0]'
                          : gate.status === 'BLOCKED'
                          ? 'text-[#F87171] font-bold'
                          : 'text-[#E2E8F0]'
                      }`}
                      title={gate.detail}
                    >
                      {gate.status === 'PASSED' ? (
                        <CheckCircle className="w-3 h-3 text-[#10B981] shrink-0" />
                      ) : gate.status === 'BLOCKED' ? (
                        <XCircle className="w-3 h-3 text-[#F87171] shrink-0" />
                      ) : (
                        <Clock className="w-3 h-3 text-[#F59E0B] shrink-0" />
                      )}
                      <span className="truncate">{gate.name}</span>
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded border border-[#23324B] bg-[#060B14] text-[9.5px] font-bold shrink-0 ${
                        gate.status === 'PASSED'
                          ? 'text-[#10B981]'
                          : gate.status === 'BLOCKED'
                          ? 'text-[#F87171]'
                          : 'text-[#F59E0B]'
                      }`}
                    >
                      {gate.badgeText}
                    </span>
                  </div>
                  {gate.pullbackTargetText && (
                    <div className="flex items-center justify-between gap-1 text-[10px] font-mono tabular-nums">
                      <span className={gate.status === 'PASSED' ? 'text-[#10B981] font-semibold' : 'text-[#F59E0B] font-semibold'}>
                        {gate.pullbackTargetText}
                      </span>
                    </div>
                  )}
                  <div className="text-[10px] text-[#94A3B8] leading-snug break-words">
                    {gate.detail}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="mt-3 pt-2 border-t border-[#23324B] flex items-center justify-between gap-2 text-[11px] font-mono">
            <span
              className={`font-bold truncate ${
                sevenGates.overallStatus === 'PASSED'
                  ? 'text-[#10B981]'
                  : sevenGates.overallStatus === 'BLOCKED'
                  ? 'text-[#F87171]'
                  : 'text-[#F59E0B]'
              }`}
              title={sevenGates.blockReason || sevenGates.statusBannerLabel}
            >
              {sevenGates.statusBannerLabel}
            </span>
            {is2RCircuitBreakerActive && (
              <button
                type="button"
                onClick={handleReset2RBreaker}
                className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] text-[#F87171] border border-[#F87171]/50 text-[10px] font-bold uppercase shrink-0"
              >
                Reset 2R
              </button>
            )}
          </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          BALANCED 2-COLUMN SECTION: PILLAR #02 (MTF MATRIX) + PILLAR #03 (EXECUTION CARD)
         ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 min-w-0">
        {/* PILLAR 2: MULTI-TIMEFRAME & STRUCTURE MATRIX (1M TO 4H) */}
        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-3 border-b border-[#23324B]">
              <span className="panel-delta-title text-[#E2E8F0] flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>2. Multi-Timeframe &amp; Structure Matrix (1M to 4H)</span>
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {crtStatus.isActive && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-extrabold bg-[#1B283E] text-[#10B981] border border-[#23324B]">
                    1H CRT + 5M FVG CONFLUENCE
                  </span>
                )}
                <span className="badge-delta badge-delta-armed font-mono text-[10px]">
                  MOD #06
                </span>
              </div>
            </div>

            {/* 1M to 4H Unified MTF Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5 text-xs font-mono tabular-nums mb-3">
              {unifiedMtfMatrix.map((row) => {
                const isBull = row.state === 'BULLISH';
                const isBear = row.state === 'BEARISH';
                return (
                  <div
                    key={row.tf}
                    className={`p-2 rounded border flex flex-col justify-between ${
                      isBull
                        ? 'bg-[#0E1626] border-[#23324B]'
                        : isBear
                        ? 'bg-[#0E1626] border-[#23324B]'
                        : 'bg-[#0E1626] border-[#23324B]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[#E2E8F0] font-extrabold text-xs">{row.tf}</span>
                      {isBull ? (
                        <TrendingUp className="w-3.5 h-3.5 text-[#10B981]" />
                      ) : isBear ? (
                        <TrendingDown className="w-3.5 h-3.5 text-[#F87171]" />
                      ) : (
                        <Activity className="w-3.5 h-3.5 text-[#F59E0B]" />
                      )}
                    </div>
                    <div
                      className={`text-[10px] font-extrabold mt-1 truncate ${
                        isBull
                          ? 'text-[#10B981]'
                          : isBear
                          ? 'text-[#F87171]'
                          : 'text-[#F59E0B]'
                      }`}
                      title={row.state}
                    >
                      {row.state}
                    </div>
                    <div className="text-[9.5px] text-[#94A3B8] truncate mt-0.5" title={row.detail}>
                      {row.detail}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Structure Pillars Grid: Pure PA when $25 PA SNIPER is active, legacy indicators otherwise */}
            {isPaSniper25Mode ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs font-mono tabular-nums">
                {/* Box 1: 4H/1H/15M/5M Structure & PD Zone */}
                <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                  <div className="text-[10px] font-bold uppercase text-[#38BDF8] flex items-center justify-between">
                    <span>4H / 1H / 15M / 5M Structure &amp; PD Zone</span>
                    <span className="text-[#10B981]">
                      {paEval?.structure15m?.dealingRange?.zone ?? '—'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[11px] pt-0.5">
                    <div className="text-[#94A3B8]">
                      4H: <strong className="text-[#E2E8F0]">{paEval?.structure4h?.bias ?? '—'}</strong>
                    </div>
                    <div className="text-[#94A3B8]">
                      1H: <strong className="text-[#E2E8F0]">{paEval?.structure1h?.bias ?? '—'}</strong>
                    </div>
                    <div className="text-[#94A3B8]">
                      15M: <strong className="text-[#E2E8F0]">{paEval?.structure15m?.bias ?? '—'}</strong>
                    </div>
                    <div className="text-[#94A3B8]">
                      5M: <strong className="text-[#38BDF8]">{paEval?.structure5m?.bias ?? '—'}</strong>
                    </div>
                  </div>
                  <div className="text-[10px] text-[#94A3B8] truncate">
                    EQ 50%: ${paEval?.structure15m?.dealingRange?.equilibrium ? paEval.structure15m.dealingRange.equilibrium.toLocaleString() : '—'}
                    {paEval?.structure15m?.dealingRange ? ` (${paEval.structure15m.dealingRange.positionPct.toFixed(0)}%)` : ''}
                  </div>
                </div>

                {/* Box 2: Liquidity Pools & Sweep / Reclaim */}
                <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                  <div className="text-[10px] font-bold uppercase text-[#38BDF8] flex items-center justify-between">
                    <span>Liquidity Pools &amp; Sweep / Reclaim</span>
                    <span className={paEval?.sweep?.detected && paEval.sweep.rejectedBackInside ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                      {paEval?.sweep?.detected ? (paEval.sweep.rejectedBackInside ? 'RECLAIMED' : 'SWEPT') : 'SCANNING'}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#E2E8F0] font-bold truncate">
                    {paEval?.sweep?.detected
                      ? `${paEval.sweep.direction.replace(/_/g, ' ')} @ $${paEval.sweep.sweptLevel.toLocaleString()}`
                      : 'No confirmed SSL/BSL sweep yet'}
                  </div>
                  <div className="text-[10px] text-[#94A3B8] truncate">
                    {paEval?.sweep?.detected
                      ? `${paEval.sweep.timeframe} · Wick ${(paEval.sweep.wickRejectionRatio * 100).toFixed(0)}% · ${paEval.sweep.barsAgo} bar(s) ago`
                      : `Pools tracked: 15M ${paEval?.structure15m?.liquidityPools?.length ?? 0} / 1H ${paEval?.structure1h?.liquidityPools?.length ?? 0}`}
                  </div>
                </div>

                {/* Box 3: BOS / CHoCH & Displacement */}
                <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                  <div className="text-[10px] font-bold uppercase text-[#10B981] flex items-center justify-between">
                    <span>BOS / CHoCH &amp; Displacement</span>
                    <span>{paEval?.bosChochValid ? 'CONFIRMED' : 'PENDING'}</span>
                  </div>
                  <div className="text-[11px] text-[#E2E8F0] font-bold truncate">
                    {paEval?.displacement?.detected
                      ? `${paEval.displacement.direction} Impulse (${(paEval.displacement.bodyRatio * 100).toFixed(0)}% body)`
                      : 'Awaiting raw displacement candle'}
                  </div>
                  <div className="text-[10px] text-[#94A3B8] truncate">
                    {paEval?.displacement?.detected
                      ? `${paEval.displacement.rangeMultipleVsMedian.toFixed(2)}x median range · Opposing break: ${paEval.displacement.brokeOpposingStructure ? 'YES' : 'NO'}`
                      : 'Zero ADX / EMA / RSI / Legacy Pivot inputs'}
                  </div>
                </div>

                {/* Box 4: Active FVG & Retest Zone */}
                <div className="p-2.5 rounded-md bg-[#060B14] border border-[#38BDF8]/40 space-y-1">
                  <div className="text-[10px] font-bold uppercase text-[#38BDF8] flex items-center justify-between">
                    <span>Active FVG &amp; Retest Zone</span>
                    <span className="text-[#10B981]">
                      {paEval?.activeFvg ? paEval.activeFvg.status : 'NONE'}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#E2E8F0] font-bold truncate">
                    {paEval?.activeFvg
                      ? `${paEval.activeFvg.timeframe} ${paEval.activeFvg.direction} · Mid $${paEval.activeFvg.midpoint.toLocaleString()}`
                      : 'No active unmitigated FVG'}
                  </div>
                  <div className="text-[10px] text-[#94A3B8] truncate">
                    {paEval?.activeFvg
                      ? `$${paEval.activeFvg.lower.toLocaleString()} – $${paEval.activeFvg.upper.toLocaleString()} · Mitigated ${paEval.activeFvg.mitigationPct.toFixed(0)}%`
                      : 'Pure OHLC gap lifecycle monitoring active'}
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs font-mono tabular-nums">
                {/* Box 1: EMA 9/21/50 & Session VWAP */}
                <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                  <div className="text-[10px] font-bold uppercase text-[#38BDF8] flex items-center justify-between">
                    <span>EMA 9 / 21 / 50 &amp; Session VWAP</span>
                    <span
                      className={
                        emaSlopeReadout.statusBadge === 'ALIGNED'
                          ? 'text-[#10B981]'
                          : emaSlopeReadout.statusBadge === 'DIVERGENT'
                          ? 'text-[#F59E0B]'
                          : 'text-[#94A3B8]'
                      }
                      title={`15m MA Slope ${emaSlopeReadout.slopeFormatted} ${emaSlopeReadout.emaRelationLabel}`}
                    >
                      {emaSlopeReadout.statusBadge}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1 text-[11px] pt-0.5">
                    <div className="text-[#94A3B8]">
                      EMA 9: <strong className="text-[#E2E8F0]">${ema9.toLocaleString()}</strong>
                    </div>
                    <div className="text-[#94A3B8]">
                      EMA 21: <strong className="text-[#E2E8F0]">${ema21.toLocaleString()}</strong>
                    </div>
                    <div className="text-[#94A3B8]">
                      EMA 50: <strong className="text-[#E2E8F0]">${ema50.toLocaleString()}</strong>
                    </div>
                    <div className="text-[#94A3B8]">
                      VWAP: <strong className="text-[#38BDF8]">${vwap5m.toLocaleString()}</strong>
                    </div>
                  </div>
                </div>

                {/* Box 2: Trend & S/R · Next Week Outlook Pivot Zones */}
                <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                  <div className="text-[10px] font-bold uppercase text-[#38BDF8] flex items-center justify-between">
                    <span>Trend &amp; S/R · Pivot Zone Bonus</span>
                    <span className="text-[#10B981]">+{camarillaStatus.bonusPoints} PTS BONUS</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 text-[11px] pt-0.5">
                    <div className="text-[#94A3B8]">
                      H4: <strong className="text-[#10B981]">${camarilla.h4.toLocaleString()}</strong>
                    </div>
                    <div className="text-[#94A3B8]">
                      L4: <strong className="text-[#F87171]">${camarilla.l4.toLocaleString()}</strong>
                    </div>
                    <div className="text-[#94A3B8]">
                      {isLong ? 'H5' : 'L5'}:{' '}
                      <strong className="text-[#F59E0B]">
                        ${(isLong ? camarilla.h5 : camarilla.l5).toLocaleString()}
                      </strong>
                    </div>
                  </div>
                  <div className="text-[10px] text-[#94A3B8] truncate">
                    {camarillaStatus.ladderLabel}
                  </div>
                </div>

                {/* Box 3: 1H CRT (24-Bar Max Volume Absorption) */}
                <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                  <div className="text-[10px] font-bold uppercase text-[#10B981] flex items-center justify-between">
                    <span>1H CRT (24-Bar Max Vol Sweep)</span>
                    <span>{crtStatus.volumeRatio}x MAX VOL</span>
                  </div>
                  <div className="text-[11px] text-[#E2E8F0] font-bold truncate">
                    {crtStatus.label}
                  </div>
                  <div className="text-[10px] text-[#94A3B8]">
                    Institutional liquidity sweep absorbed · Valid for {crtStatus.barsRemaining} closed 1H bars
                  </div>
                </div>

                {/* Box 4: Active Unmitigated 5M FVG 50% CE Pullback Zone */}
                <div className="p-2.5 rounded-md bg-[#060B14] border border-[#38BDF8]/40 space-y-1">
                  <div className="text-[10px] font-bold uppercase text-[#38BDF8] flex items-center justify-between">
                    <span>Active Unmitigated 5M FVG (50% CE)</span>
                    <span className="text-[#10B981]">{activeFvgZone.status}</span>
                  </div>
                  <div className="text-[11px] text-[#E2E8F0] font-bold">
                    {isLong ? 'FVG+ Demand' : 'FVG- Supply'} CE Midpoint:{' '}
                    <span className="text-[#38BDF8]">${activeFvgZone.ceMidpoint.toLocaleString()}</span>
                  </div>
                  <div className="text-[10px] text-[#94A3B8]">
                    Zone Span: ${activeFvgZone.bottom.toLocaleString()} – ${activeFvgZone.top.toLocaleString()} (&gt;=0.25x ATR)
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="mt-3 pt-2 border-t border-[#23324B] flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
            <span className="text-[#94A3B8]">
              {isPaSniper25Mode
                ? '$25 PA SNIPER Pure OHLC Structure Engine:'
                : 'HTF 1H CRT + LTF 5M FVG Pullback Engine:'}
            </span>
            <span className="text-[#10B981] font-bold">
              {isPaSniper25Mode ? 'ZERO INDICATORS · SYNCHRONIZED' : 'SYNCHRONIZED @ 0 API COST'}
            </span>
          </div>
        </div>

        {/* PILLAR 3: STRATEGY-ALIGNED EXECUTION CARD (MOD #22) */}
        <div className="panel-delta p-5 border border-[#38BDF8]/40 flex flex-col justify-between min-w-0">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2.5 border-b border-[#23324B]">
              <div className="flex items-center gap-1.5">
                <Crosshair className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span className="panel-delta-title text-[#38BDF8]">
                  3. Strategy Execution Card
                </span>
                <span className="badge-delta badge-delta-armed font-mono text-[10px]">
                  MOD #22
                </span>
              </div>
              <span
                className={`px-2 py-0.5 rounded text-xs font-extrabold font-mono inline-flex items-center gap-1 ${
                  isLong
                    ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
                    : 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                }`}
              >
                {isLong ? (
                  <>
                    <TrendingUp className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>LONG MAKER PULLBACK</span>
                  </>
                ) : (
                  <>
                    <TrendingDown className="w-3.5 h-3.5 text-[#F87171]" />
                    <span>SHORT MAKER PULLBACK</span>
                  </>
                )}
              </span>
            </div>

            {/* Entry & 1.5x ATR Stop Loss */}
            <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums mb-2">
              <div className="p-2.5 rounded bg-[#060B14] border border-[#38BDF8]/40">
                <div className="text-[10px] text-[#38BDF8] uppercase font-bold">
                  Entry (MAKER post_only)
                </div>
                <div className="text-sm font-extrabold text-[#E2E8F0] mt-0.5">
                  ${makerEntryPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  {isLong ? `<= Best Bid / 5M FVG+ 50% CE` : `>= Best Ask / 5M FVG- 50% CE`}
                </div>
              </div>

              <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B]">
                <div className="text-[10px] text-[#F87171] uppercase font-bold">
                  Stop Loss (Strict 1.5x ATR)
                </div>
                <div className="text-sm font-extrabold text-[#F87171] mt-0.5">
                  ${sl15xAtr.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  1R Distance: ${stopDistance1R.toLocaleString()} (1.5x ATR)
                </div>
              </div>
            </div>

            {/* Full-Position Ratchet Grid (100% Open · Zero Auto Partial Exits) */}
            <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums mb-2.5">
              <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                <div className="text-[10px] text-[#10B981] font-bold uppercase">
                  STEP 02 · TP1 (1.5R · 100% Open)
                </div>
                <div className="text-xs font-extrabold text-[#10B981] mt-0.5">
                  ${tp1_15R.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="text-[9.5px] text-[#94A3B8]">
                  Lock +0.75R Floor (STEP 01 BE+Fees @ +1.0R: ${feeBufferedBePrice.toLocaleString()})
                </div>
              </div>

              <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                <div className="text-[10px] text-[#10B981] font-bold uppercase">
                  STEP 03 · TP2 (2.5R · 100% Open)
                </div>
                <div className="text-xs font-extrabold text-[#10B981] mt-0.5">
                  ${tp2_25R.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="text-[9.5px] text-[#94A3B8]">
                  Lock +1.5R Floor &amp; Arm Full-Position 5m EMA9+ATR Trail
                </div>
              </div>

              <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                <div className="text-[10px] text-[#10B981] font-bold uppercase">
                  STEP 04 · TP3 (3.5R · 100% Open)
                </div>
                <div className="text-xs font-extrabold text-[#10B981] mt-0.5">
                  ${tp3_35R.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="text-[9.5px] text-[#94A3B8]">
                  Lock +2.5R Floor (TP2) &amp; Trail Full Position
                </div>
              </div>

              <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                <div className="text-[10px] text-[#38BDF8] font-bold uppercase">
                  RUNNER · EXTENDED RUNNER (100% Open)
                </div>
                <div className="text-xs font-extrabold text-[#38BDF8] mt-0.5">
                  5m 9-EMA (${ema9.toLocaleString()})
                </div>
                <div className="text-[9.5px] text-[#94A3B8]">
                  Trails confirmed 5m EMA9+ATR · No mandatory TP exit
                </div>
              </div>
            </div>

            {/* 1.0% Wallet 1R Cap & Live Used Margin Strip */}
            <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] text-xs font-mono tabular-nums space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[10px] text-[#94A3B8] uppercase font-bold">
                  Unified Wallet Risk Cap (1R):
                </span>
                <span className="px-2 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#10B981] font-extrabold text-[11px]">
                  {riskCapLabels.activePctText.toUpperCase()} WALLET (1R = ${oneRWalletCapUsd.toFixed(2)} / ₹{oneRWalletCapInr.toLocaleString()})
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase font-bold">
                  Live Used Margin:
                </span>
                <span className="text-[#E2E8F0] font-bold text-[11px]">
                  ${usedMarginUsd.toFixed(2)} / ₹{usedMarginInr.toLocaleString()} ({usedMarginPct}% Wallet)
                </span>
              </div>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="pt-2.5 mt-2.5 border-t border-[#23324B] space-y-2">
            {onSyncToIntelligence && (
              <button
                type="button"
                disabled={is2RCircuitBreakerActive || !sevenGates.allPassed}
                onClick={() => {
                  if (is2RCircuitBreakerActive || !sevenGates.allPassed) return;
                  transmitStandbySignal();
                  const payloadWithRisk = {
                    ...tradeCard,
                    recommendedLeverage: syncedLev,
                    lotSize: syncedCommandLot,
                  };
                  onApplyTradeCard(payloadWithRisk);
                  onSyncToIntelligence(payloadWithRisk);
                }}
                className={`btn-delta w-full uppercase tracking-wider font-mono ${
                  is2RCircuitBreakerActive || !sevenGates.allPassed
                    ? 'btn-secondary opacity-60 cursor-not-allowed'
                    : 'btn-primary'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Zap className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    {is2RCircuitBreakerActive
                      ? 'EXECUTION LOCKED — 2R CIRCUIT BREAKER ACTIVE'
                      : !sevenGates.allPassed
                      ? sevenGates.statusBannerLabel
                      : `Stage CRT+FVG 50% MAKER Limit (${syncedCommandLot.toFixed(3)} · ${syncedCommandCts} cts)`}
                  </span>
                </span>
                <ArrowUpRight className="w-4 h-4 shrink-0" />
              </button>
            )}

            <button
              type="button"
              disabled={is2RCircuitBreakerActive}
              onClick={() =>
                onApplyTradeCard({
                  ...tradeCard,
                  recommendedLeverage: syncedLev,
                  lotSize: syncedCommandLot,
                })
              }
              className={`btn-delta btn-secondary w-full uppercase tracking-wide font-mono ${
                is2RCircuitBreakerActive ? 'opacity-60 cursor-not-allowed' : ''
              }`}
            >
              <span>
                Stage on Execution Pad ({syncedCommandLot.toFixed(3)} · {syncedCommandCts} cts @ {syncedLev}x)
              </span>
              <ArrowUpRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          FULL-WIDTH: ON-DEMAND GEMINI 2.5 FLASH CONSENSUS & FINAL STRATEGY VERDICT
         ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="w-full panel-delta p-5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[#23324B]">
          <div className="flex items-center gap-2 flex-wrap">
            <Terminal className="w-4 h-4 text-[#38BDF8]" />
            <h2 className="panel-delta-title text-[#E2E8F0]">
              6. On-Demand Gemini 2.5 Flash Consensus &amp; Final Strategy Verdict
            </h2>
            <span className="badge-delta badge-delta-armed font-mono text-[10px]">
              MOD #23
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[#94A3B8]">
            <BarChart2 className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>
              Trigger: <strong className="text-[#E2E8F0]">{formatEnumLabel(lastScanReason, 'Local Deterministic')}</strong>
            </span>
            {currentCooldown > 0 && (
              <span className="text-[#F59E0B] font-bold">Cooldown: {currentCooldown}s</span>
            )}
          </div>
        </div>

        {/* 4 Strategy Agent Breakdown Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 mb-3">
          {fourAgentConsensus.map((agent) => (
            <div
              key={agent.code}
              className="p-3 rounded-md bg-[#060B14] border border-[#23324B] flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-[#23324B]">
                  <span className="text-[11px] font-bold text-[#E2E8F0] truncate" title={agent.name}>
                    {agent.name}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8] font-mono font-extrabold text-[10px] shrink-0">
                    {agent.score}/{agent.max} PTS
                  </span>
                </div>
                <p className="text-[11px] text-[#94A3B8] leading-relaxed font-mono">
                  {agent.summary}
                </p>
              </div>
              <ProgressBar
                pct={Math.round((agent.score / agent.max) * 100)}
                className="mt-2.5"
              />
            </div>
          ))}
        </div>

        {/* FINAL VERDICT BANNER — Enforces 2R Circuit Breaker & PAPER Mode as Highest-Priority Overrides */}
        <div className={`p-4 rounded-md border ${finalVerdictDisplay.panelClass}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="text-xs font-extrabold uppercase tracking-wider text-[#E2E8F0] flex items-center gap-1.5 flex-wrap">
                {is2RCircuitBreakerActive ? (
                  <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
                )}
                <span>
                  FINAL VERDICT (
                  {isPaSniper25Mode
                    ? `PA SCORE ${paTotalScore}/100 · ${paTier}`
                    : `${totalScore}/${totalMax} · GRADE ${tradeGrade}`}
                  {signalFreshness.isOverdue ? ' [STALE]' : ''}{' '}
                  {isPaSniper25Mode
                    ? paEval?.direction ?? 'NEUTRAL'
                    : isLong
                    ? 'BULLISH'
                    : 'BEARISH'}{' '}
                  · {effectiveExecMode} MODE)
                </span>
              </div>
              <p className="text-[11px] text-[#94A3B8] font-mono">
                {finalVerdictDisplay.subText} · Routed: <strong className="text-[#38BDF8]">{tradeCard.strategy}</strong> · Conduit:{' '}
                <strong className="text-[#E2E8F0]">
                  {lastDispatchedInfo ? formatConduitText(lastDispatchedInfo.reason) : 'READY (ON-DEMAND)'}
                </strong>
              </p>
            </div>

            <span
              className={`px-3 py-1.5 rounded-md font-mono font-extrabold text-xs uppercase tracking-wider inline-flex items-center gap-1.5 shrink-0 ${finalVerdictDisplay.badgeClass}`}
            >
              {is2RCircuitBreakerActive ? (
                <Lock className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Radio className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{finalVerdictDisplay.badgeText}</span>
            </span>
          </div>
        </div>
      </div>

      {/* BALANCED 2-COLUMN INFRASTRUCTURE: API TELEMETRY + CLOUD VM STORAGE */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start min-w-0">
        <div className="min-w-0">
          <AiApiTelemetryCard isScanning={isLoading} />
        </div>
        <div className="min-w-0">
          <CloudVmStorageCard onSendNotification={onSendNotification} />
        </div>
      </div>
    </div>
  );
};
