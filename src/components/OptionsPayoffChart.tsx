import React, { useState, useMemo } from 'react';
import { OptionLeg, OptionStrategyName, OptionsPayoffMetrics } from '../types';
import { formatInrFirstPnl } from '../utils/marketUtils';
import { calculateBlackScholesPrice } from '../utils/optionsPayoff';
import { computeOptionsPayoffMetrics, resolveVerifiedOptionContractValue } from '../utils/optionsStrategyPayoffEngine';
import { computeStrategyGreeksReport } from '../utils/optionsGreeksEngine';
import {
  TrendingUp,
  Target,
  Maximize2,
  Eye,
  Info,
  RotateCcw,
} from 'lucide-react';

interface OptionsPayoffChartProps {
  strategyName: OptionStrategyName;
  legs: OptionLeg[];
  currentSpot: number;
  entrySpot?: number;
  unrealisedPnl?: number;
  currentProfitPercent?: number;
  currencyPrefix?: string;
  usdInrRate?: number;
  isPositionActive?: boolean;
  configuredTargetUsd?: number | null;
  targetBasisLabel?: string;
  payoffMetrics?: OptionsPayoffMetrics | null;
  compact?: boolean;
  tradingMode?: 'PAPER' | 'LIVE';
}

interface PayoffPoint {
  spot: number;
  expiryPnl: number;
  t0Pnl: number;
}

export const OptionsPayoffChart: React.FC<OptionsPayoffChartProps> = React.memo(({
  strategyName,
  legs,
  currentSpot,
  entrySpot = currentSpot,
  unrealisedPnl = 0,
  currentProfitPercent = 0,
  currencyPrefix = '$',
  usdInrRate = 85.0,
  isPositionActive = false,
  configuredTargetUsd = null,
  targetBasisLabel,
  payoffMetrics: sharedPayoffMetrics = null,
  compact = false,
  tradingMode = 'LIVE',
}) => {
  const isPaperMode = tradingMode === 'PAPER';
  const [hoveredPoint, setHoveredPoint] = useState<PayoffPoint | null>(null);
  const [mousePos, setMousePos] = useState<{ x: number; y: number } | null>(null);
  const [showT0Curve, setShowT0Curve] = useState<boolean>(true);
  const [showStrikes, setShowStrikes] = useState<boolean>(true);
  const [zoomLevel, setZoomLevel] = useState<'NORMAL' | 'WIDE'>('NORMAL');
  const [spotShockPct, setSpotShockPct] = useState<number>(0);
  const [ivShiftPct, setIvShiftPct] = useState<number>(0);
  const [timeDecayPct, setTimeDecayPct] = useState<number>(0);

  const payoffMetrics = useMemo(() => {
    if (sharedPayoffMetrics) return sharedPayoffMetrics;
    return computeOptionsPayoffMetrics({
      legs: (legs || []).map((l) => ({
        id: l.id,
        symbol: l.symbol,
        type: l.type,
        action: l.action,
        strike: l.strike,
        contracts: l.contracts,
        contractValue:
          resolveVerifiedOptionContractValue({ symbol: l.symbol, contractValue: l.contractValue }) ??
          (/ETH/i.test(String(l.symbol || '')) ? 0.01 : 0.001),
        entryPremium: Number(l.entryPremium ?? l.premiumEntry ?? l.markPremium ?? l.premiumCurrent ?? 0),
        markPremium: Number(l.markPremium ?? l.premiumCurrent ?? l.entryPremium ?? l.premiumEntry ?? 0),
        bestBid: l.bestBid,
        bestAsk: l.bestAsk,
        feePaidUsd: l.feesUsd,
        pnlSource: l.pnlSource,
      })),
      currentSpot,
      targetPct: 50,
    });
  }, [sharedPayoffMetrics, legs, currentSpot]);

  const greeksReport = useMemo(() => {
    return computeStrategyGreeksReport(
      (legs || []).map((l) => ({
        id: l.id,
        symbol: l.symbol,
        type: l.type,
        action: l.action,
        strike: l.strike,
        contracts: l.contracts,
        contractValue:
          resolveVerifiedOptionContractValue({ symbol: l.symbol, contractValue: l.contractValue }) ??
          (/ETH/i.test(String(l.symbol || '')) ? 0.01 : 0.001),
        entryPremium: Number(l.entryPremium ?? l.premiumEntry ?? l.markPremium ?? l.premiumCurrent ?? 0),
        markPremium: Number(l.markPremium ?? l.premiumCurrent ?? l.entryPremium ?? l.premiumEntry ?? 0),
        dte: l.dte,
        iv: l.iv,
        delta: l.delta,
        gamma: l.gamma,
        theta: l.theta,
        vega: l.vega,
        greeksSource: l.greeksSource,
      })),
      currentSpot
    );
  }, [legs, currentSpot]);

  // Compute strikes, range, and payoff curves
  const {
    points,
    minSpot,
    maxSpot,
    minPnl,
    maxPnl,
    maxProfitUsd,
    maxLossUsd,
    breakevens,
    strikes,
    isNetCredit,
    netPremium,
    currentSpotExpiryPnl,
    currentSpotT0Pnl,
    simulatedSpot,
    simulatedSpotExpiryPnl,
    simulatedSpotT0Pnl,
  } = useMemo(() => {
    if (!legs || legs.length === 0) {
      return {
        points: [],
        minSpot: currentSpot * 0.85,
        maxSpot: currentSpot * 1.15,
        minPnl: -500,
        maxPnl: 500,
        maxProfitUsd: 0,
        maxLossUsd: 0,
        breakevens: [],
        strikes: [],
        isNetCredit: false,
        netPremium: 0,
        currentSpotExpiryPnl: 0,
        currentSpotT0Pnl: 0,
        simulatedSpot: currentSpot,
        simulatedSpotExpiryPnl: 0,
        simulatedSpotT0Pnl: 0,
      };
    }

    const legStrikes = legs.map((l) => l.strike);
    const minStrike = Math.min(...legStrikes);
    const maxStrike = Math.max(...legStrikes);

    const rangePct = zoomLevel === 'WIDE' ? 0.18 : 0.12;
    const centerSpot = entrySpot || currentSpot;
    const lowerBound = Math.min(minStrike * 0.95, centerSpot * (1 - rangePct));
    const upperBound = Math.max(maxStrike * 1.05, centerSpot * (1 + rangePct));

    const totalSteps = 160;
    const stepSize = (upperBound - lowerBound) / totalSteps;

    // Calculate net premium collected or paid using exact contract multiplier
    let netPrem = 0;
    legs.forEach((leg) => {
      const mult =
        resolveVerifiedOptionContractValue({ symbol: leg.symbol, contractValue: leg.contractValue }) ??
        (/ETH/i.test(String(leg.symbol || '')) ? 0.01 : 0.001);
      const entryPrem = Number(leg.entryPremium ?? leg.premiumEntry ?? 0);
      const legNet = entryPrem * leg.contracts * mult;
      if (leg.action === 'SELL') {
        netPrem += legNet;
      } else {
        netPrem -= legNet;
      }
    });

    // Helper: compute at-expiry payoff for any price S (scaled by verified contractValue)
    const calcExpiryPnl = (s: number): number => {
      let total = 0;

      // Special cases for Covered Call / Covered Put
      if (strategyName === 'Covered Call' && legs[0]) {
        const mult =
          resolveVerifiedOptionContractValue({ symbol: legs[0].symbol, contractValue: legs[0].contractValue }) ??
          (/ETH/i.test(String(legs[0].symbol || '')) ? 0.01 : 0.001);
        total += (s - centerSpot) * (legs[0].contracts || 1) * mult;
      } else if (strategyName === 'Covered Put' && legs[0]) {
        const mult =
          resolveVerifiedOptionContractValue({ symbol: legs[0].symbol, contractValue: legs[0].contractValue }) ??
          (/ETH/i.test(String(legs[0].symbol || '')) ? 0.01 : 0.001);
        total += (centerSpot - s) * (legs[0].contracts || 1) * mult;
      }

      legs.forEach((leg) => {
        const mult =
          resolveVerifiedOptionContractValue({ symbol: leg.symbol, contractValue: leg.contractValue }) ??
          (/ETH/i.test(String(leg.symbol || '')) ? 0.01 : 0.001);
        const entryPrem = Number(leg.entryPremium ?? leg.premiumEntry ?? 0);
        const intrinsic =
          leg.type === 'CALL'
            ? Math.max(0, s - leg.strike)
            : Math.max(0, leg.strike - s);

        if (leg.action === 'BUY') {
          total += (intrinsic - entryPrem) * leg.contracts * mult;
        } else {
          total += (entryPrem - intrinsic) * leg.contracts * mult;
        }
      });

      return +total.toFixed(2);
    };

    // Helper: compute simulated Black-Scholes T+0 curve with IV & Time Decay simulator sliders
    const calcT0Pnl = (s: number): number => {
      let total = 0;

      if (strategyName === 'Covered Call' && legs[0]) {
        const mult =
          resolveVerifiedOptionContractValue({ symbol: legs[0].symbol, contractValue: legs[0].contractValue }) ??
          (/ETH/i.test(String(legs[0].symbol || '')) ? 0.01 : 0.001);
        total += (s - centerSpot) * (legs[0].contracts || 1) * mult;
      } else if (strategyName === 'Covered Put' && legs[0]) {
        const mult =
          resolveVerifiedOptionContractValue({ symbol: legs[0].symbol, contractValue: legs[0].contractValue }) ??
          (/ETH/i.test(String(legs[0].symbol || '')) ? 0.01 : 0.001);
        total += (centerSpot - s) * (legs[0].contracts || 1) * mult;
      }

      legs.forEach((leg) => {
        const mult =
          resolveVerifiedOptionContractValue({ symbol: leg.symbol, contractValue: leg.contractValue }) ??
          (/ETH/i.test(String(leg.symbol || '')) ? 0.01 : 0.001);
        const entryPrem = Number(leg.entryPremium ?? leg.premiumEntry ?? 0);
        const baseDte = Number.isFinite(leg.dte) && leg.dte > 0 ? leg.dte : 1.0;
        const remainingDte = Math.max(0.01, baseDte * (1 - timeDecayPct / 100));
        const rawIv = Number(leg.iv);
        const baseIvDec =
          Number.isFinite(rawIv) && rawIv > 0
            ? rawIv > 2
              ? rawIv / 100
              : rawIv
            : 0.55;
        const adjustedIv = Math.max(0.05, Math.min(3.5, baseIvDec + ivShiftPct / 100));
        const theoPrice = calculateBlackScholesPrice({
          type: leg.type,
          spot: s,
          strike: leg.strike,
          timeToExpiryYears: remainingDte / 365,
          iv: adjustedIv,
          riskFreeRate: 0.05,
        });

        if (leg.action === 'BUY') {
          total += (theoPrice - entryPrem) * leg.contracts * mult;
        } else {
          total += (entryPrem - theoPrice) * leg.contracts * mult;
        }
      });

      return +total.toFixed(2);
    };

    const calculatedPoints: PayoffPoint[] = [];
    const bPoints: number[] = [];
    let prevPoint: PayoffPoint | null = null;

    let maxP = -Infinity;
    let minP = Infinity;

    for (let i = 0; i <= totalSteps; i++) {
      const s = lowerBound + i * stepSize;
      const expPnl = calcExpiryPnl(s);
      const t0 = calcT0Pnl(s);

      maxP = Math.max(maxP, expPnl, t0);
      minP = Math.min(minP, expPnl, t0);

      const pt = { spot: +s.toFixed(2), expiryPnl: expPnl, t0Pnl: t0 };
      calculatedPoints.push(pt);

      // Detect Breakeven crossing where sign flips
      if (prevPoint) {
        if (
          (prevPoint.expiryPnl < 0 && expPnl >= 0) ||
          (prevPoint.expiryPnl > 0 && expPnl <= 0)
        ) {
          const fraction =
            Math.abs(prevPoint.expiryPnl) / (Math.abs(prevPoint.expiryPnl) + Math.abs(expPnl));
          const beSpot = prevPoint.spot + fraction * (pt.spot - prevPoint.spot);
          bPoints.push(+beSpot.toFixed(2));
        }
      }
      prevPoint = pt;
    }

    const curExpPnl = calcExpiryPnl(currentSpot);
    const curT0 = calcT0Pnl(currentSpot);
    const simSpot = +(currentSpot * (1 + spotShockPct / 100)).toFixed(2);
    const simExpPnl = calcExpiryPnl(simSpot);
    const simT0Pnl = calcT0Pnl(simSpot);

    const effectiveMaxP =
      configuredTargetUsd !== null && Number.isFinite(configuredTargetUsd) && configuredTargetUsd > 0
        ? Math.max(maxP, configuredTargetUsd)
        : maxP;
    const pnlPadding = Math.max((effectiveMaxP - minP) * 0.15, 5);
    const chartMaxPnl = effectiveMaxP > 0 ? effectiveMaxP + pnlPadding : pnlPadding;
    const chartMinPnl = minP < 0 ? minP - pnlPadding : -pnlPadding;

    return {
      points: calculatedPoints,
      minSpot: lowerBound,
      maxSpot: upperBound,
      minPnl: chartMinPnl,
      maxPnl: chartMaxPnl,
      maxProfitUsd:
        payoffMetrics.maxPossibleNetProfitUsd !== null
          ? payoffMetrics.maxPossibleNetProfitUsd
          : +Math.max(0, maxP).toFixed(2),
      maxLossUsd:
        payoffMetrics.maxDefinedLossUsd !== null
          ? payoffMetrics.maxDefinedLossUsd
          : +Math.abs(Math.min(0, minP)).toFixed(2),
      breakevens:
        payoffMetrics.maxProfitStatus !== 'INVALID_SPECS'
          ? payoffMetrics.breakevens
          : bPoints,
      strikes: legs,
      isNetCredit:
        payoffMetrics.maxProfitStatus !== 'INVALID_SPECS'
          ? payoffMetrics.isNetCredit
          : netPrem > 0,
      netPremium:
        payoffMetrics.maxProfitStatus !== 'INVALID_SPECS'
          ? +payoffMetrics.netDebitOrCreditUsd.toFixed(2)
          : +netPrem.toFixed(2),
      currentSpotExpiryPnl: curExpPnl,
      currentSpotT0Pnl: curT0,
      simulatedSpot: simSpot,
      simulatedSpotExpiryPnl: simExpPnl,
      simulatedSpotT0Pnl: simT0Pnl,
    };
  }, [
    legs,
    currentSpot,
    entrySpot,
    strategyName,
    zoomLevel,
    ivShiftPct,
    timeDecayPct,
    spotShockPct,
    configuredTargetUsd,
    payoffMetrics.maxPossibleNetProfitUsd,
    payoffMetrics.maxDefinedLossUsd,
    payoffMetrics.maxProfitStatus,
    payoffMetrics.breakevens,
    payoffMetrics.isNetCredit,
    payoffMetrics.netDebitOrCreditUsd,
  ]);

  // SVG Dimension Constants
  const width = compact ? 520 : 800;
  const height = compact ? 275 : 340;
  const padding = compact
    ? { top: 28, right: 20, bottom: 38, left: 48 }
    : { top: 30, right: 40, bottom: 45, left: 65 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  // Scale Functions
  const scaleX = (s: number) => {
    return padding.left + ((s - minSpot) / (maxSpot - minSpot)) * plotWidth;
  };

  const scaleY = (pnl: number) => {
    return padding.top + ((maxPnl - pnl) / (maxPnl - minPnl)) * plotHeight;
  };

  const zeroY = scaleY(0);
  const currentSpotX = scaleX(currentSpot);

  // Path Generator for Expiry Payoff
  const expiryPath = useMemo(() => {
    if (points.length === 0) return '';
    return points.reduce((acc, pt, idx) => {
      const x = scaleX(pt.spot);
      const y = scaleY(pt.expiryPnl);
      return idx === 0 ? `M ${x} ${y}` : `${acc} L ${x} ${y}`;
    }, '');
  }, [points, minSpot, maxSpot, minPnl, maxPnl]);

  // Path Generator for T+0 Curve
  const t0Path = useMemo(() => {
    if (points.length === 0 || !showT0Curve) return '';
    return points.reduce((acc, pt, idx) => {
      const x = scaleX(pt.spot);
      const y = scaleY(pt.t0Pnl);
      return idx === 0 ? `M ${x} ${y}` : `${acc} L ${x} ${y}`;
    }, '');
  }, [points, minSpot, maxSpot, minPnl, maxPnl, showT0Curve]);

  // Profit Area Fill (Green above zero)
  const profitAreaPath = useMemo(() => {
    if (points.length === 0) return '';
    const startX = scaleX(points[0].spot);
    const endX = scaleX(points[points.length - 1].spot);

    let d = `M ${startX} ${zeroY}`;
    points.forEach((pt) => {
      const x = scaleX(pt.spot);
      const y = pt.expiryPnl >= 0 ? scaleY(pt.expiryPnl) : zeroY;
      d += ` L ${x} ${y}`;
    });
    d += ` L ${endX} ${zeroY} Z`;
    return d;
  }, [points, minSpot, maxSpot, minPnl, maxPnl, zeroY]);

  // Loss Area Fill (Red below zero)
  const lossAreaPath = useMemo(() => {
    if (points.length === 0) return '';
    const startX = scaleX(points[0].spot);
    const endX = scaleX(points[points.length - 1].spot);

    let d = `M ${startX} ${zeroY}`;
    points.forEach((pt) => {
      const x = scaleX(pt.spot);
      const y = pt.expiryPnl <= 0 ? scaleY(pt.expiryPnl) : zeroY;
      d += ` L ${x} ${y}`;
    });
    d += ` L ${endX} ${zeroY} Z`;
    return d;
  }, [points, minSpot, maxSpot, minPnl, maxPnl, zeroY]);

  // Mouse hover handler
  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / rect.width) * width;
    const svgY = ((e.clientY - rect.top) / rect.height) * height;

    if (svgX >= padding.left && svgX <= width - padding.right) {
      const spotFraction = (svgX - padding.left) / plotWidth;
      const hoveredSpot = minSpot + spotFraction * (maxSpot - minSpot);

      // Find closest point
      let closest = points[0];
      let minDiff = Infinity;
      for (const p of points) {
        const diff = Math.abs(p.spot - hoveredSpot);
        if (diff < minDiff) {
          minDiff = diff;
          closest = p;
        }
      }

      setHoveredPoint(closest);
      setMousePos({ x: svgX, y: svgY });
    }
  };

  const handleMouseLeave = () => {
    setHoveredPoint(null);
    setMousePos(null);
  };

  // Y-axis ticks
  const yTicks = useMemo(() => {
    const ticks: number[] = [0];
    const step = (maxPnl - minPnl) / 5;
    for (let val = step; val < maxPnl; val += step) {
      ticks.push(+val.toFixed(0));
    }
    for (let val = -step; val > minPnl; val -= step) {
      ticks.push(+val.toFixed(0));
    }
    return ticks.sort((a, b) => b - a);
  }, [minPnl, maxPnl]);

  // X-axis ticks (Spot prices)
  const xTicks = useMemo(() => {
    const ticks: number[] = [];
    const count = 5;
    const step = (maxSpot - minSpot) / (count + 1);
    for (let i = 1; i <= count; i++) {
      ticks.push(+(minSpot + i * step).toFixed(0));
    }
    return ticks;
  }, [minSpot, maxSpot]);

  const activeHover = hoveredPoint || {
    spot: currentSpot,
    expiryPnl: currentSpotExpiryPnl,
    t0Pnl: currentSpotT0Pnl,
  };

  return (
    <div
      className={`w-full min-w-0 max-w-full overflow-hidden panel-delta font-sans ${
        compact ? 'p-2.5 space-y-2.5' : 'panel-delta-body space-y-4'
      }`}
    >
      {/* Payoff Chart Header Bar */}
      <div
        className={`flex flex-wrap items-center justify-between border-b border-[#23324B] ${
          compact ? 'gap-2 pb-2.5' : 'gap-3 pb-3.5'
        }`}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <h3
              className={`font-semibold tracking-tight text-[#F8FAFC] font-display ${
                compact ? 'text-[12px] leading-tight' : 'text-[15px]'
              }`}
            >
              {compact ? `${strategyName} · Payoff Curve` : `${strategyName} · Expiration Payoff Curve`}
            </h3>
            <span className={`badge-delta badge-delta-armed font-mono ${compact ? 'text-[9.5px]' : 'text-[11px]'}`}>
              {!payoffMetrics.isMaxLossBounded ? 'Undefined Loss' : isNetCredit ? 'Credit Spread' : 'Defined Risk'}
            </span>
            {!compact && (
              <span className="px-2 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[10px] font-mono text-[#F59E0B]">
                [ESTIMATED / SIMULATOR]
              </span>
            )}
          </div>
          {!compact && (
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Contract-scaled Black-Scholes T+0 payoff simulator vs expiration curve (verified multipliers).
            </p>
          )}
        </div>

        {/* Chart View Controls */}
        <div className={`segmented-track text-xs ${compact ? 'flex-wrap gap-1' : ''}`}>
          <button
            type="button"
            onClick={() => setShowT0Curve(!showT0Curve)}
            className={`${
              showT0Curve
                ? 'segmented-tab-active inline-flex items-center gap-1'
                : 'segmented-tab inline-flex items-center gap-1'
            } ${compact ? 'px-2 py-1 text-[10px]' : ''}`}
          >
            <Eye className="h-3 w-3 shrink-0" />
            <span>{compact ? 'T+0' : 'T+0 Curve'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowStrikes(!showStrikes)}
            className={`${
              showStrikes
                ? 'segmented-tab-active inline-flex items-center gap-1'
                : 'segmented-tab inline-flex items-center gap-1'
            } ${compact ? 'px-2 py-1 text-[10px]' : ''}`}
          >
            <Target className="h-3 w-3 shrink-0" />
            <span>Strikes</span>
          </button>

          <button
            type="button"
            onClick={() => setZoomLevel(zoomLevel === 'NORMAL' ? 'WIDE' : 'NORMAL')}
            className={`${
              zoomLevel === 'WIDE'
                ? 'segmented-tab-active inline-flex items-center gap-1'
                : 'segmented-tab inline-flex items-center gap-1'
            } ${compact ? 'px-2 py-1 text-[10px]' : ''}`}
          >
            <Maximize2 className="h-3 w-3 shrink-0" />
            <span>{compact ? (zoomLevel === 'NORMAL' ? 'Wide' : 'Fit') : zoomLevel === 'NORMAL' ? 'Zoom Out' : 'Zoom In'}</span>
          </button>
        </div>
      </div>

      {/* Payoff Key Metrics Chips — Staged EST. PREVIEW before fill, CONFIRMED once active */}
      {(() => {
        const hasLegs = Array.isArray(legs) && legs.length > 0;
        const metricStateLabel = isPositionActive ? 'CONFIRMED' : 'EST. PREVIEW';
        const metricStateClass = isPositionActive ? 'text-[#10B981]' : 'text-[#F59E0B]';
        return (
      <div
        className={`grid text-xs font-mono-numbers min-w-0 ${
          compact ? 'grid-cols-2 gap-1.5' : 'grid-cols-1 md:grid-cols-4 lg:grid-cols-6 gap-2.5'
        }`}
      >
        <div className="rounded-md bg-[#141E30] border border-[#23324B] p-2 shadow-none">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] text-[#94A3B8] uppercase">Max Profit (₹ / $)</span>
            {hasLegs && (
              <span className={`text-[9px] font-bold uppercase ${metricStateClass}`}>
                {metricStateLabel}
              </span>
            )}
          </div>
          {hasLegs ? (
            <>
              <span className="font-extrabold text-[#10B981] text-xs mt-0.5 block">
                {!payoffMetrics.isMaxProfitBounded || payoffMetrics.maxPossibleNetProfitUsd === null
                  ? 'Unbounded'
                  : formatInrFirstPnl(maxProfitUsd, usdInrRate, { showPlusSign: true }).inrText}
              </span>
              {payoffMetrics.isMaxProfitBounded && payoffMetrics.maxPossibleNetProfitUsd !== null && (
                <span className="text-[10px] text-[#94A3B8] block">
                  ({formatInrFirstPnl(maxProfitUsd, usdInrRate, { showPlusSign: true }).usdText})
                </span>
              )}
            </>
          ) : (
            <>
              <span className="font-extrabold text-[#64748B] text-xs mt-0.5 block">---</span>
              <span className="text-[10px] text-[#64748B] block">No Legs Staged</span>
            </>
          )}
        </div>

        <div className="rounded-md bg-[#141E30] border border-[#23324B] p-2 shadow-none">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] text-[#94A3B8] uppercase">Max Loss / Risk (₹ / $)</span>
            {hasLegs && (
              <span className={`text-[9px] font-bold uppercase ${metricStateClass}`}>
                {metricStateLabel}
              </span>
            )}
          </div>
          {hasLegs ? (
            <>
              <span className="font-extrabold text-[#F87171] text-xs mt-0.5 block">
                {!payoffMetrics.isMaxLossBounded || payoffMetrics.maxDefinedLossUsd === null
                  ? 'Unbounded'
                  : formatInrFirstPnl(-Math.abs(maxLossUsd), usdInrRate, { showPlusSign: true }).inrText}
              </span>
              {payoffMetrics.isMaxLossBounded && payoffMetrics.maxDefinedLossUsd !== null && (
                <span className="text-[10px] text-[#94A3B8] block">
                  ({formatInrFirstPnl(-Math.abs(maxLossUsd), usdInrRate, { showPlusSign: true }).usdText})
                </span>
              )}
            </>
          ) : (
            <>
              <span className="font-extrabold text-[#64748B] text-xs mt-0.5 block">---</span>
              <span className="text-[10px] text-[#64748B] block">No Legs Staged</span>
            </>
          )}
        </div>

        <div className="rounded-md bg-[#141E30] border border-[#23324B] p-2 shadow-none">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] text-[#94A3B8] uppercase">Net Premium</span>
            {hasLegs && (
              <span className={`text-[9px] font-bold uppercase ${metricStateClass}`}>
                {metricStateLabel}
              </span>
            )}
          </div>
          {hasLegs ? (
            <>
              <span className={`font-extrabold text-xs mt-0.5 block ${isNetCredit ? 'text-[#10B981]' : 'text-[#38BDF8]'}`}>
                {formatInrFirstPnl(netPremium, usdInrRate, { showPlusSign: true }).inrText}
              </span>
              <span className="text-[10px] text-[#94A3B8] block">
                ({formatInrFirstPnl(netPremium, usdInrRate, { showPlusSign: true }).usdText} · {isNetCredit ? 'Credit' : 'Debit'})
              </span>
            </>
          ) : (
            <>
              <span className="font-extrabold text-[#64748B] text-xs mt-0.5 block">---</span>
              <span className="text-[10px] text-[#64748B] block">No Legs Staged</span>
            </>
          )}
        </div>

        <div className="rounded-md bg-[#141E30] border border-[#23324B] p-2 shadow-none">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[10px] text-[#94A3B8] uppercase">Breakeven(s)</span>
            {hasLegs && (
              <span className={`text-[9px] font-bold uppercase ${metricStateClass}`}>
                {metricStateLabel}
              </span>
            )}
          </div>
          <div className="font-bold text-[#F59E0B] text-xs mt-0.5 truncate">
            {hasLegs
              ? breakevens.length > 0
                ? breakevens
                    .map((b) =>
                      `$${b.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}`
                    )
                    .join(' | ')
                : 'N/A (Defined Range)'
              : 'No Legs Staged'}
          </div>
        </div>

        <div className="rounded-md bg-[#141E30] border border-[#23324B] p-2 shadow-none">
          <span className="text-[10px] text-[#94A3B8] uppercase block">
            {isPaperMode ? 'PAPER SPOT PNL (₹ / $)' : 'LIVE SPOT PNL (₹ / $)'}
          </span>
          {isPositionActive ? (
            <>
              <span className={`font-extrabold text-xs mt-0.5 block ${unrealisedPnl > 0 ? 'text-[#10B981]' : unrealisedPnl < 0 ? 'text-[#F87171]' : 'text-[#E2E8F0]'}`}>
                {formatInrFirstPnl(unrealisedPnl, usdInrRate, { showPlusSign: true }).inrText}
              </span>
              <span className="text-[10px] text-[#94A3B8] block">
                ({formatInrFirstPnl(unrealisedPnl, usdInrRate, { showPlusSign: true }).usdText} · {currentProfitPercent}%)
              </span>
            </>
          ) : (
            <>
              <span className="font-extrabold text-[#64748B] text-xs mt-0.5 block">---</span>
              <span className="text-[10px] text-[#64748B] block">Awaiting Execution</span>
            </>
          )}
        </div>

        <div className="rounded-md bg-[#141E30] border border-[#23324B] p-2 shadow-none">
          <span className="text-[10px] text-[#94A3B8] uppercase block">Current Spot</span>
          <span className="font-extrabold text-[#38BDF8] text-sm mt-0.5 block">
            ${currentSpot.toLocaleString(undefined, { minimumFractionDigits: 2 })}
          </span>
        </div>
      </div>
        );
      })()}

      {/* SVG Payoff Visualization Canvas */}
      <div className="relative w-full overflow-hidden rounded-md border border-[#23324B] bg-[#060B14]">
        {/* Dynamic Hover Tooltip Overlay */}
        {hoveredPoint && mousePos && (
          <div 
            className="absolute z-20 pointer-events-none rounded-md border border-[#38BDF8]/50 bg-[#0E1626] p-2 text-[11px] font-mono-numbers shadow-none"
            style={{
              left: `${Math.min(Math.max((mousePos.x / width) * 100, 15), 78)}%`,
              top: '12px',
              transform: 'translateX(-50%)',
            }}
          >
            <div className="flex items-center justify-between gap-3 border-b border-[#23324B] pb-1 mb-1">
              <span className="text-[#94A3B8] font-semibold">Underlying Spot:</span>
              <span className="font-extrabold text-[#E2E8F0]">
                ${hoveredPoint.spot.toLocaleString(undefined, { minimumFractionDigits: 2 })}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 text-[10px]">
              <div>
                <span className="text-[#94A3B8] block">At Expiry PnL:</span>
                <span className={`font-bold text-xs block ${hoveredPoint.expiryPnl > 0 ? 'text-[#10B981]' : hoveredPoint.expiryPnl < 0 ? 'text-[#F87171]' : 'text-[#E2E8F0]'}`}>
                  {formatInrFirstPnl(hoveredPoint.expiryPnl, usdInrRate, { showPlusSign: true }).inrText}
                </span>
                <span className="text-[9.5px] text-[#94A3B8]">
                  ({formatInrFirstPnl(hoveredPoint.expiryPnl, usdInrRate, { showPlusSign: true }).usdText})
                </span>
              </div>
              {showT0Curve && (
                <div>
                  <span className="text-[#94A3B8] block">T+0 Est. PnL:</span>
                  <span className={`font-bold text-xs block ${hoveredPoint.t0Pnl > 0 ? 'text-[#10B981]' : hoveredPoint.t0Pnl < 0 ? 'text-[#F87171]' : 'text-[#E2E8F0]'}`}>
                    {formatInrFirstPnl(hoveredPoint.t0Pnl, usdInrRate, { showPlusSign: true }).inrText}
                  </span>
                  <span className="text-[9.5px] text-[#94A3B8]">
                    ({formatInrFirstPnl(hoveredPoint.t0Pnl, usdInrRate, { showPlusSign: true }).usdText})
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto select-none"
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
        >
          <defs>
            {/* Profit Zone Green Gradient */}
            <linearGradient id="profitGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.24" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0.03" />
            </linearGradient>

            {/* Loss Zone Bearish Gradient */}
            <linearGradient id="lossGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F87171" stopOpacity="0.03" />
              <stop offset="100%" stopColor="#F87171" stopOpacity="0.22" />
            </linearGradient>

            {/* Current Spot Vertical Beam Gradient */}
            <linearGradient id="spotBeam" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.7" />
              <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.1" />
            </linearGradient>
          </defs>

          {/* Grid lines (horizontal) */}
          {yTicks.map((tick) => {
            const y = scaleY(tick);
            return (
              <g key={`y-tick-${tick}`}>
                <line
                  x1={padding.left}
                  y1={y}
                  x2={width - padding.right}
                  y2={y}
                  stroke={tick === 0 ? '#64748B' : '#23324B'}
                  strokeWidth={tick === 0 ? 1.5 : 0.8}
                  strokeDasharray={tick === 0 ? undefined : '3 3'}
                />
                <text
                  x={padding.left - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                  fill={tick === 0 ? '#94A3B8' : tick > 0 ? '#10B981' : '#F87171'}
                >
                  {tick > 0 ? `+${tick}` : tick}
                </text>
              </g>
            );
          })}

          {/* Grid lines (vertical spot) */}
          {xTicks.map((tick, idx) => {
            const x = scaleX(tick);
            return (
              <g key={`x-tick-${tick}-${idx}`}>
                <line
                  x1={x}
                  y1={padding.top}
                  x2={x}
                  y2={height - padding.bottom}
                  stroke="#23324B"
                  strokeWidth={0.8}
                  strokeDasharray="2 2"
                />
                <text
                  x={x}
                  y={height - padding.bottom + 14}
                  textAnchor="middle"
                  fontSize="9.5"
                  fontFamily="JetBrains Mono, monospace"
                  fill="#64748B"
                >
                  {currencyPrefix}{tick.toLocaleString()}
                </text>
              </g>
            );
          })}

          {/* Shaded Profit & Loss Areas */}
          <path d={profitAreaPath} fill="url(#profitGrad)" />
          <path d={lossAreaPath} fill="url(#lossGrad)" />

          {/* Breakeven Vertical Markers */}
          {breakevens.map((be, idx) => {
            const beX = scaleX(be);
            if (beX < padding.left || beX > width - padding.right) return null;
            return (
              <g key={`be-${idx}`}>
                <line
                  x1={beX}
                  y1={padding.top}
                  x2={beX}
                  y2={height - padding.bottom}
                  stroke="#F59E0B"
                  strokeWidth={1.2}
                  strokeDasharray="4 3"
                />
                <rect
                  x={beX - 32}
                  y={height - padding.bottom + 18}
                  width={64}
                  height={15}
                  rx={3}
                  fill="#451A03"
                  stroke="#F59E0B"
                  strokeWidth={0.8}
                />
                <text
                  x={beX}
                  y={height - padding.bottom + 29}
                  textAnchor="middle"
                  fontSize="8.5"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="bold"
                  fill="#FDE68A"
                >
                  BE {idx + 1}: {currencyPrefix}{be.toLocaleString()}
                </text>
              </g>
            );
          })}

          {/* Option Strike Price Vertical Lines */}
          {showStrikes && strikes.map((leg) => {
            const sX = scaleX(leg.strike);
            if (sX < padding.left || sX > width - padding.right) return null;
            const isCall = leg.type === 'CALL';
            const isBuy = leg.action === 'BUY';

            return (
              <g key={`strike-${leg.id}`}>
                <line
                  x1={sX}
                  y1={padding.top + 10}
                  x2={sX}
                  y2={height - padding.bottom}
                  stroke={isCall ? '#38BDF8' : '#F59E0B'}
                  strokeWidth={0.9}
                  strokeDasharray="2 2"
                />
                {/* Strike Badge */}
                <rect
                  x={sX - 22}
                  y={padding.top - 18}
                  width={44}
                  height={14}
                  rx={2.5}
                  fill={isCall ? '#1B283E' : '#451A03'}
                  stroke={isCall ? '#38BDF8' : '#F59E0B'}
                  strokeWidth={0.7}
                />
                <text
                  x={sX}
                  y={padding.top - 8}
                  textAnchor="middle"
                  fontSize="8"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="bold"
                  fill={isCall ? '#38BDF8' : '#FDE68A'}
                >
                  {leg.strike >= 1000 ? `${(leg.strike / 1000).toFixed(0)}k` : leg.strike} {leg.type[0]} ({isBuy ? 'B' : 'S'})
                </text>
              </g>
            );
          })}

          {/* T+0 Curve (Soft Azure Dashed) */}
          {showT0Curve && t0Path && (
            <path
              d={t0Path}
              fill="none"
              stroke="#38BDF8"
              strokeWidth={2}
              strokeDasharray="4 4"
              opacity={0.85}
            />
          )}

          {/* Expiry Payoff Curve (Solid Emerald) */}
          {expiryPath && (
            <path
              d={expiryPath}
              fill="none"
              stroke="#10B981"
              strokeWidth={2.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Configured Net Profit Target Horizontal Line */}
          {configuredTargetUsd !== null &&
            Number.isFinite(configuredTargetUsd) &&
            configuredTargetUsd > 0 &&
            scaleY(configuredTargetUsd) >= padding.top &&
            scaleY(configuredTargetUsd) <= height - padding.bottom && (
              <g>
                <line
                  x1={padding.left}
                  y1={scaleY(configuredTargetUsd)}
                  x2={width - padding.right}
                  y2={scaleY(configuredTargetUsd)}
                  stroke="#10B981"
                  strokeWidth={1.3}
                  strokeDasharray="5 3"
                  opacity={0.9}
                />
                <text
                  x={width - padding.right - 4}
                  y={scaleY(configuredTargetUsd) - 4}
                  textAnchor="end"
                  fontSize="8.5"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight="bold"
                  fill="#10B981"
                >
                  TARGET +${configuredTargetUsd.toFixed(2)}
                </text>
              </g>
            )}

          {/* Simulated Spot Marker (when Spot Shock slider != 0) */}
          {spotShockPct !== 0 &&
            scaleX(simulatedSpot) >= padding.left &&
            scaleX(simulatedSpot) <= width - padding.right && (
              <g>
                <line
                  x1={scaleX(simulatedSpot)}
                  y1={padding.top}
                  x2={scaleX(simulatedSpot)}
                  y2={height - padding.bottom}
                  stroke="#F59E0B"
                  strokeWidth={1.5}
                  strokeDasharray="3 3"
                />
                <circle
                  cx={scaleX(simulatedSpot)}
                  cy={scaleY(simulatedSpotT0Pnl)}
                  r={4.5}
                  fill="#F59E0B"
                  stroke="#060B14"
                  strokeWidth={1.5}
                />
              </g>
            )}

          {/* Zero PnL Reference Line (Axis) */}
          <line
            x1={padding.left}
            y1={zeroY}
            x2={width - padding.right}
            y2={zeroY}
            stroke="#64748B"
            strokeWidth={1.2}
          />

          {/* Current Spot Price Vertical Marker */}
          {currentSpotX >= padding.left && currentSpotX <= width - padding.right && (
            <g>
              <line
                x1={currentSpotX}
                y1={padding.top - 10}
                x2={currentSpotX}
                y2={height - padding.bottom}
                stroke="#38BDF8"
                strokeWidth={2}
                strokeDasharray="4 2"
              />
              {/* Current Spot Circle on Expiry Line */}
              <circle
                cx={currentSpotX}
                cy={scaleY(currentSpotExpiryPnl)}
                r={5}
                fill="#38BDF8"
                stroke="#E2E8F0"
                strokeWidth={2}
              />
              {/* Top Banner Tag */}
              <rect
                x={currentSpotX - 45}
                y={padding.top - 24}
                width={90}
                height={16}
                rx={3}
                fill="#1B283E"
                stroke="#38BDF8"
                strokeWidth={1}
              />
              <text
                x={currentSpotX}
                y={padding.top - 13}
                textAnchor="middle"
                fontSize="8.5"
                fontFamily="JetBrains Mono, monospace"
                fontWeight="extrabold"
                fill="#38BDF8"
              >
                {isPaperMode ? 'PAPER' : 'LIVE'}: {currencyPrefix}{currentSpot.toLocaleString(undefined, { minimumFractionDigits: 1 })}
              </text>
            </g>
          )}

          {/* Hover Crosshair Vertical Line */}
          {hoveredPoint && (
            <g>
              <line
                x1={scaleX(hoveredPoint.spot)}
                y1={padding.top}
                x2={scaleX(hoveredPoint.spot)}
                y2={height - padding.bottom}
                stroke="#E2E8F0"
                strokeWidth={1}
                strokeDasharray="2 2"
                opacity={0.75}
              />
              <circle
                cx={scaleX(hoveredPoint.spot)}
                cy={scaleY(hoveredPoint.expiryPnl)}
                r={4}
                fill="#E2E8F0"
                stroke="#10B981"
                strokeWidth={2}
              />
            </g>
          )}
        </svg>
      </div>

      {/* Interactive T+0 Simulator Controls (Spot Shock · IV Shift · Time Decay) */}
      <div className={`rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] font-mono-numbers min-w-0 ${compact ? 'p-2 space-y-2' : 'p-3 space-y-2.5'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <span className={`${compact ? 'text-[9.5px]' : 'text-[10.5px]'} font-bold uppercase tracking-wider text-[#38BDF8]`}>
            {compact ? 'T+0 Payoff Simulator' : 'Black-Scholes Payoff Simulator [ESTIMATED / SIMULATOR]'}
          </span>
          <div className="flex items-center gap-3">
            <span className="text-[#94A3B8]">
              Sim Spot <strong className="text-[#E2E8F0]">{currencyPrefix}{simulatedSpot.toLocaleString()}</strong>
              {' · '}T+0{' '}
              <strong className={simulatedSpotT0Pnl >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
                {simulatedSpotT0Pnl >= 0 ? '+' : '-'}${Math.abs(simulatedSpotT0Pnl).toFixed(2)}
              </strong>
              {' · '}Expiry{' '}
              <strong className={simulatedSpotExpiryPnl >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
                {simulatedSpotExpiryPnl >= 0 ? '+' : '-'}${Math.abs(simulatedSpotExpiryPnl).toFixed(2)}
              </strong>
            </span>
            {(spotShockPct !== 0 || ivShiftPct !== 0 || timeDecayPct !== 0) && (
              <button
                type="button"
                onClick={() => {
                  setSpotShockPct(0);
                  setIvShiftPct(0);
                  setTimeDecayPct(0);
                }}
                className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[10px] text-[#E2E8F0] inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>
        <div className={`grid ${compact ? 'grid-cols-1 gap-2' : 'grid-cols-1 sm:grid-cols-3 gap-3'}`}>
          <label className="space-y-1">
            <div className="flex justify-between text-[10px] text-[#94A3B8]">
              <span>Spot Shock %</span>
              <span className="text-[#E2E8F0] font-bold">{spotShockPct > 0 ? `+${spotShockPct}%` : `${spotShockPct}%`}</span>
            </div>
            <input
              type="range"
              min={-15}
              max={15}
              step={1}
              value={spotShockPct}
              onChange={(e) => setSpotShockPct(Number(e.target.value))}
              className="w-full accent-[#38BDF8] cursor-pointer"
            />
          </label>
          <label className="space-y-1">
            <div className="flex justify-between text-[10px] text-[#94A3B8]">
              <span>IV Shift (pts)</span>
              <span className="text-[#E2E8F0] font-bold">{ivShiftPct > 0 ? `+${ivShiftPct}%` : `${ivShiftPct}%`}</span>
            </div>
            <input
              type="range"
              min={-25}
              max={25}
              step={1}
              value={ivShiftPct}
              onChange={(e) => setIvShiftPct(Number(e.target.value))}
              className="w-full accent-[#F59E0B] cursor-pointer"
            />
          </label>
          <label className="space-y-1">
            <div className="flex justify-between text-[10px] text-[#94A3B8]">
              <span>Time Elapsed to Expiry</span>
              <span className="text-[#E2E8F0] font-bold">{timeDecayPct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={95}
              step={5}
              value={timeDecayPct}
              onChange={(e) => setTimeDecayPct(Number(e.target.value))}
              className="w-full accent-[#10B981] cursor-pointer"
            />
          </label>
        </div>
      </div>

      {/* Verified Options Lab Analytics Summary Bar (No Fabricated PoP or Heuristic Greeks) */}
      <div className={`grid grid-cols-2 ${compact ? 'gap-1.5 px-2 py-1.5' : 'sm:grid-cols-4 gap-2 px-3 py-2'} rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] font-mono font-mono-numbers tabular-nums min-w-0`}>
        <div className="flex flex-col">
          <span className="text-[10px] text-[#94A3B8] uppercase">
            Target ({targetBasisLabel || payoffMetrics.targetBasis})
          </span>
          <span className="text-[#10B981] font-extrabold text-xs">
            {configuredTargetUsd !== null && Number.isFinite(configuredTargetUsd) && configuredTargetUsd > 0
              ? `+$${configuredTargetUsd.toFixed(2)}`
              : payoffMetrics.configuredTargetUsd !== null
              ? `+$${payoffMetrics.configuredTargetUsd.toFixed(2)}`
              : 'NOT APPLICABLE'}
          </span>
        </div>
        <div className="flex flex-col">
          <span className="text-[10px] text-[#94A3B8] uppercase">Risk / Reward Ratio</span>
          <span className="text-[#38BDF8] font-extrabold text-xs">
            {!payoffMetrics.isMaxLossBounded || !payoffMetrics.isMaxProfitBounded
              ? 'Unbounded'
              : payoffMetrics.maxDefinedLossUsd && payoffMetrics.maxDefinedLossUsd > 0 && payoffMetrics.maxPossibleNetProfitUsd !== null
              ? `1 : ${(payoffMetrics.maxPossibleNetProfitUsd / payoffMetrics.maxDefinedLossUsd).toFixed(2)}`
              : '—'}
          </span>
        </div>
        <div className="flex flex-col">
          <span className="text-[10px] text-[#94A3B8] uppercase">
            Net Theta ({greeksReport.dataConfidence})
          </span>
          <span className={`font-extrabold text-xs ${greeksReport.netTheta === null ? 'text-[#64748B]' : greeksReport.netTheta >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
            {greeksReport.netTheta === null
              ? 'MISSING'
              : `${greeksReport.netTheta >= 0 ? '+' : '-'}$${Math.abs(greeksReport.netTheta).toFixed(4)} / day`}
          </span>
        </div>
        <div className="flex flex-col">
          <span className="text-[10px] text-[#94A3B8] uppercase">
            Net Delta ({greeksReport.hasMissingGreeks ? 'INCOMPLETE' : greeksReport.hasEstimatedGreeks ? 'MODEL_ESTIMATED' : 'EXCHANGE_CONFIRMED'})
          </span>
          <span className="text-[#E2E8F0] font-extrabold text-xs">
            {greeksReport.netDelta === null
              ? 'MISSING'
              : `${greeksReport.netDelta >= 0 ? '+' : ''}${greeksReport.netDelta.toFixed(4)} (${greeksReport.netDelta > 0.05 ? 'Bullish' : greeksReport.netDelta < -0.05 ? 'Bearish' : 'Neutral'})`}
          </span>
        </div>
      </div>

      {/* Chart Legend & Explanation */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] text-[#94A3B8] pt-1 border-t border-[#23324B]">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="w-4 h-0.5 bg-[#10B981] rounded" />
            <span className="text-[#E2E8F0] font-semibold">At Expiry PnL Profile</span>
          </div>
          {showT0Curve && (
            <div className="flex items-center gap-1.5">
              <span className="w-4 h-0.5 border-t border-dashed border-[#38BDF8]" />
              <span className="text-[#38BDF8] font-semibold">
                {isPaperMode ? 'T+0 Paper Estimate' : 'T+0 Live Estimate'}
              </span>
            </div>
          )}
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#38BDF8]" />
            <span className="text-[#E2E8F0]">
              {isPaperMode ? 'Spot Marker (Paper)' : 'Live Spot Marker'}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#F59E0B]" />
            <span className="text-[#E2E8F0]">Breakeven</span>
          </div>
        </div>

        <div className="flex items-center gap-1 text-[10px] text-[#64748B] font-mono-numbers">
          <Info className="h-3 w-3 text-[#38BDF8]" />
          <span>Calculated directly from Delta Exchange India options contract legs</span>
        </div>
      </div>
    </div>
  );
});
