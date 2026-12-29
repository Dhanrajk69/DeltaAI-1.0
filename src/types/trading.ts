import { Position, ClosedTrade, TradeSentimentTag, SniperExposureMode, SniperScalpTier, SniperConfidenceStatus, MarginMode, LotSizingMode, CapitalAllocationMode, RiskSettings } from '../types';
import { DeltaWalletDiagnosticError, DeltaLiveWalletResponse, DeltaLivePositionsResponse } from '../services/deltaExchangeService';

export interface WalletAssetBalanceRow {
  assetSymbol: string;
  balance: number;
  availableBalance: number;
  balanceUsd: number;
  availableMarginUsd: number;
  marginUsedUsd: number;
}

export interface TradeJournalMetadata {
  notes?: string;
  sentimentTag?: TradeSentimentTag;
  tags?: string[];
  lessonLearned?: string;
  journalUpdatedAt?: number;
}

export interface PortfolioTelemetryState {
  sniperUnrealizedPnlUsd: number;
  sniperUnrealizedPnlInr: number;
  sniperRealizedPnlUsd: number;
  sniperRealizedPnlInr: number;
  optionsUnrealizedPnlUsd: number;
  optionsUnrealizedPnlInr: number;
  optionsRealizedPnlUsd: number;
  optionsRealizedPnlInr: number;
  basePositionsPnlUsd: number;
  basePositionsPnlInr: number;
  baseRealizedPnlUsd: number;
  baseRealizedPnlInr: number;
  totalPortfolioUnrealizedPnlUsd: number;
  totalPortfolioUnrealizedPnlInr: number;
  totalFeesAndCashflowsUsd: number;
  totalFeesAndCashflowsInr: number;
  totalPortfolioRealizedPnlUsd: number;
  totalPortfolioRealizedPnlInr: number;
  totalPortfolioNetPnlUsd: number;
  totalPortfolioNetPnlInr: number;
  totalEquity: number;
  walletBalance: number;
  availableMargin: number;
  availableBalance: number;
  marginUsed: number;
  openPositionValueUsd: number;
  walletBalances: WalletAssetBalanceRow[];
  walletLastUpdated: number | null;
  walletDiagnosticError: DeltaWalletDiagnosticError | null;
  positions: Position[];
  openOrders: any[];
  activeOpenPositionsCount: number;
  totalUnrealizedPnl: number;
  history: ClosedTrade[];
  tradeJournalMap: Record<string, TradeJournalMetadata>;
  usdInrRate: number;
  netPnl30dUsd: number;
  netPnl30dInr: number;
  grossRealizedPnlUsd: number;
  totalFeesUsd: number;
  totalFills30d: number;
  winRatePct: number;
  todayReconciledRealizedUsd: number;
  todayReconciledNetUsd: number;
  todayReconciledFillsCount: number;
  todayReconciledWins: number;
  todayReconciledLosses: number;
  todayReconciledBreakeven: number;
  todayReconciledDateKey: string;
  historicalPnl: HistoricalPnlData;
}

export interface HistoricalPnlDailyBucket {
  date: string;
  realizedPnlUsd: number;
  feesUsd: number;
  fundingUsd?: number;
  netPnlUsd: number;
  netPnlInr: number;
  tradesCount: number;
  fillsCount?: number;
  wins: number;
  losses: number;
  breakeven?: number;
  winRate?: number;
}

export interface HistoricalPnlSummary {
  totalRealizedPnlUsd: number;
  totalFeesUsd: number;
  totalFundingUsd: number;
  netPnlUsd: number;
  netPnlInr: number;
  totalTrades: number;
  wins: number;
  losses: number;
  breakeven?: number;
  winRatePct: number;
  daysCount: number;
  updatedAt: number;
}

export interface HistoricalPnlData {
  ok: boolean;
  days: number;
  summary: HistoricalPnlSummary;
  dailyBuckets: Record<string, HistoricalPnlDailyBucket>;
  dailyBucketsIST: Record<string, HistoricalPnlDailyBucket>;
  dailyBucketsUTC: Record<string, HistoricalPnlDailyBucket>;
  closedTrades: ClosedTrade[];
  updatedAt: number;
  isLoading: boolean;
  error?: string | null;
}

export interface PortfolioContextType extends PortfolioTelemetryState {
  refreshPnl30d: () => Promise<void>;
  refreshHistoricalPnl: (force?: boolean) => Promise<void>;
  setSniperPnl: (unrealizedUsd: number, realizedUsd?: number) => void;
  setOptionsPnl: (unrealizedUsd: number, realizedUsd?: number) => void;
  setBasePositionsPnl: (unrealizedUsd: number, realizedUsd?: number) => void;
  setPositions: (positions: Position[] | ((prev: Position[]) => Position[])) => void;
  setOpenOrders: (orders: any[] | ((prev: any[]) => any[])) => void;
  setHistory: (history: ClosedTrade[] | ((prev: ClosedTrade[]) => ClosedTrade[])) => void;
  setPortfolioBalances: (balances: {
    totalEquity: number;
    walletBalance?: number;
    availableMargin: number;
    availableBalance?: number;
    marginUsed?: number;
    openPositionValueUsd?: number;
    diagnosticError?: DeltaWalletDiagnosticError | null;
  }) => void;
  refreshLiveWalletAndPositions: (
    creds?: { apiKey?: string; apiSecret?: string; environment?: 'PROD' | 'TESTNET' } | null,
    options?: { forceRefresh?: boolean }
  ) => Promise<{
    walletResponse: DeltaLiveWalletResponse;
    positionsResponse: DeltaLivePositionsResponse;
  } | null>;
  refreshPositions: (
    creds?: { apiKey?: string; apiSecret?: string; environment?: 'PROD' | 'TESTNET' } | null
  ) => Promise<Position[]>;
  refreshWallet: (
    creds?: { apiKey?: string; apiSecret?: string; environment?: 'PROD' | 'TESTNET' } | null
  ) => Promise<DeltaLiveWalletResponse | null>;
  syncNow: () => Promise<void>;
  isSyncingLive: boolean;
  updateTradeJournal: (
    tradeId: string,
    metadata: {
      notes?: string;
      sentimentTag?: TradeSentimentTag;
      tags?: string[];
      lessonLearned?: string;
    }
  ) => void;
  getTradeJournal: (tradeId: string) => TradeJournalMetadata | undefined;
  resetSniperPnl: () => void;
  resetOptionsPnl: () => void;
  setUsdInrRate: (rate: number) => void;
  updatePositionStopLoss: (posIdOrSymbol: string, newStopLoss: number) => void;
  positionMismatchWarning: string | null;
  clearPositionMismatchWarning: () => void;
}

export type SizingMethod = 'FIXED_LOT' | 'FIXED_RISK' | 'EQUITY_PERCENT';

export interface GlobalLeverageUpdate {
  globalLeverage?: number;
  defaultLeverage?: number;
  maxLeverageCap?: number;
  marginMode?: MarginMode;
  leverageSyncLocked?: boolean;
}

export interface EquitySafeLotParams {
  symbol: string;
  markPrice: number;
  availableBalance: number;
  leverage?: number;
  maxEquityPct?: number;
  requestedLotSize?: number;
  isOption?: boolean;
  optionPremiumUsd?: number;
  legsCount?: number;
}

export interface EquitySafeLotResult {
  lotSize: number;
  contracts: number;
  estimatedMarginUsd: number;
  maxAllowedMarginUsd: number;
  wasScaled: boolean;
  scaleReason?: string;
}

export interface SafeExecutionLotParams {
  symbol: string;
  markPrice: number;
  availableBalance: number;
  totalEquity?: number;
  stopLossDistance?: number;
  leverage?: number;
  overrideLotSize?: number;
  isOption?: boolean;
  optionMarginPerContractUsd?: number;
}

export interface SafeExecutionLotResult {
  lotSize: number;
  requestedLotSize: number;
  contracts: number;
  requestedContracts: number;
  contractUnit: number;
  lotSizingMode: LotSizingMode;
  estimatedMarginUsd: number;
  estimatedRiskUsd: number;
  maxAllowedRiskUsd: number;
  wasClamped: boolean;
  clampReason?: string;
  clampSource?: 'MARGIN' | 'MAX_RISK_PCT' | 'BOTH';
}

export interface CapitalAllocationConfig {
  capitalAllocationMode: 'risk_margin' | 'fixed_lots';
  allocationMode: CapitalAllocationMode;
  sizingMethod: SizingMethod;
  lotSizingMode: LotSizingMode;
  lotSizeByPair: Record<string, number>;
  fixedLots: number;
  fixedLot: number;
  defaultLotSize: number;
  fixedRiskUsd: number;
  equityPercent: number;
  maxRiskPerTradePct: number;
  maxDailyLossPct: number;
  maxDailyLossUsd: number;
  maxTradesPerDay: number;
  maxPositionSizePercent: number;
  maxDrawdownPercent: number;
  killSwitchArmed: boolean;
  autoHedgeEnabled: boolean;
  leverage: number;
  globalLeverage: number;
  defaultLeverage: number;
  maxLeverageCap: number;
  marginMode: MarginMode;
  leverageSyncLocked: boolean;
}

export interface EffectiveContractsParams {
  pair: string;
  availableMarginUsd: number;
  availableEquityUsd?: number;
  markPrice: number;
  slDistanceUsd?: number;
  leverage?: number;
  strategyMode?: string;
  defaultFixedContracts?: number;
}

export interface EffectiveContractsResult {
  pair: string;
  mode: 'risk_margin' | 'fixed_lots';
  allocationSubMode: CapitalAllocationMode;
  effectiveContracts: number;
  riskContracts: number;
  marginContracts: number;
  coinQty: number;
  contractSize: number;
  baseAsset: string;
  notionalUsd: number;
  requiredMarginUsd: number;
  marginUtilPct: number;
  projectedRiskUsd: number;
  limitingFactor:
    | 'RISK'
    | 'MARGIN'
    | 'EXPOSURE'
    | 'LIQUIDITY'
    | 'VOLATILITY'
    | 'MIN_ONE'
    | 'FIXED_OVERRIDE';
}

export interface CapitalAllocationContextType {
  config: CapitalAllocationConfig;
  riskSettings: RiskSettings;
  capitalAllocationMode: 'risk_margin' | 'fixed_lots';
  allocationMode: CapitalAllocationMode;
  sizingMethod: SizingMethod;
  lotSizingMode: LotSizingMode;
  lotSizeByPair: Record<string, number>;
  fixedLots: number;
  fixedLot: number;
  defaultLotSize: number;
  fixedRiskUsd: number;
  equityPercent: number;
  maxRiskPerTradePct: number;
  maxDailyLossPct: number;
  leverage: number;
  globalLeverage: number;
  defaultLeverage: number;
  maxLeverageCap: number;
  marginMode: MarginMode;
  leverageSyncLocked: boolean;
  lastServerSyncAt: number | null;
  setCapitalAllocationMode: (mode: 'risk_margin' | 'fixed_lots') => void;
  setAllocationMode: (mode: CapitalAllocationMode) => void;
  setSizingMethod: (method: SizingMethod) => void;
  setLotSizingMode: (mode: LotSizingMode) => void;
  setPairFixedContracts: (pair: string, contracts: number) => void;
  getPairFixedContracts: (pair: string) => number;
  resetToAutoRiskMargin: () => void;
  resolveEffectiveContractsForPair: (params: EffectiveContractsParams) => EffectiveContractsResult;
  setFixedLots: (lot: number) => void;
  setFixedLot: (lot: number) => void;
  setDefaultLotSize: (lot: number) => void;
  setFixedRiskUsd: (risk: number) => void;
  setEquityPercent: (pct: number) => void;
  setMaxRiskPerTradePct: (pct: number) => void;
  setMaxDailyLossPct: (pct: number) => void;
  setLeverage: (lev: number) => void;
  setGlobalLeverage: (lev: number) => void;
  setMaxLeverageCap: (cap: number) => void;
  setMarginMode: (mode: MarginMode) => void;
  setLeverageSyncLocked: (locked: boolean) => void;
  applyGlobalLeverageConfig: (partial: GlobalLeverageUpdate) => void;
  updateRiskSettings: (partial: Partial<RiskSettings>, options?: { persistServer?: boolean; immediate?: boolean }) => void;
  hydrateFromServerConfig: (serverRisk: Partial<RiskSettings>) => void;
  clampLeverage: (requestedLev?: number) => number;
  getContractUnitValue: (symbol: string) => number;
  getContractsCount: (symbol: string, lotSize: number) => number;
  resolveSafeExecutionLot: (params: SafeExecutionLotParams) => SafeExecutionLotResult;
  calculateLotSize: (
    symbol: string,
    markPrice: number,
    stopLossDistance?: number,
    availableBalance?: number,
    customLeverage?: number
  ) => number;
  getMarginRequirement: (lotSize: number, markPrice: number, customLeverage?: number) => number;
  getPointValue: (lotSize: number) => number;
  getLadderPayouts: (
    entryPrice: number,
    targets: { tp1: number; tp2: number; tp3: number; tp4: number },
    lotSize: number,
    isShort?: boolean
  ) => {
    tp1Payout: number;
    tp2Payout: number;
    tp3Payout: number;
    tp4Payout: number;
    tp1Gross?: number;
    tp1Net?: number;
    tp2Gross?: number;
    tp2Net?: number;
    tp3Gross?: number;
    tp3Net?: number;
    tp4Gross?: number;
    tp4Net?: number;
  };
  autoFitLotToMaxMargin: (availableBalance: number, markPrice: number, customLeverage?: number) => number;
  autoScaleToEquityCap: (params: EquitySafeLotParams) => EquitySafeLotResult;
}

export interface PendingSniperLimitOrder {
  id: string;
  orderId?: string | number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  limitPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
  lotSize: number;
  contracts: number;
  leverage: number;
  placedAtMs: number;
  expiresAtMs: number;
  signalId: string;
  feeAdjustedBePrice: number;
  friction?: any;
  camarilla?: any;
  exposureMode?: SniperExposureMode;
  scalpTier?: SniperScalpTier;
  confidence?: number;
  confidenceStatus?: SniperConfidenceStatus;
}

export interface SniperPositionSyncUpdate {
  symbol: string;
  size: number;
  entryPrice: number;
  side: 'BUY' | 'SELL';
  unrealizedPnl: number;
  realizedPnl: number;
}
