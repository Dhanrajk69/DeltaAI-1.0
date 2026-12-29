import type {
  ExchangeSlStatus,
  GlobalMarketOpportunity,
  GlobalMarketScannerResult,
  PositionIssueBucket,
  PositionValidationBatchResponse,
  PositionValidationReport,
  PositionValidationStatus,
  StrategyCheckItem,
  StrategyCompatibilityRow,
} from '../types/copilotIntelligence';
import {
  computeClosed15mMtfTrend,
  computeClosed1hEma20Slope,
  computeClosed1hEma50Trend,
  computeClosed5mEmaAtr,
  computeClosed5mEmaCrossover,
  computeClosed5mVolumeRatio,
  computeClosedAdx14,
} from '../utils/profitLadderIndicators';
import { computeRsiSeries, type OhlcCandle } from '../utils/aiMatrixEngine';
import { analyzeMarketStructure } from '../utils/priceActionEngine';
import { detectFairValueGaps } from '../utils/fvgDetector';
import { detectCandleRangeTheorySweeps } from '../utils/crtDetector';
import { computeCamarillaLevels } from '../utils/camarillaUtils';
import {
  getPairSpec,
  computePairCoinQty,
  isTier1WhitelistedPerp,
  MAX_AUTO_PERP_SPREAD_PCT,
} from '../utils/pairSpecs';
import {
  STRATEGY_CONTEXT_PROFILES,
  MICRO_15_RISK_RULES,
  CAMARILLA_SNAPBACK_PARAMS,
  OPTIONS_LAB_CONTEXT,
  normalizeStrategyContextId,
} from '../utils/strategyContext';
import { parseOptionSymbolExpiryUtcMs } from '../utils/optionsExpiryUtils';
import { resolveOptionContractValue } from '../utils/optionPnlSanitizer';
import { evaluatePaSniper25 } from '../utils/paSniperEngine';

export interface RawCopilotPositionInput {
  id?: string;
  symbol: string;
  rawSymbol?: string;
  product_symbol?: string;
  contract_type?: string;
  mode: 'LIVE' | 'PAPER';
  side: 'LONG' | 'SHORT';
  contracts?: number;
  size?: number;
  entryPrice: number;
  markPrice?: number;
  stopLoss?: number | null;
  activeStopLoss?: number | null;
  initialStopLoss?: number | null;
  exchangeStopLoss?: number | null;
  activeStopOrderId?: string | null;
  exchangeSyncStatus?: string | null;
  takeProfit?: number | null;
  profitLadderStage?: number | null;
  unrealizedPnl?: number | null;
  fees?: number | null;
  realized_funding?: number | null;
  liquidationPrice?: number | null;
  ownerStrategyId?: string | null;
  strategy?: string | null;
  signalId?: string | null;
  entryReason?: string | null;
  openedAt?: number | null;
}

export interface CandleFetchResult {
  source: string;
  candles: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>;
}

export type FetchCandlesFn = (
  symbol: string,
  timeframe: '5m' | '15m' | '1h' | '4h'
) => Promise<CandleFetchResult>;

export interface CopilotTradingEvalContext {
  mode: 'LIVE' | 'PAPER';
  positions: RawCopilotPositionInput[];
  markets: Record<string, any>;
  fetchCandles: FetchCandlesFn;
  controlState?: Record<string, any> | null;
  maxDataAgeMs?: number;
}

const DEFAULT_SCAN_INSTRUMENTS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'XRPUSDT',
  'AVAXUSD',
  'DOGEUSD',
  'PAXGUSD',
];

const DEFAULT_MAX_DATA_AGE_MS = 120_000;

function toCanonical(sym: string): string {
  const clean = String(sym || '').trim().toUpperCase();
  if (clean.endsWith('USD') && !clean.endsWith('USDT') && clean.length >= 6) {
    return `${clean.slice(0, -3)}USDT`;
  }
  return clean;
}

function findMarketForSymbol(markets: Record<string, any>, rawSymbol: string): any | null {
  const upper = String(rawSymbol || '').trim().toUpperCase();
  if (!upper) return null;
  if (markets[upper]) return markets[upper];
  const canonical = toCanonical(upper);
  if (markets[canonical]) return markets[canonical];
  if (upper.endsWith('USDT')) {
    const usd = `${upper.slice(0, -4)}USD`;
    if (markets[usd]) return markets[usd];
  }
  return null;
}

function isOptionPosition(pos: RawCopilotPositionInput): boolean {
  const ctype = String(pos.contract_type || '').toLowerCase();
  const rawSym = String(pos.rawSymbol || pos.product_symbol || pos.symbol || '').toUpperCase();
  return (
    ctype === 'call_options' ||
    ctype === 'put_options' ||
    rawSym.startsWith('C-') ||
    rawSym.startsWith('P-')
  );
}

function isSyntheticSource(source: string): boolean {
  return /synthetic/i.test(String(source || ''));
}

function toOhlc(
  candles: CandleFetchResult['candles']
): OhlcCandle[] {
  return candles.map((c) => ({
    time: c.time > 1e12 ? Math.floor(c.time / 1000) : c.time,
    open: Number(c.open || 0),
    high: Number(c.high || 0),
    low: Number(c.low || 0),
    close: Number(c.close || 0),
    volume: Number(c.volume || 0),
  }));
}

interface MtfAnalysisBundle {
  symbol: string;
  markPrice: number;
  lastTickMs: number | null;
  dataAgeMs: number | null;
  spreadPct: number | null;
  fundingRatePct: number | null;
  openInterestUsd: number | null;
  volume24hUsd: number | null;
  hasRealCandles5m: boolean;
  hasRealCandles15m: boolean;
  hasRealCandles1h: boolean;
  hasRealCandles4h: boolean;
  candles5m: OhlcCandle[];
  candles15m: OhlcCandle[];
  candles1h: OhlcCandle[];
  candles4h: OhlcCandle[];
  latestCandleTsMs: number | null;
  ema5m: ReturnType<typeof computeClosed5mEmaAtr>;
  emaCross5m: ReturnType<typeof computeClosed5mEmaCrossover>;
  rsi5m: number | null;
  volRatio5m: ReturnType<typeof computeClosed5mVolumeRatio>;
  mtf15m: ReturnType<typeof computeClosed15mMtfTrend>;
  adx15m: ReturnType<typeof computeClosedAdx14>;
  adx1h: ReturnType<typeof computeClosedAdx14>;
  ema50_1h: ReturnType<typeof computeClosed1hEma50Trend>;
  ema20Slope_1h: ReturnType<typeof computeClosed1hEma20Slope>;
  ema20Slope_4h: ReturnType<typeof computeClosed1hEma20Slope>;
  structure5m: ReturnType<typeof analyzeMarketStructure>;
  structure15m: ReturnType<typeof analyzeMarketStructure>;
  crt1h: ReturnType<typeof detectCandleRangeTheorySweeps>;
  fvgs15m: ReturnType<typeof detectFairValueGaps>;
  fvgs5m: ReturnType<typeof detectFairValueGaps>;
  camarilla: ReturnType<typeof computeCamarillaLevels>['camarilla'] | null;
  atrPct5m: number | null;
}

async function analyzeSymbolMtf(
  rawSymbol: string,
  markets: Record<string, any>,
  fetchCandles: FetchCandlesFn,
  nowMs: number
): Promise<MtfAnalysisBundle | null> {
  const mkt = findMarketForSymbol(markets, rawSymbol);
  const symbol = toCanonical(rawSymbol);
  const markPrice = Number(mkt?.markPrice || mkt?.close || 0);
  const lastTickMs =
    typeof mkt?.lastTickAt === 'number' && mkt.lastTickAt > 0
      ? mkt.lastTickAt
      : typeof mkt?.timestamp === 'number' && mkt.timestamp > 0
      ? mkt.timestamp
      : null;

  const [res5m, res15m, res1h, res4h] = await Promise.all([
    fetchCandles(symbol, '5m').catch(() => ({ source: 'error', candles: [] })),
    fetchCandles(symbol, '15m').catch(() => ({ source: 'error', candles: [] })),
    fetchCandles(symbol, '1h').catch(() => ({ source: 'error', candles: [] })),
    fetchCandles(symbol, '4h').catch(() => ({ source: 'error', candles: [] })),
  ]);

  const hasRealCandles5m = !isSyntheticSource(res5m.source) && res5m.candles.length >= 25;
  const hasRealCandles15m = !isSyntheticSource(res15m.source) && res15m.candles.length >= 20;
  const hasRealCandles1h = !isSyntheticSource(res1h.source) && res1h.candles.length >= 26;
  const hasRealCandles4h = !isSyntheticSource(res4h.source) && res4h.candles.length >= 22;

  const candles5m = hasRealCandles5m ? toOhlc(res5m.candles) : [];
  const candles15m = hasRealCandles15m ? toOhlc(res15m.candles) : [];
  const candles1h = hasRealCandles1h ? toOhlc(res1h.candles) : [];
  const candles4h = hasRealCandles4h ? toOhlc(res4h.candles) : [];

  const last5mBar = candles5m.length > 0 ? candles5m[candles5m.length - 1] : null;
  const effectiveMark = markPrice > 0 ? markPrice : last5mBar?.close || 0;
  if (effectiveMark <= 0) {
    return null;
  }

  const ema5m = computeClosed5mEmaAtr(candles5m);
  const emaCross5m = computeClosed5mEmaCrossover(candles5m);
  const rsiArr = candles5m.length >= 16 ? computeRsiSeries(candles5m.map((c) => c.close), 14) : [];
  const rsiLast = rsiArr.length > 0 ? rsiArr[rsiArr.length - 1] : NaN;
  const rsi5m = Number.isFinite(rsiLast) ? +rsiLast.toFixed(1) : null;
  const volRatio5m = computeClosed5mVolumeRatio(candles5m);
  const mtf15m = computeClosed15mMtfTrend(candles15m);
  const adx15m = computeClosedAdx14(candles15m.length >= 20 ? candles15m : candles5m);
  const adx1h = computeClosedAdx14(candles1h);
  const ema50_1h = computeClosed1hEma50Trend(candles1h);
  const ema20Slope_1h = computeClosed1hEma20Slope(candles1h);
  const ema20Slope_4h = computeClosed1hEma20Slope(candles4h);
  const structure5m = analyzeMarketStructure(candles5m, { useLastClosedBar: true });
  const structure15m = analyzeMarketStructure(candles15m, { useLastClosedBar: true });
  const crt1h = detectCandleRangeTheorySweeps(
    candles1h.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }))
  );
  const fvgs15m = detectFairValueGaps(
    candles15m.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }))
  );
  const fvgs5m = detectFairValueGaps(
    candles5m.map((c) => ({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume,
    }))
  );

  let camarilla: ReturnType<typeof computeCamarillaLevels>['camarilla'] | null = null;
  if (candles5m.length >= 10) {
    try {
      const dummyMarket: any = {
        symbol,
        markPrice: effectiveMark,
        high24h: Number(mkt?.high24h || effectiveMark),
        low24h: Number(mkt?.low24h || effectiveMark),
        close24h: effectiveMark,
      };
      camarilla = computeCamarillaLevels(dummyMarket, 'LONG', '5m', candles5m).camarilla;
    } catch {
      camarilla = null;
    }
  }

  const bestBid = Number(mkt?.bestBid || 0);
  const bestAsk = Number(mkt?.bestAsk || 0);
  const mid = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
  const spreadPct = mid > 0 && bestAsk >= bestBid ? +(((bestAsk - bestBid) / mid) * 100).toFixed(4) : null;

  const dataAgeMs = lastTickMs !== null ? Math.max(0, nowMs - lastTickMs) : null;
  const latestCandleTsMs = last5mBar ? last5mBar.time * 1000 : null;
  const atrPct5m =
    ema5m.isValid && ema5m.atr5m > 0 && effectiveMark > 0
      ? +((ema5m.atr5m / effectiveMark) * 100).toFixed(3)
      : null;

  return {
    symbol,
    markPrice: effectiveMark,
    lastTickMs,
    dataAgeMs,
    spreadPct,
    fundingRatePct: typeof mkt?.fundingRate === 'number' ? Number(mkt.fundingRate) : null,
    openInterestUsd: typeof mkt?.openInterestUsd === 'number' ? Number(mkt.openInterestUsd) : null,
    volume24hUsd: typeof mkt?.volume24hUsd === 'number' ? Number(mkt.volume24hUsd) : null,
    hasRealCandles5m,
    hasRealCandles15m,
    hasRealCandles1h,
    hasRealCandles4h,
    candles5m,
    candles15m,
    candles1h,
    candles4h,
    latestCandleTsMs,
    ema5m,
    emaCross5m,
    rsi5m,
    volRatio5m,
    mtf15m,
    adx15m,
    adx1h,
    ema50_1h,
    ema20Slope_1h,
    ema20Slope_4h,
    structure5m,
    structure15m,
    crt1h,
    fvgs15m,
    fvgs5m,
    camarilla,
    atrPct5m,
  };
}

function getStrategyDisplayName(strategyId: string, isOption: boolean): string {
  if (isOption || strategyId === 'OPTIONS_LAB') {
    return 'Options Lab';
  }
  const normalized = normalizeStrategyContextId(strategyId);
  if (normalized === 'EMA_9_21_MOMENTUM_5M') return '$15 Micro Scalper';
  if (normalized === 'PA_SNIPER_25') return '$25 PA SNIPER';
  if (normalized === 'CAMARILLA_SNAPBACK_25') return '$25 Snapback';
  if (normalized === 'SMC_FVG_SWEEP') return 'SMC FVG Sweep';
  return '$50 Swing';
}

function resolveStrategyOriginLabel(pos: RawCopilotPositionInput, strategyName: string): string {
  if (pos.entryReason && pos.entryReason.trim()) return pos.entryReason.trim();
  const strat = String(pos.ownerStrategyId || pos.strategy || '').trim();
  if (strat) return `Opened under preserved strategy ownership: ${strategyName} (${strat})`;
  return `Opened under inferred strategy ownership: ${strategyName}`;
}

export async function evaluateOpenPositionsValidation(
  ctx: CopilotTradingEvalContext
): Promise<PositionValidationBatchResponse> {
  const nowMs = Date.now();
  const maxDataAgeMs = ctx.maxDataAgeMs ?? DEFAULT_MAX_DATA_AGE_MS;
  const scopedPositions = (Array.isArray(ctx.positions) ? ctx.positions : []).filter(
    (p) => p && (p.mode || 'PAPER') === ctx.mode && Math.abs(Number(p.contracts ?? p.size ?? 0)) > 0
  );

  // Deduplicate candle fetches per underlying symbol
  const bundleCache = new Map<string, MtfAnalysisBundle | null>();
  const getBundle = async (rawSymbol: string): Promise<MtfAnalysisBundle | null> => {
    const clean = toCanonical(rawSymbol);
    // For option contracts like C-BTC-95000-271226, analyze underlying BTCUSDT
    const optMatch = clean.match(/^[CP]-([A-Z0-9]+)-/);
    const underlyingSym = optMatch ? `${optMatch[1]}USDT` : clean;
    if (bundleCache.has(underlyingSym)) {
      return bundleCache.get(underlyingSym) ?? null;
    }
    const res = await analyzeSymbolMtf(underlyingSym, ctx.markets || {}, ctx.fetchCandles, nowMs);
    bundleCache.set(underlyingSym, res);
    return res;
  };

  const reports: PositionValidationReport[] = [];

  for (const pos of scopedPositions) {
    const isOpt = isOptionPosition(pos);
    const rawSymbol = String(pos.rawSymbol || pos.product_symbol || pos.symbol || '').toUpperCase();
    const canonicalSymbol = toCanonical(pos.symbol || rawSymbol);
    const rawStrategyId = pos.ownerStrategyId || pos.strategy || (isOpt ? 'OPTIONS_LAB' : 'UNIFIED_MTF_PULLBACK');
    const ownerStrategyId = isOpt ? 'OPTIONS_LAB' : normalizeStrategyContextId(rawStrategyId);
    const strategyName = getStrategyDisplayName(ownerStrategyId, isOpt);
    const bundle = await getBundle(rawSymbol);

    const contracts = Math.abs(Number(pos.contracts ?? pos.size ?? 0));
    const entryPrice = Number(pos.entryPrice || 0);
    const markFromPos = typeof pos.markPrice === 'number' && pos.markPrice > 0 ? pos.markPrice : null;
    const currentPrice = markFromPos ?? (isOpt ? null : bundle?.markPrice ?? null);
    const initialStopLoss =
      typeof pos.initialStopLoss === 'number' && pos.initialStopLoss > 0 ? pos.initialStopLoss : null;
    const activeStopLoss =
      typeof (pos.activeStopLoss ?? pos.stopLoss) === 'number' && Number(pos.activeStopLoss ?? pos.stopLoss) > 0
        ? Number(pos.activeStopLoss ?? pos.stopLoss)
        : null;
    const exchangeStopLoss =
      typeof pos.exchangeStopLoss === 'number' && pos.exchangeStopLoss > 0 ? pos.exchangeStopLoss : null;

    // P&L consistency math
    const spec = getPairSpec(canonicalSymbol);
    const contractVal = isOpt
      ? resolveOptionContractValue(rawSymbol)
      : spec.contractSize || 0.001;
    const coinQty = isOpt
      ? contracts * contractVal
      : computePairCoinQty(contracts, canonicalSymbol);
    const sign = pos.side === 'LONG' ? 1 : -1;
    const expectedUnrealizedPnlUsd =
      currentPrice !== null && entryPrice > 0
        ? +((currentPrice - entryPrice) * coinQty * sign).toFixed(4)
        : null;
    const reportedUnrealizedPnlUsd =
      typeof pos.unrealizedPnl === 'number' && Number.isFinite(pos.unrealizedPnl)
        ? +pos.unrealizedPnl.toFixed(4)
        : null;

    const pnlConsistent =
      expectedUnrealizedPnlUsd !== null && reportedUnrealizedPnlUsd !== null
        ? Math.abs(expectedUnrealizedPnlUsd - reportedUnrealizedPnlUsd) <=
          Math.max(2.0, Math.abs(expectedUnrealizedPnlUsd) * 0.25)
        : null;

    // Exchange SL & sync validation
    let exchangeSlExists = Boolean(exchangeStopLoss || pos.activeStopOrderId);
    let exchangeSlStatus: ExchangeSlStatus = 'UNVERIFIED';
    let appVsExchangeSlDiffPct: number | null = null;

    if (isOpt) {
      exchangeSlExists = false;
      exchangeSlStatus = 'NOT_APPLICABLE_OPTIONS';
    } else if (pos.mode === 'PAPER') {
      exchangeSlExists = activeStopLoss !== null;
      exchangeSlStatus = activeStopLoss !== null ? 'VERIFIED' : 'MISSING';
    } else {
      if (!exchangeStopLoss && !pos.activeStopOrderId) {
        exchangeSlStatus = 'MISSING';
      } else if (activeStopLoss && exchangeStopLoss) {
        appVsExchangeSlDiffPct = +((Math.abs(activeStopLoss - exchangeStopLoss) / activeStopLoss) * 100).toFixed(3);
        exchangeSlStatus = appVsExchangeSlDiffPct <= 0.35 ? 'VERIFIED' : 'MISMATCH';
      } else {
        exchangeSlStatus = 'VERIFIED';
      }
    }

    const liquidationPrice =
      typeof pos.liquidationPrice === 'number' && pos.liquidationPrice > 0 ? pos.liquidationPrice : null;
    const distanceToLiquidationPct =
      liquidationPrice && currentPrice
        ? +((Math.abs(currentPrice - liquidationPrice) / currentPrice) * 100).toFixed(2)
        : null;

    // MTF & structure descriptions
    const trend4h = bundle?.hasRealCandles4h && bundle.ema20Slope_4h.isValid
      ? `${bundle.ema20Slope_4h.direction} (EMA20 slope ${bundle.ema20Slope_4h.slopePct >= 0 ? '+' : ''}${bundle.ema20Slope_4h.slopePct}%)`
      : 'UNAVAILABLE (no verified 4H candle history)';
    const trend1h = bundle?.hasRealCandles1h && bundle.ema50_1h.isValid
      ? `${bundle.ema50_1h.direction} (Close $${bundle.ema50_1h.close1h} vs EMA50 $${bundle.ema50_1h.ema50_1h})`
      : bundle?.hasRealCandles1h && bundle.ema20Slope_1h.isValid
      ? `${bundle.ema20Slope_1h.direction} (1H EMA20 slope ${bundle.ema20Slope_1h.slopePct}%)`
      : 'UNAVAILABLE (no verified 1H candle history)';
    const structure15m = bundle?.hasRealCandles15m && bundle.mtf15m.isValid
      ? `${bundle.mtf15m.reason} | ADX ${bundle.adx15m.adx14.toFixed(1)}`
      : 'UNAVAILABLE (no verified 15M candle history)';
    const structure5m = bundle?.hasRealCandles5m && bundle.ema5m.isValid
      ? `Close $${bundle.ema5m.closedClose} | EMA9 $${bundle.ema5m.ema9} vs EMA21 $${bundle.ema5m.ema21}${bundle.rsi5m !== null ? ` | RSI ${bundle.rsi5m}` : ''}`
      : 'UNAVAILABLE (no verified 5M candle history)';
    const bosChoch = bundle?.hasRealCandles15m
      ? `15m: ${bundle.structure15m.lastStructureEvent} (${bundle.structure15m.trendBias}) · 5m: ${bundle.structure5m.lastStructureEvent}`
      : 'UNAVAILABLE';
    const liquiditySweep = bundle?.hasRealCandles1h
      ? bundle.crt1h.activeEvent
        ? `${bundle.crt1h.activeEvent.type} (${bundle.crt1h.activeEvent.status}, inv $${bundle.crt1h.activeEvent.invalidationPrice}, ${bundle.crt1h.activeEvent.barsRemaining} bars left)`
        : bundle.crt1h.biasLabel
      : 'UNAVAILABLE';

    const relevantFvgs15m = (bundle?.fvgs15m || []).filter((f) => f.status !== 'FULLY_MITIGATED');
    const alignedFvgs = relevantFvgs15m.filter((f) =>
      pos.side === 'LONG' ? f.type === 'BULLISH' : f.type === 'BEARISH'
    );
    const fvgStatus = !bundle?.hasRealCandles15m
      ? 'UNAVAILABLE'
      : alignedFvgs.length > 0
      ? `${alignedFvgs.length} active aligned FVG(s), latest ${alignedFvgs[alignedFvgs.length - 1].bottom.toFixed(2)}–${alignedFvgs[alignedFvgs.length - 1].top.toFixed(2)} (${alignedFvgs[alignedFvgs.length - 1].status}, ${alignedFvgs[alignedFvgs.length - 1].mitigationPct}% mitigated)`
      : `No unmitigated ${pos.side === 'LONG' ? 'bullish' : 'bearish'} 15m FVG currently intact`;

    const dataFreshnessMs = isOpt ? null : bundle?.dataAgeMs ?? null;
    const isDataUnavailable =
      currentPrice === null ||
      entryPrice <= 0 ||
      (!isOpt && (bundle === null || !bundle.hasRealCandles5m || (dataFreshnessMs !== null && dataFreshnessMs > maxDataAgeMs)));

    const supportingEvidence: string[] = [];
    const deteriorationReasons: string[] = [];
    const recommendations: string[] = [];
    const strategyChecklist: StrategyCheckItem[] = [];

    let status: PositionValidationStatus = 'VALID';
    let primaryIssueCategory: PositionIssueBucket = 'NONE';
    let thesisValid: boolean | null = true;
    let invalidationLevel: number | null = activeStopLoss;

    if (isDataUnavailable) {
      status = 'DATA_UNAVAILABLE';
      primaryIssueCategory = 'DATA_SYNCHRONIZATION_FAILURE';
      thesisValid = null;
      deteriorationReasons.push(
        currentPrice === null
          ? 'Current mark price is unavailable for this contract.'
          : bundle === null || !bundle.hasRealCandles5m
          ? 'Verified real exchange candlesticks are currently unavailable; refusing to fabricate thesis checks.'
          : `Market data is stale (${Math.round((dataFreshnessMs || 0) / 1000)}s old > ${Math.round(maxDataAgeMs / 1000)}s threshold).`
      );
      recommendations.push('Verify WebSocket market feed and Delta Exchange candle synchronization before relying on technical thesis checks.');
    } else if (isOpt) {
      // Strategy-specific Options Lab validation rules
      const expiryMs = parseOptionSymbolExpiryUtcMs(rawSymbol);
      const hoursLeft = expiryMs ? +((expiryMs - nowMs) / 3_600_000).toFixed(1) : null;
      const dteCheckPass = hoursLeft === null ? null : hoursLeft > 2;
      strategyChecklist.push({
        label: 'Options Lab Expiry Horizon',
        passed: dteCheckPass,
        detail: hoursLeft !== null ? `${hoursLeft}h remaining to UTC settlement` : 'Expiry timestamp not parsed from symbol',
      });
      strategyChecklist.push({
        label: 'Defined-Risk Protocol (SL: NONE)',
        passed: true,
        detail: `Options Lab defined-risk management active (${OPTIONS_LAB_CONTEXT.profitTargetPct}% basket target)`,
      });
      strategyChecklist.push({
        label: 'P&L Calculation Consistency',
        passed: pnlConsistent,
        detail:
          expectedUnrealizedPnlUsd !== null && reportedUnrealizedPnlUsd !== null
            ? `Reported $${reportedUnrealizedPnlUsd} vs expected $${expectedUnrealizedPnlUsd}`
            : 'Insufficient mark/P&L data to cross-check',
      });

      if (pnlConsistent === false) {
        status = 'NEEDS_ATTENTION';
        primaryIssueCategory = 'DATA_SYNCHRONIZATION_FAILURE';
        deteriorationReasons.push('Reported unrealized P&L diverges significantly from mark-to-entry expected calculation.');
        recommendations.push('Inspect Options Lab mark price vs executable bid/ask liquidity and position sizing.');
      } else if (hoursLeft !== null && hoursLeft <= 2) {
        status = 'VALID_BUT_WEAKENING';
        primaryIssueCategory = 'ORDINARY_VOLATILITY';
        deteriorationReasons.push(`Close to option settlement (${hoursLeft}h left): gamma sensitivity elevated.`);
        recommendations.push('Review option leg payoff and expiry settlement conditions.');
      } else {
        supportingEvidence.push(`Options contract priced at $${currentPrice}; strategy ownership locked to Options Lab.`);
        recommendations.push('Continue monitoring leg Greeks, bid-ask spread, and Options Lab profit target.');
      }
    } else if (bundle) {
      // PERPETUAL STRATEGY-SPECIFIC CHECKLISTS
      const isLong = pos.side === 'LONG';
      const adverseSlBreached =
        activeStopLoss !== null &&
        ((isLong && currentPrice! <= activeStopLoss) || (!isLong && currentPrice! >= activeStopLoss));

      if (ownerStrategyId === 'EMA_9_21_MOMENTUM_5M') {
        const emaAligned = isLong
          ? bundle.ema5m.ema9 > bundle.ema5m.ema21
          : bundle.ema5m.ema9 < bundle.ema5m.ema21;
        const oppCrossExit = isLong
          ? bundle.emaCross5m.oppositeLongCrossExit
          : bundle.emaCross5m.oppositeShortCrossExit;
        const htfSupportive = bundle.hasRealCandles1h && bundle.ema50_1h.isValid
          ? isLong ? bundle.ema50_1h.longAllowed : bundle.ema50_1h.shortAllowed
          : null;

        strategyChecklist.push({
          label: '$15 Micro · 5M EMA 9/21 Alignment',
          passed: bundle.ema5m.isValid ? emaAligned && !oppCrossExit : null,
          detail: oppCrossExit
            ? `Opposite 5M EMA 9/21 cross detected (EMA9 $${bundle.ema5m.ema9} vs EMA21 $${bundle.ema5m.ema21})`
            : `EMA9 $${bundle.ema5m.ema9} vs EMA21 $${bundle.ema5m.ema21}`,
        });
        strategyChecklist.push({
          label: '$15 Micro · 5M RSI Exhaustion Check',
          passed: bundle.rsi5m !== null ? (isLong ? bundle.rsi5m <= MICRO_15_RISK_RULES.microLongMaxRsi : bundle.rsi5m >= MICRO_15_RISK_RULES.microShortMinRsi) : null,
          detail: bundle.rsi5m !== null ? `5M RSI(14) = ${bundle.rsi5m}` : 'RSI unavailable',
        });
        strategyChecklist.push({
          label: '1H Macro Context (Advisory)',
          passed: htfSupportive,
          detail: trend1h,
        });

        if (oppCrossExit) {
          thesisValid = false;
          status = 'INVALIDATED';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(
            `$15 Micro exit condition triggered: closed 5M EMA 9/21 crossed against ${pos.side} thesis.`
          );
          recommendations.push('Review the current thesis immediately — opposite 5M EMA 9/21 cross has confirmed.');
        } else if (!emaAligned) {
          status = 'VALID_BUT_WEAKENING';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(`5M EMA 9 ($${bundle.ema5m.ema9}) lost clean momentum separation over EMA 21 ($${bundle.ema5m.ema21}).`);
        } else {
          supportingEvidence.push(`5M EMA 9/21 remains aligned with ${pos.side} direction.`);
        }
      } else if (ownerStrategyId === 'PA_SNIPER_25') {
        const paEval = evaluatePaSniper25({
          symbol: canonicalSymbol,
          candles4h: bundle.candles4h,
          candles1h: bundle.candles1h,
          candles15m: bundle.candles15m,
          candles5m: bundle.candles5m,
          liveMarkPrice: currentPrice,
          skipStalenessCheck: true,
        });
        const struct15BiasAligned =
          bundle.structure15m.trendBias === 'CHOP' ||
          (isLong && bundle.structure15m.trendBias === 'BULLISH') ||
          (!isLong && bundle.structure15m.trendBias === 'BEARISH');
        const opposingBos =
          paEval.structure15m?.lastBos &&
          ((isLong && paEval.structure15m.lastBos.direction === 'BEAR') ||
            (!isLong && paEval.structure15m.lastBos.direction === 'BULL'));
        const invalidFvg =
          paEval.activeFvg &&
          ((isLong && paEval.activeFvg.direction === 'BULLISH' && paEval.activeFvg.invalidated) ||
            (!isLong && paEval.activeFvg.direction === 'BEARISH' && paEval.activeFvg.invalidated));
        const htfZone = paEval.structure4h?.dealingRange?.zone || paEval.structure15m?.dealingRange?.zone || '—';

        strategyChecklist.push({
          label: '$25 PA SNIPER · 4H/1H Structure & Dealing Range',
          passed: paEval.htf4hValid && paEval.htf1hValid,
          detail: `4H ${paEval.structure4h?.bias || '—'} · 1H ${paEval.structure1h?.bias || '—'} · Zone ${htfZone} (${paEval.regime})`,
        });
        strategyChecklist.push({
          label: '$25 PA SNIPER · Liquidity Sweep + BOS/CHoCH',
          passed: !opposingBos,
          detail: `${paEval.sweep.detected ? `${paEval.sweep.direction} (${paEval.sweep.poolType})` : 'No active sweep'} · ${paEval.pathway !== 'NONE' ? paEval.pathway : 'Structure Hold'} · PA Score ${paEval.score.total}/100`,
        });
        strategyChecklist.push({
          label: '$25 PA SNIPER · Active FVG & Displacement Integrity',
          passed: !invalidFvg && struct15BiasAligned,
          detail: invalidFvg
            ? `FVG closed through (${paEval.activeFvg?.status})`
            : `15M structure ${bundle.structure15m.trendBias} · Last event ${bundle.structure15m.lastStructureEvent} · Disp ${paEval.displacement.detected ? `${paEval.displacement.rangeMultipleVsMedian}x` : 'quiet'}`,
        });

        if (opposingBos || invalidFvg) {
          thesisValid = false;
          status = 'INVALIDATED';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(
            opposingBos
              ? `15M pure structure broke against ${pos.side} position (${paEval.structure15m?.lastBos?.direction} BOS).`
              : `Entry Fair Value Gap closed through / invalidated against ${pos.side}.`
          );
          recommendations.push('Review structural invalidation against active protective SL.');
        } else if (!struct15BiasAligned || !paEval.htf4hValid) {
          status = 'VALID_BUT_WEAKENING';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(
            !paEval.htf4hValid
              ? `4H structural context shifted away from ${pos.side} setup.`
              : `15M market structure shifted (${bundle.structure15m.trendBias}) against ${pos.side}.`
          );
        } else {
          supportingEvidence.push(`Pure PA structure (${paEval.regime} · PA ${paEval.score.total}/100 · ${htfZone}) supports ${pos.side}.`);
        }
      } else if (ownerStrategyId === 'CAMARILLA_SNAPBACK_25') {
        const adxRangeOk = bundle.adx15m.isValid ? bundle.adx15m.adx14 < CAMARILLA_SNAPBACK_PARAMS.maxAdx : null;
        const movingWithMeanRev = bundle.ema5m.isValid
          ? isLong ? currentPrice! >= bundle.ema5m.ema9 : currentPrice! <= bundle.ema5m.ema9
          : null;
        const trendBreakAgainst = bundle.adx15m.isValid && bundle.adx15m.adx14 >= 24 && (
          (isLong && bundle.mtf15m.isDowntrend) || (!isLong && bundle.mtf15m.isUptrend)
        );

        strategyChecklist.push({
          label: `$25 Snapback · Range Regime (ADX < ${CAMARILLA_SNAPBACK_PARAMS.maxAdx})`,
          passed: adxRangeOk,
          detail: bundle.adx15m.isValid ? `15M ADX = ${bundle.adx15m.adx14.toFixed(1)}` : 'ADX unavailable',
        });
        strategyChecklist.push({
          label: '$25 Snapback · Mean-Reversion Progression',
          passed: movingWithMeanRev,
          detail: `Mark $${currentPrice} vs 5M EMA9 $${bundle.ema5m.ema9} · Pivot $${bundle.camarilla?.pivot ?? '—'}`,
        });

        if (trendBreakAgainst) {
          thesisValid = false;
          status = 'INVALIDATED';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(
            `Range mean-reversion thesis invalidated: 15M ADX expanded to ${bundle.adx15m.adx14.toFixed(1)} with opposing trend breakout.`
          );
          recommendations.push('Review the current thesis — market transitioned out of Camarilla range conditions.');
        } else if (adxRangeOk === false) {
          status = 'VALID_BUT_WEAKENING';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(`ADX climbed to ${bundle.adx15m.adx14.toFixed(1)} (above <${CAMARILLA_SNAPBACK_PARAMS.maxAdx} range ideal).`);
        } else {
          supportingEvidence.push(`Range regime remains supportive (ADX ${bundle.adx15m.adx14.toFixed(1)}).`);
        }
      } else if (ownerStrategyId === 'SMC_FVG_SWEEP') {
        const recentSweeps = bundle.crt1h.sweepEvents;
        const latestAlignedCrt = [...recentSweeps]
          .reverse()
          .find((s) => (isLong ? s.type === 'BULLISH_CRT' : s.type === 'BEARISH_CRT'));
        const sweepInvalidated = latestAlignedCrt?.status === 'INVALIDATED';
        if (latestAlignedCrt?.invalidationPrice) {
          invalidationLevel = latestAlignedCrt.invalidationPrice;
        }
        const structOpposing = isLong
          ? bundle.structure15m.lastStructureEvent === 'CHOCH_BEAR' || bundle.structure15m.lastStructureEvent === 'BOS_BEAR'
          : bundle.structure15m.lastStructureEvent === 'CHOCH_BULL' || bundle.structure15m.lastStructureEvent === 'BOS_BULL';

        strategyChecklist.push({
          label: 'SMC FVG · 1H CRT Liquidity Sweep Integrity',
          passed: latestAlignedCrt ? !sweepInvalidated : alignedFvgs.length > 0,
          detail: latestAlignedCrt
            ? `${latestAlignedCrt.type} status=${latestAlignedCrt.status} (Sweep extreme $${latestAlignedCrt.invalidationPrice})`
            : 'No recent 1H CRT sweep event recorded; tracking FVG & structure invalidation',
        });
        strategyChecklist.push({
          label: 'SMC FVG · Unmitigated Imbalance Support',
          passed: alignedFvgs.length > 0,
          detail: fvgStatus,
        });
        strategyChecklist.push({
          label: '15M / 5M BOS & CHoCH Alignment',
          passed: !structOpposing,
          detail: bosChoch,
        });

        if (sweepInvalidated) {
          thesisValid = false;
          status = 'INVALIDATED';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(
            `SMC FVG sweep invalidated: 1H closed beyond sweep extreme $${latestAlignedCrt!.invalidationPrice}.`
          );
          recommendations.push('Review the current thesis — liquidity sweep origin has been violated on 1H close.');
        } else if (structOpposing && alignedFvgs.length === 0) {
          status = 'VALID_BUT_WEAKENING';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(`15M structure printed opposing break (${bundle.structure15m.lastStructureEvent}) with no remaining unmitigated aligned FVG.`);
        } else {
          supportingEvidence.push('SMC structure / FVG invalidation threshold remains unbreached.');
        }
      } else {
        // UNIFIED_MTF_PULLBACK ($50 Swing)
        const aligned1h = bundle.hasRealCandles1h && bundle.ema50_1h.isValid
          ? isLong ? bundle.ema50_1h.longAllowed : bundle.ema50_1h.shortAllowed
          : null;
        const aligned15m = bundle.hasRealCandles15m && bundle.mtf15m.isValid
          ? isLong ? bundle.mtf15m.isUptrend : bundle.mtf15m.isDowntrend
          : null;
        const aligned4h = bundle.hasRealCandles4h && bundle.ema20Slope_4h.isValid
          ? bundle.ema20Slope_4h.direction === (isLong ? 'LONG' : 'SHORT')
          : null;
        const adxTrendOk = bundle.adx15m.isValid ? bundle.adx15m.adx14 >= 20 : null;

        strategyChecklist.push({
          label: '$50 Swing · 1H HTF EMA50 Trend',
          passed: aligned1h,
          detail: trend1h,
        });
        strategyChecklist.push({
          label: '$50 Swing · 15M MTF EMA20/50 Alignment',
          passed: aligned15m,
          detail: structure15m,
        });
        strategyChecklist.push({
          label: '$50 Swing · 4H Macro Slope Alignment',
          passed: aligned4h,
          detail: trend4h,
        });
        strategyChecklist.push({
          label: '$50 Swing · ADX(14) >= 20 Momentum',
          passed: adxTrendOk,
          detail: bundle.adx15m.isValid ? `15M ADX = ${bundle.adx15m.adx14.toFixed(1)}` : 'ADX unavailable',
        });

        if (aligned1h === false && aligned15m === false) {
          thesisValid = false;
          status = 'INVALIDATED';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push(
            `Both 1H EMA50 (${trend1h}) and 15M MTF structure flipped against ${pos.side} swing thesis.`
          );
          recommendations.push('Review the current thesis — multi-timeframe trend structure has shifted counter to the open swing.');
        } else if (aligned1h === false || aligned15m === false || adxTrendOk === false) {
          status = 'VALID_BUT_WEAKENING';
          primaryIssueCategory = 'MARKET_THESIS_INVALIDATION';
          deteriorationReasons.push('HTF or MTF momentum weakened on closed bars (thesis intact only above structural SL).');
        } else {
          supportingEvidence.push(`4H/1H/15M multi-timeframe trend remains aligned with ${pos.side} direction.`);
        }
      }

      // Check execution, protective orders, and sync failures separately so they are NEVER conflated with thesis or ordinary drawdown!
      if (adverseSlBreached) {
        status = 'NEEDS_ATTENTION';
        primaryIssueCategory = 'EXECUTION_FAILURE';
        deteriorationReasons.push(
          `Execution attention required: current mark $${currentPrice} has crossed active SL $${activeStopLoss} while position remains open.`
        );
        recommendations.unshift('Investigate why protective exit has not yet settled on the engine/exchange.');
      } else if (exchangeSlStatus === 'MISSING' && pos.mode === 'LIVE') {
        status = 'NEEDS_ATTENTION';
        primaryIssueCategory = 'PROTECTIVE_ORDER_FAILURE';
        deteriorationReasons.push('LIVE protective exchange Stop-Loss order could not be confirmed on Delta Exchange.');
        recommendations.unshift('Investigate missing exchange-side Stop-Loss order immediately.');
      } else if (exchangeSlStatus === 'MISSING' && pos.mode === 'PAPER') {
        status = 'NEEDS_ATTENTION';
        primaryIssueCategory = 'PROTECTIVE_ORDER_FAILURE';
        deteriorationReasons.push('Paper position has no active Stop-Loss threshold recorded.');
        recommendations.unshift('Investigate missing Paper Stop-Loss level in position metadata.');
      } else if (exchangeSlStatus === 'MISMATCH') {
        status = 'NEEDS_ATTENTION';
        primaryIssueCategory = 'PROTECTIVE_ORDER_FAILURE';
        deteriorationReasons.push(
          `Application SL ($${activeStopLoss}) differs from exchange SL ($${exchangeStopLoss}) by ${appVsExchangeSlDiffPct}%.`
        );
        recommendations.unshift('Investigate application-vs-exchange Stop-Loss discrepancy.');
      } else if (pnlConsistent === false) {
        status = 'NEEDS_ATTENTION';
        primaryIssueCategory = 'DATA_SYNCHRONIZATION_FAILURE';
        deteriorationReasons.push(
          `Unrealized P&L consistency warning: reported $${reportedUnrealizedPnlUsd} vs expected $${expectedUnrealizedPnlUsd}.`
        );
        recommendations.unshift('Investigate position quantity/multiplier or mark synchronization drift.');
      }

      // Explicit ordinary volatility distinction:
      // Price moving slightly unfavorably inside SL WITHOUT thesis invalidation MUST NOT mark position INVALIDATED!
      const isUnderwater = expectedUnrealizedPnlUsd !== null && expectedUnrealizedPnlUsd < 0;
      if (isUnderwater && status === 'VALID') {
        primaryIssueCategory = 'ORDINARY_VOLATILITY';
        supportingEvidence.push(
          `Position is currently in normal intra-trade pullback ($${expectedUnrealizedPnlUsd}) inside SL ($${activeStopLoss ?? 'N/A'}); strategy thesis remains valid.`
        );
      }

      if (initialStopLoss && activeStopLoss && initialStopLoss !== activeStopLoss) {
        supportingEvidence.push(
          `Profit Ladder / Trail active: SL tightened from initial $${initialStopLoss} to $${activeStopLoss} (Stage ${pos.profitLadderStage ?? 0}).`
        );
      }
      if (invalidationLevel) {
        recommendations.push(`Watch key invalidation level at $${invalidationLevel}.`);
      }
      if (recommendations.length === 0) {
        recommendations.push('Continue monitoring structure and Profit Ladder progression.');
      }
    }

    const timeframeText =
      ownerStrategyId === 'EMA_9_21_MOMENTUM_5M'
        ? 'Next 5M candle close'
        : ownerStrategyId === 'PA_SNIPER_25'
        ? 'Next 5M/15M closed bar & structural FVG check'
        : ownerStrategyId === 'CAMARILLA_SNAPBACK_25'
        ? 'Next 5M bar & 15M ADX update'
        : isOpt
        ? 'Next 1H CPR / option spread mark check'
        : 'Next 15M / 1H candle close';

    reports.push({
      positionId: String(pos.id || `${pos.mode}-${rawSymbol}-${pos.side}`),
      symbol: canonicalSymbol,
      rawSymbol,
      contractType: isOpt ? 'option' : 'perpetual',
      mode: pos.mode || 'PAPER',
      ownerStrategyId,
      strategyName,
      strategyOwnershipPreserved: true,
      signalId: pos.signalId ?? null,
      entryReason: resolveStrategyOriginLabel(pos, strategyName),
      tradeThesis: STRATEGY_CONTEXT_PROFILES[ownerStrategyId as keyof typeof STRATEGY_CONTEXT_PROFILES]?.contextSummary ||
        `${strategyName} thesis tracking ${pos.side} exposure on ${rawSymbol}`,
      direction: pos.side,
      contracts,
      entryPrice,
      currentPrice,
      invalidationLevel,
      initialStopLoss,
      activeStopLoss,
      exchangeStopLoss,
      exchangeSlExists,
      exchangeSlStatus,
      appVsExchangeSlDiffPct,
      profitLadderStage: Number(pos.profitLadderStage ?? 0),
      currentTarget: typeof pos.takeProfit === 'number' && pos.takeProfit > 0 ? pos.takeProfit : null,
      unrealizedPnlUsd: reportedUnrealizedPnlUsd ?? expectedUnrealizedPnlUsd,
      expectedUnrealizedPnlUsd,
      pnlConsistent,
      feesUsd: typeof pos.fees === 'number' ? pos.fees : null,
      fundingUsd: typeof pos.realized_funding === 'number' ? pos.realized_funding : null,
      liquidationPrice,
      distanceToLiquidationPct,
      timeframes: {
        trend4h,
        trend1h,
        structure15m,
        structure5m,
        bosChoch,
        liquiditySweep,
        fvgStatus,
      },
      strategyChecklist,
      status,
      primaryIssueCategory,
      thesisValid,
      supportingEvidence,
      deteriorationReasons,
      recommendations: Array.from(new Set(recommendations)),
      recommendedNextReview: timeframeText,
      dataFreshnessMs,
      evaluatedAtMs: nowMs,
      isAdvisoryOnly: true,
    });
  }

  return {
    evaluatedAtMs: nowMs,
    mode: ctx.mode,
    totalOpenPositions: reports.length,
    statusCounts: {
      valid: reports.filter((r) => r.status === 'VALID').length,
      weakening: reports.filter((r) => r.status === 'VALID_BUT_WEAKENING').length,
      needsAttention: reports.filter((r) => r.status === 'NEEDS_ATTENTION').length,
      invalidated: reports.filter((r) => r.status === 'INVALIDATED').length,
      dataUnavailable: reports.filter((r) => r.status === 'DATA_UNAVAILABLE').length,
    },
    reports,
    isAdvisoryOnly: true,
  };
}

function buildStrategyCompatibilityForBundle(b: MtfAnalysisBundle): StrategyCompatibilityRow[] {
  const adx = b.adx15m.isValid ? b.adx15m.adx14 : null;
  const rsi = b.rsi5m;
  const cprRatio = b.camarilla?.cprWidthRatio ?? null;
  const isDeadChop = adx !== null && adx < 15;
  const rows: StrategyCompatibilityRow[] = [];

  // 1. $15 Micro Scalper
  const microCross = b.emaCross5m.longCross || b.emaCross5m.shortCross || b.emaCross5m.longReclaimConfirmed || b.emaCross5m.shortRejectionConfirmed;
  const microRsiOk = rsi !== null && rsi >= MICRO_15_RISK_RULES.microShortMinRsi && rsi <= MICRO_15_RISK_RULES.microLongMaxRsi;
  rows.push({
    strategyId: 'EMA_9_21_MOMENTUM_5M',
    strategyName: '$15 Micro Scalper',
    compatible: Boolean(!isDeadChop && microCross && microRsiOk),
    fitLevel: isDeadChop ? 'BLOCKED' : microCross && microRsiOk ? 'OPTIMAL' : b.ema5m.isValid ? 'ACCEPTABLE' : 'UNFAVORABLE',
    reason: isDeadChop
      ? `Dead chop veto: 15M ADX ${adx?.toFixed(1)} < 15`
      : microCross
      ? `Closed 5M EMA 9/21 signal active · RSI ${rsi ?? '—'}`
      : `Awaiting fresh 5M EMA 9/21 crossover or pullback confirmation`,
    note: 'Advisory only — automated entry requires Gate, Auto Pilot, Risk Engine & Execution Engine.',
  });

  // 2. $25 PA SNIPER — Pure Price Action (Zero Indicators)
  const paEval = evaluatePaSniper25({
    symbol: b.symbol,
    candles4h: b.candles4h,
    candles1h: b.candles1h,
    candles15m: b.candles15m,
    candles5m: b.candles5m,
    liveMarkPrice: b.markPrice,
    skipStalenessCheck: true,
  });
  const paCompatible = paEval.verdict === 'QUALIFIED';
  rows.push({
    strategyId: 'PA_SNIPER_25',
    strategyName: '$25 PA SNIPER',
    compatible: paCompatible,
    fitLevel: paCompatible
      ? 'OPTIMAL'
      : paEval.verdict === 'WAIT'
      ? 'ACCEPTABLE'
      : 'UNFAVORABLE',
    reason: paCompatible
      ? `${paEval.pathway} (${paEval.direction}) · PA Score ${paEval.score.total}/100`
      : paEval.noTradeReason || `${paEval.regime} · awaiting liquidity sweep + CHoCH/BOS`,
    note: 'Advisory only — pure OHLC price action (zero indicator dependency). Entry requires 12/12 Gates & Auto Pilot.',
  });

  // 3. $50 Swing
  const swingAligned =
    b.ema50_1h.isValid &&
    b.mtf15m.isValid &&
    adx !== null &&
    adx >= 20 &&
    ((b.ema50_1h.longAllowed && b.mtf15m.longAllowed) || (b.ema50_1h.shortAllowed && b.mtf15m.shortAllowed));
  rows.push({
    strategyId: 'UNIFIED_MTF_PULLBACK',
    strategyName: '$50 Swing',
    compatible: swingAligned,
    fitLevel: isDeadChop
      ? 'BLOCKED'
      : swingAligned
      ? 'OPTIMAL'
      : adx !== null && adx >= 20
      ? 'ACCEPTABLE'
      : 'UNFAVORABLE',
    reason: swingAligned
      ? `1H EMA50 & 15M MTF aligned with ADX ${adx?.toFixed(1)} >= 20`
      : adx !== null && adx < 20
      ? `ADX ${adx.toFixed(1)} below 20 swing trend threshold`
      : `1H and 15M trend structure not yet unified`,
    note: 'Advisory only — automated entry requires Gate, Auto Pilot, Risk Engine & Execution Engine.',
  });

  // 4. SMC FVG Sweep
  const activeSweep = Boolean(b.crt1h.activeEvent && b.crt1h.activeEvent.status === 'ACTIVE');
  const activeFvgs = b.fvgs15m.filter((f) => f.status !== 'FULLY_MITIGATED');
  rows.push({
    strategyId: 'SMC_FVG_SWEEP',
    strategyName: 'SMC FVG Sweep',
    compatible: activeSweep && activeFvgs.length > 0,
    fitLevel: activeSweep && activeFvgs.length > 0 ? 'OPTIMAL' : activeSweep || activeFvgs.length > 0 ? 'ACCEPTABLE' : 'UNFAVORABLE',
    reason:
      activeSweep && activeFvgs.length > 0
        ? `Active ${b.crt1h.activeEvent!.type} sweep + ${activeFvgs.length} unmitigated 15m FVG(s)`
        : activeFvgs.length > 0
        ? `${activeFvgs.length} unmitigated 15m FVG(s); awaiting 1H liquidity sweep confirmation`
        : `No active 1H liquidity sweep or unmitigated 15m FVG`,
    note: 'Advisory only — automated entry requires Gate, Auto Pilot, Risk Engine & Execution Engine.',
  });

  // 5. Options Lab
  const supportsOptions = b.symbol.startsWith('BTC') || b.symbol.startsWith('ETH');
  const ironCondorIdeal = supportsOptions && adx !== null && adx < OPTIONS_LAB_CONTEXT.rangeThetaMaxAdx;
  const dirSpreadIdeal = supportsOptions && adx !== null && adx >= OPTIONS_LAB_CONTEXT.trendSpreadMinAdx && cprRatio !== null && cprRatio * 100 < OPTIONS_LAB_CONTEXT.narrowCprMaxWidthPct;
  rows.push({
    strategyId: 'OPTIONS_LAB',
    strategyName: 'Options Lab',
    compatible: supportsOptions,
    fitLevel: !supportsOptions ? 'UNFAVORABLE' : ironCondorIdeal || dirSpreadIdeal ? 'OPTIMAL' : 'ACCEPTABLE',
    reason: !supportsOptions
      ? 'Options Lab focuses on BTC & ETH option chains'
      : ironCondorIdeal
      ? `Range regime (ADX ${adx?.toFixed(1)} < 18) favors Iron Condor >=2 DTE`
      : `Trending regime (ADX ${adx?.toFixed(1)}) favors Directional Debit Spread`,
    note: 'Advisory only — single-strategy lock & Risk Engine rules remain authoritative.',
  });

  return rows;
}

export async function scanGlobalMarketsAndCompatibility(
  ctx: CopilotTradingEvalContext
): Promise<GlobalMarketScannerResult> {
  const nowMs = Date.now();
  const maxDataAgeMs = ctx.maxDataAgeMs ?? DEFAULT_MAX_DATA_AGE_MS;

  const candidateSymbols = Array.from(
    new Set([
      ...DEFAULT_SCAN_INSTRUMENTS,
      ...Object.keys(ctx.markets || {})
        .filter((k) => {
          const canon = toCanonical(k);
          return isTier1WhitelistedPerp(canon);
        })
        .slice(0, 10),
    ])
  ).slice(0, 8);

  const skippedStaleOrUnavailable: Array<{ instrument: string; reason: string }> = [];
  const opportunities: GlobalMarketOpportunity[] = [];
  const compatibilityByInstrument: Record<string, StrategyCompatibilityRow[]> = {};
  let scannedCount = 0;

  for (const sym of candidateSymbols) {
    const canon = toCanonical(sym);
    const mkt = findMarketForSymbol(ctx.markets || {}, canon);
    if (!mkt || Number(mkt.markPrice || 0) <= 0) {
      skippedStaleOrUnavailable.push({
        instrument: canon,
        reason: 'Live market ticker missing or zero mark price.',
      });
      continue;
    }

    const tickTs = Number(mkt.lastTickAt || mkt.timestamp || 0);
    if (tickTs > 0 && nowMs - tickTs > maxDataAgeMs) {
      skippedStaleOrUnavailable.push({
        instrument: canon,
        reason: `Market tick stale (${Math.round((nowMs - tickTs) / 1000)}s old).`,
      });
      continue;
    }

    const bundle = await analyzeSymbolMtf(canon, ctx.markets || {}, ctx.fetchCandles, nowMs);
    if (!bundle || (!bundle.hasRealCandles5m && !bundle.hasRealCandles15m)) {
      skippedStaleOrUnavailable.push({
        instrument: canon,
        reason: 'Verified exchange candlestick history unavailable (refusing to scan synthetic fallback bars).',
      });
      continue;
    }

    scannedCount++;
    compatibilityByInstrument[canon] = buildStrategyCompatibilityForBundle(bundle);
    const mktTs = bundle.lastTickMs || bundle.latestCandleTsMs || nowMs;
    const adxVal = bundle.adx15m.isValid ? +bundle.adx15m.adx14.toFixed(1) : null;
    const adx1hVal = bundle.adx1h.isValid ? +bundle.adx1h.adx14.toFixed(1) : null;
    const volRatioVal = bundle.volRatio5m.isValid ? +bundle.volRatio5m.ratio.toFixed(2) : null;

    const baseMetrics = {
      markPrice: bundle.markPrice,
      adx15m: adxVal,
      adx1h: adx1hVal,
      rsi5m: bundle.rsi5m,
      volumeRatio: volRatioVal,
      atrPct: bundle.atrPct5m,
      fundingRatePct: bundle.fundingRatePct,
      openInterestUsd: bundle.openInterestUsd,
    };

    // Spread safety check
    const wideSpreadNote =
      bundle.spreadPct !== null && bundle.spreadPct > MAX_AUTO_PERP_SPREAD_PCT
        ? `Spread (${bundle.spreadPct}%) exceeds auto-execution threshold (${MAX_AUTO_PERP_SPREAD_PCT}%)`
        : null;

    // 1. Trend Continuation ($50 Swing)
    if (bundle.ema50_1h.isValid && bundle.mtf15m.isValid && adxVal !== null && adxVal >= 20) {
      if (bundle.ema50_1h.longAllowed && bundle.mtf15m.longAllowed) {
        opportunities.push({
          id: `scan-trend-long-${canon}`,
          instrument: canon,
          market: 'PERPETUAL',
          timeframe: '1H / 15M',
          opportunityType: 'TREND_CONTINUATION',
          directionalBias: 'LONG',
          applicableStrategyId: 'UNIFIED_MTF_PULLBACK',
          applicableStrategyName: '$50 Swing',
          evidence: [
            `1H Close ($${bundle.ema50_1h.close1h}) > EMA50 ($${bundle.ema50_1h.ema50_1h})`,
            `15M Uptrend: ${bundle.mtf15m.reason}`,
            `ADX(14) = ${adxVal} (>= 20 trend momentum)`,
          ],
          confirmationRequired: ['15M EMA20 pullback hold + 5M Gate pass', '1% Risk & Spread Gate'],
          keyInvalidationCondition: `15M close below EMA50 ($${bundle.mtf15m.ema50}) or 1H close below EMA50 ($${bundle.ema50_1h.ema50_1h})`,
          whyNotSuitableYet: wideSpreadNote,
          qualityAssessment: wideSpreadNote ? 'WATCH_ONLY' : adxVal >= 24 ? 'HIGH' : 'MODERATE',
          confidenceScore: adxVal >= 25 ? 82 : 71,
          metrics: baseMetrics,
          marketDataTimestampMs: mktTs,
          isAdvisoryOnly: true,
        });
      } else if (bundle.ema50_1h.shortAllowed && bundle.mtf15m.shortAllowed) {
        opportunities.push({
          id: `scan-trend-short-${canon}`,
          instrument: canon,
          market: 'PERPETUAL',
          timeframe: '1H / 15M',
          opportunityType: 'TREND_CONTINUATION',
          directionalBias: 'SHORT',
          applicableStrategyId: 'UNIFIED_MTF_PULLBACK',
          applicableStrategyName: '$50 Swing',
          evidence: [
            `1H Close ($${bundle.ema50_1h.close1h}) < EMA50 ($${bundle.ema50_1h.ema50_1h})`,
            `15M Downtrend: ${bundle.mtf15m.reason}`,
            `ADX(14) = ${adxVal} (>= 20 trend momentum)`,
          ],
          confirmationRequired: ['15M EMA20 pullback rejection + 5M Gate pass', '1% Risk & Spread Gate'],
          keyInvalidationCondition: `15M close above EMA50 ($${bundle.mtf15m.ema50}) or 1H close above EMA50 ($${bundle.ema50_1h.ema50_1h})`,
          whyNotSuitableYet: wideSpreadNote,
          qualityAssessment: wideSpreadNote ? 'WATCH_ONLY' : adxVal >= 24 ? 'HIGH' : 'MODERATE',
          confidenceScore: adxVal >= 25 ? 82 : 71,
          metrics: baseMetrics,
          marketDataTimestampMs: mktTs,
          isAdvisoryOnly: true,
        });
      }
    }

    // 2. Breakout & Retest (15M BOS/CHoCH + EMA9/21 Micro or Swing)
    const last15Event = bundle.structure15m.lastStructureEvent;
    if (last15Event === 'BOS_BULL' || last15Event === 'BOS_BEAR' || last15Event === 'CHOCH_BULL' || last15Event === 'CHOCH_BEAR') {
      const bias = last15Event.endsWith('BULL') ? 'LONG' : 'SHORT';
      opportunities.push({
        id: `scan-bos-${canon}`,
        instrument: canon,
        market: 'PERPETUAL',
        timeframe: '15M / 5M',
        opportunityType: 'BREAKOUT_RETEST',
        directionalBias: bias,
        applicableStrategyId: 'EMA_9_21_MOMENTUM_5M',
        applicableStrategyName: '$15 Micro Scalper',
        evidence: [
          `15M Market Structure event: ${last15Event} (${bundle.structure15m.trendBias})`,
          `5M EMA9 $${bundle.ema5m.ema9} vs EMA21 $${bundle.ema5m.ema21}`,
        ],
        confirmationRequired: [
          'Closed 5M EMA 9/21 aligned retest without extended ATR chase',
          '5M CPR width < 0.40% and ADX >= 15',
        ],
        keyInvalidationCondition: `5M closed opposite EMA 9/21 cross or failure back inside broken 15M swing`,
        whyNotSuitableYet: adxVal !== null && adxVal < 15 ? `15M ADX ${adxVal} is in dead-chop (<15)` : wideSpreadNote,
        qualityAssessment: adxVal !== null && adxVal < 15 ? 'WATCH_ONLY' : 'MODERATE',
        confidenceScore: adxVal !== null && adxVal < 15 ? 48 : 68,
        metrics: baseMetrics,
        marketDataTimestampMs: mktTs,
        isAdvisoryOnly: true,
      });
    }

    // 3. Liquidity Sweep (1H CRT)
    if (bundle.crt1h.activeEvent && bundle.crt1h.activeEvent.status === 'ACTIVE') {
      const ev = bundle.crt1h.activeEvent;
      const bias = ev.type === 'BULLISH_CRT' ? 'LONG' : 'SHORT';
      opportunities.push({
        id: `scan-crt-${canon}`,
        instrument: canon,
        market: 'PERPETUAL',
        timeframe: '1H / 15M',
        opportunityType: 'LIQUIDITY_SWEEP',
        directionalBias: bias,
        applicableStrategyId: 'SMC_FVG_SWEEP',
        applicableStrategyName: 'SMC FVG Sweep',
        evidence: [
          `Active ${ev.type} sweep on 1H (${ev.volumeRatio}x preceding 24H volume)`,
          `Range boundary reclaimed: $${ev.rangeBoundary} · ${ev.barsRemaining} 1H bar(s) active`,
        ],
        confirmationRequired: ['15M/5M FVG 50% CE mitigation test', 'Lower-timeframe CHoCH confirmation'],
        keyInvalidationCondition: `1H close beyond sweep extreme $${ev.invalidationPrice}`,
        whyNotSuitableYet: wideSpreadNote,
        qualityAssessment: ev.volumeRatio >= 1.3 && !wideSpreadNote ? 'HIGH' : 'MODERATE',
        confidenceScore: ev.volumeRatio >= 1.3 ? 80 : 69,
        metrics: baseMetrics,
        marketDataTimestampMs: mktTs,
        isAdvisoryOnly: true,
      });
    }

    // 4. Fair Value Gap (FVG) Opportunity
    const active15mFvgs = bundle.fvgs15m.filter((f) => f.status !== 'FULLY_MITIGATED');
    const latestFvg = active15mFvgs.length > 0 ? active15mFvgs[active15mFvgs.length - 1] : null;
    if (latestFvg && Math.abs(bundle.markPrice - latestFvg.ceMidpoint) / bundle.markPrice <= 0.012) {
      const distPct = +(((bundle.markPrice - latestFvg.ceMidpoint) / bundle.markPrice) * 100).toFixed(2);
      opportunities.push({
        id: `scan-fvg-${canon}`,
        instrument: canon,
        market: 'PERPETUAL',
        timeframe: '15M',
        opportunityType: 'FVG_OPPORTUNITY',
        directionalBias: latestFvg.type === 'BULLISH' ? 'LONG' : 'SHORT',
        applicableStrategyId: 'SMC_FVG_SWEEP',
        applicableStrategyName: 'SMC FVG Sweep',
        evidence: [
          `${latestFvg.type} 15M FVG ${latestFvg.bottom.toFixed(2)}–${latestFvg.top.toFixed(2)} (${latestFvg.status}, ${latestFvg.mitigationPct}% mitigated)`,
          `50% CE midpoint at $${latestFvg.ceMidpoint.toFixed(2)} (${distPct}% from mark)`,
        ],
        confirmationRequired: ['Price wick into 50% CE zone with 5M displacement reclaim'],
        keyInvalidationCondition:
          latestFvg.type === 'BULLISH'
            ? `15M close below FVG bottom $${latestFvg.bottom.toFixed(2)}`
            : `15M close above FVG top $${latestFvg.top.toFixed(2)}`,
        whyNotSuitableYet: Math.abs(distPct) > 0.35 ? 'Price has not yet retraced to 50% CE retest zone' : wideSpreadNote,
        qualityAssessment: Math.abs(distPct) <= 0.35 ? 'HIGH' : 'WATCH_ONLY',
        confidenceScore: Math.abs(distPct) <= 0.35 ? 77 : 62,
        metrics: baseMetrics,
        marketDataTimestampMs: mktTs,
        isAdvisoryOnly: true,
      });
    }

    // 5. Pure Price Action Opportunity ($25 PA SNIPER — Range Reversal or Trend Exhaustion)
    const paOpportunity = evaluatePaSniper25({
      symbol: canon,
      candles4h: bundle.candles4h,
      candles1h: bundle.candles1h,
      candles15m: bundle.candles15m,
      candles5m: bundle.candles5m,
      liveMarkPrice: bundle.markPrice,
      skipStalenessCheck: true,
    });
    if (
      (paOpportunity.verdict === 'QUALIFIED' || paOpportunity.verdict === 'WAIT') &&
      paOpportunity.direction !== 'NEUTRAL'
    ) {
      opportunities.push({
        id: `scan-pasniper-${canon}`,
        instrument: canon,
        market: 'PERPETUAL',
        timeframe: '5M/15M',
        opportunityType: paOpportunity.pathway === 'TREND_EXHAUSTION' ? 'TREND_EXHAUSTION' : 'RANGE_REVERSAL',
        directionalBias: paOpportunity.direction,
        applicableStrategyId: 'PA_SNIPER_25',
        applicableStrategyName: '$25 PA SNIPER',
        evidence: [
          `15M Regime: ${paOpportunity.regime} (${paOpportunity.pathway})`,
          paOpportunity.sweep.detected
            ? `${paOpportunity.sweep.timeframe} ${paOpportunity.sweep.direction} @ $${paOpportunity.sweep.sweptLevel}`
            : 'Structural sweep / CHoCH context active',
        ],
        confirmationRequired: [
          'Closed 5M reversal / engulfing / displacement candle',
          'FVG retest validity + 12/12 Gate approval',
        ],
        keyInvalidationCondition: `Structure break beyond $${paOpportunity.invalidationPrice}`,
        whyNotSuitableYet:
          paOpportunity.verdict === 'QUALIFIED'
            ? wideSpreadNote
            : paOpportunity.noTradeReason || 'Awaiting closed 5M trigger candle',
        qualityAssessment: paOpportunity.verdict === 'QUALIFIED' ? 'HIGH' : 'WATCH_ONLY',
        confidenceScore: paOpportunity.score.total,
        metrics: baseMetrics,
        marketDataTimestampMs: mktTs,
        isAdvisoryOnly: true,
      });
    }

    // 6. Unusual Volume Spike
    if (volRatioVal !== null && volRatioVal >= 1.8) {
      opportunities.push({
        id: `scan-vol-${canon}`,
        instrument: canon,
        market: 'PERPETUAL',
        timeframe: '5M',
        opportunityType: 'UNUSUAL_VOLUME',
        directionalBias: bundle.ema5m.ema9 > bundle.ema5m.ema21 ? 'LONG' : 'SHORT',
        applicableStrategyId: 'EMA_9_21_MOMENTUM_5M',
        applicableStrategyName: '$15 Micro Scalper',
        evidence: [
          `Closed 5M volume ${volRatioVal}x 20-bar average`,
          `ATR(14) 5M = ${bundle.atrPct5m ?? '—'}% of mark`,
        ],
        confirmationRequired: ['Avoid chasing extended wick > 1.5x ATR; wait for 5M pullback hold'],
        keyInvalidationCondition: `Immediate volume dry-up and opposite 5M close through EMA21 ($${bundle.ema5m.ema21})`,
        whyNotSuitableYet: null,
        qualityAssessment: 'MODERATE',
        confidenceScore: 67,
        metrics: baseMetrics,
        marketDataTimestampMs: mktTs,
        isAdvisoryOnly: true,
      });
    }

    // 7. Funding Rate Anomaly & Volatility Regime Shift
    if (bundle.fundingRatePct !== null && Math.abs(bundle.fundingRatePct) >= 0.03) {
      const overcrowdedLong = bundle.fundingRatePct > 0;
      opportunities.push({
        id: `scan-funding-${canon}`,
        instrument: canon,
        market: 'PERPETUAL',
        timeframe: 'Funding 8H',
        opportunityType: 'FUNDING_ANOMALY',
        directionalBias: overcrowdedLong ? 'SHORT' : 'LONG',
        applicableStrategyId: 'SMC_FVG_SWEEP',
        applicableStrategyName: 'SMC FVG Sweep',
        evidence: [
          `Elevated funding rate ${bundle.fundingRatePct > 0 ? '+' : ''}${bundle.fundingRatePct.toFixed(4)}% indicates crowded ${overcrowdedLong ? 'long' : 'short'} perp positioning`,
          ...(bundle.openInterestUsd ? [`Open Interest: $${Math.round(bundle.openInterestUsd).toLocaleString()}`] : []),
        ],
        confirmationRequired: ['Wait for liquidation/liquidity sweep reclaim before fading crowded side'],
        keyInvalidationCondition: 'Continued spot-led trend absorption without sweep rejection',
        whyNotSuitableYet: 'Funding skew alone is not an entry signal — requires structural sweep trigger',
        qualityAssessment: 'WATCH_ONLY',
        confidenceScore: 64,
        metrics: baseMetrics,
        marketDataTimestampMs: mktTs,
        isAdvisoryOnly: true,
      });
    }

    // 8. Options Lab Conditions (BTC & ETH)
    if ((canon === 'BTCUSDT' || canon === 'ETHUSDT') && adxVal !== null) {
      const rangeCondor = adxVal < OPTIONS_LAB_CONTEXT.rangeThetaMaxAdx;
      opportunities.push({
        id: `scan-opt-${canon}`,
        instrument: canon,
        market: 'OPTIONS',
        timeframe: '2-DTE / 0-DTE',
        opportunityType: 'OPTIONS_REGIME',
        directionalBias: rangeCondor
          ? 'RANGE_NEUTRAL'
          : bundle.ema50_1h.direction === 'LONG'
          ? 'LONG'
          : bundle.ema50_1h.direction === 'SHORT'
          ? 'SHORT'
          : 'NEUTRAL',
        applicableStrategyId: 'OPTIONS_LAB',
        applicableStrategyName: rangeCondor ? 'Options Lab · Iron Condor' : 'Options Lab · Directional Spread',
        evidence: [
          `15M ADX = ${adxVal} (${rangeCondor ? '< 18 range-theta ideal' : '>= 18 directional'})`,
          `5M ATR volatility = ${bundle.atrPct5m ?? '—'}%`,
        ],
        confirmationRequired: [
          'Live option chain bid-ask spread <= 1.5% and >= 2 DTE compliance',
          'Single active strategy lock clear in Options Lab',
        ],
        keyInvalidationCondition: rangeCondor
          ? 'ADX expansion >= 20 or breakout beyond short strikes'
          : '1H trend reversal against spread direction',
        whyNotSuitableYet: null,
        qualityAssessment: rangeCondor ? 'HIGH' : 'MODERATE',
        confidenceScore: rangeCondor ? 79 : 68,
        metrics: baseMetrics,
        marketDataTimestampMs: mktTs,
        isAdvisoryOnly: true,
      });
    }
  }

  // Sort highest quality & confidence first
  const qualityRank: Record<GlobalMarketOpportunity['qualityAssessment'], number> = {
    HIGH: 3,
    MODERATE: 2,
    WATCH_ONLY: 1,
    LOW: 0,
  };
  opportunities.sort((a, b) => {
    const qDiff = qualityRank[b.qualityAssessment] - qualityRank[a.qualityAssessment];
    if (qDiff !== 0) return qDiff;
    return b.confidenceScore - a.confidenceScore;
  });

  return {
    evaluatedAtMs: nowMs,
    mode: ctx.mode,
    scannedInstrumentsCount: scannedCount,
    skippedStaleOrUnavailable,
    opportunities: opportunities.slice(0, 24),
    compatibilityByInstrument,
    isAdvisoryOnly: true,
  };
}
