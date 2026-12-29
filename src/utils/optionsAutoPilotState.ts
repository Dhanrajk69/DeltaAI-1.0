import type { OptionStrategyName, TradingMode } from '../types';
import {
  OPTIONS_LAB_CPR_THRESHOLDS,
  isOptionsLabExpiryAllowed,
  resolveOptionsLabTargetExpiry,
} from './optionsExpiryUtils';

export type OptionsAutoPilotBlockStage =
  | 'KILL_SWITCH'
  | 'THREE_SL_LOCK'
  | 'API_KEYS_REQUIRED'
  | 'RECOVERY_REQUIRED'
  | 'ANALYZING'
  | 'BOOT_GUARD'
  | 'HYDRATION_SYNC'
  | 'CPR_REGIME'
  | 'SPREAD_GUARD'
  | 'STALE_QUOTE'
  | 'RISK_CAP'
  | 'DUPLICATE_LOCK'
  | 'DAILY_GUARD'
  | 'HOURLY_CAP'
  | 'COOLDOWN'
  | 'MARGIN_CAP'
  | 'CUTOFF_12UTC'
  | 'MODE_MISMATCH'
  | 'DISPATCH_ERROR';

export type OptionsAutoPilotBannerPhase =
  | 'OFF'
  | 'KEYS'
  | 'HALTED'
  | 'WAITING'
  | 'BLOCKED'
  | 'READY'
  | 'EXECUTING'
  | 'EXECUTED'
  | 'MANAGING';

export interface OptionsAutoPilotGateItem {
  id:
    | 'risk_1_strategy_regime'
    | 'risk_2_basket_risk_spread'
    | 'preflight_1_fresh_signal_quotes'
    | 'preflight_2_regime_alignment'
    | 'preflight_3_zero_positions_lock'
    | 'preflight_4_daily_guard_cooldowns'
    | 'preflight_5_margin_mode_cutoff';
  group: 'RISK' | 'PREFLIGHT';
  index: number; // 1..7
  shortLabel: string;
  title: string;
  passed: boolean;
  detail: string;
  blockStage: OptionsAutoPilotBlockStage | null;
}

export interface OptionsAutoPilotGateEvaluationInput {
  nowMs?: number;
  tradingMode: TradingMode;
  isLiveUnverified: boolean;
  isAutoPilotArmed: boolean;
  killSwitchActive: boolean;
  threeSlLocked: boolean;
  isExecuting: boolean;
  isAnalyzingAutoPilot: boolean;
  appBootTimestamp?: number;
  isExchangeHydrated: boolean;
  spotPrice: number;
  selectedStrategyName: OptionStrategyName;
  recommendedStrategy?: OptionStrategyName | null;
  isSingleLegSelected: boolean;
  singleLegDirectionalSetupApproved: boolean;
  singleLegCanExecute?: boolean;
  singleLegBlockReason?: string | null;
  cprAllowAutoPilot: boolean;
  cprWidthPct: number;
  cprStatusMessage: string;
  isHardNoTradeBlocked: boolean;
  hardNoTradeReasons?: string[];
  effectiveLots: number;
  legsCount: number;
  requiredLegsCount: number;
  maxBidAskSpreadPct?: number | null;
  spreadGuardBlocked?: boolean;
  spreadGuardReason?: string | null;
  quoteTimestampMs?: number | null;
  maxQuoteAgeMs?: number;
  isSignalOverdue: boolean;
  hasActivePositionOrLock: boolean;
  lockLifecycleState?: string | null;
  lockModeMismatch?: boolean;
  lockReason?: string | null;
  utcDayTradesCount: number;
  maxTradesPerUtcDay: number;
  dailyLossCount?: number;
  maxDailyLosses?: number;
  hourlyAutoTradesCount: number;
  maxHourlyAutoTrades: number;
  autoCooldownRemainingSec: number;
  postCloseCooldownRemainingSec: number;
  postSlCooldownRemainingBars: number;
  availableEquityUsd: number;
  requiredMarginUsd: number;
  accountMarginUtilizationPct: number;
  maxAccountMarginUtilPct?: number;
  riskCapExceeded?: boolean;
  selectedExpiryTimestampMs?: number | null;
  lastDispatchBlock?: {
    stage: OptionsAutoPilotBlockStage;
    reason: string;
    timestampMs: number;
  } | null;
  recentExecution?: {
    mode: TradingMode;
    strategyName: string;
    legsCount: number;
    timestampMs: number;
  } | null;
}

export interface OptionsAutoPilotEvaluation {
  gates: OptionsAutoPilotGateItem[];
  riskGates: OptionsAutoPilotGateItem[];
  preFlightGates: OptionsAutoPilotGateItem[];
  riskPassedCount: number; // 0..2
  preFlightPassedCount: number; // 0..5
  totalPassedCount: number; // 0..7
  all7Passed: boolean;
  canDispatchNow: boolean;
  phase: OptionsAutoPilotBannerPhase;
  blockStage: OptionsAutoPilotBlockStage | null;
  blockReason: string | null;
  bannerText: string;
  compactSubStatus: string | null;
  nearMissReason: string;
}

export const DEFAULT_MAX_OPTION_QUOTE_AGE_MS = 180_000;
export const OPTIONS_AUTOPILOT_BOOT_GUARD_MS = 10_000;
export const RECENT_EXECUTION_BANNER_MS = 15_000;

export function evaluateOptionsAutoPilotState(
  input: OptionsAutoPilotGateEvaluationInput
): OptionsAutoPilotEvaluation {
  const nowMs = input.nowMs ?? Date.now();
  const maxSpreadLimit = OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct;
  const maxQuoteAgeMs = input.maxQuoteAgeMs ?? DEFAULT_MAX_OPTION_QUOTE_AGE_MS;
  const maxAcctMarginUtil = input.maxAccountMarginUtilPct ?? 65;

  const cprApproved = input.isSingleLegSelected
    ? Boolean(input.singleLegDirectionalSetupApproved)
    : Boolean(input.cprAllowAutoPilot);

  const spreadPct =
    typeof input.maxBidAskSpreadPct === 'number' && Number.isFinite(input.maxBidAskSpreadPct)
      ? input.maxBidAskSpreadPct
      : null;
  const isSpreadWide =
    Boolean(input.spreadGuardBlocked) || (spreadPct !== null && spreadPct > maxSpreadLimit);
  const spreadDetail =
    input.spreadGuardReason ||
    (spreadPct !== null ? `Bid-Ask Spread ${spreadPct.toFixed(2)}% > ${maxSpreadLimit}% guard` : 'Spread Guard failed');

  const quoteAgeMs =
    typeof input.quoteTimestampMs === 'number' && input.quoteTimestampMs > 0
      ? Math.max(0, nowMs - input.quoteTimestampMs)
      : 0;
  const isQuoteStale = quoteAgeMs > maxQuoteAgeMs;

  const isSpotMissing = !Number.isFinite(input.spotPrice) || input.spotPrice <= 0;

  const riskCapBlocked =
    Boolean(input.riskCapExceeded) ||
    (input.isSingleLegSelected && input.singleLegCanExecute === false);

  const isRecoveryRequired = input.lockLifecycleState === 'RECOVERY_REQUIRED';
  const duplicateLockBlocked = Boolean(input.hasActivePositionOrLock || isRecoveryRequired);

  const dailyTradesBlocked = input.utcDayTradesCount >= input.maxTradesPerUtcDay;
  const dailyLossBlocked =
    typeof input.dailyLossCount === 'number' &&
    typeof input.maxDailyLosses === 'number' &&
    input.maxDailyLosses > 0 &&
    input.dailyLossCount >= input.maxDailyLosses;
  const hourlyCapBlocked = input.hourlyAutoTradesCount >= input.maxHourlyAutoTrades;
  const cooldownActive =
    input.postCloseCooldownRemainingSec > 0 ||
    input.postSlCooldownRemainingBars > 0 ||
    input.autoCooldownRemainingSec > 0;

  const marginInsufficient = input.availableEquityUsd < Math.max(0.5, input.requiredMarginUsd);
  const marginUtilTooHigh =
    Number.isFinite(input.accountMarginUtilizationPct) &&
    input.accountMarginUtilizationPct >= maxAcctMarginUtil;

  const resolvedPolicy = resolveOptionsLabTargetExpiry(nowMs);
  const expiryAllowed =
    typeof input.selectedExpiryTimestampMs === 'number' && input.selectedExpiryTimestampMs > 0
      ? isOptionsLabExpiryAllowed(input.selectedExpiryTimestampMs, nowMs) ||
        isOptionsLabExpiryAllowed(resolvedPolicy.expiry.timestamp, nowMs)
      : isOptionsLabExpiryAllowed(resolvedPolicy.expiry.timestamp, nowMs);

  const modeMismatch = Boolean(input.lockModeMismatch);

  // Build 7 authoritative gates (2 Risk + 5 Pre-Flight)
  const riskGate1: OptionsAutoPilotGateItem = {
    id: 'risk_1_strategy_regime',
    group: 'RISK',
    index: 1,
    shortLabel: 'CPR Regime',
    title: input.isSingleLegSelected ? 'Directional Setup & CPR' : 'CPR Width Regime',
    passed: cprApproved,
    detail: cprApproved
      ? `${input.recommendedStrategy || input.selectedStrategyName} approved (CPR ${input.cprWidthPct.toFixed(2)}%)`
      : input.cprStatusMessage || `Neutral / awaiting alignment (${input.cprWidthPct.toFixed(2)}%)`,
    blockStage: cprApproved ? null : 'CPR_REGIME',
  };

  let risk2Reason = `${input.legsCount}L · ${input.effectiveLots}L · Risk <= ${input.isSingleLegSelected ? '2%' : '1%'}`;
  let risk2Stage: OptionsAutoPilotBlockStage | null = null;
  if (input.isLiveUnverified) {
    risk2Reason = 'Live API credentials required in Settings';
    risk2Stage = 'API_KEYS_REQUIRED';
  } else if (input.isHardNoTradeBlocked) {
    risk2Reason = input.hardNoTradeReasons?.[0] || 'Hard risk filter active';
    risk2Stage = 'RISK_CAP';
  } else if (isSpreadWide) {
    risk2Reason = spreadDetail;
    risk2Stage = 'SPREAD_GUARD';
  } else if (riskCapBlocked || input.effectiveLots < 1) {
    risk2Reason = input.singleLegBlockReason || '1% / 2% defined risk cap exceeded or 0 lots';
    risk2Stage = 'RISK_CAP';
  } else if (input.legsCount < input.requiredLegsCount) {
    risk2Reason = `Basket incomplete (${input.legsCount}/${input.requiredLegsCount} legs)`;
    risk2Stage = 'DISPATCH_ERROR';
  }
  const riskGate2: OptionsAutoPilotGateItem = {
    id: 'risk_2_basket_risk_spread',
    group: 'RISK',
    index: 2,
    shortLabel: risk2Stage === 'SPREAD_GUARD' ? 'Spread <=1.5%' : 'Risk & Spread',
    title: 'All-Leg Basket, Spread Guard <=1.5% & Risk Cap',
    passed: risk2Stage === null,
    detail: risk2Reason,
    blockStage: risk2Stage,
  };

  let pf1Stage: OptionsAutoPilotBlockStage | null = null;
  let pf1Detail = 'Signal & chain quotes fresh';
  if (input.isAnalyzingAutoPilot) {
    pf1Stage = 'ANALYZING';
    pf1Detail = 'Scanning live CPR bands & option chain liquidity...';
  } else if (isSpotMissing) {
    pf1Stage = 'STALE_QUOTE';
    pf1Detail = 'Spot price missing or $0 — waiting for live ticker';
  } else if (isQuoteStale) {
    pf1Stage = 'STALE_QUOTE';
    pf1Detail = `Option quote age ${Math.round(quoteAgeMs / 1000)}s > ${Math.round(maxQuoteAgeMs / 1000)}s limit`;
  } else if (input.isSignalOverdue) {
    pf1Stage = 'STALE_QUOTE';
    pf1Detail = 'Signal overdue — refreshing market matrix';
  }
  const preFlight1: OptionsAutoPilotGateItem = {
    id: 'preflight_1_fresh_signal_quotes',
    group: 'PREFLIGHT',
    index: 3,
    shortLabel: pf1Stage === 'ANALYZING' ? 'Analyzing' : 'Fresh Quotes',
    title: '1. Fresh Signal & Option Quotes',
    passed: pf1Stage === null,
    detail: pf1Detail,
    blockStage: pf1Stage,
  };

  const preFlight2: OptionsAutoPilotGateItem = {
    id: 'preflight_2_regime_alignment',
    group: 'PREFLIGHT',
    index: 4,
    shortLabel: 'Strategy Fit',
    title: '2. Strategy & Regime Alignment',
    passed: cprApproved,
    detail: cprApproved
      ? `${input.recommendedStrategy || input.selectedStrategyName} aligned`
      : input.cprStatusMessage || 'Awaiting CPR directional/theta regime',
    blockStage: cprApproved ? null : 'CPR_REGIME',
  };

  let pf3Stage: OptionsAutoPilotBlockStage | null = null;
  let pf3Detail = '0 Open (1/1 Slot Clear)';
  if (isRecoveryRequired) {
    pf3Stage = 'RECOVERY_REQUIRED';
    pf3Detail = input.lockReason || 'RECOVERY_REQUIRED: Retry Coordinated Exit to release lock';
  } else if (duplicateLockBlocked) {
    pf3Stage = 'DUPLICATE_LOCK';
    pf3Detail = input.lockReason || '1/1 Options position lock held';
  }
  const preFlight3: OptionsAutoPilotGateItem = {
    id: 'preflight_3_zero_positions_lock',
    group: 'PREFLIGHT',
    index: 5,
    shortLabel: '0 Positions',
    title: '3. Zero Positions & Duplicate Lock',
    passed: pf3Stage === null,
    detail: pf3Detail,
    blockStage: pf3Stage,
  };

  let pf4Stage: OptionsAutoPilotBlockStage | null = null;
  let pf4Detail = `Daily ${input.utcDayTradesCount}/${input.maxTradesPerUtcDay} · Clear`;
  if (dailyTradesBlocked || dailyLossBlocked) {
    pf4Stage = 'DAILY_GUARD';
    pf4Detail = dailyTradesBlocked
      ? `Daily Guard trade limit reached (${input.utcDayTradesCount}/${input.maxTradesPerUtcDay} UTC)`
      : `Daily Guard loss limit reached (${input.dailyLossCount}/${input.maxDailyLosses})`;
  } else if (hourlyCapBlocked) {
    pf4Stage = 'HOURLY_CAP';
    pf4Detail = `Hourly Auto-Pilot cap reached (${input.hourlyAutoTradesCount}/${input.maxHourlyAutoTrades}/hr)`;
  } else if (cooldownActive) {
    pf4Stage = 'COOLDOWN';
    if (input.postCloseCooldownRemainingSec > 0) {
      const m = Math.floor(input.postCloseCooldownRemainingSec / 60);
      const s = input.postCloseCooldownRemainingSec % 60;
      pf4Detail = `Post-close cooldown (${m}m ${s}s remaining)`;
    } else if (input.postSlCooldownRemainingBars > 0) {
      pf4Detail = `Post-SL cooldown (${input.postSlCooldownRemainingBars} bars remaining)`;
    } else {
      pf4Detail = `Dispatch pacing cooldown (${input.autoCooldownRemainingSec}s remaining)`;
    }
  }
  const preFlight4: OptionsAutoPilotGateItem = {
    id: 'preflight_4_daily_guard_cooldowns',
    group: 'PREFLIGHT',
    index: 6,
    shortLabel: pf4Stage === 'DAILY_GUARD' ? 'Daily Guard' : pf4Stage === 'HOURLY_CAP' ? 'Hourly Cap' : 'Cooldowns',
    title: '4. Daily Guard (3/3), Hourly Cap & Cooldown',
    passed: pf4Stage === null,
    detail: pf4Detail,
    blockStage: pf4Stage,
  };

  let pf5Stage: OptionsAutoPilotBlockStage | null = null;
  let pf5Detail = `Avail $${input.availableEquityUsd.toFixed(0)} · ${resolvedPolicy.dteLabel}`;
  if (modeMismatch) {
    pf5Stage = 'MODE_MISMATCH';
    pf5Detail = `Mode mismatch detected against ${input.tradingMode} lock/session`;
  } else if (!expiryAllowed) {
    pf5Stage = 'CUTOFF_12UTC';
    pf5Detail = '12:00 UTC expiry cutoff active (<12h without rolled 2-DTE cycle)';
  } else if (marginUtilTooHigh) {
    pf5Stage = 'MARGIN_CAP';
    pf5Detail = `Account margin utilization ${input.accountMarginUtilizationPct.toFixed(1)}% >= ${maxAcctMarginUtil}% ceiling`;
  } else if (marginInsufficient) {
    pf5Stage = 'MARGIN_CAP';
    pf5Detail = `Insufficient margin ($${input.availableEquityUsd.toFixed(2)} avail vs $${input.requiredMarginUsd.toFixed(2)} req)`;
  }
  const preFlight5: OptionsAutoPilotGateItem = {
    id: 'preflight_5_margin_mode_cutoff',
    group: 'PREFLIGHT',
    index: 7,
    shortLabel: 'Margin & 12UTC',
    title: '5. Margin Cap, Mode & 12:00 UTC Cutoff',
    passed: pf5Stage === null,
    detail: pf5Detail,
    blockStage: pf5Stage,
  };

  const riskGates = [riskGate1, riskGate2];
  const preFlightGates = [preFlight1, preFlight2, preFlight3, preFlight4, preFlight5];
  const gates = [...riskGates, ...preFlightGates];

  const riskPassedCount = riskGates.filter((g) => g.passed).length;
  const preFlightPassedCount = preFlightGates.filter((g) => g.passed).length;
  const totalPassedCount = riskPassedCount + preFlightPassedCount;
  const all7Passed = totalPassedCount === 7;

  const bootElapsedMs =
    typeof input.appBootTimestamp === 'number' && input.appBootTimestamp > 0
      ? nowMs - input.appBootTimestamp
      : OPTIONS_AUTOPILOT_BOOT_GUARD_MS + 1;
  const withinBootGuard = bootElapsedMs < OPTIONS_AUTOPILOT_BOOT_GUARD_MS;
  const bootRemainingSec = Math.max(1, Math.ceil((OPTIONS_AUTOPILOT_BOOT_GUARD_MS - bootElapsedMs) / 1000));

  const recentExecActive =
    Boolean(input.recentExecution) &&
    input.recentExecution!.mode === input.tradingMode &&
    nowMs - input.recentExecution!.timestampMs <= RECENT_EXECUTION_BANNER_MS;

  const recentDispatchBlockActive =
    Boolean(input.lastDispatchBlock) &&
    nowMs - input.lastDispatchBlock!.timestampMs <= 30_000;

  // Hard halts
  if (input.killSwitchActive) {
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: false,
      phase: 'HALTED',
      blockStage: 'KILL_SWITCH',
      blockReason: 'Kill Switch active — automated entries halted.',
      bannerText: 'HALTED · KILL SWITCH',
      compactSubStatus: 'HALTED · KILL SWITCH',
      nearMissReason: 'BLOCKED [KILL_SWITCH] Kill Switch active',
    };
  }
  if (input.threeSlLocked) {
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: false,
      phase: 'HALTED',
      blockStage: 'THREE_SL_LOCK',
      blockReason: '3-SL Daily Lock active — automated entries halted.',
      bannerText: 'HALTED · 3-SL LOCK',
      compactSubStatus: 'HALTED · 3-SL LOCK',
      nearMissReason: 'BLOCKED [THREE_SL_LOCK] Daily 3-SL lock active',
    };
  }
  if (input.isLiveUnverified) {
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: false,
      phase: 'KEYS',
      blockStage: 'API_KEYS_REQUIRED',
      blockReason: 'Connect Delta Exchange API Keys in Settings.',
      bannerText: 'KEYS REQUIRED',
      compactSubStatus: 'KEYS REQUIRED',
      nearMissReason: 'BLOCKED [API_KEYS_REQUIRED] Connect API keys in Settings',
    };
  }

  // Active execution in-flight
  if (input.isExecuting) {
    const strat = input.recommendedStrategy || input.selectedStrategyName;
    const text = `EXECUTING [${input.tradingMode}] · ${strat}`;
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: false,
      phase: 'EXECUTING',
      blockStage: null,
      blockReason: null,
      bannerText: text,
      compactSubStatus: text,
      nearMissReason: text,
    };
  }

  if (!input.isAutoPilotArmed) {
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: false,
      phase: 'OFF',
      blockStage: null,
      blockReason: null,
      bannerText: 'OFF',
      compactSubStatus: null,
      nearMissReason: all7Passed ? `7/7 READY · ${input.recommendedStrategy || input.selectedStrategyName}` : gates.find((g) => !g.passed)?.detail || 'Standby',
    };
  }

  // Open position / active strategy lock
  if (isRecoveryRequired) {
    const reason = preFlight3.detail;
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: false,
      phase: 'BLOCKED',
      blockStage: 'RECOVERY_REQUIRED',
      blockReason: reason,
      bannerText: 'BLOCKED [RECOVERY_REQUIRED]',
      compactSubStatus: 'BLOCKED [RECOVERY_REQUIRED]',
      nearMissReason: `BLOCKED [RECOVERY_REQUIRED] ${reason}`,
    };
  }

  if (duplicateLockBlocked) {
    const text = recentExecActive
      ? `EXECUTED [${input.tradingMode}] · ${input.recentExecution!.strategyName} · MANAGING OPEN LEG`
      : 'ARMED · MANAGING OPEN LEG';
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: false,
      phase: recentExecActive ? 'EXECUTED' : 'MANAGING',
      blockStage: null,
      blockReason: null,
      bannerText: text,
      compactSubStatus: text,
      nearMissReason: preFlight3.detail,
    };
  }

  // All 7/7 gates pass -> check runtime dispatch blockers BEFORE declaring ready/waiting
  if (all7Passed) {
    if (withinBootGuard) {
      const reason = `Startup sync safety window (${bootRemainingSec}s remaining)`;
      const text = `BLOCKED [BOOT_GUARD] ${bootRemainingSec}s`;
      return {
        gates,
        riskGates,
        preFlightGates,
        riskPassedCount,
        preFlightPassedCount,
        totalPassedCount,
        all7Passed,
        canDispatchNow: false,
        phase: 'BLOCKED',
        blockStage: 'BOOT_GUARD',
        blockReason: reason,
        bannerText: text,
        compactSubStatus: text,
        nearMissReason: `BLOCKED [BOOT_GUARD] ${reason}`,
      };
    }

    if (!input.isExchangeHydrated) {
      const reason = `Syncing ${input.tradingMode} exchange balances and positions`;
      const text = 'BLOCKED [HYDRATION_SYNC]';
      return {
        gates,
        riskGates,
        preFlightGates,
        riskPassedCount,
        preFlightPassedCount,
        totalPassedCount,
        all7Passed,
        canDispatchNow: false,
        phase: 'BLOCKED',
        blockStage: 'HYDRATION_SYNC',
        blockReason: reason,
        bannerText: text,
        compactSubStatus: text,
        nearMissReason: `BLOCKED [HYDRATION_SYNC] ${reason}`,
      };
    }

    if (recentDispatchBlockActive && input.lastDispatchBlock) {
      const { stage, reason } = input.lastDispatchBlock;
      const text = `BLOCKED [${stage}] ${reason}`;
      return {
        gates,
        riskGates,
        preFlightGates,
        riskPassedCount,
        preFlightPassedCount,
        totalPassedCount,
        all7Passed,
        canDispatchNow: false,
        phase: 'BLOCKED',
        blockStage: stage,
        blockReason: reason,
        bannerText: text.length > 54 ? `BLOCKED [${stage}]` : text,
        compactSubStatus: `BLOCKED [${stage}]`,
        nearMissReason: text,
      };
    }

    const strat = input.recommendedStrategy || input.selectedStrategyName;
    const readyText = recentExecActive
      ? `EXECUTED [${input.tradingMode}] · ${input.recentExecution!.strategyName}`
      : `7/7 READY · DISPATCHING ${strat}`;
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: true,
      phase: recentExecActive ? 'EXECUTED' : 'READY',
      blockStage: null,
      blockReason: null,
      bannerText: readyText,
      compactSubStatus: readyText,
      nearMissReason: `READY [7/7] ${strat} · ${resolvedPolicy.dteLabel}`,
    };
  }

  // < 7/7 gates pass -> surface exact failing gate count (0..6/7) AND exact blockStage + reason
  const firstFailed = gates.find((g) => !g.passed)!;
  const stage = firstFailed.blockStage || 'CPR_REGIME';

  // If the only failing gate is a runtime execution guard (SPREAD_GUARD, STALE_QUOTE, COOLDOWN, DAILY_GUARD, HOURLY_CAP, CUTOFF_12UTC, MODE_MISMATCH, MARGIN_CAP, RISK_CAP, DISPATCH_ERROR),
  // surface explicit BLOCKED [<STAGE>] rather than vague WAITING FOR GATE!
  const explicitBlockedStages = new Set<OptionsAutoPilotBlockStage>([
    'SPREAD_GUARD',
    'STALE_QUOTE',
    'COOLDOWN',
    'DAILY_GUARD',
    'HOURLY_CAP',
    'CUTOFF_12UTC',
    'MODE_MISMATCH',
    'MARGIN_CAP',
    'RISK_CAP',
    'DISPATCH_ERROR',
  ]);
  if (explicitBlockedStages.has(stage)) {
    const label = `BLOCKED [${stage}] (${totalPassedCount}/7)`;
    return {
      gates,
      riskGates,
      preFlightGates,
      riskPassedCount,
      preFlightPassedCount,
      totalPassedCount,
      all7Passed,
      canDispatchNow: false,
      phase: 'BLOCKED',
      blockStage: stage,
      blockReason: firstFailed.detail,
      bannerText: label,
      compactSubStatus: label,
      nearMissReason: `BLOCKED [${stage}] ${firstFailed.detail}`,
    };
  }

  const waitingText =
    stage === 'ANALYZING'
      ? `ANALYZING CHAIN (${totalPassedCount}/7)`
      : `WAITING FOR GATE ${totalPassedCount}/7 (${firstFailed.shortLabel})`;
  return {
    gates,
    riskGates,
    preFlightGates,
    riskPassedCount,
    preFlightPassedCount,
    totalPassedCount,
    all7Passed,
    canDispatchNow: false,
    phase: 'WAITING',
    blockStage: stage,
    blockReason: firstFailed.detail,
    bannerText: waitingText,
    compactSubStatus: waitingText,
    nearMissReason: `GATE ${firstFailed.index}/7 [${stage}]: ${firstFailed.detail}`,
  };
}
