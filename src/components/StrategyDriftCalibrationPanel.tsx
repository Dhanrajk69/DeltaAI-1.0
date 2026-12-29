import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  TrendingUp,
  TrendingDown,
  RefreshCw,
  Play,
  AlertTriangle,
  CheckCircle2,
  Scale,
  Clock,
  Info,
  Sliders,
} from 'lucide-react';
import type { ClosedTrade, TradingMode } from '../types';
import { filterTradesByMode } from '../utils/modeIsolation';
import {
  buildStrategyScorecards,
  compareBacktestVsLive,
  type BacktestBaselineInput,
  type StrategyScorecardRow,
} from '../utils/strategyDriftComparison';
import { authFetch } from '../services/firebaseClient';

interface StrategyDriftCalibrationPanelProps {
  closedTrades: ClosedTrade[];
  tradingMode: TradingMode;
  currencyPrefix: string;
  exchangeRate: number;
  initialBacktestSummary?: BacktestBaselineInput | null;
  onOpenBacktester?: () => void;
}

const SYMBOL_FILTERS = ['ALL', 'BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'DOGEUSD', 'AVAXUSD'] as const;

const CALIBRATION_STRATEGIES = [
  { id: 'EMA_9_21_MOMENTUM_5M', label: '$15 Micro · 5m EMA', defaultTf: '5m' },
  { id: 'PA_SNIPER_25', label: '$25 PA SNIPER · Pure PA', defaultTf: '5m' },
  { id: 'UNIFIED_MTF_PULLBACK', label: '$50 Swing · 15m MTF', defaultTf: '15m' },
  { id: 'AI_AUTO_REGIME_ROUTER', label: 'AUTO REGIME Router', defaultTf: '15m' },
] as const;

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  if (sec < 60) return `${sec}s`;
  const mins = Math.round(sec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return `${hrs}h ${remM}m`;
}

export const StrategyDriftCalibrationPanel: React.FC<StrategyDriftCalibrationPanelProps> = ({
  closedTrades,
  tradingMode,
  currencyPrefix,
  exchangeRate,
  initialBacktestSummary = null,
  onOpenBacktester,
}) => {
  const [symbolScope, setSymbolScope] = useState<string>('ALL');
  const [btSymbol, setBtSymbol] = useState<string>('BTCUSD');
  const [btStrategy, setBtStrategy] = useState<string>('EMA_9_21_MOMENTUM_5M');
  const [btDays, setBtDays] = useState<number>(14);
  const [btTimeframe, setBtTimeframe] = useState<string>('5m');
  const [matchSymbolScope, setMatchSymbolScope] = useState<boolean>(false);
  const [activeBacktest, setActiveBacktest] = useState<BacktestBaselineInput | null>(
    initialBacktestSummary
  );
  const [isRunningBt, setIsRunningBt] = useState<boolean>(false);
  const [btError, setBtError] = useState<string | null>(null);

  const [reportPeriod, setReportPeriod] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY'>('WEEKLY');
  const [serverDriftEval, setServerDriftEval] = useState<any>(null);
  const [periodicReport, setPeriodicReport] = useState<any>(null);
  const [signalLedgerStats, setSignalLedgerStats] = useState<{
    totalSignals: number;
    executedCount: number;
    blockedCount: number;
    blockedReasonSummary: Array<{ reason: string; count: number }>;
  } | null>(null);

  useEffect(() => {
    if (initialBacktestSummary) {
      setActiveBacktest(initialBacktestSummary);
    }
  }, [initialBacktestSummary]);

  const isInr = currencyPrefix === '₹';
  const fx = isInr ? exchangeRate || 89 : 1;
  const formatSignedMoney = (usd: number) => {
    const val = usd * fx;
    const sign = val > 0 ? '+' : val < 0 ? '-' : '';
    return `${sign}${currencyPrefix}${Math.abs(val).toFixed(2)}`;
  };

  const modeTrades = useMemo(
    () => filterTradesByMode(closedTrades || [], tradingMode),
    [closedTrades, tradingMode]
  );

  const scorecards: StrategyScorecardRow[] = useMemo(
    () => buildStrategyScorecards(closedTrades || [], tradingMode, symbolScope),
    [closedTrades, tradingMode, symbolScope]
  );

  const comparison = useMemo(
    () =>
      compareBacktestVsLive({
        backtest: activeBacktest,
        closedTrades: closedTrades || [],
        tradingMode,
        matchSymbol: matchSymbolScope,
      }),
    [activeBacktest, closedTrades, tradingMode, matchSymbolScope]
  );

  // Read-only fetch of backend Drift Eval, Periodic Report, and Signal Ledger Skip Summary
  useEffect(() => {
    let active = true;
    const fetchServerDiagnostics = async () => {
      try {
        const [driftRes, reportRes, sigRes] = await Promise.all([
          authFetch('/api/intelligence/drift', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ closedTrades: modeTrades, strategyId: 'ALL', minSampleSize: 15 }),
          }).catch(() => null),
          authFetch('/api/intelligence/reports', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ closedTrades: modeTrades, period: reportPeriod }),
          }).catch(() => null),
          authFetch(`/api/analytics/signals?mode=${tradingMode}&limit=200&_t=${Date.now()}`, {
            cache: 'no-store',
          }).catch(() => null),
        ]);

        if (!active) return;
        if (driftRes?.ok) {
          const j = await driftRes.json();
          if (j?.success) setServerDriftEval(j.evaluation);
        }
        if (reportRes?.ok) {
          const j = await reportRes.json();
          if (j?.success) setPeriodicReport(j.report);
        }
        if (sigRes?.ok) {
          const j = await sigRes.json();
          if (j?.success) {
            setSignalLedgerStats({
              totalSignals: Number(j.totalSignals || 0),
              executedCount: Number(j.executedCount || 0),
              blockedCount: Number(j.blockedCount || 0),
              blockedReasonSummary: Array.isArray(j.blockedReasonSummary) ? j.blockedReasonSummary : [],
            });
          }
        }
      } catch {
        // Non-fatal read-only fetch
      }
    };
    void fetchServerDiagnostics();
    return () => {
      active = false;
    };
  }, [modeTrades, reportPeriod, tradingMode]);

  const handleRunBaselineBacktest = useCallback(async () => {
    setIsRunningBt(true);
    setBtError(null);
    try {
      const res = await authFetch('/api/delta/backtest/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          symbol: btSymbol,
          timeframe: btTimeframe,
          days: btDays,
          strategyMode: btStrategy,
          initialCapitalUsd: 1000,
          leverage: 10,
          riskPerTradePct: 1.0,
          forceRefresh: false,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success || !json?.summary) {
        throw new Error(json?.error || `Backtest failed (${res.status})`);
      }
      setActiveBacktest(json.summary);
    } catch (err: any) {
      setBtError(err?.message || 'Unable to run calibration backtest.');
    } finally {
      setIsRunningBt(false);
    }
  }, [btSymbol, btTimeframe, btDays, btStrategy]);

  const totalLiveTrades = scorecards.reduce((acc, s) => acc + s.tradesCount, 0);
  const totalLiveNet = scorecards.reduce((acc, s) => acc + s.netPnlUsd, 0);
  const totalLiveFees = scorecards.reduce((acc, s) => acc + s.totalFeesUsd, 0);

  return (
    <div className="space-y-5 w-full min-w-0">
      {/* Header & Read-Only Scope Guardrail */}
      <div className="panel-delta p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
              <h2 className="text-base font-semibold text-[#F8FAFC]">
                Strategy Performance &amp; Backtest-vs-Live Drift Calibration
              </h2>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-[#38BDF8]">{tradingMode} Mode</span>
              <span aria-hidden="true">·</span>
              <span>Read-Only Diagnostics</span>
            </div>
            <p className="text-xs text-[#94A3B8] mt-1">
              Compare live/paper expectancy, win rate, profit factor, and fee drag per strategy against Delta historical OHLCV simulations without altering engine rules.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="flex items-center gap-1.5 bg-[#0E1626] border border-[#23324B] rounded-md px-2.5 py-1.5 text-xs">
              <span className="text-[#94A3B8]">Pair Scope</span>
              <select
                value={symbolScope}
                onChange={(e) => setSymbolScope(e.target.value)}
                className="bg-transparent text-[#F8FAFC] font-mono focus:outline-none cursor-pointer"
                aria-label="Filter scorecards by symbol"
              >
                {SYMBOL_FILTERS.map((sym) => (
                  <option key={sym} value={sym} className="bg-[#0E1626]">
                    {sym === 'ALL' ? 'All Pairs' : sym}
                  </option>
                ))}
              </select>
            </div>

            {onOpenBacktester && (
              <button
                type="button"
                onClick={onOpenBacktester}
                className="px-3 py-1.5 rounded-md border border-[#23324B] bg-[#141E30] hover:bg-[#1B283E] text-xs font-medium text-[#E2E8F0] inline-flex items-center gap-1.5 transition cursor-pointer"
              >
                <Sliders className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Full Backtester</span>
              </button>
            )}
          </div>
        </div>

        {/* Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-[#23324B] font-mono tabular-nums">
          <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3">
            <div className="text-[11px] font-sans text-[#94A3B8]">Reconciled Sample ({tradingMode})</div>
            <div className="text-lg font-semibold text-[#F8FAFC] mt-0.5">{totalLiveTrades} trades</div>
            <div className="text-[11px] font-sans text-[#64748B] mt-0.5">
              {totalLiveTrades < 15 ? 'Below 15-trade statistical floor' : 'Statistically active sample'}
            </div>
          </div>

          <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3">
            <div className="text-[11px] font-sans text-[#94A3B8]">Net Realized Across Strategies</div>
            <div
              className={`text-lg font-semibold mt-0.5 ${
                totalLiveNet >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
              }`}
            >
              {formatSignedMoney(totalLiveNet)}
            </div>
            <div className="text-[11px] font-sans text-[#64748B] mt-0.5">
              Fees &amp; GST: {currencyPrefix}
              {(totalLiveFees * fx).toFixed(2)}
            </div>
          </div>

          <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3">
            <div className="text-[11px] font-sans text-[#94A3B8]">Rolling Drift Guardrail</div>
            <div
              className={`text-lg font-semibold mt-0.5 ${
                serverDriftEval?.status === 'DRIFT_ALERT'
                  ? 'text-[#F87171]'
                  : serverDriftEval?.status === 'HEALTHY'
                  ? 'text-[#10B981]'
                  : 'text-[#F59E0B]'
              }`}
            >
              {serverDriftEval?.status || (totalLiveTrades < 15 ? 'INSUFFICIENT_DATA' : 'HEALTHY')}
            </div>
            <div className="text-[11px] font-sans text-[#64748B] mt-0.5 truncate" title={serverDriftEval?.summary}>
              {serverDriftEval?.summary || 'Monitoring rolling win rate & profit factor'}
            </div>
          </div>

          <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3">
            <div className="text-[11px] font-sans text-[#94A3B8]">Signal Conversion ({tradingMode})</div>
            <div className="text-lg font-semibold text-[#38BDF8] mt-0.5">
              {signalLedgerStats && signalLedgerStats.totalSignals > 0
                ? `${signalLedgerStats.executedCount}/${signalLedgerStats.totalSignals}`
                : '0/0'}
            </div>
            <div className="text-[11px] font-sans text-[#64748B] mt-0.5">
              {signalLedgerStats ? `${signalLedgerStats.blockedCount} blocked by gates` : 'Ledger ready'}
            </div>
          </div>
        </div>
      </div>

      {/* Section 1: Per-Strategy Live / Paper Scorecard Table */}
      <div className="panel-delta p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">
              Strategy Win Rate, Expectancy &amp; Edge Breakdown
            </h3>
            <p className="text-xs text-[#94A3B8]">
              Strict {tradingMode} partition · Scratches within ±$0.25 excluded from win-rate denominator
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-[#94A3B8]">Period Report</span>
            <div className="segmented-track">
              {(['DAILY', 'WEEKLY', 'MONTHLY'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setReportPeriod(p)}
                  className={reportPeriod === p ? 'segmented-tab-active' : 'segmented-tab'}
                >
                  {p === 'DAILY' ? '24h' : p === 'WEEKLY' ? '7D' : '30D'}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto border border-[#23324B] rounded-lg">
          <table className="w-full text-xs text-left font-mono tabular-nums">
            <thead className="bg-[#0E1626] border-b border-[#23324B] text-[11px] font-sans text-[#94A3B8]">
              <tr>
                <th className="px-3 py-2.5 font-medium">Strategy</th>
                <th className="px-3 py-2.5 font-medium text-right">Trades (W/L)</th>
                <th className="px-3 py-2.5 font-medium text-right">Win %</th>
                <th className="px-3 py-2.5 font-medium text-right">Expectancy</th>
                <th className="px-3 py-2.5 font-medium text-right">Profit Factor</th>
                <th className="px-3 py-2.5 font-medium text-right">Avg Win / Loss</th>
                <th className="px-3 py-2.5 font-medium text-right">Net PnL</th>
                <th className="px-3 py-2.5 font-medium text-right">Max DD</th>
                <th className="px-3 py-2.5 font-medium text-right">Avg Hold</th>
                <th className="px-3 py-2.5 font-medium">Drift Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#23324B] bg-[#060B14]">
              {scorecards.map((row) => (
                <tr key={row.strategyKey} className="hover:bg-[#0E1626]/70 transition-colors">
                  <td className="px-3 py-2.5 font-sans">
                    <div className="font-medium text-[#F8FAFC]">{row.label}</div>
                    <div className="text-[11px] text-[#64748B]">{row.tierBadge}</div>
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#E2E8F0]">
                    {row.tradesCount} <span className="text-[#64748B]">({row.wins}/{row.losses})</span>
                  </td>
                  <td
                    className={`px-3 py-2.5 text-right font-semibold ${
                      row.tradesCount === 0
                        ? 'text-[#64748B]'
                        : row.winRatePct >= 50
                        ? 'text-[#10B981]'
                        : row.winRatePct >= 42
                        ? 'text-[#F59E0B]'
                        : 'text-[#F87171]'
                    }`}
                  >
                    {row.tradesCount > 0 ? `${row.winRatePct.toFixed(1)}%` : '—'}
                  </td>
                  <td
                    className={`px-3 py-2.5 text-right font-semibold ${
                      row.tradesCount === 0
                        ? 'text-[#64748B]'
                        : row.expectancyUsd >= 0
                        ? 'text-[#10B981]'
                        : 'text-[#F87171]'
                    }`}
                  >
                    {row.tradesCount > 0 ? formatSignedMoney(row.expectancyUsd) : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#E2E8F0]">
                    {row.tradesCount > 0 ? `${row.profitFactor.toFixed(2)}x` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#94A3B8]">
                    {row.tradesCount > 0 ? (
                      <>
                        <span className="text-[#10B981]">+{currencyPrefix}{(row.avgWinUsd * fx).toFixed(1)}</span>
                        {' / '}
                        <span className="text-[#F87171]">-{currencyPrefix}{(row.avgLossUsd * fx).toFixed(1)}</span>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td
                    className={`px-3 py-2.5 text-right font-semibold ${
                      row.netPnlUsd > 0 ? 'text-[#10B981]' : row.netPnlUsd < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'
                    }`}
                  >
                    {formatSignedMoney(row.netPnlUsd)}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#F87171]">
                    {row.maxDrawdownUsd > 0 ? `-${currencyPrefix}${(row.maxDrawdownUsd * fx).toFixed(2)}` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#94A3B8]">
                    {formatDuration(row.avgHoldSec)}
                  </td>
                  <td className="px-3 py-2.5 font-sans">
                    <div
                      className={`text-[11px] font-semibold ${
                        row.driftStatus === 'HEALTHY'
                          ? 'text-[#10B981]'
                          : row.driftStatus === 'WATCH'
                          ? 'text-[#F59E0B]'
                          : row.driftStatus === 'DRIFT_ALERT'
                          ? 'text-[#F87171]'
                          : 'text-[#94A3B8]'
                      }`}
                      title={row.driftReason}
                    >
                      {row.driftStatus === 'INSUFFICIENT_DATA'
                        ? `Low Sample (${row.tradesCount}/15)`
                        : row.driftStatus}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {periodicReport && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8] pt-1">
            <span>
              {reportPeriod} Window: {periodicReport.tradesCount} trades · Win {periodicReport.winRatePct}% · Expectancy{' '}
              {formatSignedMoney(periodicReport.expectancyUsd)} · PF {periodicReport.profitFactor}
            </span>
            {periodicReport.insufficientDataNotice && (
              <span className="text-[#F59E0B]">{periodicReport.insufficientDataNotice}</span>
            )}
          </div>
        )}
      </div>

      {/* Section 2: Backtest-vs-Live Drift Comparison Lab */}
      <div className="panel-delta p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">
              Backtest-vs-Live Calibration Comparison
            </h3>
            <p className="text-xs text-[#94A3B8]">
              Measure live execution drag against historical Delta OHLCV simulations (fees, 18% GST &amp; slippage included)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={btStrategy}
              onChange={(e) => {
                const next = e.target.value;
                setBtStrategy(next);
                const found = CALIBRATION_STRATEGIES.find((s) => s.id === next);
                if (found) setBtTimeframe(found.defaultTf);
              }}
              className="bg-[#0E1626] border border-[#23324B] rounded-md px-2.5 py-1.5 text-xs text-[#E2E8F0]"
              aria-label="Calibration strategy"
            >
              {CALIBRATION_STRATEGIES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>

            <select
              value={btSymbol}
              onChange={(e) => setBtSymbol(e.target.value)}
              className="bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1.5 text-xs font-mono text-[#E2E8F0]"
              aria-label="Calibration symbol"
            >
              {(['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'DOGEUSD', 'AVAXUSD'] as const).map((sym) => (
                <option key={sym} value={sym}>
                  {sym}
                </option>
              ))}
            </select>

            <select
              value={btDays}
              onChange={(e) => setBtDays(Number(e.target.value))}
              className="bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1.5 text-xs font-mono text-[#E2E8F0]"
              aria-label="Calibration lookback days"
            >
              <option value={7}>7D</option>
              <option value={14}>14D</option>
              <option value={30}>30D</option>
            </select>

            <label className="inline-flex items-center gap-1.5 text-xs text-[#94A3B8] cursor-pointer px-2">
              <input
                type="checkbox"
                checked={matchSymbolScope}
                onChange={(e) => setMatchSymbolScope(e.target.checked)}
              />
              <span>Match pair only</span>
            </label>

            <button
              type="button"
              disabled={isRunningBt}
              onClick={() => void handleRunBaselineBacktest()}
              className="px-3 py-1.5 rounded-md bg-[#38BDF8] hover:bg-[#7DD3FC] disabled:opacity-50 text-[#082F49] text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              {isRunningBt ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              <span>{isRunningBt ? 'Running...' : 'Run Calibration Backtest'}</span>
            </button>
          </div>
        </div>

        {btError && (
          <div className="flex items-center gap-2 bg-[#0E1626] border border-[#F87171]/40 text-[#F87171] text-xs rounded-md px-3 py-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{btError}</span>
          </div>
        )}

        {comparison.hasBacktest ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8] pb-2 border-b border-[#23324B]">
              <span>
                Comparing <strong className="text-[#F8FAFC]">{comparison.strategyLabel}</strong> · Scope:{' '}
                <span className="font-mono text-[#E2E8F0]">{comparison.symbolScope}</span> · Backtest:{' '}
                <span className="font-mono text-[#E2E8F0]">
                  {activeBacktest?.symbol} {activeBacktest?.timeframe} ({activeBacktest?.days}D, {comparison.backtestTradesCount} trades)
                </span>
              </span>
              <span
                className={`font-mono font-semibold ${
                  comparison.calibrationStatus === 'OUTPERFORMING' || comparison.calibrationStatus === 'ALIGNED'
                    ? 'text-[#10B981]'
                    : comparison.calibrationStatus === 'SIGNIFICANT_DRIFT'
                    ? 'text-[#F87171]'
                    : 'text-[#F59E0B]'
                }`}
              >
                {comparison.calibrationStatus.replace(/_/g, ' ')}
              </span>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono tabular-nums">
              <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3">
                <div className="text-[11px] font-sans text-[#94A3B8]">Win Rate (Live vs Sim)</div>
                <div className="text-base font-semibold text-[#F8FAFC] mt-1">
                  {comparison.liveWinRatePct.toFixed(1)}% <span className="text-[#64748B] text-xs">vs {comparison.backtestWinRatePct.toFixed(1)}%</span>
                </div>
                <div
                  className={`text-xs mt-0.5 ${
                    comparison.winRateDeltaPp >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                  }`}
                >
                  Δ {comparison.winRateDeltaPp >= 0 ? '+' : ''}
                  {comparison.winRateDeltaPp.toFixed(1)} pp
                </div>
              </div>

              <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3">
                <div className="text-[11px] font-sans text-[#94A3B8]">Expectancy / Trade</div>
                <div className="text-base font-semibold text-[#F8FAFC] mt-1">
                  {formatSignedMoney(comparison.liveExpectancyUsd)}{' '}
                  <span className="text-[#64748B] text-xs">vs {formatSignedMoney(comparison.backtestExpectancyUsd)}</span>
                </div>
                <div
                  className={`text-xs mt-0.5 ${
                    comparison.expectancyDeltaUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                  }`}
                >
                  Δ {formatSignedMoney(comparison.expectancyDeltaUsd)}/trade
                </div>
              </div>

              <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3">
                <div className="text-[11px] font-sans text-[#94A3B8]">Profit Factor (Live vs Sim)</div>
                <div className="text-base font-semibold text-[#F8FAFC] mt-1">
                  {comparison.liveProfitFactor.toFixed(2)}x{' '}
                  <span className="text-[#64748B] text-xs">vs {comparison.backtestProfitFactor.toFixed(2)}x</span>
                </div>
                <div
                  className={`text-xs mt-0.5 ${
                    comparison.profitFactorDelta >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                  }`}
                >
                  Δ {comparison.profitFactorDelta >= 0 ? '+' : ''}
                  {comparison.profitFactorDelta.toFixed(2)}
                </div>
              </div>

              <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3">
                <div className="text-[11px] font-sans text-[#94A3B8]">Friction Drag / Trade</div>
                <div className="text-base font-semibold text-[#F8FAFC] mt-1">
                  ${comparison.liveFeeDragPerTradeUsd.toFixed(2)}{' '}
                  <span className="text-[#64748B] text-xs">vs ${comparison.backtestFeeDragPerTradeUsd.toFixed(2)}</span>
                </div>
                <div
                  className={`text-xs mt-0.5 ${
                    comparison.feeDragDeltaUsd <= 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'
                  }`}
                >
                  Δ {comparison.feeDragDeltaUsd >= 0 ? '+' : ''}${comparison.feeDragDeltaUsd.toFixed(2)}/trade
                </div>
              </div>
            </div>

            <div className="bg-[#0E1626] border border-[#23324B] rounded-md p-3.5 space-y-1.5">
              <div className="text-xs font-semibold text-[#E2E8F0] flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Read-Only Calibration Advisories</span>
              </div>
              <ul className="space-y-1 text-xs text-[#94A3B8] list-disc pl-4">
                {comparison.advisoryFindings.map((finding, idx) => (
                  <li key={idx}>{finding}</li>
                ))}
              </ul>
            </div>
          </>
        ) : (
          <div className="bg-[#0E1626] border border-[#23324B] rounded-md p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 text-xs text-[#94A3B8]">
              <Info className="w-4 h-4 text-[#38BDF8] shrink-0 mt-0.5" />
              <span>
                Click <strong className="text-[#E2E8F0]">Run Calibration Backtest</strong> above (or run a simulation in the Full Backtester) to benchmark live/paper strategy expectancy against Delta historical candles.
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Section 3: Top Blocked / Skipped Signal Reasons (Persisted Ledger) */}
      {signalLedgerStats && signalLedgerStats.blockedReasonSummary.length > 0 && (
        <div className="panel-delta p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#F8FAFC]">
                Top Persisted Gate &amp; Risk Skips ({tradingMode})
              </h3>
              <p className="text-xs text-[#94A3B8]">
                Most frequent reasons signals did not execute in the persisted signal ledger
              </p>
            </div>
            <span className="text-xs font-mono text-[#94A3B8]">
              {signalLedgerStats.blockedCount} total blocks
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {signalLedgerStats.blockedReasonSummary.slice(0, 6).map((item, i) => (
              <div
                key={i}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-md bg-[#0E1626] border border-[#23324B] text-xs"
              >
                <span className="text-[#E2E8F0] truncate" title={item.reason}>
                  {item.reason}
                </span>
                <span className="font-mono font-semibold text-[#F59E0B] shrink-0 tabular-nums">
                  {item.count}x
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
