import { useState, useEffect, useRef, useMemo } from 'react';
import { WsConnectionStatus } from './useDeltaWebSocket';
import {
  evaluateMarketDataReliability,
  MarketDataReliabilityReport,
  DATA_HEALTH_THRESHOLDS,
} from '../utils/marketDataReliability';

export interface UseMarketDataReliabilityOptions {
  wsStatus: WsConnectionStatus;
  latency?: number;
  restLatencyMs?: number;
  consecutiveRestFailures?: number;
  packetGap?: number;
  lastTickTimestamp?: number;
  lastCandleTimestamp?: number;
  markPrice?: number;
  bidPrice?: number;
  askPrice?: number;
  candlesCount?: number;
  symbol?: string;
}

export function useMarketDataReliability(
  options: UseMarketDataReliabilityOptions
): MarketDataReliabilityReport {
  const {
    wsStatus,
    latency = 20,
    restLatencyMs = 0,
    consecutiveRestFailures = 0,
    packetGap = 350,
    lastTickTimestamp = Date.now(),
    lastCandleTimestamp,
    markPrice = 0,
    bidPrice = 0,
    askPrice = 0,
    candlesCount = 0,
    symbol = 'BTCUSD',
  } = options;

  const [tickClock, setTickClock] = useState<number>(() => Date.now());
  const prevPriceRef = useRef<number>(markPrice);
  const priceJumpDetectedRef = useRef<boolean>(false);
  const priceJumpClearTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Monitor price jump anomalies between consecutive ticks (> 3.5% instant move)
  useEffect(() => {
    if (markPrice > 0 && prevPriceRef.current > 0) {
      const pctChange = Math.abs(markPrice - prevPriceRef.current) / prevPriceRef.current;
      if (pctChange >= DATA_HEALTH_THRESHOLDS.PRICE_JUMP_ANOMALY_PCT) {
        priceJumpDetectedRef.current = true;
        if (priceJumpClearTimeoutRef.current) clearTimeout(priceJumpClearTimeoutRef.current);
        priceJumpClearTimeoutRef.current = setTimeout(() => {
          priceJumpDetectedRef.current = false;
        }, 10_000); // Alert persists for 10 seconds
      }
    }
    if (markPrice > 0) {
      prevPriceRef.current = markPrice;
    }
  }, [markPrice]);

  // Periodic 1-second pulse to refresh tickAge
  useEffect(() => {
    const timer = setInterval(() => {
      setTickClock(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return useMemo(() => {
    return evaluateMarketDataReliability({
      wsStatus,
      lastTickTimestamp,
      lastCandleTimestamp,
      latencyMs: latency,
      restLatencyMs,
      consecutiveRestFailures,
      packetGapMs: packetGap,
      markPrice,
      bidPrice,
      askPrice,
      candlesCount,
      hasPriceJumpAnomaly: priceJumpDetectedRef.current,
      nowMs: tickClock,
    });
  }, [
    wsStatus,
    lastTickTimestamp,
    lastCandleTimestamp,
    latency,
    restLatencyMs,
    consecutiveRestFailures,
    packetGap,
    markPrice,
    bidPrice,
    askPrice,
    candlesCount,
    symbol,
    tickClock,
  ]);
}
