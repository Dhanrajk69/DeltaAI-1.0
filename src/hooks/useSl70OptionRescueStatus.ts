import { useCallback, useEffect, useState } from 'react';
import { useControlState } from '../context/ControlStateContext';
import { authFetch } from '../services/firebaseClient';

export interface Sl70OptionRescuePairClient {
  id: string;
  pairKey: string;
  perpSymbol: 'BTCUSD' | 'ETHUSD';
  underlying: 'BTC' | 'ETH';
  perpSide: 'LONG' | 'SHORT';
  perpProductId: number;
  perpPositionFingerprint: string;
  perpEntryPrice: number;
  perpHardSlPrice: number;
  slDistance: number;
  triggerPrice70R: number;
  triggeredAtMarkPrice: number;
  rescueType: 'COVERED_CALL' | 'COVERED_PUT';
  optionSymbol: string;
  optionProductId: number;
  optionType: 'C' | 'P';
  optionStrike: number;
  optionDelta: number;
  optionDteDays: number;
  contracts: number;
  optionGrossPremium: number;
  estFeeWithGstPerCoin: number;
  netOptionPremium: number;
  adjustedBreakevenPrice: number;
  sellOrderId: string | number | null;
  status: 'ACTIVE' | 'UNWOUND' | 'UNWIND_FAILED';
  triggeredAt: number;
  unwoundAt?: number;
  unwindReason?: string;
  unwindOrderId?: string | number | null;
  unwindError?: string;
}

export function isEligibleSl70RescuePerp(symbol?: string | null): boolean {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
  if (!clean || clean.startsWith('C-') || clean.startsWith('P-')) return false;
  return clean === 'BTCUSD' || clean === 'BTCUSDT' || clean === 'ETHUSD' || clean === 'ETHUSDT';
}

export function normalizeSl70PerpKey(symbol?: string | null): 'BTCUSD' | 'ETHUSD' | null {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
  if (!clean || clean.startsWith('C-') || clean.startsWith('P-')) return null;
  if (clean === 'BTCUSD' || clean === 'BTCUSDT') return 'BTCUSD';
  if (clean === 'ETHUSD' || clean === 'ETHUSDT') return 'ETHUSD';
  return null;
}

export function useSl70OptionRescueStatus(pollIntervalMs: number = 6000) {
  const { sl70OptionRescueArmed } = useControlState();
  const [activePairs, setActivePairs] = useState<Sl70OptionRescuePairClient[]>([]);
  const [recentHistory, setRecentHistory] = useState<Sl70OptionRescuePairClient[]>([]);
  const [updatedAt, setUpdatedAt] = useState<number>(0);

  const refresh = useCallback(async () => {
    try {
      const res = await authFetch('/api/sl70-option-rescue/status', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) {
        setActivePairs(Array.isArray(json.activePairs) ? json.activePairs : []);
        setRecentHistory(Array.isArray(json.recentHistory) ? json.recentHistory : []);
        setUpdatedAt(Number(json.updatedAt || Date.now()));
      }
    } catch {
      // Silent fallback on transient network blips
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void refresh();
      }
    }, Math.max(3000, pollIntervalMs));
    return () => clearInterval(id);
  }, [refresh, pollIntervalMs, sl70OptionRescueArmed]);

  const getActivePairForPosition = useCallback(
    (symbol?: string | null, side?: string | null): Sl70OptionRescuePairClient | null => {
      const perpKey = normalizeSl70PerpKey(symbol);
      if (!perpKey) return null;
      const normSide = String(side || '').toUpperCase().includes('SHORT') ? 'SHORT' : 'LONG';
      return (
        activePairs.find(
          (p) => p.perpSymbol === perpKey && (!side || p.perpSide === normSide)
        ) || null
      );
    },
    [activePairs]
  );

  return {
    armed: Boolean(sl70OptionRescueArmed),
    activePairs,
    recentHistory,
    updatedAt,
    getActivePairForPosition,
    refresh,
  };
}
