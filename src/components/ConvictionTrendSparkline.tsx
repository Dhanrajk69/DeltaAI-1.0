import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { TrendingUp, TrendingDown, Minus, Activity } from 'lucide-react';
import { PortalPopover } from './PortalPopover';

export interface ConvictionSample {
  ts: number;
  pct: number;
}

export interface ConvictionTrendSparklineProps {
  convictionPct: number;
  symbol?: string;
  directionalBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  recentHistoricalConvictions?: Array<{ timestamp: number; convictionPct: number }>;
  compact?: boolean;
  className?: string;
}

const STORAGE_KEY = 'delta_conviction_1h_history_v1';
const SYNC_EVENT = 'delta-conviction-1h-history-updated';
const WINDOW_MS = 60 * 60 * 1000; // 1 hour rolling window
const MAX_POINTS_PER_SYMBOL = 120;
const MIN_SAMPLE_INTERVAL_MS = 30_000; // record time ticks at least every 30s if value unchanged

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function readAllStoredHistory(): Record<string, ConvictionSample[]> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, ConvictionSample[]>;
  } catch {
    return {};
  }
}

function writeAllStoredHistory(map: Record<string, ConvictionSample[]>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent(SYNC_EVENT));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

function pruneSamples(samples: ConvictionSample[], now: number): ConvictionSample[] {
  const cutoff = now - WINDOW_MS;
  const valid = samples
    .filter(
      (pt) =>
        pt &&
        typeof pt.ts === 'number' &&
        Number.isFinite(pt.ts) &&
        typeof pt.pct === 'number' &&
        Number.isFinite(pt.pct) &&
        pt.ts >= cutoff &&
        pt.ts <= now + 5_000
    )
    .sort((a, b) => a.ts - b.ts);
  if (valid.length <= MAX_POINTS_PER_SYMBOL) return valid;
  return valid.slice(valid.length - MAX_POINTS_PER_SYMBOL);
}

function normalizeSymbolKey(symbol?: string): string {
  return String(symbol || 'BTCUSDT')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '') || 'BTCUSDT';
}

function buildSparklineGeometry(
  points: ConvictionSample[],
  width: number,
  height: number,
  padX = 2,
  padY = 2.5
) {
  if (points.length === 0) {
    return { linePath: '', areaPath: '', coords: [] as Array<{ x: number; y: number; pct: number; ts: number }> };
  }

  const minVal = Math.min(...points.map((p) => p.pct));
  const maxVal = Math.max(...points.map((p) => p.pct));
  // Keep vertical visual scale honest with at least a 12-point span so tiny 1% jitter doesn't look extreme
  const span = Math.max(12, maxVal - minVal);
  const mid = (maxVal + minVal) / 2;
  const domainMin = Math.max(0, mid - span / 2);
  const domainMax = Math.min(100, domainMin + span);
  const effectiveSpan = Math.max(1, domainMax - domainMin);

  const usableW = Math.max(1, width - padX * 2);
  const usableH = Math.max(1, height - padY * 2);

  const coords = points.map((pt, idx) => {
    const ratioX = points.length === 1 ? 1 : idx / (points.length - 1);
    const ratioY = (pt.pct - domainMin) / effectiveSpan;
    const x = +(padX + ratioX * usableW).toFixed(2);
    const y = +(padY + (1 - ratioY) * usableH).toFixed(2);
    return { x, y, pct: pt.pct, ts: pt.ts };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x} ${c.y}`)
    .join(' ');
  const first = coords[0];
  const last = coords[coords.length - 1];
  const bottomY = +(height - padY / 2).toFixed(2);
  const areaPath = `${linePath} L ${last.x} ${bottomY} L ${first.x} ${bottomY} Z`;

  return { linePath, areaPath, coords, domainMin, domainMax };
}

export const ConvictionTrendSparkline: React.FC<ConvictionTrendSparklineProps> = React.memo(
  ({
    convictionPct,
    symbol = 'BTCUSDT',
    directionalBias = 'NEUTRAL',
    recentHistoricalConvictions,
    compact = false,
    className = '',
  }) => {
    const gradientId = useId().replace(/:/g, '');
    const triggerRef = useRef<HTMLButtonElement>(null);
    const [isOpen, setIsOpen] = useState(false);

    const symKey = normalizeSymbolKey(symbol);
    const currentPct = clampPct(convictionPct);

    const [samples, setSamples] = useState<ConvictionSample[]>(() => {
      const now = Date.now();
      const stored = readAllStoredHistory();
      return pruneSamples(stored[symKey] || [], now);
    });

    // Record live convictionPct samples into the 1-hour rolling window
    useEffect(() => {
      const recordSample = (forceTimeTick = false) => {
        const now = Date.now();
        const stored = readAllStoredHistory();
        const existing = pruneSamples(stored[symKey] || [], now);

        // Merge any real recent historical signal convictions within the 1h window if history is sparse
        let merged = [...existing];
        if (merged.length < 3 && Array.isArray(recentHistoricalConvictions) && recentHistoricalConvictions.length > 0) {
          const cutoff = now - WINDOW_MS;
          const historicalPts = recentHistoricalConvictions
            .filter(
              (h) =>
                typeof h.timestamp === 'number' &&
                h.timestamp >= cutoff &&
                h.timestamp < now &&
                typeof h.convictionPct === 'number' &&
                h.convictionPct > 0
            )
            .map((h) => ({ ts: h.timestamp, pct: clampPct(h.convictionPct) }));
          if (historicalPts.length > 0) {
            merged = pruneSamples([...historicalPts, ...merged], now);
          }
        }

        const last = merged[merged.length - 1];
        const valueChanged = !last || Math.abs(last.pct - currentPct) >= 1;
        const intervalElapsed = !last || now - last.ts >= MIN_SAMPLE_INTERVAL_MS;

        if (valueChanged || (forceTimeTick && intervalElapsed)) {
          const next = pruneSamples([...merged, { ts: now, pct: currentPct }], now);
          stored[symKey] = next;
          writeAllStoredHistory(stored);
          setSamples(next);
        } else if (merged.length !== existing.length) {
          stored[symKey] = merged;
          writeAllStoredHistory(stored);
          setSamples(merged);
        } else {
          setSamples(existing);
        }
      };

      recordSample(false);
      const timer = window.setInterval(() => recordSample(true), 60_000);
      return () => window.clearInterval(timer);
    }, [symKey, currentPct, recentHistoricalConvictions]);

    // Stay synced across multiple mounted instances (e.g., TradingIntelligenceBar & ProDeskTerminal)
    useEffect(() => {
      const handleSync = () => {
        const now = Date.now();
        const stored = readAllStoredHistory();
        setSamples(pruneSamples(stored[symKey] || [], now));
      };
      window.addEventListener(SYNC_EVENT, handleSync);
      return () => window.removeEventListener(SYNC_EVENT, handleSync);
    }, [symKey]);

    // Ensure at least 2 points for a valid baseline sparkline without inventing fake spikes
    const displayPoints = useMemo<ConvictionSample[]>(() => {
      const now = Date.now();
      if (samples.length >= 2) return samples;
      if (samples.length === 1) {
        const only = samples[0];
        return [{ ts: Math.min(only.ts, now - 60_000), pct: only.pct }, { ts: now, pct: currentPct }];
      }
      return [
        { ts: now - 60_000, pct: currentPct },
        { ts: now, pct: currentPct },
      ];
    }, [samples, currentPct]);

    const stats = useMemo(() => {
      const startPct = displayPoints[0]?.pct ?? currentPct;
      const endPct = displayPoints[displayPoints.length - 1]?.pct ?? currentPct;
      const delta = Math.round(endPct - startPct);
      const low = Math.min(...displayPoints.map((p) => p.pct));
      const high = Math.max(...displayPoints.map((p) => p.pct));
      const trendState: 'STRENGTHENING' | 'WEAKENING' | 'STEADY' =
        delta >= 2 ? 'STRENGTHENING' : delta <= -2 ? 'WEAKENING' : 'STEADY';
      const elapsedMin = Math.max(
        1,
        Math.min(
          60,
          Math.round(
            ((displayPoints[displayPoints.length - 1]?.ts ?? Date.now()) -
              (displayPoints[0]?.ts ?? Date.now())) /
              60_000
          )
        )
      );
      return { startPct, endPct, delta, low, high, trendState, elapsedMin };
    }, [displayPoints, currentPct]);

    const palette = useMemo(() => {
      if (stats.trendState === 'STRENGTHENING') {
        return {
          stroke: '#10B981',
          fill: '#10B981',
          textClass: 'text-[#10B981]',
          badgeClass: 'bg-[#1B283E] border-[#23324B] text-[#10B981]',
          borderHoverClass: 'hover:border-[#10B981]/55',
          label: 'Strengthening',
          Icon: TrendingUp,
        };
      }
      if (stats.trendState === 'WEAKENING') {
        return {
          stroke: '#F87171',
          fill: '#F87171',
          textClass: 'text-[#F87171]',
          badgeClass: 'bg-[#1B283E] border-[#23324B] text-[#F87171]',
          borderHoverClass: 'hover:border-[#F87171]/55',
          label: 'Weakening',
          Icon: TrendingDown,
        };
      }
      return {
        stroke: '#38BDF8',
        fill: '#38BDF8',
        textClass: 'text-[#38BDF8]',
        badgeClass: 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]',
        borderHoverClass: 'hover:border-[#38BDF8]/55',
        label: 'Steady',
        Icon: Minus,
      };
    }, [stats.trendState]);

    const miniWidth = compact ? 42 : 52;
    const miniHeight = 16;
    const miniGeo = useMemo(
      () => buildSparklineGeometry(displayPoints, miniWidth, miniHeight, 1.5, 2),
      [displayPoints, miniWidth, miniHeight]
    );
    const detailGeo = useMemo(
      () => buildSparklineGeometry(displayPoints, 232, 60, 4, 6),
      [displayPoints]
    );

    const lastMiniPt = miniGeo.coords[miniGeo.coords.length - 1];
    const lastDetailPt = detailGeo.coords[detailGeo.coords.length - 1];
    const deltaLabel = `${stats.delta > 0 ? '+' : ''}${stats.delta}%`;
    const TrendIcon = palette.Icon;

    // Position of Grade A (78%) reference line inside the detail sparkline
    const gradeARefY = useMemo(() => {
      if (
        typeof detailGeo.domainMin !== 'number' ||
        typeof detailGeo.domainMax !== 'number' ||
        detailGeo.domainMax <= detailGeo.domainMin
      ) {
        return null;
      }
      if (78 < detailGeo.domainMin || 78 > detailGeo.domainMax) return null;
      const ratio = (78 - detailGeo.domainMin) / (detailGeo.domainMax - detailGeo.domainMin);
      return +(6 + (1 - ratio) * (60 - 12)).toFixed(2);
    }, [detailGeo.domainMin, detailGeo.domainMax]);

    return (
      <div className={`relative inline-flex items-center shrink-0 ${className}`}>
        <button
          ref={triggerRef}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setIsOpen((prev) => !prev);
          }}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          aria-label={`1-hour AI Matrix conviction trend: ${palette.label} (${deltaLabel}, ${stats.startPct}% to ${stats.endPct}%)`}
          title={`1H Conviction Trend (${symKey}): ${palette.label} (${stats.startPct}% → ${stats.endPct}%, ${deltaLabel}) · Range ${stats.low}%–${stats.high}% · Click for details`}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#060B14] border border-[#23324B] ${palette.borderHoverClass} transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60`}
        >
          <svg
            width={miniWidth}
            height={miniHeight}
            viewBox={`0 0 ${miniWidth} ${miniHeight}`}
            className="overflow-visible shrink-0"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={`conv-mini-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={palette.fill} stopOpacity="0.30" />
                <stop offset="100%" stopColor={palette.fill} stopOpacity="0.02" />
              </linearGradient>
            </defs>
            {miniGeo.areaPath && (
              <path d={miniGeo.areaPath} fill={`url(#conv-mini-${gradientId})`} />
            )}
            {miniGeo.linePath && (
              <path
                d={miniGeo.linePath}
                fill="none"
                stroke={palette.stroke}
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {lastMiniPt && (
              <circle
                cx={lastMiniPt.x}
                cy={lastMiniPt.y}
                r="2"
                fill={palette.stroke}
                stroke="#060B14"
                strokeWidth="0.9"
              />
            )}
          </svg>
          <span
            className={`text-[9.5px] font-mono font-bold tabular-nums leading-none whitespace-nowrap ${palette.textClass}`}
          >
            {deltaLabel}
          </span>
        </button>

        <PortalPopover
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          triggerRef={triggerRef}
          align="left"
          role="dialog"
          ariaLabel="1-Hour Conviction Trend Details"
          className="w-[264px] rounded-md bg-[#0E1626] border border-[#23324B] p-3 text-left shadow-none"
        >
              <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-[#23324B]">
                <div className="inline-flex items-center gap-1.5 min-w-0">
                  <Activity className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" aria-hidden="true" />
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#E2E8F0] truncate">
                    1H Conviction Trend
                  </span>
                </div>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-mono font-bold uppercase tracking-wide shrink-0 ${palette.badgeClass}`}
                >
                  <TrendIcon className="w-2.5 h-2.5" aria-hidden="true" />
                  {palette.label}
                </span>
              </div>

              {/* Expanded 1-Hour Sparkline Chart */}
              <div className="rounded-md bg-[#060B14] border border-[#23324B] px-2 py-1.5 mb-2.5">
                <svg
                  width="100%"
                  height="60"
                  viewBox="0 0 232 60"
                  className="overflow-visible block"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient id={`conv-detail-${gradientId}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={palette.fill} stopOpacity="0.28" />
                      <stop offset="100%" stopColor={palette.fill} stopOpacity="0.02" />
                    </linearGradient>
                  </defs>
                  {gradeARefY !== null && (
                    <g>
                      <line
                        x1="4"
                        y1={gradeARefY}
                        x2="228"
                        y2={gradeARefY}
                        stroke="#F59E0B"
                        strokeOpacity="0.45"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                      <text
                        x="226"
                        y={Math.max(9, gradeARefY - 2.5)}
                        textAnchor="end"
                        fill="#FDE68A"
                        fontSize="8"
                        fontFamily="monospace"
                        opacity="0.85"
                      >
                        78% Grade A
                      </text>
                    </g>
                  )}
                  {detailGeo.areaPath && (
                    <path d={detailGeo.areaPath} fill={`url(#conv-detail-${gradientId})`} />
                  )}
                  {detailGeo.linePath && (
                    <path
                      d={detailGeo.linePath}
                      fill="none"
                      stroke={palette.stroke}
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                  {lastDetailPt && (
                    <circle
                      cx={lastDetailPt.x}
                      cy={lastDetailPt.y}
                      r="3"
                      fill={palette.stroke}
                      stroke="#060B14"
                      strokeWidth="1.2"
                    />
                  )}
                </svg>
              </div>

              {/* 3-Cell Tabular Metrics */}
              <div className="grid grid-cols-3 gap-1.5 mb-2 font-mono tabular-nums">
                <div className="rounded-md bg-[#141E30] border border-[#23324B] px-2 py-1.5">
                  <div className="text-[8.5px] uppercase tracking-wider text-[#94A3B8]">1H Path</div>
                  <div className="text-[11px] font-bold text-[#E2E8F0] mt-0.5">
                    {stats.startPct}%→{stats.endPct}%
                  </div>
                </div>
                <div className="rounded-md bg-[#141E30] border border-[#23324B] px-2 py-1.5">
                  <div className="text-[8.5px] uppercase tracking-wider text-[#94A3B8]">1H Delta</div>
                  <div className={`text-[11px] font-bold mt-0.5 ${palette.textClass}`}>
                    {deltaLabel}
                  </div>
                </div>
                <div className="rounded-md bg-[#141E30] border border-[#23324B] px-2 py-1.5">
                  <div className="text-[8.5px] uppercase tracking-wider text-[#94A3B8]">1H Range</div>
                  <div className="text-[11px] font-bold text-[#E2E8F0] mt-0.5">
                    {stats.low}–{stats.high}%
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between text-[9.5px] text-[#94A3B8] font-mono">
                <span>
                  {symKey} · {directionalBias}
                </span>
                <span>
                  {stats.elapsedMin}m window ({samples.length} pts)
                </span>
              </div>
        </PortalPopover>
      </div>
    );
  }
);

ConvictionTrendSparkline.displayName = 'ConvictionTrendSparkline';
