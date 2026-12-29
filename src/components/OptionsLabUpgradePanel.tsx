import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  ShieldAlert,
  Activity,
  Layers,
  AlertTriangle,
} from 'lucide-react';
import {
  computeAdaptiveOptionsPositionSize,
  computeOptionsNetStrategyPnl,
  computeSpotIvScenarioMatrix,
  evaluateOptionsAdjustmentAdvisory,
  evaluateOptionsChainFreshness,
  evaluateOptionsStagedProfitPlan,
  recommendOptionsStrategy,
  validateOptionsStrategyRisk,
  type OptionsChainLegQuote,
  type OptionsMode,
} from '../utils/optionsLabIntelligence';

export interface OptionsLabUpgradePanelProps {
  mode: OptionsMode;
  strategyName: string;
  legs: OptionsChainLegQuote[];
  currentSpot: number;
  maxProfitUsd: number;
  maxLossUsd: number | null;
  marginRequiredUsd: number;
  availableCollateralUsd: number;
  existingExposureUsd?: number;
  approvedRiskBudgetUsd: number;
  isPositionActive: boolean;
  trendBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  adx14?: number | null;
  historicalVolPct?: number | null;
  dteDays?: number | null;
  allLegsReconciled?: boolean;
  peakNetPnlUsd?: number;
}

type PanelTab = 'OVERVIEW' | 'SIZING_TP' | 'ADVISOR_SIM';

export const OptionsLabUpgradePanel: React.FC<OptionsLabUpgradePanelProps> = ({
  mode,
  strategyName,
  legs,
  currentSpot,
  maxProfitUsd,
  maxLossUsd,
  marginRequiredUsd,
  availableCollateralUsd,
  existingExposureUsd = 0,
  approvedRiskBudgetUsd,
  isPositionActive,
  trendBias = 'NEUTRAL',
  adx14 = null,
  historicalVolPct = null,
  dteDays = null,
  allLegsReconciled = true,
  peakNetPnlUsd,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<PanelTab>('OVERVIEW');

  const analysis = useMemo(() => {
    const chain = evaluateOptionsChainFreshness({
      legs,
      requireQuoteTimestamp: false,
    });
    const pnl = computeOptionsNetStrategyPnl({
      mode,
      legs,
    });
    const risk = validateOptionsStrategyRisk({
      mode,
      legs,
      underlyingSpot: currentSpot,
      maxTheoreticalLossUsd: maxLossUsd,
      marginRequiredUsd,
      availableCollateralUsd,
      existingExposureUsd,
      maxRiskBudgetUsd: approvedRiskBudgetUsd > 0 ? approvedRiskBudgetUsd : undefined,
      allowUnboundedLoss: false,
    });

    const totalContracts = Math.max(
      1,
      legs.reduce((min, l) => Math.min(min, Math.max(1, Number(l.contracts || 1))), Infinity) === Infinity
        ? 1
        : legs.reduce((min, l) => Math.min(min, Math.max(1, Number(l.contracts || 1))), Infinity)
    );
    const maxLossPerLot =
      maxLossUsd !== null && maxLossUsd > 0 ? maxLossUsd / totalContracts : 0;
    const marginPerLot = marginRequiredUsd > 0 ? marginRequiredUsd / totalContracts : 0;
    const minBookDepth = legs.reduce<number | undefined>((acc, l) => {
      const sz = l.action === 'BUY' ? Number(l.askSize ?? 0) : Number(l.bidSize ?? 0);
      if (!Number.isFinite(sz) || sz <= 0) return acc;
      return acc === undefined ? sz : Math.min(acc, sz);
    }, undefined);

    const sizing = computeAdaptiveOptionsPositionSize({
      mode,
      approvedRiskBudgetUsd,
      maxNetLossPerLotUsd: maxLossPerLot,
      marginPerLotUsd: marginPerLot,
      availableMarginUsd: availableCollateralUsd,
      maxLiquidityLots: minBookDepth,
      existingExposureUsd,
    });

    const stagedTp = evaluateOptionsStagedProfitPlan({
      mode,
      maxProfitUsd: maxProfitUsd > 0 ? maxProfitUsd : Math.max(1, approvedRiskBudgetUsd * 2),
      maxLossUsd: maxLossUsd && maxLossUsd > 0 ? maxLossUsd : Math.max(1, approvedRiskBudgetUsd),
      currentNetLiquidationPnlUsd: isPositionActive ? pnl.netLiquidationStrategyPnlUsd : 0,
      peakNetLiquidationPnlUsd: isPositionActive ? peakNetPnlUsd : 0,
      hoursToExpiry: dteDays !== null ? dteDays * 24 : undefined,
    });

    const recommendation = recommendOptionsStrategy({
      trendBias,
      adx14,
      ivPct: risk.greeksSummary.averageIvPct,
      historicalVolPct,
    });

    const advisory = evaluateOptionsAdjustmentAdvisory({
      mode,
      currentMaxLossUsd: maxLossUsd ?? 0,
      availableCollateralUsd,
      netDelta: risk.greeksSummary.netDelta,
      dteDays: dteDays ?? risk.dteDays,
      allLegsReconciled,
    });

    const scenarioMatrix =
      legs.length > 0 && currentSpot > 0
        ? computeSpotIvScenarioMatrix({
            legs: legs.map((l) => ({
              id: l.id,
              symbol: l.symbol,
              type: l.type,
              action: l.action,
              strike: l.strike,
              contracts: l.contracts,
              contractValue: l.contractValue,
              entryPremium: l.entryPremium,
              markPremium: l.markPremium,
              expiryTimestampUtc: l.expiryTimestampUtc,
              dte: l.dte ?? dteDays ?? 2,
              iv: l.iv,
              greeksSource: l.greeksSource,
            })),
            currentSpot,
            spotShocksPct: [-5, -2.5, 0, 2.5, 5],
            ivShocksPct: [-15, 0, 15],
            daysElapsed: 0,
          })
        : null;

    return {
      chain,
      pnl,
      risk,
      sizing,
      stagedTp,
      recommendation,
      advisory,
      scenarioMatrix,
    };
  }, [
    mode,
    legs,
    currentSpot,
    maxProfitUsd,
    maxLossUsd,
    marginRequiredUsd,
    availableCollateralUsd,
    existingExposureUsd,
    approvedRiskBudgetUsd,
    isPositionActive,
    peakNetPnlUsd,
    dteDays,
    trendBias,
    adx14,
    historicalVolPct,
    allLegsReconciled,
  ]);

  const statusTone = (ok: boolean) =>
    ok ? 'text-[#10B981] bg-[#10B981]/10 border-[#10B981]/40' : 'text-[#F87171] bg-[#F87171]/10 border-[#F87171]/40';

  return (
    <section
      className="rounded-lg border border-[#23324B] bg-[#0E1626] p-2.5 space-y-2 font-mono text-[10px] min-w-0 max-w-full"
      aria-label="Options Lab Reliability and Analytics"
      data-testid="options-lab-upgrade-panel"
      data-mode={mode}
    >
      {/* Compact Header Strip */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer min-w-0"
        aria-expanded={expanded}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Layers className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span className="font-sans text-[11px] font-semibold text-slate-200 truncate">
            Options Lab Reliability &amp; Intelligence
          </span>
          <span className="text-[9.5px] text-slate-500 uppercase shrink-0">· {mode}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <span className={`px-1.5 py-0.5 rounded border text-[8.5px] font-semibold ${statusTone(analysis.chain.passed)}`}>
            CHAIN {analysis.chain.passed ? 'OK' : 'WARN'}
          </span>
          <span className={`px-1.5 py-0.5 rounded border text-[8.5px] font-semibold ${statusTone(analysis.risk.passed)}`}>
            RISK {analysis.risk.passed ? 'OK' : 'BLOCK'}
          </span>
          <span className={`px-1.5 py-0.5 rounded border text-[8.5px] font-semibold ${statusTone(analysis.sizing.approved)}`}>
            {analysis.sizing.approved ? `${analysis.sizing.approvedLots} LOTS` : 'SIZE 0'}
          </span>
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          )}
        </div>
      </button>

      {analysis.pnl.markVsLiquidationDivergence && (
        <div className="flex items-center gap-1.5 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 px-2 py-1 text-[9.5px] text-[#F59E0B] font-sans">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            Mark P&amp;L shows ${analysis.pnl.netMarkStrategyPnlUsd.toFixed(2)}, but executable bid/ask liquidation is ${analysis.pnl.netLiquidationStrategyPnlUsd.toFixed(2)}.
          </span>
        </div>
      )}

      {expanded && (
        <div className="pt-2 border-t border-[#23324B] space-y-2">
          {/* Tabs */}
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'OVERVIEW', label: 'P0 Chain · P&L · Greeks' },
                { id: 'SIZING_TP', label: 'P1 Sizing & TP1–TP3' },
                { id: 'ADVISOR_SIM', label: 'Advisor & Scenario Sim' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-2 py-1 rounded border text-[9.5px] font-semibold cursor-pointer transition-colors ${
                  tab === t.id
                    ? 'bg-[#38BDF8] text-[#082F49] border-[#38BDF8]'
                    : 'bg-[#141E30] text-slate-300 border-[#23324B] hover:text-slate-100'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'OVERVIEW' && (
            <div className="space-y-2 text-[9.5px]">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 tabular-nums">
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Net Mark P&amp;L</div>
                  <div className={analysis.pnl.netMarkStrategyPnlUsd >= 0 ? 'text-[#10B981] font-bold' : 'text-[#F87171] font-bold'}>
                    ${analysis.pnl.netMarkStrategyPnlUsd.toFixed(2)}
                  </div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Net Bid/Ask Liq</div>
                  <div className={analysis.pnl.netLiquidationStrategyPnlUsd >= 0 ? 'text-[#10B981] font-bold' : 'text-[#F87171] font-bold'}>
                    ${analysis.pnl.netLiquidationStrategyPnlUsd.toFixed(2)}
                  </div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Fees / GST / Slip</div>
                  <div className="text-slate-200">
                    ${analysis.pnl.totalFeesUsd.toFixed(2)} / ${analysis.pnl.totalGstUsd.toFixed(2)} / ${analysis.pnl.totalEstimatedSlippageUsd.toFixed(2)}
                  </div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Risk Structure</div>
                  <div className={analysis.risk.isDefinedRisk ? 'text-[#10B981] font-bold' : 'text-[#F87171] font-bold'}>
                    {analysis.risk.isDefinedRisk ? 'DEFINED RISK' : 'UNBOUNDED'}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 tabular-nums text-[9px]">
                <div className="rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1">
                  Δ {analysis.risk.greeksSummary.netDelta !== null ? analysis.risk.greeksSummary.netDelta.toFixed(4) : '—'}
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1">
                  Γ {analysis.risk.greeksSummary.netGamma !== null ? analysis.risk.greeksSummary.netGamma.toFixed(6) : '—'}
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1">
                  Θ {analysis.risk.greeksSummary.netTheta !== null ? analysis.risk.greeksSummary.netTheta.toFixed(2) : '—'}
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1">
                  ν {analysis.risk.greeksSummary.netVega !== null ? analysis.risk.greeksSummary.netVega.toFixed(2) : '—'}
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1">
                  IV {analysis.risk.greeksSummary.averageIvPct !== null ? `${analysis.risk.greeksSummary.averageIvPct.toFixed(1)}%` : '—'}
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1">
                  DTE {analysis.risk.dteDays !== null ? analysis.risk.dteDays.toFixed(1) : '—'}
                </div>
              </div>

              {(analysis.risk.blockReasons.length > 0 || analysis.risk.warnings.length > 0) && (
                <div className="rounded border border-[#23324B] bg-[#141E30] px-2 py-1.5 space-y-0.5 font-sans text-[10px]">
                  {analysis.risk.blockReasons.map((r, i) => (
                    <div key={`blk-${i}`} className="flex items-start gap-1 text-[#F87171]">
                      <ShieldAlert className="w-3 h-3 mt-0.5 shrink-0" />
                      <span>{r}</span>
                    </div>
                  ))}
                  {analysis.risk.warnings.map((w, i) => (
                    <div key={`wrn-${i}`} className="flex items-start gap-1 text-[#F59E0B]">
                      <Activity className="w-3 h-3 mt-0.5 shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'SIZING_TP' && (
            <div className="space-y-2 text-[9.5px] tabular-nums">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Approved Lots</div>
                  <div className="text-slate-100 font-bold">
                    {analysis.sizing.approvedLots} ({analysis.sizing.limitingFactor})
                  </div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Risk Budget / Max Loss</div>
                  <div className="text-slate-200">
                    ${analysis.sizing.approvedRiskBudgetUsd.toFixed(2)} / ${analysis.sizing.totalMaxLossUsd.toFixed(2)}
                  </div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Risk / Margin / Liq Lots</div>
                  <div className="text-slate-200">
                    {analysis.sizing.riskBasedLots} / {analysis.sizing.marginBasedLots} / {analysis.sizing.liquidityBasedLots ?? '∞'}
                  </div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Profit Signal</div>
                  <div className="text-[#38BDF8] font-bold">{analysis.stagedTp.exitSignal}</div>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">TP1 (30%)</div>
                  <div className="text-[#10B981] font-semibold">${analysis.stagedTp.tp1Usd.toFixed(2)}</div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">TP2 (50%)</div>
                  <div className="text-[#10B981] font-semibold">${analysis.stagedTp.tp2Usd.toFixed(2)}</div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">TP3 (75%)</div>
                  <div className="text-[#10B981] font-semibold">${analysis.stagedTp.tp3Usd.toFixed(2)}</div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-1.5">
                  <div className="text-[8.5px] text-slate-400">Max-Loss Stop</div>
                  <div className="text-[#F87171] font-semibold">${analysis.stagedTp.maxLossStopUsd.toFixed(2)}</div>
                </div>
              </div>

              <div className="rounded border border-[#23324B] bg-[#141E30] px-2 py-1.5 font-sans text-[10px] text-slate-300">
                {analysis.sizing.skipReason || analysis.stagedTp.reason}
              </div>
            </div>
          )}

          {tab === 'ADVISOR_SIM' && (
            <div className="space-y-2 text-[9.5px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <div className="rounded border border-[#23324B] bg-[#141E30] p-2 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[9px] text-slate-400 uppercase">Candidate Strategy</span>
                    <span className="text-[8.5px] text-[#38BDF8] font-semibold">
                      {analysis.recommendation.ivRegimeLabel}
                    </span>
                  </div>
                  <div className="text-slate-100 font-semibold font-sans text-[11px]">
                    {analysis.recommendation.primaryStrategy}
                  </div>
                  <div className="text-slate-400 font-sans text-[9.5px]">
                    {analysis.recommendation.rationale}
                  </div>
                </div>
                <div className="rounded border border-[#23324B] bg-[#141E30] p-2 space-y-1">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[9px] text-slate-400 uppercase">Adjustment Advisory (Paper First)</span>
                    <span className="inline-flex items-center gap-1 text-[8.5px] text-[#10B981]">
                      <ShieldCheck className="w-3 h-3" />
                      {analysis.advisory.recommendedAction}
                    </span>
                  </div>
                  <div className="text-slate-100 font-sans text-[10px]">
                    {strategyName}: {analysis.advisory.reason}
                  </div>
                </div>
              </div>

              {analysis.scenarioMatrix && (
                <div className="rounded border border-[#23324B] bg-[#141E30] p-2 overflow-x-auto space-y-1">
                  <table className="w-full text-[9px] tabular-nums border-collapse">
                    <thead>
                      <tr className="text-slate-400 border-b border-[#23324B]">
                        <th className="text-left py-0.5 pr-2">IV \ Spot</th>
                        {analysis.scenarioMatrix.spotShocksPct.map((s) => (
                          <th key={s} className="text-right py-0.5 px-1">
                            {s > 0 ? `+${s}%` : `${s}%`}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {analysis.scenarioMatrix.ivShocksPct.map((ivS) => (
                        <tr key={ivS} className="border-b border-[#23324B]/40 last:border-0">
                          <td className="py-0.5 pr-2 text-slate-300 font-semibold">
                            {ivS > 0 ? `+${ivS}%` : `${ivS}%`} IV
                          </td>
                          {analysis.scenarioMatrix!.spotShocksPct.map((spS) => {
                            const cell = analysis.scenarioMatrix!.cells.find(
                              (c) => c.ivShockPct === ivS && c.spotShockPct === spS
                            );
                            const val = cell?.estimatedNetPnlUsd ?? 0;
                            return (
                              <td
                                key={`${ivS}-${spS}`}
                                className={`text-right py-0.5 px-1 ${
                                  val >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                                }`}
                              >
                                {val >= 0 ? `+$${val.toFixed(1)}` : `-$${Math.abs(val).toFixed(1)}`}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
