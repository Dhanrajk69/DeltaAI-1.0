import React from 'react';
import { CamarillaLevels, VirginCprZone } from '../types';
import { findNearestVirginCprMagnet } from '../utils/camarillaUtils';
import { Target, TrendingDown, TrendingUp, AlertTriangle, Compass } from 'lucide-react';

export interface CamarillaPriceGaugeProps {
  camarilla: CamarillaLevels;
  currentPrice: number;
  direction?: 'LONG' | 'SHORT';
  currencyPrefix?: string;
  timeframe?: string;
  virginCprZones?: VirginCprZone[];
  nearestVirginCpr?: VirginCprZone | null;
  dailyAnchor?: {
    prevHigh: number;
    prevLow: number;
    prevClose: number;
    range: number;
    source?: string;
  };
}

export const CamarillaPriceGauge: React.FC<CamarillaPriceGaugeProps> = React.memo(({
  camarilla,
  currentPrice,
  direction = 'SHORT',
  currencyPrefix = '$',
  timeframe = '5m',
  virginCprZones,
  nearestVirginCpr,
  dailyAnchor,
}) => {
  const { h5, h4, h3, pivot, l3, l4, l5 } = camarilla;
  const h6 = camarilla.h6 || h5 + (h5 - h4);
  const h7 = camarilla.h7 || h6 + (h5 - h4);
  const l6 = camarilla.l6 || l5 - (l4 - l5);
  const l7 = camarilla.l7 || l6 - (l4 - l5);

  const activeVirgin = nearestVirginCpr !== undefined
    ? nearestVirginCpr
    : (camarilla.nearestVirginCpr ?? findNearestVirginCprMagnet(virginCprZones || camarilla.virginCprZones));

  // Auto-Ranging Scale:
  // Dynamically expand right bound to H6/H7 if price exceeds H5
  // Dynamically expand left bound to L6/L7 if price drops below L5
  let maxRange = h5 > 0 ? h5 : currentPrice * 1.015;
  if (currentPrice > h5) {
    maxRange = currentPrice > h6 ? Math.max(h7, currentPrice * 1.002) : Math.max(h6, currentPrice * 1.002);
  }

  let minRange = l5 > 0 ? l5 : currentPrice * 0.985;
  if (currentPrice < l5) {
    minRange = currentPrice < l6 ? Math.min(l7, currentPrice * 0.998) : Math.min(l6, currentPrice * 0.998);
  }

  const totalSpan = Math.max(0.0001, maxRange - minRange);

  const getPositionPercent = (price: number) => {
    return Math.min(100, Math.max(0, ((price - minRange) / totalSpan) * 100));
  };

  // Cursor position calibrated smoothly between minRange and maxRange
  const rawCursorPercent = ((currentPrice - minRange) / totalSpan) * 100;
  const cursorPercent = Math.min(100, Math.max(0, rawCursorPercent));
  const cursorPinPercent = Math.min(97.5, Math.max(2.5, cursorPercent));

  const l5Percent = getPositionPercent(l5);
  const l4Percent = getPositionPercent(l4);
  const l3Percent = getPositionPercent(l3);
  const pivotPercent = getPositionPercent(pivot);
  const h3Percent = getPositionPercent(h3);
  const h4Percent = getPositionPercent(h4);
  const h5Percent = getPositionPercent(h5);

  // Breakout Depth Diagnostics
  const isShortBreakdown = currentPrice < l4;
  const isLongBreakout = currentPrice > h4;
  const isChopZone = currentPrice >= l3 && currentPrice <= h3;

  const shortBreakdownDepth = Math.max(0, l4 - currentPrice);
  const shortBreakdownPct = l4 > 0 ? (shortBreakdownDepth / l4) * 100 : 0;

  const longBreakoutDepth = Math.max(0, currentPrice - h4);
  const longBreakoutPct = h4 > 0 ? (longBreakoutDepth / h4) * 100 : 0;

  const fmt = (p: number) =>
    p.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: p > 10 ? 2 : 4,
    });

  const sessionLabel = (timeframe || '').toLowerCase() === '1h'
    ? 'WEEKLY PIVOTS · 1H'
    : `DAILY SESSION · ${(timeframe || '5M').toUpperCase()}`;

  // Collision detection between adjacent markers
  const isL3L4Close = Math.abs(l3Percent - l4Percent) < 10;
  const isH3H4Close = Math.abs(h3Percent - h4Percent) < 10;
  const isPivotL3Close = Math.abs(pivotPercent - l3Percent) < 7.5;
  const isPivotH3Close = Math.abs(pivotPercent - h3Percent) < 7.5;

  const virginTrackOverlay = activeVirgin && activeVirgin.cprHigh >= minRange && activeVirgin.cprLow <= maxRange
    ? {
        leftPct: getPositionPercent(activeVirgin.cprLow),
        widthPct: Math.max(1.5, getPositionPercent(activeVirgin.cprHigh) - getPositionPercent(activeVirgin.cprLow)),
      }
    : null;

  const cursorBadgeLeftPct = Math.min(80, Math.max(20, cursorPinPercent));
  const pivotBadgeLeftPct = Math.min(84, Math.max(16, pivotPercent));

  const mobileLevelGrid = [
    { code: 'L5', price: l5, textCls: 'text-[#F59E0B]', borderCls: 'border-[#23324B] bg-[#0E1626]' },
    { code: 'L4', price: l4, textCls: 'text-[#F87171] font-bold', borderCls: 'border-[#23324B] bg-[#0E1626]' },
    { code: 'L3', price: l3, textCls: 'text-[#38BDF8]', borderCls: 'border-[#38BDF8]/40 bg-[#1B283E]' },
    { code: 'H3', price: h3, textCls: 'text-[#38BDF8]', borderCls: 'border-[#38BDF8]/40 bg-[#1B283E]' },
    { code: 'H4', price: h4, textCls: 'text-[#10B981] font-bold', borderCls: 'border-[#23324B] bg-[#0E1626]' },
    { code: 'H5', price: h5, textCls: 'text-[#F59E0B]', borderCls: 'border-[#23324B] bg-[#0E1626]' },
  ];

  return (
    <div className="panel-delta w-full p-3 font-mono-numbers relative overflow-hidden select-none min-w-0">
      {/* Top Bar: Title, Session Badge, Central Pivot Header Badge, & Live Breakout Depth Diagnostics */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2 pb-2 border-b border-[#23324B] min-w-0">
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 max-w-full">
          <div className="flex items-center gap-1.5 min-w-0 max-w-full">
            <span className="w-2 h-2 rounded-full bg-[#38BDF8] shrink-0" />
            <span className="panel-delta-title !whitespace-normal whitespace-normal overflow-visible text-clip break-words leading-snug text-[#E2E8F0]">
              Trend &amp; S/R · Weekly Pivot Price-Position Gauge
            </span>
          </div>
          <span className="badge-delta badge-delta-armed">
            {sessionLabel}
          </span>
          <span className="badge-delta badge-delta-standby flex-wrap !whitespace-normal whitespace-normal break-words shrink min-w-0">
            <span>Central Pivot:</span> <strong className="text-[#E2E8F0] font-semibold">{currencyPrefix}{fmt(pivot)}</strong>
          </span>
          {activeVirgin ? (
            <span
              className="badge-delta bg-[#1B283E] border-[#38BDF8]/45 text-[#E2E8F0] tabular-nums flex-wrap !whitespace-normal whitespace-normal break-words leading-snug shrink min-w-0 max-w-full rounded-md sm:rounded-full text-left"
              title={`Unmitigated ${activeVirgin.ageSessions}D Virgin CPR (${activeVirgin.sessionDateUtc}) acting as ${
                activeVirgin.relation === 'ABOVE'
                  ? 'Overhead Resistance'
                  : activeVirgin.relation === 'BELOW'
                  ? 'Downside Support'
                  : 'Active Price Zone'
              }`}
            >
              <Compass className="w-3 h-3 text-[#38BDF8] shrink-0" />
              <span className="min-w-0 break-words whitespace-normal">
                VIRGIN CPR: {currencyPrefix}{fmt(activeVirgin.cprLow)} – {currencyPrefix}{fmt(activeVirgin.cprHigh)} ({activeVirgin.distancePct.toFixed(2)}% ·{' '}
                {activeVirgin.relation === 'ABOVE'
                  ? 'RES'
                  : activeVirgin.relation === 'BELOW'
                  ? 'SUP'
                  : 'IN'}
                )
              </span>
            </span>
          ) : (
            <span className="badge-delta badge-delta-standby">
              VIRGIN CPR: NONE ACTIVE (3D)
            </span>
          )}
        </div>

        {/* Dynamic Breakout Depth Indicator + Compact 1D Settled Summary */}
        <div className="flex flex-wrap items-center justify-start sm:justify-end gap-1.5 sm:gap-2 min-w-0 w-full sm:w-auto">
          {dailyAnchor && dailyAnchor.prevHigh > 0 && (
            <div
              className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] sm:text-[11px] text-[#94A3B8] tabular-nums whitespace-normal leading-snug max-w-full min-w-0"
              title={`Delta 1D Settled · UTC 00:00${dailyAnchor.source ? ` · ${dailyAnchor.source}` : ''}`}
            >
              <span className="whitespace-nowrap font-semibold text-[#E2E8F0]">1D Settled</span>
              <span className="text-[#64748B]" aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                H: <span className="text-[#E2E8F0]">{currencyPrefix}{fmt(dailyAnchor.prevHigh)}</span>
              </span>
              <span className="text-[#64748B]" aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                L: <span className="text-[#E2E8F0]">{currencyPrefix}{fmt(dailyAnchor.prevLow)}</span>
              </span>
              <span className="text-[#64748B]" aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                C: <span className="text-[#E2E8F0]">{currencyPrefix}{fmt(dailyAnchor.prevClose)}</span>
              </span>
              <span className="text-[#64748B]" aria-hidden="true">·</span>
              <span className="whitespace-nowrap">
                Range: <span className="text-[#E2E8F0]">{currencyPrefix}{fmt(dailyAnchor.range)}</span>
              </span>
            </div>
          )}
          {isShortBreakdown ? (
            <span className="badge-delta badge-delta-danger flex-wrap !whitespace-normal whitespace-normal break-words leading-snug shrink min-w-0 max-w-full rounded-md sm:rounded-full text-left">
              <TrendingDown className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
              <span className="min-w-0 break-words whitespace-normal">
                L4 BREAKDOWN: -{currencyPrefix}{fmt(shortBreakdownDepth)} (-{shortBreakdownPct.toFixed(2)}%)
              </span>
            </span>
          ) : isLongBreakout ? (
            <span className="badge-delta badge-delta-live flex-wrap !whitespace-normal whitespace-normal break-words leading-snug shrink min-w-0 max-w-full rounded-md sm:rounded-full text-left">
              <TrendingUp className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
              <span className="min-w-0 break-words whitespace-normal">
                H4 BREAKOUT: +{currencyPrefix}{fmt(longBreakoutDepth)} (+{longBreakoutPct.toFixed(2)}%)
              </span>
            </span>
          ) : isChopZone ? (
            <span className="badge-delta badge-delta-paper flex-wrap !whitespace-normal whitespace-normal break-words leading-snug shrink min-w-0 max-w-full rounded-md sm:rounded-full text-left">
              <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              <span className="min-w-0 break-words whitespace-normal">RANGE ROTATION: Centered (L3–H3)</span>
            </span>
          ) : (
            <span className="badge-delta badge-delta-armed flex-wrap !whitespace-normal whitespace-normal break-words leading-snug shrink min-w-0 max-w-full rounded-md sm:rounded-full text-left">
              <Target className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
              <span className="min-w-0 break-words whitespace-normal">APPROACHING BREAKOUT ZONE</span>
            </span>
          )}
        </div>
      </div>

      {/* Interactive Horizontal Price-Position Gauge Track */}
      <div className="relative pt-10 sm:pt-9 pb-10 sm:pb-11 px-1">
        {/* Background Track with Color-Coded Structural Zones (L5 to H5) */}
        <div className="h-2 w-full bg-[#060B14] rounded-full relative border border-[#23324B] overflow-hidden">
          {/* Bearish Breakdown Zone (L5 to L4) */}
          <div
            className="absolute top-0 bottom-0 left-0 bg-[#F87171]/35"
            style={{ width: `${l4Percent}%` }}
            title="L4 Breakdown & Expansion Zone"
          />
          {/* Consolidation / Structural Chop Corridor (L3 to H3) */}
          <div
            className="absolute top-0 bottom-0 bg-[#38BDF8]/15"
            style={{ left: `${l3Percent}%`, width: `${Math.max(0, h3Percent - l3Percent)}%` }}
            title="L3-H3 Consolidation Corridor"
          />
          {/* Bullish Breakout Zone (H4 to H5) */}
          <div
            className="absolute top-0 bottom-0 right-0 bg-[#10B981]/35"
            style={{ left: `${h4Percent}%`, width: `${Math.max(0, 100 - h4Percent)}%` }}
            title="H4 Bullish Breakout & Expansion Zone"
          />
          {/* Virgin CPR Magnetic Zone Overlay */}
          {virginTrackOverlay && (
            <div
              className="absolute top-0 bottom-0 bg-[#38BDF8]/35 border-x border-[#38BDF8] z-[5]"
              style={{ left: `${virginTrackOverlay.leftPct}%`, width: `${virginTrackOverlay.widthPct}%` }}
              title={`Virgin CPR Zone: ${currencyPrefix}${fmt(activeVirgin!.cprLow)} – ${currencyPrefix}${fmt(activeVirgin!.cprHigh)}`}
            />
          )}
          {/* Central Pivot Hash Line */}
          <div
            className="absolute top-0 bottom-0 w-[2px] bg-[#38BDF8] z-10"
            style={{ left: `${pivotPercent}%` }}
            title={`Central Pivot: ${currencyPrefix}${fmt(pivot)}`}
          />
        </div>

        {/* Central Pivot Top Marker (Staggered Directly Below LIVE Pill, Label Clamped Inside Bounds) */}
        <div
          className="absolute top-[20px] sm:top-[16px] -translate-x-1/2 flex flex-col items-center pointer-events-none z-10"
          style={{ left: `${pivotBadgeLeftPct}%` }}
        >
          <span className="text-[8.5px] font-bold text-[#38BDF8] bg-[#0E1626] border border-[#38BDF8]/50 px-1.5 py-0.25 rounded whitespace-nowrap">
            P {currencyPrefix}{fmt(pivot)}
          </span>
        </div>

        {/* Key Level Markers Along the Track (BOTTOM Dedicated to S/R Pivot Ladder) */}
        {/* L5 (Far Left Anchor 0%) */}
        <div className="absolute top-[48px] sm:top-[44px] left-0 flex flex-col items-start pointer-events-none z-0">
          <div className="w-[1.5px] h-2.5 sm:h-3 bg-[#F59E0B]/70" />
          <span className="text-[8.5px] sm:text-[9px] font-medium text-[#F59E0B] mt-1 whitespace-nowrap bg-[#0E1626] px-1 sm:px-1.5 py-0.5 rounded border border-[#23324B]">
            L5<span className="hidden sm:inline"> {currencyPrefix}{fmt(l5)}</span>
          </span>
        </div>

        {/* L4 (Breakdown Level) */}
        <div
          className="absolute top-[48px] sm:top-[44px] -translate-x-1/2 flex flex-col items-center pointer-events-none z-10"
          style={{ left: `${l4Percent}%` }}
        >
          <div className="w-[1.5px] h-2.5 sm:h-3 bg-[#F87171]" />
          <span className="text-[8.5px] sm:text-[9.5px] font-bold text-[#F87171] mt-1 whitespace-nowrap bg-[#0E1626] px-1 sm:px-1.5 py-0.5 rounded border border-[#23324B]">
            L4<span className="hidden sm:inline"> {currencyPrefix}{fmt(l4)}</span>
          </span>
        </div>

        {/* L3 (Reversal Floor / SL Level - Staggered if Close to L4) */}
        <div
          className="absolute top-[48px] sm:top-[44px] -translate-x-1/2 flex flex-col items-center pointer-events-none z-0"
          style={{ left: `${l3Percent}%` }}
        >
          <div className={`w-[1px] ${isL3L4Close ? 'h-5 sm:h-6 bg-[#38BDF8]/50' : 'h-2.5 sm:h-3 bg-[#38BDF8]/70'}`} />
          <span className={`text-[8.5px] sm:text-[9px] font-medium text-[#38BDF8] whitespace-nowrap bg-[#0E1626] px-1 sm:px-1.5 py-0.5 rounded border border-[#38BDF8]/40 ${
            isL3L4Close ? 'mt-0.5' : 'mt-1'
          }`}>
            L3<span className="hidden sm:inline"> {currencyPrefix}{fmt(l3)}</span>
          </span>
        </div>

        {/* H3 (Reversal Ceiling / SL Level - Staggered if Close to H4) */}
        <div
          className="absolute top-[48px] sm:top-[44px] -translate-x-1/2 flex flex-col items-center pointer-events-none z-0"
          style={{ left: `${h3Percent}%` }}
        >
          <div className={`w-[1px] ${isH3H4Close ? 'h-5 sm:h-6 bg-[#38BDF8]/50' : 'h-2.5 sm:h-3 bg-[#38BDF8]/70'}`} />
          <span className={`text-[8.5px] sm:text-[9px] font-medium text-[#38BDF8] whitespace-nowrap bg-[#0E1626] px-1 sm:px-1.5 py-0.5 rounded border border-[#38BDF8]/40 ${
            isH3H4Close ? 'mt-0.5' : 'mt-1'
          }`}>
            H3<span className="hidden sm:inline"> {currencyPrefix}{fmt(h3)}</span>
          </span>
        </div>

        {/* H4 (Breakout Level) */}
        <div
          className="absolute top-[48px] sm:top-[44px] -translate-x-1/2 flex flex-col items-center pointer-events-none z-10"
          style={{ left: `${h4Percent}%` }}
        >
          <div className="w-[1.5px] h-2.5 sm:h-3 bg-[#10B981]" />
          <span className="text-[8.5px] sm:text-[9.5px] font-bold text-[#10B981] mt-1 whitespace-nowrap bg-[#0E1626] px-1 sm:px-1.5 py-0.5 rounded border border-[#23324B]">
            H4<span className="hidden sm:inline"> {currencyPrefix}{fmt(h4)}</span>
          </span>
        </div>

        {/* H5 (Far Right Anchor 100%) */}
        <div className="absolute top-[48px] sm:top-[44px] right-0 flex flex-col items-end pointer-events-none z-0">
          <div className="w-[1.5px] h-2.5 sm:h-3 bg-[#F59E0B]/70" />
          <span className="text-[8.5px] sm:text-[9px] font-medium text-[#F59E0B] mt-1 whitespace-nowrap bg-[#0E1626] px-1 sm:px-1.5 py-0.5 rounded border border-[#23324B]">
            H5<span className="hidden sm:inline"> {currencyPrefix}{fmt(h5)}</span>
          </span>
        </div>

        {/* Live Current Price Floating Badge (Clamped Inside Card Edges on Mobile) */}
        <div
          className="absolute top-0 -translate-x-1/2 z-30 pointer-events-none transition-all duration-300 ease-out"
          style={{ left: `${cursorBadgeLeftPct}%` }}
        >
          <div className="px-2 py-0.5 rounded text-[9.5px] sm:text-[10px] font-black tracking-tight bg-[#38BDF8] text-[#082F49] whitespace-nowrap flex items-center gap-1.5 border border-[#38BDF8]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#082F49] shrink-0" />
            <span>LIVE: {currencyPrefix}{fmt(currentPrice)}</span>
          </div>
        </div>

        {/* Exact Live Current Price Cursor Pin & Needle */}
        <div
          className="absolute top-[37px] sm:top-[33px] -translate-x-1/2 z-30 flex flex-col items-center pointer-events-none transition-all duration-300 ease-out"
          style={{ left: `${cursorPinPercent}%` }}
        >
          <div className="w-3.5 h-3.5 rounded-full bg-[#38BDF8] border-2 border-[#E2E8F0] flex items-center justify-center">
            <div className="w-1.5 h-1.5 rounded-full bg-[#082F49]" />
          </div>
          <div className="w-[2px] h-3.5 sm:h-4 bg-[#38BDF8]" />
        </div>
      </div>

      {/* Mobile Compact L5–H5 Price Matrix (< 640px) — Zero Overlap / Zero Clipping */}
      <div className="grid grid-cols-3 gap-1.5 mt-1.5 sm:hidden">
        {mobileLevelGrid.map((lvl) => (
          <div
            key={lvl.code}
            className={`flex items-center justify-between gap-1 px-2 py-1 rounded border text-[10px] tabular-nums min-w-0 ${lvl.borderCls}`}
          >
            <span className={`shrink-0 font-bold ${lvl.textCls}`}>{lvl.code}</span>
            <span className="text-[#E2E8F0] truncate text-right">
              {currencyPrefix}{fmt(lvl.price)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
});

export const CamarillaBreakoutGauge = CamarillaPriceGauge;
export default CamarillaPriceGauge;
