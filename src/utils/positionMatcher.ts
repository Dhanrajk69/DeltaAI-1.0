export interface MatchablePosition {
  id?: string | number | null;
  product_id?: string | number | null;
  symbol?: string | null;
  rawSymbol?: string | null;
  product_symbol?: string | null;
  mode?: 'PAPER' | 'LIVE' | string | null;
}

/**
 * Normalizes perpetual contract aliases (`BTCUSDT` <-> `BTCUSD`, `ETHUSDT` <-> `ETHUSD`)
 * while preserving option contract identifiers (`C-...`, `P-...`) verbatim (uppercased).
 */
export function normalizeContractSymbol(symbol?: string | number | null): string {
  const up = String(symbol ?? '').toUpperCase().trim();
  if (!up) return '';
  if (up.startsWith('C-') || up.startsWith('P-')) return up;
  if (up.endsWith('USDT') && up.length > 4) {
    return `${up.slice(0, -4)}USD`;
  }
  return up;
}

/**
 * Returns the canonical match identifier for closing a position row, preferring
 * explicit position ID, then Delta product_id, then raw/product/display symbol.
 */
export function resolvePositionCloseKey(pos: MatchablePosition | null | undefined): string {
  if (!pos) return '';
  const id = pos.id != null ? String(pos.id).trim() : '';
  if (id) return id;
  const pid = pos.product_id != null && pos.product_id !== '' ? String(pos.product_id).trim() : '';
  if (pid) return pid;
  const raw = pos.rawSymbol != null ? String(pos.rawSymbol).trim() : '';
  if (raw) return raw;
  const prod = pos.product_symbol != null ? String(pos.product_symbol).trim() : '';
  if (prod) return prod;
  return pos.symbol != null ? String(pos.symbol).trim() : '';
}

/**
 * Matches a position against a close identifier (or optional extra symbol/product_id)
 * by exact `id`, `product_id`, or normalized contract symbol (`BTCUSDT` <-> `BTCUSD`).
 */
export function matchesPositionIdentifier(
  pos: MatchablePosition | null | undefined,
  identifier: string | number | null | undefined,
  extras?: {
    symbol?: string | null;
    rawSymbol?: string | null;
    product_id?: string | number | null;
  }
): boolean {
  if (!pos) return false;

  const rawId = String(identifier ?? '').trim();
  const normId = normalizeContractSymbol(rawId);
  const rawIdUpper = rawId.toUpperCase();

  const posId = pos.id != null ? String(pos.id).trim() : '';
  const posPid = pos.product_id != null && pos.product_id !== '' ? String(pos.product_id).trim() : '';

  if (rawId && posId && posId === rawId) return true;
  if (rawIdUpper && posId && posId.toUpperCase() === rawIdUpper) return true;
  if (rawId && posPid && posPid === rawId) return true;

  if (extras?.product_id != null && extras.product_id !== '' && posPid) {
    if (posPid === String(extras.product_id).trim()) return true;
  }

  const posSymbols = [pos.symbol, pos.rawSymbol, pos.product_symbol]
    .map((s) => normalizeContractSymbol(s))
    .filter(Boolean);

  if (normId && posSymbols.includes(normId)) return true;

  const extraSymbols = [extras?.symbol, extras?.rawSymbol]
    .map((s) => normalizeContractSymbol(s))
    .filter(Boolean);

  if (extraSymbols.length > 0 && posSymbols.some((ps) => extraSymbols.includes(ps))) {
    return true;
  }

  return false;
}
