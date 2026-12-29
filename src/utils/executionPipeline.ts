import type { StrategyContextId } from './strategyContext';
import {
  formatPerSymbolLockConflictMessage,
  hasOpenOptionForSymbol,
  hasOpenPerpetualForSymbol,
  matchesPositionTradingMode,
  resolvePositionAssetType,
  extractOptionUnderlyingKey,
  type PositionAssetType,
  type UnifiedGateItem,
  type UnifiedGatesResult,
  type UnifiedStrategyBadge,
} from './unifiedConfluence';
import { toDeltaExchangeSymbol } from './pairSpecs';
import type { VerifiedMarketIntelligence } from './marketIntelligenceSnapshot';

/**
 * PART 2.1 — STRUCTURED AI CANDIDATE SIGNAL
 * AI analysis output providing candidate opportunities, supporting evidence, and informational confidence.
 * AI confidence is informational only and never overrides Gate decisions.
 */
export type ConfidenceTier = 'STRONG' | 'HIGH' | 'STANDARD' | 'WATCHLIST' | 'REJECT';

export interface ConfidenceTierThresholds {
  strongMin: number;    // default: 90 (90–100)
  highMin: number;      // default: 80 (80–89)
  standardMin: number;  // default: 70 (70–79)
  watchlistMin: number; // default: 60 (60–69); <60 => REJECT
}

export const DEFAULT_CONFIDENCE_TIER_THRESHOLDS: ConfidenceTierThresholds = {
  strongMin: 90,
  highMin: 80,
  standardMin: 70,
  watchlistMin: 60,
};

/**
 * Classifies an existing Trading Intelligence confidence score (0–100) into configurable tiers.
 * Reuses the single existing TI score — never computes a second parallel confidence score.
 */
export function classifySignalConfidenceTier(
  confidence: number,
  thresholds?: Partial<ConfidenceTierThresholds>
): ConfidenceTier {
  const strongMin = thresholds?.strongMin ?? DEFAULT_CONFIDENCE_TIER_THRESHOLDS.strongMin;
  const highMin = thresholds?.highMin ?? DEFAULT_CONFIDENCE_TIER_THRESHOLDS.highMin;
  const standardMin = thresholds?.standardMin ?? DEFAULT_CONFIDENCE_TIER_THRESHOLDS.standardMin;
  const watchlistMin = thresholds?.watchlistMin ?? DEFAULT_CONFIDENCE_TIER_THRESHOLDS.watchlistMin;
  const score = Number.isFinite(confidence) ? Math.max(0, Math.min(100, confidence)) : 0;
  if (score >= strongMin) return 'STRONG';
  if (score >= highMin) return 'HIGH';
  if (score >= standardMin) return 'STANDARD';
  if (score >= watchlistMin) return 'WATCHLIST';
  return 'REJECT';
}

export type SignalConfirmationStatus = 'PENDING' | 'CONFIRMED' | 'INVALIDATED' | 'EXPIRED';

export interface AiCandidateSignal {
  signalId: string;
  symbol: string;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  suggestedStrategy: StrategyContextId;
  tradingMode?: 'PAPER' | 'LIVE';
  aiMarketCondition: string;
  timeframe: string;
  indicatorObservations: Record<string, any>;
  entryZone: { low: number; high: number; target: number };
  invalidationLevel: number;
  supportingStructure: string;
  liquiditySweepInfo?: string | null;
  fvgInfo?: string | null;
  timestamp: number;
  expiresAt: number;
  confirmationStatus?: SignalConfirmationStatus;
  invalidationReason?: string | null;
  confidence: number; // 0..100 (Reused existing TI score — informational only)
  confidenceTier?: ConfidenceTier;
  explanation: string;
}

/**
 * Deterministic signal eligibility & expiry guard.
 * Ensures expired, invalidated, or non-directional setups can NEVER execute.
 */
export function isSignalEligibleForExecution(
  signal: AiCandidateSignal | null | undefined,
  nowMs: number = Date.now(),
  maxTtlMs: number = 300_000
): { eligible: boolean; reason: string | null; status: 'ELIGIBLE' | 'MISSING' | 'EXPIRED' | 'INVALIDATED' | 'NO_DIRECTION' } {
  if (!signal) return { eligible: false, reason: 'Signal missing', status: 'MISSING' };
  if (signal.confirmationStatus === 'INVALIDATED') {
    return {
      eligible: false,
      reason: signal.invalidationReason || 'Signal invalidated',
      status: 'INVALIDATED',
    };
  }
  if (
    signal.confirmationStatus === 'EXPIRED' ||
    nowMs > signal.expiresAt ||
    (signal.timestamp > 0 && nowMs - signal.timestamp > maxTtlMs)
  ) {
    return {
      eligible: false,
      reason: `Signal expired (TTL ${Math.round(maxTtlMs / 1000)}s exceeded)`,
      status: 'EXPIRED',
    };
  }
  if (signal.direction !== 'LONG' && signal.direction !== 'SHORT') {
    return { eligible: false, reason: 'No confirmed trade direction', status: 'NO_DIRECTION' };
  }
  return { eligible: true, reason: null, status: 'ELIGIBLE' };
}

/**
 * PART 2.3 — INTELLIGENT GATE REGIME CLASSIFICATION (6 Regimes)
 */
export type IntelligentGateRegime =
  | 'RANGE'
  | 'DEVELOPING_MOMENTUM'
  | 'STRONG_TREND'
  | 'TREND_EXHAUSTION'
  | 'TRANSITION'
  | 'HIGH_VOLATILITY';

export const INTELLIGENT_GATE_REGIME_LABELS: Record<IntelligentGateRegime, string> = {
  RANGE: 'RANGE (ADX < 18)',
  DEVELOPING_MOMENTUM: 'DEVELOPING MOMENTUM (ADX 18–25)',
  STRONG_TREND: 'STRONG TREND (ADX >= 25)',
  TREND_EXHAUSTION: 'TREND EXHAUSTION (Sweep + CHoCH)',
  TRANSITION: 'TRANSITION (Unstable / Wait)',
  HIGH_VOLATILITY: 'HIGH VOLATILITY (Unsafe)',
};

/**
 * PART 2.5 — CANONICAL GATE DECISION OUTPUT (7 States)
 */
export type CanonicalGateVerdictStatus =
  | 'APPROVED'
  | 'REJECTED'
  | 'WAITING'
  | 'EXPIRED'
  | 'BLOCKED_BY_RISK'
  | 'BLOCKED_BY_AUTO_PILOT'
  | 'BLOCKED_BY_CONFLICT'
  | 'READY_MANUAL';

export interface IntelligentGateDecision {
  signalId: string;
  authorizationId: string;
  symbol: string;
  mode: 'PAPER' | 'LIVE';
  status: CanonicalGateVerdictStatus;
  selectedRegime: IntelligentGateRegime;
  selectedStrategyId: StrategyContextId;
  selectedStrategyBadge: UnifiedStrategyBadge;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  passedCount: number;
  totalGates: number;
  allGatesPassed: boolean;
  validationResults: Array<{ index: string; label: string; passed: boolean; readout: string }>;
  rejectionReasons: string[];
  primaryBlocker: string | null;
  conflictDetected: boolean;
  conflictReason: string | null;
  timestamp: number;
  expiresAt: number;
  confidenceTier?: ConfidenceTier;
  canTriggerExecution: boolean;
  toolbarLabel: string;
  mobileLabel: string;
  engineLabel: string;
  engineReason: string;
  copilotGatesLabel: string;
  auditSummaryLine: string;
  tone: 'green' | 'amber' | 'red' | 'cyan' | 'slate';
}

export type CandidateAnalysis = AiCandidateSignal;
export type GateEngineVerdict = IntelligentGateDecision;

export interface Stage1ControlState {
  mode: 'PAPER' | 'LIVE';
  symbol: string;
  assetType?: PositionAssetType;
  targetOptionLegs?: string[];
  autoPilotEnabled: boolean; // Single global ON/OFF execution permission control
  anyPositionOpenInMode: boolean;
  openPositionSymbol?: string | null;
  openPositionStrategyId?: string | null;
  isModeKillSwitchActive: boolean;
  isThreeSlLocked: boolean;
}

export function getStrategyBadgeLabel(strategyId: StrategyContextId | string | null | undefined): UnifiedStrategyBadge {
  const norm = String(strategyId || '').toUpperCase();
  if (norm === 'PA_SNIPER_25' || norm.includes('PA SNIPER') || norm.includes('PA_SNIPER')) return '$25 PA SNIPER';
  if (norm === 'CAMARILLA_SNAPBACK_25') return '$25 SNAP';
  if (norm === 'UNIFIED_MTF_PULLBACK') return '$50 SWING';
  if (norm === 'SMC_FVG_SWEEP') return 'SMC FVG';
  return '$15 MICRO';
}

/**
 * PART 2.3 & 2.4 — GATE REGIME DETECTION & STRATEGY ROUTING
 * Supports pure price-action routing for PA_SNIPER_25 as well as existing ADX tiers.
 */
export function classifyGateRegimeAndRoute(intel: VerifiedMarketIntelligence & { strategyMode?: string; paSniperEval?: any }): {
  regime: IntelligentGateRegime;
  strategyId: StrategyContextId;
  badge: UnifiedStrategyBadge;
  reason: string;
} {
  if (intel?.strategyMode === 'PA_SNIPER_25' || intel?.paSniperEval?.strategyId === 'PA_SNIPER_25') {
    const pa = intel?.paSniperEval;
    const paRegime = pa?.regime;
    const mappedRegime: IntelligentGateRegime =
      pa?.pathway === 'TREND_EXHAUSTION' || paRegime === 'EXHAUSTION_POSSIBLE'
        ? 'TREND_EXHAUSTION'
        : paRegime === 'TRANSITIONAL' || paRegime === 'UNCLEAR'
        ? 'TRANSITION'
        : paRegime === 'TRENDING_BULLISH' || paRegime === 'TRENDING_BEARISH'
        ? 'STRONG_TREND'
        : 'RANGE';
    return {
      regime: mappedRegime,
      strategyId: 'PA_SNIPER_25',
      badge: '$25 PA SNIPER',
      reason: pa?.regimeReason || '$25 PA SNIPER pure price action regime evaluation',
    };
  }

  const adx = Number.isFinite(intel.adx14) ? intel.adx14 : 15;
  const snapV2 = intel.snapbackV2;

  if (intel.volatility.isUnsafe || intel.volatility.regime === 'EXTREME') {
    return {
      regime: 'HIGH_VOLATILITY',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      badge: '$15 MICRO',
      reason: 'High volatility detected — execution unsafe',
    };
  }

  // Check Trend Exhaustion first if ADX >= 25 and sweep/CHoCH is qualified
  if (adx >= 25 && snapV2?.pathway === 'REGIME_B_TREND_EXHAUSTION' && snapV2?.entryApproved) {
    return {
      regime: 'TREND_EXHAUSTION',
      strategyId: 'CAMARILLA_SNAPBACK_25',
      badge: '$25 SNAP',
      reason: `ADX ${adx.toFixed(1)} >= 25 + qualified Trend Exhaustion -> $25 Snapback`,
    };
  }

  if (adx < 18) {
    return {
      regime: 'RANGE',
      strategyId: 'CAMARILLA_SNAPBACK_25',
      badge: '$25 SNAP',
      reason: `ADX ${adx.toFixed(1)} < 18 (range) -> $25 Snapback`,
    };
  }

  if (adx >= 18 && adx < 25) {
    return {
      regime: 'DEVELOPING_MOMENTUM',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      badge: '$15 MICRO',
      reason: `ADX ${adx.toFixed(1)} in 18–25 (developing momentum) -> $15 Micro`,
    };
  }

  if (adx >= 25) {
    return {
      regime: 'STRONG_TREND',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      badge: '$50 SWING',
      reason: `ADX ${adx.toFixed(1)} >= 25 (strong trend) -> $50 Swing`,
    };
  }

  return {
    regime: 'TRANSITION',
    strategyId: 'EMA_9_21_MOMENTUM_5M',
    badge: '$15 MICRO',
    reason: `ADX ${adx.toFixed(1)} transition state -> Default review`,
  };
}

export function formatDispatchTraceId(
  symbol: string,
  timeframe: string = '5m',
  barCloseTs: number
): string {
  const cleanSym = String(symbol || 'BTCUSD').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const cleanTf = String(timeframe || '5m').toLowerCase().trim() || '5m';
  const safeTs = Number.isFinite(Number(barCloseTs)) && Number(barCloseTs) > 0
    ? Math.floor(Number(barCloseTs))
    : Math.floor(Date.now() / 300_000) * 300_000;
  return `${cleanSym}:${cleanTf}:${safeTs}`;
}

export function formatTraceTag(traceId?: string | null): string {
  const clean = String(traceId || '').trim();
  return clean ? `[TRACE ${clean}]` : '';
}

export function formatDispatchOutcomeTitle(params: {
  outcome: 'EXECUTED' | 'SKIPPED' | 'DISPATCH_ERROR' | 'REJECTED';
  mode: 'PAPER' | 'LIVE';
  symbol: string;
  code?: string | null;
  detail?: string | null;
  traceId?: string | null;
}): string {
  const sym = String(params.symbol || 'BTCUSD').toUpperCase();
  const mode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const traceSuffix = params.traceId ? ` ${formatTraceTag(params.traceId)}` : '';
  if (params.outcome === 'EXECUTED') {
    const suffix = params.detail ? ` · ${params.detail}` : '';
    return `[${sym}] EXECUTED [${mode}]${suffix}${traceSuffix}`;
  }
  if (params.outcome === 'DISPATCH_ERROR') {
    const msg = String(params.detail || params.code || 'Unknown dispatch error').slice(0, 140);
    return `[${sym}] BLOCKED [DISPATCH_ERROR] ${msg}${traceSuffix}`;
  }
  if (params.outcome === 'REJECTED') {
    const reason = String(params.code || params.detail || 'REJECTED').trim();
    return `[${sym}] BLOCKED [SKIPPED] ${reason}${traceSuffix}`;
  }
  const code = String(params.code || params.detail || 'UNSPECIFIED_SKIP').trim();
  return `[${sym}] BLOCKED [SKIPPED] ${code}${traceSuffix}`;
}

export interface AuditLogDisplayParts {
  symbol: string | null;
  traceId: string | null;
  badgeLabel: string;
  badgeTone: 'EXECUTED' | 'PASSED' | 'BLOCKED' | 'ERROR' | 'ROUTINE' | 'INFO';
  summary: string;
  fullText: string;
}

export function parseAuditLogDisplayParts(log: {
  type?: string | null;
  title?: string | null;
  message?: string | null;
  description?: string | null;
  symbol?: string | null;
  traceId?: string | null;
}): AuditLogDisplayParts {
  const upperType = String(log?.type || 'INFO').toUpperCase();
  const titleStr = String(log?.title || '').trim();
  const descStr = String(log?.description || '').trim();
  const msgStr = String(log?.message || '').trim();
  const fullText = [titleStr, msgStr, descStr].filter(Boolean).join(' — ');

  // Extract explicit trace ID without duplicating it in the message body
  const traceMatch = `${log?.traceId || ''} ${fullText}`.match(/\[TRACE\s+([^\]]+)\]/i);
  const traceId =
    (log?.traceId && String(log.traceId).trim()) ||
    (traceMatch && traceMatch[1] ? traceMatch[1].trim() : null);

  // Extract symbol tag cleanly
  const symMatch = `${log?.symbol || ''} ${titleStr} ${msgStr} ${descStr}`.match(
    /(?:^|\s)\[([A-Z]{2,10}(?:USDT|USD)?)\]/
  );
  const symbol =
    (log?.symbol && String(log.symbol).trim().toUpperCase()) ||
    (symMatch && symMatch[1] && !['PAPER', 'LIVE', 'TRACE', 'SKIPPED', 'DISPATCH_ERROR', 'BLOCKED', 'EXECUTED'].includes(symMatch[1])
      ? symMatch[1].toUpperCase()
      : null);

  // Avoid repeating title + description verbatim when one already contains the other
  const cleanPiece = (raw: string): string => {
    let s = raw
      .replace(/\s*\[TRACE\s+[^\]]+\]/gi, '')
      .replace(/\s*·\s*$/g, '')
      .replace(/\s*\|\s*$/g, '')
      .trim();
    if (symbol) {
      s = s.replace(new RegExp(`^\\[${symbol}\\]\\s*`, 'i'), '').trim();
    }
    return s;
  };

  const cTitle = cleanPiece(titleStr);
  const cMsg = cleanPiece(msgStr);
  const cDesc = cleanPiece(descStr);
  let summary = '';
  if (cDesc && (!cTitle || cDesc.length >= cTitle.length)) {
    summary = cDesc;
  } else if (cMsg) {
    summary = cMsg;
  } else {
    summary = cTitle || upperType;
  }

  // Classify crisp outcome badge
  const upperAll = `${upperType} ${fullText.toUpperCase()}`;
  let badgeTone: AuditLogDisplayParts['badgeTone'] = 'INFO';
  let badgeLabel = upperType || 'INFO';

  if (
    upperAll.includes('DISPATCH_ERROR') ||
    upperType.includes('ERROR') ||
    upperAll.includes('UNHANDLED_NO_OUTCOME') ||
    upperAll.includes('CLOSE_FAILED')
  ) {
    badgeTone = 'ERROR';
    badgeLabel = 'ERROR';
  } else if (
    upperAll.includes('EXECUTED [') ||
    upperType === 'EXECUTION' ||
    upperType === 'PROFIT' ||
    upperType === 'ENTRY' ||
    upperType === 'TRADE_ENTRY' ||
    upperType === 'PROFIT_LOCK' ||
    upperType === 'SL_RATCHET' ||
    upperType === 'OPTIONS_DELTA_ROLL' ||
    upperType === 'AUTO_THETA_IRON_CONDOR_DEPLOYED' ||
    upperType === 'EXIT_DEFENDED'
  ) {
    badgeTone = 'EXECUTED';
    badgeLabel = upperType === 'EXECUTION' || upperType === 'TRADE_ENTRY' || upperAll.includes('EXECUTED [') ? 'EXECUTED' : upperType;
  } else if (
    upperAll.includes('BLOCKED') ||
    upperType === 'STOP_LOSS' ||
    upperType === 'RISK_BLOCK' ||
    upperType === 'RISK_TRIGGER' ||
    upperAll.includes('SKIPPED')
  ) {
    badgeTone = 'BLOCKED';
    badgeLabel = upperType === 'STOP_LOSS' ? 'STOP_LOSS' : 'BLOCKED';
  } else if (upperAll.includes('PASSED (')) {
    badgeTone = 'PASSED';
    badgeLabel = 'PASSED';
  } else if (upperType === 'SCANNER_HEARTBEAT' || upperType === 'GREEKS_ADAPT') {
    badgeTone = 'ROUTINE';
    badgeLabel = upperType;
  }

  return {
    symbol,
    traceId,
    badgeLabel,
    badgeTone,
    summary,
    fullText: fullText || summary,
  };
}

export function formatGateEngineAuditLine(params: {
  symbol: string;
  mode: 'PAPER' | 'LIVE';
  selectedRegime: UnifiedStrategyBadge | string;
  passed: boolean;
  passedCount: number;
  totalGates: number;
  blockerReason?: string | null;
  traceId?: string | null;
}): string {
  const sym = String(params.symbol || 'BTCUSD').toUpperCase();
  const mode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const regime = String(params.selectedRegime || '$15 MICRO').toUpperCase();
  const traceSuffix = params.traceId ? ` ${formatTraceTag(params.traceId)}` : '';
  if (params.passed) {
    return `[${sym}] [${mode}] [${regime}] -> PASSED (${params.passedCount}/${params.totalGates})${traceSuffix}`;
  }
  const blocker = String(params.blockerReason || 'WAIT_GATE_ALIGNMENT').trim();
  return `[${sym}] [${mode}] [${regime}] -> BLOCKED by ${blocker}${traceSuffix}`;
}

/**
 * PART 4 — SIGNAL CONFLICTS, FRESHNESS, AND EXECUTION AUTHORIZATION
 * The Intelligent Gate acts as the single deterministic authorization point.
 */
export function evaluateIntelligentGateDecision(params: {
  control: Stage1ControlState;
  aiSignal: AiCandidateSignal | null;
  intel: VerifiedMarketIntelligence;
  gatesResult: UnifiedGatesResult;
  openPositionsInMode?: any[];
  nowMs?: number;
}): IntelligentGateDecision {
  const { control, aiSignal, gatesResult, openPositionsInMode = [] } = params;
  const symbol = String(control.symbol || aiSignal?.symbol || 'BTCUSD').toUpperCase();
  const mode = control.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const nowMs = params.nowMs ?? Date.now();

  const selectedStrategyId = gatesResult.strategyId;
  const selectedStrategyBadge = gatesResult.strategyBadge || getStrategyBadgeLabel(selectedStrategyId);
  const gatesList: UnifiedGateItem[] = Array.isArray(gatesResult.gates) ? gatesResult.gates : [];

  const validationResults = gatesList.map((g) => ({
    index: g.index,
    label: g.label,
    passed: g.passed,
    readout: g.readout,
  }));

  const passedCount = gatesResult.passedCount ?? 0;
  const totalGates = gatesResult.totalCount ?? gatesList.length;
  const rawAllPassed = Boolean(gatesResult.allGatesPassed ?? gatesResult.allPassed);

  const routingInfo = classifyGateRegimeAndRoute({
    ...(params.intel as any),
    strategyMode: selectedStrategyId,
    paSniperEval: gatesResult.paSniperEval,
  });
  const selectedRegime = routingInfo.regime;

  // 1. Signal Freshness, Expiry & Invalidation Checks (Part 4.1)
  const signalMaxTtlMs = selectedStrategyId === 'PA_SNIPER_25' ? 15 * 60_000 : 300_000;
  const isInvalidatedSignal = Boolean(aiSignal && aiSignal.confirmationStatus === 'INVALIDATED');
  const isExpired = Boolean(
    aiSignal &&
      (aiSignal.confirmationStatus === 'EXPIRED' ||
        nowMs > aiSignal.expiresAt ||
        (aiSignal.timestamp > 0 && nowMs - aiSignal.timestamp > signalMaxTtlMs))
  );
  const confidenceTier: ConfidenceTier | undefined = aiSignal
    ? aiSignal.confidenceTier ?? classifySignalConfidenceTier(aiSignal.confidence)
    : undefined;

  // 2. Conflict Resolution (Part 4.2 & 4.3):
  // Independent per-symbol sequential lock scoped strictly by assetType ('perpetual' vs 'option'), symbol/contract, and mode ('PAPER' vs 'LIVE').
  const assetType: PositionAssetType = control.assetType === 'option' ? 'option' : 'perpetual';
  const activePositions = Array.isArray(openPositionsInMode) ? openPositionsInMode : [];
  const candidateDir = aiSignal?.direction === 'LONG' || aiSignal?.direction === 'SHORT' ? aiSignal.direction : null;
  const targetPerpNorm = toDeltaExchangeSymbol(symbol);

  const matchingAssetPositionsInMode = activePositions.filter(
    (pos) =>
      pos &&
      resolvePositionAssetType(pos) === assetType &&
      matchesPositionTradingMode(pos, mode, mode)
  );

  const opposingPosition = matchingAssetPositionsInMode.find((pos) => {
    const rawSize = pos?.size ?? pos?.contracts ?? pos?.remainingSize;
    if (rawSize !== undefined && rawSize !== null && Math.abs(Number(rawSize)) <= 0) return false;
    const posSym = String(pos?.product_symbol || pos?.rawSymbol || pos?.symbol || '').trim().toUpperCase();
    if (!posSym) return false;
    const isSameSym =
      assetType === 'option'
        ? hasOpenOptionForSymbol([pos], symbol, mode, mode, control.targetOptionLegs)
        : toDeltaExchangeSymbol(posSym) === targetPerpNorm;
    const rawSide = String(pos?.side || '').toUpperCase();
    const posSide = rawSide === 'SHORT' || rawSide === 'SELL' || Number(pos?.size || 0) < 0 ? 'SHORT' : 'LONG';
    return isSameSym && candidateDir !== null && posSide !== candidateDir;
  });

  const hasSameSymbolFromList =
    assetType === 'option'
      ? hasOpenOptionForSymbol(activePositions, symbol, mode, mode, control.targetOptionLegs)
      : hasOpenPerpetualForSymbol(activePositions, symbol, mode, mode);

  // If explicit openPositionSymbol was passed without openPositionsInMode, verify it matches target symbol + assetType
  const openSymbolHint = String(control.openPositionSymbol || '').trim().toUpperCase();
  const openHintMatchesTarget = !openSymbolHint
    ? true
    : assetType === 'option'
    ? /^(C|P)-[A-Z0-9]+-\d+/i.test(openSymbolHint) || openSymbolHint.startsWith('C-') || openSymbolHint.startsWith('P-')
      ? openSymbolHint === symbol ||
        extractOptionUnderlyingKey(openSymbolHint) === extractOptionUnderlyingKey(symbol)
      : extractOptionUnderlyingKey(openSymbolHint) === extractOptionUnderlyingKey(symbol)
    : !(/^(C|P)-[A-Z0-9]+-\d+/i.test(openSymbolHint) || openSymbolHint.startsWith('C-') || openSymbolHint.startsWith('P-')) &&
      toDeltaExchangeSymbol(openSymbolHint) === targetPerpNorm;

  const sameSymbolLocked =
    activePositions.length > 0
      ? hasSameSymbolFromList
      : Boolean(control.anyPositionOpenInMode && openHintMatchesTarget);

  const conflictDetected = Boolean(opposingPosition || sameSymbolLocked);
  const conflictReason = opposingPosition
    ? `Opposing open position exists on ${symbol}`
    : sameSymbolLocked
    ? formatPerSymbolLockConflictMessage({ symbol, assetType, mode })
    : null;

  const modeSafetyBlocked = control.isModeKillSwitchActive || control.isThreeSlLocked;
  const volatilityUnsafe =
    selectedStrategyId === 'PA_SNIPER_25'
      ? false
      : Boolean(params.intel?.volatility?.isUnsafe);

  const rejectionReasons: string[] = [];
  if (control.isModeKillSwitchActive) rejectionReasons.push(`Kill Switch active (${mode} mode)`);
  if (control.isThreeSlLocked) rejectionReasons.push('3-SL Daily Lock active');
  if (volatilityUnsafe) rejectionReasons.push(params.intel.volatility.regime + ' volatility unsafe');
  if (isInvalidatedSignal) {
    rejectionReasons.push(aiSignal?.invalidationReason || 'Signal invalidated (sweep/setup lost)');
  }
  if (isExpired) {
    rejectionReasons.push(
      selectedStrategyId === 'PA_SNIPER_25' ? 'Signal expired (>15m TTL)' : 'Signal expired (>5m TTL)'
    );
  }
  if (conflictDetected) rejectionReasons.push(conflictReason || 'Signal conflict / position lock');

  for (const g of gatesList) {
    if (!g.passed) {
      rejectionReasons.push(`Gate ${g.index} (${g.label}): ${g.readout}`);
    }
  }

  const allGatesPassed =
    rawAllPassed &&
    !modeSafetyBlocked &&
    !volatilityUnsafe &&
    !isInvalidatedSignal &&
    !isExpired &&
    !conflictDetected;

  const primaryBlocker = modeSafetyBlocked
    ? control.isModeKillSwitchActive
      ? 'KILL_SWITCH'
      : 'THREE_SL_LOCK'
    : volatilityUnsafe
    ? 'HIGH_VOLATILITY'
    : isInvalidatedSignal
    ? 'INVALIDATED'
    : isExpired
    ? 'EXPIRED'
    : conflictDetected
    ? 'CONFLICT'
    : gatesList.find((g) => !g.passed)
    ? `Gate ${gatesList.find((g) => !g.passed)?.index}`
    : null;

  // Canonical Gate Verdict Status mapping (Part 2.5)
  let status: CanonicalGateVerdictStatus;
  let canTriggerExecution = false;

  if (control.isModeKillSwitchActive || control.isThreeSlLocked) {
    status = 'BLOCKED_BY_RISK';
  } else if (!control.autoPilotEnabled) {
    status = 'BLOCKED_BY_AUTO_PILOT';
  } else if (conflictDetected) {
    status = 'BLOCKED_BY_CONFLICT';
  } else if (isInvalidatedSignal) {
    status = 'REJECTED';
  } else if (isExpired) {
    status = 'EXPIRED';
  } else if (volatilityUnsafe || gatesResult.overallStatus === 'BLOCKED') {
    status = 'REJECTED';
  } else if (!allGatesPassed) {
    status = 'WAITING';
  } else {
    status = 'APPROVED';
    canTriggerExecution = true; // Auto Pilot ON + Gate Approved + Risk Approved
  }

  const signalId = aiSignal?.signalId || `SIG_${symbol}_${Math.floor(nowMs / 300000)}`;
  const authorizationId = `AUTH_${symbol}_${Math.floor(nowMs / 1000)}_${Math.random().toString(36).substring(2, 7)}`;
  const expiresAt = aiSignal?.expiresAt || nowMs + 300_000;

  let toolbarLabel: string;
  let mobileLabel: string;
  let engineLabel: string;
  let engineReason: string;
  let tone: IntelligentGateDecision['tone'];

  if (control.isModeKillSwitchActive) {
    toolbarLabel = 'HALTED · KILL SWITCH';
    mobileLabel = 'HALTED';
    engineLabel = `HALTED: ${mode} Kill Switch Active`;
    engineReason = `Kill Switch active in ${mode} mode — automated entries halted.`;
    tone = 'red';
  } else if (control.isThreeSlLocked) {
    toolbarLabel = 'HALTED · 3-SL LOCK';
    mobileLabel = 'HALTED';
    engineLabel = 'HALTED: 3-SL Daily Lock';
    engineReason = `Daily 3-SL protection active in ${mode} mode — entries paused.`;
    tone = 'red';
  } else if (!control.autoPilotEnabled) {
    toolbarLabel = allGatesPassed ? 'READY (MANUAL)' : 'STANDBY';
    mobileLabel = allGatesPassed ? 'READY' : 'STANDBY';
    engineLabel = allGatesPassed ? 'READY (Auto-Pilot OFF)' : 'STANDBY: Auto-Pilot Off';
    engineReason = allGatesPassed
      ? `All ${passedCount}/${totalGates} gates passed (${selectedStrategyBadge}) · Auto-Pilot OFF — no auto order placed.`
      : `Auto-Pilot OFF for ${symbol} (${mode}) — manual execution required.`;
    tone = allGatesPassed ? 'green' : 'amber';
  } else if (conflictDetected) {
    toolbarLabel = 'BLOCKED · CONFLICT';
    mobileLabel = 'CONFLICT';
    engineLabel = `BLOCKED: Conflict (${conflictReason || 'Position lock'})`;
    engineReason = conflictReason || 'Sequential execution / position lock active.';
    tone = 'cyan';
  } else if (status === 'APPROVED') {
    toolbarLabel = `ARMED · ${passedCount}/${totalGates} READY`;
    mobileLabel = 'AUTO READY';
    engineLabel = `READY (${passedCount}/${totalGates} gates passed)`;
    engineReason = `All ${totalGates} gates passed (${selectedStrategyBadge}) for ${symbol} (${mode}) — authorized for execution.`;
    tone = 'green';
  } else if (status === 'EXPIRED') {
    toolbarLabel = 'BLOCKED · EXPIRED';
    mobileLabel = 'EXPIRED';
    engineLabel = 'BLOCKED: Signal Expired';
    engineReason =
      selectedStrategyId === 'PA_SNIPER_25'
        ? 'Signal timestamp exceeded 15m expiration TTL.'
        : 'Signal timestamp exceeded 5m expiration TTL.';
    tone = 'red';
  } else {
    toolbarLabel = `STANDBY (${primaryBlocker || 'GATE'})`;
    mobileLabel = 'BLOCKED';
    engineLabel = `STANDBY (${passedCount}/${totalGates} gates)`;
    engineReason = rejectionReasons[0] || `Waiting for remaining gates (${passedCount}/${totalGates} passed).`;
    tone = 'amber';
  }

  const copilotGatesLabel = allGatesPassed
    ? `PASSED (${passedCount}/${totalGates})`
    : `BLOCKED (${passedCount}/${totalGates})`;

  const auditSummaryLine = formatGateEngineAuditLine({
    symbol,
    mode,
    selectedRegime: selectedStrategyBadge,
    passed: allGatesPassed,
    passedCount,
    totalGates,
    blockerReason: primaryBlocker,
  });

  return {
    signalId,
    authorizationId,
    symbol,
    mode,
    status,
    selectedRegime,
    selectedStrategyId,
    selectedStrategyBadge,
    direction: aiSignal?.direction || 'NEUTRAL',
    passedCount,
    totalGates,
    allGatesPassed,
    validationResults,
    rejectionReasons,
    primaryBlocker,
    conflictDetected,
    conflictReason,
    timestamp: nowMs,
    expiresAt,
    confidenceTier,
    canTriggerExecution,
    toolbarLabel,
    mobileLabel,
    engineLabel,
    engineReason,
    copilotGatesLabel,
    auditSummaryLine,
    tone,
  };
}

/**
 * Compatibility alias: selectRegimeForGateEngine
 */
export function selectRegimeForGateEngine(intel: any): {
  regime: IntelligentGateRegime;
  strategyId: StrategyContextId;
  badge: UnifiedStrategyBadge;
  reason: string;
} {
  if (!intel) {
    return {
      regime: 'RANGE',
      strategyId: 'CAMARILLA_SNAPBACK_25',
      badge: '$25 SNAP',
      reason: 'Default fallback regime',
    };
  }
  const verifiedIntel: VerifiedMarketIntelligence =
    intel.adx14 !== undefined && intel.volatility
      ? intel
      : {
          adx14: intel.adx14 ?? 15,
          diPlus: intel.diPlus ?? 20,
          diMinus: intel.diMinus ?? 15,
          rsi14: intel.rsi14 ?? 50,
          camarilla: intel.camarilla || {},
          cpr: intel.cpr || {},
          structure: intel.structure || { marketStructure: 'RANGE', trendBias: 'NEUTRAL' },
          volatility: intel.volatility || { isUnsafe: false, regime: 'NORMAL', atr14: 1.0 },
          htfBias: intel.htfBias || 'NEUTRAL',
          snapbackV2: intel.snapbackV2 || null,
          fvgList: intel.fvgList || [],
        };
  return classifyGateRegimeAndRoute(verifiedIntel);
}

/**
 * Compatibility alias: buildGateEngineVerdict
 */
export function buildGateEngineVerdict(params: {
  control?: Stage1ControlState;
  aiSignal?: AiCandidateSignal | null;
  candidate?: any;
  intel?: VerifiedMarketIntelligence;
  gatesResult?: UnifiedGatesResult;
  openPositionsInMode?: any[];
  nowMs?: number;
  [key: string]: any;
}): IntelligentGateDecision {
  const control = params.control || {
    mode: params.mode || 'PAPER',
    symbol: params.symbol || 'BTCUSD',
    autoPilotEnabled: params.autoPilotEnabled ?? true,
    anyPositionOpenInMode: params.anyPositionOpenInMode ?? false,
    isModeKillSwitchActive: params.isModeKillSwitchActive ?? false,
    isThreeSlLocked: params.isThreeSlLocked ?? false,
  };
  const candidate = params.candidate;
  const resolvedAiSignal: AiCandidateSignal | null =
    params.aiSignal ||
    (candidate
      ? {
          signalId: candidate.signalId || `SIG_${control.symbol}_${Math.floor((params.nowMs ?? Date.now()) / 300000)}`,
          symbol: candidate.symbol || control.symbol,
          direction: candidate.direction === 'LONG' || candidate.direction === 'SHORT' ? candidate.direction : 'NEUTRAL',
          suggestedStrategy: params.gatesResult?.strategyId || 'CAMARILLA_SNAPBACK_25',
          aiMarketCondition: candidate.reasoning || 'RANGE',
          timeframe: '5m',
          indicatorObservations: candidate.metrics || {},
          entryZone: { low: 0, high: 0, target: 0 },
          invalidationLevel: 0,
          supportingStructure: candidate.reasoning || '',
          timestamp: candidate.candleCloseTs || params.nowMs || Date.now(),
          expiresAt: (candidate.candleCloseTs || params.nowMs || Date.now()) + 300_000,
          confidence: Number(candidate.confidence ?? 0),
          explanation: candidate.reasoning || '',
        }
      : null);
  const resolvedAdx = Number(
    params.intel?.adx14 ?? params.adx14 ?? candidate?.metrics?.adx14 ?? 15
  );
  const intel = (params.intel || {
    symbol: control.symbol,
    timeframe: '5m',
    timestamp: params.nowMs ?? Date.now(),
    closedCandlesCount: 30,
    latestClose: 0,
    adx14: Number.isFinite(resolvedAdx) && resolvedAdx > 0 ? resolvedAdx : 15,
    plusDi: 20,
    minusDi: 15,
    rsi14: Number(candidate?.metrics?.rsi14 ?? 50),
    atr14: Number(candidate?.metrics?.atr5m ?? 1),
    ema9: Number(candidate?.metrics?.ema9 ?? 0),
    ema21: Number(candidate?.metrics?.ema21 ?? 0),
    cprWidthPct: Number(candidate?.metrics?.cpr5mWidthPct ?? 0.18),
    camarilla: {
      l3: Number(candidate?.metrics?.camL3 ?? 0),
      l4: 0,
      h3: Number(candidate?.metrics?.camH3 ?? 0),
      h4: 0,
      pdl: 0,
      pdh: 0,
      pivot: 0,
    },
    marketStructure: { trendBias: 'CHOP', lastStructureEvent: 'NONE' },
    fvgSummary: { hasActiveBullFvg: false, hasActiveBearFvg: false },
    volatility: { isUnsafe: false, regime: 'NORMAL', atrPct: 0.35 },
    snapbackV2: null,
    candleCompletedOk: true,
  }) as VerifiedMarketIntelligence;
  const gatesResult = (params.gatesResult || {
    strategyId: params.strategyId || 'CAMARILLA_SNAPBACK_25',
    strategyBadge: params.strategyBadge || '$25 SNAP',
    passedCount: params.passedCount ?? 7,
    totalCount: params.totalCount ?? 7,
    allGatesPassed: params.allGatesPassed ?? true,
    gates: params.gates || [],
    overallStatus: params.overallStatus || 'READY',
  }) as any as UnifiedGatesResult;
  return evaluateIntelligentGateDecision({
    control,
    aiSignal: resolvedAiSignal,
    intel,
    gatesResult,
    openPositionsInMode: params.openPositionsInMode || [],
    nowMs: params.nowMs,
  });
}

export interface PaperAutoPilotEligibilityInput {
  mode: 'PAPER' | 'LIVE' | string;
  symbol: string;
  autoPilotBySymbol?: Record<string, Record<string, boolean>> | null;
  fallbackPairArmed?: boolean;
  allGatesPassed: boolean;
  canTriggerExecution?: boolean;
  hasOpenPaperPosition: boolean;
  direction?: 'LONG' | 'SHORT' | 'NEUTRAL' | string | null;
  killSwitchActive?: boolean;
  threeSlLocked?: boolean;
  circuitBreakerActive?: boolean;
  isExecuting?: boolean;
  isRangeThetaPaused?: boolean;
  gate8Passed?: boolean;
  markPrice?: number;
  entryPrice?: number;
  utcDayTradesCount?: number;
  maxUtcDayTrades?: number;
  postSlCooldownUntilMs?: number;
  postTpCooldownUntilMs?: number;
  isMicro15?: boolean;
  microTradesLastHour?: number;
  microSlCooldownRemainingSec?: number;
  marginUtilizationSafe?: boolean;
  harvestTargetHit?: boolean;
  isTransitionWindow?: boolean;
  harvestWindowPauseEnabled?: boolean;
  nowMs?: number;
}

export interface PaperAutoPilotEligibilityResult {
  eligible: boolean;
  direction: 'LONG' | 'SHORT' | null;
  blockCode: string | null;
  reason: string;
}

function normalizePaperPairCandidate(sym: string): string {
  const clean = String(sym || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSD';
  if (clean.endsWith('USDT')) return `${clean.slice(0, -4)}USD`;
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

export function isPaperPairArmedInMap(
  autoPilotBySymbol: Record<string, Record<string, boolean>> | null | undefined,
  symbol: string
): boolean | null {
  if (!autoPilotBySymbol || typeof autoPilotBySymbol !== 'object') return null;
  const paperMap = autoPilotBySymbol.paper ?? autoPilotBySymbol.PAPER;
  if (!paperMap || typeof paperMap !== 'object') return false;
  const rawUp = String(symbol || '').trim().toUpperCase();
  const normUsd = normalizePaperPairCandidate(rawUp);
  const normUsdt = normUsd.endsWith('USD') ? `${normUsd.slice(0, -3)}USDT` : `${normUsd}USDT`;
  if (paperMap[normUsd] === true || paperMap[rawUp] === true || paperMap[normUsdt] === true) {
    return true;
  }
  for (const [k, val] of Object.entries(paperMap)) {
    if (val === true && normalizePaperPairCandidate(k) === normUsd) {
      return true;
    }
  }
  return false;
}

export function evaluatePaperAutoPilotEligibility(
  input: PaperAutoPilotEligibilityInput
): PaperAutoPilotEligibilityResult {
  const modeLower = String(input.mode || '').trim().toLowerCase();
  if (modeLower !== 'paper') {
    return {
      eligible: false,
      direction: null,
      blockCode: 'NOT_PAPER_MODE',
      reason: 'Client Paper Auto-Pilot runs strictly in PAPER mode.',
    };
  }

  if (input.killSwitchActive) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'KILL_SWITCH',
      reason: 'Kill Switch is active in PAPER mode.',
    };
  }

  if (input.threeSlLocked || input.circuitBreakerActive) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'THREE_SL_HALT',
      reason: 'Daily 3-SL / circuit breaker halt is active.',
    };
  }

  if (input.isExecuting) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'EXECUTION_IN_FLIGHT',
      reason: 'Paper execution already in flight.',
    };
  }

  const mapArmed = isPaperPairArmedInMap(input.autoPilotBySymbol, input.symbol);
  const isPairArmed = mapArmed !== null ? mapArmed : Boolean(input.fallbackPairArmed);
  if (!isPairArmed) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'PAIR_DISARMED',
      reason: `Paper Auto-Pilot is disarmed for ${input.symbol}.`,
    };
  }

  if (input.hasOpenPaperPosition) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'PAPER_POSITION_OPEN',
      reason: 'Open Paper perpetual position already active.',
    };
  }

  if (!input.allGatesPassed || input.canTriggerExecution === false) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'GATES_NOT_PASSED',
      reason: 'Waiting for all Intelligent Gate checks to pass.',
    };
  }

  if (input.isRangeThetaPaused) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'RANGE_THETA_ADX_PAUSE',
      reason: '15m ADX < 15.0 (RANGE_THETA) — perpetual entries paused.',
    };
  }

  if (input.gate8Passed === false) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'AI_CONFLUENCE_BLOCK',
      reason: 'AI Command Signal confluence blocked execution.',
    };
  }

  const nowMs = input.nowMs ?? Date.now();
  if (
    typeof input.maxUtcDayTrades === 'number' &&
    typeof input.utcDayTradesCount === 'number' &&
    input.utcDayTradesCount >= input.maxUtcDayTrades
  ) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'DAILY_RISK_CAP',
      reason: `UTC daily trade limit reached (${input.utcDayTradesCount}/${input.maxUtcDayTrades}).`,
    };
  }

  if (typeof input.postSlCooldownUntilMs === 'number' && input.postSlCooldownUntilMs > nowMs) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'COOLDOWN_LOCK',
      reason: 'Post-SL cooldown active.',
    };
  }

  if (typeof input.postTpCooldownUntilMs === 'number' && input.postTpCooldownUntilMs > nowMs) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'COOLDOWN_LOCK',
      reason: 'Post-TP cooldown active.',
    };
  }

  if (input.isMicro15) {
    if (typeof input.microSlCooldownRemainingSec === 'number' && input.microSlCooldownRemainingSec > 0) {
      return {
        eligible: false,
        direction: null,
        blockCode: 'MICRO_SL_COOLDOWN_ACTIVE',
        reason: `10m post-SL cooldown active for ${input.symbol} (${input.microSlCooldownRemainingSec}s remaining).`,
      };
    }
    if (typeof input.microTradesLastHour === 'number' && input.microTradesLastHour >= 3) {
      return {
        eligible: false,
        direction: null,
        blockCode: 'MICRO_HOURLY_CAP_REACHED',
        reason: `Anti-Chop: Max 3 Micro Sniper trades per hour reached for ${input.symbol} (${input.microTradesLastHour}/3).`,
      };
    }
    if (input.marginUtilizationSafe === false) {
      return {
        eligible: false,
        direction: null,
        blockCode: 'MARGIN_UTILIZATION_CAP_EXCEEDED',
        reason: 'Account margin utilization cap (>= 65%) reached.',
      };
    }
  }

  if (input.harvestTargetHit) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'HARVEST_WINDOW_PAUSE',
      reason: '30m Harvest Target reached — paused until candle close.',
    };
  }

  if (input.isTransitionWindow && input.harvestWindowPauseEnabled !== false) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'HARVEST_WINDOW_PAUSE',
      reason: '30m Harvest Transition Window (:23–:29 / :53–:59) pause active.',
    };
  }

  const dirUp = String(input.direction || '').trim().toUpperCase();
  if (dirUp !== 'LONG' && dirUp !== 'SHORT') {
    return {
      eligible: false,
      direction: null,
      blockCode: 'NEUTRAL_SIGNAL',
      reason: 'Signal direction is neutral.',
    };
  }

  const markPx = Number(input.markPrice ?? 0);
  const entryPx = Number(input.entryPrice ?? 0);
  if (!(markPx > 0) || !(entryPx > 0)) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'INVALID_PRICE',
      reason: 'Live mark price or entry price unavailable.',
    };
  }

  const staleGapPct = (Math.abs(markPx - entryPx) / markPx) * 100;
  if (staleGapPct > 2.0) {
    return {
      eligible: false,
      direction: null,
      blockCode: 'STALE_ENTRY_PRICE',
      reason: `Staged entry diverged ${staleGapPct.toFixed(2)}% (> 2%) from mark price.`,
    };
  }

  return {
    eligible: true,
    direction: dirUp,
    blockCode: null,
    reason: `Paper Auto-Pilot authorized for ${input.symbol} ${dirUp}.`,
  };
}


