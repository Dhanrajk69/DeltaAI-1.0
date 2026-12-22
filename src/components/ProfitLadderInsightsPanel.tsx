import React, { useMemo } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell,
} from 'recharts';
import { Layers, TrendingUp, Activity, Target } from 'lucide-react';
import { ClosedTrade } from '../types';
import { computeProfitLadderAnalytics } from '../utils/profitLadderAnalytics';

interface ProfitLadderInsightsPanelProps {
  history: ClosedTrade[];
  currencyPrefix: string;
  exchangeRate: number;
  tradingMode: 'PAPER' | 'LIVE';
}

const FUNNEL_COLORS = ['#38BDF8', '#0EA5E9', '#10B981', '#059669', '#F59E0B'];

function formatSignedMoney(usd: number, prefix: string, rate: number): string {
  const val = usd * rate;
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}${prefix}${Math.abs(val).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export const ProfitLadderInsightsPanel: React.FC<ProfitLadderInsightsPanelProps> = ({
  history,
  currencyPrefix,
  exchangeRate,
  tradingMode,
}) => {
  const report = useMemo(() => computeProfitLadderAnalytics(history), [history]);

  const chartData = useMemo(
    () =>
      report.stepReachFunnel.map((s) => ({
        name: s.label.startsWith('RUNNER') ? 'RUNNER' : s.label.replace('STEP ', 'S').split(' · ')[0],
        fullLabel: s.label,
        reachRatePct: s.reachRatePct,
        reachedCount: s.reachedCount,
      })),
    [report.stepReachFunnel]
  );

  return (
    <div className="space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Target className="w-4 h-4 text-[#38BDF8] shrink-0" />
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-[#E2E8F0] truncate">
              Profit Ladder Reach &amp; Runner Giveback ({tradingMode})
            </h3>
            <p className="text-[11px] text-[#94A3B8]">
              Evaluated strictly on {report.totalEvaluatedTrades} strategy-tagged {tradingMode.toLowerCase()} trades (STEP 01–04 + RUNNER)
            </p>
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 font-mono-numbers">
        <div className="bg-[#060B14] border border-[#23324B] rounded-lg p-3.5">
          <div className="flex items-center justify-between text-[11px] font-sans text-[#94A3B8]">
            <span>STEP 04 Target Hit Rate</span>
            <Target className="w-3.5 h-3.5 text-[#10B981]" />
          </div>
          <div className="text-xl font-bold text-[#10B981] mt-1">
            {report.stepReachFunnel[3]?.reachRatePct ?? 0}%
          </div>
          <div className="text-[10.5px] text-[#64748B] mt-0.5">
            {report.stepReachFunnel[3]?.reachedCount ?? 0} of {report.totalEvaluatedTrades} trades
          </div>
        </div>

        <div className="bg-[#060B14] border border-[#23324B] rounded-lg p-3.5">
          <div className="flex items-center justify-between text-[11px] font-sans text-[#94A3B8]">
            <span>Extended Runner Exits</span>
            <TrendingUp className="w-3.5 h-3.5 text-[#F59E0B]" />
          </div>
          <div className="text-xl font-bold text-[#F59E0B] mt-1">
            {report.runnerTradesCount}
          </div>
          <div className="text-[10.5px] text-[#64748B] mt-0.5">
            vs {report.flatTargetExitsCount} flat STEP 04 exits
          </div>
        </div>

        <div className="bg-[#060B14] border border-[#23324B] rounded-lg p-3.5">
          <div className="flex items-center justify-between text-[11px] font-sans text-[#94A3B8]">
            <span>Runner Avg vs Target</span>
            <Activity className="w-3.5 h-3.5 text-[#38BDF8]" />
          </div>
          <div
            className={`text-xl font-bold mt-1 ${
              report.runnerDeltaVsTargetUsd > 0
                ? 'text-[#10B981]'
                : report.runnerDeltaVsTargetUsd < 0
                ? 'text-[#F87171]'
                : 'text-[#E2E8F0]'
            }`}
          >
            {report.runnerTradesCount > 0
              ? formatSignedMoney(report.runnerDeltaVsTargetUsd, currencyPrefix, exchangeRate)
              : '—'}
          </div>
          <div className="text-[10.5px] text-[#64748B] mt-0.5">
            Avg realized:{' '}
            {report.runnerTradesCount > 0
              ? formatSignedMoney(report.runnerAvgRealisedUsd, currencyPrefix, exchangeRate)
              : '—'}
          </div>
        </div>

        <div className="bg-[#060B14] border border-[#23324B] rounded-lg p-3.5">
          <div className="flex items-center justify-between text-[11px] font-sans text-[#94A3B8]">
            <span>Avg Runner Giveback</span>
            <Layers className="w-3.5 h-3.5 text-[#F87171]" />
          </div>
          <div className="text-xl font-bold text-[#F87171] mt-1">
            {report.runnerTradesCount > 0
              ? `${currencyPrefix}${(report.runnerAvgGivebackUsd * exchangeRate).toFixed(2)}`
              : '—'}
          </div>
          <div className="text-[10.5px] text-[#64748B] mt-0.5">
            {report.runnerTradesCount > 0
              ? `${report.runnerAvgGivebackPct}% of est. peak · ${report.earlyStopExitsCount} early stops`
              : `${report.earlyStopExitsCount} early stop-outs`}
          </div>
        </div>
      </div>

      {/* Funnel Chart */}
      <div className="bg-[#060B14] border border-[#23324B] rounded-lg p-3.5">
        <div className="text-xs font-semibold text-[#E2E8F0] mb-2">
          Milestone Reach Rate Funnel (% of Strategy Trades Reaching Each Step)
        </div>
        <div className="h-[210px] w-full min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
              <XAxis dataKey="name" tick={{ fill: '#94A3B8', fontSize: 11 }} />
              <YAxis domain={[0, 100]} unit="%" tick={{ fill: '#94A3B8', fontSize: 11 }} />
              <Tooltip
                formatter={(val: any, _name: any, item: any) => [
                  `${val}% (${item?.payload?.reachedCount ?? 0} trades)`,
                  item?.payload?.fullLabel || 'Reach Rate',
                ]}
                contentStyle={{
                  backgroundColor: '#0E1626',
                  border: '1px solid #23324B',
                  borderRadius: '8px',
                  fontSize: '11px',
                  color: '#E2E8F0',
                }}
              />
              <Bar dataKey="reachRatePct" radius={[4, 4, 0, 0]}>
                {chartData.map((entry, idx) => (
                  <Cell key={entry.name} fill={FUNNEL_COLORS[idx % FUNNEL_COLORS.length]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Per-Strategy Breakdown Table */}
      <div className="bg-[#060B14] border border-[#23324B] rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs font-mono-numbers">
            <thead className="bg-[#0E1626] border-b border-[#23324B] text-[10.5px] uppercase tracking-wider text-[#94A3B8]">
              <tr>
                <th className="text-left px-3 py-2.5 font-sans">Strategy</th>
                <th className="text-right px-3 py-2.5">Trades</th>
                <th className="text-right px-3 py-2.5">S01 (25%)</th>
                <th className="text-right px-3 py-2.5">S02 (50%)</th>
                <th className="text-right px-3 py-2.5">S03 (75%)</th>
                <th className="text-right px-3 py-2.5">S04 (100%)</th>
                <th className="text-right px-3 py-2.5">Runners</th>
                <th className="text-right px-3 py-2.5">Avg PnL</th>
                <th className="text-right px-3 py-2.5">Avg Giveback</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]">
              {report.strategyBreakdown.map((row) => (
                <tr key={row.key} className="hover:bg-[#0E1626]/60 transition-colors">
                  <td className="px-3 py-2.5 font-sans font-medium text-[#E2E8F0] whitespace-nowrap">
                    {row.label}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#CBD5E1]">{row.tradeCount}</td>
                  <td className="px-3 py-2.5 text-right text-[#38BDF8]">
                    {row.tradeCount > 0 ? `${row.step00Pct}%` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#38BDF8]">
                    {row.tradeCount > 0 ? `${row.step01Pct}%` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#10B981]">
                    {row.tradeCount > 0 ? `${row.step02Pct}%` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold text-[#10B981]">
                    {row.tradeCount > 0 ? `${row.step03Pct}%` : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#F59E0B]">{row.runnerCount}</td>
                  <td
                    className={`px-3 py-2.5 text-right font-semibold ${
                      row.avgNetPnlUsd > 0
                        ? 'text-[#10B981]'
                        : row.avgNetPnlUsd < 0
                        ? 'text-[#F87171]'
                        : 'text-[#94A3B8]'
                    }`}
                  >
                    {row.tradeCount > 0
                      ? formatSignedMoney(row.avgNetPnlUsd, currencyPrefix, exchangeRate)
                      : '—'}
                  </td>
                  <td className="px-3 py-2.5 text-right text-[#F87171]">
                    {row.runnerCount > 0
                      ? `${currencyPrefix}${(row.avgGivebackUsd * exchangeRate).toFixed(2)}`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
