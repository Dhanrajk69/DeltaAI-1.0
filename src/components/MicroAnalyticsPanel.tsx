import React, { useMemo, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Info, ShieldCheck } from 'lucide-react';
import type { ClosedTrade, TradingMode } from '../types';
import {
  computeMicroPerformanceAnalytics,
  evaluateMicroHealth,
  generateMicroOptimizationRecommendations,
  MICRO_HEALTH_MIN_SCREENING_TRADES,
  type MicroAnalyticsSignalLog,
} from '../micro';

interface MicroAnalyticsPanelProps {
  closedTrades: ReadonlyArray<ClosedTrade>;
  defaultEnvironment?: TradingMode;
  signalLogs?: ReadonlyArray<MicroAnalyticsSignalLog>;
  currencyPrefix?: string;
  exchangeRate?: number;
}

/**
 * Dedicated MICRO_15 Analytics, Health & Advisory Optimization Workspace.
 * Strictly separates PAPER vs LIVE views, distinguishes ACTUAL / SIMULATED / ESTIMATED,
 * flags < 30 trades as INSUFFICIENT_EVIDENCE, and never auto-activates AI recommendations.
 */
export const MicroAnalyticsPanel: React.FC<MicroAnalyticsPanelProps> = React.memo(({
  closedTrades,
  defaultEnvironment = 'PAPER',
  signalLogs = [],
  currencyPrefix = '$',
  exchangeRate = 1,
}) => {
  const [viewMode, setViewMode] = useState<TradingMode>(defaultEnvironment);
  const scale = currencyPrefix === '₹' && exchangeRate > 1 ? exchangeRate : 1;

  const summary = useMemo(
    () =>
      computeMicroPerformanceAnalytics({
        environment: viewMode,
        closedTrades,
        signalLogs,
      }),
    [viewMode, closedTrades, signalLogs]
  );

  const health = useMemo(
    () =>
      evaluateMicroHealth({
        environment: viewMode,
        summary,
        closedTrades,
        signalLogs,
      }),
    [viewMode, summary, closedTrades, signalLogs]
  );

  const recommendations = useMemo(
    () =>
      generateMicroOptimizationRecommendations({
        summary,
        health,
      }),
    [summary, health]
  );

  const fmtMoney = (usd: number) => {
    const val = Math.abs(usd * scale);
    const sign = usd > 0 ? '+' : usd < 0 ? '-' : '';
    return `${sign}${currencyPrefix}${val.toFixed(2)}`;
  };

  const healthBadgeClass =
    health.status === 'HEALTHY'
      ? 'text-[#10B981] border-[#10B981]/40 bg-[#10B981]/10'
      : health.status === 'WATCH'
      ? 'text-[#F59E0B] border-[#F59E0B]/40 bg-[#F59E0B]/10'
      : health.status === 'DEGRADED'
      ? 'text-[#F87171] border-[#F87171]/40 bg-[#F87171]/10'
      : 'text-[#38BDF8] border-[#38BDF8]/40 bg-[#38BDF8]/10';

  return (
    <div className="panel-delta font-mono-numbers p-4 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Activity className="w-4 h-4 text-[#38BDF8] shrink-0" />
          <div>
            <h3 className="text-xs font-bold text-[#E2E8F0]">
              MICRO_15 Performance Analytics &amp; Adaptive Advisory
            </h3>
            <div className="text-[10px] text-[#94A3B8]">
              {summary.configurationVersion} · Data: <strong className="text-[#10B981]">{summary.dataSourceClassification}</strong> · Separate {viewMode} Ledger
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${healthBadgeClass}`}>
            {health.status}
          </span>
          <div className="inline-flex rounded bg-[#060B14] border border-[#23324B] p-0.5 text-[10px]">
            {(['PAPER', 'LIVE'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={`px-2.5 py-1 rounded font-bold transition cursor-pointer ${
                  viewMode === m ? 'bg-[#1B283E] text-[#38BDF8]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B]">
          <div className="text-[9.5px] text-[#94A3B8] uppercase">Closed Trades</div>
          <div className="text-sm font-bold text-[#E2E8F0] mt-0.5">{summary.executedTrades}</div>
          <div className="text-[9.5px] text-[#64748B]">W {summary.winningTrades} · L {summary.losingTrades}</div>
        </div>
        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B]">
          <div className="text-[9.5px] text-[#94A3B8] uppercase">Win Rate</div>
          <div className="text-sm font-bold text-[#10B981] mt-0.5">{summary.winRatePct}%</div>
          <div className="text-[9.5px] text-[#64748B]">Baseline {health.baselineWinRatePct}%</div>
        </div>
        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B]">
          <div className="text-[9.5px] text-[#94A3B8] uppercase">Profit Factor</div>
          <div className="text-sm font-bold text-[#38BDF8] mt-0.5">{summary.profitFactor}x</div>
          <div className="text-[9.5px] text-[#64748B]">Baseline {health.baselineProfitFactor}x</div>
        </div>
        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B]">
          <div className="text-[9.5px] text-[#94A3B8] uppercase">Net Realized P&amp;L</div>
          <div className={`text-sm font-bold mt-0.5 ${summary.netRealizedPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
            {fmtMoney(summary.netRealizedPnlUsd)}
          </div>
          <div className="text-[9.5px] text-[#64748B]">ACTUAL</div>
        </div>
        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B]">
          <div className="text-[9.5px] text-[#94A3B8] uppercase">Max Drawdown</div>
          <div className="text-sm font-bold text-[#F59E0B] mt-0.5">
            {fmtMoney(-summary.maxDrawdownUsd)}
          </div>
          <div className="text-[9.5px] text-[#64748B]">{summary.maxDrawdownPct}%</div>
        </div>
        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B]">
          <div className="text-[9.5px] text-[#94A3B8] uppercase">Fees &amp; Slippage</div>
          <div className="text-sm font-bold text-[#E2E8F0] mt-0.5">
            {fmtMoney(-(summary.tradingFeesUsd + summary.slippageUsd))}
          </div>
          <div className="text-[9.5px] text-[#64748B]">
            Fee {fmtMoney(summary.tradingFeesUsd)} · Slip {fmtMoney(summary.slippageUsd)}
          </div>
        </div>
      </div>

      {/* LONG vs SHORT + Signal Conversion */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B] space-y-1">
          <div className="text-[9.5px] text-[#94A3B8] uppercase font-bold">LONG vs SHORT ({viewMode})</div>
          <div className="flex items-center justify-between">
            <span className="text-[#10B981]">LONG ({summary.longPerformance.trades})</span>
            <span className="text-[#E2E8F0]">{summary.longPerformance.winRatePct}% · {fmtMoney(summary.longPerformance.netPnlUsd)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#F87171]">SHORT ({summary.shortPerformance.trades})</span>
            <span className="text-[#E2E8F0]">{summary.shortPerformance.winRatePct}% · {fmtMoney(summary.shortPerformance.netPnlUsd)}</span>
          </div>
        </div>

        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B] space-y-1">
          <div className="text-[9.5px] text-[#94A3B8] uppercase font-bold">SQS &amp; Regime Breakdown</div>
          {summary.bySqsRange.length === 0 ? (
            <div className="text-[#64748B]">No closed MICRO_15 trades recorded yet.</div>
          ) : (
            summary.bySqsRange.slice(0, 3).map((b) => (
              <div key={b.label} className="flex items-center justify-between gap-2">
                <span className="text-[#94A3B8] truncate">{b.label}</span>
                <span className="text-[#E2E8F0] shrink-0">{b.trades}t · {b.winRatePct}% · {fmtMoney(b.netPnlUsd)}</span>
              </div>
            ))
          )}
        </div>

        <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B] space-y-1">
          <div className="text-[9.5px] text-[#94A3B8] uppercase font-bold">Signal Funnel</div>
          <div className="text-[#E2E8F0]">
            Generated: <strong>{summary.totalGeneratedSignals}</strong> · Qualified: <strong className="text-[#10B981]">{summary.qualifiedSignals}</strong> · Rejected: <strong className="text-[#F59E0B]">{summary.rejectedSignals}</strong>
          </div>
          <div className="text-[#94A3B8]">
            Streaks: {summary.consecutiveWins}W / {summary.consecutiveLosses}L · Validated Missed: {summary.missedOpportunitiesCount}
          </div>
        </div>
      </div>

      {/* Health Screening & Read-Only Advisory Recommendations */}
      <div className="p-3 rounded bg-[#060B14] border border-[#23324B] space-y-2 text-[11px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-[#E2E8F0] flex items-center gap-1.5">
            {health.status === 'INSUFFICIENT_EVIDENCE' ? (
              <Info className="w-3.5 h-3.5 text-[#38BDF8]" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
            )}
            <span>AI Advisory Recommendations (Read-Only · Never Auto-Activated)</span>
          </span>
          <span className="text-[10px] text-[#64748B]">
            Last Evaluated: {new Date(health.evaluatedAt).toLocaleTimeString()}
          </span>
        </div>

        {health.closedTradesCount < MICRO_HEALTH_MIN_SCREENING_TRADES ? (
          <div className="text-[#38BDF8] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              INSUFFICIENT_EVIDENCE ({health.closedTradesCount}/{MICRO_HEALTH_MIN_SCREENING_TRADES} closed trades in {viewMode}). Protected SL, $15 objective, Profit Ladder, and Risk limits remain untouched.
            </span>
          </div>
        ) : recommendations.length === 0 ? (
          <div className="text-[#10B981] flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>No parameter adjustments recommended against current baseline performance.</span>
          </div>
        ) : (
          <div className="space-y-2">
            {recommendations.map((rec) => (
              <div key={rec.id} className="p-2 rounded bg-[#0E1626] border border-[#23324B] space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-[#38BDF8]">{rec.category}</span>
                  <span className="px-1.5 py-0.5 rounded text-[9.5px] bg-[#060B14] border border-[#23324B] text-[#F59E0B]">
                    {rec.validationStatus} · APPROVAL REQUIRED
                  </span>
                </div>
                <div className="text-[#E2E8F0]">{rec.reason}</div>
                <div className="text-[#94A3B8]">Benefit: {rec.expectedBenefit}</div>
                <div className="text-[#64748B]">Tradeoff: {rec.potentialDisadvantages} · Sample: {rec.supportingTradeSample} trades</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
