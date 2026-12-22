import React, { useEffect, useRef, useState, useMemo } from 'react';
import * as d3 from 'd3';
import { PortfolioData, ClosedTrade, Position, TradingMode } from '../types';
import { BarChart3, Calendar, Award, Activity } from 'lucide-react';
import {
  buildSynchronized30DayPnlSeries,
  type CalendarTimezoneMode,
  type DailyPnlBucketPoint,
  type InstrumentScopeFilter,
} from '../utils/dailyPnlBucketing';

export type DailyPnlPoint = DailyPnlBucketPoint;

interface DailyPnlChartD3Props {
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

export const DailyPnlChartD3: React.FC<DailyPnlChartD3Props> = ({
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
  const [chartMode, setChartMode] = useState<'COMBINED' | 'BARS' | 'CUMULATIVE'>('COMBINED');
  const [hoveredPoint, setHoveredPoint] = useState<DailyPnlPoint | null>(null);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({ width: 860, height: 270 });

  // Observe container width for responsive D3 rendering
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(320, Math.floor(entry.contentRect.width));
        setDimensions({ width: w, height: 270 });
      }
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  // Synchronized 30-day PnL series bucketed by actual IST/UTC date (YYYY-MM-DD); floating unrealized PnL strictly reserved for TODAY LIVE
  const data: DailyPnlPoint[] = useMemo(() => {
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
  }, [
    portfolio,
    history,
    positions,
    exchangeRate,
    tradingMode,
    isLiveApiAuthenticated,
    timezone,
    historicalPnl,
    instrumentScope,
    symbolFilter,
  ]);

  // 30-Day Institutional Summary Metrics (strictly reconciled to the 30 daily net buckets + live floating uPnL)
  const summary = useMemo(() => {
    const activeDays = data.filter(
      (d) => d.tradesCount > 0 || (d.isToday && (d.openPositionsCount > 0 || Math.abs(d.dailyPnl) > 0.005))
    );
    const winDays = activeDays.filter((d) => d.dailyPnl > 0).length;
    const lossDays = activeDays.filter((d) => d.dailyPnl < 0).length;
    const totalActive = winDays + lossDays;
    // Strictly equal to the sum of the 30 daily net realized buckets + today's live floating uPnL
    const totalNetPnl = data.length > 0 ? data[data.length - 1].cumulativePnl : 0;
    const bestDay = data.reduce((best, cur) => (cur.dailyPnl > best.dailyPnl ? cur : best), data[0]);
    const worstDay = data.reduce((worst, cur) => (cur.dailyPnl < worst.dailyPnl ? cur : worst), data[0]);
    const grossProfit = d3.sum(data.filter((d) => d.dailyPnl > 0), (d) => d.dailyPnl);
    const grossLoss = Math.abs(d3.sum(data.filter((d) => d.dailyPnl < 0), (d) => d.dailyPnl));
    const profitFactor =
      grossLoss > 0 ? +(grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? 99.9 : 0;
    const avgDailyPnl =
      activeDays.length > 0 ? +(d3.mean(activeDays, (d) => d.dailyPnl) || 0).toFixed(2) : 0;
    const winDayRate = totalActive > 0 ? +((winDays / totalActive) * 100).toFixed(1) : 0;

    return {
      winDays,
      lossDays,
      activeSessions: activeDays.length,
      winDayRate,
      totalNetPnl,
      bestDay,
      worstDay,
      profitFactor,
      avgDailyPnl,
    };
  }, [data]);

  // Render D3 SVG Visualization
  useEffect(() => {
    if (!svgRef.current || data.length === 0) return;

    const svg = d3.select(svgRef.current);
    svg.selectAll('*').remove();

    const { width, height } = dimensions;
    const margin = { top: 20, right: 56, bottom: 32, left: 64 };
    const innerWidth = Math.max(100, width - margin.left - margin.right);
    const innerHeight = Math.max(80, height - margin.top - margin.bottom);

    const defs = svg.append('defs');

    // Positive Bar Gradient (Emerald)
    const posGrad = defs
      .append('linearGradient')
      .attr('id', 'd3-pnl-pos-grad')
      .attr('x1', '0%')
      .attr('y1', '0%')
      .attr('x2', '0%')
      .attr('y2', '100%');
    posGrad.append('stop').attr('offset', '0%').attr('stop-color', '#10B981').attr('stop-opacity', 0.92);
    posGrad.append('stop').attr('offset', '100%').attr('stop-color', '#064E3B').attr('stop-opacity', 0.5);

    // Negative Bar Gradient (Soft Coral)
    const negGrad = defs
      .append('linearGradient')
      .attr('id', 'd3-pnl-neg-grad')
      .attr('x1', '0%')
      .attr('y1', '0%')
      .attr('x2', '0%')
      .attr('y2', '100%');
    negGrad.append('stop').attr('offset', '0%').attr('stop-color', '#7F1D1D').attr('stop-opacity', 0.5);
    negGrad.append('stop').attr('offset', '100%').attr('stop-color', '#F87171').attr('stop-opacity', 0.92);

    // Cumulative Area Gradient (Sky Cyan)
    const cumAreaGrad = defs
      .append('linearGradient')
      .attr('id', 'd3-cum-area-grad')
      .attr('x1', '0%')
      .attr('y1', '0%')
      .attr('x2', '0%')
      .attr('y2', '100%');
    cumAreaGrad.append('stop').attr('offset', '0%').attr('stop-color', '#38BDF8').attr('stop-opacity', 0.22);
    cumAreaGrad.append('stop').attr('offset', '100%').attr('stop-color', '#38BDF8').attr('stop-opacity', 0.0);

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    // Scales
    const xScale = d3
      .scaleBand<string>()
      .domain(data.map((d) => d.shortDate))
      .range([0, innerWidth])
      .padding(0.26);

    const minDaily = d3.min(data, (d) => d.dailyPnl) ?? 0;
    const maxDaily = d3.max(data, (d) => d.dailyPnl) ?? 0;
    const maxAbsDaily = Math.max(Math.abs(minDaily), Math.abs(maxDaily), 10);
    const yPadDaily = maxAbsDaily * 0.18;

    const yScaleDaily = d3
      .scaleLinear()
      .domain([Math.min(0, minDaily - yPadDaily), Math.max(0, maxDaily + yPadDaily)])
      .nice()
      .range([innerHeight, 0]);

    const minCum = d3.min(data, (d) => d.cumulativePnl) ?? 0;
    const maxCum = d3.max(data, (d) => d.cumulativePnl) ?? 0;
    const cumSpan = Math.max(maxCum - minCum, 20);
    const cumPad = cumSpan * 0.18;

    const yScaleCum = d3
      .scaleLinear()
      .domain([Math.min(0, minCum - cumPad * 0.5), Math.max(0, maxCum + cumPad)])
      .nice()
      .range([innerHeight, 0]);

    const primaryYScale = chartMode === 'CUMULATIVE' ? yScaleCum : yScaleDaily;

    // Horizontal Grid Lines
    const yTicks = primaryYScale.ticks(5);
    g.append('g')
      .attr('class', 'grid-lines')
      .selectAll('line')
      .data(yTicks)
      .join('line')
      .attr('x1', 0)
      .attr('x2', innerWidth)
      .attr('y1', (d) => primaryYScale(d))
      .attr('y2', (d) => primaryYScale(d))
      .attr('stroke', '#23324B')
      .attr('stroke-dasharray', '3,3')
      .attr('stroke-width', 1);

    // Zero Baseline Reference Line
    const zeroY = primaryYScale(0);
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

    // 1. Render Daily PnL Bars (in COMBINED or BARS mode)
    if (chartMode === 'COMBINED' || chartMode === 'BARS') {
      const zeroLineY = yScaleDaily(0);
      g.append('g')
        .selectAll('rect.pnl-bar')
        .data(data)
        .join('rect')
        .attr('class', 'pnl-bar')
        .attr('x', (d) => xScale(d.shortDate) || 0)
        .attr('width', xScale.bandwidth())
        .attr('y', (d) => (d.dailyPnl >= 0 ? yScaleDaily(d.dailyPnl) : zeroLineY))
        .attr('height', (d) => Math.max(2, Math.abs(yScaleDaily(d.dailyPnl) - zeroLineY)))
        .attr('rx', 2.5)
        .attr('fill', (d) =>
          d.dailyPnl > 0
            ? 'url(#d3-pnl-pos-grad)'
            : d.dailyPnl < 0
            ? 'url(#d3-pnl-neg-grad)'
            : '#64748B'
        )
        .attr('stroke', (d) => (d.dailyPnl > 0 ? '#10B981' : d.dailyPnl < 0 ? '#F87171' : '#64748B'))
        .attr('stroke-width', 0.8);
    }

    // 2. Render Cumulative PnL Line & Area (in COMBINED or CUMULATIVE mode)
    if (chartMode === 'COMBINED' || chartMode === 'CUMULATIVE') {
      const activeCumScale = chartMode === 'CUMULATIVE' ? yScaleCum : yScaleCum;

      if (chartMode === 'CUMULATIVE') {
        const areaGenerator = d3
          .area<DailyPnlPoint>()
          .x((d) => (xScale(d.shortDate) || 0) + xScale.bandwidth() / 2)
          .y0(innerHeight)
          .y1((d) => activeCumScale(d.cumulativePnl))
          .curve(d3.curveMonotoneX);

        g.append('path')
          .datum(data)
          .attr('fill', 'url(#d3-cum-area-grad)')
          .attr('d', areaGenerator);
      }

      const lineGenerator = d3
        .line<DailyPnlPoint>()
        .x((d) => (xScale(d.shortDate) || 0) + xScale.bandwidth() / 2)
        .y((d) => activeCumScale(d.cumulativePnl))
        .curve(d3.curveMonotoneX);

      g.append('path')
        .datum(data)
        .attr('fill', 'none')
        .attr('stroke', '#38BDF8')
        .attr('stroke-width', 2.2)
        .attr('d', lineGenerator);

      // Data nodes on cumulative curve
      g.append('g')
        .selectAll('circle.cum-node')
        .data(data)
        .join('circle')
        .attr('class', 'cum-node')
        .attr('cx', (d) => (xScale(d.shortDate) || 0) + xScale.bandwidth() / 2)
        .attr('cy', (d) => activeCumScale(d.cumulativePnl))
        .attr('r', (_d, idx) => (idx === data.length - 1 ? 4 : 2.2))
        .attr('fill', (_d, idx) => (idx === data.length - 1 ? '#38BDF8' : '#060B14'))
        .attr('stroke', '#38BDF8')
        .attr('stroke-width', 1.6);
    }

    // X-Axis (show every 4th date label so it stays crisp)
    const tickDates = data.filter((_, i) => i % 4 === 0 || i === data.length - 1).map((d) => d.shortDate);
    const xAxis = d3.axisBottom(xScale).tickValues(tickDates).tickSizeOuter(0);

    const xAxisGroup = g
      .append('g')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(xAxis);

    xAxisGroup.select('.domain').attr('stroke', '#23324B');
    xAxisGroup.selectAll('line').attr('stroke', '#23324B');
    xAxisGroup
      .selectAll('text')
      .attr('fill', '#94A3B8')
      .attr('font-size', '10px')
      .attr('font-family', 'JetBrains Mono, monospace');

    // Left Y-Axis (Daily PnL or Cumulative PnL)
    const formatVal = (val: d3.NumberValue) => {
      const n = Number(val);
      const sign = n > 0 ? '+' : n < 0 ? '-' : '';
      const abs = Math.abs(n);
      if (abs >= 1000) return `${sign}${currencyPrefix}${(abs / 1000).toFixed(1)}k`;
      return `${sign}${currencyPrefix}${abs.toFixed(0)}`;
    };

    const leftAxis = d3.axisLeft(primaryYScale).ticks(5).tickFormat(formatVal);
    const leftAxisGroup = g.append('g').call(leftAxis);
    leftAxisGroup.select('.domain').remove();
    leftAxisGroup.selectAll('line').remove();
    leftAxisGroup
      .selectAll('text')
      .attr('fill', '#94A3B8')
      .attr('font-size', '10px')
      .attr('font-family', 'JetBrains Mono, monospace');

    // Right Y-Axis (Cumulative Equity Scale when in COMBINED mode)
    if (chartMode === 'COMBINED') {
      const rightAxis = d3.axisRight(yScaleCum).ticks(5).tickFormat(formatVal);
      const rightAxisGroup = g.append('g').attr('transform', `translate(${innerWidth},0)`).call(rightAxis);
      rightAxisGroup.select('.domain').remove();
      rightAxisGroup.selectAll('line').remove();
      rightAxisGroup
        .selectAll('text')
        .attr('fill', '#38BDF8')
        .attr('font-size', '10px')
        .attr('font-family', 'JetBrains Mono, monospace');
    }

    // Interactive Crosshair Guide Line
    const hoverLine = g
      .append('line')
      .attr('y1', 0)
      .attr('y2', innerHeight)
      .attr('stroke', '#94A3B8')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .style('opacity', 0)
      .style('pointer-events', 'none');

    // Invisible Hover Hit Columns for each day
    g.append('g')
      .selectAll('rect.hit-zone')
      .data(data)
      .join('rect')
      .attr('class', 'hit-zone')
      .attr('x', (d) => xScale(d.shortDate) || 0)
      .attr('y', 0)
      .attr('width', xScale.bandwidth())
      .attr('height', innerHeight)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair')
      .on('mouseenter', (_event, d) => {
        const cx = (xScale(d.shortDate) || 0) + xScale.bandwidth() / 2;
        hoverLine.attr('x1', cx).attr('x2', cx).style('opacity', 1);
        setHoveredPoint(d);
      })
      .on('mouseleave', () => {
        hoverLine.style('opacity', 0);
        setHoveredPoint(null);
      });
  }, [data, dimensions, chartMode, currencyPrefix]);

  const activePoint = hoveredPoint || data[data.length - 1];

  return (
    <div className="panel-delta p-4 space-y-3.5">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-3 border-b border-[#23324B]">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-md bg-[#0E1626] border border-[#23324B] flex items-center justify-center shrink-0">
            <BarChart3 className="w-4 h-4 text-[#10B981]" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="panel-delta-title text-[#E2E8F0]">
                30-Day Daily P&amp;L Performance &amp; Cumulative Curve
              </h2>
              <span className="badge-delta badge-delta-armed font-mono-numbers">
                D3 QUANT TELEMETRY
              </span>
            </div>
            <p className="text-[11px] text-[#94A3B8] mt-0.5">
              Daily realised + floating net PnL distribution (bars) overlaid with 30-day compounding equity trajectory
            </p>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="flex items-center gap-1.5 self-start lg:self-center">
          <div className="flex items-center gap-1 p-1 bg-[#060B14] border border-[#23324B] rounded-md">
            <button
              onClick={() => setChartMode('COMBINED')}
              className={`btn-delta-sm ${
                chartMode === 'COMBINED'
                  ? 'btn-primary'
                  : 'btn-secondary'
              }`}
            >
              Combined Overlay
            </button>
            <button
              onClick={() => setChartMode('BARS')}
              className={`btn-delta-sm ${
                chartMode === 'BARS'
                  ? 'btn-primary'
                  : 'btn-secondary'
              }`}
            >
              Daily Bars
            </button>
            <button
              onClick={() => setChartMode('CUMULATIVE')}
              className={`btn-delta-sm ${
                chartMode === 'CUMULATIVE'
                  ? 'btn-toggle-active'
                  : 'btn-secondary'
              }`}
            >
              Cumulative Curve
            </button>
          </div>
        </div>
      </div>

      {/* 30-Day Analytics Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 font-mono-numbers">
        <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
          <span className="text-[10px] text-[#94A3B8] uppercase block">30D Cumulative Net PnL</span>
          <span
            className={`text-sm font-bold mt-0.5 block ${
              (summary.totalNetPnl || 0) > 0
                ? 'text-[#10B981]'
                : (summary.totalNetPnl || 0) < 0
                ? 'text-[#F87171]'
                : 'text-[#E2E8F0]'
            }`}
          >
            {(summary.totalNetPnl || 0) > 0 ? '+' : (summary.totalNetPnl || 0) < 0 ? '-' : ''}
            {currencyPrefix}
            {Math.abs(summary.totalNetPnl || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>

        <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
          <span className="text-[10px] text-[#94A3B8] uppercase block">Profitable Days</span>
          <span className="text-sm font-bold text-[#E2E8F0] mt-0.5 block">
            {summary.winDays}W / {summary.lossDays}L{' '}
            <span className="text-xs text-[#10B981]">({summary.winDayRate}%)</span>
          </span>
        </div>

        <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
          <span className="text-[10px] text-[#94A3B8] uppercase block">Best Session ({summary.bestDay?.shortDate})</span>
          <span
            className={`text-sm font-bold mt-0.5 block ${
              (summary.bestDay?.dailyPnl || 0) > 0
                ? 'text-[#10B981]'
                : (summary.bestDay?.dailyPnl || 0) < 0
                ? 'text-[#F87171]'
                : 'text-[#E2E8F0]'
            }`}
          >
            {(summary.bestDay?.dailyPnl || 0) > 0 ? '+' : (summary.bestDay?.dailyPnl || 0) < 0 ? '-' : ''}
            {currencyPrefix}
            {Math.abs(summary.bestDay?.dailyPnl || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>

        <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
          <span className="text-[10px] text-[#94A3B8] uppercase block">Max Daily Drawdown ({summary.worstDay?.shortDate})</span>
          <span
            className={`text-sm font-bold mt-0.5 block ${
              (summary.worstDay?.dailyPnl || 0) > 0
                ? 'text-[#10B981]'
                : (summary.worstDay?.dailyPnl || 0) < 0
                ? 'text-[#F87171]'
                : 'text-[#E2E8F0]'
            }`}
          >
            {(summary.worstDay?.dailyPnl || 0) > 0 ? '+' : (summary.worstDay?.dailyPnl || 0) < 0 ? '-' : ''}
            {currencyPrefix}
            {Math.abs(summary.worstDay?.dailyPnl || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>

        <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md col-span-2 sm:col-span-1">
          <span className="text-[10px] text-[#94A3B8] uppercase block">Profit Factor · Avg Active Day</span>
          <span className="text-sm font-bold text-[#E2E8F0] mt-0.5 block">
            {summary.profitFactor >= 99 ? 'MAX' : `${summary.profitFactor}x`} ·{' '}
            <span
              className={
                summary.avgDailyPnl > 0
                  ? 'text-[#10B981]'
                  : summary.avgDailyPnl < 0
                  ? 'text-[#F87171]'
                  : 'text-[#E2E8F0]'
              }
            >
              {summary.avgDailyPnl > 0 ? '+' : summary.avgDailyPnl < 0 ? '-' : ''}
              {currencyPrefix}
              {Math.abs(summary.avgDailyPnl).toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
          </span>
        </div>
      </div>

      {/* Interactive Hover Inspection HUD Bar */}
      {activePoint && (
        <div className="px-3 py-2 bg-[#060B14] border border-[#23324B] rounded-md flex flex-wrap items-center justify-between gap-2 text-xs font-mono-numbers">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 text-[#E2E8F0] font-semibold">
              <Calendar className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>{activePoint.dateStr}</span>
              <span className="text-[10px] text-[#64748B]">({timezone})</span>
              {activePoint.isToday ? (
                <span className="badge-delta badge-delta-live">TODAY LIVE</span>
              ) : (
                <span className="badge-delta badge-delta-armed">REALIZED</span>
              )}
            </span>
            <span className="text-[#23324B]">|</span>
            <span>
              {activePoint.isToday ? 'Net PnL:' : 'Realized PnL:'}{' '}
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
                })}{' '}
                ({activePoint.dailyPnlPct > 0 ? '+' : activePoint.dailyPnlPct < 0 ? '-' : ''}
                {Math.abs(activePoint.dailyPnlPct)}%)
              </strong>
            </span>
            {activePoint.isToday && (activePoint.openPositionsCount > 0 || Math.abs(activePoint.unrealizedPnl) > 0) && (
              <>
                <span className="text-[#23324B]">|</span>
                <span className="text-[11px] text-[#F59E0B]">
                  Floating:{' '}
                  <strong
                    className={
                      activePoint.unrealizedPnl > 0
                        ? 'text-[#10B981]'
                        : activePoint.unrealizedPnl < 0
                        ? 'text-[#F87171]'
                        : 'text-[#E2E8F0]'
                    }
                  >
                    {activePoint.openPositionsCount}P {activePoint.unrealizedPnl > 0 ? '+' : activePoint.unrealizedPnl < 0 ? '-' : ''}
                    {currencyPrefix}
                    {Math.abs(activePoint.unrealizedPnl).toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </strong>
                </span>
              </>
            )}
            <span className="text-[#23324B]">|</span>
            <span>
              30D Cumulative:{' '}
              <strong
                className={
                  activePoint.cumulativePnl > 0
                    ? 'text-[#10B981]'
                    : activePoint.cumulativePnl < 0
                    ? 'text-[#F87171]'
                    : 'text-[#E2E8F0]'
                }
              >
                {activePoint.cumulativePnl > 0 ? '+' : activePoint.cumulativePnl < 0 ? '-' : ''}
                {currencyPrefix}
                {Math.abs(activePoint.cumulativePnl).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-[#94A3B8]">
            <span className="flex items-center gap-1">
              <Activity className="w-3 h-3 text-[#10B981]" />
              <span>
                {activePoint.tradesCount} Fills ({activePoint.wins}W/{activePoint.losses}L · {activePoint.winRate}% WR)
              </span>
            </span>
            <span className="hidden md:flex items-center gap-1 text-[#E2E8F0]">
              <Award className="w-3 h-3 text-[#F59E0B]" />
              <span>Lead: {activePoint.topStrategy}</span>
            </span>
          </div>
        </div>
      )}

      {/* D3 SVG Canvas Container */}
      <div ref={containerRef} className="w-full overflow-hidden">
        <svg
          ref={svgRef}
          width={dimensions.width}
          height={dimensions.height}
          className="w-full block select-none overflow-visible"
        />
      </div>

      {/* Legend Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[#94A3B8] border-t border-[#23324B]">
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-[#10B981] inline-block" />
            <span>Profitable Session</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-[#F87171] inline-block" />
            <span>Drawdown Session</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-[#38BDF8] inline-block" />
            <span className="text-[#38BDF8]">Cumulative 30D Equity Curve (Right Axis)</span>
          </span>
        </div>
        <span className="font-mono-numbers text-[10px] text-[#64748B]">
          Hover over any session bar to inspect granular execution metrics
        </span>
      </div>
    </div>
  );
};
