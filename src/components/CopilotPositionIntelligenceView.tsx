import React, { useState } from 'react';
import {
  RefreshCw,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  ShieldAlert,
  Radar,
  Layers,
} from 'lucide-react';
import type {
  GlobalMarketOpportunity,
  GlobalMarketScannerResult,
  PositionIssueBucket,
  PositionValidationBatchResponse,
  PositionValidationReport,
  PositionValidationStatus,
  StrategyCompatibilityRow,
} from '../types/copilotIntelligence';

interface CopilotPositionIntelligenceViewProps {
  validation: PositionValidationBatchResponse | null;
  scanner: GlobalMarketScannerResult | null;
  isLoading: boolean;
  error: string | null;
  activeUiMode: 'PAPER' | 'LIVE';
  onRefresh: () => void;
}

function statusTone(status: PositionValidationStatus): string {
  switch (status) {
    case 'VALID':
      return 'text-[#10B981]';
    case 'VALID_BUT_WEAKENING':
      return 'text-[#F59E0B]';
    case 'NEEDS_ATTENTION':
    case 'INVALIDATED':
      return 'text-[#F87171]';
    default:
      return 'text-[#94A3B8]';
  }
}

function bucketLabel(bucket: PositionIssueBucket): string {
  switch (bucket) {
    case 'MARKET_THESIS_INVALIDATION':
      return 'Market Thesis Invalidation';
    case 'EXECUTION_FAILURE':
      return 'Execution Failure';
    case 'PROTECTIVE_ORDER_FAILURE':
      return 'Protective-Order Failure';
    case 'DATA_SYNCHRONIZATION_FAILURE':
      return 'Data Sync Failure';
    case 'ORDINARY_VOLATILITY':
      return 'Ordinary Volatility (Thesis Valid)';
    default:
      return 'No Active Fault';
  }
}

function qualityTone(q: GlobalMarketOpportunity['qualityAssessment']): string {
  switch (q) {
    case 'HIGH':
      return 'text-[#10B981]';
    case 'MODERATE':
      return 'text-[#38BDF8]';
    case 'WATCH_ONLY':
      return 'text-[#F59E0B]';
    default:
      return 'text-[#94A3B8]';
  }
}

function fitTone(fit: StrategyCompatibilityRow['fitLevel']): string {
  switch (fit) {
    case 'OPTIMAL':
      return 'text-[#10B981]';
    case 'ACCEPTABLE':
      return 'text-[#38BDF8]';
    case 'BLOCKED':
      return 'text-[#F87171]';
    default:
      return 'text-[#94A3B8]';
  }
}

function formatPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '—';
  return `$${val.toLocaleString(undefined, {
    minimumFractionDigits: val >= 1000 ? 1 : 2,
    maximumFractionDigits: val >= 100 ? 2 : 4,
  })}`;
}

function formatSignedPnl(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : '-'}$${Math.abs(val).toFixed(2)}`;
}

function formatFreshness(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'Unverified';
  if (ms < 1000) return `${Math.round(ms)}ms ago`;
  return `${Math.round(ms / 1000)}s ago`;
}

export const CopilotPositionIntelligenceView: React.FC<CopilotPositionIntelligenceViewProps> = ({
  validation,
  scanner,
  isLoading,
  error,
  activeUiMode,
  onRefresh,
}) => {
  const [subView, setSubView] = useState<'POSITIONS' | 'SCANNER' | 'COMPATIBILITY'>('POSITIONS');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedCompatPair, setSelectedCompatPair] = useState<string>('BTCUSDT');

  const compatInstruments = Object.keys(scanner?.compatibilityByInstrument || {});
  const activeCompatPair = compatInstruments.includes(selectedCompatPair)
    ? selectedCompatPair
    : compatInstruments[0] || '';
  const compatRows = activeCompatPair ? scanner?.compatibilityByInstrument[activeCompatPair] || [] : [];

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 scrollbar-thin">
      {/* Top Toolbar */}
      <div className="flex items-center justify-between gap-2 rounded-md border border-[#23324B] bg-[#141E30] px-3 py-2">
        <div className="min-w-0">
          <div className="text-[12px] font-display font-semibold text-[#E2E8F0] truncate">
            Position Reviewer &amp; Market Scanner
          </div>
          <div className="text-[10.5px] text-[#94A3B8] truncate">
            {activeUiMode} mode · Read-only advisory layer · Ownership preserved
          </div>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          className="flex items-center gap-1 rounded-md border border-[#23324B] bg-[#0E1626] hover:border-[#38BDF8]/50 px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin text-[#38BDF8]' : 'text-[#94A3B8]'}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Sub-Navigation */}
      <div className="flex items-center gap-1 p-1 rounded-md bg-[#0A101D] border border-[#23324B]">
        <button
          type="button"
          onClick={() => setSubView('POSITIONS')}
          className={`flex-1 py-1.5 px-2 rounded text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
            subView === 'POSITIONS'
              ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
              : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
          }`}
        >
          Open Positions ({validation?.totalOpenPositions ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSubView('SCANNER')}
          className={`flex-1 py-1.5 px-2 rounded text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
            subView === 'SCANNER'
              ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
              : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
          }`}
        >
          Scanner ({scanner?.opportunities.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSubView('COMPATIBILITY')}
          className={`flex-1 py-1.5 px-2 rounded text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
            subView === 'COMPATIBILITY'
              ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
              : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
          }`}
        >
          Strategies
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 text-[11.5px] text-[#F87171]">
          {error}
        </div>
      )}

      {isLoading && !validation && !scanner ? (
        <div className="space-y-2">
          <div className="h-24 rounded-md border border-[#23324B] bg-[#141E30] animate-pulse" />
          <div className="h-24 rounded-md border border-[#23324B] bg-[#141E30] animate-pulse" />
        </div>
      ) : subView === 'POSITIONS' ? (
        <div className="space-y-2.5">
          {!validation || validation.reports.length === 0 ? (
            <div className="rounded-md border border-[#23324B] bg-[#141E30] p-4 text-center space-y-1">
              <div className="text-[12px] font-semibold text-[#E2E8F0]">
                No Open {activeUiMode} Positions
              </div>
              <div className="text-[11px] text-[#94A3B8]">
                Active {activeUiMode} perpetual and options positions will be independently audited here against strategy rules, exchange SL sync, and MTF structure.
              </div>
            </div>
          ) : (
            validation.reports.map((rep: PositionValidationReport) => {
              const isOpen = expandedId === rep.positionId;
              return (
                <div
                  key={rep.positionId}
                  className="rounded-md border border-[#23324B] bg-[#141E30] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedId(isOpen ? null : rep.positionId)}
                    className="w-full text-left p-3 space-y-2 hover:bg-[#1B283E]/50 transition cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-[12.5px] font-semibold text-[#E2E8F0] truncate">
                          {rep.rawSymbol} · {rep.direction} ({rep.contracts} cts)
                        </div>
                        <div className="text-[10.5px] text-[#94A3B8] truncate">
                          {rep.mode} · {rep.strategyName} (Owner Preserved) · Stage {rep.profitLadderStage}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className={`font-mono text-[11px] font-semibold tabular-nums ${statusTone(rep.status)}`}>
                          {rep.status}
                        </span>
                        {isOpen ? (
                          <ChevronUp className="w-3.5 h-3.5 text-[#94A3B8]" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8]" />
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-[#23324B] text-[10.5px]">
                      <div>
                        <span className="text-[#94A3B8] block">Entry / Mark</span>
                        <span className="font-mono text-[#E2E8F0] tabular-nums">
                          {formatPrice(rep.entryPrice)} / {formatPrice(rep.currentPrice)}
                        </span>
                      </div>
                      <div>
                        <span className="text-[#94A3B8] block">SL / Exchange SL</span>
                        <span className={`font-mono tabular-nums ${
                          rep.exchangeSlStatus === 'VERIFIED' || rep.exchangeSlStatus === 'NOT_APPLICABLE_OPTIONS'
                            ? 'text-[#10B981]'
                            : 'text-[#F87171]'
                        }`}>
                          {formatPrice(rep.activeStopLoss)} · {rep.exchangeSlStatus}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[#94A3B8] block">Unrealized P&amp;L</span>
                        <span className={`font-mono tabular-nums ${
                          (rep.unrealizedPnlUsd ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                        }`}>
                          {formatSignedPnl(rep.unrealizedPnlUsd)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[10px] text-[#94A3B8] pt-1">
                      <span>Class: {bucketLabel(rep.primaryIssueCategory)}</span>
                      <span className="font-mono tabular-nums">Data: {formatFreshness(rep.dataFreshnessMs)}</span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="px-3 pb-3 pt-2 border-t border-[#23324B] bg-[#0E1626] space-y-2.5 text-[11px]">
                      <div className="space-y-1">
                        <div className="text-[#94A3B8] font-medium">Entry Reason &amp; Thesis</div>
                        <div className="text-[#E2E8F0]">{rep.entryReason}</div>
                        <div className="text-[#94A3B8]">{rep.tradeThesis}</div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 border-t border-[#23324B] pt-2 font-mono text-[10.5px] tabular-nums">
                        <div>
                          <span className="text-[#94A3B8]">Initial SL:</span>{' '}
                          <span className="text-[#E2E8F0]">{formatPrice(rep.initialStopLoss)}</span>
                        </div>
                        <div>
                          <span className="text-[#94A3B8]">Invalidation:</span>{' '}
                          <span className="text-[#F59E0B]">{formatPrice(rep.invalidationLevel)}</span>
                        </div>
                        <div>
                          <span className="text-[#94A3B8]">Target:</span>{' '}
                          <span className="text-[#10B981]">{formatPrice(rep.currentTarget)}</span>
                        </div>
                        <div>
                          <span className="text-[#94A3B8]">Liq Dist:</span>{' '}
                          <span className="text-[#E2E8F0]">
                            {rep.distanceToLiquidationPct !== null ? `${rep.distanceToLiquidationPct}%` : '—'}
                          </span>
                        </div>
                      </div>

                      {/* MTF Breakdown */}
                      <div className="space-y-1 border-t border-[#23324B] pt-2 text-[10.5px]">
                        <div className="text-[#94A3B8] font-medium">Multi-Timeframe &amp; SMC Structure</div>
                        <div className="text-[#E2E8F0]">4H: {rep.timeframes.trend4h}</div>
                        <div className="text-[#E2E8F0]">1H: {rep.timeframes.trend1h}</div>
                        <div className="text-[#E2E8F0]">15M: {rep.timeframes.structure15m}</div>
                        <div className="text-[#E2E8F0]">5M: {rep.timeframes.structure5m}</div>
                        <div className="text-[#94A3B8]">BOS/CHoCH: {rep.timeframes.bosChoch}</div>
                        <div className="text-[#94A3B8]">Sweep: {rep.timeframes.liquiditySweep}</div>
                        <div className="text-[#94A3B8]">FVG: {rep.timeframes.fvgStatus}</div>
                      </div>

                      {/* Strategy-Specific Checklist */}
                      {rep.strategyChecklist.length > 0 && (
                        <div className="space-y-1 border-t border-[#23324B] pt-2 text-[10.5px]">
                          <div className="text-[#94A3B8] font-medium">Strategy-Specific Validation Checks</div>
                          {rep.strategyChecklist.map((chk, idx) => (
                            <div key={idx} className="flex items-start justify-between gap-2">
                              <span className="text-[#E2E8F0]">{chk.label}</span>
                              <span className={`font-mono shrink-0 ${
                                chk.passed === true
                                  ? 'text-[#10B981]'
                                  : chk.passed === false
                                  ? 'text-[#F87171]'
                                  : 'text-[#94A3B8]'
                              }`}>
                                {chk.passed === true ? 'PASS' : chk.passed === false ? 'FAIL' : 'N/A'}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {rep.supportingEvidence.length > 0 && (
                        <div className="space-y-0.5 border-t border-[#23324B] pt-2 text-[10.5px]">
                          <div className="text-[#10B981] font-medium">Supporting Evidence</div>
                          {rep.supportingEvidence.map((ev, i) => (
                            <div key={i} className="text-[#E2E8F0]">· {ev}</div>
                          ))}
                        </div>
                      )}

                      {rep.deteriorationReasons.length > 0 && (
                        <div className="space-y-0.5 border-t border-[#23324B] pt-2 text-[10.5px]">
                          <div className="text-[#F87171] font-medium">Deterioration / Fault Reasons</div>
                          {rep.deteriorationReasons.map((d, i) => (
                            <div key={i} className="text-[#E2E8F0]">· {d}</div>
                          ))}
                        </div>
                      )}

                      <div className="space-y-1 border-t border-[#23324B] pt-2 text-[10.5px]">
                        <div className="text-[#38BDF8] font-medium">
                          Advisory Recommendations (Next Review: {rep.recommendedNextReview})
                        </div>
                        {rep.recommendations.map((rec, i) => (
                          <div key={i} className="text-[#E2E8F0]">· {rec}</div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : subView === 'SCANNER' ? (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-[11px] text-[#94A3B8] px-0.5">
            <span className="flex items-center gap-1.5">
              <Radar className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Scanned {scanner?.scannedInstrumentsCount ?? 0} verified instrument(s)</span>
            </span>
            <span className="text-[10px]">Advisory only — not auto-approved</span>
          </div>

          {scanner && scanner.skippedStaleOrUnavailable.length > 0 && (
            <div className="rounded-md border border-[#23324B] bg-[#0E1626] p-2.5 text-[10.5px] space-y-1">
              <div className="text-[#F59E0B] font-medium">
                Skipped Stale / Unavailable Instruments ({scanner.skippedStaleOrUnavailable.length})
              </div>
              {scanner.skippedStaleOrUnavailable.map((sk) => (
                <div key={sk.instrument} className="text-[#94A3B8]">
                  · {sk.instrument}: {sk.reason}
                </div>
              ))}
            </div>
          )}

          {!scanner || scanner.opportunities.length === 0 ? (
            <div className="rounded-md border border-[#23324B] bg-[#141E30] p-4 text-center text-[11px] text-[#94A3B8]">
              No high-confidence market conditions verified on current exchange data.
            </div>
          ) : (
            scanner.opportunities.map((opp) => (
              <div
                key={opp.id}
                className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5 text-[11px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-[#E2E8F0] truncate">
                      {opp.instrument} · {opp.directionalBias} · {opp.opportunityType.replace(/_/g, ' ')}
                    </div>
                    <div className="text-[10px] text-[#94A3B8] truncate">
                      {opp.market} · {opp.timeframe} · Strategy: {opp.applicableStrategyName}
                    </div>
                  </div>
                  <span className={`font-mono text-[11px] font-semibold tabular-nums shrink-0 ${qualityTone(opp.qualityAssessment)}`}>
                    {opp.qualityAssessment} ({opp.confidenceScore}%)
                  </span>
                </div>

                <div className="space-y-0.5 text-[10.5px] text-[#E2E8F0] pt-1 border-t border-[#23324B]">
                  {opp.evidence.map((ev, i) => (
                    <div key={i}>· {ev}</div>
                  ))}
                </div>

                <div className="text-[10.5px] text-[#94A3B8]">
                  <span className="text-[#E2E8F0]">Confirmation needed:</span> {opp.confirmationRequired.join(' · ')}
                </div>
                <div className="text-[10.5px] text-[#94A3B8]">
                  <span className="text-[#F59E0B]">Invalidation:</span> {opp.keyInvalidationCondition}
                </div>
                {opp.whyNotSuitableYet && (
                  <div className="text-[10.5px] text-[#F59E0B]">
                    Caution: {opp.whyNotSuitableYet}
                  </div>
                )}
                <div className="flex items-center justify-between text-[9.5px] font-mono text-[#94A3B8] tabular-nums pt-0.5">
                  <span>Mark {formatPrice(opp.metrics.markPrice)} · ADX {opp.metrics.adx15m ?? '—'}</span>
                  <span>Data: {new Date(opp.marketDataTimestampMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="flex items-center gap-1.5 text-[#94A3B8]">
              <Layers className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Strategy Compatibility</span>
            </span>
            {compatInstruments.length > 0 && (
              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                {compatInstruments.map((sym) => (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => setSelectedCompatPair(sym)}
                    className={`px-2 py-1 rounded text-[10px] font-mono transition cursor-pointer whitespace-nowrap shrink-0 ${
                      activeCompatPair === sym
                        ? 'bg-[#1B283E] text-[#38BDF8] border border-[#38BDF8]/40'
                        : 'bg-[#141E30] text-[#94A3B8] border border-[#23324B]'
                    }`}
                  >
                    {sym.replace(/USDT$/i, '')}
                  </button>
                ))}
              </div>
            )}
          </div>

          {compatRows.length === 0 ? (
            <div className="rounded-md border border-[#23324B] bg-[#141E30] p-4 text-center text-[11px] text-[#94A3B8]">
              Compatibility evaluation requires verified market candles.
            </div>
          ) : (
            compatRows.map((row) => (
              <div
                key={row.strategyId}
                className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#E2E8F0]">{row.strategyName}</span>
                  <span className={`font-mono font-semibold ${fitTone(row.fitLevel)}`}>
                    {row.fitLevel}
                  </span>
                </div>
                <div className="text-[10.5px] text-[#E2E8F0]">{row.reason}</div>
                <div className="text-[9.5px] text-[#94A3B8]">{row.note}</div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
