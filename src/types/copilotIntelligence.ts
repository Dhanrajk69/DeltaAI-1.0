export type PositionValidationStatus =
  | 'VALID'
  | 'VALID_BUT_WEAKENING'
  | 'NEEDS_ATTENTION'
  | 'INVALIDATED'
  | 'DATA_UNAVAILABLE';

export type PositionIssueBucket =
  | 'NONE'
  | 'MARKET_THESIS_INVALIDATION'
  | 'EXECUTION_FAILURE'
  | 'PROTECTIVE_ORDER_FAILURE'
  | 'DATA_SYNCHRONIZATION_FAILURE'
  | 'ORDINARY_VOLATILITY';

export type ExchangeSlStatus =
  | 'VERIFIED'
  | 'MISSING'
  | 'MISMATCH'
  | 'NOT_APPLICABLE_OPTIONS'
  | 'UNVERIFIED';

export interface StrategyCheckItem {
  label: string;
  passed: boolean | null;
  detail: string;
}

export interface PositionValidationReport {
  positionId: string;
  symbol: string;
  rawSymbol: string;
  contractType: 'perpetual' | 'option';
  mode: 'LIVE' | 'PAPER';
  ownerStrategyId: string;
  strategyName: string;
  strategyOwnershipPreserved: true;
  signalId: string | null;
  entryReason: string;
  tradeThesis: string;
  direction: 'LONG' | 'SHORT';
  contracts: number;
  entryPrice: number;
  currentPrice: number | null;
  invalidationLevel: number | null;
  initialStopLoss: number | null;
  activeStopLoss: number | null;
  exchangeStopLoss: number | null;
  exchangeSlExists: boolean;
  exchangeSlStatus: ExchangeSlStatus;
  appVsExchangeSlDiffPct: number | null;
  profitLadderStage: number;
  currentTarget: number | null;
  unrealizedPnlUsd: number | null;
  expectedUnrealizedPnlUsd: number | null;
  pnlConsistent: boolean | null;
  feesUsd: number | null;
  fundingUsd: number | null;
  liquidationPrice: number | null;
  distanceToLiquidationPct: number | null;
  timeframes: {
    trend4h: string;
    trend1h: string;
    structure15m: string;
    structure5m: string;
    bosChoch: string;
    liquiditySweep: string;
    fvgStatus: string;
  };
  strategyChecklist: StrategyCheckItem[];
  status: PositionValidationStatus;
  primaryIssueCategory: PositionIssueBucket;
  thesisValid: boolean | null;
  supportingEvidence: string[];
  deteriorationReasons: string[];
  recommendations: string[];
  recommendedNextReview: string;
  dataFreshnessMs: number | null;
  evaluatedAtMs: number;
  isAdvisoryOnly: true;
}

export interface PositionValidationBatchResponse {
  evaluatedAtMs: number;
  mode: 'LIVE' | 'PAPER';
  totalOpenPositions: number;
  statusCounts: {
    valid: number;
    weakening: number;
    needsAttention: number;
    invalidated: number;
    dataUnavailable: number;
  };
  reports: PositionValidationReport[];
  isAdvisoryOnly: true;
}

export type ScannerOpportunityType =
  | 'TREND_CONTINUATION'
  | 'BREAKOUT_RETEST'
  | 'RANGE_REVERSAL'
  | 'TREND_EXHAUSTION'
  | 'LIQUIDITY_SWEEP'
  | 'FVG_OPPORTUNITY'
  | 'UNUSUAL_VOLUME'
  | 'OI_CHANGE'
  | 'FUNDING_ANOMALY'
  | 'VOLATILITY_SHIFT'
  | 'OPTIONS_REGIME';

export interface StrategyCompatibilityRow {
  strategyId:
    | 'EMA_9_21_MOMENTUM_5M'
    | 'PA_SNIPER_25'
    | 'CAMARILLA_SNAPBACK_25'
    | 'UNIFIED_MTF_PULLBACK'
    | 'SMC_FVG_SWEEP'
    | 'OPTIONS_LAB';
  strategyName: string;
  compatible: boolean;
  fitLevel: 'OPTIMAL' | 'ACCEPTABLE' | 'UNFAVORABLE' | 'BLOCKED';
  reason: string;
  note: string;
}

export interface GlobalMarketOpportunity {
  id: string;
  instrument: string;
  market: 'PERPETUAL' | 'OPTIONS';
  timeframe: string;
  opportunityType: ScannerOpportunityType;
  directionalBias: 'LONG' | 'SHORT' | 'NEUTRAL' | 'RANGE_NEUTRAL';
  applicableStrategyId: string;
  applicableStrategyName: string;
  evidence: string[];
  confirmationRequired: string[];
  keyInvalidationCondition: string;
  whyNotSuitableYet: string | null;
  qualityAssessment: 'HIGH' | 'MODERATE' | 'LOW' | 'WATCH_ONLY';
  confidenceScore: number;
  metrics: {
    markPrice: number;
    adx15m: number | null;
    adx1h: number | null;
    rsi5m: number | null;
    volumeRatio: number | null;
    atrPct: number | null;
    fundingRatePct: number | null;
    openInterestUsd: number | null;
  };
  marketDataTimestampMs: number;
  isAdvisoryOnly: true;
}

export interface GlobalMarketScannerResult {
  evaluatedAtMs: number;
  mode: 'LIVE' | 'PAPER';
  scannedInstrumentsCount: number;
  skippedStaleOrUnavailable: Array<{
    instrument: string;
    reason: string;
  }>;
  opportunities: GlobalMarketOpportunity[];
  compatibilityByInstrument: Record<string, StrategyCompatibilityRow[]>;
  isAdvisoryOnly: true;
}

export type ExternalVerificationStatus =
  | 'CONFIRMED'
  | 'PROVIDER_FORECAST'
  | 'MARKET_INTERPRETATION'
  | 'AI_ANALYSIS'
  | 'UNVERIFIED';

export interface EventPositionExposure {
  symbol: string;
  mode: 'LIVE' | 'PAPER';
  side: string;
  reason: string;
}

export interface CopilotEconomicEvent {
  id: string;
  title: string;
  countryOrRegion: string;
  category: 'CENTRAL_BANK' | 'INFLATION' | 'LABOR' | 'GDP' | 'INDIA_MACRO' | 'MACRO';
  importance: 'HIGH' | 'MEDIUM' | 'LOW';
  scheduledTimestampMs: number;
  scheduledIst: string;
  originalTimezone: string;
  scheduledOriginalTz: string;
  forecast: string | null;
  previous: string | null;
  actual: string | null;
  verificationStatus: ExternalVerificationStatus;
  providerName: string;
  sourceUrl: string | null;
  lastUpdatedMs: number;
  affectedInstruments: string[];
  exposedStrategies: string[];
  impactSummary: string;
  uncertaintyNote: string;
  whatToMonitor: string[];
  exposedOpenPositions: EventPositionExposure[];
  disagreementNote: string | null;
}

export interface CopilotCryptoEvent {
  id: string;
  title: string;
  category:
    | 'ETF'
    | 'EXCHANGE'
    | 'TOKEN_UNLOCK'
    | 'PROTOCOL'
    | 'REGULATORY'
    | 'SECURITY'
    | 'DERIVATIVES_ANOMALY'
    | 'LIQUIDITY_VOLATILITY';
  importance: 'HIGH' | 'MEDIUM' | 'LOW';
  publishedAtMs: number | null;
  retrievedAtMs: number;
  scheduledIst: string | null;
  summary: string;
  impactAnalysis: string;
  affectedInstruments: string[];
  exposedStrategies: string[];
  uncertaintyNote: string;
  whatToMonitor: string[];
  exposedOpenPositions: EventPositionExposure[];
  verificationStatus: ExternalVerificationStatus;
  confidencePct: number | null;
  sourceName: string;
  sourceUrl: string | null;
  sentiment: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'MIXED';
  disagreementNote: string | null;
}

export interface CopilotEventNotificationPrefs {
  upcomingEventsEnabled: boolean;
  highImpactWarningsEnabled: boolean;
  eventTimeRemindersEnabled: boolean;
  positionExposureAlertsEnabled: boolean;
  postEventVolatilityEnabled: boolean;
  reminderLeadMinutes: number;
  updatedAtMs: number;
}

export interface CopilotEventAlertItem {
  id: string;
  alertType:
    | 'UPCOMING'
    | 'HIGH_IMPACT'
    | 'REMINDER'
    | 'POSITION_EXPOSURE'
    | 'POST_EVENT_VOLATILITY';
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'INFO';
  title: string;
  message: string;
  eventId: string;
  timestampMs: number;
  istTime: string;
}

export interface ExternalProviderStatus {
  provider: string;
  status: 'AVAILABLE' | 'DEGRADED' | 'UNAVAILABLE';
  lastCheckedMs: number;
  detail: string;
  url?: string;
}

export interface CopilotEventsIntelligencePayload {
  retrievedAtMs: number;
  mode: 'LIVE' | 'PAPER';
  providersStatus: ExternalProviderStatus[];
  economicCalendar: CopilotEconomicEvent[];
  cryptoEvents: CopilotCryptoEvent[];
  alerts: CopilotEventAlertItem[];
  preferences: CopilotEventNotificationPrefs;
  disagreements: string[];
  isAdvisoryOnly: true;
}
