export type IsolatedTradingMode = 'PAPER' | 'LIVE';

export function normalizeRecordMode(mode: unknown): IsolatedTradingMode | null {
  const upper = String(mode ?? '').trim().toUpperCase();
  if (upper === 'PAPER' || upper === 'PAPER_SIM' || upper === 'SIM' || upper === 'DEMO') {
    return 'PAPER';
  }
  if (upper === 'LIVE' || upper === 'PROD' || upper === 'PRODUCTION') {
    return 'LIVE';
  }
  return null;
}

/**
 * Returns true if a trade / fill / position record originates from Paper simulation.
 * Strictly guards against untagged or mis-tagged simulated fills leaking into LIVE tabs.
 */
export function isPaperTradeRecord(rec: any): boolean {
  if (!rec || typeof rec !== 'object') return false;
  const normMode = normalizeRecordMode(rec.mode);
  if (normMode === 'PAPER') return true;

  const src = String(rec.source || '').trim().toUpperCase();
  if (src === 'PAPER_SIM' || src === 'PAPER' || src === 'SIMULATION') return true;

  const env = String(rec.executionEnvironment || '').trim().toUpperCase();
  if (env.includes('PAPER')) return true;

  const idStr = String(rec.id || '').trim().toLowerCase();
  const orderIdStr = String(rec.orderId || '').trim().toLowerCase();
  const clientOrderIdStr = String(rec.clientOrderId || '').trim().toLowerCase();
  if (
    idStr.startsWith('th-paper-') ||
    idStr.startsWith('paper-') ||
    idStr.startsWith('ord-paper-') ||
    orderIdStr.startsWith('ord-paper-') ||
    orderIdStr.startsWith('paper-') ||
    clientOrderIdStr.startsWith('paper-') ||
    clientOrderIdStr.startsWith('sim-')
  ) {
    return true;
  }

  const reasonStr = String(rec.reason || '').toUpperCase();
  if (
    reasonStr.includes('[PAPER]') ||
    reasonStr.includes('PAPER_SIM') ||
    reasonStr.includes('PAPER SIMULATION') ||
    reasonStr.includes('PAPER MODE')
  ) {
    return true;
  }

  return false;
}

/**
 * Strictly filters trade history / fill records by active mode ('PAPER' | 'LIVE'):
 * - PAPER: ONLY simulated Paper records (never LIVE or DELTA_FILL records).
 * - LIVE:  ONLY LIVE / exchange / legacy untagged non-paper records (NEVER simulated Paper fills).
 */
export function filterTradesByMode<T>(
  records: readonly T[] | null | undefined,
  activeMode: IsolatedTradingMode
): T[] {
  if (!Array.isArray(records) || records.length === 0) return [];
  if (activeMode === 'PAPER') {
    return records.filter((rec: any) => {
      if (!rec || typeof rec !== 'object') return false;
      const src = String(rec.source || '').trim().toUpperCase();
      if (src === 'DELTA_FILL') return false;
      if (normalizeRecordMode(rec.mode) === 'LIVE') return false;
      return isPaperTradeRecord(rec);
    });
  }
  return records.filter((rec: any) => {
    if (!rec || typeof rec !== 'object') return false;
    return !isPaperTradeRecord(rec);
  });
}

/**
 * Returns true if an audit log entry originates from Paper mode.
 */
export function isPaperAuditLog(log: any): boolean {
  if (!log || typeof log !== 'object') return false;
  const normMode = normalizeRecordMode(log.mode);
  if (normMode === 'PAPER') return true;
  if (normMode === 'LIVE') return false;

  const idStr = String(log.id || '').trim().toLowerCase();
  if (idStr.startsWith('paper-') || idStr.includes('-paper-')) return true;

  const text = `${log.title || ''} ${log.message || ''} ${log.description || ''}`.toUpperCase();
  if (
    text.includes('[PAPER]') ||
    text.includes('PAPER MODE') ||
    text.includes('PAPER_SIM') ||
    text.includes('PAPER TRADE')
  ) {
    return true;
  }
  return false;
}

/**
 * Strictly filters audit log entries by active mode ('PAPER' | 'LIVE').
 */
export function filterAuditLogsByMode<T>(
  logs: readonly T[] | null | undefined,
  activeMode: IsolatedTradingMode
): T[] {
  if (!Array.isArray(logs) || logs.length === 0) return [];
  if (activeMode === 'PAPER') {
    return logs.filter((log: any) => isPaperAuditLog(log));
  }
  return logs.filter((log: any) => {
    if (!log || typeof log !== 'object') return false;
    const normMode = normalizeRecordMode(log.mode);
    if (normMode === 'PAPER') return false;
    return !isPaperAuditLog(log);
  });
}

/**
 * Tags a trade record with an explicit `mode: 'PAPER' | 'LIVE'` field without mutating the input object.
 */
export function tagTradeWithMode<T extends Record<string, any>>(
  trade: T,
  mode: IsolatedTradingMode
): T & { mode: IsolatedTradingMode } {
  return {
    ...trade,
    mode,
  };
}
