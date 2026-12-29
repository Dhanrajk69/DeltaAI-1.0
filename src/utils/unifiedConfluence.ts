import type { MaSlopeData, SignalValidityState } from '../types';

export interface OhlcBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/**
 * Normalizes candles: drops invalid/non-positive closes, deduplicates by timestamp
 * (keeping the latest row), and sorts strictly ascending (oldest -> newest).
 */
export function normalizeAndSortCandlesAsc<T extends OhlcBar>(rawCandles: T[] | null | undefined): T[] {
  if (!Array.isArray(rawCandles) || rawCandles.length === 0) return [];
  const byTime = new Map<number, T>();
  for (const bar of rawCandles) {
    if (!bar) continue;
    const t = Number(bar.time);
    const c = Number(bar.close);
    if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(c) || c <= 0) continue;
    byTime.set(t, bar);
  }
  return Array.from(byTime.values()).sort((a, b) => Number(a.time) - Number(b.time));
}

export interface SafeMaSlopeResult {
  valid: boolean;
  period: number;
  currentMa: number;
  prevMa: number;
  ema9: number;
  ema21: number;
  rawSlopePct: number;
  slopePct: number;
  slopeFormatted: string;
  direction: 'UP' | 'DOWN' | 'FLAT';
  angleDeg: number;
  streakCandles: number;
  confidencePct: number;
  isOutlierClamped: boolean;
}

function calcEmaSeries(closes: number[], period: number): number[] {
  const n = closes.length;
  if (n === 0) return [];
  const p = Math.max(1, Math.min(period, n));
  const k = 2 / (p + 1);
  const out: number[] = new Array(n);
  let ema = closes[0];
  out[0] = ema;
  for (let i = 1; i < n; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function classifySlopeDirection(pct: number): 'UP' | 'DOWN' | 'FLAT' {
  if (pct >= 0.02) return 'UP';
  if (pct <= -0.02) return 'DOWN';
  return 'FLAT';
}

/**
 * Single authoritative 15m EMA slope calculator.
 * - Sorts and deduplicates bars oldest -> newest (prevents reversed API sign flips)
 * - Computes EMA9 and EMA21 from the exact same series for honest stack alignment
 * - Clamps corrupted single-bar outlier spikes (> maxBarSlopeAbsPct)
 */
export function computeSafe15mMaSlopeFromCandles(
  rawCandles: OhlcBar[] | null | undefined,
  period: number = 20,
  maxBarSlopeAbsPct: number = 2.5
): SafeMaSlopeResult {
  const sorted = normalizeAndSortCandlesAsc(rawCandles);
  if (sorted.length < 5) {
    return {
      valid: false,
      period,
      currentMa: 0,
      prevMa: 0,
      ema9: 0,
      ema21: 0,
      rawSlopePct: 0,
      slopePct: 0,
      slopeFormatted: '+0.00%',
      direction: 'FLAT',
      angleDeg: 0,
      streakCandles: 1,
      confidencePct: 50,
      isOutlierClamped: false,
    };
  }

  const closes = sorted.map((c) => Number(c.close));
  const emaValues = calcEmaSeries(closes, period);
  const ema9Values = calcEmaSeries(closes, 9);
  const ema21Values = calcEmaSeries(closes, 21);

  const n = emaValues.length;
  const currentMa = emaValues[n - 1];
  const prevMa = emaValues[n - 2];
  const ema9 = ema9Values[n - 1];
  const ema21 = ema21Values[n - 1];

  const rawSlopePct = prevMa > 0 ? ((currentMa - prevMa) / prevMa) * 100 : 0;
  const safeLimit = Math.max(0.5, maxBarSlopeAbsPct);
  const isOutlierClamped = Math.abs(rawSlopePct) > safeLimit;
  const clampedSlopePct = isOutlierClamped
    ? Math.sign(rawSlopePct) * safeLimit
    : rawSlopePct;
  const slopePct = +clampedSlopePct.toFixed(2);
  const slopeFormatted = `${slopePct >= 0 ? '+' : ''}${slopePct.toFixed(2)}%`;
  const angleDeg = Math.round(Math.atan(slopePct / 0.12) * (180 / Math.PI));
  const direction = classifySlopeDirection(slopePct);

  let streakCandles = 1;
  for (let i = n - 2; i >= 1; i--) {
    const stepPrev = emaValues[i - 1];
    const stepCurr = emaValues[i];
    const stepRawPct = stepPrev > 0 ? ((stepCurr - stepPrev) / stepPrev) * 100 : 0;
    const stepClamped = Math.max(-safeLimit, Math.min(safeLimit, stepRawPct));
    if (classifySlopeDirection(+stepClamped.toFixed(2)) === direction) {
      streakCandles++;
    } else {
      break;
    }
  }

  const lookbackSteps = Math.min(4, n - 1);
  let consistentSteps = 0;
  if (lookbackSteps > 0 && direction !== 'FLAT') {
    for (let i = n - 1; i > n - 1 - lookbackSteps; i--) {
      const stepDiff = emaValues[i] - emaValues[i - 1];
      if ((direction === 'UP' && stepDiff > 0) || (direction === 'DOWN' && stepDiff < 0)) {
        consistentSteps++;
      }
    }
  }
  const persistenceRatio = lookbackSteps > 0 ? consistentSteps / lookbackSteps : 0.5;
  const angleStrength = Math.min(1, Math.abs(angleDeg) / 55);
  const confidencePct =
    direction === 'FLAT'
      ? Math.max(40, Math.min(65, Math.round(58 - Math.abs(slopePct) * 300)))
      : Math.max(45, Math.min(98, Math.round(42 + angleStrength * 34 + persistenceRatio * 22)));

  return {
    valid: true,
    period: Math.min(period, sorted.length),
    currentMa,
    prevMa,
    ema9,
    ema21,
    rawSlopePct: +rawSlopePct.toFixed(2),
    slopePct,
    slopeFormatted,
    direction,
    angleDeg,
    streakCandles,
    confidencePct,
    isOutlierClamped,
  };
}

export interface UnifiedEmaSlopeReadout {
  slopePct: number;
  slopeFormatted: string;
  direction: 'UP' | 'DOWN' | 'FLAT';
  emaRelation: 'BULL' | 'BEAR' | 'FLAT';
  emaRelationLabel: string;
  isDivergent: boolean;
  isOutlierClamped: boolean;
  statusBadge: 'ALIGNED' | 'DIVERGENT' | 'NEUTRAL';
  toneClass: 'BULL' | 'BEAR' | 'WARN' | 'NEUTRAL';
}

/**
 * Shared EMA stack vs 15m MA Slope alignment evaluator.
 * Prevents contradictory UI such as displaying a green bullish slope next to `(EMA9 < EMA21)`.
 */
export function evaluateUnifiedEmaSlopeReadout(params: {
  maSlopeData?: Partial<MaSlopeData> | null;
  ema9?: number;
  ema21?: number;
}): UnifiedEmaSlopeReadout {
  const rawSlope = Number(params.maSlopeData?.slopePct ?? 0);
  const isOutlierClamped = Number.isFinite(rawSlope) && Math.abs(rawSlope) > 2.5;
  const slopePct = Number.isFinite(rawSlope)
    ? +Math.max(-2.5, Math.min(2.5, rawSlope)).toFixed(2)
    : 0;
  const slopeFormatted = `${slopePct >= 0 ? '+' : ''}${slopePct.toFixed(2)}%`;
  const direction: 'UP' | 'DOWN' | 'FLAT' =
    slopePct >= 0.02 ? 'UP' : slopePct <= -0.02 ? 'DOWN' : 'FLAT';

  const e9 = Number(params.ema9 ?? 0);
  const e21 = Number(params.ema21 ?? 0);
  let emaRelation: 'BULL' | 'BEAR' | 'FLAT' = 'FLAT';
  if (e9 > 0 && e21 > 0) {
    if (e9 > e21) emaRelation = 'BULL';
    else if (e9 < e21) emaRelation = 'BEAR';
    else emaRelation = 'FLAT';
  } else if (direction === 'UP') {
    emaRelation = 'BULL';
  } else if (direction === 'DOWN') {
    emaRelation = 'BEAR';
  }

  const isDivergent =
    (emaRelation === 'BEAR' && direction === 'UP') ||
    (emaRelation === 'BULL' && direction === 'DOWN');

  const baseRelationText =
    emaRelation === 'BULL'
      ? 'EMA9 > EMA21'
      : emaRelation === 'BEAR'
      ? 'EMA9 < EMA21'
      : 'EMA9 = EMA21';

  const statusBadge: 'ALIGNED' | 'DIVERGENT' | 'NEUTRAL' = isDivergent
    ? 'DIVERGENT'
    : direction === 'FLAT' || emaRelation === 'FLAT'
    ? 'NEUTRAL'
    : 'ALIGNED';

  const toneClass: 'BULL' | 'BEAR' | 'WARN' | 'NEUTRAL' = isDivergent
    ? 'WARN'
    : direction === 'UP'
    ? 'BULL'
    : direction === 'DOWN'
    ? 'BEAR'
    : 'NEUTRAL';

  return {
    slopePct,
    slopeFormatted,
    direction,
    emaRelation,
    emaRelationLabel: isDivergent
      ? `(${baseRelationText} · Divergent)`
      : `(${baseRelationText})`,
    isDivergent,
    isOutlierClamped,
    statusBadge,
    toneClass,
  };
}

export interface UnifiedSignalFreshness {
  status: 'FRESH' | 'AGING' | 'OVERDUE';
  isOverdue: boolean;
  isAging: boolean;
  ageSec: number;
  badgeText: string;
  reason: string | null;
}

/**
 * Single Stale Signal Guard shared by AI Command Centre & Trading Desk.
 * Forces fresh refresh before auto-dispatch when a signal exceeds its refresh window.
 */
export function evaluateUnifiedSignalFreshness(params: {
  signalValidity?: Partial<SignalValidityState> | null;
  lastSignalTimestamp?: number | null;
  lastCandleTimestamp?: number | null;
  nowMs?: number;
  maxAgingAgeMs?: number;
  maxFreshAgeMs?: number;
}): UnifiedSignalFreshness {
  const now = params.nowMs ?? Date.now();
  const maxAgingMs = params.maxAgingAgeMs ?? 3 * 60 * 1000;
  const maxFreshMs = params.maxFreshAgeMs ?? 5 * 60 * 1000;

  const sv = params.signalValidity;
  const refTs =
    (typeof params.lastSignalTimestamp === 'number' && params.lastSignalTimestamp > 0
      ? params.lastSignalTimestamp
      : 0) ||
    (typeof params.lastCandleTimestamp === 'number' && params.lastCandleTimestamp > 0
      ? params.lastCandleTimestamp
      : 0);
  const ageMs = refTs > 0 ? Math.max(0, now - refTs) : 0;
  const ageSec = Math.round(ageMs / 1000);

  if (sv?.status === 'OVERDUE' || (refTs > 0 && ageMs > maxFreshMs)) {
    return {
      status: 'OVERDUE',
      isOverdue: true,
      isAging: false,
      ageSec,
      badgeText: 'OVERDUE · STALE',
      reason:
        sv?.reason ||
        `Signal is stale (${Math.max(1, Math.round(ageSec / 60))}m old > ${Math.round(maxFreshMs / 60000)}m window). Refresh required before execution.`,
    };
  }

  if (sv?.status === 'AGING' || (refTs > 0 && ageMs > maxAgingMs)) {
    return {
      status: 'AGING',
      isOverdue: false,
      isAging: true,
      ageSec,
      badgeText: `AGING (${ageSec}s)`,
      reason: sv?.reason || null,
    };
  }

  return {
    status: 'FRESH',
    isOverdue: false,
    isAging: false,
    ageSec,
    badgeText: refTs > 0 ? `FRESH (${ageSec}s)` : 'FRESH',
    reason: null,
  };
}

export interface UnifiedRiskCapLabels {
  effectiveRiskPct: number;
  configuredRiskPct: number;
  activePctText: string;
  shortBadge: string;
  titlePrefix: string;
  isRecoveryRiskLocked: boolean;
  isCappedBelowConfigured: boolean;
}

/**
 * Formats identical Risk % labels across Gate 03, Smart Size, and AI Command Centre.
 * Derived solely from the live Risk Settings value and resolveEffectiveDailyRiskCap output.
 */
export function formatUnifiedRiskCapLabels(
  dailyRiskCap: {
    effectiveMaxRiskPct: number;
    isRecoveryRiskLocked: boolean;
  },
  configuredMaxRiskPct?: number
): UnifiedRiskCapLabels {
  const effectiveRiskPct = Number.isFinite(dailyRiskCap.effectiveMaxRiskPct)
    ? +dailyRiskCap.effectiveMaxRiskPct.toFixed(2)
    : 0.5;
  const configuredRiskPct =
    typeof configuredMaxRiskPct === 'number' && Number.isFinite(configuredMaxRiskPct) && configuredMaxRiskPct > 0
      ? +configuredMaxRiskPct.toFixed(2)
      : effectiveRiskPct;

  const activePctText = `${effectiveRiskPct.toFixed(1)}%`;
  const isRecoveryRiskLocked = Boolean(dailyRiskCap.isRecoveryRiskLocked);
  const isCappedBelowConfigured = !isRecoveryRiskLocked && configuredRiskPct - effectiveRiskPct > 0.05;

  const shortBadge = isRecoveryRiskLocked
    ? `${activePctText} REC`
    : isCappedBelowConfigured
    ? `${activePctText} Cap (cfg ${configuredRiskPct.toFixed(1)}%)`
    : `${activePctText} Cap`;

  const titlePrefix = isRecoveryRiskLocked
    ? `${activePctText} Recovery Risk Cap`
    : isCappedBelowConfigured
    ? `${activePctText} Risk Cap (cfg ${configuredRiskPct.toFixed(1)}%)`
    : `${activePctText} Risk Cap`;

  return {
    effectiveRiskPct,
    configuredRiskPct,
    activePctText,
    shortBadge,
    titlePrefix,
    isRecoveryRiskLocked,
    isCappedBelowConfigured,
  };
}

import {
  CAMARILLA_SNAPBACK_PARAMS,
  MICRO_15_RISK_RULES,
  computeRolling5mCprWidthPct,
  evaluateStrictMicro15EmaCross,
  evaluateStrategyTargetRule,
  evaluateSwing50MtfBreakout,
  normalizeStrategyContextId,
  type StrategyContextId,
} from './strategyContext';
import { detectFairValueGaps, evaluateSmcFvgSweep, type Candle } from './fvgDetector';
import { detectCandleRangeTheorySweeps } from './crtDetector';
import { DEAD_CHOP_ADX_VETO_THRESHOLD, getPairSpec, toDeltaExchangeSymbol } from './pairSpecs';
import { evaluatePaSniper12Gates } from './paSniperGate';
import type { PaSniperEvaluation, PaSniperInput } from './paSniperEngine';

export interface UnifiedGatesInput {
  symbol?: string;
  strategyMode?: StrategyContextId | string | null;
  candles5m: ReadonlyArray<any> | null | undefined;
  candles15m?: ReadonlyArray<any> | null | undefined;
  candles1h?: ReadonlyArray<any> | null | undefined;
  candles4h?: ReadonlyArray<any> | null | undefined;
  cpr5mWidthPct?: number | null;
  cprThresholdPct?: number | null;
  adx14?: number | null;
  rsi14?: number | null;
  atr5m?: number | null;
  markPrice?: number | null;
  spreadPct?: number | null;
  liquidityOk?: boolean;
  nowMs?: number;
  excludeFormingBar?: boolean;
  skipStalenessCheck?: boolean;
  previousSignal?: PaSniperInput['previousSignal'];
  paConfig?: PaSniperInput['config'];
  precomputedPaEval?: PaSniperEvaluation | null;
  autoPilotEnabled?: boolean;
  killSwitchActive?: boolean;
  modeRestricted?: boolean;
  modeRestrictionReason?: string;
  hasConflictingPosition?: boolean;
  conflictReason?: string;
  smartTargetValid?: boolean;
  smartTargetReason?: string;
  signalCreatedAtMs?: number | null;
  signalExpiresAtMs?: number | null;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice?: number | null;
  walletBalance: number;
  contracts: number;
  lotSize?: number;
  leverage?: number;
  dailyRiskCap: {
    effectiveMaxRiskPct: number;
    isRecoveryRiskLocked: boolean;
    isDailyLossBreakerTripped: boolean;
    dailyLossPct: number;
    breakerReason?: string;
    statusLabel?: string;
  };
  configuredMaxRiskPct?: number;
  isAuthReady?: boolean;
  isFeedHealthy?: boolean;
  marketDataHealth?: 'HEALTHY' | 'DEGRADED' | 'STALE' | 'DISCONNECTED' | 'RECOVERING';
  marketDataRestrictionReason?: string | null;
  camarilla?: {
    l3?: number;
    l4?: number;
    h3?: number;
    h4?: number;
    pdl?: number;
    pdh?: number;
    pivot?: number;
    isWideCpr?: boolean;
    cprWidthPct?: number;
  } | null;
  camSnapbackEval?: any;
  htfBelow1hEma50?: boolean | null;
  hasBearish1hCrt?: boolean | null;
  crt1hBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null;
  cooldown?: {
    pairCooldownUntilMs?: number;
    postSlHitAtMs?: number;
    postSlCooldownRemainingSec?: number;
    postTpCooldownRemainingSec?: number;
    daily3SlHalted?: boolean;
    sl24hCount?: number;
    nowMs?: number;
  };
  directionalBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  serverGateEvaluation?: any;
  activeSymbolGap?: number;
  deadChopAdxThreshold?: number | null;
  marketRegime?: string | null;
}

export interface UnifiedGateItem {
  index: string;
  id: string;
  label: string;
  readout: string;
  detail: string;
  passed: boolean;
  status: 'PASSED' | 'WAITING' | 'BLOCKED';
  pullbackTargetText?: string;
}

export type UnifiedStrategyBadge = '$15 MICRO' | '$25 PA SNIPER' | '$25 SNAP' | '$50 SWING' | 'SMC FVG';

export interface UnifiedGatesResult {
  strategyId: StrategyContextId;
  strategyBadge: UnifiedStrategyBadge;
  gates: UnifiedGateItem[];
  passedCount: number;
  totalCount: number;
  allPassed: boolean;
  allGatesPassed: boolean;
  overallStatus: 'PASSED' | 'WAITING' | 'BLOCKED';
  blockReason: string | null;
  blockCode: string | null;
  statusBannerLabel: string;
  strictMicroEval: any;
  paSniperEval?: PaSniperEvaluation | null;
  sharedMetrics: {
    cpr5mWidthPct: number;
    adx14: number;
    rsi14: number;
    atr5m: number;
    coinQty: number;
    effectiveContracts: number;
    marginRequiredUsd: number;
    marginUsagePct: number;
    slPct: number;
    riskCapLabels: UnifiedRiskCapLabels;
    fvgCeMidpoint: number | null;
    crtBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    isRangeThetaAdxPause: boolean;
    deadChopAdxThreshold: number;
  };
}

export type PositionAssetType = 'perpetual' | 'option';

export function resolvePositionAssetType(pos: any): PositionAssetType {
  if (!pos || typeof pos !== 'object') return 'perpetual';
  const explicitType = String(pos?.type ?? pos?.assetType ?? '').trim().toLowerCase();
  if (explicitType === 'option' || explicitType === 'options') return 'option';
  if (pos?.isOption === true) return 'option';
  const ctype = String(pos?.contract_type ?? pos?.product?.contract_type ?? '').trim().toLowerCase();
  if (ctype === 'call_options' || ctype === 'put_options' || ctype.includes('option')) {
    return 'option';
  }
  const rawSym = String(pos?.product_symbol || pos?.rawSymbol || pos?.symbol || '').trim().toUpperCase();
  if (/^(C|P)-[A-Z0-9]+-\d+/i.test(rawSym) || rawSym.startsWith('C-') || rawSym.startsWith('P-')) {
    return 'option';
  }
  if (explicitType === 'perpetual' || explicitType === 'perp' || explicitType === 'futures') {
    return 'perpetual';
  }
  return 'perpetual';
}

export function extractOptionUnderlyingKey(symbolOrUnderlying: string | null | undefined): string {
  const raw = String(symbolOrUnderlying || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw.startsWith('C-') || raw.startsWith('P-')) {
    const parts = raw.split('-');
    if (parts[1]) return parts[1].replace(/(USDT|USD)$/i, '') || parts[1];
  }
  const stripped = raw.split(/[-/_]/)[0] || raw;
  return stripped.replace(/(USDT|USD)$/i, '') || stripped;
}

export function matchesPositionTradingMode(
  pos: any,
  mode?: 'PAPER' | 'LIVE' | string | null,
  assumeModeIfMissing: 'PAPER' | 'LIVE' = 'PAPER'
): boolean {
  if (!mode) return true;
  const targetMode = String(mode).trim().toUpperCase() === 'LIVE' ? 'LIVE' : 'PAPER';
  const rawPosMode = pos?.mode ?? pos?.tradingMode;
  const resolvedPosMode = rawPosMode
    ? String(rawPosMode).trim().toUpperCase() === 'LIVE'
      ? 'LIVE'
      : 'PAPER'
    : assumeModeIfMissing;
  return resolvedPosMode === targetMode;
}

export function formatPerSymbolLockConflictMessage(params: {
  symbol: string;
  assetType: PositionAssetType;
  mode: 'PAPER' | 'LIVE' | string;
}): string {
  const sym = String(params.symbol || 'BTCUSD').trim().toUpperCase();
  const modeLabel = String(params.mode || 'PAPER').trim().toUpperCase() === 'LIVE' ? 'LIVE' : 'PAPER';
  const assetLabel = params.assetType === 'option' ? 'option' : 'perpetual';
  return `Per-symbol lock: active ${sym} ${assetLabel} already open in ${modeLabel} mode`;
}

function hasPositivePositionSize(p: any): boolean {
  if (!p) return false;
  const rawSize = p?.size ?? p?.contracts ?? p?.remainingSize ?? p?.orderedQty ?? p?.filledQty;
  if (rawSize !== undefined && rawSize !== null) {
    return Math.abs(Number(rawSize)) > 0;
  }
  // Fallback for active lock records without numeric size fields
  const st = String(p?.status || '').trim().toUpperCase();
  return st === 'ACTIVE' || st === 'OPEN' || st === 'LOCKED' || Array.isArray(p?.legs);
}

/**
 * Per-symbol Perpetual position check in the active mode.
 * Never matched by open Option positions, unrelated perpetual symbols, or the opposite mode.
 */
export function hasOpenPositionForSymbol(
  openPositions: ReadonlyArray<any> | null | undefined,
  symbol: string | null | undefined,
  mode?: 'PAPER' | 'LIVE' | string | null,
  assumeModeIfMissing: 'PAPER' | 'LIVE' = 'PAPER'
): boolean {
  if (!Array.isArray(openPositions) || openPositions.length === 0) return false;
  const targetKey = toDeltaExchangeSymbol(symbol || '');
  if (!targetKey) return false;
  return openPositions.some((p: any) => {
    if (!p) return false;
    if (resolvePositionAssetType(p) !== 'perpetual') return false;
    if (!matchesPositionTradingMode(p, mode, assumeModeIfMissing)) return false;
    const rawSym = String(p?.product_symbol || p?.rawSymbol || p?.symbol || '').trim().toUpperCase();
    if (!rawSym) return false;
    if (!hasPositivePositionSize(p)) return false;
    return toDeltaExchangeSymbol(rawSym) === targetKey;
  });
}

export const hasOpenPerpetualForSymbol = hasOpenPositionForSymbol;

/**
 * Per-contract / per-underlying Option position check in the active mode.
 * Never matched by open Perpetual positions, unrelated option contracts/underlyings, or the opposite mode.
 */
export function hasOpenOptionForSymbol(
  openPositions: ReadonlyArray<any> | null | undefined,
  targetOptionSymbolOrUnderlying: string | null | undefined,
  mode?: 'PAPER' | 'LIVE' | string | null,
  assumeModeIfMissing: 'PAPER' | 'LIVE' = 'PAPER',
  targetLegSymbols?: ReadonlyArray<string> | null
): boolean {
  if (!Array.isArray(openPositions) || openPositions.length === 0) return false;
  const targetUpper = String(targetOptionSymbolOrUnderlying || '').trim().toUpperCase();
  const normalizedTargetLegs = Array.isArray(targetLegSymbols)
    ? targetLegSymbols.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)
    : [];
  const isTargetContract =
    /^(C|P)-[A-Z0-9]+-\d+/i.test(targetUpper) ||
    targetUpper.startsWith('C-') ||
    targetUpper.startsWith('P-');
  const targetUnderlying = extractOptionUnderlyingKey(targetUpper || normalizedTargetLegs[0]);
  if (!targetUpper && !targetUnderlying && normalizedTargetLegs.length === 0) return false;

  return openPositions.some((p: any) => {
    if (!p) return false;
    if (resolvePositionAssetType(p) !== 'option') return false;
    if (!matchesPositionTradingMode(p, mode, assumeModeIfMissing)) return false;
    if (!hasPositivePositionSize(p)) return false;

    const rawSym = String(p?.product_symbol || p?.rawSymbol || p?.symbol || '').trim().toUpperCase();
    const legSyms: string[] = Array.isArray(p?.legs)
      ? p.legs
          .map((l: any) => String(l?.symbol || l?.product_symbol || '').trim().toUpperCase())
          .filter(Boolean)
      : [];
    const posContractSyms = new Set<string>(
      [rawSym, ...legSyms].filter(
        (s) => /^(C|P)-[A-Z0-9]+-\d+/i.test(s) || s.startsWith('C-') || s.startsWith('P-')
      )
    );
    const posUnderlying = extractOptionUnderlyingKey(
      p?.underlying || rawSym || legSyms[0] || ''
    );

    if (normalizedTargetLegs.length > 0) {
      if (normalizedTargetLegs.some((ts) => posContractSyms.has(ts))) return true;
      // If both target and open position represent concrete option contracts and target is a single contract leg,
      // another distinct option contract on the same underlying must remain independent.
      if (normalizedTargetLegs.length === 1 && posContractSyms.size > 0) return false;
      if (targetUnderlying && posUnderlying && posUnderlying === targetUnderlying) return true;
      return false;
    }

    if (isTargetContract) {
      if (posContractSyms.has(targetUpper)) return true;
      // Underlying-level lock record with no explicit leg contract symbols
      if (posContractSyms.size === 0 && targetUnderlying && posUnderlying === targetUnderlying) {
        return true;
      }
      return false;
    }

    return Boolean(targetUnderlying && posUnderlying && posUnderlying === targetUnderlying);
  });
}

/**
 * Single source of truth for whether RANGE_THETA (ADX < threshold, default 15)
 * pauses directional perpetual entries. Kept identical between UI gates and server/client dispatchers.
 */
export function isPerpPausedByRangeTheta(params: {
  strategyMode?: StrategyContextId | string | null;
  adx14?: number | null;
  deadChopAdxThreshold?: number | null;
  marketRegime?: string | null;
  serverDeadChopAdxVeto?: boolean | null;
}): boolean {
  const strategyId = normalizeStrategyContextId(params.strategyMode);
  if (
    strategyId === 'PA_SNIPER_25' ||
    strategyId === 'CAMARILLA_SNAPBACK_25' ||
    strategyId === 'SMC_FVG_SWEEP'
  ) {
    return false;
  }
  const threshold =
    typeof params.deadChopAdxThreshold === 'number' &&
    Number.isFinite(params.deadChopAdxThreshold) &&
    params.deadChopAdxThreshold > 0
      ? params.deadChopAdxThreshold
      : DEAD_CHOP_ADX_VETO_THRESHOLD;
  const adx = Number(params.adx14 ?? 0);
  if (Number.isFinite(adx) && adx > 0) {
    return adx < threshold;
  }
  if (params.serverDeadChopAdxVeto) {
    return true;
  }
  const regimeStr = String(params.marketRegime || '').toUpperCase();
  return regimeStr === 'RANGE_THETA';
}

function normalizeCandlesSecAsc(raw: ReadonlyArray<any> | null | undefined): Candle[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const byTime = new Map<number, Candle>();
  for (const c of raw) {
    if (!c) continue;
    const rawT = Number(c?.time ?? c?.timestamp ?? c?.t ?? 0);
    const time = rawT > 1e12 ? Math.floor(rawT / 1000) : Math.floor(rawT);
    const open = Number(c?.open ?? c?.o ?? 0);
    const high = Number(c?.high ?? c?.h ?? 0);
    const low = Number(c?.low ?? c?.l ?? 0);
    const close = Number(c?.close ?? c?.c ?? 0);
    const volume = Number(c?.volume ?? c?.v ?? 0);
    if (!Number.isFinite(time) || time <= 0 || !Number.isFinite(close) || close <= 0 || high <= 0 || low <= 0) {
      continue;
    }
    byTime.set(time, { time, open: open > 0 ? open : close, high, low, close, volume });
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

function computeRsi14FromCloses(closes: number[]): number {
  const period = 14;
  if (!Array.isArray(closes) || closes.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (diff >= 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
  }
  if (avgLoss === 0) return 100;
  const rsi = 100 - 100 / (1 + avgGain / avgLoss);
  return Number.isFinite(rsi) ? +rsi.toFixed(1) : 50;
}

function computeAtr14FromBars(bars: ReadonlyArray<Candle>): number {
  if (!Array.isArray(bars) || bars.length === 0) return 0;
  let atr = Math.max(0, bars[0].high - bars[0].low);
  for (let i = 1; i < bars.length; i++) {
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - bars[i - 1].close),
      Math.abs(bars[i].low - bars[i - 1].close)
    );
    atr = (atr * 13 + tr) / 14;
  }
  return atr;
}

function computeAdx14FromBars(bars: ReadonlyArray<Candle>): number {
  const period = 14;
  if (!Array.isArray(bars) || bars.length < period * 2 + 1) return 0;
  const trs: number[] = [];
  const plusDms: number[] = [];
  const minusDms: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i];
    const prev = bars[i - 1];
    const up = cur.high - prev.high;
    const down = prev.low - cur.low;
    plusDms.push(up > down && up > 0 ? up : 0);
    minusDms.push(down > up && down > 0 ? down : 0);
    trs.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
  }
  let smoothTr = 0;
  let smoothPlus = 0;
  let smoothMinus = 0;
  for (let i = 0; i < period; i++) {
    smoothTr += trs[i];
    smoothPlus += plusDms[i];
    smoothMinus += minusDms[i];
  }
  const dxArr: number[] = [];
  for (let i = period; i < trs.length; i++) {
    smoothTr = smoothTr - smoothTr / period + trs[i];
    smoothPlus = smoothPlus - smoothPlus / period + plusDms[i];
    smoothMinus = smoothMinus - smoothMinus / period + minusDms[i];
    if (smoothTr <= 0) continue;
    const pdi = (smoothPlus / smoothTr) * 100;
    const mdi = (smoothMinus / smoothTr) * 100;
    const denom = pdi + mdi;
    dxArr.push(denom > 0 ? (Math.abs(pdi - mdi) / denom) * 100 : 0);
  }
  if (dxArr.length < period) {
    return dxArr.length > 0 ? +dxArr[dxArr.length - 1].toFixed(1) : 0;
  }
  let adx = dxArr.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < dxArr.length; i++) {
    adx = (adx * (period - 1) + dxArr[i]) / period;
  }
  return Number.isFinite(adx) ? +adx.toFixed(1) : 0;
}

const STRATEGY_BADGE_MAP: Record<StrategyContextId, UnifiedStrategyBadge> = {
  EMA_9_21_MOMENTUM_5M: '$15 MICRO',
  PA_SNIPER_25: '$25 PA SNIPER',
  CAMARILLA_SNAPBACK_25: '$25 SNAP',
  UNIFIED_MTF_PULLBACK: '$50 SWING',
  SMC_FVG_SWEEP: 'SMC FVG',
};

export interface UnifiedMicroGate01DirectionResult {
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  emaAlignedDirection: 'LONG' | 'SHORT' | 'NEUTRAL';
  triggerLabel: string;
  gate01Passed: boolean;
  rsi14: number;
  strictEval: any;
}

/**
 * Resolves the exact Gate 01 direction for $15 MICRO across Trading Desk, Top ACTION strip,
 * Live Setup State, and 24/7 Order Dispatcher using the dual-trigger + 3-bar Cross Window logic.
 */
export function resolveUnifiedMicroGate01Direction(
  candles5m: ReadonlyArray<any> | null | undefined,
  rsiOverride?: number | null
): UnifiedMicroGate01DirectionResult {
  const strictEval = evaluateStrictMicro15EmaCross(candles5m, { useLastClosedBar: true });
  const c5All = normalizeCandlesSecAsc(candles5m);
  const c5Closed = c5All.length >= 24 ? c5All.slice(0, -1) : c5All;
  const closes5m = c5Closed.map((c) => c.close);
  const computedRsi5m = c5Closed.length > 14 ? computeRsi14FromCloses(closes5m) : 0;
  const rsi14 =
    typeof rsiOverride === 'number' && Number.isFinite(rsiOverride) && rsiOverride > 0
      ? +rsiOverride.toFixed(1)
      : computedRsi5m > 0
      ? computedRsi5m
      : Number(strictEval.rsi14 ?? 50);

  if (!strictEval.isValid) {
    return {
      direction: 'NEUTRAL',
      emaAlignedDirection: 'NEUTRAL',
      triggerLabel: 'Waiting 5M Cross',
      gate01Passed: false,
      rsi14,
      strictEval,
    };
  }

  const MICRO_CROSS_WINDOW_BARS = 3;
  const ema9Gt21 = strictEval.closedEma9 > strictEval.closedEma21;
  const ema9Lt21 = strictEval.closedEma9 < strictEval.closedEma21;
  const emaAlignedDirection: 'LONG' | 'SHORT' | 'NEUTRAL' = ema9Gt21
    ? 'LONG'
    : ema9Lt21
    ? 'SHORT'
    : 'NEUTRAL';

  const checkSide = (side: 'LONG' | 'SHORT') => {
    const isLong = side === 'LONG';
    const aligned = isLong ? ema9Gt21 : ema9Lt21;
    const fresh = isLong ? strictEval.hasFreshBullCross : strictEval.hasFreshBearCross;
    const barsSince = isLong ? strictEval.barsSinceBullCross : strictEval.barsSinceBearCross;
    const pullbackCont = isLong ? strictEval.hasPullbackContBull : strictEval.hasPullbackContBear;
    const bos = isLong ? strictEval.hasTrendBosBull : strictEval.hasTrendBosBear;
    const rsiAllowed = isLong
      ? rsi14 <= MICRO_15_RISK_RULES.microLongMaxRsi
      : rsi14 >= MICRO_15_RISK_RULES.microShortMinRsi;

    if (fresh && aligned) {
      return { passed: true, label: 'Cross Confirmed', priority: 4 };
    }
    if (aligned && barsSince >= 1 && barsSince < MICRO_CROSS_WINDOW_BARS && rsiAllowed) {
      return {
        passed: true,
        label: `Crossed (${barsSince} ${barsSince === 1 ? 'bar' : 'bars'} ago)`,
        priority: 3,
      };
    }
    if (bos) {
      return { passed: true, label: 'Trend BOS OK', priority: 2 };
    }
    if (pullbackCont && rsiAllowed) {
      return { passed: true, label: 'Pullback Cont OK', priority: 1 };
    }
    return { passed: false, label: 'Waiting 5M Cross', priority: 0 };
  };

  const longCheck = checkSide('LONG');
  const shortCheck = checkSide('SHORT');

  if (longCheck.passed && (!shortCheck.passed || longCheck.priority >= shortCheck.priority)) {
    return {
      direction: 'LONG',
      emaAlignedDirection,
      triggerLabel: longCheck.label,
      gate01Passed: true,
      rsi14,
      strictEval,
    };
  }
  if (shortCheck.passed) {
    return {
      direction: 'SHORT',
      emaAlignedDirection,
      triggerLabel: shortCheck.label,
      gate01Passed: true,
      rsi14,
      strictEval,
    };
  }

  return {
    direction: 'NEUTRAL',
    emaAlignedDirection,
    triggerLabel: 'Waiting 5M Cross',
    gate01Passed: false,
    rsi14,
    strictEval,
  };
}

/**
 * Single Source of Truth for ALL 4 Strategy Gate Engines across Trading Desk, Sniper Engine, and AI Command.
 */
export function evaluateUnifiedGates(input: UnifiedGatesInput): UnifiedGatesResult;
export function evaluateUnifiedGates(
  strategy: StrategyContextId | string | null | undefined,
  liveSnapshot: UnifiedGatesInput
): UnifiedGatesResult;
export function evaluateUnifiedGates(
  strategyOrInput: StrategyContextId | string | UnifiedGatesInput | null | undefined,
  maybeSnapshot?: UnifiedGatesInput
): UnifiedGatesResult {
  const input: UnifiedGatesInput =
    maybeSnapshot !== undefined
      ? maybeSnapshot
      : (strategyOrInput as UnifiedGatesInput);
  const rawStrategyArg =
    maybeSnapshot !== undefined
      ? (strategyOrInput as string | null | undefined)
      : input.strategyMode || 'EMA_9_21_MOMENTUM_5M';
  const strategyId = normalizeStrategyContextId(rawStrategyArg);
  const strategyBadge = STRATEGY_BADGE_MAP[strategyId];

  // =========================================================================
  // PA_SNIPER_25 — PURE PRICE ACTION 12-GATE PROFILE (ZERO INDICATORS)
  // Completely bypasses ADX, RSI, EMA 9/21, ATR, and Camarilla pivots.
  // =========================================================================
  if (strategyId === 'PA_SNIPER_25') {
    const paRiskLabels = formatUnifiedRiskCapLabels(input.dailyRiskCap, input.configuredMaxRiskPct);
    const paSpec = getPairSpec(input.symbol || 'BTCUSD');
    const paLast5m = Array.isArray(input.candles5m) && input.candles5m.length > 0
      ? input.candles5m[input.candles5m.length - 1]
      : null;
    const paEntry = Number(input.entryPrice || input.markPrice || paLast5m?.close || 0);
    const paSl = Number(input.stopLossPrice || 0);
    const paSlPct = paEntry > 0 && paSl > 0 ? +((Math.abs(paEntry - paSl) / paEntry) * 100).toFixed(2) : 0.35;
    const paRawLot = Number(input.lotSize ?? 0);
    const paRawContracts = Number(input.contracts ?? 0);
    const paCoinQty =
      Number.isFinite(paRawLot) && paRawLot > 0
        ? paRawLot
        : Number.isFinite(paRawContracts) && paRawContracts > 0
        ? +(paRawContracts * paSpec.contractSize).toFixed(6)
        : 0;
    const paEffContracts =
      paCoinQty > 0 && paSpec.contractSize > 0
        ? Math.max(1, Math.round(paCoinQty / paSpec.contractSize))
        : Math.max(0, Math.round(paRawContracts));
    const paLev = Math.max(1, Number(input.leverage || 10));
    const paWallet = Math.max(0, Number(input.walletBalance || 0));
    const paNotional = paEntry > 0 && paCoinQty > 0 ? paCoinQty * paEntry : 0;
    const paMarginReq = paNotional > 0 ? +(paNotional / paLev).toFixed(2) : 0;
    const paMarginUsagePct = paWallet > 0 ? +((paMarginReq / paWallet) * 100).toFixed(1) : 100;
    const paMarginCapValid = paCoinQty > 0 && paWallet > 0 && paMarginReq / paWallet <= 0.35;

    const cdNowMs = Number(input.cooldown?.nowMs ?? input.nowMs ?? Date.now());
    const cdPairActive = Boolean(
      input.cooldown?.pairCooldownUntilMs && input.cooldown.pairCooldownUntilMs > cdNowMs
    );
    const cdPostSlActive =
      typeof input.cooldown?.postSlCooldownRemainingSec === 'number' &&
      input.cooldown.postSlCooldownRemainingSec > 0;
    const cdPostTpActive =
      typeof input.cooldown?.postTpCooldownRemainingSec === 'number' &&
      input.cooldown.postTpCooldownRemainingSec > 0;
    const cooldownActive = cdPairActive || cdPostSlActive || cdPostTpActive;

    const paRes = evaluatePaSniper12Gates({
      symbol: input.symbol || 'BTCUSD',
      candles4h: input.candles4h,
      candles1h: input.candles1h,
      candles15m: input.candles15m,
      candles5m: input.candles5m,
      markPrice: input.markPrice,
      spreadPct: input.spreadPct,
      liquidityOk: input.liquidityOk,
      nowMs: input.nowMs,
      excludeFormingBar: input.excludeFormingBar,
      skipStalenessCheck: input.skipStalenessCheck,
      previousSignal: input.previousSignal,
      paConfig: input.paConfig,
      precomputedEval: input.precomputedPaEval,
      coinQty: paCoinQty,
      effectiveContracts: paEffContracts,
      walletBalance: paWallet,
      marginRequiredUsd: paMarginReq,
      marginUsagePct: paMarginUsagePct,
      marginCapValid: paMarginCapValid,
      isDailyLossBreakerClear: !input.dailyRiskCap.isDailyLossBreakerTripped,
      dailyLossBreakerReason: input.dailyRiskCap.breakerReason,
      dailyLossPct: input.dailyRiskCap.dailyLossPct,
      daily3SlHalted: Boolean(input.cooldown?.daily3SlHalted),
      cooldownActive,
      cooldownReason: cooldownActive ? 'Post-SL/TP cooldown active' : undefined,
      smartTargetValid: input.smartTargetValid,
      smartTargetReason: input.smartTargetReason,
      isAuthReady: input.isAuthReady !== false,
      isFeedHealthy: input.isFeedHealthy !== false,
      autoPilotEnabled: input.autoPilotEnabled,
      killSwitchActive: input.killSwitchActive,
      modeRestricted: input.modeRestricted,
      modeRestrictionReason: input.modeRestrictionReason,
      hasConflictingPosition: input.hasConflictingPosition,
      conflictReason: input.conflictReason,
      signalCreatedAtMs: input.signalCreatedAtMs,
      signalExpiresAtMs: input.signalExpiresAtMs,
    });

    const fvgCeMid = paRes.evaluation.activeFvg ? paRes.evaluation.activeFvg.midpoint : null;

    return {
      strategyId,
      strategyBadge,
      gates: paRes.gates,
      passedCount: paRes.passedCount,
      totalCount: paRes.totalCount,
      allPassed: paRes.allPassed,
      allGatesPassed: paRes.allPassed,
      overallStatus: paRes.overallStatus,
      blockReason: paRes.blockReason,
      blockCode: paRes.blockCode,
      statusBannerLabel: paRes.statusBannerLabel,
      strictMicroEval: null,
      paSniperEval: paRes.evaluation,
      sharedMetrics: {
        cpr5mWidthPct: 0,
        adx14: 0,
        rsi14: 0,
        atr5m: 0,
        coinQty: paCoinQty,
        effectiveContracts: paEffContracts,
        marginRequiredUsd: paMarginReq,
        marginUsagePct: paMarginUsagePct,
        slPct: paRes.evaluation.entry5m.stopDistancePct || paSlPct,
        riskCapLabels: paRiskLabels,
        fvgCeMidpoint: fvgCeMid,
        crtBias: 'NEUTRAL',
        isRangeThetaAdxPause: false,
        deadChopAdxThreshold: 0,
      },
    };
  }

  const c5All = normalizeCandlesSecAsc(input.candles5m);
  const c15All = normalizeCandlesSecAsc(input.candles15m);
  const c1hAll = normalizeCandlesSecAsc(input.candles1h);

  const c5Closed = c5All.length >= 24 ? c5All.slice(0, -1) : c5All;
  const c15Closed = c15All.length >= 26 ? c15All.slice(0, -1) : c15All;
  const c1hClosed = c1hAll.length >= 23 ? c1hAll.slice(0, -1) : c1hAll;

  const strictEval = evaluateStrictMicro15EmaCross(input.candles5m, {
    useLastClosedBar: true,
    cpr5mWidthPct: input.cpr5mWidthPct,
  });

  // Live closed-5m indicators shared across all strategies
  const closes5m = c5Closed.map((c) => c.close);
  const ema9_5mArr = calcEmaSeries(closes5m, 9);
  const ema21_5mArr = calcEmaSeries(closes5m, 21);
  const lastClosed5m = c5Closed.length > 0 ? c5Closed[c5Closed.length - 1] : null;
  const prevClosed5m = c5Closed.length > 1 ? c5Closed[c5Closed.length - 2] : lastClosed5m;
  const ema9_5m =
    ema9_5mArr.length > 0
      ? ema9_5mArr[ema9_5mArr.length - 1]
      : Number(strictEval.closedEma9 || input.entryPrice || input.markPrice || 0);
  const ema21_5m =
    ema21_5mArr.length > 0
      ? ema21_5mArr[ema21_5mArr.length - 1]
      : Number(strictEval.closedEma21 || input.entryPrice || input.markPrice || 0);

  const computedAtr5m = computeAtr14FromBars(c5Closed);
  const atr5m =
    computedAtr5m > 0
      ? computedAtr5m
      : Number(strictEval.atr5m || input.atr5m || (Number(input.entryPrice || input.markPrice || 0) * 0.0035));
  const computedRsi5m = c5Closed.length > 14 ? computeRsi14FromCloses(closes5m) : 0;
  const rsi14 =
    typeof input.rsi14 === 'number' && Number.isFinite(input.rsi14) && input.rsi14 > 0
      ? +input.rsi14.toFixed(1)
      : computedRsi5m > 0
      ? computedRsi5m
      : Number(strictEval.rsi14 ?? 50);

  const rolling5mCpr = c5Closed.length >= 10 ? computeRolling5mCprWidthPct(c5Closed) : 0;
  const cpr5mWidthPct =
    typeof input.cpr5mWidthPct === 'number' && Number.isFinite(input.cpr5mWidthPct) && input.cpr5mWidthPct > 0
      ? +input.cpr5mWidthPct.toFixed(4)
      : rolling5mCpr > 0
      ? rolling5mCpr
      : Number(strictEval.cpr5mWidthPct ?? 0);

  const adx15mFromBars = computeAdx14FromBars(c15Closed);
  const adx5mFromBars = computeAdx14FromBars(c5Closed);
  const adx14 =
    adx15mFromBars > 0
      ? adx15mFromBars
      : typeof input.adx14 === 'number' && Number.isFinite(input.adx14) && input.adx14 > 0
      ? +input.adx14.toFixed(1)
      : adx5mFromBars > 0
      ? adx5mFromBars
      : Number(strictEval.adx5m ?? 0);

  // Shared 1H EMA50 & 1H CRT Evaluation
  let htfBelow1hEma50 = Boolean(input.htfBelow1hEma50);
  let close1h = 0;
  let ema50_1h = 0;
  let ema9_1h = 0;
  let ema21_1h = 0;
  if (c1hClosed.length >= 20) {
    const closes1h = c1hClosed.map((c) => c.close);
    const ema9Arr1h = calcEmaSeries(closes1h, 9);
    const ema21Arr1h = calcEmaSeries(closes1h, 21);
    const ema50Arr1h = calcEmaSeries(closes1h, Math.min(50, closes1h.length));
    close1h = closes1h[closes1h.length - 1];
    ema9_1h = ema9Arr1h[ema9Arr1h.length - 1];
    ema21_1h = ema21Arr1h[ema21Arr1h.length - 1];
    ema50_1h = ema50Arr1h[ema50Arr1h.length - 1];
    htfBelow1hEma50 = close1h > 0 && ema50_1h > 0 && close1h < ema50_1h;
  }

  const crtRes = c1hClosed.length >= 26 ? detectCandleRangeTheorySweeps(c1hClosed) : null;
  const crtBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = crtRes
    ? crtRes.activeBias
    : input.hasBearish1hCrt
    ? 'BEARISH'
    : (String(input.crt1hBias || 'NEUTRAL').toUpperCase() as 'BULLISH' | 'BEARISH' | 'NEUTRAL');
  const hasBearish1hCrt = crtBias === 'BEARISH';
  const htfBearishLongBlocked = input.side === 'LONG' && (htfBelow1hEma50 || hasBearish1hCrt);

  // Shared 5M FVG Zone
  const fvgs5m = c5Closed.length >= 14 ? detectFairValueGaps(c5Closed) : [];
  const targetFvgType = input.side === 'LONG' ? 'BULLISH' : 'BEARISH';
  const activeMatchingFvg =
    fvgs5m
      .filter((f) => f.type === targetFvgType && f.status !== 'FULLY_MITIGATED')
      .sort((a, b) => b.c3Index - a.c3Index)[0] || null;

  // Shared Risk & Margin Buffer Calculation (standardized coin qty via PAIR_SPECS across all 3 screens)
  const riskCapLabels = formatUnifiedRiskCapLabels(input.dailyRiskCap, input.configuredMaxRiskPct);
  const spec = getPairSpec(input.symbol || 'BTCUSD');
  const refPrice = Number(input.markPrice || input.entryPrice || lastClosed5m?.close || strictEval.closedClose || 0);
  const entry = Number(input.entryPrice || refPrice || 0);
  const sl = Number(input.stopLossPrice || 0);
  const slPct = entry > 0 && sl > 0 ? +((Math.abs(entry - sl) / entry) * 100).toFixed(2) : 0.35;

  const rawLot = Number(input.lotSize ?? 0);
  const rawContracts = Number(input.contracts ?? 0);
  const coinQty =
    Number.isFinite(rawLot) && rawLot > 0
      ? rawLot
      : Number.isFinite(rawContracts) && rawContracts > 0
      ? +(rawContracts * spec.contractSize).toFixed(6)
      : 0;
  const effectiveContracts =
    coinQty > 0 && spec.contractSize > 0
      ? Math.max(1, Math.round(coinQty / spec.contractSize))
      : Math.max(0, Math.round(rawContracts));
  const leverage = Math.max(1, Number(input.leverage || 10));
  const wallet = Math.max(0, Number(input.walletBalance || 0));
  const notionalUsd = entry > 0 && coinQty > 0 ? coinQty * entry : 0;
  const marginRequired = notionalUsd > 0 ? +(notionalUsd / leverage).toFixed(2) : 0;
  const marginUsagePct = wallet > 0 ? +((marginRequired / wallet) * 100).toFixed(1) : 100;
  const marginCapValid = coinQty > 0 && wallet > 0 && marginRequired / wallet <= 0.5;
  const targetRuleEval = evaluateStrategyTargetRule({
    strategyMode: strategyId,
    side: input.side,
    entryPrice: entry,
    stopLossPrice: sl > 0 ? sl : entry * (input.side === 'LONG' ? 1 - 0.0035 : 1 + 0.0035),
    coinQty,
    takeProfitPrice: input.takeProfitPrice,
  });
  const isTargetRulePassed =
    !(typeof input.takeProfitPrice === 'number' && Number.isFinite(input.takeProfitPrice) && input.takeProfitPrice > 0) ||
    targetRuleEval.passed;
  const isDailyLossBreakerClear = !input.dailyRiskCap.isDailyLossBreakerTripped;
  const isAuthReady = input.isAuthReady !== false;
  const isFeedHealthy = input.isFeedHealthy !== false;
  const sharedRiskPassed =
    isDailyLossBreakerClear && isAuthReady && isFeedHealthy && marginCapValid && isTargetRulePassed;
  const sharedRiskStatus: 'PASSED' | 'WAITING' | 'BLOCKED' = sharedRiskPassed
    ? 'PASSED'
    : !isDailyLossBreakerClear || !isAuthReady || !isTargetRulePassed
    ? 'BLOCKED'
    : !isFeedHealthy || coinQty <= 0 || wallet <= 0
    ? 'WAITING'
    : 'BLOCKED';

  const sharedRiskReadout = !isDailyLossBreakerClear
    ? 'RISK / BREAKER HOLD'
    : !isAuthReady
    ? 'API REQUIRED'
    : !isFeedHealthy
    ? input.marketDataHealth
      ? `DATA ${input.marketDataHealth}`
      : `FEED ${input.activeSymbolGap ?? '>15s'}`
    : coinQty <= 0 || wallet <= 0
    ? 'MARGIN / SIZE CHECK'
    : !marginCapValid
    ? `MARGIN ${marginUsagePct.toFixed(1)}% > 50%`
    : !isTargetRulePassed
    ? `R:R ${targetRuleEval.effectiveRMultiple.toFixed(2)}R < ${targetRuleEval.ruleLabel}`
    : strategyId === 'EMA_9_21_MOMENTUM_5M'
    ? `${riskCapLabels.shortBadge} · ${targetRuleEval.ruleLabel}`
    : `${riskCapLabels.shortBadge} · Mgn ${marginUsagePct.toFixed(1)}%`;

  const sharedRiskDetail = !isDailyLossBreakerClear
    ? input.dailyRiskCap.breakerReason || `Hard -${input.dailyRiskCap.dailyLossPct.toFixed(1)}%/-2.5% daily loss circuit breaker triggered.`
    : !isAuthReady
    ? 'Live exchange API authentication required before execution.'
    : !isFeedHealthy
    ? input.marketDataRestrictionReason || 'Live market feed disconnected, stale (> 15s), or elevated packet gap.'
    : coinQty <= 0 || wallet <= 0
    ? 'Positive wallet balance and contract quantity required (<= 50% margin cap).'
    : !marginCapValid
    ? `Margin required $${marginRequired.toFixed(2)} (${marginUsagePct.toFixed(1)}%) exceeds Max 50% Margin Cap ($${(wallet * 0.5).toFixed(2)}).`
    : !isTargetRulePassed
    ? targetRuleEval.reason
    : `${effectiveContracts} cts (${coinQty} ${spec.baseAsset}) · ${riskCapLabels.titlePrefix} · SL ${slPct.toFixed(2)}% · ${targetRuleEval.reason} · Margin $${marginRequired.toFixed(2)} (${marginUsagePct.toFixed(1)}% <= 50% cap).`;

  const makeSharedRiskGate = (index: string, id: string, label: string): UnifiedGateItem => ({
    index,
    id,
    label,
    readout: sharedRiskReadout,
    detail: sharedRiskDetail,
    passed: sharedRiskPassed,
    status: sharedRiskStatus,
  });

  const resolvedDeadChopThreshold =
    typeof input.deadChopAdxThreshold === 'number' &&
    Number.isFinite(input.deadChopAdxThreshold) &&
    input.deadChopAdxThreshold > 0
      ? input.deadChopAdxThreshold
      : typeof input.serverGateEvaluation?.deadChopAdxThreshold === 'number' &&
        Number.isFinite(input.serverGateEvaluation.deadChopAdxThreshold) &&
        input.serverGateEvaluation.deadChopAdxThreshold > 0
      ? Number(input.serverGateEvaluation.deadChopAdxThreshold)
      : DEAD_CHOP_ADX_VETO_THRESHOLD;

  const isRangeThetaAdxPause = isPerpPausedByRangeTheta({
    strategyMode: strategyId,
    adx14,
    deadChopAdxThreshold: resolvedDeadChopThreshold,
    marketRegime: input.marketRegime,
    serverDeadChopAdxVeto: Boolean(input.serverGateEvaluation?.deadChopAdxVeto),
  });

  let gates: UnifiedGateItem[];

  if (strategyId === 'EMA_9_21_MOMENTUM_5M') {
    const MICRO_CROSS_WINDOW_BARS = 3;
    const isLongSide = input.side === 'LONG';
    const isEmaAligned =
      strictEval.isValid &&
      (isLongSide
        ? strictEval.closedEma9 > strictEval.closedEma21
        : strictEval.closedEma9 < strictEval.closedEma21);
    const hasFreshSideCross =
      strictEval.isValid &&
      (isLongSide ? strictEval.hasFreshBullCross : strictEval.hasFreshBearCross);
    const sideBarsSinceCross = strictEval.isValid
      ? isLongSide
        ? strictEval.barsSinceBullCross
        : strictEval.barsSinceBearCross
      : 99;
    const hasSideTrendBos =
      strictEval.isValid &&
      (isLongSide ? strictEval.hasTrendBosBull : strictEval.hasTrendBosBear);
    const hasSidePullbackCont =
      strictEval.isValid &&
      (isLongSide ? strictEval.hasPullbackContBull : strictEval.hasPullbackContBear);
    const isRsiWithinAntiChaseCap = isLongSide
      ? rsi14 <= MICRO_15_RISK_RULES.microLongMaxRsi
      : rsi14 >= MICRO_15_RISK_RULES.microShortMinRsi;
    const inRecentCrossWindow =
      isEmaAligned && sideBarsSinceCross >= 1 && sideBarsSinceCross < MICRO_CROSS_WINDOW_BARS;
    const hasCrossWindowAlignment = inRecentCrossWindow && isRsiWithinAntiChaseCap;
    const hasPullbackContinuation = hasSidePullbackCont && isRsiWithinAntiChaseCap;

    let gate01Label = 'Waiting 5M Cross';
    let gate01Passed = false;
    let gate01Detail =
      `Awaiting closed 5M EMA 9/21 crossover, aligned pullback continuation near EMA 9/21 (RSI ${
        isLongSide ? '<= 78' : '>= 22'
      }), or Trend BOS.`;

    if (strictEval.isValid) {
      if (hasFreshSideCross && isEmaAligned) {
        gate01Passed = true;
        gate01Label = 'Cross Confirmed';
        gate01Detail = `Fresh Cross on latest closed 5M candle (EMA9 ${
          isLongSide ? '>' : '<'
        } EMA21 · Cross Window: 0/${MICRO_CROSS_WINDOW_BARS} bars · RSI ${rsi14} · Vol ${
          strictEval.volumeRatio20 ?? 0
        }x) + Opposite 5M Cross Exit.`;
      } else if (hasCrossWindowAlignment) {
        gate01Passed = true;
        gate01Label = `Crossed (${sideBarsSinceCross} ${
          sideBarsSinceCross === 1 ? 'bar' : 'bars'
        } ago)`;
        gate01Detail = `EMA9 ${
          isLongSide ? '>' : '<'
        } EMA21 aligned (${sideBarsSinceCross} ${
          sideBarsSinceCross === 1 ? 'bar' : 'bars'
        } ago inside Cross Window: ${MICRO_CROSS_WINDOW_BARS} bars) with RSI(14) ${rsi14} (${
          isLongSide ? '<= 78' : '>= 22'
        } anti-chase cap) + Opposite 5M Cross Exit.`;
      } else if (hasSideTrendBos) {
        gate01Passed = true;
        gate01Label = 'Trend BOS OK';
        gate01Detail = `${strictEval.summaryReason} · Trigger: Trend BOS OK (EMA9 ${
          isLongSide ? '>' : '<'
        } EMA21 · RSI ${rsi14} · Vol ${
          strictEval.volumeRatio20 ?? 0
        }x) + Opposite 5M Cross Exit.`;
      } else if (hasPullbackContinuation) {
        gate01Passed = true;
        gate01Label = 'Pullback Cont OK';
        gate01Detail = `Aligned trend (EMA9 ${
          isLongSide ? '>' : '<'
        } EMA21) pulled near EMA 9/21 and closed back in trend direction (RSI ${rsi14} ${
          isLongSide ? '<= 78' : '>= 22'
        }) + Opposite 5M Cross Exit.`;
      } else if ((inRecentCrossWindow || hasSidePullbackCont) && !isRsiWithinAntiChaseCap) {
        gate01Passed = false;
        gate01Label = `RSI ${rsi14.toFixed(0)} Anti-Chase Cap`;
        gate01Detail = `EMA9 ${
          isLongSide ? '>' : '<'
        } EMA21 ${
          inRecentCrossWindow ? `crossed ${sideBarsSinceCross} bar(s) ago` : 'pullback continuation'
        }, but RSI(14) ${rsi14} exceeded anti-chase cap (${isLongSide ? '<= 78' : '>= 22'}).`;
      } else if (isEmaAligned) {
        gate01Passed = false;
        gate01Label = 'Waiting 5M Cross';
        const ageText =
          sideBarsSinceCross < 99 ? `${sideBarsSinceCross} bars ago` : 'older than window';
        gate01Detail = `EMA9 ${
          isLongSide ? '>' : '<'
        } EMA21 aligned (${ageText}) — awaiting fresh cross, pullback near EMA 9/21 closing in trend direction (RSI ${
          isLongSide ? '<= 78' : '>= 22'
        }), or Trend BOS.`;
      } else {
        gate01Passed = false;
        gate01Label = 'Waiting 5M Cross';
        gate01Detail = `Awaiting ${input.side} EMA9 ${
          isLongSide ? '>' : '<'
        } EMA21 cross, pullback continuation near EMA 9/21 (RSI ${
          isLongSide ? '<= 78' : '>= 22'
        }), or Trend BOS (live EMA9 $${strictEval.closedEma9.toFixed(
          2
        )} vs EMA21 $${strictEval.closedEma21.toFixed(2)}).`;
      }
    }

    const gate01Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate01Passed ? 'PASSED' : 'WAITING';

    const maxMicroCpr =
      typeof input.cprThresholdPct === 'number' && Number.isFinite(input.cprThresholdPct) && input.cprThresholdPct > 0
        ? +Math.max(0.05, Math.min(1.5, input.cprThresholdPct)).toFixed(2)
        : MICRO_15_RISK_RULES.max5mCprWidthPct; // default 0.40%
    const cprNarrowOk = cpr5mWidthPct > 0 && cpr5mWidthPct < maxMicroCpr;
    const gate02Passed = !isRangeThetaAdxPause && cprNarrowOk;
    const adxTag = adx14 > 0 ? `ADX ${adx14.toFixed(1)}` : 'ADX';
    const gate02Readout = isRangeThetaAdxPause
      ? `RANGE_THETA (${adxTag} < ${resolvedDeadChopThreshold.toFixed(0)})`
      : cprNarrowOk
      ? `CPR ${cpr5mWidthPct.toFixed(2)}% (<${maxMicroCpr.toFixed(2)}% OK)`
      : cpr5mWidthPct > 0
      ? `CPR ${cpr5mWidthPct.toFixed(2)}% (>=${maxMicroCpr.toFixed(2)}%)`
      : 'Waiting 5M CPR';
    const gate02Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate02Passed
      ? 'PASSED'
      : isRangeThetaAdxPause || cpr5mWidthPct > 0
      ? 'BLOCKED'
      : 'WAITING';
    const gate02Detail = isRangeThetaAdxPause
      ? `BLOCKED: RANGE_THETA (${adxTag} < ${resolvedDeadChopThreshold.toFixed(1)}) pauses perpetual entries; route to Options Lab.`
      : gate02Passed
      ? `5M CPR (${cpr5mWidthPct.toFixed(2)}% < ${maxMicroCpr.toFixed(2)}%) + trend ADX (${adx14 > 0 ? adx14.toFixed(1) : 'OK'}) confirms intraday continuation regime.`
      : `5M CPR width (${cpr5mWidthPct.toFixed(2)}%) >= ${maxMicroCpr.toFixed(2)}% — route to $50 SWING via Auto-Regime.`;

    gates = [
      {
        index: '01',
        id: 'micro-ema-cross',
        label: '5M EMA 9/21 Cross / Pullback',
        readout: gate01Label,
        detail: gate01Detail,
        passed: gate01Passed,
        status: gate01Status,
      },
      {
        index: '02',
        id: 'micro-narrow-cpr',
        label: `5M CPR (<${maxMicroCpr.toFixed(2)}%) & ADX Regime`,
        readout: gate02Readout,
        detail: gate02Detail,
        passed: gate02Passed,
        status: gate02Status,
      },
      makeSharedRiskGate(
        '03',
        'micro-risk-sl',
        `${riskCapLabels.titlePrefix} & 5m SL (0.25%–0.45%)`
      ),
    ];
  } else if (strategyId === 'CAMARILLA_SNAPBACK_25') {
    const cam = input.camarilla || {};
    const l3 = Number(cam.l3 || 0);
    const l4 = Number(cam.l4 || 0);
    const pdl = Number(cam.pdl || 0);
    const h3 = Number(cam.h3 || 0);
    const h4 = Number(cam.h4 || 0);
    const pdh = Number(cam.pdh || 0);

    const zoneTol = Math.max(atr5m * 0.45, Math.max(refPrice, 1) * 0.0022);
    const closeSlack = Math.max(atr5m * 0.1, Math.max(refPrice, 1) * 0.0003);
    const testBullLevel = (lvl: number) =>
      lvl > 0 &&
      (lastClosed5m
        ? lastClosed5m.low <= lvl + zoneTol && lastClosed5m.close >= lvl - closeSlack
        : refPrice > 0 && refPrice <= lvl * 1.0035);
    const testBearLevel = (lvl: number) =>
      lvl > 0 &&
      (lastClosed5m
        ? lastClosed5m.high >= lvl - zoneTol && lastClosed5m.close <= lvl + closeSlack
        : refPrice > 0 && refPrice >= lvl * 0.9965);

    const zoneTested =
      input.side === 'LONG'
        ? testBullLevel(l3) || testBullLevel(l4) || testBullLevel(pdl) || Boolean(input.camSnapbackEval?.zoneTested && !lastClosed5m)
        : testBearLevel(h3) || testBearLevel(h4) || testBearLevel(pdh) || Boolean(input.camSnapbackEval?.zoneTested && !lastClosed5m);

    const gate01Passed = zoneTested && !htfBearishLongBlocked;
    const gate01Status: 'PASSED' | 'WAITING' | 'BLOCKED' = htfBearishLongBlocked
      ? 'BLOCKED'
      : gate01Passed
      ? 'PASSED'
      : 'WAITING';

    const snapV2 = (input.camSnapbackEval as any)?.snapbackV2;
    const isSnapV2VolBlocked = Boolean(snapV2?.volatilityBlocked);
    const isSnapV2ExhaustQualified = Boolean(
      snapV2?.pathway === 'REGIME_B_TREND_EXHAUSTION' &&
        snapV2?.entryApproved &&
        snapV2?.direction === input.side
    );

    const gate02Passed =
      !isSnapV2VolBlocked &&
      ((adx14 > 0 && adx14 < CAMARILLA_SNAPBACK_PARAMS.maxAdx) || isSnapV2ExhaustQualified);
    const gate02Status: 'PASSED' | 'WAITING' | 'BLOCKED' = isSnapV2VolBlocked
      ? 'BLOCKED'
      : adx14 <= 0
      ? 'WAITING'
      : gate02Passed
      ? 'PASSED'
      : 'BLOCKED';

    const gate03Passed =
      input.side === 'LONG'
        ? rsi14 <= CAMARILLA_SNAPBACK_PARAMS.rsiLongMax
        : rsi14 >= CAMARILLA_SNAPBACK_PARAMS.rsiShortMin;
    const gate03Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate03Passed ? 'PASSED' : 'WAITING';

    let patternTag = 'NONE';
    let reversalPassed = false;
    if (lastClosed5m && prevClosed5m) {
      const range = Math.max(1e-6, lastClosed5m.high - lastClosed5m.low);
      const body = Math.abs(lastClosed5m.close - lastClosed5m.open);
      const lowerWick = Math.min(lastClosed5m.open, lastClosed5m.close) - lastClosed5m.low;
      const upperWick = lastClosed5m.high - Math.max(lastClosed5m.open, lastClosed5m.close);
      const prevBody = Math.abs(prevClosed5m.close - prevClosed5m.open);

      const isPinPlus = lowerWick >= range * 0.45 && lastClosed5m.close >= lastClosed5m.low + range * 0.55;
      const isEngPlus =
        lastClosed5m.close > lastClosed5m.open &&
        prevClosed5m.close <= prevClosed5m.open &&
        lastClosed5m.close >= prevClosed5m.open &&
        body >= prevBody * 0.85;
      const isPinMinus = upperWick >= range * 0.45 && lastClosed5m.close <= lastClosed5m.high - range * 0.55;
      const isEngMinus =
        lastClosed5m.close < lastClosed5m.open &&
        prevClosed5m.close >= prevClosed5m.open &&
        lastClosed5m.close <= prevClosed5m.open &&
        body >= prevBody * 0.85;

      if (input.side === 'LONG') {
        if (isEngPlus) {
          patternTag = 'ENG+';
          reversalPassed = true;
        } else if (isPinPlus) {
          patternTag = 'PIN+';
          reversalPassed = true;
        }
      } else {
        if (isEngMinus) {
          patternTag = 'ENG-';
          reversalPassed = true;
        } else if (isPinMinus) {
          patternTag = 'PIN-';
          reversalPassed = true;
        }
      }
    } else if (input.camSnapbackEval?.hasRejectionPattern) {
      patternTag = String(input.camSnapbackEval.patternTag || 'PIN/ENG');
      reversalPassed = true;
    }

    const stretchAtr =
      atr5m > 0 && ema9_5m > 0 && refPrice > 0
        ? +(Math.abs(refPrice - ema9_5m) / atr5m).toFixed(2)
        : 0;
    const gate05Passed = stretchAtr <= CAMARILLA_SNAPBACK_PARAMS.stretchAtrMax;
    const gate05Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate05Passed ? 'PASSED' : 'BLOCKED';
    const pullbackBound =
      input.side === 'LONG'
        ? ema9_5m + CAMARILLA_SNAPBACK_PARAMS.stretchAtrMax * atr5m
        : ema9_5m - CAMARILLA_SNAPBACK_PARAMS.stretchAtrMax * atr5m;
    const pullbackTargetText =
      input.side === 'LONG'
        ? `Pullback target <= $${pullbackBound.toFixed(2)}`
        : `Pullback target >= $${pullbackBound.toFixed(2)}`;

    const nowMs = input.cooldown?.nowMs ?? Date.now();
    const pairRemSec =
      input.cooldown?.pairCooldownUntilMs && input.cooldown.pairCooldownUntilMs > nowMs
        ? Math.ceil((input.cooldown.pairCooldownUntilMs - nowMs) / 1000)
        : 0;
    const postSlHitRemSec =
      input.cooldown?.postSlHitAtMs && input.cooldown.postSlHitAtMs > 0
        ? Math.max(0, Math.ceil((30 * 60 * 1000 - (nowMs - input.cooldown.postSlHitAtMs)) / 1000))
        : 0;
    const cooldownRemSec = Math.max(
      pairRemSec,
      postSlHitRemSec,
      Number(input.cooldown?.postSlCooldownRemainingSec || 0),
      Number(input.cooldown?.postTpCooldownRemainingSec || 0)
    );
    const daily3SlHalted = Boolean(input.cooldown?.daily3SlHalted);
    const sl24hCount = Number(input.cooldown?.sl24hCount || 0);
    const gate06Passed = !daily3SlHalted && cooldownRemSec <= 0;
    const gate06Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate06Passed
      ? 'PASSED'
      : daily3SlHalted
      ? 'BLOCKED'
      : 'WAITING';

    gates = [
      {
        index: '01',
        id: 'snap-camarilla-htf',
        label: 'Trend & S/R Pivot + 1H HTF Guard',
        readout: htfBearishLongBlocked
          ? 'Blocked: 1H HTF Guard'
          : zoneTested
          ? `${input.side === 'LONG' ? 'S/R Support' : 'S/R Resistance'} + 1H OK`
          : `Waiting ${input.side === 'LONG' ? 'S/R Support' : 'S/R Resistance'}`,
        detail: htfBearishLongBlocked
          ? 'BLOCKED: Below 1H EMA50 or Bearish 1H CRT — LONG fades suppressed until 1H reclaims EMA50.'
          : zoneTested
          ? `Closed 5M test confirmed near Trend & S/R pivot ${input.side === 'LONG' ? `L3 ($${l3.toFixed(2)})` : `H3 ($${h3.toFixed(2)})`} with 1H HTF Guard clear.`
          : `Awaiting price test of Trend & S/R pivot ${input.side === 'LONG' ? `L3 ($${l3.toFixed(2)})` : `H3 ($${h3.toFixed(2)})`}.`,
        passed: gate01Passed,
        status: gate01Status,
      },
      {
        index: '02',
        id: 'snap-adx-range',
        label: 'ADX(14) Dual-Regime Guard',
        readout: isSnapV2VolBlocked
          ? 'HIGH VOLATILITY / NO TRADE'
          : isSnapV2ExhaustQualified
          ? `ADX ${adx14.toFixed(1)} · EXHAUSTION OK`
          : adx14 <= 0
          ? 'Waiting ADX (<18)'
          : gate02Passed
          ? `ADX ${adx14.toFixed(1)} (<18 OK)`
          : adx14 < 25
          ? `ADX ${adx14.toFixed(1)} · TRANSITION`
          : `ADX ${adx14.toFixed(1)} (>=25 · NO CT)`,
        detail: isSnapV2VolBlocked
          ? snapV2?.blockReason || 'Global volatility protection blocked new S/R Pivot entries.'
          : isSnapV2ExhaustQualified
          ? `Regime B Trend Exhaustion qualified (sweep + displacement + CHoCH + RSI/divergence).`
          : adx14 <= 0
          ? 'Awaiting 15M/5M candle history to compute ADX(14).'
          : gate02Passed
          ? `Regime A Range Reversal active: ADX(14) = ${adx14.toFixed(1)} (< 18.0).`
          : adx14 < 25
          ? `Regime C Transition / Wait (ADX ${adx14.toFixed(1)} in 18–25) — forced entries blocked.`
          : `Strong Trend Protection (ADX ${adx14.toFixed(1)} >= 25) — ordinary countertrend S/R Pivot entries blocked.`,
        passed: gate02Passed,
        status: gate02Status,
      },
      {
        index: '03',
        id: 'snap-5m-rsi',
        label: `5M RSI (${input.side === 'LONG' ? '<=34' : '>=66'})`,
        readout: gate03Passed
          ? `RSI ${rsi14.toFixed(1)} (${input.side === 'LONG' ? '<=34 OK' : '>=66 OK'})`
          : `RSI ${rsi14.toFixed(1)} (${input.side === 'LONG' ? 'need <=34' : 'need >=66'})`,
        detail: gate03Passed
          ? `Closed 5M RSI(14) at ${rsi14.toFixed(1)} confirms mean-reversion exhaustion.`
          : `Awaiting closed 5M RSI(14) extreme (${input.side === 'LONG' ? '<= 34 oversold' : '>= 66 overbought'}, live ${rsi14.toFixed(1)}).`,
        passed: gate03Passed,
        status: gate03Status,
      },
      {
        index: '04',
        id: 'snap-reversal-candle',
        label: '5M Reversal Candle (PIN/ENG)',
        readout: reversalPassed
          ? `Reversal ${patternTag} OK`
          : `Waiting ${input.side === 'LONG' ? 'PIN+/ENG+' : 'PIN-/ENG-'}`,
        detail: reversalPassed
          ? `Closed 5M ${patternTag} reversal pattern confirmed off Trend & S/R pivot boundary.`
          : `Waiting for closed 5M pin-bar or engulfing rejection (${input.side === 'LONG' ? 'PIN+ / ENG+' : 'PIN- / ENG-'}).`,
        passed: reversalPassed,
        status: gate04StatusPlaceholder(reversalPassed),
      },
      {
        index: '05',
        id: 'snap-mean-rev-stretch',
        label: 'Mean-Rev Stretch (<=1.5x ATR)',
        readout: gate05Passed
          ? `${stretchAtr.toFixed(2)}x <= 1.5x ATR`
          : `${stretchAtr.toFixed(2)}x > 1.5x ATR`,
        detail: `${gate05Passed ? 'Passed' : 'Blocked'}: ${stretchAtr.toFixed(2)}x vs 1.5x ATR · ${pullbackTargetText}.`,
        passed: gate05Passed,
        status: gate05Status,
        pullbackTargetText,
      },
      {
        index: '06',
        id: 'snap-cooldown',
        label: '15m Closed Cooldown',
        readout: daily3SlHalted
          ? `Halted (${sl24hCount}/3)`
          : cooldownRemSec > 0
          ? `${Math.ceil(cooldownRemSec / 60)}m Left`
          : 'Cooldown Clear',
        detail: daily3SlHalted
          ? `Daily 3-SL halt active (${sl24hCount}/3 stops in 24h).`
          : cooldownRemSec > 0
          ? `Per-symbol cooldown active (${Math.ceil(cooldownRemSec / 60)}m remaining).`
          : `Ready · 0m cooldown (${sl24hCount}/3 SLs in 24h).`,
        passed: gate06Passed,
        status: gate06Status,
      },
      isSnapV2VolBlocked
        ? {
            index: '07',
            id: 'snap-margin-risk',
            label: 'Margin & Risk Buffer',
            readout: 'VOLATILITY BLOCKED',
            detail: snapV2?.blockReason || 'Unsafe volatility — new entries blocked; open positions preserved.',
            passed: false,
            status: 'BLOCKED' as const,
          }
        : makeSharedRiskGate('07', 'snap-margin-risk', 'Margin & Risk Buffer'),
    ];
  } else if (strategyId === 'UNIFIED_MTF_PULLBACK') {
    const closes15m = c15Closed.map((c) => c.close);
    const ema9_15Arr = calcEmaSeries(closes15m, 9);
    const ema21_15Arr = calcEmaSeries(closes15m, 21);
    const ema9_15m = ema9_15Arr.length > 0 ? ema9_15Arr[ema9_15Arr.length - 1] : 0;
    const ema21_15m = ema21_15Arr.length > 0 ? ema21_15Arr[ema21_15Arr.length - 1] : 0;

    const hasMtfHistory = c15Closed.length >= 21 && c1hClosed.length >= 21;
    const trend15mOk =
      ema9_15m > 0 && ema21_15m > 0
        ? input.side === 'LONG'
          ? ema9_15m > ema21_15m
          : ema9_15m < ema21_15m
        : false;
    const trend1hOk =
      ema9_1h > 0 && ema21_1h > 0 && close1h > 0
        ? input.side === 'LONG'
          ? ema9_1h > ema21_1h && close1h >= ema50_1h
          : ema9_1h < ema21_1h && close1h <= ema50_1h
        : false;
    const gate01Passed = hasMtfHistory && trend15mOk && trend1hOk && !htfBearishLongBlocked;
    const gate01Status: 'PASSED' | 'WAITING' | 'BLOCKED' = htfBearishLongBlocked
      ? 'BLOCKED'
      : gate01Passed
      ? 'PASSED'
      : 'WAITING';

    const swingCprThreshold =
      typeof input.cprThresholdPct === 'number' && Number.isFinite(input.cprThresholdPct) && input.cprThresholdPct > 0
        ? +Math.max(0.05, Math.min(1.5, input.cprThresholdPct)).toFixed(2)
        : MICRO_15_RISK_RULES.max5mCprWidthPct; // default 0.40%
    const swingWideCprOk = cpr5mWidthPct > 0 && cpr5mWidthPct >= swingCprThreshold;
    const gate02Passed = !isRangeThetaAdxPause && (adx14 >= 22 || swingWideCprOk);
    const gate02Status: 'PASSED' | 'WAITING' | 'BLOCKED' =
      adx14 <= 0 && cpr5mWidthPct <= 0 ? 'WAITING' : gate02Passed ? 'PASSED' : 'BLOCKED';

    const swingEval =
      c15Closed.length >= 25 && c1hClosed.length >= 22
        ? evaluateSwing50MtfBreakout({
            symbol: input.symbol,
            candles15m: c15Closed,
            candles1h: c1hClosed,
            adx15mOverride: adx14 > 0 ? adx14 : undefined,
            useLastClosedBar: false,
          })
        : null;
    const has15mTrigger = Boolean(
      swingEval && swingEval.direction === input.side && swingEval.setupType !== 'NONE'
    );
    const has5mTrigger = Boolean(
      lastClosed5m &&
        ((input.side === 'LONG' &&
          (strictEval.hasFreshBullCross ||
            strictEval.hasTrendBosBull ||
            (ema9_5m > ema21_5m &&
              lastClosed5m.low <= Math.max(ema9_5m, ema21_5m) + atr5m * 0.4 &&
              lastClosed5m.close > ema9_5m &&
              lastClosed5m.close > lastClosed5m.open))) ||
          (input.side === 'SHORT' &&
            (strictEval.hasFreshBearCross ||
              strictEval.hasTrendBosBear ||
              (ema9_5m < ema21_5m &&
                lastClosed5m.high >= Math.min(ema9_5m, ema21_5m) - atr5m * 0.4 &&
                lastClosed5m.close < ema9_5m &&
                lastClosed5m.close < lastClosed5m.open))))
    );
    const gate03Passed = has15mTrigger || has5mTrigger;
    const gate03Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate03Passed ? 'PASSED' : 'WAITING';

    gates = [
      {
        index: '01',
        id: 'swing-15m-1h-stack',
        label: '15M / 1H Trend Stack',
        readout: htfBearishLongBlocked
          ? 'Blocked: 1H Bearish'
          : gate01Passed
          ? `15M + 1H ${input.side} OK`
          : hasMtfHistory
          ? `Waiting 15M/1H ${input.side}`
          : 'Loading 15M/1H',
        detail: htfBearishLongBlocked
          ? '1H Close below 1H EMA50 or Bearish 1H CRT blocks LONG swing entries.'
          : gate01Passed
          ? `15M EMA9/21 and 1H EMA9/21/50 stack aligned ${input.side}.`
          : 'Awaiting synchronized 15M & 1H EMA stack alignment.',
        passed: gate01Passed,
        status: gate01Status,
      },
      {
        index: '02',
        id: 'swing-adx-22',
        label: `ADX(14) >= 22 or 5M CPR >= ${swingCprThreshold.toFixed(2)}%`,
        readout: isRangeThetaAdxPause
          ? `RANGE_THETA (${adx14 > 0 ? `ADX ${adx14.toFixed(1)}` : 'ADX'} < ${resolvedDeadChopThreshold.toFixed(0)})`
          : gate02Passed
          ? swingWideCprOk && adx14 < 22
            ? `CPR ${cpr5mWidthPct.toFixed(2)}% (>=${swingCprThreshold.toFixed(2)}% OK)`
            : `ADX ${adx14.toFixed(1)} (>=22 OK)`
          : adx14 <= 0 && cpr5mWidthPct <= 0
          ? 'Waiting ADX / CPR'
          : `ADX ${adx14.toFixed(1)} (<22) · CPR ${cpr5mWidthPct.toFixed(2)}%`,
        detail: isRangeThetaAdxPause
          ? `BLOCKED: RANGE_THETA (ADX ${adx14 > 0 ? adx14.toFixed(1) : '<'} < ${resolvedDeadChopThreshold.toFixed(1)}) — Perpetual entries paused; route to Options Lab.`
          : swingWideCprOk && adx14 < 22
          ? `5M CPR ${cpr5mWidthPct.toFixed(2)}% >= ${swingCprThreshold.toFixed(2)}% qualifies $50 Swing regime (direction confirmed separately by 15M/1H stack).`
          : adx14 <= 0
          ? 'Awaiting 15M candle history for ADX(14).'
          : gate02Passed
          ? `Live ADX(14) = ${adx14.toFixed(1)} >= 22.0 confirms institutional trend momentum (direction confirmed separately by 15M/1H stack).`
          : `Live ADX(14) = ${adx14.toFixed(1)} < 22.0 and 5M CPR ${cpr5mWidthPct.toFixed(2)}% < ${swingCprThreshold.toFixed(2)}%.`,
        passed: gate02Passed,
        status: isRangeThetaAdxPause ? 'BLOCKED' : gate02Status,
      },
      {
        index: '03',
        id: 'swing-pullback-bos',
        label: '5M / 15M Pullback / BOS Trigger',
        readout: has15mTrigger
          ? `15M ${swingEval!.setupType} OK`
          : has5mTrigger
          ? '5M Pullback / BOS OK'
          : 'Waiting 5M/15M Trigger',
        detail: has15mTrigger
          ? `15M ${swingEval!.setupType} confirmed in ${input.side} direction.`
          : has5mTrigger
          ? `Closed 5M pullback / BOS trigger confirmed along ${input.side} MTF trend.`
          : 'Waiting for closed 5M/15M pullback continuation or BOS trigger.',
        passed: gate03Passed,
        status: gate03Status,
      },
      makeSharedRiskGate('04', 'swing-margin-risk', 'Margin & Risk Buffer'),
    ];
  } else {
    // SMC_FVG_SWEEP — 4 Gates
    const gate01Passed = Boolean(activeMatchingFvg);
    const gate01Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate01Passed ? 'PASSED' : 'WAITING';

    const expectedBias = input.side === 'LONG' ? 'BULLISH' : 'BEARISH';
    const oppositeBias = input.side === 'LONG' ? 'BEARISH' : 'BULLISH';
    const gate02Passed = crtBias === expectedBias;
    const gate02Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate02Passed
      ? 'PASSED'
      : crtBias === oppositeBias
      ? 'BLOCKED'
      : 'WAITING';

    const smcEval =
      c5Closed.length >= 15
        ? evaluateSmcFvgSweep({
            symbol: input.symbol || 'BTCUSD',
            candles: c5Closed,
            useLastClosedBar: false,
            livePrice: refPrice > 0 ? refPrice : undefined,
          })
        : null;

    let rejectionInsideFvg = false;
    if (activeMatchingFvg && lastClosed5m) {
      if (input.side === 'LONG') {
        rejectionInsideFvg =
          lastClosed5m.low <= activeMatchingFvg.top &&
          lastClosed5m.close >= activeMatchingFvg.bottom &&
          lastClosed5m.close > lastClosed5m.open;
      } else {
        rejectionInsideFvg =
          lastClosed5m.high >= activeMatchingFvg.bottom &&
          lastClosed5m.close <= activeMatchingFvg.top &&
          lastClosed5m.close < lastClosed5m.open;
      }
    }

    const recentSlice = c5Closed.slice(Math.max(0, c5Closed.length - 11), Math.max(0, c5Closed.length - 1));
    const recentHigh = recentSlice.length > 0 ? Math.max(...recentSlice.map((c) => c.high)) : Infinity;
    const recentLow = recentSlice.length > 0 ? Math.min(...recentSlice.map((c) => c.low)) : -Infinity;
    const closedBos = Boolean(
      lastClosed5m &&
        ((input.side === 'LONG' &&
          (strictEval.hasTrendBosBull || (lastClosed5m.close > recentHigh && lastClosed5m.close > lastClosed5m.open))) ||
          (input.side === 'SHORT' &&
            (strictEval.hasTrendBosBear || (lastClosed5m.close < recentLow && lastClosed5m.close < lastClosed5m.open))))
    );
    const smcShiftOk = Boolean(
      smcEval &&
        smcEval.side === input.side &&
        (smcEval.steps.structureShift || smcEval.steps.ceRetestReady || smcEval.steps.reclaim)
    );
    const gate03Passed = smcShiftOk || closedBos || rejectionInsideFvg;
    const gate03Status: 'PASSED' | 'WAITING' | 'BLOCKED' = gate03Passed ? 'PASSED' : 'WAITING';

    gates = [
      {
        index: '01',
        id: 'smc-5m-fvg-ce',
        label: '5M FVG (50% CE Zone)',
        readout: activeMatchingFvg
          ? `50% CE $${activeMatchingFvg.ceMidpoint.toFixed(2)}`
          : 'Waiting 5M FVG',
        detail: activeMatchingFvg
          ? `Active ${activeMatchingFvg.type} 5M FVG [${activeMatchingFvg.bottom.toFixed(2)}–${activeMatchingFvg.top.toFixed(2)}] · 50% CE $${activeMatchingFvg.ceMidpoint.toFixed(2)}.`
          : `No active unmitigated ${targetFvgType} 5M FVG zone detected in closed 5M candles.`,
        passed: gate01Passed,
        status: gate01Status,
      },
      {
        index: '02',
        id: 'smc-1h-crt',
        label: '1H CRT Sweep Status',
        readout: gate02Passed
          ? `${crtBias} CRT OK`
          : crtBias === oppositeBias
          ? `Blocked: ${crtBias} CRT`
          : 'No 1H CRT Sweep',
        detail: gate02Passed
          ? crtRes?.biasLabel || `1H CRT ${crtBias} sweep active for ${input.side}.`
          : crtBias === oppositeBias
          ? `Opposing ${crtBias} 1H CRT sweep detected against ${input.side} setup.`
          : 'Awaiting completed 1H 24-bar volume CRT sweep.',
        passed: gate02Passed,
        status: gate02Status,
      },
      {
        index: '03',
        id: 'smc-rejection-bos',
        label: 'Closed-Candle Rejection / BOS',
        readout: smcShiftOk || closedBos
          ? 'BOS Confirmed'
          : rejectionInsideFvg
          ? 'FVG Rejection OK'
          : 'Waiting Rejection / BOS',
        detail: gate03Passed
          ? `Closed 5M ${smcShiftOk || closedBos ? 'BOS / Market Structure Shift' : 'FVG CE rejection'} confirmed for ${input.side}.`
          : 'Waiting for closed 5M FVG rejection candle or BOS confirmation.',
        passed: gate03Passed,
        status: gate03Status,
      },
      makeSharedRiskGate('04', 'smc-margin-risk', 'Margin & Risk Buffer'),
    ];
  }

  const passedCount = gates.filter((g) => g.passed).length;
  const totalCount = gates.length;
  const allPassed = passedCount === totalCount;
  const firstBlocked = gates.find((g) => g.status === 'BLOCKED');
  const firstFailed = gates.find((g) => !g.passed);

  const overallStatus: 'PASSED' | 'WAITING' | 'BLOCKED' = allPassed
    ? 'PASSED'
    : firstBlocked
    ? 'BLOCKED'
    : 'WAITING';

  const blockCode: string | null = allPassed
    ? null
    : !isDailyLossBreakerClear
    ? 'DAILY_LOSS_BREAKER'
    : !isAuthReady
    ? 'API_KEYS_MISSING'
    : isRangeThetaAdxPause
    ? 'RANGE_THETA_ADX_PAUSE'
    : !marginCapValid
    ? 'MARGIN_CAP'
    : !isTargetRulePassed
    ? 'RR_TARGET_BELOW_MIN'
    : firstBlocked
    ? 'GATE_BLOCKED'
    : 'WAITING_GATES';

  const blockReason = allPassed
    ? null
    : (firstBlocked || firstFailed)?.detail || (firstBlocked || firstFailed)?.readout || null;

  const statusBannerLabel = allPassed
    ? `ALL ${passedCount}/${totalCount} ${strategyBadge} GATES PASSED · READY`
    : !isDailyLossBreakerClear
    ? 'EXECUTION LOCKED — DAILY LOSS BREAKER ACTIVE'
    : isRangeThetaAdxPause
    ? `BLOCKED: RANGE_THETA (${adx14 > 0 ? `ADX ${adx14.toFixed(1)}` : 'ADX'} < ${resolvedDeadChopThreshold.toFixed(0)}) — PERPS PAUSED`
    : firstBlocked
    ? `BLOCKED: ${firstBlocked.label} (${firstBlocked.readout})`
    : `WAITING: ${firstFailed!.label} (${firstFailed!.readout})`;

  return {
    strategyId,
    strategyBadge,
    gates,
    passedCount,
    totalCount,
    allPassed,
    allGatesPassed: allPassed,
    overallStatus,
    blockReason,
    blockCode,
    statusBannerLabel,
    strictMicroEval: strictEval,
    sharedMetrics: {
      cpr5mWidthPct,
      adx14,
      rsi14,
      atr5m,
      coinQty,
      effectiveContracts,
      marginRequiredUsd: marginRequired,
      marginUsagePct,
      slPct,
      riskCapLabels,
      fvgCeMidpoint: activeMatchingFvg ? activeMatchingFvg.ceMidpoint : null,
      crtBias,
      isRangeThetaAdxPause,
      deadChopAdxThreshold: resolvedDeadChopThreshold,
    },
  };
}

function gate04StatusPlaceholder(passed: boolean): 'PASSED' | 'WAITING' {
  return passed ? 'PASSED' : 'WAITING';
}
