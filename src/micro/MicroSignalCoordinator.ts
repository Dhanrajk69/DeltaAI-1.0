import type { TradingMode } from '../types';
import { MICRO_15_RISK_RULES } from '../utils/strategyContext';
import { analyzeMicro4hMtf } from './MicroMTFAnalyzer';
import { analyzeMicro1hStructure } from './MicroStructureAnalyzer';
import { detectMicro15mSetup } from './MicroSetupDetector';
import { evaluateMicro5mEntryConfirmation } from './MicroEntryConfirmation';
import { evaluateMicroSqs } from './MicroQualityScorer';
import { DEFAULT_MICRO_SQS_CONFIG } from './config';
import type {
  MicroCandidateRecord,
  MicroCandidateState,
  MicroSqsConfig,
  MicroTimeframeCandlesInput,
  MicroUpgradeFlags,
} from './types';
import { MICRO_15_CANONICAL_STRATEGY_ID, MICRO_UPGRADE_CONFIG_VERSION } from './types';

const VALID_TRANSITIONS: Record<MicroCandidateState, ReadonlyArray<MicroCandidateState>> = {
  MONITORING: ['SETUP_DETECTED', 'REJECTED', 'EXPIRED'],
  SETUP_DETECTED: ['WAITING_CONFIRMATION', 'SQS_EVALUATION', 'REJECTED', 'EXPIRED'],
  WAITING_CONFIRMATION: ['SQS_EVALUATION', 'REJECTED', 'EXPIRED'],
  SQS_EVALUATION: ['QUALIFIED', 'REJECTED', 'EXPIRED'],
  QUALIFIED: ['SUBMITTED_TO_GATE', 'REJECTED', 'EXPIRED'],
  SUBMITTED_TO_GATE: ['AUTHORIZED', 'REJECTED', 'EXPIRED'],
  AUTHORIZED: ['EXPIRED'],
  REJECTED: [],
  EXPIRED: [],
};

export interface MicroCoordinatorSnapshot {
  version: string;
  mode: TradingMode;
  savedAt: number;
  lastCandleTimesBySymbol: Record<string, { tf4h: number; tf1h: number; tf15m: number; tf5m: number }>;
  recentIdempotencyKeys: Array<{ key: string; expiresAt: number }>;
  candidatesBySymbol: Record<string, MicroCandidateRecord>;
}

const DEFAULT_CANDIDATE_TTL_MS = 10 * 60 * 1000; // 2 closed 5M candles

export function buildMicroIdempotencyKey(params: {
  symbol: string;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  setupId: string;
  confirmCandleSec: number;
}): string {
  return `MICRO_15:${String(params.symbol || 'BTCUSD').toUpperCase()}:${params.direction}:${params.setupId}:${params.confirmCandleSec}`;
}

/**
 * MicroSignalCoordinator — Isolated Candidate Lifecycle Manager for MICRO_15.
 *
 * Strictly manages signal candidates only (never places orders or replaces the order FSM).
 * Enforces state transition guards, candidate expiry, duplicate/conflicting prevention,
 * out-of-order candle protection, idempotency, and restart-safe serialization.
 */
export class MicroSignalCoordinator {
  private readonly mode: TradingMode;
  private readonly candidateTtlMs: number;
  private readonly candidatesBySymbol = new Map<string, MicroCandidateRecord>();
  private readonly seenKeys = new Map<string, number>();
  private readonly lastCandleTimes = new Map<
    string,
    { tf4h: number; tf1h: number; tf15m: number; tf5m: number }
  >();

  constructor(opts?: { mode?: TradingMode; candidateTtlMs?: number }) {
    this.mode = opts?.mode ?? 'PAPER';
    this.candidateTtlMs = opts?.candidateTtlMs ?? DEFAULT_CANDIDATE_TTL_MS;
  }

  public getMode(): TradingMode {
    return this.mode;
  }

  public canTransition(from: MicroCandidateState, to: MicroCandidateState): boolean {
    if (from === to) return true;
    return VALID_TRANSITIONS[from]?.includes(to) ?? false;
  }

  public transitionCandidate(
    candidate: MicroCandidateRecord,
    nextState: MicroCandidateState,
    atMs: number,
    reason?: string
  ): MicroCandidateRecord {
    if (!this.canTransition(candidate.state, nextState)) {
      return candidate;
    }
    if (candidate.state === nextState) return candidate;
    candidate.state = nextState;
    candidate.stateHistory.push({ state: nextState, at: atMs, reason });
    return candidate;
  }

  public pruneExpired(nowMs = Date.now()): void {
    for (const [key, exp] of this.seenKeys.entries()) {
      if (nowMs >= exp) this.seenKeys.delete(key);
    }
    for (const [sym, cand] of this.candidatesBySymbol.entries()) {
      if (
        cand.state !== 'REJECTED' &&
        cand.state !== 'EXPIRED' &&
        cand.state !== 'AUTHORIZED' &&
        nowMs >= cand.signalExpiry
      ) {
        this.transitionCandidate(cand, 'EXPIRED', nowMs, 'Candidate TTL expired before authorization');
        cand.rejectionReasons = Array.from(new Set([...cand.rejectionReasons, 'Signal expired']));
        this.candidatesBySymbol.set(sym, cand);
      }
    }
  }

  public evaluateCandidate(
    input: MicroTimeframeCandlesInput,
    flags: MicroUpgradeFlags,
    opts?: {
      sqsConfig?: Partial<MicroSqsConfig>;
      externalGateOutcome?: { evaluated: boolean; passed: boolean; reason?: string | null };
      externalRiskOutcome?: { evaluated: boolean; passed: boolean; reason?: string | null };
    }
  ): MicroCandidateRecord {
    const symbol = String(input.symbol || 'BTCUSD').toUpperCase();
    const nowMs = input.nowMs ?? Date.now();
    this.pruneExpired(nowMs);

    const candlesAreClosed = Boolean(input.candlesAreClosed);
    const mtf4h = analyzeMicro4hMtf({ symbol, candles4h: input.candles4h, nowMs, candlesAreClosed });
    const structure1h = analyzeMicro1hStructure({ symbol, candles1h: input.candles1h, nowMs, candlesAreClosed });
    const setup15m = detectMicro15mSetup({ symbol, candles15m: input.candles15m, nowMs, candlesAreClosed });
    const entry5m = evaluateMicro5mEntryConfirmation({
      symbol,
      candles5m: input.candles5m,
      mtf4h,
      structure1h,
      setup15m,
      nowMs,
      spreadPct: input.spreadPct,
      liquidityUsd: input.liquidityUsd,
      candlesAreClosed,
    });

    // Out-of-order candle regression check
    const prevTs = this.lastCandleTimes.get(symbol);
    const curTs = {
      tf4h: mtf4h.lastClosedTimeSec,
      tf1h: structure1h.lastClosedTimeSec,
      tf15m: setup15m.lastClosedTimeSec,
      tf5m: entry5m.lastClosedTimeSec,
    };
    const isOutOfOrder = Boolean(
      prevTs &&
        ((curTs.tf4h > 0 && curTs.tf4h < prevTs.tf4h) ||
          (curTs.tf1h > 0 && curTs.tf1h < prevTs.tf1h) ||
          (curTs.tf15m > 0 && curTs.tf15m < prevTs.tf15m) ||
          (curTs.tf5m > 0 && curTs.tf5m < prevTs.tf5m))
    );
    if (!isOutOfOrder) {
      this.lastCandleTimes.set(symbol, curTs);
    }

    const direction = entry5m.direction;
    const idempotencyKey = buildMicroIdempotencyKey({
      symbol,
      direction,
      setupId: setup15m.setupId,
      confirmCandleSec: entry5m.lastClosedTimeSec,
    });

    const hasDuplicateSignal =
      direction !== 'NEUTRAL' &&
      this.seenKeys.has(idempotencyKey) &&
      (this.seenKeys.get(idempotencyKey) ?? 0) > nowMs;

    const existingActive = this.candidatesBySymbol.get(symbol);
    const hasConflictingCandidate = Boolean(
      existingActive &&
        existingActive.state !== 'REJECTED' &&
        existingActive.state !== 'EXPIRED' &&
        existingActive.direction !== 'NEUTRAL' &&
        direction !== 'NEUTRAL' &&
        existingActive.direction !== direction &&
        nowMs < existingActive.signalExpiry
    );

    const hasConflictingPosition =
      Boolean(input.hasConflictingPosition) ||
      Boolean(input.hasOpenPendingOrder) ||
      Boolean(
        input.existingPositionSide &&
          direction !== 'NEUTRAL' &&
          input.existingPositionSide !== direction
      ) ||
      hasConflictingCandidate;

    const slViolatesLimits =
      entry5m.invalidationDistancePct !== null &&
      entry5m.invalidationDistancePct > MICRO_15_RISK_RULES.slMaxPct * 2.5;

    const sqs = evaluateMicroSqs({
      direction,
      mtf4h,
      structure1h,
      setup15m,
      entry5m,
      candlesAreIncomplete: !candlesAreClosed && entry5m.candleCount < 2,
      hasDuplicateSignal,
      hasConflictingPosition,
      slViolatesLimits,
      externalGateOutcome: opts?.externalGateOutcome,
      externalRiskOutcome: opts?.externalRiskOutcome,
      config: opts?.sqsConfig,
      analysisTimestamp: nowMs,
    });

    const rejectionReasons = Array.from(
      new Set([
        ...(isOutOfOrder ? ['Out-of-order candle timestamp rejected'] : []),
        ...entry5m.rejectionReasons,
        ...sqs.hardRejectionReasons,
      ])
    );

    const refPrice = entry5m.closedClose;
    const clampedSlPct =
      entry5m.invalidationDistancePct !== null
        ? Math.min(MICRO_15_RISK_RULES.slMaxPct, Math.max(MICRO_15_RISK_RULES.slMinPct, entry5m.invalidationDistancePct))
        : MICRO_15_RISK_RULES.slMaxPct;
    const proposedStopLoss =
      refPrice > 0 && direction !== 'NEUTRAL'
        ? +(
            direction === 'LONG'
              ? refPrice * (1 - clampedSlPct)
              : refPrice * (1 + clampedSlPct)
          ).toFixed(4)
        : null;

    const record: MicroCandidateRecord = {
      idempotencyKey,
      strategyId: 'MICRO_15',
      canonicalStrategyId: MICRO_15_CANONICAL_STRATEGY_ID,
      symbol,
      mode: this.mode,
      state: 'MONITORING',
      shadowOnly: flags.microShadowMode,
      direction,
      marketBias4H: mtf4h.bias,
      marketStructure1H: structure1h.structure,
      setup15M: setup15m.setup,
      confirmation5M: entry5m.confirmationType,
      entryZone:
        refPrice > 0
          ? {
              low: +(refPrice * 0.9992).toFixed(4),
              high: +(refPrice * 1.0008).toFixed(4),
              reference: refPrice,
            }
          : null,
      invalidationLevel: entry5m.invalidationPrice ?? setup15m.invalidationLevel,
      proposedStopLoss,
      targetObjective: 15, // Preserved $15 objective
      indicatorEvidence: { mtf4h, structure1h, setup15m, entry5m },
      candleTimestamps: curTs,
      signalExpiry: nowMs + this.candidateTtlMs,
      qualityScore: sqs,
      qualificationStatus: sqs.tier,
      rejectionReasons,
      configurationVersion: opts?.sqsConfig?.version || DEFAULT_MICRO_SQS_CONFIG.version || MICRO_UPGRADE_CONFIG_VERSION,
      analysisTimestamp: nowMs,
      stateHistory: [{ state: 'MONITORING', at: nowMs }],
    };

    // Advance candidate FSM deterministically
    if (!flags.microUpgradeEnabled || isOutOfOrder || !sqs.dataValidity.valid) {
      this.transitionCandidate(
        record,
        'REJECTED',
        nowMs,
        !flags.microUpgradeEnabled
          ? 'microUpgradeEnabled=false'
          : rejectionReasons[0] || 'Data invalid'
      );
    } else if (setup15m.setup === 'NO_VALID_SETUP' || setup15m.setup === 'CONSOLIDATION' || setup15m.setup === 'FALSE_BREAKOUT') {
      this.transitionCandidate(record, 'SETUP_DETECTED', nowMs, `15M=${setup15m.setup}`);
      if (setup15m.setup === 'FALSE_BREAKOUT') {
        this.transitionCandidate(record, 'REJECTED', nowMs, '15M false breakout detected');
      } else {
        this.transitionCandidate(record, 'WAITING_CONFIRMATION', nowMs, 'Awaiting valid 15M directional setup');
      }
    } else {
      this.transitionCandidate(record, 'SETUP_DETECTED', nowMs, setup15m.setup);
      this.transitionCandidate(record, 'WAITING_CONFIRMATION', nowMs, 'Evaluating 5M entry confirmation');
      this.transitionCandidate(record, 'SQS_EVALUATION', nowMs, `SQS=${sqs.overallScore ?? 'UNAVAILABLE'}`);

      if (sqs.qualifiedForGate && !hasDuplicateSignal && !hasConflictingPosition && !slViolatesLimits) {
        this.transitionCandidate(record, 'QUALIFIED', nowMs, `SQS ${sqs.overallScore}/100 (${sqs.tier})`);
        this.seenKeys.set(idempotencyKey, record.signalExpiry);

        // In Shadow Mode: log candidate ONLY; NEVER submit to order execution
        if (!flags.microShadowMode) {
          this.transitionCandidate(record, 'SUBMITTED_TO_GATE', nowMs, 'Submitted to existing Intelligent Gate');
          if (opts?.externalGateOutcome?.evaluated && opts?.externalRiskOutcome?.evaluated) {
            if (opts.externalGateOutcome.passed && opts.externalRiskOutcome.passed) {
              this.transitionCandidate(record, 'AUTHORIZED', nowMs, 'Authorized by existing Gate & Risk Engine');
            } else {
              this.transitionCandidate(
                record,
                'REJECTED',
                nowMs,
                opts.externalGateOutcome.reason || opts.externalRiskOutcome.reason || 'Gate/Risk rejected'
              );
            }
          }
        }
      } else {
        this.transitionCandidate(
          record,
          'REJECTED',
          nowMs,
          rejectionReasons[0] || `SQS ${sqs.overallScore ?? 0} < ${DEFAULT_MICRO_SQS_CONFIG.thresholds.qualifiedMin}`
        );
      }
    }

    this.candidatesBySymbol.set(symbol, record);
    return record;
  }

  public getCandidate(symbol: string): MicroCandidateRecord | undefined {
    return this.candidatesBySymbol.get(String(symbol || 'BTCUSD').toUpperCase());
  }

  public getAllCandidates(): MicroCandidateRecord[] {
    return Array.from(this.candidatesBySymbol.values());
  }

  public exportSnapshot(): MicroCoordinatorSnapshot {
    const lastCandleTimesBySymbol: MicroCoordinatorSnapshot['lastCandleTimesBySymbol'] = {};
    for (const [k, v] of this.lastCandleTimes.entries()) lastCandleTimesBySymbol[k] = { ...v };
    const candidatesBySymbol: MicroCoordinatorSnapshot['candidatesBySymbol'] = {};
    for (const [k, v] of this.candidatesBySymbol.entries()) candidatesBySymbol[k] = v;
    const recentIdempotencyKeys = Array.from(this.seenKeys.entries()).map(([key, expiresAt]) => ({
      key,
      expiresAt,
    }));
    return {
      version: MICRO_UPGRADE_CONFIG_VERSION,
      mode: this.mode,
      savedAt: Date.now(),
      lastCandleTimesBySymbol,
      recentIdempotencyKeys,
      candidatesBySymbol,
    };
  }

  public restoreSnapshot(snapshot: MicroCoordinatorSnapshot | null | undefined, nowMs = Date.now()): void {
    if (!snapshot || snapshot.mode !== this.mode) return;
    this.candidatesBySymbol.clear();
    this.seenKeys.clear();
    this.lastCandleTimes.clear();

    for (const [sym, ts] of Object.entries(snapshot.lastCandleTimesBySymbol || {})) {
      this.lastCandleTimes.set(sym, ts);
    }
    for (const item of snapshot.recentIdempotencyKeys || []) {
      if (item && item.expiresAt > nowMs) {
        this.seenKeys.set(item.key, item.expiresAt);
      }
    }
    for (const [sym, cand] of Object.entries(snapshot.candidatesBySymbol || {})) {
      if (cand && cand.mode === this.mode) {
        this.candidatesBySymbol.set(sym, cand);
      }
    }
    this.pruneExpired(nowMs);
  }
}
