import type { HealthScopeMode, HealthSeverity, HealthIssueStatus } from './copilotHealth';

// ============================================================
// PART 5 — GLOBAL APPLICATION QA AND BUG DETECTION ENGINE
// ============================================================

export type QACategory =
  | 'UI_INTEGRITY'
  | 'API_INTEGRITY'
  | 'CALCULATION_INTEGRITY'
  | 'STATE_INTEGRITY'
  | 'STRATEGY_INTEGRITY';

export type QACheckStatus = 'PASS' | 'WARNING' | 'FAIL' | 'UNKNOWN';

export interface QACheckItem {
  id: string;
  category: QACategory;
  label: string;
  mode: HealthScopeMode;
  status: QACheckStatus;
  summary: string;
  evidence: Record<string, string | number | boolean | null>;
  reproducible: boolean;
  checkedAtMs: number;
}

export interface BugReportRecord {
  issueId: string;
  affectedModule: string;
  category: QACategory;
  severity: HealthSeverity;
  confirmationStatus: 'CONFIRMED' | 'SUSPECTED';
  mode: HealthScopeMode;
  errorMessage: string;
  evidence: Record<string, string | number | boolean | null>;
  firstOccurrenceMs: number;
  lastOccurrenceMs: number;
  frequency: number;
  potentialRootCause: string;
  suggestedCorrection: string;
  filesOrServicesInvolved: string[];
  regressionTestsRequired: string[];
  resolutionStatus: HealthIssueStatus;
  changeImpact: ChangeImpactAnalysis;
}

export interface ChangeImpactAnalysis {
  affectedFiles: string[];
  dependentModules: string[];
  strategiesAffected: string[];
  livePaperImpact: string;
  apiOrDbCompatibility: string;
  requiredTests: string[];
  rollbackPlan: string;
  autoModified: false;
}

export type AutomatedTestCoverageDomain =
  | 'PAGE_RENDERING'
  | 'API_CONTRACTS'
  | 'CRITICAL_CALCULATIONS'
  | 'STATE_TRANSITIONS'
  | 'MODE_ISOLATION'
  | 'STRATEGY_CONFIG_INTEGRITY'
  | 'POSITION_RECONCILIATION'
  | 'PROTECTIVE_ORDER_VERIFICATION'
  | 'PROFIT_LADDER_CONSISTENCY'
  | 'MOBILE_DESKTOP_UI';

export interface AutomatedTestRegistryEntry {
  id: string;
  domain: AutomatedTestCoverageDomain;
  testFile: string;
  command: string;
  description: string;
  framework: 'node:test (tsx)';
  status: 'REGISTERED' | 'MISSING_COVERAGE';
  notes?: string;
}

export interface RootCauseCorrelationGroup {
  id: string;
  mode: HealthScopeMode;
  primaryRootCause: string;
  distinctionFromSymptoms: string;
  correlatedSignals: string[];
  symptoms: string[];
  metadata: {
    timestampRangeMs: [number, number];
    services: string[];
    workerIds: string[];
    requestIds: string[];
    endpoints: string[];
    buildVersion: string | null;
    recentConfigContext: string;
  };
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  severity: HealthSeverity;
}

export interface SelfAuditChecklist {
  checkedAtMs: number;
  mode: 'LIVE' | 'PAPER';
  checks: {
    sourceDataCurrent: { passed: boolean; detail: string };
    executionModeIsolated: { passed: boolean; detail: string };
    relevantApisResponding: { passed: boolean; detail: string };
    calculationsReproducible: { passed: boolean; detail: string };
    evidenceSufficient: { passed: boolean; detail: string };
    confirmedVsAssumedSeparated: { passed: boolean; detail: string };
  };
  overallReady: boolean;
  caveats: string[];
}

export interface ApplicationQAReport {
  evaluatedAtMs: number;
  mode: 'LIVE' | 'PAPER';
  isDiagnosticOnly: true;
  autoCodeModificationDisabled: true;
  categoryCounts: Record<QACategory, { pass: number; warning: number; fail: number; unknown: number }>;
  checks: QACheckItem[];
  bugReports: BugReportRecord[];
  rootCauseGroups: RootCauseCorrelationGroup[];
  testRegistry: AutomatedTestRegistryEntry[];
  testFrameworkSummary: {
    primaryFramework: string;
    registeredTestFiles: number;
    coveredDomains: number;
    totalDomains: number;
    missingDomains: AutomatedTestCoverageDomain[];
    lastDiagnosticRunAtMs: number | null;
    lastDiagnosticRunPassed: boolean | null;
  };
  selfAudit: SelfAuditChecklist;
}

// ============================================================
// PART 6 — AI RECOMMENDATION AND CONTROLLED ACTION ENGINE
// ============================================================

export type AuthorizationLevel = 'OBSERVE' | 'ANALYZE' | 'RECOMMEND' | 'ACT_WITH_APPROVAL';

export interface AuthorizationLevelSpec {
  level: AuthorizationLevel;
  rank: 1 | 2 | 3 | 4;
  title: string;
  allowedActions: string[];
  enforcedGuardrail: string;
}

export type RestrictedOperationId =
  | 'PLACE_OR_CLOSE_LIVE_ORDER'
  | 'MODIFY_EXCHANGE_PROTECTIVE_ORDER'
  | 'CHANGE_SL_OR_TP'
  | 'CHANGE_POSITION_SIZE'
  | 'CHANGE_RISK_LIMITS'
  | 'MODIFY_KILL_SWITCH'
  | 'CHANGE_EXCHANGE_API_PERMISSIONS'
  | 'BYPASS_GATE_OR_RISK_ENGINE'
  | 'DEPLOY_TRADING_CODE'
  | 'MODIFY_AUTOPILOT_AUTHORITY';

export interface SystemOptimizationSnapshot {
  evaluatedAtMs: number;
  apiAvgLatencyMs: number | null;
  apiP95LatencyMs: number | null;
  apiErrorRatePct: number | null;
  apiRateLimitedCount: number;
  apiTotalRequests: number;
  wsConnected: boolean;
  wsClientCount: number;
  eventLoopLagP95Ms: number | null;
  memoryRssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  heapUtilizationPct: number;
  liveWorkerCycleMs: number | null;
  paperWorkerCycleMs: number | null;
  backgroundFailedJobs: number;
  pollingPressure: 'LOW' | 'MODERATE' | 'HIGH' | 'UNKNOWN';
  observations: string[];
}

export interface StrategyPerformanceRow {
  strategyKey: string;
  strategyLabel: string;
  mode: 'LIVE' | 'PAPER';
  closedTrades: number;
  sufficientSample: boolean;
  sampleWarning: string | null;
  winCount: number;
  lossCount: number;
  winRatePct: number | null;
  avgWinUsd: number | null;
  avgLossUsd: number | null;
  profitFactor: number | null;
  netPnlAfterFeesUsd: number;
  totalFeesUsd: number;
  avgSlippagePct: number | null;
  maxDrawdownUsd: number;
  avgHoldingMinutes: number | null;
  longStats: { trades: number; netPnlUsd: number; winRatePct: number | null };
  shortStats: { trades: number; netPnlUsd: number; winRatePct: number | null };
  byRegime: Array<{ regime: string; trades: number; netPnlUsd: number }>;
  byTimeframe: Array<{ timeframe: string; trades: number; netPnlUsd: number }>;
  bySignalQualityBucket: Array<{ bucket: string; trades: number; netPnlUsd: number }>;
}

export interface CopilotRecommendation {
  id: string;
  domain: 'SYSTEM' | 'STRATEGY' | 'DATA_QUALITY' | 'UX_PERFORMANCE' | 'RELIABILITY';
  mode: HealthScopeMode;
  identifiedIssue: string;
  supportingEvidence: string;
  whyItMatters: string;
  proposedImprovement: string;
  expectedBenefit: string;
  potentialRiskOrSideEffect: string;
  modulesAndFilesAffected: string[];
  testsRequired: string[];
  approvalRequirement: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  insufficientSampleFlag: boolean;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'RESEARCHING' | 'DISMISSED';
  createdAtMs: number;
  updatedAtMs: number;
}

export type PermittedGatewayToolId =
  | 'RUN_DIAGNOSTIC_CHECK'
  | 'GENERATE_SYSTEM_REPORT'
  | 'REFRESH_EVENTS_CACHE'
  | 'RUN_READONLY_RECONCILIATION_AUDIT'
  | 'UPDATE_COPILOT_MONITOR_INTERVALS';

export interface GatewayToolDefinition {
  toolId: PermittedGatewayToolId;
  title: string;
  description: string;
  requiredLevel: 'ACT_WITH_APPROVAL';
  modeAware: boolean;
  expectedImpact: string;
  inputSchemaSummary: string;
  isNonTradingOnly: true;
}

export interface ActionApprovalRequest {
  approvalId: string;
  toolId: PermittedGatewayToolId | string;
  mode: 'LIVE' | 'PAPER';
  requestedBy: string;
  reason: string;
  params: Record<string, string | number | boolean | null>;
  exactActionDescription: string;
  expectedImpact: string;
  idempotencyKey: string;
  permissionCheck: 'APPROVED_LEVEL_4_PENDING_CONFIRMATION' | 'DENIED_RESTRICTED_OPERATION' | 'DENIED_INVALID_TOOL';
  status: 'PENDING_APPROVAL' | 'EXECUTED' | 'REJECTED' | 'DENIED' | 'FAILED' | 'EXPIRED';
  createdAtMs: number;
  expiresAtMs: number;
  decidedAtMs: number | null;
  approvedBy: string | null;
  executionResult: Record<string, unknown> | null;
  errorMessage: string | null;
}

export interface GatewayActionAuditEntry {
  auditId: string;
  timestampMs: number;
  mode: 'LIVE' | 'PAPER';
  userRequest: string;
  copilotAnalysis: string;
  proposedAction: string;
  toolId: string;
  permissionCheck: string;
  approvalIdentity: string | null;
  approvalTimestampMs: number | null;
  executedOperation: string | null;
  outcome: 'PENDING' | 'SUCCEEDED' | 'REJECTED' | 'DENIED' | 'FAILED';
  resultSummary: string;
  errorDetails: string | null;
}

export interface Part6RecommendationsPayload {
  evaluatedAtMs: number;
  mode: 'LIVE' | 'PAPER';
  activeMaxLevel: AuthorizationLevel;
  authorizationLevels: AuthorizationLevelSpec[];
  restrictedOperations: Array<{ id: RestrictedOperationId; reason: string; blockedAutonomously: true }>;
  systemOptimization: SystemOptimizationSnapshot;
  strategyPerformance: {
    mode: 'LIVE' | 'PAPER';
    totalClosedTrades: number;
    minSampleThreshold: number;
    note: string;
    strategies: StrategyPerformanceRow[];
  };
  recommendations: CopilotRecommendation[];
  gatewayTools: GatewayToolDefinition[];
  pendingApprovals: ActionApprovalRequest[];
  actionAuditTrail: GatewayActionAuditEntry[];
}

// ============================================================
// PART 7 — GLOBAL COPILOT BACKEND ARCHITECTURE
// ============================================================

export type CopilotServiceComponentId =
  | 'CopilotOrchestrator'
  | 'GlobalContextService'
  | 'SystemHealthMonitor'
  | 'PositionValidationEngine'
  | 'MarketIntelligenceEngine'
  | 'ApplicationQAEngine'
  | 'RecommendationEngine'
  | 'CopilotActionGateway'
  | 'CopilotMemoryService'
  | 'CopilotAuditService';

export interface CopilotComponentStatus {
  id: CopilotServiceComponentId;
  status: 'AVAILABLE' | 'DEGRADED' | 'UNAVAILABLE';
  reusesExistingModule: string;
  readOnlyOrIsolated: boolean;
  lastActivityAtMs: number | null;
  lastError: string | null;
  detail: string;
}

export type MonitoringJobId =
  | 'URGENT_EVENT_WATCH'
  | 'SYNC_HEALTH_CHECK'
  | 'POSITION_VALIDATION_CYCLE'
  | 'APP_DIAGNOSTICS_CYCLE'
  | 'PERFORMANCE_ANOMALY_CYCLE'
  | 'DAILY_OUTLOOK_REPORT';

export interface MonitoringJobState {
  id: MonitoringJobId;
  label: string;
  intervalMs: number;
  enabled: boolean;
  inFlight: boolean;
  lastAttemptAtMs: number | null;
  lastSuccessAtMs: number | null;
  lastDurationMs: number | null;
  lastStatus: 'IDLE' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT';
  consecutiveFailures: number;
  nextBackoffMs: number;
  lastError: string | null;
  runCount: number;
  suppressedDuplicateAlerts: number;
}

export interface CopilotSchedulerConfig {
  syncHealthIntervalMs: number;
  positionValidationIntervalMs: number;
  appDiagnosticsIntervalMs: number;
  performanceAnomalyIntervalMs: number;
  dailyReportIntervalMs: number;
  jobTimeoutMs: number;
  enabled: boolean;
}

export interface CopilotKnowledgeEntry {
  id: string;
  category:
    | 'ARCHITECTURE'
    | 'STRATEGY_RULE'
    | 'RISK_RULE'
    | 'GATE_BEHAVIOR'
    | 'AUTOPILOT'
    | 'PROFIT_LADDER'
    | 'OPTIONS_LAB'
    | 'KNOWN_BUG'
    | 'APPROVED_FIX'
    | 'DESIGN_DECISION';
  title: string;
  summary: string;
  source: string;
  version: string;
  lastUpdatedAtMs: number;
  authoritative: true;
  aiOverwriteBlocked: true;
}

export interface CopilotAuditRecord {
  id: string;
  timestampMs: number;
  mode: HealthScopeMode;
  service: CopilotServiceComponentId;
  eventType: 'QUERY' | 'DIAGNOSTIC' | 'SCHEDULER_RUN' | 'APPROVAL_EVENT' | 'FAILURE_ISOLATION';
  summary: string;
  dataSources: string[];
  outcome: 'OK' | 'DEGRADED' | 'DENIED' | 'FAILED';
  detail?: string;
}

export interface CopilotArchitectureSnapshot {
  evaluatedAtMs: number;
  mode: 'LIVE' | 'PAPER';
  overallCopilotStatus: 'AVAILABLE' | 'DEGRADED' | 'UNAVAILABLE';
  failureIsolationVerified: true;
  tradingEngineCoupling: 'NONE_OBSERVER_ONLY';
  components: CopilotComponentStatus[];
  scheduler: {
    config: CopilotSchedulerConfig;
    jobs: MonitoringJobState[];
    activeAlertsCount: number;
    recentAlerts: Array<{
      key: string;
      severity: HealthSeverity;
      mode: HealthScopeMode;
      message: string;
      lastEmittedAtMs: number;
    }>;
  };
  knowledgeBase: {
    totalEntries: number;
    version: string;
    aiOverwriteBlocked: true;
    entries: CopilotKnowledgeEntry[];
  };
  auditTrail: CopilotAuditRecord[];
}

export interface CopilotOrchestratorResponse {
  query: string;
  mode: 'LIVE' | 'PAPER';
  intent:
    | 'SYSTEM_HEALTH'
    | 'POSITION_VALIDATION'
    | 'MARKET_EVENTS'
    | 'QA_AND_BUGS'
    | 'RECOMMENDATIONS'
    | 'ARCHITECTURE_AND_RULES'
    | 'RESTRICTED_ACTION_REFUSAL'
    | 'GENERAL_SUMMARY';
  servicesConsulted: CopilotServiceComponentId[];
  answerSummary: string;
  keyFindings: string[];
  selfAuditNote: string;
  isAdvisoryOnly: true;
  completedAtMs: number;
}
