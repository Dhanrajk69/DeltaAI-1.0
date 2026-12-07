import { getPairSpec, normalizeContractsInput } from './pairSpecs';

export function getContractUnitForSymbol(symbol: string): number {
  return getPairSpec(symbol).contractSize;
}

export function getContractsForLot(symbol: string, lotSize: number): number {
  return normalizeContractsInput(lotSize, symbol, 1);
}

export function floorLotToUnit(lot: number, unit: number): number {
  if (!Number.isFinite(lot) || lot <= unit) return unit;
  if (unit >= 1) return Math.max(1, Math.floor(lot));
  const inv = Math.round(1 / unit);
  return Math.max(unit, +(Math.floor(lot * inv) / inv).toFixed(4));
}

export function roundLotToUnit(lot: number, unit: number): number {
  if (!Number.isFinite(lot) || lot <= unit) return unit;
  if (unit >= 1) return Math.max(1, Math.round(lot));
  const inv = Math.round(1 / unit);
  return Math.max(unit, +(Math.round(lot * inv) / inv).toFixed(4));
}
