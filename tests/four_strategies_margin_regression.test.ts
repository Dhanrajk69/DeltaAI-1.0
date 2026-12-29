import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAIR_SPECS,
  computeInstrumentAwareOrderSize,
  computeAutoRiskMarginContracts,
  formatInstrumentSizingAuditEntry,
  resolveStrategyDefaultFixedLots,
} from '../src/utils/pairSpecs';
import {
  computeAdaptiveStrategyPositionSize,
  STRATEGY_ADAPTIVE_SIZING_PROFILES,
} from '../src/utils/smartTargetValidator';
import { computeDynamicAtrSlAndContracts } from '../src/utils/profitLadder';

const CORE_PAIRS = [
  {
    pair: 'BTCUSD',
    alias: 'BTCUSDT',
    markPrice: 90000,
    atr14: 450,
    slDistance: 450, // 0.50% (> 0.45% major floor, 1.5x ATR = 675 so floor is 675)
    productId: 27,
    multiplier: 0.001,
  },
  {
    pair: 'ETHUSD',
    alias: 'ETHUSDT',
    markPrice: 3000,
    atr14: 15,
    slDistance: 22.5, // 0.75% (>= 1.5 * 15 = 22.5)
    productId: 3136,
    multiplier: 0.01,
  },
  {
    pair: 'SOLUSD',
    alias: 'SOLUSDT',
    markPrice: 150,
    atr14: 1.0,
    slDistance: 1.8, // 1.20% (>= 1.8 * 1.0 = 1.8 & >= 0.80% = 1.2)
    productId: 13965,
    multiplier: 0.1,
  },
  {
    pair: 'XRPUSD',
    alias: 'XRPUSDT',
    markPrice: 2.2,
    atr14: 0.015,
    slDistance: 0.027, // >= 1.8 * 0.015 = 0.027 & >= 0.80% = 0.0176
    productId: 13966,
    multiplier: 1,
  },
] as const;

const STRATEGIES = [
  {
    id: 'EMA_9_21_MOMENTUM_5M',
    label: '$15 MICRO',
    defaultLots: 50,
    adaptiveKey: 'MICRO_15',
    targetUsd: 15,
  },
  {
    id: 'PA_SNIPER_25',
    label: '$25 PA SNIPER',
    defaultLots: 75,
    adaptiveKey: 'SNAP_25',
    targetUsd: 25,
  },
  {
    id: 'UNIFIED_MTF_PULLBACK',
    label: '$50 SWING',
    defaultLots: 100,
    adaptiveKey: 'SWING_50',
    targetUsd: 50,
  },
  {
    id: 'SMC_FVG_SWEEP',
    label: 'SMC FVG',
    defaultLots: 100,
    adaptiveKey: 'SMC_FVG',
    targetUsd: 25,
  },
] as const;

function marginPerCt(markPrice: number, multiplier: number, leverage: number): number {
  return (markPrice * multiplier) / leverage;
}

test('Matrix 1: Full-margin unconstrained baseline returns exact defaults (50/75/100/100) across BTC, ETH, SOL, XRP in Paper & Live', () => {
  for (const mode of ['PAPER', 'LIVE'] as const) {
    for (const p of CORE_PAIRS) {
      const spec = PAIR_SPECS[p.pair];
      assert.equal(spec.contractSize, p.multiplier);
      assert.equal(spec.productId, p.productId);

      for (const s of STRATEGIES) {
        assert.equal(resolveStrategyDefaultFixedLots(s.id), s.defaultLots);
        const res = computeInstrumentAwareOrderSize({
          pair: p.pair,
          strategyMode: s.id,
          mode,
          availableMarginUsd: 100_000,
          availableEquityUsd: 100_000,
          markPrice: p.markPrice,
          slDistanceUsd: p.slDistance,
          atr14: p.atr14,
          leverage: 10,
          maxRiskPerTradePct: 1.0,
          maxMarginUtilPct: 50,
        });

        assert.equal(res.approved, true, `${mode} ${p.pair} ${s.label}`);
        assert.equal(res.effectiveContracts, s.defaultLots, `${mode} ${p.pair} ${s.label}`);
        assert.equal(res.wasSafetyClamped, false);
        assert.equal(res.limitingFactor, 'FIXED_OVERRIDE');
        assert.equal(res.coinQty, +(s.defaultLots * p.multiplier).toFixed(8));
        assert.equal(res.sizingAudit.mode, mode);
        assert.equal(res.sizingAudit.exchangeInstrumentId, p.productId);
        assert.equal(res.sizingAudit.contractMultiplier, p.multiplier);
        assert.equal(res.sizingAudit.finalQty, s.defaultLots);
        assert.equal(res.sizingAudit.roundingAdjustment, 0);
        assert.equal(formatInstrumentSizingAuditEntry(res.sizingAudit).status, 'APPROVED');
      }
    }
  }
});

test('Matrix 2: Tight available margin (50% cap) clamps all 4 strategies x 4 pairs accurately without exceeding budget', () => {
  const leverage = 10;
  const maxMarginUtilPct = 50;

  for (const p of CORE_PAIRS) {
    const mPerCt = marginPerCt(p.markPrice, p.multiplier, leverage);

    for (const s of STRATEGIES) {
      // Target a margin budget that permits exactly 40% of the strategy's default lots
      const targetQty = Math.floor(s.defaultLots * 0.4); // 20, 30, 40, 40
      const budgetUsd = targetQty * mPerCt + mPerCt * 0.35; // strictly < targetQty + 1
      const availableMarginUsd = budgetUsd / (maxMarginUtilPct / 100);

      const res = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd,
        availableEquityUsd: 100_000, // high equity so risk never binds
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct,
      });

      assert.equal(res.approved, true, `${p.pair} ${s.label}`);
      assert.equal(res.effectiveContracts, targetQty, `${p.pair} ${s.label} expected ${targetQty}`);
      assert.equal(res.marginContracts, targetQty);
      assert.equal(res.limitingFactor, 'MARGIN');
      assert.equal(res.wasSafetyClamped, true);
      assert.ok(res.clampReason && res.clampReason.includes('MARGIN'));
      assert.ok(
        res.requiredMarginUsd <= budgetUsd + 0.02,
        `${p.pair} ${s.label} requiredMargin ${res.requiredMarginUsd} > budget ${budgetUsd}`
      );
      assert.equal(formatInstrumentSizingAuditEntry(res.sizingAudit).status, 'CLAMPED');
      assert.equal(res.sizingAudit.marginPermittedQty, targetQty);
    }
  }
});

test('Matrix 3: Pre-consumed margin (currentMarginUsedUsd) deducts partial, exhausted, and over-utilized margin across all 4 pairs x 4 strategies', () => {
  const leverage = 10;
  const maxMarginUtilPct = 50;

  for (const p of CORE_PAIRS) {
    const mPerCt = marginPerCt(p.markPrice, p.multiplier, leverage);

    for (const s of STRATEGIES) {
      // High equity so cap is 50% of equity; set equity so 50% cap holds exactly 120 cts (above max default 100)
      const capUsd = mPerCt * 120;
      const equityUsd = capUsd / (maxMarginUtilPct / 100);

      // 3a. Partially used: leave room for exactly 12 cts (< 50/75/100)
      const usedPartial = capUsd - (mPerCt * 12 + mPerCt * 0.25);
      const partialRes = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'LIVE',
        availableMarginUsd: equityUsd - usedPartial,
        availableEquityUsd: equityUsd,
        currentMarginUsedUsd: usedPartial,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct,
      });
      assert.equal(partialRes.approved, true, `${p.pair} ${s.label} partial`);
      assert.equal(partialRes.effectiveContracts, 12);
      assert.equal(partialRes.limitingFactor, 'MARGIN');
      assert.equal(partialRes.wasSafetyClamped, true);
      assert.ok(partialRes.requiredMarginUsd <= capUsd - usedPartial + 0.02);

      // 3b. Exhausted: used === 50% cap -> 0 cts remaining -> reject MARGIN_CAP
      const exhaustedRes = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'LIVE',
        availableMarginUsd: equityUsd - capUsd,
        availableEquityUsd: equityUsd,
        currentMarginUsedUsd: capUsd,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct,
      });
      assert.equal(exhaustedRes.approved, false, `${p.pair} ${s.label} exhausted`);
      assert.equal(exhaustedRes.effectiveContracts, 0);
      assert.equal(exhaustedRes.rejectionCode, 'MARGIN_CAP');
      assert.equal(exhaustedRes.minQtyViolatesMarginLimit, true);
      assert.equal(formatInstrumentSizingAuditEntry(exhaustedRes.sizingAudit).status, 'REJECTED');

      // 3c. Over-utilized: used > 50% cap -> reject MARGIN_CAP cleanly
      const overUsedRes = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd: Math.max(0, equityUsd - capUsd * 1.25),
        availableEquityUsd: equityUsd,
        currentMarginUsedUsd: capUsd * 1.25,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct,
      });
      assert.equal(overUsedRes.approved, false, `${p.pair} ${s.label} over-used`);
      assert.equal(overUsedRes.effectiveContracts, 0);
      assert.equal(overUsedRes.rejectionCode, 'MARGIN_CAP');
    }
  }
});

test('Matrix 4: maxMarginUtilPct sweep (10%, 25%, 50%, 75%, 90%, 120% capped to 90%) scales monotonically', () => {
  const caps = [10, 25, 50, 75, 90, 120] as const;

  for (const p of CORE_PAIRS) {
    const mPerCt = marginPerCt(p.markPrice, p.multiplier, 10);
    // Size availableMargin so 100% of it covers 100 cts; each util% matches that exact % of 100 cts
    const availableMarginUsd = mPerCt * 100;

    for (const s of STRATEGIES) {
      let prevQty = -1;
      for (const cap of caps) {
        const res = computeInstrumentAwareOrderSize({
          pair: p.pair,
          strategyMode: s.id,
          mode: 'PAPER',
          availableMarginUsd,
          availableEquityUsd: 100_000,
          markPrice: p.markPrice,
          slDistanceUsd: p.slDistance,
          atr14: p.atr14,
          leverage: 10,
          maxRiskPerTradePct: 1.0,
          maxMarginUtilPct: cap,
        });
        const effectiveCap = Math.min(90, cap);
        const expected = Math.min(s.defaultLots, Math.floor((availableMarginUsd * (effectiveCap / 100)) / mPerCt + 1e-9));
        assert.equal(res.approved, true, `${p.pair} ${s.label} cap=${cap}%`);
        assert.equal(res.effectiveContracts, expected, `${p.pair} ${s.label} cap=${cap}%`);
        assert.ok(res.effectiveContracts >= prevQty, `${p.pair} ${s.label} must be monotonic at cap=${cap}%`);
        if (cap === 120) {
          // 120% must be hard-capped to 90%
          const at90 = computeInstrumentAwareOrderSize({
            pair: p.pair,
            strategyMode: s.id,
            mode: 'PAPER',
            availableMarginUsd,
            availableEquityUsd: 100_000,
            markPrice: p.markPrice,
            slDistanceUsd: p.slDistance,
            atr14: p.atr14,
            leverage: 10,
            maxRiskPerTradePct: 1.0,
            maxMarginUtilPct: 90,
          });
          assert.equal(res.effectiveContracts, at90.effectiveContracts);
        }
        prevQty = res.effectiveContracts;
      }
    }
  }
});

test('Matrix 5: Leverage sweep (2x, 5x, 10x, 20x, 50x, 100x, 500x clamped to spec max) scales under fixed margin', () => {
  const leverages = [2, 5, 10, 20, 50, 100, 500] as const;

  for (const p of CORE_PAIRS) {
    const spec = PAIR_SPECS[p.pair];
    const notionalPerCt = p.markPrice * p.multiplier;
    // Fixed margin = 100% of 2 contracts notional (50% cap = 1 contract notional) -> at 2x=2 cts, 10x=10 cts, 100x=100 cts (capped at strategy default)
    const availableMarginUsd = notionalPerCt * 2.0;

    for (const s of STRATEGIES) {
      let prev = -1;
      for (const lev of leverages) {
        const effLev = Math.min(spec.maxLeverage, lev);
        const budget = availableMarginUsd * 0.5;
        const expected = Math.min(
          s.defaultLots,
          Math.floor((budget * effLev) / notionalPerCt + 1e-9)
        );
        const res = computeInstrumentAwareOrderSize({
          pair: p.pair,
          strategyMode: s.id,
          mode: 'PAPER',
          availableMarginUsd,
          availableEquityUsd: 500_000,
          markPrice: p.markPrice,
          slDistanceUsd: p.slDistance,
          atr14: p.atr14,
          leverage: lev,
          maxRiskPerTradePct: 1.0,
          maxMarginUtilPct: 50,
        });
        assert.equal(res.approved, true, `${p.pair} ${s.label} lev=${lev}`);
        assert.equal(res.effectiveContracts, expected, `${p.pair} ${s.label} lev=${lev}`);
        assert.equal(res.sizingAudit.leverage, effLev);
        assert.ok(res.effectiveContracts <= s.defaultLots);
        assert.ok(res.effectiveContracts >= prev);
        prev = res.effectiveContracts;
      }
    }
  }
});

test('Matrix 6: Zero, negative, NaN, and sub-min-contract margin reject cleanly with MARGIN_CAP across all 4 pairs x 4 strategies', () => {
  for (const p of CORE_PAIRS) {
    const mPerCt = marginPerCt(p.markPrice, p.multiplier, 10);
    const badMargins = [0, -100, Number.NaN, mPerCt * 0.5]; // 0.5 cts worth of margin under 50% cap = 0.25 cts < 1

    for (const s of STRATEGIES) {
      for (const marginVal of badMargins) {
        const res = computeInstrumentAwareOrderSize({
          pair: p.pair,
          strategyMode: s.id,
          mode: 'LIVE',
          availableMarginUsd: marginVal,
          availableEquityUsd: 100_000,
          markPrice: p.markPrice,
          slDistanceUsd: p.slDistance,
          atr14: p.atr14,
          leverage: 10,
          maxRiskPerTradePct: 1.0,
          maxMarginUtilPct: 50,
        });
        assert.equal(res.approved, false, `${p.pair} ${s.label} margin=${marginVal}`);
        assert.equal(res.effectiveContracts, 0);
        assert.equal(res.coinQty, 0);
        assert.equal(res.rejectionCode, 'MARGIN_CAP');
        assert.equal(res.minQtyViolatesMarginLimit, true);
        assert.equal(Number.isFinite(res.requiredMarginUsd), true);
        assert.equal(formatInstrumentSizingAuditEntry(res.sizingAudit).status, 'REJECTED');
      }
    }
  }
});

test('Matrix 7: Competing constraints (MARGIN vs RISK vs EXPOSURE vs LIQUIDITY) — tightest limit always wins across all 4 pairs x 4 strategies', () => {
  const leverage = 10;

  for (const p of CORE_PAIRS) {
    const notionalPerCt = p.markPrice * p.multiplier;
    const mPerCt = notionalPerCt / leverage;

    for (const s of STRATEGIES) {
      // 7a. MARGIN wins (15 cts), Risk permits > 100, Exposure permits 40, Liquidity permits 35
      const marginWins = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd: (mPerCt * 15.2) / 0.5,
        availableEquityUsd: 250_000,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
        existingExposureUsd: notionalPerCt * 60,
        maxPortfolioExposureUsd: notionalPerCt * 100,
        maxLiquidityContracts: 35,
      });
      assert.equal(marginWins.approved, true);
      assert.equal(marginWins.effectiveContracts, 15);
      assert.equal(marginWins.limitingFactor, 'MARGIN');

      // 7b. Mandatory safety hierarchy: tight riskBudget ALWAYS governs when tighter than margin (30)
      const riskEnforcedByDefault = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd: (mPerCt * 30.2) / 0.5,
        availableEquityUsd: Math.max(50, +(notionalPerCt * 10 * 1.1).toFixed(2)),
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance * 1.5,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
        existingExposureUsd: notionalPerCt * 60,
        maxPortfolioExposureUsd: notionalPerCt * 100,
        maxLiquidityContracts: 35,
      });
      if (riskEnforcedByDefault.approved) {
        assert.ok(riskEnforcedByDefault.effectiveContracts < 30);
        assert.equal(riskEnforcedByDefault.limitingFactor, 'RISK');
        assert.equal(riskEnforcedByDefault.effectiveContracts, riskEnforcedByDefault.riskContracts);
      } else {
        assert.equal(riskEnforcedByDefault.rejectionCode, 'RISK_CAP');
      }

      // 7b-optin. With explicit enforceRiskCap: true, RISK cap governs when tighter than margin (30)
      const riskWins = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd: (mPerCt * 30.2) / 0.5,
        availableEquityUsd: Math.max(50, +(notionalPerCt * 10 * 1.1).toFixed(2)),
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance * 1.5,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
        existingExposureUsd: notionalPerCt * 60,
        maxPortfolioExposureUsd: notionalPerCt * 100,
        maxLiquidityContracts: 35,
        enforceRiskCap: true,
      });
      if (riskWins.approved) {
        assert.ok(riskWins.effectiveContracts < 30);
        assert.equal(riskWins.limitingFactor, 'RISK');
        assert.equal(riskWins.effectiveContracts, riskWins.riskContracts);
      } else {
        assert.equal(riskWins.rejectionCode, 'RISK_CAP');
      }

      // 7c. EXPOSURE wins (8 cts), Margin permits 40, Risk permits > 100, Liquidity permits 35
      const exposureWins = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd: (mPerCt * 40.2) / 0.5,
        availableEquityUsd: 250_000,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
        existingExposureUsd: notionalPerCt * 92,
        maxPortfolioExposureUsd: notionalPerCt * 100,
        maxLiquidityContracts: 35,
      });
      assert.equal(exposureWins.approved, true);
      assert.equal(exposureWins.effectiveContracts, 8);
      assert.equal(exposureWins.limitingFactor, 'EXPOSURE');

      // 7d. LIQUIDITY wins (6 cts), Margin permits 40, Exposure permits 40, Risk permits > 100
      const liqWins = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd: (mPerCt * 40.2) / 0.5,
        availableEquityUsd: 250_000,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
        existingExposureUsd: notionalPerCt * 60,
        maxPortfolioExposureUsd: notionalPerCt * 100,
        maxLiquidityContracts: 6,
      });
      assert.equal(liqWins.approved, true);
      assert.equal(liqWins.effectiveContracts, 6);
      assert.equal(liqWins.limitingFactor, 'LIQUIDITY');
    }
  }
});

test('Matrix 8: Symbol alias parity (BTCUSDT==BTCUSD, ETHUSDT==ETHUSD, SOLUSDT==SOLUSD, XRPUSDT==XRPUSD) under tight margin', () => {
  for (const p of CORE_PAIRS) {
    const mPerCt = marginPerCt(p.markPrice, p.multiplier, 10);
    const availableMarginUsd = (mPerCt * 18.4) / 0.5;

    for (const s of STRATEGIES) {
      const canonicalRes = computeAutoRiskMarginContracts({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd,
        availableEquityUsd: 100_000,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage: 10,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
      });
      const aliasRes = computeAutoRiskMarginContracts({
        pair: p.alias,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd,
        availableEquityUsd: 100_000,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage: 10,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
      });
      assert.equal(canonicalRes.effectiveContracts, 18);
      assert.equal(aliasRes.effectiveContracts, canonicalRes.effectiveContracts);
      assert.equal(aliasRes.pair, canonicalRes.pair);
      assert.equal(aliasRes.contractSize, canonicalRes.contractSize);
      assert.equal(aliasRes.coinQty, canonicalRes.coinQty);
      assert.equal(aliasRes.limitingFactor, canonicalRes.limitingFactor);
      assert.equal(aliasRes.sizingAudit?.exchangeInstrumentId, p.productId);
    }
  }
});

test('Matrix 9: Adaptive layer (computeAdaptiveStrategyPositionSize) enforces margin cap, never upsizes, preserves target validation & Paper/Live isolation', () => {
  for (const p of CORE_PAIRS) {
    const mPerCt = marginPerCt(p.markPrice, p.multiplier, 10);

    for (const s of STRATEGIES) {
      const profile = STRATEGY_ADAPTIVE_SIZING_PROFILES[s.adaptiveKey];
      assert.ok(profile);

      // 9a. Tight margin with strategy default base: uses unified 50% margin cap & never upsizes to chase USD target
      const marginCapBudget = mPerCt * 20.4;
      const constrained = computeAdaptiveStrategyPositionSize({
        strategyType: s.id,
        strategyMode: s.id,
        defaultFixedContracts: s.defaultLots,
        symbol: p.pair,
        side: 'LONG',
        mode: 'PAPER',
        entryPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr: p.atr14,
        leverage: 10,
        availableMarginUsd: marginCapBudget / 0.5,
        availableEquityUsd: 100_000,
        maxRiskPerTradePct: 1.0,
      });
      assert.equal(constrained.mode, 'PAPER');
      assert.equal(constrained.sizing.effectiveContracts, 20, `${p.pair} ${s.label} adaptive tight margin`);
      assert.equal(constrained.sizing.limitingFactor, 'MARGIN');
      assert.equal(constrained.targetValidation.contracts, 20, `${p.pair} ${s.label} must never upsize`);
      if (!constrained.approved) {
        assert.equal(constrained.decision, 'SKIP_TRADE');
        assert.equal(constrained.skipReasonCode, 'TARGET_INFEASIBLE');
        assert.equal(constrained.approvedContracts, 0);
      } else {
        assert.equal(constrained.approvedContracts, 20);
        assert.ok(constrained.summaryLine.startsWith('[PAPER]'));
      }

      // 9b. Sub-1-ct margin rejects immediately with MARGIN_CAP (takes precedence over TARGET_INFEASIBLE)
      const rejected = computeAdaptiveStrategyPositionSize({
        strategyType: s.id,
        strategyMode: s.id,
        defaultFixedContracts: s.defaultLots,
        symbol: p.pair,
        side: 'SHORT',
        mode: 'LIVE',
        entryPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr: p.atr14,
        leverage: 10,
        availableMarginUsd: mPerCt * 0.5,
        availableEquityUsd: 100_000,
        maxRiskPerTradePct: 1.0,
      });
      assert.equal(rejected.mode, 'LIVE');
      assert.equal(rejected.approved, false);
      assert.equal(rejected.decision, 'SKIP_TRADE');
      assert.equal(rejected.skipReasonCode, 'MARGIN_CAP');
      assert.equal(rejected.approvedContracts, 0);
      assert.ok(rejected.summaryLine.startsWith('[LIVE]'));

      // 9c. Paper vs Live strict isolation: ample Paper margin vs tight Live margin on identical pair/strategy
      const paperFull = computeAdaptiveStrategyPositionSize({
        strategyType: s.id,
        strategyMode: s.id,
        defaultFixedContracts: s.defaultLots,
        symbol: p.pair,
        side: 'LONG',
        mode: 'PAPER',
        entryPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr: p.atr14,
        leverage: 10,
        availableMarginUsd: 100_000,
        availableEquityUsd: 100_000,
        maxRiskPerTradePct: 1.0,
      });
      const liveTight = computeAdaptiveStrategyPositionSize({
        strategyType: s.id,
        strategyMode: s.id,
        defaultFixedContracts: s.defaultLots,
        symbol: p.pair,
        side: 'LONG',
        mode: 'LIVE',
        entryPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr: p.atr14,
        leverage: 10,
        availableMarginUsd: (mPerCt * 10.2) / 0.5,
        availableEquityUsd: 100_000,
        maxRiskPerTradePct: 1.0,
      });
      assert.equal(paperFull.mode, 'PAPER');
      assert.equal(liveTight.mode, 'LIVE');
      assert.equal(paperFull.sizing.effectiveContracts, s.defaultLots);
      assert.equal(liveTight.sizing.effectiveContracts, 10);
      assert.ok(paperFull.sizing.effectiveContracts > liveTight.sizing.effectiveContracts);
    }
  }
});

test('Matrix 10: computeDynamicAtrSlAndContracts respects pair multipliers & anti-whipsaw SL floors across BTC, ETH, SOL, XRP', () => {
  for (const p of CORE_PAIRS) {
    const dynLong = computeDynamicAtrSlAndContracts({
      entryPrice: p.markPrice,
      side: 'LONG',
      atr5m: p.atr14,
      symbol: p.pair,
      riskBudgetUsd: 15,
      walletBalanceUsd: 10_000,
      leverage: 10,
    });
    assert.equal(dynLong.contractValue, p.multiplier);
    assert.ok(dynLong.stopLoss < p.markPrice);
    assert.ok(dynLong.slDistance > 0);
    assert.ok(dynLong.contracts >= 1);
    assert.equal(dynLong.coinSize, +(dynLong.contracts * p.multiplier).toFixed(8));

    const dynShort = computeDynamicAtrSlAndContracts({
      entryPrice: p.markPrice,
      side: 'SHORT',
      atr5m: p.atr14,
      symbol: p.pair,
      riskBudgetUsd: 15,
      walletBalanceUsd: 10_000,
      leverage: 10,
    });
    assert.ok(dynShort.stopLoss > p.markPrice);
    assert.equal(dynShort.contracts, dynLong.contracts);
  }
});

test('Matrix 11: All-4-strategies exact-boundary margin test (margin allows exactly defaultLots vs defaultLots - 1)', () => {
  for (const p of CORE_PAIRS) {
    const mPerCt = marginPerCt(p.markPrice, p.multiplier, 10);

    for (const s of STRATEGIES) {
      // Exact boundary: 50% margin cap === defaultLots * marginPerCt (+ tiny epsilon for float precision)
      const exactRes = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd: (s.defaultLots * mPerCt + 1e-6) / 0.5,
        availableEquityUsd: 500_000,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage: 10,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
      });
      assert.equal(exactRes.approved, true, `${p.pair} ${s.label} exact boundary`);
      assert.equal(exactRes.effectiveContracts, s.defaultLots);
      assert.equal(exactRes.wasSafetyClamped, false);

      // 1 cent short of defaultLots (guaranteed < defaultLots)
      const oneShortRes = computeInstrumentAwareOrderSize({
        pair: p.pair,
        strategyMode: s.id,
        mode: 'PAPER',
        availableMarginUsd: ((s.defaultLots - 0.5) * mPerCt) / 0.5,
        availableEquityUsd: 500_000,
        markPrice: p.markPrice,
        slDistanceUsd: p.slDistance,
        atr14: p.atr14,
        leverage: 10,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
      });
      assert.equal(oneShortRes.approved, true, `${p.pair} ${s.label} just below boundary`);
      assert.equal(oneShortRes.effectiveContracts, s.defaultLots - 1);
      assert.equal(oneShortRes.wasSafetyClamped, true);
      assert.equal(oneShortRes.limitingFactor, 'MARGIN');
    }
  }
});
