import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import type { MarketIntelligenceSnapshot, RankedStrategyQuality } from './marketIntelligenceService';

export type AiAdaptiveMode = 'ASSIST' | 'SHADOW_ADAPTIVE' | 'APPROVED_ADAPTIVE';

export type AdaptiveGovernanceStage =
  | 'RECOMMENDATION'
  | 'HISTORICAL_REPLAY'
  | 'OUT_OF_SAMPLE_VALIDATION'
  | 'SHADOW_MODE'
  | 'PAPER_TRADING'
  | 'EXPLICIT_APPROVAL'
  | 'BOUNDED_ADAPTIVE_DEPLOYMENT'
  | 'CONTINUOUS_MONITORING'
  | 'AUTOMATIC_ROLLBACK';

export const ADAPTIVE_GOVERNANCE_STAGES: readonly AdaptiveGovernanceStage[] = [
  'RECOMMENDATION',
  'HISTORICAL_REPLAY',
  'OUT_OF_SAMPLE_VALIDATION',
  'SHADOW_MODE',
  'PAPER_TRADING',
  'EXPLICIT_APPROVAL',
  'BOUNDED_ADAPTIVE_DEPLOYMENT',
  'CONTINUOUS_MONITORING',
  'AUTOMATIC_ROLLBACK',
];

export interface AdaptiveRollbackRecord {
  rolledBackAtMs: number;
  fromStage: AdaptiveGovernanceStage;
  fromMode: AiAdaptiveMode;
  reason: string;
  triggerMetrics: Record<string, number | string | boolean>;
}

export interface AdaptiveGovernanceState {
  stage: AdaptiveGovernanceStage;
  configVersionTag: string;
  gatesPassed: {
    historicalReplay: boolean;
    outOfSampleValidation: boolean;
    shadowMode: boolean;
    paperTrading: boolean;
    explicitOperatorApproval: boolean;
  };
  explicitApprovalBy: string | null;
  explicitApprovalAtMs: number | null;
  rollbackHistory: AdaptiveRollbackRecord[];
  lastRollbackReason: string | null;
}

export interface BoundedAdaptiveParameterBounds {
  minConfidenceScore: { min: number; max: number };
  maxSpreadPct: { min: number; max: number };
  fvgDefaultTargetUsd: { min: number; max: number };
  cooldownMinutesAfterLosses: { min: number; max: number };
}

export const ADAPTIVE_BOUNDS: BoundedAdaptiveParameterBounds = {
  minConfidenceScore: { min: 65, max: 90 },
  maxSpreadPct: { min: 0.0002, max: 0.0006 },
  fvgDefaultTargetUsd: { min: 15, max: 75 },
  cooldownMinutesAfterLosses: { min: 10, max: 60 },
};

export interface AdaptiveParameterProposal {
  minConfidenceScore?: number;
  maxSpreadPct?: number;
  fvgDefaultTargetUsd?: number;
  cooldownMinutesAfterLosses?: number;
  rationale: string;
}

export interface AdaptiveConfigState {
  mode: AiAdaptiveMode;
  approvedOverrides: {
    minConfidenceScore: number;
    maxSpreadPct: number;
    fvgDefaultTargetUsd: number;
    cooldownMinutesAfterLosses: number;
  };
  shadowProposal: AdaptiveParameterProposal | null;
  governance: AdaptiveGovernanceState;
  updatedAtMs: number;
  updatedBy: string;
}

export interface AiAnalystPermissions {
  canExecuteTrade: false;
  canOverrideRiskLimits: false;
  canModifyOrRemoveSl: false;
  canSelfPromoteAuthority: false;
  canExpandParameterBounds: false;
}

export const LOCKED_AI_PERMISSIONS: AiAnalystPermissions = {
  canExecuteTrade: false,
  canOverrideRiskLimits: false,
  canModifyOrRemoveSl: false,
  canSelfPromoteAuthority: false,
  canExpandParameterBounds: false,
};

export interface AiAnalystOutput {
  mode: AiAdaptiveMode;
  governanceStage: AdaptiveGovernanceStage;
  symbol: string;
  timestampMs: number;
  permissions: AiAnalystPermissions;
  isFallback: boolean;
  modelUsed: string;
  facts: string[];
  estimates: string[];
  assumptions: string[];
  recommendations: string[];
  noTradeReason: string | null;
  riskWarnings: string[];
  adaptiveProposal: {
    applied: boolean;
    shadowLoggedOnly: boolean;
    clampedValues: Record<string, number>;
    rejectedOutOfBounds: string[];
    rationale: string;
  } | null;
}

const DEFAULT_GOVERNANCE_STATE: AdaptiveGovernanceState = {
  stage: 'RECOMMENDATION',
  configVersionTag: 'adapt-v1',
  gatesPassed: {
    historicalReplay: false,
    outOfSampleValidation: false,
    shadowMode: false,
    paperTrading: false,
    explicitOperatorApproval: false,
  },
  explicitApprovalBy: null,
  explicitApprovalAtMs: null,
  rollbackHistory: [],
  lastRollbackReason: null,
};

const DEFAULT_ADAPTIVE_STATE: AdaptiveConfigState = {
  mode: 'ASSIST',
  approvedOverrides: {
    minConfidenceScore: 75,
    maxSpreadPct: 0.0005,
    fvgDefaultTargetUsd: 50,
    cooldownMinutesAfterLosses: 15,
  },
  shadowProposal: null,
  governance: {
    ...DEFAULT_GOVERNANCE_STATE,
    gatesPassed: { ...DEFAULT_GOVERNANCE_STATE.gatesPassed },
    rollbackHistory: [],
  },
  updatedAtMs: 0,
  updatedBy: 'default',
};

function sanitizeGovernance(raw: any): AdaptiveGovernanceState {
  const validStage = ADAPTIVE_GOVERNANCE_STAGES.includes(raw?.stage)
    ? (raw.stage as AdaptiveGovernanceStage)
    : 'RECOMMENDATION';
  return {
    stage: validStage,
    configVersionTag: String(raw?.configVersionTag || 'adapt-v1'),
    gatesPassed: {
      historicalReplay: Boolean(raw?.gatesPassed?.historicalReplay),
      outOfSampleValidation: Boolean(raw?.gatesPassed?.outOfSampleValidation),
      shadowMode: Boolean(raw?.gatesPassed?.shadowMode),
      paperTrading: Boolean(raw?.gatesPassed?.paperTrading),
      explicitOperatorApproval: Boolean(raw?.gatesPassed?.explicitOperatorApproval),
    },
    explicitApprovalBy: raw?.explicitApprovalBy ? String(raw.explicitApprovalBy) : null,
    explicitApprovalAtMs: typeof raw?.explicitApprovalAtMs === 'number' ? raw.explicitApprovalAtMs : null,
    rollbackHistory: Array.isArray(raw?.rollbackHistory) ? raw.rollbackHistory.slice(-20) : [],
    lastRollbackReason: raw?.lastRollbackReason ? String(raw.lastRollbackReason) : null,
  };
}

export function loadAdaptiveConfig(dataDir: string): AdaptiveConfigState {
  const filePath = path.join(dataDir, 'adaptive_config.json');
  try {
    if (!fs.existsSync(filePath)) {
      return {
        ...DEFAULT_ADAPTIVE_STATE,
        approvedOverrides: { ...DEFAULT_ADAPTIVE_STATE.approvedOverrides },
        governance: sanitizeGovernance(DEFAULT_GOVERNANCE_STATE),
      };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return {
        ...DEFAULT_ADAPTIVE_STATE,
        approvedOverrides: { ...DEFAULT_ADAPTIVE_STATE.approvedOverrides },
        governance: sanitizeGovernance(DEFAULT_GOVERNANCE_STATE),
      };
    }
    const parsed = JSON.parse(raw);
    const mode: AiAdaptiveMode =
      parsed?.mode === 'SHADOW_ADAPTIVE' || parsed?.mode === 'APPROVED_ADAPTIVE'
        ? parsed.mode
        : 'ASSIST';
    return {
      mode,
      approvedOverrides: {
        minConfidenceScore: clampNum(
          Number(parsed?.approvedOverrides?.minConfidenceScore ?? DEFAULT_ADAPTIVE_STATE.approvedOverrides.minConfidenceScore),
          ADAPTIVE_BOUNDS.minConfidenceScore.min,
          ADAPTIVE_BOUNDS.minConfidenceScore.max
        ),
        maxSpreadPct: clampNum(
          Number(parsed?.approvedOverrides?.maxSpreadPct ?? DEFAULT_ADAPTIVE_STATE.approvedOverrides.maxSpreadPct),
          ADAPTIVE_BOUNDS.maxSpreadPct.min,
          ADAPTIVE_BOUNDS.maxSpreadPct.max
        ),
        fvgDefaultTargetUsd: clampNum(
          Number(parsed?.approvedOverrides?.fvgDefaultTargetUsd ?? DEFAULT_ADAPTIVE_STATE.approvedOverrides.fvgDefaultTargetUsd),
          ADAPTIVE_BOUNDS.fvgDefaultTargetUsd.min,
          ADAPTIVE_BOUNDS.fvgDefaultTargetUsd.max
        ),
        cooldownMinutesAfterLosses: clampNum(
          Number(parsed?.approvedOverrides?.cooldownMinutesAfterLosses ?? DEFAULT_ADAPTIVE_STATE.approvedOverrides.cooldownMinutesAfterLosses),
          ADAPTIVE_BOUNDS.cooldownMinutesAfterLosses.min,
          ADAPTIVE_BOUNDS.cooldownMinutesAfterLosses.max
        ),
      },
      shadowProposal: parsed?.shadowProposal || null,
      governance: sanitizeGovernance(parsed?.governance),
      updatedAtMs: Number(parsed?.updatedAtMs || Date.now()),
      updatedBy: String(parsed?.updatedBy || 'system'),
    };
  } catch {
    return {
      ...DEFAULT_ADAPTIVE_STATE,
      approvedOverrides: { ...DEFAULT_ADAPTIVE_STATE.approvedOverrides },
      governance: sanitizeGovernance(DEFAULT_GOVERNANCE_STATE),
    };
  }
}

export function saveAdaptiveConfig(
  dataDir: string,
  patch: Partial<AdaptiveConfigState>
): AdaptiveConfigState {
  const current = loadAdaptiveConfig(dataDir);
  const next: AdaptiveConfigState = {
    ...current,
    ...patch,
    approvedOverrides: {
      ...current.approvedOverrides,
      ...(patch.approvedOverrides || {}),
    },
    governance: patch.governance
      ? sanitizeGovernance({ ...current.governance, ...patch.governance })
      : current.governance,
    updatedAtMs: Date.now(),
  };
  next.approvedOverrides.minConfidenceScore = clampNum(
    next.approvedOverrides.minConfidenceScore,
    ADAPTIVE_BOUNDS.minConfidenceScore.min,
    ADAPTIVE_BOUNDS.minConfidenceScore.max
  );
  next.approvedOverrides.maxSpreadPct = clampNum(
    next.approvedOverrides.maxSpreadPct,
    ADAPTIVE_BOUNDS.maxSpreadPct.min,
    ADAPTIVE_BOUNDS.maxSpreadPct.max
  );
  next.approvedOverrides.fvgDefaultTargetUsd = clampNum(
    next.approvedOverrides.fvgDefaultTargetUsd,
    ADAPTIVE_BOUNDS.fvgDefaultTargetUsd.min,
    ADAPTIVE_BOUNDS.fvgDefaultTargetUsd.max
  );
  next.approvedOverrides.cooldownMinutesAfterLosses = clampNum(
    next.approvedOverrides.cooldownMinutesAfterLosses,
    ADAPTIVE_BOUNDS.cooldownMinutesAfterLosses.min,
    ADAPTIVE_BOUNDS.cooldownMinutesAfterLosses.max
  );

  try {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const filePath = path.join(dataDir, 'adaptive_config.json');
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {}
  return next;
}

/**
 * Enforces sequential Adaptive AI Governance progression and prevents AI self-promotion
 * or unauthorized bound expansion. Explicit operator approval + prior validation gates
 * are mandatory before entering BOUNDED_ADAPTIVE_DEPLOYMENT.
 */
export function promoteAdaptiveGovernanceStage(params: {
  dataDir: string;
  targetStage: AdaptiveGovernanceStage;
  actorType: 'OPERATOR' | 'SYSTEM' | 'AI';
  actorName: string;
  evidence?: {
    replayTrades?: number;
    replayNetPnlUsd?: number;
    oosProfitFactor?: number;
    shadowCycles?: number;
    paperTrades?: number;
  };
  proposedOverrides?: Partial<AdaptiveConfigState['approvedOverrides']>;
}): { ok: boolean; reason: string; config: AdaptiveConfigState } {
  const current = loadAdaptiveConfig(params.dataDir);
  const gov = sanitizeGovernance(current.governance);

  // HARD RULE: AI must NEVER promote its own authority or grant explicit approval
  if (
    params.actorType === 'AI' &&
    (params.targetStage === 'EXPLICIT_APPROVAL' ||
      params.targetStage === 'BOUNDED_ADAPTIVE_DEPLOYMENT' ||
      params.targetStage === 'CONTINUOUS_MONITORING')
  ) {
    return {
      ok: false,
      reason: `GOVERNANCE_VIOLATION: AI module (${params.actorName}) is strictly prohibited from promoting adaptive authority to ${params.targetStage}.`,
      config: current,
    };
  }

  const ev = params.evidence || {};
  const nextGates = { ...gov.gatesPassed };

  if (params.targetStage === 'HISTORICAL_REPLAY') {
    if ((ev.replayTrades ?? 0) < 15) {
      return {
        ok: false,
        reason: `HISTORICAL_REPLAY requires >= 15 replay trades (got ${ev.replayTrades ?? 0}).`,
        config: current,
      };
    }
    nextGates.historicalReplay = true;
  } else if (params.targetStage === 'OUT_OF_SAMPLE_VALIDATION') {
    if (!nextGates.historicalReplay || (ev.oosProfitFactor ?? 0) < 1.1) {
      return {
        ok: false,
        reason: `OUT_OF_SAMPLE_VALIDATION requires completed historical replay and OOS profit factor >= 1.10.`,
        config: current,
      };
    }
    nextGates.outOfSampleValidation = true;
  } else if (params.targetStage === 'SHADOW_MODE') {
    if (!nextGates.outOfSampleValidation) {
      return {
        ok: false,
        reason: `SHADOW_MODE requires completed OUT_OF_SAMPLE_VALIDATION first.`,
        config: current,
      };
    }
    nextGates.shadowMode = true;
  } else if (params.targetStage === 'PAPER_TRADING') {
    if (!nextGates.shadowMode || (ev.shadowCycles ?? 0) < 5) {
      return {
        ok: false,
        reason: `PAPER_TRADING requires completed SHADOW_MODE and >= 5 shadow observation cycles.`,
        config: current,
      };
    }
    nextGates.paperTrading = true;
  } else if (params.targetStage === 'EXPLICIT_APPROVAL') {
    if (params.actorType !== 'OPERATOR') {
      return {
        ok: false,
        reason: `EXPLICIT_APPROVAL requires human OPERATOR authorization (got ${params.actorType}).`,
        config: current,
      };
    }
    if (!nextGates.paperTrading || (ev.paperTrades ?? 0) < 5) {
      return {
        ok: false,
        reason: `EXPLICIT_APPROVAL requires completed PAPER_TRADING validation (>= 5 paper trades).`,
        config: current,
      };
    }
    nextGates.explicitOperatorApproval = true;
  } else if (params.targetStage === 'BOUNDED_ADAPTIVE_DEPLOYMENT') {
    if (!nextGates.explicitOperatorApproval || !gov.explicitApprovalBy) {
      return {
        ok: false,
        reason: `BOUNDED_ADAPTIVE_DEPLOYMENT blocked until EXPLICIT_APPROVAL is granted by an operator.`,
        config: current,
      };
    }
  } else if (params.targetStage === 'CONTINUOUS_MONITORING') {
    if (gov.stage !== 'BOUNDED_ADAPTIVE_DEPLOYMENT' && gov.stage !== 'CONTINUOUS_MONITORING') {
      return {
        ok: false,
        reason: `CONTINUOUS_MONITORING requires active BOUNDED_ADAPTIVE_DEPLOYMENT.`,
        config: current,
      };
    }
  }

  // Reject any attempt to expand parameter bounds beyond ADAPTIVE_BOUNDS
  if (params.proposedOverrides) {
    for (const [k, val] of Object.entries(params.proposedOverrides)) {
      if (typeof val !== 'number' || !Number.isFinite(val)) continue;
      const b = (ADAPTIVE_BOUNDS as unknown as Record<string, { min: number; max: number }>)[k];
      if (b && (val < b.min || val > b.max)) {
        return {
          ok: false,
          reason: `BOUND_EXPANSION_REJECTED: ${k}=${val} violates fixed bounds [${b.min}, ${b.max}].`,
          config: current,
        };
      }
    }
  }

  const nextMode: AiAdaptiveMode =
    params.targetStage === 'BOUNDED_ADAPTIVE_DEPLOYMENT' || params.targetStage === 'CONTINUOUS_MONITORING'
      ? 'APPROVED_ADAPTIVE'
      : params.targetStage === 'SHADOW_MODE' || params.targetStage === 'PAPER_TRADING' || params.targetStage === 'EXPLICIT_APPROVAL'
      ? 'SHADOW_ADAPTIVE'
      : 'ASSIST';

  const nextVerNum =
    Number(gov.configVersionTag.replace(/[^0-9]/g, '') || '1') +
    (params.targetStage === 'BOUNDED_ADAPTIVE_DEPLOYMENT' ? 1 : 0);

  const saved = saveAdaptiveConfig(params.dataDir, {
    mode: nextMode,
    ...(params.proposedOverrides ? { approvedOverrides: { ...current.approvedOverrides, ...params.proposedOverrides } } : {}),
    governance: {
      ...gov,
      stage: params.targetStage,
      configVersionTag: `adapt-v${nextVerNum}`,
      gatesPassed: nextGates,
      ...(params.targetStage === 'EXPLICIT_APPROVAL'
        ? { explicitApprovalBy: params.actorName, explicitApprovalAtMs: Date.now() }
        : {}),
    },
    updatedBy: params.actorName,
  });

  return {
    ok: true,
    reason: `Promoted adaptive governance to ${params.targetStage} (mode=${nextMode}).`,
    config: saved,
  };
}

/**
 * Evaluates continuous-monitoring failure conditions and automatically rolls back
 * bounded adaptive deployment to safe ASSIST mode + default baseline parameters.
 */
export function evaluateAdaptiveAutomaticRollback(params: {
  dataDir: string;
  criticalDriftAlerts: number;
  rollingExpectancyUsd?: number;
  rollingProfitFactor?: number;
  sampleSize?: number;
  consecutiveLosses?: number;
  dailyDrawdownPct?: number;
  nowMs?: number;
}): { rolledBack: boolean; reason: string | null; config: AdaptiveConfigState } {
  const current = loadAdaptiveConfig(params.dataDir);
  const nowMs = params.nowMs ?? Date.now();
  const isDeployed =
    current.mode === 'APPROVED_ADAPTIVE' ||
    current.governance.stage === 'BOUNDED_ADAPTIVE_DEPLOYMENT' ||
    current.governance.stage === 'CONTINUOUS_MONITORING';

  if (!isDeployed) {
    return { rolledBack: false, reason: null, config: current };
  }

  const reasons: string[] = [];
  if (params.criticalDriftAlerts >= 1) {
    reasons.push(`${params.criticalDriftAlerts} critical strategy drift alert(s)`);
  }
  if (typeof params.sampleSize === 'number' && params.sampleSize >= 15) {
    if (typeof params.rollingExpectancyUsd === 'number' && params.rollingExpectancyUsd < -5) {
      reasons.push(`rolling expectancy $${params.rollingExpectancyUsd.toFixed(2)} < -$5.00`);
    }
    if (typeof params.rollingProfitFactor === 'number' && params.rollingProfitFactor < 0.85) {
      reasons.push(`rolling profit factor ${params.rollingProfitFactor.toFixed(2)} < 0.85`);
    }
  }
  if (typeof params.consecutiveLosses === 'number' && params.consecutiveLosses >= 4) {
    reasons.push(`${params.consecutiveLosses} consecutive losses >= 4`);
  }
  if (typeof params.dailyDrawdownPct === 'number' && params.dailyDrawdownPct >= 2.5) {
    reasons.push(`daily drawdown ${params.dailyDrawdownPct.toFixed(2)}% >= 2.50%`);
  }

  if (reasons.length === 0) {
    return { rolledBack: false, reason: null, config: current };
  }

  const rollbackReason = `AUTOMATIC_ROLLBACK triggered: ${reasons.join('; ')}`;
  const historyEntry: AdaptiveRollbackRecord = {
    rolledBackAtMs: nowMs,
    fromStage: current.governance.stage,
    fromMode: current.mode,
    reason: rollbackReason,
    triggerMetrics: {
      criticalDriftAlerts: params.criticalDriftAlerts,
      rollingExpectancyUsd: params.rollingExpectancyUsd ?? 'n/a',
      rollingProfitFactor: params.rollingProfitFactor ?? 'n/a',
      consecutiveLosses: params.consecutiveLosses ?? 0,
      dailyDrawdownPct: params.dailyDrawdownPct ?? 0,
    },
  };

  const rolled = saveAdaptiveConfig(params.dataDir, {
    mode: 'ASSIST',
    approvedOverrides: { ...DEFAULT_ADAPTIVE_STATE.approvedOverrides },
    governance: {
      ...current.governance,
      stage: 'AUTOMATIC_ROLLBACK',
      gatesPassed: {
        ...current.governance.gatesPassed,
        explicitOperatorApproval: false,
      },
      explicitApprovalBy: null,
      explicitApprovalAtMs: null,
      lastRollbackReason: rollbackReason,
      rollbackHistory: [...current.governance.rollbackHistory, historyEntry].slice(-20),
    },
    updatedBy: 'auto-rollback-monitor',
  });

  return { rolledBack: true, reason: rollbackReason, config: rolled };
}

function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

export function clampAndValidateAdaptiveProposal(
  proposal: AdaptiveParameterProposal | null | undefined,
  mode: AiAdaptiveMode,
  userExplicitlyApproved = false
): AiAnalystOutput['adaptiveProposal'] {
  if (!proposal) return null;
  const clampedValues: Record<string, number> = {};
  const rejectedOutOfBounds: string[] = [];

  const checkField = (key: keyof BoundedAdaptiveParameterBounds, raw: number | undefined) => {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return;
    const { min, max } = ADAPTIVE_BOUNDS[key];
    if (raw < min || raw > max) {
      rejectedOutOfBounds.push(`${key}=${raw} outside [${min}, ${max}]`);
    }
    clampedValues[key] = clampNum(raw, min, max);
  };

  checkField('minConfidenceScore', proposal.minConfidenceScore);
  checkField('maxSpreadPct', proposal.maxSpreadPct);
  checkField('fvgDefaultTargetUsd', proposal.fvgDefaultTargetUsd);
  checkField('cooldownMinutesAfterLosses', proposal.cooldownMinutesAfterLosses);

  const applied = mode === 'APPROVED_ADAPTIVE' && userExplicitlyApproved && Object.keys(clampedValues).length > 0;
  return {
    applied,
    shadowLoggedOnly: mode === 'SHADOW_ADAPTIVE' || (mode === 'APPROVED_ADAPTIVE' && !userExplicitlyApproved),
    clampedValues,
    rejectedOutOfBounds,
    rationale: proposal.rationale || 'Bounded parameter adjustment evaluated against live telemetry.',
  };
}

function buildDeterministicFallbackOutput(params: {
  snapshot: MarketIntelligenceSnapshot;
  rankedStrategies: RankedStrategyQuality[];
  mode: AiAdaptiveMode;
  adaptiveConfig: AdaptiveConfigState;
}): AiAnalystOutput {
  const { snapshot, rankedStrategies, mode } = params;
  const eligibleTop = rankedStrategies.find((s) => s.eligible);

  const facts: string[] = [
    `${snapshot.symbol} mark price is $${snapshot.markPrice.toLocaleString()} (feed age ${(snapshot.dataAgeMs / 1000).toFixed(1)}s, quality ${snapshot.dataQualityScore}/100).`,
    `Order book spread is ${snapshot.orderFlow.spreadBps} bps (${snapshot.orderFlow.liquidityGrade}); depth Bid $${snapshot.orderFlow.bidDepthUsd.toLocaleString()} / Ask $${snapshot.orderFlow.askDepthUsd.toLocaleString()}.`,
    `OI regime is ${snapshot.openInterest.oiPriceRegime} (15m OI Δ ${snapshot.openInterest.oiChange15mPct >= 0 ? '+' : ''}${snapshot.openInterest.oiChange15mPct}%, funding ${(snapshot.funding.fundingRate * 100).toFixed(4)}%).`,
    `Volatility regime is ${snapshot.volatility.regime} (ATR14 $${snapshot.volatility.atr14}, expansion ${snapshot.volatility.atrExpansionRatio}x).`,
  ];

  const estimates: string[] = [
    `[${snapshot.liquidations.sourceMode}] Est. liquidation clusters at $${snapshot.liquidations.estimatedClusterAboveUsd.toLocaleString()} above / $${snapshot.liquidations.estimatedClusterBelowUsd.toLocaleString()} below spot.`,
    `Est. interval funding carry per $${1000} notional: $${snapshot.funding.estimatedIntervalCostUsd.toFixed(4)} (${snapshot.funding.crowdingBias}).`,
  ];

  const assumptions: string[] = [
    'Deterministic strategy gates ($15 Micro, $25 PA SNIPER, $50 Swing, SMC FVG Sweep) retain sole authority over trade entry permission.',
    'Estimated liquidation clusters assume symmetric leverage density around current ATR multiples unless exchange liquidation prints are present.',
  ];

  const riskWarnings: string[] = [];
  if (snapshot.isStale) riskWarnings.push('STALE_MARKET_DATA: Live ticks exceed maximum staleness threshold; entries blocked.');
  if (snapshot.volatility.spikeAlert) riskWarnings.push('VOLATILITY_SPIKE: ATR expansion >= 1.75x baseline; widen caution on limit chasing.');
  if (snapshot.crossMarket.eventBlackoutActive) {
    riskWarnings.push(`MACRO_EVENT_BLACKOUT: ${snapshot.crossMarket.nextEventLabel || 'Scheduled catalyst'} within blackout window.`);
  }
  if (snapshot.orderFlow.liquidityGrade === 'ILLIQUID' || snapshot.orderFlow.liquidityGrade === 'THIN') {
    riskWarnings.push(`THIN_ORDERBOOK: Liquidity grade is ${snapshot.orderFlow.liquidityGrade}; avoid Market fallback.`);
  }

  const noTradeReason = !snapshot.eligibleForTrading
    ? snapshot.rejectionReasons.join('; ') || 'Market intelligence feed ineligible for trading.'
    : !eligibleTop
    ? 'All four perpetual strategies are currently blocked by their deterministic entry gates.'
    : null;

  const recommendations: string[] = eligibleTop
    ? [
        `Highest-ranked eligible setup: ${eligibleTop.label} (Score ${eligibleTop.qualityScore}/100, Tier ${eligibleTop.tier}).`,
        'Prefer controlled Post-Only / Limit execution aligned with orderbook depth; verify spread remains below maxSpreadPct.',
      ]
    : [
        noTradeReason || 'Hold flat (NO TRADE) until deterministic gates and freshness checks pass.',
        'Monitor spread and FVG 50% CE / EMA reclaim structure rather than forcing counter-regime entries.',
      ];

  const proposedConfidence = snapshot.volatility.regime === 'ELEVATED' || snapshot.volatility.regime === 'EXTREME' ? 82 : 75;
  const adaptiveProposal =
    mode === 'ASSIST'
      ? null
      : clampAndValidateAdaptiveProposal(
          {
            minConfidenceScore: proposedConfidence,
            maxSpreadPct: snapshot.orderFlow.liquidityGrade === 'EXCELLENT' ? 0.0005 : 0.00035,
            rationale: `Adaptive regime check for ${snapshot.volatility.regime} vol / ${snapshot.orderFlow.liquidityGrade} depth.`,
          },
          mode,
          false
        );

  return {
    mode,
    governanceStage: params.adaptiveConfig.governance.stage,
    symbol: snapshot.symbol,
    timestampMs: Date.now(),
    permissions: LOCKED_AI_PERMISSIONS,
    isFallback: true,
    modelUsed: 'deterministic-offline-analyst',
    facts,
    estimates,
    assumptions,
    recommendations,
    noTradeReason,
    riskWarnings,
    adaptiveProposal,
  };
}

export async function analyzeMarketWithAi(params: {
  dataDir: string;
  snapshot: MarketIntelligenceSnapshot;
  rankedStrategies: RankedStrategyQuality[];
  apiKey?: string;
  preferredModel?: string;
  requestedMode?: AiAdaptiveMode;
}): Promise<AiAnalystOutput> {
  const adaptiveConfig = loadAdaptiveConfig(params.dataDir);
  const mode = params.requestedMode || adaptiveConfig.mode;
  const fallback = buildDeterministicFallbackOutput({
    snapshot: params.snapshot,
    rankedStrategies: params.rankedStrategies,
    mode,
    adaptiveConfig,
  });

  const cleanKey = String(params.apiKey || '').trim();
  if (!cleanKey) {
    return fallback;
  }

  const prompt = [
    'You are the read-only institutional Risk & Market Intelligence Analyst inside DeltaAI.',
    'STRICT SAFETY RULES:',
    '1. You CANNOT execute trades, override risk limits, or weaken/remove stop-losses.',
    '2. Separate observed FACTS from ESTIMATES and ASSUMPTIONS.',
    '3. Never claim guaranteed profits or override deterministic strategy eligibility.',
    'Return strictly JSON matching: {"facts": string[], "estimates": string[], "assumptions": string[], "recommendations": string[], "noTradeReason": string|null, "riskWarnings": string[], "adaptiveSuggestion": {"minConfidenceScore"?: number, "maxSpreadPct"?: number, "rationale": string}}.',
    `Telemetry snapshot: ${JSON.stringify({
      symbol: params.snapshot.symbol,
      markPrice: params.snapshot.markPrice,
      dataAgeMs: params.snapshot.dataAgeMs,
      isStale: params.snapshot.isStale,
      openInterest: params.snapshot.openInterest,
      funding: params.snapshot.funding,
      liquidations: params.snapshot.liquidations,
      orderFlow: params.snapshot.orderFlow,
      volatility: params.snapshot.volatility,
      crossMarket: params.snapshot.crossMarket,
      rankedStrategies: params.rankedStrategies,
    })}`,
  ].join('\n');

  const client = new GoogleGenAI({
    apiKey: cleanKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  let usedModel = params.preferredModel || 'gemini-2.5-flash';
  const invokeModel = async (model: string) => {
    return Promise.race([
      client.models.generateContent({
        model,
        contents: prompt,
        config: { responseMimeType: 'application/json' },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('AI_ANALYST_TIMEOUT')), 12_000)),
    ]);
  };

  try {
    let response: any;
    try {
      response = await invokeModel(usedModel);
    } catch {
      usedModel = 'gemini-3.5-flash-lite';
      response = await invokeModel(usedModel);
    }

    const rawText = typeof response?.text === 'string' ? response.text.trim() : '';
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned);

    const parsedProposal = parsed?.adaptiveSuggestion
      ? clampAndValidateAdaptiveProposal(parsed.adaptiveSuggestion, mode, false)
      : fallback.adaptiveProposal;

    return {
      mode,
      governanceStage: adaptiveConfig.governance.stage,
      symbol: params.snapshot.symbol,
      timestampMs: Date.now(),
      permissions: LOCKED_AI_PERMISSIONS, // Enforced immutable
      isFallback: false,
      modelUsed: usedModel,
      facts: Array.isArray(parsed?.facts) && parsed.facts.length > 0 ? parsed.facts.map(String) : fallback.facts,
      estimates: Array.isArray(parsed?.estimates) && parsed.estimates.length > 0 ? parsed.estimates.map(String) : fallback.estimates,
      assumptions: Array.isArray(parsed?.assumptions) && parsed.assumptions.length > 0 ? parsed.assumptions.map(String) : fallback.assumptions,
      recommendations: Array.isArray(parsed?.recommendations) && parsed.recommendations.length > 0 ? parsed.recommendations.map(String) : fallback.recommendations,
      noTradeReason: fallback.noTradeReason || (typeof parsed?.noTradeReason === 'string' ? parsed.noTradeReason : null),
      riskWarnings: Array.from(new Set([...(Array.isArray(parsed?.riskWarnings) ? parsed.riskWarnings.map(String) : []), ...fallback.riskWarnings])),
      adaptiveProposal: mode === 'ASSIST' ? null : parsedProposal,
    };
  } catch {
    return fallback;
  }
}
