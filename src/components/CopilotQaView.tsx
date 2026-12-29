import React, { useState } from 'react';
import { RefreshCw, ChevronDown, ChevronUp, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type {
  ApplicationQAReport,
  BugReportRecord,
  QACategory,
  QACheckStatus,
} from '../types/copilotGovernance';

interface CopilotQaViewProps {
  qa: ApplicationQAReport | null;
  isLoading: boolean;
  error: string | null;
  activeUiMode: 'PAPER' | 'LIVE';
  onRefresh: () => void;
}

const CATEGORY_LABELS: Record<QACategory, string> = {
  UI_INTEGRITY: 'UI Integrity',
  API_INTEGRITY: 'API Integrity',
  CALCULATION_INTEGRITY: 'Calculations',
  STATE_INTEGRITY: 'State & Sync',
  STRATEGY_INTEGRITY: 'Strategies',
};

function statusTone(status: QACheckStatus): string {
  switch (status) {
    case 'PASS':
      return 'text-[#10B981]';
    case 'WARNING':
      return 'text-[#F59E0B]';
    case 'FAIL':
      return 'text-[#F87171]';
    default:
      return 'text-[#94A3B8]';
  }
}

function severityTone(sev: BugReportRecord['severity']): string {
  if (sev === 'CRITICAL' || sev === 'HIGH') return 'text-[#F87171]';
  if (sev === 'MEDIUM' || sev === 'LOW') return 'text-[#F59E0B]';
  return 'text-[#94A3B8]';
}

function formatTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const CopilotQaView: React.FC<CopilotQaViewProps> = ({
  qa,
  isLoading,
  error,
  activeUiMode,
  onRefresh,
}) => {
  const [section, setSection] = useState<'CHECKS' | 'BUGS' | 'TESTS'>('CHECKS');
  const [expandedBugId, setExpandedBugId] = useState<string | null>(null);

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 scrollbar-thin">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12px] font-semibold text-[#E2E8F0]">Application QA &amp; Root-Cause Engine</div>
          <div className="text-[10.5px] text-[#94A3B8]">
            {activeUiMode} mode · Diagnostic only · Auto-code edits disabled
          </div>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#23324B] bg-[#141E30] hover:bg-[#1B283E] px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
          Run QA
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-[#23324B] bg-[#141E30] px-3 py-2 text-[11px] text-[#F87171] flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!qa && isLoading && (
        <div className="space-y-2">
          <div className="h-14 rounded-md bg-[#141E30] border border-[#23324B] animate-pulse" />
          <div className="h-24 rounded-md bg-[#141E30] border border-[#23324B] animate-pulse" />
        </div>
      )}

      {qa && (
        <>
          {/* 5-Pillar QA Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
            {(Object.keys(CATEGORY_LABELS) as QACategory[]).map((cat) => {
              const c = qa.categoryCounts[cat];
              const tone = c.fail > 0 ? 'text-[#F87171]' : c.warning > 0 ? 'text-[#F59E0B]' : c.pass > 0 ? 'text-[#10B981]' : 'text-[#94A3B8]';
              return (
                <div key={cat} className="rounded-md border border-[#23324B] bg-[#141E30] px-2.5 py-2 min-w-0">
                  <div className="text-[10px] text-[#94A3B8] truncate">{CATEGORY_LABELS[cat]}</div>
                  <div className={`font-mono text-[11px] font-semibold tabular-nums mt-0.5 ${tone}`}>
                    {c.pass}P · {c.warning}W · {c.fail}F
                  </div>
                </div>
              );
            })}
            <div className="rounded-md border border-[#23324B] bg-[#141E30] px-2.5 py-2 min-w-0">
              <div className="text-[10px] text-[#94A3B8] truncate">Test Coverage</div>
              <div className="font-mono text-[11px] font-semibold tabular-nums text-[#38BDF8] mt-0.5">
                {qa.testFrameworkSummary.coveredDomains}/{qa.testFrameworkSummary.totalDomains} domains
              </div>
            </div>
          </div>

          {/* Sub-navigation */}
          <div className="flex items-center gap-1 p-1 rounded-md bg-[#0A101D] border border-[#23324B]">
            {([
              ['CHECKS', `Checks & RCA (${qa.rootCauseGroups.length})`],
              ['BUGS', `Bug Reports (${qa.bugReports.length})`],
              ['TESTS', `Test Registry (${qa.testFrameworkSummary.registeredTestFiles})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSection(key)}
                className={`flex-1 py-1 px-2 rounded text-[10.5px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition ${
                  section === key ? 'bg-[#141E30] text-[#38BDF8]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {section === 'CHECKS' && (
            <div className="space-y-3">
              {/* Self-Audit 6-point check */}
              <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold text-[#E2E8F0]">Self-Audit Checklist</span>
                  <span className={`font-mono text-[10.5px] font-semibold ${qa.selfAudit.overallReady ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
                    {qa.selfAudit.overallReady ? 'READY' : 'WITH CAVEATS'}
                  </span>
                </div>
                <div className="space-y-1.5 border-t border-[#23324B] pt-2">
                  {Object.entries(qa.selfAudit.checks).map(([k, val]) => (
                    <div key={k} className="flex items-start justify-between gap-2 text-[11px]">
                      <span className="text-[#94A3B8] leading-snug">{val.detail}</span>
                      <span className={`font-mono text-[10px] shrink-0 ${val.passed ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
                        {val.passed ? 'OK' : 'CHECK'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Root-Cause Analysis Correlator */}
              {qa.rootCauseGroups.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold text-[#E2E8F0] px-0.5">Root-Cause Correlation</div>
                  {qa.rootCauseGroups.map((g) => (
                    <div key={g.id} className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className={`font-mono font-semibold ${severityTone(g.severity)}`}>
                          {g.severity} · {g.mode}
                        </span>
                        <span className="font-mono text-[10px] text-[#94A3B8]">
                          Confidence: {g.confidence}
                        </span>
                      </div>
                      <div className="text-[11.5px] font-medium text-[#E2E8F0] leading-snug">
                        {g.primaryRootCause}
                      </div>
                      <div className="text-[10.5px] text-[#94A3B8] leading-relaxed">
                        {g.distinctionFromSymptoms}
                      </div>
                      <div className="text-[10px] font-mono text-[#38BDF8] break-words">
                        Signals: {g.correlatedSignals.join(' · ')}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Individual QA Checks */}
              <div className="rounded-md border border-[#23324B] bg-[#141E30] divide-y divide-[#23324B]">
                {qa.checks.map((chk) => (
                  <div key={chk.id} className="px-3 py-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-medium text-[#E2E8F0] truncate">{chk.label}</span>
                      <span className={`font-mono text-[10.5px] font-semibold shrink-0 ${statusTone(chk.status)}`}>
                        {chk.status}
                      </span>
                    </div>
                    <div className="text-[10.5px] text-[#94A3B8] leading-snug">{chk.summary}</div>
                    <div className="text-[9.5px] font-mono text-[#94A3B8]/80">
                      {CATEGORY_LABELS[chk.category]} · {chk.mode} · {chk.reproducible ? 'Reproducible' : 'Unobserved'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'BUGS' && (
            <div className="space-y-2">
              {qa.bugReports.length === 0 ? (
                <div className="rounded-md border border-[#23324B] bg-[#141E30] p-4 text-center space-y-1">
                  <CheckCircle2 className="w-4 h-4 text-[#10B981] mx-auto" />
                  <div className="text-[12px] font-medium text-[#E2E8F0]">No open bug reports for {qa.mode}</div>
                  <div className="text-[10.5px] text-[#94A3B8]">
                    Verified issues from API, worker, calculation, and UI checks appear here automatically.
                  </div>
                </div>
              ) : (
                qa.bugReports.map((b) => {
                  const isExp = expandedBugId === b.issueId;
                  return (
                    <div key={b.issueId} className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5">
                      <button
                        type="button"
                        onClick={() => setExpandedBugId(isExp ? null : b.issueId)}
                        className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-[10.5px] font-mono">
                            <span className={severityTone(b.severity)}>{b.severity}</span>
                            <span className="text-[#94A3B8]"> · {b.confirmationStatus} · {b.resolutionStatus}</span>
                          </div>
                          <div className="text-[11.5px] font-medium text-[#E2E8F0] leading-snug">
                            {b.affectedModule}
                          </div>
                          <div className="text-[10.5px] text-[#94A3B8] line-clamp-2">{b.errorMessage}</div>
                        </div>
                        {isExp ? (
                          <ChevronUp className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 mt-0.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 mt-0.5" />
                        )}
                      </button>

                      {isExp && (
                        <div className="border-t border-[#23324B] pt-2 space-y-1.5 text-[10.5px] text-[#94A3B8]">
                          <div className="font-mono tabular-nums text-[10px]">
                            ID: {b.issueId} · Freq: {b.frequency}x · First: {formatTime(b.firstOccurrenceMs)} · Last: {formatTime(b.lastOccurrenceMs)}
                          </div>
                          <div><span className="text-[#E2E8F0]">Root Cause:</span> {b.potentialRootCause}</div>
                          <div><span className="text-[#E2E8F0]">Suggested Fix:</span> {b.suggestedCorrection}</div>
                          <div><span className="text-[#E2E8F0]">Files/Services:</span> {b.filesOrServicesInvolved.join(', ')}</div>
                          <div><span className="text-[#E2E8F0]">Regression Tests:</span> {b.regressionTestsRequired.join(', ')}</div>
                          <div className="border-t border-[#23324B] pt-1.5 space-y-1">
                            <div className="text-[#38BDF8] font-medium">Change Impact Analysis (No Auto-Edit)</div>
                            <div><span className="text-[#E2E8F0]">Strategies:</span> {b.changeImpact.strategiesAffected.join(', ')}</div>
                            <div><span className="text-[#E2E8F0]">Live/Paper:</span> {b.changeImpact.livePaperImpact}</div>
                            <div><span className="text-[#E2E8F0]">Compatibility:</span> {b.changeImpact.apiOrDbCompatibility}</div>
                            <div><span className="text-[#E2E8F0]">Rollback:</span> {b.changeImpact.rollbackPlan}</div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {section === 'TESTS' && (
            <div className="space-y-2">
              <div className="rounded-md border border-[#23324B] bg-[#141E30] px-3 py-2 text-[10.5px] text-[#94A3B8] flex items-center gap-2">
                <Info className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span>
                  Reuses existing <span className="font-mono text-[#E2E8F0]">{qa.testFrameworkSummary.primaryFramework}</span> runner — {qa.testFrameworkSummary.registeredTestFiles} files mapped across {qa.testFrameworkSummary.coveredDomains}/{qa.testFrameworkSummary.totalDomains} domains.
                </span>
              </div>
              <div className="rounded-md border border-[#23324B] bg-[#141E30] divide-y divide-[#23324B]">
                {qa.testRegistry.map((t) => (
                  <div key={t.id} className="px-3 py-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-mono text-[#E2E8F0] truncate">{t.testFile}</span>
                      <span className={`font-mono text-[10px] shrink-0 ${t.status === 'REGISTERED' ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
                        {t.status === 'REGISTERED' ? 'READY' : 'MISSING'}
                      </span>
                    </div>
                    <div className="text-[10.5px] text-[#94A3B8] leading-snug">{t.description}</div>
                    <div className="text-[9.5px] font-mono text-[#38BDF8] truncate">{t.domain}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
