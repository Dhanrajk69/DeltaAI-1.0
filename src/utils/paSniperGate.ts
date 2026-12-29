import {
  PA_SNIPER_STRATEGY_ID,
  PA_SNIPER_BADGE,
  evaluatePaSniper25,
  type PaSniperEvaluation,
  type PaSniperInput,
  type PaCandle,
} from './paSniperEngine';
import type { UnifiedGateItem } from './unifiedConfluence';

export interface PaSniper12GateContext {
  symbol: string;
  candles4h?: ReadonlyArray<PaCandle> | null;
  candles1h?: ReadonlyArray<PaCandle> | null;
  candles15m?: ReadonlyArray<PaCandle> | null;
  candles5m?: ReadonlyArray<PaCandle> | null;
  markPrice?: number | null;
  spreadPct?: number | null;
  liquidityOk?: boolean;
  nowMs?: number;
  excludeFormingBar?: boolean;
  skipStalenessCheck?: boolean;
  previousSignal?: PaSniperInput['previousSignal'];
  paConfig?: PaSniperInput['config'];
  precomputedEval?: PaSniperEvaluation | null;
  // Gate 10 / 11 / 12 execution & risk parameters (reused from authoritative Risk Engine & Gate Control)
  coinQty: number;
  effectiveContracts: number;
  walletBalance: number;
  marginRequiredUsd: number;
  marginUsagePct: number;
  marginCapValid: boolean;
  isDailyLossBreakerClear: boolean;
  dailyLossBreakerReason?: string;
  dailyLossPct: number;
  daily3SlHalted?: boolean;
  cooldownActive?: boolean;
  cooldownReason?: string;
  smartTargetValid?: boolean;
  smartTargetReason?: string;
  isAuthReady: boolean;
  isFeedHealthy: boolean;
  autoPilotEnabled?: boolean;
  killSwitchActive?: boolean;
  modeRestricted?: boolean;
  modeRestrictionReason?: string;
  hasConflictingPosition?: boolean;
  conflictReason?: string;
  signalCreatedAtMs?: number | null;
  signalExpiresAtMs?: number | null;
}

export interface PaSniper12GateResult {
  evaluation: PaSniperEvaluation;
  gates: UnifiedGateItem[];
  passedCount: number;
  totalCount: 12;
  allPassed: boolean;
  overallStatus: 'PASSED' | 'WAITING' | 'BLOCKED';
  blockCode: string | null;
  blockReason: string | null;
  statusBannerLabel: string;
}

/**
 * Strategy-specific 12-Gate Intelligent Gate Profile for PA_SNIPER_25 ($25 PA SNIPER).
 * Uses strictly Pure Price Action (zero ADX, RSI, EMA, or Camarilla).
 */
export function evaluatePaSniper12Gates(ctx: PaSniper12GateContext): PaSniper12GateResult {
  const nowMs = Number.isFinite(ctx.nowMs) ? Number(ctx.nowMs) : Date.now();
  const evalRes =
    ctx.precomputedEval ??
    evaluatePaSniper25({
      symbol: ctx.symbol,
      candles4h: ctx.candles4h,
      candles1h: ctx.candles1h,
      candles15m: ctx.candles15m,
      candles5m: ctx.candles5m,
      liveMarkPrice: ctx.markPrice,
      spreadPct: ctx.spreadPct,
      liquidityOk: ctx.liquidityOk,
      nowMs,
      excludeFormingBar: ctx.excludeFormingBar,
      skipStalenessCheck: ctx.skipStalenessCheck,
      previousSignal: ctx.previousSignal,
      config: ctx.paConfig,
    });

  // Gate 01 — Market Data Validation (4H, 1H, 15M, 5M fresh closed bars)
  const g1Passed = evalRes.dataValid && ctx.isFeedHealthy;
  const g1Status: UnifiedGateItem['status'] = g1Passed ? 'PASSED' : 'BLOCKED';
  const gate01: UnifiedGateItem = {
    index: '01',
    id: 'pa-market-data',
    label: 'Market Data (4H/1H/15M/5M)',
    readout: g1Passed
      ? `Closed Bars OK (${evalRes.structure5m?.closedBarsCount ?? 0}x5M)`
      : !ctx.isFeedHealthy
      ? 'FEED UNHEALTHY'
      : 'DATA INCOMPLETE',
    detail: g1Passed
      ? `4H(${evalRes.structure4h?.closedBarsCount}), 1H(${evalRes.structure1h?.closedBarsCount}), 15M(${evalRes.structure15m?.closedBarsCount}), 5M(${evalRes.structure5m?.closedBarsCount}) closed candles verified fresh.`
      : evalRes.dataIssues.join('; ') || 'Live candle feed unhealthy or stale.',
    passed: g1Passed,
    status: g1Status,
  };

  // Gate 02 — 4H Structural Context
  const s4h = evalRes.structure4h;
  const g2Passed = Boolean(evalRes.dataValid && s4h && evalRes.htf4hValid);
  const gate02: UnifiedGateItem = {
    index: '02',
    id: 'pa-4h-context',
    label: '4H Structural Context',
    readout: !evalRes.dataValid || !s4h
      ? 'No 4H Data'
      : g2Passed
      ? `${s4h.bias} · ${s4h.dealingRange.zone}`
      : `Conflict (${s4h.bias}/${s4h.dealingRange.zone})`,
    detail: !s4h
      ? '4H structure unavailable.'
      : g2Passed
      ? `4H bias ${s4h.bias} (${s4h.lastSequenceLabel}), dealing zone ${s4h.dealingRange.zone} (${s4h.dealingRange.positionPct}%), ${s4h.liquidityPools.length} BSL/SSL pools.`
      : `4H structural conflict: ${s4h.bias} in ${s4h.dealingRange.zone} opposes ${evalRes.direction} setup without clean sweep + CHoCH.`,
    passed: g2Passed,
    status: g2Passed ? 'PASSED' : 'BLOCKED',
  };

  // Gate 03 — 1H Structural Validation
  const s1h = evalRes.structure1h;
  const g3Passed = Boolean(evalRes.dataValid && s1h && evalRes.htf1hValid);
  const gate03: UnifiedGateItem = {
    index: '03',
    id: 'pa-1h-structure',
    label: '1H Structure & Liquidity',
    readout: !s1h
      ? 'No 1H Data'
      : g3Passed
      ? `${s1h.bias} · ${s1h.liquidityPools.length} Pools`
      : 'Waiting 1H Structure',
    detail: !s1h
      ? '1H structure unavailable.'
      : g3Passed
      ? `1H bias ${s1h.bias} (${s1h.lastSequenceLabel}), EQH/EQL/BSL/SSL pools=${s1h.liquidityPools.length}, S/D zones=${s1h.supplyZones.length + s1h.demandZones.length}.`
      : '1H internal/external swing & liquidity map incomplete.',
    passed: g3Passed,
    status: g3Passed ? 'PASSED' : 'WAITING',
  };

  // Gate 04 — Liquidity Sweep & Rejection
  const sw = evalRes.sweep;
  const g4Passed = evalRes.sweepValid;
  const g4Blocked = Boolean(sw.failedReason);
  const gate04: UnifiedGateItem = {
    index: '04',
    id: 'pa-liquidity-sweep',
    label: 'Liquidity Sweep & Rejection',
    readout: g4Passed
      ? `${sw.direction === 'BULLISH_SSL_SWEEP' ? 'SSL' : 'BSL'} Sweep OK`
      : g4Blocked
      ? 'Sweep Failed'
      : 'Waiting Sweep',
    detail: g4Passed
      ? `${sw.timeframe} ${sw.poolType} swept at ${sw.sweptLevel.toFixed(2)} (wick ${(sw.wickRejectionRatio * 100).toFixed(0)}%) and reclaimed inside at ${sw.reclaimClose.toFixed(2)}.`
      : sw.failedReason || 'Awaiting BSL/SSL/EQH/EQL sweep with rejection close back inside.',
    passed: g4Passed,
    status: g4Passed ? 'PASSED' : g4Blocked ? 'BLOCKED' : 'WAITING',
  };

  // Gate 05 — 15M Setup Validation (RANGE_REVERSAL / TREND_EXHAUSTION)
  const g5BlockedRegime =
    evalRes.regime === 'TRANSITIONAL' ||
    evalRes.regime === 'UNCLEAR' ||
    evalRes.hardNoTradeReasons.some((r) => r.includes('Trend continuation'));
  const g5Passed = evalRes.setup15mValid && !g5BlockedRegime && evalRes.pathway !== 'NONE';
  const gate05: UnifiedGateItem = {
    index: '05',
    id: 'pa-15m-setup',
    label: '15M Setup & Regime',
    readout: g5Passed
      ? `${evalRes.pathway === 'RANGE_REVERSAL' ? 'Range Rev' : 'Trend Exh'} (${evalRes.regime})`
      : g5BlockedRegime
      ? `Blocked: ${evalRes.regime}`
      : 'No 15M Setup',
    detail: g5Passed
      ? `${evalRes.pathway} qualified under ${evalRes.regime}: ${evalRes.regimeReason}`
      : evalRes.regimeReason || '15M structural regime does not qualify for Range Reversal or Trend Exhaustion.',
    passed: g5Passed,
    status: g5Passed ? 'PASSED' : g5BlockedRegime ? 'BLOCKED' : 'WAITING',
  };

  // Gate 06 — BOS / CHoCH Validation
  const g6Passed = evalRes.bosChochValid;
  const gate06: UnifiedGateItem = {
    index: '06',
    id: 'pa-bos-choch',
    label: 'BOS / CHoCH Shift',
    readout: g6Passed
      ? `${evalRes.structure15m?.lastChoch ? '15M CHoCH' : evalRes.structure15m?.lastBos ? '15M BOS' : '5M Shift'} OK`
      : 'Waiting BOS/CHoCH',
    detail: g6Passed
      ? `Confirmed structural shift aligned for ${evalRes.direction} reversal leg.`
      : 'Awaiting confirmed BOS or CHoCH close breaking opposing swing after sweep.',
    passed: g6Passed,
    status: g6Passed ? 'PASSED' : 'WAITING',
  };

  // Gate 07 — Displacement Validation
  const g7Passed = evalRes.displacementValid;
  const gate07: UnifiedGateItem = {
    index: '07',
    id: 'pa-displacement',
    label: 'Displacement Impulse',
    readout: g7Passed
      ? `${evalRes.displacement.rangeMultipleVsMedian}x Bar (${Math.round(evalRes.displacement.bodyRatio * 100)}%)`
      : 'No Displacement',
    detail: g7Passed
      ? evalRes.displacement.reason
      : 'Missing strong directional displacement candle body breaking opposing structure.',
    passed: g7Passed,
    status: g7Passed ? 'PASSED' : 'WAITING',
  };

  // Gate 08 — FVG & Retest Validation
  const fvg = evalRes.activeFvg;
  const g8Passed = evalRes.fvgRetestValid;
  const g8Invalidated = Boolean(
    fvg?.invalidated ||
      fvg?.status === 'FULLY_MITIGATED' ||
      evalRes.hardNoTradeReasons.some((r) => r.includes('FVG'))
  );
  const gate08: UnifiedGateItem = {
    index: '08',
    id: 'pa-fvg-retest',
    label: 'FVG & Retest Validity',
    readout: g8Passed && fvg
      ? `${fvg.timeframe} FVG (${fvg.mitigationPct}% filled)`
      : g8Invalidated
      ? 'FVG Invalidated'
      : 'Awaiting FVG/Retest',
    detail: g8Passed && fvg
      ? `${fvg.timeframe} ${fvg.direction} FVG [${fvg.lower.toFixed(2)}–${fvg.upper.toFixed(2)}], status=${fvg.status}, mitigation=${fvg.mitigationPct}%, retestHeld=${fvg.retestHeld}.`
      : g8Invalidated
      ? 'FVG closed completely through opposing boundary or 100% mitigated.'
      : 'Waiting for valid unmitigated FVG / clean structural retest zone (FVG alone never triggers entry).',
    passed: g8Passed,
    status: g8Passed ? 'PASSED' : g8Invalidated ? 'BLOCKED' : 'WAITING',
  };

  // Gate 09 — Strictly Closed 5M Entry + PA Score Quality
  const scorePassed = evalRes.score.total >= 75;
  const g9Blocked =
    evalRes.entry5m.overExtended ||
    evalRes.hardNoTradeReasons.some(
      (r) =>
        r.includes('over-extended') ||
        r.includes('stop distance') ||
        r.includes('R:R') ||
        r.includes('below WAIT minimum')
    );
  const g9Passed = evalRes.entry5mValid && scorePassed && !g9Blocked;
  const gate09: UnifiedGateItem = {
    index: '09',
    id: 'pa-5m-entry',
    label: '5M Closed Entry & Score',
    readout: g9Passed
      ? `${evalRes.entry5m.pattern} · ${evalRes.score.total}/100`
      : g9Blocked
      ? `Blocked (${evalRes.score.total}/100)`
      : `Score ${evalRes.score.total}/100 (${evalRes.score.tier})`,
    detail: g9Passed
      ? `${evalRes.entry5m.reason} · SL ${evalRes.entry5m.stopDistancePct}% · R:R ${evalRes.entry5m.riskRewardRatio} · PA Score ${evalRes.score.total}/100 [${evalRes.score.tier}].`
      : evalRes.noTradeReason || evalRes.entry5m.reason,
    passed: g9Passed,
    status: g9Passed ? 'PASSED' : g9Blocked ? 'BLOCKED' : 'WAITING',
  };

  // Gate 10 — Execution Quality (Spread, Liquidity, Position Size, Freshness/TTL)
  const signalExpiresMs = ctx.signalExpiresAtMs ?? evalRes.expiresAtMs;
  const isSignalExpired =
    evalRes.isExpired || (signalExpiresMs > 0 && nowMs > signalExpiresMs);
  const sizeValid = ctx.coinQty > 0 && ctx.effectiveContracts > 0;
  const spreadOk =
    ctx.spreadPct === undefined ||
    ctx.spreadPct === null ||
    !Number.isFinite(ctx.spreadPct) ||
    ctx.spreadPct <= 0.15;
  const liqOk = ctx.liquidityOk !== false;
  const g10Passed = evalRes.executionQualityValid && sizeValid && spreadOk && liqOk && !isSignalExpired;
  const g10Blocked = !spreadOk || !liqOk || isSignalExpired;
  const gate10: UnifiedGateItem = {
    index: '10',
    id: 'pa-execution-quality',
    label: 'Execution Quality & TTL',
    readout: isSignalExpired
      ? 'Signal Expired'
      : !spreadOk
      ? `Spread ${Number(ctx.spreadPct).toFixed(3)}% High`
      : !liqOk
      ? 'Liquidity Fail'
      : !sizeValid
      ? 'Size Pending'
      : `Qty ${ctx.effectiveContracts} cts · Fresh`,
    detail: isSignalExpired
      ? 'Signal exceeded 15m TTL expiration — waiting fresh closed 5M setup.'
      : !spreadOk
      ? `Spread ${Number(ctx.spreadPct).toFixed(3)}% exceeds max 0.15%.`
      : !liqOk
      ? 'Orderbook depth / liquidity check failed.'
      : !sizeValid
      ? 'Valid Smart-Target / Risk-Engine contract size required (> 0).'
      : `Execution quality verified: ${ctx.effectiveContracts} cts (${ctx.coinQty}), spread ${Number(ctx.spreadPct ?? 0).toFixed(3)}%, signal fresh.`,
    passed: g10Passed,
    status: g10Passed ? 'PASSED' : g10Blocked ? 'BLOCKED' : 'WAITING',
  };

  // Gate 11 — Risk Engine (Authoritative Risk Limits, Margin <= 35%, Cooldowns, Daily Breaker, 3-SL Halt)
  const riskCleared =
    ctx.isDailyLossBreakerClear &&
    !ctx.daily3SlHalted &&
    !ctx.cooldownActive &&
    ctx.walletBalance > 0 &&
    ctx.marginCapValid &&
    ctx.smartTargetValid !== false;
  const gate11: UnifiedGateItem = {
    index: '11',
    id: 'pa-risk-engine',
    label: 'Risk Engine & Exposure',
    readout: !ctx.isDailyLossBreakerClear
      ? 'Daily Loss Breaker'
      : ctx.daily3SlHalted
      ? '3-SL Daily Halt'
      : ctx.cooldownActive
      ? 'Cooldown Active'
      : ctx.smartTargetValid === false
      ? 'Target Infeasible'
      : !ctx.marginCapValid
      ? `Margin ${ctx.marginUsagePct.toFixed(1)}% > 35%`
      : `Mgn ${ctx.marginUsagePct.toFixed(1)}% · Risk OK`,
    detail: !ctx.isDailyLossBreakerClear
      ? ctx.dailyLossBreakerReason || `Daily loss breaker active (-${ctx.dailyLossPct.toFixed(1)}%).`
      : ctx.daily3SlHalted
      ? '3-SL daily halt lock active — new entries blocked.'
      : ctx.cooldownActive
      ? ctx.cooldownReason || 'Post-SL / Post-TP cooldown active.'
      : ctx.smartTargetValid === false
      ? ctx.smartTargetReason || '$25 Smart Target feasibility check failed.'
      : !ctx.marginCapValid
      ? `Margin $${ctx.marginRequiredUsd.toFixed(2)} (${ctx.marginUsagePct.toFixed(1)}%) exceeds 35% cap.`
      : `Risk Engine approved: Margin ${ctx.marginUsagePct.toFixed(1)}% <= 35%, daily loss ${ctx.dailyLossPct.toFixed(1)}%, SL ${evalRes.entry5m.stopDistancePct}%.`,
    passed: riskCleared,
    status: riskCleared ? 'PASSED' : ctx.walletBalance <= 0 && ctx.isDailyLossBreakerClear ? 'WAITING' : 'BLOCKED',
  };

  // Gate 12 — Execution Authorization (Auto-Pilot, API Auth, Kill Switch, Mode, Ownership / Conflict)
  const autoPilotOn = ctx.autoPilotEnabled !== false;
  const noKillSwitch = ctx.killSwitchActive !== true;
  const modeAllowed = ctx.modeRestricted !== true;
  const noConflict = ctx.hasConflictingPosition !== true;
  const g12Passed = autoPilotOn && ctx.isAuthReady && noKillSwitch && modeAllowed && noConflict;
  const gate12: UnifiedGateItem = {
    index: '12',
    id: 'pa-exec-auth',
    label: 'Execution Authorization',
    readout: !noKillSwitch
      ? 'KILL SWITCH'
      : !ctx.isAuthReady
      ? 'AUTH MISSING'
      : !modeAllowed
      ? 'MODE RESTRICTED'
      : !noConflict
      ? 'POSITION CONFLICT'
      : !autoPilotOn
      ? 'Auto-Pilot OFF'
      : 'AUTHORIZED',
    detail: !noKillSwitch
      ? 'Kill Switch is active — automated entries halted.'
      : !ctx.isAuthReady
      ? 'Trading API authentication / mode permission unavailable.'
      : !modeAllowed
      ? ctx.modeRestrictionReason || 'Current trading mode restricted.'
      : !noConflict
      ? ctx.conflictReason || 'Conflicting open position or strategy ownership lock active.'
      : !autoPilotOn
      ? 'Auto-Pilot is OFF — awaiting explicit Auto-Pilot activation.'
      : 'Auto-Pilot ON, permissions verified, no Kill Switch or conflicting position.',
    passed: g12Passed,
    status: g12Passed ? 'PASSED' : 'BLOCKED',
  };

  const gates: UnifiedGateItem[] = [
    gate01,
    gate02,
    gate03,
    gate04,
    gate05,
    gate06,
    gate07,
    gate08,
    gate09,
    gate10,
    gate11,
    gate12,
  ];

  const passedCount = gates.filter((g) => g.passed).length;
  const totalCount = 12 as const;
  const allPassed = passedCount === 12;
  const firstBlocked = gates.find((g) => g.status === 'BLOCKED');
  const firstFailed = gates.find((g) => !g.passed);

  const overallStatus: 'PASSED' | 'WAITING' | 'BLOCKED' = allPassed
    ? 'PASSED'
    : firstBlocked
    ? 'BLOCKED'
    : 'WAITING';

  const blockCode = allPassed
    ? null
    : !ctx.isDailyLossBreakerClear
    ? 'DAILY_LOSS_BREAKER'
    : !ctx.isAuthReady
    ? 'API_KEYS_MISSING'
    : ctx.killSwitchActive
    ? 'KILL_SWITCH'
    : ctx.autoPilotEnabled === false
    ? 'AUTO_PILOT_OFF'
    : ctx.hasConflictingPosition
    ? 'POSITION_CONFLICT'
    : firstBlocked
    ? 'PA_GATE_BLOCKED'
    : 'PA_WAITING';

  const blockReason = allPassed
    ? null
    : (firstBlocked || firstFailed)?.detail || (firstBlocked || firstFailed)?.readout || null;

  const statusBannerLabel = allPassed
    ? `ALL 12/12 ${PA_SNIPER_BADGE} GATES PASSED · READY (${evalRes.score.total}/100)`
    : firstBlocked
    ? `BLOCKED G${firstBlocked.index}: ${firstBlocked.label} (${firstBlocked.readout})`
    : `WAITING G${firstFailed!.index}: ${firstFailed!.label} (${firstFailed!.readout})`;

  return {
    evaluation: evalRes,
    gates,
    passedCount,
    totalCount,
    allPassed,
    overallStatus,
    blockCode,
    blockReason,
    statusBannerLabel,
  };
}

export { PA_SNIPER_STRATEGY_ID, PA_SNIPER_BADGE };
