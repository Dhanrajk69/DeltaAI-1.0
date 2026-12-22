import React, { useEffect, useRef, useState, useMemo } from 'react';
import * as d3 from 'd3';
import { PortfolioData, ClosedTrade, Position, TradingMode } from '../types';
import { TrendingUp, TrendingDown, Calendar, Activity, Zap } from 'lucide-react';
import {
  buildSynchronized30DayPnlSeries,
  type CalendarTimezoneMode,
  type DailyPnlBucketPoint,
  type InstrumentScopeFilter,
} from '../utils/dailyPnlBucketing';

interface CumulativePnlLineChartD3Props {
  portfolio: PortfolioData;
  history: ClosedTrade[];
  positions?: Position[];
  currencyPrefix: string;
  exchangeRate: number;
  tradingMode?: TradingMode;
  isLiveApiAuthenticated?: boolean;
  timezone?: CalendarTimezoneMode;
  historicalPnl?: any;
  instrumentScope?: InstrumentScopeFilter;
  symbolFilter?: string;
}

export const CumulativePnlLineChartD3: React.FC<CumulativePnlLineChartD3Props> = ({
  portfolio,
  history,
  positions = [],
  currencyPrefix,
  exchangeRate,
  tradingMode = 'PAPER',
  isLiveApiAuthenticated = false,
  timezone = 'IST',
  historicalPnl,
  instrumentScope = 'ALL',
  symbolFilter = 'ALL',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoveredPoint, setHoveredPoint] = useState<DailyPnlBucketPoint | null>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({ width: 860, height: 260 });

  // Responsive width observer
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.floor(entry.contentRect.width));
        setDimensions({ width: w, height: 260 });
      }
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  // 30-Day Synchronized PnL Series
  const data: DailyPnlBucketPoint[] = useMemo(() => {
    return buildSynchronized30DayPnlSeries({
      portfolio,
      history,
      positions,
      exchangeRate,
      tradingMode,
      isLiveApiAuthenticated,
      days: 30,
      timezone,
      historicalPnl,
      instrumentScope,
      symbolFilter,
    });
  }, [portfolio, history, positions, exchangeRate, tradingMode, isLiveApiAuthenticated, timezone, historicalPnl, instrumentScope, symbolFilter]);

  // Summary Metrics
  const summary = useMemo(() => {
    const totalNetPnl = data.length > 0 ? data[data.length - 1].cumulativePnl : 0;
    const peakCum = d3.max(data, (d) => d.cumulativePnl) ?? 0;
    const troughCum = d3.min(data, (d) => d.cumulativePnl) ?? 0;
    const activeDays = data.filter(
      (d) => d.tradesCount > 0 || (d.isToday && (d.openPositionsCount > 0 || Math.abs(d.dailyPnl) > 0.005))
    );
    const winDays = activeDays.filter((d) => d.dailyPnl > 0).length;
    const lossDays = activeDays.filter((d) => d.dailyPnl < 0).length;
    const winRate = activeDays.length > 0 ? +((winDays / activeDays.length) * 100).toFixed(1) : 0;

    return {
      totalNetPnl,
      peakCum,
      troughCum,
      activeDaysCount: activeDays.length,
      winRate,
    };
  }, [data]);

  // Render D3 Line Chart
  useEffect(() => {
    if (!svgRef.current || data.length === 0) return;

    const svg = d3.select(svgRef.current);
    svg.selectAll('*').remove();

    const { width, height } = dimensions;
    const margin = { top: 20, right: 40, bottom: 30, left: 60 };
    const innerWidth = Math.max(100, width - margin.left - margin.right);
    const innerHeight = Math.max(80, height - margin.top - margin.bottom);

    const defs = svg.append('defs');

    // Area Gradient (Sky Cyan)
    const areaGrad = defs
      .append('linearGradient')
      .attr('id', 'd3-cum-line-area-grad')
      .attr('x1', '0%')
      .attr('y1', '0%')
      .attr('x2', '0%')
      .attr('y2', '100%');
    areaGrad.append('stop').attr('offset', '0%').attr('stop-color', '#38BDF8').attr('stop-opacity', 0.24);
    areaGrad.append('stop').attr('offset', '100%').attr('stop-color', '#38BDF8').attr('stop-opacity', 0.0);

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    // X Scale (Time / Date)
    const xScale = d3
      .scalePoint<string>()
      .domain(data.map((d) => d.shortDate))
      .range([0, innerWidth])
      .padding(0.5);

    // Y Scale (Cumulative PnL)
    const minCum = d3.min(data, (d) => d.cumulativePnl) ?? 0;
    const maxCum = d3.max(data, (d) => d.cumulativePnl) ?? 0;
    const span = Math.max(Math.abs(maxCum - minCum), 20);
    const pad = span * 0.2;

    const yScale = d3
      .scaleLinear()
      .domain([Math.min(0, minCum - pad * 0.5), Math.max(0, maxCum + pad)])
      .nice()
      .range([innerHeight, 0]);

    // Horizontal Grid lines
    const yTicks = yScale.ticks(5);
    g.append('g')
      .attr('class', 'grid')
      .selectAll('line')
      .data(yTicks)
      .join('line')
      .attr('x1', 0)
      .attr('x2', innerWidth)
      .attr('y1', (d) => yScale(d))
      .attr('y2', (d) => yScale(d))
      .attr('stroke', '#23324B')
      .attr('stroke-dasharray', '3,3')
      .attr('stroke-width', 1);

    // Zero Baseline
    const zeroY = yScale(0);
    if (zeroY >= 0 && zeroY <= innerHeight) {
      g.append('line')
        .attr('x1', 0)
        .attr('x2', innerWidth)
        .attr('y1', zeroY)
        .attr('y2', zeroY)
        .attr('stroke', '#64748B')
        .attr('stroke-width', 1.2)
        .attr('stroke-dasharray', '4,2');
    }

    // Area Generator
    const areaGen = d3
      .area<DailyPnlBucketPoint>()
      .x((d) => xScale(d.shortDate) || 0)
      .y0(innerHeight)
      .y1((d) => yScale(d.cumulativePnl))
      .curve(d3.curveMonotoneX);

    g.append('path')
      .datum(data)
      .attr('fill', 'url(#d3-cum-line-area-grad)')
      .attr('d', areaGen);

    // Line Generator
    const lineGen = d3
      .line<DailyPnlBucketPoint>()
      .x((d) => xScale(d.shortDate) || 0)
      .y((d) => yScale(d.cumulativePnl))
      .curve(d3.curveMonotoneX);

    g.append('path')
      .datum(data)
      .attr('fill', 'none')
      .attr('stroke', '#38BDF8')
      .attr('stroke-width', 2.5)
      .attr('d', lineGen);

    // Data points on line
    g.append('g')
      .selectAll('circle')
      .data(data)
      .join('circle')
      .attr('cx', (d) => xScale(d.shortDate) || 0)
      .attr('cy', (d) => yScale(d.cumulativePnl))
      .attr('r', (_d, idx) => (idx === data.length - 1 ? 4.5 : 2.5))
      .attr('fill', (_d, idx) => (idx === data.length - 1 ? '#38BDF8' : '#060B14'))
      .attr('stroke', '#38BDF8')
      .attr('stroke-width', 1.5);

    // X Axis
    const tickDates = data.filter((_, i) => i % 5 === 0 || i === data.length - 1).map((d) => d.shortDate);
    const xAxis = d3.axisBottom(xScale).tickValues(tickDates).tickSizeOuter(0);
    const xAxisGroup = g.append('g').attr('transform', `translate(0,${innerHeight})`).call(xAxis);

    xAxisGroup.select('.domain').attr('stroke', '#23324B');
    xAxisGroup.selectAll('line').attr('stroke', '#23324B');
    xAxisGroup
      .selectAll('text')
      .attr('fill', '#94A3B8')
      .attr('font-size', '10px')
      .attr('font-family', 'JetBrains Mono, monospace');

    // Y Axis
    const formatY = (val: d3.NumberValue) => {
      const n = Number(val);
      const sign = n > 0 ? '+' : n < 0 ? '-' : '';
      const abs = Math.abs(n);
      if (abs >= 1000) return `${sign}${currencyPrefix}${(abs / 1000).toFixed(1)}k`;
      return `${sign}${currencyPrefix}${abs.toFixed(0)}`;
    };

    const yAxis = d3.axisLeft(yScale).ticks(5).tickFormat(formatY);
    const yAxisGroup = g.append('g').call(yAxis);
    yAxisGroup.select('.domain').remove();
    yAxisGroup.selectAll('line').remove();
    yAxisGroup
      .selectAll('text')
      .attr('fill', '#94A3B8')
      .attr('font-size', '10px')
      .attr('font-family', 'JetBrains Mono, monospace');

    // Crosshair Guide Line
    const guideLine = g
      .append('line')
      .attr('y1', 0)
      .attr('y2', innerHeight)
      .attr('stroke', '#94A3B8')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .style('opacity', 0)
      .style('pointer-events', 'none');

    // Interactive Hover Overlay
    const overlay = g
      .append('rect')
      .attr('width', innerWidth)
      .attr('height', innerHeight)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair');

    overlay.on('mousemove', (event) => {
      const [mx] = d3.pointer(event);
      let closest: DailyPnlBucketPoint = data[0];
      let minDist = Infinity;
      for (const d of data) {
        const cx = xScale(d.shortDate) || 0;
        const dist = Math.abs(cx - mx);
        if (dist < minDist) {
          minDist = dist;
          closest = d;
        }
      }
      if (closest) {
        const cx = xScale(closest.shortDate) || 0;
        guideLine.attr('x1', cx).attr('x2', cx).style('opacity', 1);
        setHoveredPoint(closest);
      }
    });

    overlay.on('mouseleave', () => {
      guideLine.style('opacity', 0);
      setHoveredPoint(null);
    });
  }, [data, dimensions, currencyPrefix]);

  const activePoint = hoveredPoint || data[data.length - 1];

  return (
    <div className="panel-delta p-4 space-y-3.5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#23324B]">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-md bg-[#1B283E] border border-[#38BDF8]/40 flex items-center justify-center shrink-0">
            <TrendingUp className="w-4 h-4 text-[#38BDF8]" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="panel-delta-title text-[#E2E8F0]">
                30-Day Cumulative Daily P&amp;L Progression (D3 Line Chart)
              </h2>
              <span className="badge-delta badge-delta-armed font-mono-numbers">
                D3 VECTOR CURVE
              </span>
            </div>
            <p className="text-[11px] text-[#94A3B8] mt-0.5">
              Continuous vector line progression tracking cumulative equity trajectory over the last 30 trading sessions
            </p>
          </div>
        </div>

        {/* Quick Stats Pill */}
        <div className="flex items-center gap-3 px-3 py-1.5 bg-[#060B14] border border-[#23324B] rounded-md font-mono-numbers text-xs">
          <span className="text-[#94A3B8]">Net 30D PnL:</span>
          <span
            className={`font-bold ${
              summary.totalNetPnl > 0
                ? 'text-[#10B981]'
                : summary.totalNetPnl < 0
                ? 'text-[#F87171]'
                : 'text-[#E2E8F0]'
            }`}
          >
            {summary.totalNetPnl > 0 ? '+' : summary.totalNetPnl < 0 ? '-' : ''}
            {currencyPrefix}
            {Math.abs(summary.totalNetPnl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>
      </div>

      {/* Hover Inspection HUD */}
      {activePoint && (
        <div className="px-3 py-2 bg-[#060B14] border border-[#23324B] rounded-md flex flex-wrap items-center justify-between gap-2 text-xs font-mono-numbers">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 text-[#E2E8F0] font-semibold">
              <Calendar className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>{activePoint.dateStr}</span>
              <span className="text-[10px] text-[#64748B]">({timezone})</span>
              {activePoint.isToday && <span className="badge-delta badge-delta-live">TODAY</span>}
            </span>
            <span className="text-[#23324B]">|</span>
            <span>
              Cumulative PnL:{' '}
              <strong
                className={`font-bold ${
                  activePoint.cumulativePnl > 0
                    ? 'text-[#10B981]'
                    : activePoint.cumulativePnl < 0
                    ? 'text-[#F87171]'
                    : 'text-[#E2E8F0]'
                }`}
              >
                {activePoint.cumulativePnl > 0 ? '+' : activePoint.cumulativePnl < 0 ? '-' : ''}
                {currencyPrefix}
                {Math.abs(activePoint.cumulativePnl).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </strong>
            </span>
            <span className="text-[#23324B]">|</span>
            <span>
              Daily Session PnL:{' '}
              <strong
                className={
                  activePoint.dailyPnl > 0
                    ? 'text-[#10B981]'
                    : activePoint.dailyPnl < 0
                    ? 'text-[#F87171]'
                    : 'text-[#E2E8F0]'
                }
              >
                {activePoint.dailyPnl > 0 ? '+' : activePoint.dailyPnl < 0 ? '-' : ''}
                {currencyPrefix}
                {Math.abs(activePoint.dailyPnl).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-[#94A3B8]">
            <span className="flex items-center gap-1">
              <Activity className="w-3 h-3 text-[#38BDF8]" />
              <span>
                {activePoint.tradesCount} Fills ({activePoint.wins}W/{activePoint.losses}L
                {activePoint.breakeven > 0 ? `/${activePoint.breakeven}BE` : ''} · {activePoint.winRate}% WR)
              </span>
            </span>
          </div>
        </div>
      )}

      {/* SVG Canvas */}
      <div ref={containerRef} className="w-full overflow-hidden">
        <svg
          ref={svgRef}
          width={dimensions.width}
          height={dimensions.height}
          className="w-full block select-none overflow-visible"
        />
      </div>

      {/* Footer Info */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[#94A3B8] border-t border-[#23324B]">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-[#38BDF8] inline-block" />
            <span className="text-[#38BDF8]">Cumulative Progression Line</span>
          </span>
          <span className="text-[#64748B]">·</span>
          <span>Peak: {currencyPrefix}{summary.peakCum.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          <span className="text-[#64748B]">·</span>
          <span>Trough: {currencyPrefix}{summary.troughCum.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
        </div>
        <span className="font-mono-numbers text-[10px] text-[#64748B]">
          Interactive D3 Vector Curve with Monotone Interpolation
        </span>
      </div>
    </div>
  );
};
