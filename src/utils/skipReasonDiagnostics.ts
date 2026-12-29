export interface LiveSkipReasonSummary {
  state: 'READY' | 'IN_POSITION' | 'WAITING_SIGNAL' | 'BLOCKED' | 'DISARMED';
  headline: string;
  detail: string;
  category:
    | 'ARMED_READY'
    | 'IN_POSITION'
    | 'SAFE_TRADING_GUARD'
    | 'KILL_SWITCH'
    | 'THREE_SL_HALT'
    | 'PAIR_DISARMED'
    | 'ANTI_CHOP_CAP'
    | 'POST_SL_COOLDOWN'
    | 'SPREAD_OR_MARKET_DATA'
    | 'GATE_PENDING'
    | 'MARGIN_OR_EXPOSURE'
    | 'SYSTEM_BLOCK';
  severity: 'OK' | 'INFO' | 'WARN' | 'BLOCK';
}

export interface SkipReasonFrequencyBucket {
  category: string;
  count: number;
  latestMessage: string;
  latestTimestamp: number;
}

export function normalizeSkipCategory(rawText: string): string {
  const upper = String(rawText || '').toUpperCase();
  if (!upper) return 'Other Block';
  if (upper.includes('KILL SWITCH') || upper.includes('KILL_SWITCH')) return 'Kill Switch';
  if (upper.includes('3-SL') || upper.includes('THREE_SL') || upper.includes('DAILY GUARD') || upper.includes('DAILY_LOSS')) {
    return '3-SL / Daily Guard';
  }
  if (upper.includes('SAFE TRADING GUARD') || upper.includes('HEARTBEAT') || upper.includes('RECONCIL') || upper.includes('RECOVERY')) {
    return 'Safe Trading Guard';
  }
  if (upper.includes('ANTI-CHOP') || upper.includes('ANTI_CHOP') || upper.includes('HOURLY CAP') || upper.includes('MAX_TRADES')) {
    return 'Anti-Chop Hourly Cap';
  }
  if (upper.includes('COOLDOWN') || upper.includes('POST-SL') || upper.includes('POST_SL')) {
    return 'Post-SL Cooldown';
  }
  if (upper.includes('SPREAD') || upper.includes('LIQUIDITY') || upper.includes('STALE') || upper.includes('DEGRADED')) {
    return 'Spread / Feed Health';
  }
  if (upper.includes('DISARM') || upper.includes('STANDBY') || upper.includes('AUTO-PILOT OFF') || upper.includes('NOT ARMED')) {
    return 'Pair Disarmed';
  }
  if (upper.includes('MARGIN') || upper.includes('EXPOSURE') || upper.includes('CAPITAL') || upper.includes('SIZE')) {
    return 'Margin / Risk Cap';
  }
  if (upper.includes('GATE') || upper.includes('CROSS') || upper.includes('EMA') || upper.includes('ADX') || upper.includes('CPR') || upper.includes('WAITING')) {
    return 'Gate / Setup Pending';
  }
  if (upper.includes('OPEN POSITION') || upper.includes('ALREADY OPEN') || upper.includes('PER_SYMBOL_LOCK') || upper.includes('LOCKED')) {
    return 'Open Position Lock';
  }
  if (upper.includes('HARVEST')) return 'Harvest Window Pause';
  if (upper.includes('429') || upper.includes('RATE_LIMIT') || upper.includes('API')) return 'Exchange API / 429';
  return 'Gate / Execution Skip';
}

export function deriveLiveExecutionReadiness(params: {
  symbol: string;
  isAutoPilotArmed: boolean;
  killSwitchActive: boolean;
  threeSlLocked: boolean;
  hasOpenPosition: boolean;
  marketDataStatus?: string;
  marketDataReason?: string | null;
  engineStatus?: string;
  entriesAuthorized?: boolean;
  engineBlockReason?: string | null;
  activePairDiagnostic?: {
    state?: string;
    label?: string;
    reason?: string;
    blockedReason?: string;
  } | null;
  allGatesPassed?: boolean;
  gateBlockReason?: string | null;
}): LiveSkipReasonSummary {
  const sym = String(params.symbol || 'BTCUSD').toUpperCase();

  if (params.killSwitchActive) {
    return {
      state: 'BLOCKED',
      headline: 'Kill Switch Active',
      detail: `All automated entries on ${sym} are halted until the Kill Switch is explicitly reset.`,
      category: 'KILL_SWITCH',
      severity: 'BLOCK',
    };
  }

  if (params.threeSlLocked) {
    return {
      state: 'BLOCKED',
      headline: '3-SL Daily Guard Locked',
      detail: `Consecutive stop-loss lockout is active for this session.`,
      category: 'THREE_SL_HALT',
      severity: 'BLOCK',
    };
  }

  if (params.entriesAuthorized === false) {
    const reason =
      params.engineBlockReason ||
      `Execution engine (${params.engineStatus || 'RECOVERING'}) is awaiting verification before allowing new entries.`;
    return {
      state: 'BLOCKED',
      headline: 'Safe Trading Guard Paused',
      detail: reason,
      category: 'SAFE_TRADING_GUARD',
      severity: 'BLOCK',
    };
  }

  if (params.marketDataStatus === 'DEGRADED' || params.marketDataStatus === 'CRITICAL') {
    return {
      state: 'BLOCKED',
      headline: `Feed ${params.marketDataStatus}`,
      detail: params.marketDataReason || 'WebSocket tick stream or Exchange API health is degraded; automated entries paused.',
      category: 'SPREAD_OR_MARKET_DATA',
      severity: 'BLOCK',
    };
  }

  if (params.hasOpenPosition) {
    return {
      state: 'IN_POSITION',
      headline: `Position Open on ${sym}`,
      detail: 'Sequential per-symbol lock prevents overlapping entries while Profit Ladder & SL monitor the open trade.',
      category: 'IN_POSITION',
      severity: 'INFO',
    };
  }

  const diag = params.activePairDiagnostic;
  const diagText = `${diag?.state || ''} ${diag?.label || ''} ${diag?.blockedReason || ''} ${diag?.reason || ''}`.toUpperCase();

  if (diagText.includes('ANTI-CHOP') || diagText.includes('3/3')) {
    return {
      state: 'BLOCKED',
      headline: 'Hourly Anti-Chop Cap Reached',
      detail: diag?.blockedReason || diag?.reason || `${sym} reached its hourly trade cap.`,
      category: 'ANTI_CHOP_CAP',
      severity: 'WARN',
    };
  }

  if (diagText.includes('COOLDOWN') || diagText.includes('POST-SL')) {
    return {
      state: 'BLOCKED',
      headline: 'Post-SL Cooldown Active',
      detail: diag?.blockedReason || diag?.reason || `${sym} is in post-stop-loss cooldown.`,
      category: 'POST_SL_COOLDOWN',
      severity: 'WARN',
    };
  }

  if (!params.isAutoPilotArmed) {
    return {
      state: 'DISARMED',
      headline: `Auto-Pilot Off (${sym})`,
      detail: params.allGatesPassed
        ? 'All strategy gates pass, but Auto-Pilot is disarmed for this pair.'
        : params.gateBlockReason || 'Pair is in manual observation mode until Auto-Pilot is armed.',
      category: 'PAIR_DISARMED',
      severity: 'INFO',
    };
  }

  if (diag?.blockedReason || (diag?.state && (diag.state.includes('BLOCK') || diag.state.includes('SKIP') || diag.state.includes('WAIT')))) {
    const rawDetail = diag.blockedReason || diag.reason || diag.label || 'Waiting for strategy confirmation.';
    return {
      state: String(diag.state || '').includes('WAIT') ? 'WAITING_SIGNAL' : 'BLOCKED',
      headline: diag.label || 'Entry Skipped / Waiting',
      detail: rawDetail,
      category: normalizeSkipCategory(rawDetail).includes('Gate') ? 'GATE_PENDING' : 'SYSTEM_BLOCK',
      severity: 'WARN',
    };
  }

  if (params.allGatesPassed === false) {
    return {
      state: 'WAITING_SIGNAL',
      headline: 'Waiting Strategy Gates',
      detail: params.gateBlockReason || `Monitoring closed 5m/15m bars on ${sym} until all 3 gates align.`,
      category: 'GATE_PENDING',
      severity: 'INFO',
    };
  }

  return {
    state: 'READY',
    headline: `Armed & Ready (${sym})`,
    detail: 'All safety guards, market feed, and strategy gates are aligned for execution.',
    category: 'ARMED_READY',
    severity: 'OK',
  };
}

export function summarizeSkipReasons(
  logs: Array<{
    type?: string;
    title?: string;
    message?: string;
    description?: string;
    blockedReason?: string | null;
    timestamp?: number;
    ts?: number;
    status?: string;
  }>
): SkipReasonFrequencyBucket[] {
  const map = new Map<string, SkipReasonFrequencyBucket>();

  for (const item of logs || []) {
    const t = String(item?.type || '').toUpperCase();
    const status = String(item?.status || '').toUpperCase();
    const msg = String(item?.blockedReason || item?.message || item?.description || item?.title || '').trim();
    const combinedUpper = `${t} ${status} ${msg}`.toUpperCase();

    const isSkipOrBlock =
      status === 'BLOCKED_GATE' ||
      t.includes('BLOCK') ||
      t.includes('SKIP') ||
      t.includes('RISK') ||
      t.includes('REJECT') ||
      t.includes('COOLDOWN') ||
      t.includes('KILL') ||
      t.includes('ERROR') ||
      combinedUpper.includes('BLOCKED') ||
      combinedUpper.includes('SKIPPED') ||
      combinedUpper.includes('VETO') ||
      combinedUpper.includes('REJECTED') ||
      combinedUpper.includes('COOLDOWN');

    if (!isSkipOrBlock || !msg) continue;

    const category = normalizeSkipCategory(msg);
    const ts = Number(item?.timestamp || item?.ts || 0);
    const existing = map.get(category);
    if (!existing) {
      map.set(category, {
        category,
        count: 1,
        latestMessage: msg,
        latestTimestamp: ts,
      });
    } else {
      existing.count += 1;
      if (ts >= existing.latestTimestamp) {
        existing.latestTimestamp = ts;
        existing.latestMessage = msg;
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => b.count - a.count || b.latestTimestamp - a.latestTimestamp);
}
