import fs from 'fs';
import path from 'path';

export interface PersistedPaperPortfolio {
  totalEquity: number;
  availableBalance: number;
  marginUsed: number;
  initialCapital: number;
  dailyPnl: number;
  dailyPnlPercent: number;
  realisedPnlTotal: number;
  unrealisedPnlTotal: number;
  tradesToday: number;
  winRate: number;
}

export interface PersistedPaperPendingOrder {
  orderId: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  contracts: number;
  size: number;
  limitPrice: number;
  stopLoss?: number;
  takeProfit?: number;
  tp1?: number;
  tp2?: number;
  leverage: number;
  strategy: string;
  submittedAt: number;
}

export interface PersistedPaperAccountState {
  version: number;
  updatedAt: number;
  updatedAtUtc: string;
  portfolio: PersistedPaperPortfolio;
  activePositions: any[];
  pendingOrders: PersistedPaperPendingOrder[];
}

export const DEFAULT_PAPER_PORTFOLIO: PersistedPaperPortfolio = {
  totalEquity: 1000.0,
  availableBalance: 1000.0,
  marginUsed: 0.0,
  initialCapital: 1000.0,
  dailyPnl: 0.0,
  dailyPnlPercent: 0.0,
  realisedPnlTotal: 0.0,
  unrealisedPnlTotal: 0.0,
  tradesToday: 0,
  winRate: 0.0,
};

export function getPaperAccountStatePath(dataDir: string): string {
  return path.join(path.resolve(dataDir || '.'), 'paper-account-state.json');
}

function sanitizePortfolio(raw: any): PersistedPaperPortfolio {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PAPER_PORTFOLIO };
  }
  const num = (v: any, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    totalEquity: num(raw.totalEquity, DEFAULT_PAPER_PORTFOLIO.totalEquity),
    availableBalance: num(raw.availableBalance, DEFAULT_PAPER_PORTFOLIO.availableBalance),
    marginUsed: Math.max(0, num(raw.marginUsed, DEFAULT_PAPER_PORTFOLIO.marginUsed)),
    initialCapital: Math.max(1, num(raw.initialCapital, DEFAULT_PAPER_PORTFOLIO.initialCapital)),
    dailyPnl: num(raw.dailyPnl, 0),
    dailyPnlPercent: num(raw.dailyPnlPercent, 0),
    realisedPnlTotal: num(raw.realisedPnlTotal, 0),
    unrealisedPnlTotal: num(raw.unrealisedPnlTotal, 0),
    tradesToday: Math.max(0, Math.round(num(raw.tradesToday, 0))),
    winRate: Math.max(0, Math.min(100, num(raw.winRate, 0))),
  };
}

export function loadPaperAccountState(dataDir: string): PersistedPaperAccountState {
  const filePath = getPaperAccountStatePath(dataDir);
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (raw.trim()) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const positions = Array.isArray(parsed.activePositions)
            ? parsed.activePositions.filter((p: any) => p && typeof p.symbol === 'string' && Number(p.size || 0) > 0)
            : [];
          const pendingOrders = Array.isArray(parsed.pendingOrders) ? parsed.pendingOrders : [];
          return {
            version: Number(parsed.version || 1),
            updatedAt: Number(parsed.updatedAt || Date.now()),
            updatedAtUtc: String(parsed.updatedAtUtc || new Date().toISOString()),
            portfolio: sanitizePortfolio(parsed.portfolio),
            activePositions: positions,
            pendingOrders,
          };
        }
      }
    }
  } catch (err: any) {
    console.warn('[PaperAccountStore] Failed to load paper-account-state.json:', err?.message || err);
  }
  const now = Date.now();
  return {
    version: 1,
    updatedAt: now,
    updatedAtUtc: new Date(now).toISOString(),
    portfolio: { ...DEFAULT_PAPER_PORTFOLIO },
    activePositions: [],
    pendingOrders: [],
  };
}

export function savePaperAccountState(
  dataDir: string,
  state: {
    portfolio: PersistedPaperPortfolio;
    activePositions: any[];
    pendingOrders?: PersistedPaperPendingOrder[];
  }
): PersistedPaperAccountState {
  const resolvedDir = path.resolve(dataDir || '.');
  const filePath = getPaperAccountStatePath(resolvedDir);
  const now = Date.now();
  const payload: PersistedPaperAccountState = {
    version: 1,
    updatedAt: now,
    updatedAtUtc: new Date(now).toISOString(),
    portfolio: sanitizePortfolio(state.portfolio),
    activePositions: Array.isArray(state.activePositions)
      ? state.activePositions.map((p) => ({ ...p, mode: 'PAPER' }))
      : [],
    pendingOrders: Array.isArray(state.pendingOrders) ? [...state.pendingOrders] : [],
  };
  try {
    if (!fs.existsSync(resolvedDir)) {
      fs.mkdirSync(resolvedDir, { recursive: true });
    }
    const tmp = `${filePath}.${process.pid}.${now}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err: any) {
    console.error('[PaperAccountStore] Atomic save failed:', err?.message || err);
  }
  return payload;
}

export function resetPaperAccountState(
  dataDir: string,
  initialCapital: number = DEFAULT_PAPER_PORTFOLIO.initialCapital
): PersistedPaperAccountState {
  const cap = Number.isFinite(initialCapital) && initialCapital > 0 ? +initialCapital.toFixed(2) : 1000.0;
  return savePaperAccountState(dataDir, {
    portfolio: {
      ...DEFAULT_PAPER_PORTFOLIO,
      totalEquity: cap,
      availableBalance: cap,
      initialCapital: cap,
    },
    activePositions: [],
    pendingOrders: [],
  });
}
