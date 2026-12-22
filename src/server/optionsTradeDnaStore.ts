import fs from 'fs';
import path from 'path';
import type { OptionsPerformanceAnalytics, OptionsTradeDnaRecord } from '../types';

const OPTIONS_DNA_FILENAME = 'options_trade_dna.jsonl';

export function getOptionsTradeDnaFilePath(dataDir: string): string {
  return path.join(dataDir, 'analytics', OPTIONS_DNA_FILENAME);
}

/**
 * Appends or updates an Options Trade DNA record cleanly in `analytics/options_trade_dna.jsonl`.
 * Strictly isolated from Perpetuals Trade DNA logs.
 */
export function recordOptionsTradeDna(
  dataDir: string,
  record: OptionsTradeDnaRecord
): OptionsTradeDnaRecord {
  const filePath = getOptionsTradeDnaFilePath(dataDir);
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const existing = loadOptionsTradeDnaHistory(dataDir, 2000);
    const idx = existing.findIndex(
      (r) =>
        r.dnaId === record.dnaId ||
        (r.strategyGroupId && r.strategyGroupId === record.strategyGroupId && r.closedAt === null)
    );
    if (idx >= 0) {
      existing[idx] = { ...existing[idx], ...record };
      const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        existing.map((item) => JSON.stringify(item)).join('\n') + '\n',
        'utf8'
      );
      fs.renameSync(tmp, filePath);
    } else {
      fs.appendFileSync(filePath, JSON.stringify(record) + '\n', 'utf8');
    }
  } catch (err: any) {
    console.warn('[OptionsTradeDna] Persist error:', err?.message || err);
  }
  return record;
}

export function loadOptionsTradeDnaHistory(
  dataDir: string,
  limit = 200
): OptionsTradeDnaRecord[] {
  const filePath = getOptionsTradeDnaFilePath(dataDir);
  try {
    if (!fs.existsSync(filePath)) return [];
    const lines = fs
      .readFileSync(filePath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const parsed: OptionsTradeDnaRecord[] = [];
    for (const line of lines) {
      try {
        parsed.push(JSON.parse(line));
      } catch {}
    }
    parsed.sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
    return parsed.slice(0, Math.max(1, limit));
  } catch {
    return [];
  }
}

/**
 * Computes institutional Options-only Performance Analytics strictly isolated from Perpetuals.
 */
export function computeOptionsPerformanceAnalytics(
  records: OptionsTradeDnaRecord[]
): OptionsPerformanceAnalytics {
  const closed = records
    .filter((r) => r.closedAt !== null && r.lifecycleState === 'CLOSED')
    .sort((a, b) => (a.closedAt || 0) - (b.closedAt || 0));

  let winningTrades = 0;
  let losingTrades = 0;
  let sumWin = 0;
  let sumLoss = 0;
  let realizedNetPnlUsd = 0;
  let totalFeesPaidUsd = 0;
  let totalHoldMin = 0;

  let equity = 0;
  let peakEquity = 0;
  let maxDrawdownUsd = 0;

  const byStrategy: OptionsPerformanceAnalytics['byStrategy'] = {};
  const byExpiryMode: OptionsPerformanceAnalytics['byExpiryMode'] = {};
  const byVolRegime: OptionsPerformanceAnalytics['byVolRegime'] = {};

  for (const r of closed) {
    const net = Number(r.realizedNetPnlUsd) || 0;
    const fees = Number(r.totalFeesAndGstUsd) || 0;
    realizedNetPnlUsd += net;
    totalFeesPaidUsd += fees;

    if (net > 0) {
      winningTrades++;
      sumWin += net;
    } else if (net < 0) {
      losingTrades++;
      sumLoss += Math.abs(net);
    }

    equity += net;
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity - equity;
    if (dd > maxDrawdownUsd) maxDrawdownUsd = dd;

    if (r.closedAt && r.openedAt && r.closedAt >= r.openedAt) {
      totalHoldMin += (r.closedAt - r.openedAt) / 60_000;
    }

    const addBucket = (
      map: Record<string, { trades: number; wins: number; netPnlUsd: number; winRatePct: number }>,
      key: string
    ) => {
      if (!map[key]) {
        map[key] = { trades: 0, wins: 0, netPnlUsd: 0, winRatePct: 0 };
      }
      map[key].trades++;
      if (net > 0) map[key].wins++;
      map[key].netPnlUsd = +(map[key].netPnlUsd + net).toFixed(2);
      map[key].winRatePct = +((map[key].wins / map[key].trades) * 100).toFixed(1);
    };

    addBucket(byStrategy, r.strategyName || 'Unknown');
    addBucket(byExpiryMode, r.expiryMode || 'OTHER');
    addBucket(byVolRegime, r.volatilityRegime || 'UNKNOWN');
  }

  const totalTrades = closed.length;
  const winRatePct = totalTrades > 0 ? +((winningTrades / totalTrades) * 100).toFixed(1) : 0;
  const avgWinUsd = winningTrades > 0 ? +(sumWin / winningTrades).toFixed(2) : 0;
  const avgLossUsd = losingTrades > 0 ? +(sumLoss / losingTrades).toFixed(2) : 0;
  const profitFactor =
    sumLoss > 0 ? +(sumWin / sumLoss).toFixed(2) : sumWin > 0 ? 99.9 : 0;
  const expectancyUsd =
    totalTrades > 0 ? +(realizedNetPnlUsd / totalTrades).toFixed(2) : 0;
  const avgHoldMinutes = totalTrades > 0 ? +(totalHoldMin / totalTrades).toFixed(1) : 0;

  return {
    totalTrades,
    winningTrades,
    losingTrades,
    winRatePct,
    realizedNetPnlUsd: +realizedNetPnlUsd.toFixed(2),
    totalFeesPaidUsd: +totalFeesPaidUsd.toFixed(2),
    avgWinUsd,
    avgLossUsd,
    profitFactor,
    expectancyUsd,
    maxDrawdownUsd: +maxDrawdownUsd.toFixed(2),
    avgHoldMinutes,
    byStrategy,
    byExpiryMode,
    byVolRegime,
  };
}
