import fs from 'fs';
import path from 'path';

export type SignalLedgerStatus = 'EXECUTED' | 'BLOCKED_GATE';
export type SignalLedgerTier = 'MICRO_15' | 'STANDARD_50';
export type SignalLedgerDirection = 'LONG' | 'SHORT';
export type SignalLedgerMode = 'LIVE' | 'PAPER';

export interface SignalLedgerRecord {
  id: string;
  timestamp: number;
  isoTime: string;
  mode: SignalLedgerMode;
  tier: SignalLedgerTier;
  strategy: string;
  direction: SignalLedgerDirection;
  aiBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  atr15mPct: number;
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  status: SignalLedgerStatus;
  blockedReason: string | null;
  linkedOrderId: string | null;
}

const MAX_SIGNAL_LEDGER_RECORDS = 2000;

export function getSignalHistoryFilePath(DATA_DIR: string): string {
  const analyticsDir = path.join(DATA_DIR, 'analytics');
  try {
    fs.mkdirSync(analyticsDir, { recursive: true });
  } catch {}
  return path.join(analyticsDir, 'signal-history.json');
}

export function loadSignalLedger(DATA_DIR: string): SignalLedgerRecord[] {
  const filePath = getSignalHistoryFilePath(DATA_DIR);
  try {
    if (!fs.existsSync(filePath)) return [];
    const content = fs.readFileSync(filePath, 'utf8');
    if (!content.trim()) return [];
    const parsed = JSON.parse(content);
    if (Array.isArray(parsed)) return parsed as SignalLedgerRecord[];
    return [];
  } catch {
    return [];
  }
}

export function saveSignalLedgerAtomic(DATA_DIR: string, records: SignalLedgerRecord[]) {
  const filePath = getSignalHistoryFilePath(DATA_DIR);
  const tmpPath = `${filePath}.tmp`;
  try {
    const capped = records.slice(-MAX_SIGNAL_LEDGER_RECORDS);
    fs.writeFileSync(tmpPath, JSON.stringify(capped, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.warn('[SignalLedger] Atomic write error:', err);
  }
}

export function appendSignalLedgerRecord(DATA_DIR: string, record: Omit<SignalLedgerRecord, 'id' | 'timestamp' | 'isoTime'> & { id?: string; timestamp?: number }) {
  const records = loadSignalLedger(DATA_DIR);
  const now = record.timestamp || Date.now();
  const newRec: SignalLedgerRecord = {
    id: record.id || `sig-ledger-${now}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: now,
    isoTime: new Date(now).toISOString(),
    mode: record.mode || 'LIVE',
    tier: record.tier || 'MICRO_15',
    strategy: record.strategy || '15m Maker Pullback',
    direction: record.direction || 'LONG',
    aiBias: record.aiBias || 'NEUTRAL',
    atr15mPct: Number(record.atr15mPct || 0.45),
    entryPrice: Number(record.entryPrice || 0),
    stopLoss: Number(record.stopLoss || 0),
    tp1: Number(record.tp1 || 0),
    status: record.status || 'EXECUTED',
    blockedReason: record.blockedReason || null,
    linkedOrderId: record.linkedOrderId || null,
  };

  records.push(newRec);
  saveSignalLedgerAtomic(DATA_DIR, records);
  return newRec;
}
