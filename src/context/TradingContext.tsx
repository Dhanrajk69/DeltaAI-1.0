import { useCallback, useEffect, useRef } from 'react';
import { usePortfolio } from './PortfolioContext';
import { useCapitalAllocation } from './CapitalAllocationContext';
import {
  DeltaCredentialsInput,
  DeltaOrderDispatchResult,
  ResolvedDeltaOptionContract,
  fetchLivePositions,
  getStoredDeltaCredentials,
  mapToDeltaPerpetualContract,
  resolveDeltaOptionProduct,
  submitDeltaBracketOrder,
  submitDeltaOrder,
} from '../services/deltaExchangeService';
import { MarginMode, Position, SignalFreshnessStatus, TradingMode } from '../types';

export * from './CapitalAllocationContext';
export { useCapitalAllocation as useTradingContext } from './CapitalAllocationContext';
export { CapitalAllocationProvider as TradingProvider } from './CapitalAllocationContext';

export function useTrading() {
  const portfolio = usePortfolio();
  const { globalLeverage, marginMode, clampLeverage } = useCapitalAllocation();

  const executeLiveBracketOrder = useCallback(
    async (
      params: {
        symbol: string;
        side: 'LONG' | 'SHORT' | 'BUY' | 'SELL' | 'buy' | 'sell';
        size: number;
        entryPrice?: number;
        stopLoss?: number;
        takeProfit?: number;
        tp1?: number;
        tp2?: number;
        tp3?: number;
        tp4?: number;
        leverage?: number;
        marginMode?: MarginMode;
        strategy?: string;
        mode?: TradingMode;
      },
      creds?: DeltaCredentialsInput | null,
      sessionToken?: string | null
    ): Promise<DeltaOrderDispatchResult> => {
      const effectiveCreds =
        creds && creds.apiKey && creds.apiSecret ? creds : getStoredDeltaCredentials();
      const result = await submitDeltaBracketOrder(
        {
          ...params,
          leverage: clampLeverage(params.leverage ?? globalLeverage),
          marginMode: params.marginMode ?? marginMode,
        },
        effectiveCreds,
        sessionToken
      );
      if ((params.mode || 'LIVE') === 'LIVE') {
        await Promise.allSettled([
          portfolio.refreshPositions(effectiveCreds),
          portfolio.refreshWallet(effectiveCreds),
        ]);
      }
      return result;
    },
    [portfolio, clampLeverage, globalLeverage, marginMode]
  );

  const executeLiveOptionOrder = useCallback(
    async (
      params: {
        underlying: string;
        optionType: 'CALL' | 'PUT';
        strike: number;
        expiry: string;
        side: 'BUY' | 'SELL' | 'buy' | 'sell';
        size: number;
        entryPremium?: number;
        reduceOnly?: boolean;
        orderType?: 'market_order' | 'limit_order';
        limitPrice?: number;
        mode?: TradingMode;
      },
      creds?: DeltaCredentialsInput | null,
      sessionToken?: string | null
    ): Promise<DeltaOrderDispatchResult & { resolvedContract: ResolvedDeltaOptionContract }> => {
      const effectiveCreds =
        creds && creds.apiKey && creds.apiSecret ? creds : getStoredDeltaCredentials();
      const resolvedContract = await resolveDeltaOptionProduct({
        underlying: params.underlying,
        optionType: params.optionType,
        strike: params.strike,
        expiry: params.expiry,
      });

      const result = await submitDeltaOrder(
        {
          symbol: resolvedContract.symbol,
          product_symbol: resolvedContract.symbol,
          product_id: resolvedContract.product_id,
          underlying: params.underlying,
          optionType: params.optionType,
          strike: resolvedContract.strike || params.strike,
          expiry: params.expiry,
          side: String(params.side).toLowerCase() === 'sell' ? 'sell' : 'buy',
          size: Math.max(1, Math.round(params.size || 1)),
          entryPremium: params.entryPremium,
          reduce_only: Boolean(params.reduceOnly),
          isContracts: true,
          isOption: true,
          order_type: params.orderType || 'market_order',
          limit_price: params.limitPrice,
          mode: params.mode || 'LIVE',
        },
        effectiveCreds,
        sessionToken
      );

      if ((params.mode || 'LIVE') === 'LIVE') {
        await Promise.allSettled([
          portfolio.refreshPositions(effectiveCreds),
          portfolio.refreshWallet(effectiveCreds),
        ]);
      }

      return {
        ...result,
        symbol: result.symbol || resolvedContract.symbol,
        product_id: result.product_id ?? resolvedContract.product_id,
        resolvedContract,
      };
    },
    [portfolio]
  );

  const closeAllLivePositionsReduceOnly = useCallback(
    async (
      positionsToClose: Position[],
      creds?: DeltaCredentialsInput | null,
      sessionToken?: string | null
    ): Promise<DeltaOrderDispatchResult[]> => {
      const effectiveCreds =
        creds && creds.apiKey && creds.apiSecret ? creds : getStoredDeltaCredentials();
      const results: DeltaOrderDispatchResult[] = [];

      for (const pos of positionsToClose) {
        const rawSym = String(pos.rawSymbol || pos.symbol || '').trim().toUpperCase();
        const isOpt = rawSym.startsWith('C-') || rawSym.startsWith('P-');
        const closeSide: 'buy' | 'sell' = pos.side === 'LONG' ? 'sell' : 'buy';
        const contractsCount = Math.max(1, Math.round(pos.contracts || pos.size || 1));

        const res = await submitDeltaOrder(
          {
            symbol: rawSym,
            product_symbol: rawSym,
            product_id: Number.isFinite(Number(pos.id)) ? Number(pos.id) : undefined,
            side: closeSide,
            size: contractsCount,
            isContracts: true,
            isOption: isOpt,
            order_type: 'market_order',
            reduce_only: true,
            mode: 'LIVE',
          },
          effectiveCreds,
          sessionToken
        );
        results.push(res);
      }

      await Promise.allSettled([
        portfolio.refreshPositions(effectiveCreds),
        portfolio.refreshWallet(effectiveCreds),
      ]);

      return results;
    },
    [portfolio]
  );

  return {
    ...portfolio,
    mapToDeltaPerpetualContract,
    resolveDeltaOptionProduct,
    executeLiveBracketOrder,
    executeLiveOptionOrder,
    closeAllLivePositionsReduceOnly,
  };
}

/**
 * PURE REMOTE CONTROL:
 * All automated trading runs 100% headlessly inside `serverAutoEngine.ts` on the server 24/7.
 * Client-side automated order execution is completely disabled so opening or refreshing
 * the browser NEVER triggers a trade on page mount.
 */
export function useLiveFuturesAutoExecution(_params?: {
  tradingMode?: TradingMode;
  liveTradingEnabled?: boolean;
  isAutoEnabled?: boolean;
  hasActivePosition?: boolean;
  signal?: any;
  apiCredentials?: DeltaCredentialsInput | null;
  sessionToken?: string | null;
  onOrderDispatched?: (res: DeltaOrderDispatchResult) => void;
}) {
  // Pure Remote Control: Client-side auto-execution is disabled.
  // The server engine (serverAutoEngine.ts) autonomously monitors candles and executes trades 24/7.
}
