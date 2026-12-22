import React, { useEffect, useMemo, useRef, useState } from 'react';
import { normalizePairKey } from '../context/GlobalTradingContext';
import { getPnlColorClasses, getSideColorClasses } from '../utils/themeColors';
import {
  matchesSparklineGradeFilter,
  normalizeSparklineGradeCode,
  type SignalGradeFilter,
  type SparklineSignalSample,
} from './SignalGradeWinRateSparkline';

export interface MiniChartCandle {
  time?: number;
  timestamp?: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
}

interface SignalPriceActionMiniChartProps {
  symbol: string;
  liveMarkPrice: number;
  candles5m?: MiniChartCandle[];
  signals: SparklineSignalSample[];
  filter: SignalGradeFilter;
  hoveredSignalId?: string | null;
  onHoverSignal?: (signalId: string | null) => void;
  onSelectSignal?: (signal: SparklineSignalSample) => void;
}

type WindowHorizon = '1H' | '3H' | '6H';

const HORIZON_CANDLE_COUNTS: Record<WindowHorizon, number> = {
  '1H': 12,
  '3H': 36,
  '6H': 72,
};

function normalizeCandleTimeMs(raw?: number): number {
  const n = Number(raw || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? n * 1000 : n;
}

function formatCompactPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '—';
  const decimals = price >= 1000 ? 1 : price >= 10 ? 2 : price >= 1 ? 3 : 4;
  return `$${price.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function computeSignalDirectionalMovePct(
  direction: 'LONG' | 'SHORT',
  entryPrice: number,
  livePrice: number
): number | null {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(livePrice) || livePrice <= 0) {
    return null;
  }
  const rawPct = ((livePrice - entryPrice) / entryPrice) * 100;
  return direction === 'LONG' ? rawPct : -rawPct;
}

export const SignalPriceActionMiniChart: React.FC<SignalPriceActionMiniChartProps> = React.memo(
  ({
    symbol,
    liveMarkPrice,
    candles5m = [],
    signals,
    filter,
    hoveredSignalId = null,
    onHoverSignal,
    onSelectSignal,
  }) => {
    const canonicalSymbol = useMemo(() => normalizePairKey(symbol), [symbol]);
    const [horizon, setHorizon] = useState<WindowHorizon>('3H');
    const [fetchedCandles, setFetchedCandles] = useState<MiniChartCandle[]>([]);
    const [isFetchingCandles, setIsFetchingCandles] = useState<boolean>(false);
    const [localHoveredId, setLocalHoveredId] = useState<string | null>(null);
    const liveTickFallbackRef = useRef<Array<{ timeMs: number; price: number }>>([]);

    const activeHoveredId = hoveredSignalId ?? localHoveredId;

    // Fetch 5m candles on mount/symbol change if parent engine hasn't populated candles5m yet
    useEffect(() => {
      liveTickFallbackRef.current = [];
      if (Array.isArray(candles5m) && candles5m.length >= 6) {
        setFetchedCandles([]);
        setIsFetchingCandles(false);
        return;
      }
      let cancelled = false;
      setIsFetchingCandles(true);
      fetch(`/api/delta/candles?symbol=${encodeURIComponent(canonicalSymbol)}&resolution=5m`, {
        cache: 'no-store',
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled) return;
          if (Array.isArray(data?.candles) && data.candles.length > 0) {
            setFetchedCandles(data.candles);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setIsFetchingCandles(false);
        });
      return () => {
        cancelled = true;
      };
    }, [canonicalSymbol, candles5m.length]);

    // Track live mark ticks as lightweight fallback if candles aren't available
    useEffect(() => {
      if (!Number.isFinite(liveMarkPrice) || liveMarkPrice <= 0) return;
      const now = Date.now();
      const buf = liveTickFallbackRef.current;
      const last = buf[buf.length - 1];
      if (!last || now - last.timeMs >= 3000 || Math.abs(last.price - liveMarkPrice) / liveMarkPrice > 0.0001) {
        liveTickFallbackRef.current = [...buf.slice(-39), { timeMs: now, price: liveMarkPrice }];
      }
    }, [liveMarkPrice, canonicalSymbol]);

    // Filter recent historical signals matching current pair + active grade filter
    const pairSignals = useMemo(() => {
      return signals
        .filter((sig) => {
          if (!sig || !Number.isFinite(sig.entryPrice) || sig.entryPrice <= 0) return false;
          if (normalizePairKey(sig.symbol) !== canonicalSymbol) return false;
          return matchesSparklineGradeFilter(sig.grade, sig.convictionPct, filter);
        })
        .sort((a, b) => a.timestamp - b.timestamp)
        .slice(-8);
    }, [signals, canonicalSymbol, filter]);

    // Build chronological price action series ending at the current live mark price
    const priceSeries = useMemo(() => {
      const sourceCandles = candles5m.length >= 3 ? candles5m : fetchedCandles;
      const maxBars = HORIZON_CANDLE_COUNTS[horizon];

      const cleaned = sourceCandles
        .map((c) => {
          const timeMs = normalizeCandleTimeMs(c.time ?? c.timestamp);
          const close = Number(c.close ?? 0);
          const high = Number(c.high ?? close);
          const low = Number(c.low ?? close);
          return { timeMs, close, high, low };
        })
        .filter((c) => c.timeMs > 0 && Number.isFinite(c.close) && c.close > 0)
        .sort((a, b) => a.timeMs - b.timeMs)
        .slice(-maxBars);

      const nowMs = Date.now();
      const effectiveLivePrice =
        Number.isFinite(liveMarkPrice) && liveMarkPrice > 0
          ? liveMarkPrice
          : cleaned.length > 0
          ? cleaned[cleaned.length - 1].close
          : 0;

      if (cleaned.length >= 2) {
        const last = cleaned[cleaned.length - 1];
        if (effectiveLivePrice > 0) {
          if (nowMs - last.timeMs > 15_000) {
            return [
              ...cleaned,
              {
                timeMs: nowMs,
                close: effectiveLivePrice,
                high: Math.max(effectiveLivePrice, last.close),
                low: Math.min(effectiveLivePrice, last.close),
              },
            ];
          }
          const next = [...cleaned];
          next[next.length - 1] = {
            ...last,
            close: effectiveLivePrice,
            high: Math.max(last.high, effectiveLivePrice),
            low: Math.min(last.low, effectiveLivePrice),
          };
          return next;
        }
        return cleaned;
      }

      // Fallback to collected live ticks if candles are temporarily unavailable
      const ticks = liveTickFallbackRef.current;
      if (ticks.length >= 2) {
        return ticks.map((t) => ({ timeMs: t.timeMs, close: t.price, high: t.price, low: t.price }));
      }

      if (effectiveLivePrice > 0) {
        return [
          { timeMs: nowMs - 15 * 60 * 1000, close: effectiveLivePrice, high: effectiveLivePrice, low: effectiveLivePrice },
          { timeMs: nowMs, close: effectiveLivePrice, high: effectiveLivePrice, low: effectiveLivePrice },
        ];
      }

      return [];
    }, [candles5m, fetchedCandles, horizon, liveMarkPrice]);

    const effectiveLivePrice = useMemo(() => {
      if (Number.isFinite(liveMarkPrice) && liveMarkPrice > 0) return liveMarkPrice;
      if (priceSeries.length > 0) return priceSeries[priceSeries.length - 1].close;
      return 0;
    }, [liveMarkPrice, priceSeries]);

    // Signal efficacy stats against current live mark price
    const efficacyStats = useMemo(() => {
      if (pairSignals.length === 0 || effectiveLivePrice <= 0) {
        return { total: 0, favorable: 0, avgMovePct: null as number | null };
      }
      let favorable = 0;
      let moveSum = 0;
      let validCount = 0;
      for (const sig of pairSignals) {
        const movePct = computeSignalDirectionalMovePct(sig.direction, sig.entryPrice, effectiveLivePrice);
        if (movePct === null) continue;
        validCount += 1;
        moveSum += movePct;
        if (movePct >= 0) favorable += 1;
      }
      return {
        total: validCount,
        favorable,
        avgMovePct: validCount > 0 ? moveSum / validCount : null,
      };
    }, [pairSignals, effectiveLivePrice]);

    // SVG Geometry
    const svgWidth = 320;
    const svgHeight = 92;
    const padLeft = 8;
    const padRight = 56;
    const padTop = 10;
    const padBottom = 10;
    const plotW = svgWidth - padLeft - padRight;
    const plotH = svgHeight - padTop - padBottom;

    // Compute Y domain spanning both live price action AND recent signal entry prices
    const { minPrice, maxPrice, minTimeMs, maxTimeMs } = useMemo(() => {
      const prices: number[] = [];
      for (const pt of priceSeries) {
        prices.push(pt.close);
        if (pt.high > 0) prices.push(pt.high);
        if (pt.low > 0) prices.push(pt.low);
      }
      if (effectiveLivePrice > 0) prices.push(effectiveLivePrice);

      // Include signal entries that are within reasonable range of current price (avoid outlier compression)
      for (const sig of pairSignals) {
        if (effectiveLivePrice > 0) {
          const ratio = sig.entryPrice / effectiveLivePrice;
          if (ratio >= 0.7 && ratio <= 1.3) {
            prices.push(sig.entryPrice);
          }
        } else {
          prices.push(sig.entryPrice);
        }
      }

      const rawMin = prices.length > 0 ? Math.min(...prices) : 0;
      const rawMax = prices.length > 0 ? Math.max(...prices) : 1;
      const spread = Math.max(rawMax - rawMin, rawMax * 0.0018, 1e-6);
      const buffer = spread * 0.14;

      const tStart =
        priceSeries.length > 0 ? priceSeries[0].timeMs : Date.now() - 60 * 60 * 1000;
      const tEnd =
        priceSeries.length > 0
          ? Math.max(priceSeries[priceSeries.length - 1].timeMs, tStart + 60_000)
          : Date.now();

      return {
        minPrice: rawMin - buffer,
        maxPrice: rawMax + buffer,
        minTimeMs: tStart,
        maxTimeMs: tEnd,
      };
    }, [priceSeries, pairSignals, effectiveLivePrice]);

    const mapX = (timeMs: number): number => {
      const span = Math.max(1, maxTimeMs - minTimeMs);
      const clamped = Math.max(0, Math.min(1, (timeMs - minTimeMs) / span));
      return padLeft + clamped * plotW;
    };

    const mapY = (price: number): number => {
      const span = Math.max(1e-9, maxPrice - minPrice);
      const ratio = (price - minPrice) / span;
      const clamped = Math.max(0, Math.min(1, ratio));
      return padTop + plotH - clamped * plotH;
    };

    const priceLinePoints = useMemo(() => {
      if (priceSeries.length === 0) return '';
      return priceSeries
        .map((pt) => `${mapX(pt.timeMs).toFixed(1)},${mapY(pt.close).toFixed(1)}`)
        .join(' ');
    }, [priceSeries, minPrice, maxPrice, minTimeMs, maxTimeMs]);

    const priceAreaPath = useMemo(() => {
      if (priceSeries.length < 2) return '';
      const baseY = (padTop + plotH).toFixed(1);
      const firstX = mapX(priceSeries[0].timeMs).toFixed(1);
      const lastX = mapX(priceSeries[priceSeries.length - 1].timeMs).toFixed(1);
      const segs = priceSeries
        .map((pt) => `L ${mapX(pt.timeMs).toFixed(1)} ${mapY(pt.close).toFixed(1)}`)
        .join(' ');
      return `M ${firstX} ${baseY} ${segs} L ${lastX} ${baseY} Z`;
    }, [priceSeries, minPrice, maxPrice, minTimeMs, maxTimeMs]);

    const liveY = effectiveLivePrice > 0 ? mapY(effectiveLivePrice) : padTop + plotH / 2;
    const liveX = padLeft + plotW;

    const plottedSignals = useMemo(() => {
      return pairSignals.map((sig, idx) => {
        const isBeforeWindow = sig.timestamp < minTimeMs;
        // Stagger pre-window signals slightly near the left margin so markers don't overlap identically
        const x = isBeforeWindow
          ? padLeft + Math.min(18, 4 + idx * 4)
          : mapX(sig.timestamp);
        const y = mapY(sig.entryPrice);
        const movePct = computeSignalDirectionalMovePct(sig.direction, sig.entryPrice, effectiveLivePrice);
        const isFavorable = movePct !== null ? movePct >= 0 : true;
        const gradeCode = normalizeSparklineGradeCode(sig.grade, sig.convictionPct);
        return {
          sig,
          x,
          y,
          isBeforeWindow,
          movePct,
          isFavorable,
          gradeCode,
        };
      });
    }, [pairSignals, minTimeMs, maxTimeMs, minPrice, maxPrice, effectiveLivePrice]);

    const activeInspected = useMemo(() => {
      if (activeHoveredId) {
        return plottedSignals.find((p) => p.sig.id === activeHoveredId) || null;
      }
      return plottedSignals.length > 0 ? plottedSignals[plottedSignals.length - 1] : null;
    }, [activeHoveredId, plottedSignals]);

    const priceChangePositive =
      priceSeries.length >= 2
        ? priceSeries[priceSeries.length - 1].close >= priceSeries[0].close
        : true;
    const lineStroke = priceChangePositive ? '#38BDF8' : '#94A3B8';

    const avgPnlClasses = getPnlColorClasses(efficacyStats.avgMovePct ?? 0);

    const handleHover = (id: string | null) => {
      setLocalHoveredId(id);
      onHoverSignal?.(id);
    };

    return (
      <div
        className="px-2 py-2 mb-1.5 rounded-md bg-[#060B14] border border-[#23324B]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Row: Title + Efficacy Readout + Horizon Switcher */}
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="min-w-0 flex items-center gap-1.5 text-[10px] truncate">
            <span className="font-semibold text-[#E2E8F0]">{canonicalSymbol}</span>
            <span className="text-[#64748B]" aria-hidden="true">·</span>
            <span className="text-[#94A3B8]">Entries vs Live</span>
            {efficacyStats.total > 0 && (
              <>
                <span className="text-[#64748B]" aria-hidden="true">·</span>
                <span className={`font-mono-numbers tabular-nums font-bold ${avgPnlClasses.text}`}>
                  {efficacyStats.favorable}/{efficacyStats.total} hit
                </span>
              </>
            )}
          </div>

          <div
            className="inline-flex items-center gap-0.5 p-0.5 rounded bg-[#0E1626] border border-[#23324B] shrink-0"
            role="group"
            aria-label="Price action timeframe window"
          >
            {(['1H', '3H', '6H'] as WindowHorizon[]).map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setHorizon(h)}
                className={`px-1.5 py-0.5 rounded text-[9px] font-mono-numbers font-semibold transition-colors cursor-pointer ${
                  horizon === h
                    ? 'bg-[#1B283E] text-[#38BDF8]'
                    : 'text-[#64748B] hover:text-[#E2E8F0]'
                }`}
              >
                {h}
              </button>
            ))}
          </div>
        </div>

        {/* SVG Live Price Action + Signal Entry Mapping Chart */}
        <div className="relative w-full">
          {isFetchingCandles && priceSeries.length < 2 ? (
            <div className="h-[92px] flex items-center justify-center text-[10px] font-mono-numbers text-[#64748B]">
              Loading {canonicalSymbol} 5m price action...
            </div>
          ) : priceSeries.length < 2 ? (
            <div className="h-[92px] flex items-center justify-center text-[10px] font-mono-numbers text-[#64748B]">
              Awaiting live {canonicalSymbol} market ticks...
            </div>
          ) : (
            <svg
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className="w-full h-[92px] overflow-visible select-none"
              role="img"
              aria-label={`${canonicalSymbol} live price action mapped against recent historical signal entry prices`}
            >
              <defs>
                <linearGradient id={`sig-price-area-${canonicalSymbol}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="rgba(56, 189, 248, 0.16)" />
                  <stop offset="100%" stopColor="rgba(56, 189, 248, 0.0)" />
                </linearGradient>
              </defs>

              {/* Subtle Top / Mid / Bottom Horizontal Price Guides */}
              {[0, 0.5, 1].map((frac) => {
                const y = padTop + frac * plotH;
                const priceAtY = maxPrice - frac * (maxPrice - minPrice);
                return (
                  <g key={frac}>
                    <line
                      x1={padLeft}
                      y1={y}
                      x2={liveX}
                      y2={y}
                      stroke="rgba(35, 50, 75, 0.7)"
                      strokeWidth="0.75"
                    />
                    {frac !== 0.5 && (
                      <text
                        x={liveX + 4}
                        y={y + 3}
                        fill="#64748B"
                        fontSize="7.5"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {formatCompactPrice(priceAtY)}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* Price Action Area & Curve */}
              {priceAreaPath && (
                <path d={priceAreaPath} fill={`url(#sig-price-area-${canonicalSymbol})`} />
              )}
              <polyline
                fill="none"
                stroke={lineStroke}
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={priceLinePoints}
              />

              {/* Horizontal Entry Level Rays for Recent Signals */}
              {plottedSignals.map((pt) => {
                const isSelected = activeInspected?.sig.id === pt.sig.id;
                const isLong = pt.sig.direction === 'LONG';
                const strokeColor = isLong ? '#10B981' : '#F87171';
                return (
                  <line
                    key={`ray-${pt.sig.id}`}
                    x1={pt.x}
                    y1={pt.y}
                    x2={liveX}
                    y2={pt.y}
                    stroke={strokeColor}
                    strokeOpacity={isSelected ? 0.72 : 0.25}
                    strokeWidth={isSelected ? 1.1 : 0.75}
                    strokeDasharray={isSelected ? '3 2' : '2 3'}
                  />
                );
              })}

              {/* Efficacy Delta Connector (Entry -> Live Mark Price) for Inspected Signal */}
              {activeInspected && effectiveLivePrice > 0 && (
                <line
                  x1={liveX}
                  y1={activeInspected.y}
                  x2={liveX}
                  y2={liveY}
                  stroke={activeInspected.isFavorable ? '#10B981' : '#F87171'}
                  strokeWidth="2.25"
                  strokeLinecap="round"
                />
              )}

              {/* Current Live Mark Price Horizontal Reference & Label */}
              {effectiveLivePrice > 0 && (
                <g>
                  <line
                    x1={padLeft}
                    y1={liveY}
                    x2={liveX}
                    y2={liveY}
                    stroke="rgba(56, 189, 248, 0.55)"
                    strokeWidth="0.9"
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={liveX}
                    cy={liveY}
                    r="2.6"
                    fill="#38BDF8"
                    stroke="#060B14"
                    strokeWidth="1"
                  />
                  <rect
                    x={liveX + 2}
                    y={Math.max(1, Math.min(svgHeight - 13, liveY - 6))}
                    width={padRight - 3}
                    height={12}
                    rx="2.5"
                    fill="#1B283E"
                    stroke="#38BDF8"
                    strokeWidth="0.6"
                  />
                  <text
                    x={liveX + 5}
                    y={Math.max(10, Math.min(svgHeight - 4, liveY + 2.5))}
                    fill="#E2E8F0"
                    fontSize="7.5"
                    fontWeight="700"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {formatCompactPrice(effectiveLivePrice)}
                  </text>
                </g>
              )}

              {/* Historical Signal Entry Markers (LONG = Green Up-Triangle, SHORT = Red Down-Triangle) */}
              {plottedSignals.map((pt) => {
                const isLong = pt.sig.direction === 'LONG';
                const isHovered = activeInspected?.sig.id === pt.sig.id;
                const fill = isLong ? '#10B981' : '#F87171';
                const stroke = isHovered ? '#E2E8F0' : '#060B14';
                const r = isHovered ? 4.8 : 3.6;

                // Upward triangle for LONG, downward triangle for SHORT
                const triPoints = isLong
                  ? `${pt.x},${pt.y - r} ${pt.x - r},${pt.y + r * 0.85} ${pt.x + r},${pt.y + r * 0.85}`
                  : `${pt.x},${pt.y + r} ${pt.x - r},${pt.y - r * 0.85} ${pt.x + r},${pt.y - r * 0.85}`;

                return (
                  <g
                    key={`marker-${pt.sig.id}`}
                    className="cursor-pointer"
                    onMouseEnter={() => handleHover(pt.sig.id)}
                    onMouseLeave={() => handleHover(null)}
                    onClick={() => onSelectSignal?.(pt.sig)}
                  >
                    {/* Generous invisible pointer hit target */}
                    <circle cx={pt.x} cy={pt.y} r="9" fill="transparent" />
                    <polygon
                      points={triPoints}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={isHovered ? 1.2 : 0.9}
                    >
                      <title>
                        {pt.sig.direction} {canonicalSymbol} (Grade {pt.gradeCode}) @ {formatCompactPrice(pt.sig.entryPrice)}
                        {pt.movePct !== null
                          ? ` · Live delta: ${pt.movePct >= 0 ? '+' : ''}${pt.movePct.toFixed(2)}%`
                          : ''}
                      </title>
                    </polygon>
                  </g>
                );
              })}
            </svg>
          )}
        </div>

        {/* Bottom Inspection Bar (Active/Hovered Signal Efficacy Readout) */}
        <div className="flex items-center justify-between gap-2 pt-1 mt-1 border-t border-[#23324B] text-[9.5px] font-mono-numbers tabular-nums">
          {activeInspected ? (
            <>
              <div className="flex items-center gap-1.5 min-w-0 truncate">
                <span
                  className={`font-bold ${getSideColorClasses(activeInspected.sig.direction).text}`}
                >
                  {activeInspected.sig.direction === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                </span>
                <span className="text-[#64748B]">G-{activeInspected.gradeCode}</span>
                <span className="text-[#E2E8F0]">
                  {formatCompactPrice(activeInspected.sig.entryPrice)}
                </span>
                <span className="text-[#64748B]">→</span>
                <span className="text-[#38BDF8]">{formatCompactPrice(effectiveLivePrice)}</span>
              </div>
              {activeInspected.movePct !== null && (
                <span
                  className={`font-bold shrink-0 ${
                    getPnlColorClasses(activeInspected.movePct).text
                  }`}
                >
                  {activeInspected.movePct >= 0 ? '+' : ''}
                  {activeInspected.movePct.toFixed(2)}%{' '}
                  {activeInspected.movePct >= 0 ? 'In Favor' : 'Against'}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="text-[#64748B]">
                No {canonicalSymbol} signals in current filter
              </span>
              <span className="text-[#94A3B8]">
                Live: <strong className="text-[#38BDF8]">{formatCompactPrice(effectiveLivePrice)}</strong>
              </span>
            </>
          )}
        </div>
      </div>
    );
  }
);
