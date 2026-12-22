import { Candle, FairValueGap } from './fvgDetector';

export interface FvgIntelligenceScore {
  fvgId: string;
  qualityGrade: 'A+' | 'A' | 'B' | 'C';
  qualityScore: number; // 0..100
  displacementScore: number; // 0..100
  zoneType: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  eqhEqlDetected: boolean;
  notes: string[];
}

export function computeFvgIntelligence(
  fvg: FairValueGap,
  candles: Candle[],
  dailyRange: { high: number; low: number }
): FvgIntelligenceScore {
  const notes: string[] = [];
  const rangeMid = (dailyRange.high + dailyRange.low) / 2;
  const fvgMid = fvg.ceMidpoint;

  let zoneType: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM' = 'EQUILIBRIUM';
  if (fvgMid > dailyRange.low + (dailyRange.high - dailyRange.low) * 0.55) {
    zoneType = 'PREMIUM';
    notes.push('Located in Premium zone (>55% of daily range)');
  } else if (fvgMid < dailyRange.high - (dailyRange.high - dailyRange.low) * 0.55) {
    zoneType = 'DISCOUNT';
    notes.push('Located in Discount zone (<45% of daily range)');
  } else {
    notes.push('Located near Equilibrium midpoint (45%–55%)');
  }

  // Displacement score based on FVG gap ATR ratio
  const dispScore = Math.min(100, Math.round(fvg.gapAtrRatio * 35 + (fvg.type === 'BULLISH' ? 25 : 25)));
  notes.push(`Displacement score: ${dispScore}/100 (Gap/ATR ratio: ${fvg.gapAtrRatio}x)`);

  // Detect equal highs / lows near C1/C2
  let eqhEql = false;
  if (candles.length > 5 && fvg.c1Index > 0 && fvg.c1Index < candles.length) {
    const c1 = candles[fvg.c1Index];
    const prev = candles[fvg.c1Index - 1];
    if (Math.abs(c1.high - prev.high) / c1.high < 0.0015 || Math.abs(c1.low - prev.low) / c1.low < 0.0015) {
      eqhEql = true;
      notes.push('Equal Highs / Lows (EQH/EQL) liquidity pool swept prior to FVG formation');
    }
  }

  let qualityScore = Math.round(dispScore * 0.5 + (eqhEql ? 25 : 10) + (fvg.gapHeight > 0 ? 25 : 10));
  qualityScore = Math.max(10, Math.min(100, qualityScore));

  let qualityGrade: 'A+' | 'A' | 'B' | 'C' = 'C';
  if (qualityScore >= 85) qualityGrade = 'A+';
  else if (qualityScore >= 70) qualityGrade = 'A';
  else if (qualityScore >= 55) qualityGrade = 'B';

  return {
    fvgId: fvg.id,
    qualityGrade,
    qualityScore,
    displacementScore: dispScore,
    zoneType,
    eqhEqlDetected: eqhEql,
    notes,
  };
}
