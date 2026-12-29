import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { RefreshCw, Play, TrendingUp, TrendingDown, BarChart2, Clock, AlertTriangle } from 'lucide-react';
import type { BacktestSummary } from './DeltaHistoricalBacktester';
import { authFetch } from '../services/firebaseClient';

interface PaSniperPerformancePanelProps {
  defaultSymbol?: string;
  exchangeRate?: number;
}

interface StrategyMetricRow {
  strategyId: string;
  mode: 'PAPER' | 'LIVE';
  totalSignals: number;
  confirmedSignals: number;
  rejectedSignals: number;
  executedTrades: number;
  duplicateAttemptsBlocked: number;
  avgSignalToOrderLatencyMs: number | null;
  orderRejectionRatePct: number;
  avgSlippagePct: number;
  totalFeesUsd: number;
  netPnlUsd: number;
  profitFactor: number | null;
  maxDrawdownUsd: number;
  expectancyUsd: number;
}

const SYMBOLS = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'DOGEUSD', 'AVAXUSD'] as const;
const TIMEFRAMES = ['5m', '15m'] as const;
const DATE_RANGES = [7, 14, 30, 90] as const;

function isPaSniperTrade(t: any): boolean {
  const raw = String(t?.strategyId || t?.strategy || t?.strategyMode || '').toUpperCase();
  if (!raw) return false;
  return (
    raw.includes('PA_SNIPER') ||
    raw.includes('PA SNIPER') ||
    raw.includes('CAMARILLA_SNAPBACK_25') ||
    raw.includes('SNAPBACK_25') ||
    raw.includes('$25')
  );
}

function getTradePnlUsd(t: any): number {
  const v = Number(t?.realisedPnl ?? t?.realized_pnl ?? t?.realizedPnl ?? t?.pnlUsd ?? 0);
  return Number.isFinite(v) ? v : 0;
}

function fmtUsd(val: number, showSign = false): string {
  const sign = showSign && val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export const PaSniperPerformancePanel: React.FC<PaSniperPerformancePanelProps> = ({
  defaultSymbol = 'BTCUSD',
  exchangeRate = 89,
}) => {
  const [activeTab, setActiveTab] = useState<'PAPER' | 'BACKTEST'>('PAPER');

  // Live Paper Results state
  const [paperMetric, setPaperMetric] = useState<StrategyMetricRow | null>(null);
  const [paperTrades, setPaperTrades] = useState<any[]>([]);
  const [loadingPaper, setLoadingPaper] = useState<boolean>(false);
  const [paperError, setPaperError] = useState<string | null>(null);
  const [lastPaperSyncMs, setLastPaperSyncMs] = useState<number | null>(null);

  // Backtest state
  const [symbol, setSymbol] = useState<string>(
    SYMBOLS.includes(defaultSymbol.toUpperCase() as any) ? defaultSymbol.toUpperCase() : 'BTCUSD'
  );
  const [timeframe, setTimeframe] = useState<'5m' | '15m'>('5m');
  const [days, setDays] = useState<number>(14);
  const [initialCapitalUsd, setInitialCapitalUsd] = useState<number>(1000);
  const [leverage, setLeverage] = useState<number>(10);
  const [runningBt, setRunningBt] = useState<boolean>(false);
  const [btError, setBtError] = useState<string | null>(null);
  const [btSummary, setBtSummary] = useState<BacktestSummary | null>(null);

  const loadPaperResults = useCallback(async () => {
    setLoadingPaper(true);
    setPaperError(null);
    try {
      const [metricsRes, tradesRes] = await Promise.all([
        authFetch(`/api/diagnostics/strategy-metrics?mode=PAPER&_t=${Date.now()}`, { cache: 'no-store' }),
        authFetch(`/api/trades?mode=PAPER&_t=${Date.now()}`, { cache: 'no-store' }),
      ]);

      if (!metricsRes.ok) {
        throw new Error(`Metrics request failed (${metricsRes.status})`);
      }
      if (!tradesRes.ok) {
        throw new Error(`Paper trades request failed (${tradesRes.status})`);
      }

      const metricsJson = await metricsRes.json();
      const tradesJson = await tradesRes.json();

      const rows: StrategyMetricRow[] = Array.isArray(metricsJson?.metrics) ? metricsJson.metrics : [];
      const paRow = rows.find((r) => r.strategyId === 'PA_SNIPER_25') || null;
      setPaperMetric(paRow);

      const allTrades: any[] = Array.isArray(tradesJson?.trades)
        ? tradesJson.trades
        : Array.isArray(tradesJson?.tradeHistory)
        ? tradesJson.tradeHistory
        : [];
      const filtered = allTrades
        .filter((t) => String(t?.mode || t?.tradingMode || 'PAPER').toUpperCase() === 'PAPER' && isPaSniperTrade(t))
        .slice(-25)
        .reverse();
      setPaperTrades(filtered);
      setLastPaperSyncMs(Date.now());
    } catch (err: any) {
      setPaperError(err?.message || 'Unable to load PA Sniper paper results.');
    } finally {
      setLoadingPaper(false);
    }
  }, []);

  useEffect(() => {
    loadPaperResults();
  }, [loadPaperResults]);

  const paperWinStats = useMemo(() => {
    const total = paperTrades.length;
    if (total === 0) return { wins: 0, losses: 0, winRatePct: 0 };
    let wins = 0;
    let losses = 0;
    for (const t of paperTrades) {
      const pnl = getTradePnlUsd(t);
      if (pnl > 0) wins += 1;
      else if (pnl < 0) losses += 1;
    }
    return {
      wins,
      losses,
      winRatePct: +((wins / total) * 100).toFixed(1),
    };
  }, [paperTrades]);

  const runPaBacktest = useCallback(async () => {
    setRunningBt(true);
    setBtError(null);
    try {
      const res = await authFetch('/api/delta/backtest/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          symbol,
          timeframe,
          days,
          strategyMode: 'PA_SNIPER_25',
          initialCapitalUsd,
          leverage,
          riskPerTradePct: 1.0,
          requireCrtConfluence: false,
          forceRefresh: false,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success || !json?.summary) {
        throw new Error(json?.error || `Backtest failed (${res.status})`);
      }
      setBtSummary(json.summary as BacktestSummary);
    } catch (err: any) {
      setBtError(err?.message || 'PA Sniper backtest failed.');
    } finally {
      setRunningBt(false);
    }
  }, [symbol, timeframe, days, initialCapitalUsd, leverage]);

  const fxRate = btSummary?.usdInrRate || exchangeRate || 89;

  return (
    <div
      data-testid="pa-sniper-performance-panel"
      className="panel-delta p-4 rounded-xl border border-[#23324B] bg-[#0E1626] space-y-3 min-w-0"
    >
      {/* Header & Mode Switch */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#23324B]">
        <div className="flex items-center gap-2 min-w-0">
          <BarChart2 className="w-4 h-4 text-[#38BDF8] shrink-0" />
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#E2E8F0] truncate">
            $25 PA SNIPER · Paper Results &amp; Backtest Lab
          </h3>
          <span className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[10px] font-mono text-[#10B981]">
            PURE PA
          </span>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setActiveTab('PAPER')}
            className={`px-2.5 py-1 rounded-md border transition-colors ${
              activeTab === 'PAPER'
                ? 'bg-[#1B283E] border-[#38BDF8]/60 text-[#F8FAFC] font-bold'
                : 'bg-[#060B14] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            Live Paper Results
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('BACKTEST')}
            className={`px-2.5 py-1 rounded-md border transition-colors ${
              activeTab === 'BACKTEST'
                ? 'bg-[#1B283E] border-[#38BDF8]/60 text-[#F8FAFC] font-bold'
                : 'bg-[#060B14] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            Historical Backtest
          </button>
        </div>
      </div>

      {/* TAB 1: LIVE PAPER RESULTS (Strictly PAPER mode, zero fabricated data) */}
      {activeTab === 'PAPER' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[#94A3B8]">
            <div className="flex items-center gap-2">
              <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>
                Mode: <strong className="text-[#F59E0B]">PAPER ONLY</strong>
                {lastPaperSyncMs
                  ? ` · Synced ${new Date(lastPaperSyncMs).toLocaleTimeString()}`
                  : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={loadPaperResults}
              disabled={loadingPaper}
              className="btn-delta-sm btn-secondary text-[10px] font-mono inline-flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 ${loadingPaper ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {paperError && (
            <div className="p-2.5 rounded-lg bg-[#7F1D1D]/20 border border-[#F87171]/40 text-xs text-[#F87171] font-mono flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{paperError}</span>
            </div>
          )}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono tabular-nums">
            <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
              <div className="text-[10px] text-[#94A3B8] uppercase">Closed Trades</div>
              <div className="text-base font-extrabold text-[#F8FAFC] mt-0.5">
                {paperMetric?.executedTrades ?? paperTrades.length}
              </div>
              <div className="text-[9.5px] text-[#64748B]">
                Signals: {paperMetric?.totalSignals ?? 0}
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
              <div className="text-[10px] text-[#94A3B8] uppercase">Win Rate</div>
              <div className="text-base font-extrabold text-[#38BDF8] mt-0.5">
                {paperTrades.length > 0 ? `${paperWinStats.winRatePct}%` : '—'}
              </div>
              <div className="text-[9.5px] text-[#64748B]">
                {paperWinStats.wins}W / {paperWinStats.losses}L
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
              <div className="text-[10px] text-[#94A3B8] uppercase">Net P&amp;L</div>
              <div
                className={`text-base font-extrabold mt-0.5 ${
                  (paperMetric?.netPnlUsd ?? 0) > 0
                    ? 'text-[#10B981]'
                    : (paperMetric?.netPnlUsd ?? 0) < 0
                    ? 'text-[#F87171]'
                    : 'text-[#E2E8F0]'
                }`}
              >
                {fmtUsd(paperMetric?.netPnlUsd ?? 0, true)}
              </div>
              <div className="text-[9.5px] text-[#64748B]">
                ₹{Math.round((paperMetric?.netPnlUsd ?? 0) * fxRate).toLocaleString()}
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
              <div className="text-[10px] text-[#94A3B8] uppercase">Profit Factor</div>
              <div className="text-base font-extrabold text-[#E2E8F0] mt-0.5">
                {paperMetric?.profitFactor != null ? paperMetric.profitFactor.toFixed(2) : '—'}
              </div>
              <div className="text-[9.5px] text-[#64748B]">Fees {fmtUsd(paperMetric?.totalFeesUsd ?? 0)}</div>
            </div>

            <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
              <div className="text-[10px] text-[#94A3B8] uppercase">Max Drawdown</div>
              <div className="text-base font-extrabold text-[#F87171] mt-0.5">
                {fmtUsd(paperMetric?.maxDrawdownUsd ?? 0)}
              </div>
              <div className="text-[9.5px] text-[#64748B]">Peak-to-trough</div>
            </div>

            <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
              <div className="text-[10px] text-[#94A3B8] uppercase">Expectancy</div>
              <div
                className={`text-base font-extrabold mt-0.5 ${
                  (paperMetric?.expectancyUsd ?? 0) > 0
                    ? 'text-[#10B981]'
                    : (paperMetric?.expectancyUsd ?? 0) < 0
                    ? 'text-[#F87171]'
                    : 'text-[#E2E8F0]'
                }`}
              >
                {fmtUsd(paperMetric?.expectancyUsd ?? 0, true)}
              </div>
              <div className="text-[9.5px] text-[#64748B]">Per trade</div>
            </div>
          </div>

          {/* Recent Closed Paper Trades */}
          {paperTrades.length === 0 ? (
            <div className="p-4 rounded-lg bg-[#060B14] border border-[#23324B] text-center font-mono text-xs text-[#94A3B8]">
              No closed <strong className="text-[#E2E8F0]">$25 PA SNIPER</strong> paper trades recorded yet.
              Switch to <strong className="text-[#38BDF8]">Historical Backtest</strong> to test pure PA rules across past candles.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-[#23324B] bg-[#060B14]">
              <table className="w-full text-left text-[11px] font-mono tabular-nums">
                <thead className="bg-[#0E1626] text-[#94A3B8] border-b border-[#23324B]">
                  <tr>
                    <th className="px-2.5 py-2">Symbol</th>
                    <th className="px-2.5 py-2">Side</th>
                    <th className="px-2.5 py-2 text-right">Entry</th>
                    <th className="px-2.5 py-2 text-right">Exit</th>
                    <th className="px-2.5 py-2 text-right">Net P&amp;L</th>
                    <th className="px-2.5 py-2">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#23324B]/60">
                  {paperTrades.slice(0, 10).map((t, i) => {
                    const pnl = getTradePnlUsd(t);
                    const side = String(t?.side || t?.direction || 'LONG').toUpperCase();
                    const isLong = side === 'LONG' || side === 'BUY';
                    return (
                      <tr key={t?.id || `${t?.symbol}-${i}`} className="hover:bg-[#141E30]/60">
                        <td className="px-2.5 py-1.5 text-[#E2E8F0] font-semibold">
                          {t?.symbol || t?.product_symbol || '—'}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <span
                            className={`inline-flex items-center gap-0.5 font-bold ${
                              isLong ? 'text-[#10B981]' : 'text-[#F87171]'
                            }`}
                          >
                            {isLong ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                            {side}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-[#CBD5E1]">
                          {Number(t?.entryPrice ?? t?.entry_price ?? 0) > 0
                            ? `$${Number(t?.entryPrice ?? t?.entry_price).toLocaleString()}`
                            : '—'}
                        </td>
                        <td className="px-2.5 py-1.5 text-right text-[#CBD5E1]">
                          {Number(t?.exitPrice ?? t?.exit_price ?? 0) > 0
                            ? `$${Number(t?.exitPrice ?? t?.exit_price).toLocaleString()}`
                            : '—'}
                        </td>
                        <td
                          className={`px-2.5 py-1.5 text-right font-bold ${
                            pnl > 0 ? 'text-[#10B981]' : pnl < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'
                          }`}
                        >
                          {fmtUsd(pnl, true)}
                        </td>
                        <td className="px-2.5 py-1.5 text-[#94A3B8] truncate max-w-[160px]">
                          {t?.exitReason || t?.reason || '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: HISTORICAL BACKTEST (Runs real backend POST /api/delta/backtest/run with PA_SNIPER_25) */}
      {activeTab === 'BACKTEST' && (
        <div className="space-y-3">
          {/* Controls */}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 items-end font-mono text-[11px]">
            <label className="space-y-1">
              <span className="text-[10px] text-[#94A3B8] uppercase">Symbol</span>
              <select
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                className="w-full h-8 px-2 rounded-md bg-[#060B14] border border-[#23324B] text-[#E2E8F0]"
              >
                {SYMBOLS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-[#94A3B8] uppercase">Timeframe</span>
              <select
                value={timeframe}
                onChange={(e) => setTimeframe(e.target.value as '5m' | '15m')}
                className="w-full h-8 px-2 rounded-md bg-[#060B14] border border-[#23324B] text-[#E2E8F0]"
              >
                {TIMEFRAMES.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-[#94A3B8] uppercase">Lookback</span>
              <select
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
                className="w-full h-8 px-2 rounded-md bg-[#060B14] border border-[#23324B] text-[#E2E8F0]"
              >
                {DATE_RANGES.map((d) => (
                  <option key={d} value={d}>
                    {d}D
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-[#94A3B8] uppercase">Capital ($)</span>
              <input
                type="number"
                min={100}
                step={100}
                value={initialCapitalUsd}
                onChange={(e) => setInitialCapitalUsd(Math.max(100, Number(e.target.value) || 1000))}
                className="w-full h-8 px-2 rounded-md bg-[#060B14] border border-[#23324B] text-[#E2E8F0]"
              />
            </label>

            <label className="space-y-1">
              <span className="text-[10px] text-[#94A3B8] uppercase">Leverage</span>
              <input
                type="number"
                min={1}
                max={25}
                value={leverage}
                onChange={(e) => setLeverage(Math.min(25, Math.max(1, Number(e.target.value) || 10)))}
                className="w-full h-8 px-2 rounded-md bg-[#060B14] border border-[#23324B] text-[#E2E8F0]"
              />
            </label>

            <button
              type="button"
              onClick={runPaBacktest}
              disabled={runningBt}
              className="btn-primary h-8 px-3 rounded-md text-[11px] font-bold inline-flex items-center justify-center gap-1.5"
            >
              {runningBt ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Running…</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Run PA Backtest</span>
                </>
              )}
            </button>
          </div>

          {btError && (
            <div className="p-2.5 rounded-lg bg-[#7F1D1D]/20 border border-[#F87171]/40 text-xs text-[#F87171] font-mono flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{btError}</span>
            </div>
          )}

          {!btSummary && !runningBt && !btError && (
            <div className="p-4 rounded-lg bg-[#060B14] border border-[#23324B] text-center font-mono text-xs text-[#94A3B8]">
              Select pair, timeframe, and lookback window, then click <strong className="text-[#38BDF8]">Run PA Backtest</strong> to simulate <strong className="text-[#E2E8F0]">PA_SNIPER_25</strong> with fees, 18% GST, slippage, and Full-Position Ratchet exits.
            </div>
          )}

          {btSummary && (
            <div className="space-y-3">
              {/* KPI Row */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono tabular-nums">
                <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Net Return</div>
                  <div
                    className={`text-base font-extrabold mt-0.5 ${
                      btSummary.netProfitUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                    }`}
                  >
                    {fmtUsd(btSummary.netProfitUsd, true)}
                  </div>
                  <div className="text-[9.5px] text-[#64748B]">
                    {btSummary.returnPct >= 0 ? '+' : ''}
                    {btSummary.returnPct.toFixed(2)}%
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Trades</div>
                  <div className="text-base font-extrabold text-[#F8FAFC] mt-0.5">
                    {btSummary.totalTrades}
                  </div>
                  <div className="text-[9.5px] text-[#64748B]">
                    {btSummary.wins}W / {btSummary.losses}L
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Win Rate</div>
                  <div className="text-base font-extrabold text-[#38BDF8] mt-0.5">
                    {btSummary.winRatePct.toFixed(1)}%
                  </div>
                  <div className="text-[9.5px] text-[#64748B]">
                    PF {btSummary.profitFactor.toFixed(2)}
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Max DD</div>
                  <div className="text-base font-extrabold text-[#F87171] mt-0.5">
                    -{btSummary.maxDrawdownPct.toFixed(2)}%
                  </div>
                  <div className="text-[9.5px] text-[#64748B]">
                    {fmtUsd(btSummary.maxDrawdownUsd)}
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Expectancy</div>
                  <div
                    className={`text-base font-extrabold mt-0.5 ${
                      btSummary.expectancyUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                    }`}
                  >
                    {fmtUsd(btSummary.expectancyUsd, true)}
                  </div>
                  <div className="text-[9.5px] text-[#64748B]">Sharpe {btSummary.sharpeRatio.toFixed(2)}</div>
                </div>

                <div className="p-2.5 rounded-lg bg-[#060B14] border border-[#23324B]">
                  <div className="text-[10px] text-[#94A3B8] uppercase">Friction</div>
                  <div className="text-base font-extrabold text-[#F59E0B] mt-0.5">
                    {fmtUsd(btSummary.totalFeesUsd + btSummary.totalGstUsd + btSummary.totalSlippageUsd)}
                  </div>
                  <div className="text-[9.5px] text-[#64748B]">Fees+GST+Slip</div>
                </div>
              </div>

              {/* Equity Curve */}
              {Array.isArray(btSummary.equityCurve) && btSummary.equityCurve.length > 1 && (
                <div className="h-44 p-2 rounded-lg bg-[#060B14] border border-[#23324B]">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={btSummary.equityCurve}>
                      <defs>
                        <linearGradient id="paEquityGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop
                            offset="5%"
                            stopColor={btSummary.netProfitUsd >= 0 ? '#10B981' : '#F87171'}
                            stopOpacity={0.35}
                          />
                          <stop
                            offset="95%"
                            stopColor={btSummary.netProfitUsd >= 0 ? '#10B981' : '#F87171'}
                            stopOpacity={0.02}
                          />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                      <XAxis
                        dataKey="timestampIso"
                        tickFormatter={(v) => String(v || '').slice(5, 10)}
                        stroke="#64748B"
                        fontSize={10}
                      />
                      <YAxis
                        domain={['auto', 'auto']}
                        tickFormatter={(v) => `$${Number(v).toFixed(0)}`}
                        stroke="#64748B"
                        fontSize={10}
                        width={56}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0E1626',
                          borderColor: '#23324B',
                          fontSize: '11px',
                          fontFamily: 'monospace',
                        }}
                        formatter={(val: any) => [fmtUsd(Number(val)), 'Equity']}
                        labelFormatter={(lbl) => String(lbl || '').slice(0, 16).replace('T', ' ')}
                      />
                      <Area
                        type="monotone"
                        dataKey="equityUsd"
                        stroke={btSummary.netProfitUsd >= 0 ? '#10B981' : '#F87171'}
                        strokeWidth={1.8}
                        fill="url(#paEquityGrad)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}

              {/* Recent Backtest Trades */}
              {Array.isArray(btSummary.trades) && btSummary.trades.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-[#23324B] bg-[#060B14]">
                  <table className="w-full text-left text-[11px] font-mono tabular-nums">
                    <thead className="bg-[#0E1626] text-[#94A3B8] border-b border-[#23324B]">
                      <tr>
                        <th className="px-2.5 py-2">Time</th>
                        <th className="px-2.5 py-2">Side</th>
                        <th className="px-2.5 py-2 text-right">Entry</th>
                        <th className="px-2.5 py-2 text-right">Exit</th>
                        <th className="px-2.5 py-2 text-right">R</th>
                        <th className="px-2.5 py-2 text-right">Net P&amp;L</th>
                        <th className="px-2.5 py-2">Exit Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#23324B]/60">
                      {btSummary.trades.slice(-10).reverse().map((tr) => (
                        <tr key={tr.id} className="hover:bg-[#141E30]/60">
                          <td className="px-2.5 py-1.5 text-[#94A3B8]">
                            {String(tr.entryTimeIso || '').slice(5, 16).replace('T', ' ')}
                          </td>
                          <td className={`px-2.5 py-1.5 font-bold ${tr.side === 'LONG' ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                            {tr.side}
                          </td>
                          <td className="px-2.5 py-1.5 text-right text-[#CBD5E1]">
                            ${tr.entryPrice.toLocaleString()}
                          </td>
                          <td className="px-2.5 py-1.5 text-right text-[#CBD5E1]">
                            ${tr.exitPrice.toLocaleString()}
                          </td>
                          <td className={`px-2.5 py-1.5 text-right font-semibold ${tr.rMultiple >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                            {tr.rMultiple >= 0 ? '+' : ''}
                            {tr.rMultiple.toFixed(2)}R
                          </td>
                          <td className={`px-2.5 py-1.5 text-right font-bold ${tr.netPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                            {fmtUsd(tr.netPnlUsd, true)}
                          </td>
                          <td className="px-2.5 py-1.5 text-[#94A3B8]">{tr.exitReason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {btSummary.note && (
                <p className="text-[10.5px] font-mono text-[#94A3B8]">{btSummary.note}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
