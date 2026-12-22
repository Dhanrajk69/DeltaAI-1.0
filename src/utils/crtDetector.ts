import type { Candle } from './fvgDetector';

export type CrtSweepType = 'BULLISH_CRT' | 'BEARISH_CRT';

export interface CrtSweepEvent {
  id: string;
  type: CrtSweepType;
  c1Index: number;
  c1Time: number;
  c2Index: number;
  c2Time: number;
  sweepPrice: number; // C2.low for bullish, C2.high for bearish
  rangeBoundary: number; // C1.low for bullish, C1.high for bearish
  volume: number;
  maxPrecedingVolume: number;
  volumeRatio: number; // volume / maxPrecedingVolume
  status: 'ACTIVE' | 'EXPIRED' | 'INVALIDATED';
  barsRemaining: number; // 3 down to 0
  invalidationPrice: number; // C2.low for bullish, C2.high for bearish
}

export interface CrtAnalysisResult {
  activeBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  activeEvent: CrtSweepEvent | null;
  sweepEvents: CrtSweepEvent[];
  biasLabel: string;
  remainingBars: number;
}

export function detectCandleRangeTheorySweeps(candles1H: Candle[]): CrtAnalysisResult {
  if (!Array.isArray(candles1H) || candles1H.length < 26) {
    return {
      activeBias: 'NEUTRAL',
      activeEvent: null,
      sweepEvents: [],
      biasLabel: 'NEUTRAL — No 24H Vol Sweep',
      remainingBars: 0,
    };
  }

  const events: CrtSweepEvent[] = [];

  // Evaluate closed 1H candle pairs [C1, C2] starting from index 24 up to candles1H.length - 1
  for (let i = 24; i < candles1H.length; i++) {
    const c1 = candles1H[i - 1];
    const c2 = candles1H[i];
    const c2Vol = c2.volume || 0;

    // Get preceding 24 closed 1H candles (from i - 24 to i - 1)
    const preceding24 = candles1H.slice(i - 24, i);
    const maxPrecedingVolume = Math.max(...preceding24.map((c) => c.volume || 0), 1);

    // Bullish 1H CRT Sweep: C2.low < C1.low AND C2.close > C1.low AND volume > max(preceding 24)
    if (c2.low < c1.low && c2.close > c1.low && c2Vol > maxPrecedingVolume) {
      const volumeRatio = +(c2Vol / maxPrecedingVolume).toFixed(2);
      events.push({
        id: `crt-bull-${i}-${c2.time}`,
        type: 'BULLISH_CRT',
        c1Index: i - 1,
        c1Time: c1.time,
        c2Index: i,
        c2Time: c2.time,
        sweepPrice: c2.low,
        rangeBoundary: c1.low,
        volume: c2Vol,
        maxPrecedingVolume,
        volumeRatio,
        status: 'ACTIVE',
        barsRemaining: 3,
        invalidationPrice: c2.low,
      });
    }

    // Bearish 1H CRT Sweep: C2.high > C1.high AND C2.close < C1.high AND volume > max(preceding 24)
    if (c2.high > c1.high && c2.close < c1.high && c2Vol > maxPrecedingVolume) {
      const volumeRatio = +(c2Vol / maxPrecedingVolume).toFixed(2);
      events.push({
        id: `crt-bear-${i}-${c2.time}`,
        type: 'BEARISH_CRT',
        c1Index: i - 1,
        c1Time: c1.time,
        c2Index: i,
        c2Time: c2.time,
        sweepPrice: c2.high,
        rangeBoundary: c1.high,
        volume: c2Vol,
        maxPrecedingVolume,
        volumeRatio,
        status: 'ACTIVE',
        barsRemaining: 3,
        invalidationPrice: c2.high,
      });
    }
  }

  // Update status, expiry (3 bars), and invalidation (subsequent 1H close beyond C2.low / C2.high)
  for (const event of events) {
    const triggerIndex = event.c2Index;
    let barsPassed = 0;
    let invalidated = false;

    for (let j = triggerIndex + 1; j < candles1H.length; j++) {
      const c = candles1H[j];
      barsPassed++;

      if (event.type === 'BULLISH_CRT') {
        // Invalidated by subsequent 1H close beyond C2.low
        if (c.close < event.invalidationPrice) {
          invalidated = true;
          event.status = 'INVALIDATED';
          break;
        }
      } else {
        // Invalidated by subsequent 1H close beyond C2.high
        if (c.close > event.invalidationPrice) {
          invalidated = true;
          event.status = 'INVALIDATED';
          break;
        }
      }
    }

    if (!invalidated) {
      const remaining = Math.max(0, 3 - barsPassed);
      event.barsRemaining = remaining;
      if (remaining === 0) {
        event.status = 'EXPIRED';
      } else {
        event.status = 'ACTIVE';
      }
    }
  }

  // Find most recent active event
  const activeEvents = events
    .filter((e) => e.status === 'ACTIVE' && e.barsRemaining > 0)
    .sort((a, b) => b.c2Index - a.c2Index);

  const activeEvent = activeEvents.length > 0 ? activeEvents[0] : null;

  let activeBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let biasLabel = 'NEUTRAL — No 24H Vol Sweep';
  let remainingBars = 0;

  if (activeEvent) {
    activeBias = activeEvent.type === 'BULLISH_CRT' ? 'BULLISH' : 'BEARISH';
    remainingBars = activeEvent.barsRemaining;
    const hoursLeft = remainingBars;
    const minutesLeft = 0; // approximate per hour bar
    biasLabel = `ACTIVE: ${activeEvent.type === 'BULLISH_CRT' ? 'BULLISH' : 'BEARISH'} CRT · ${hoursLeft}h${minutesLeft > 0 ? ` ${minutesLeft}m` : ''} left (${activeEvent.volumeRatio}x 24H Vol)`;
  }

  // Sort all events for chart rendering (most recent first)
  events.sort((a, b) => b.c2Index - a.c2Index);

  return {
    activeBias,
    activeEvent,
    sweepEvents: events.slice(0, 10), // keep recent 10 for chart overlay
    biasLabel,
    remainingBars,
  };
}
