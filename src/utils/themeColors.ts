export type DirectionalTone = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export interface SideColorClasses {
  tone: DirectionalTone;
  text: string;
  bg: string;
  border: string;
  badge: string;
  solidButton: string;
  dot: string;
  icon: string;
  label: string;
}

/**
 * Canonical global directional color helper for DeltaAI.
 * Enforces a strict, unified directional standard everywhere a trade side
 * (`LONG` / `SHORT` / `BUY` / `SELL`) or market regime (`BULLISH` / `BEARISH` / `NEUTRAL` / `WAIT`)
 * is rendered:
 *   - LONG / BUY / BULLISH   -> Green (emerald)
 *   - SHORT / SELL / BEARISH -> Red (rose)
 *   - NEUTRAL / WAIT         -> Neutral Slate
 */
export function resolveDirectionalTone(raw?: string | null): DirectionalTone {
  const norm = String(raw || '')
    .trim()
    .toUpperCase();
  if (
    norm === 'LONG' ||
    norm === 'BUY' ||
    norm === 'BULL' ||
    norm === 'BULLISH' ||
    norm === 'BUY_LONG' ||
    norm === 'CALL' ||
    norm.startsWith('LONG') ||
    norm.startsWith('BULL')
  ) {
    return 'BULLISH';
  }
  if (
    norm === 'SHORT' ||
    norm === 'SELL' ||
    norm === 'BEAR' ||
    norm === 'BEARISH' ||
    norm === 'SELL_SHORT' ||
    norm === 'PUT' ||
    norm.startsWith('SHORT') ||
    norm.startsWith('BEAR')
  ) {
    return 'BEARISH';
  }
  return 'NEUTRAL';
}

export function getSideColorClasses(sideOrRegime?: string | null): SideColorClasses {
  const tone = resolveDirectionalTone(sideOrRegime);

  if (tone === 'BULLISH') {
    return {
      tone: 'BULLISH',
      text: 'text-[#10B981]',
      bg: 'bg-[#141E30]',
      border: 'border-[#23324B]',
      badge: 'text-[#10B981] bg-[#1B283E] border border-[#23324B] font-semibold',
      solidButton:
        'bg-[#10B981] hover:bg-[#34D399] border-0 text-[#022C22] font-bold shadow-none',
      dot: 'bg-[#10B981]',
      icon: 'text-[#10B981]',
      label: 'LONG',
    };
  }

  if (tone === 'BEARISH') {
    return {
      tone: 'BEARISH',
      text: 'text-[#F87171]',
      bg: 'bg-[#141E30]',
      border: 'border-[#23324B]',
      badge: 'text-[#F87171] bg-[#1B283E] border border-[#23324B] font-semibold',
      solidButton:
        'bg-[#F87171] hover:bg-[#FCA5A5] border-0 text-[#1C1C1C] font-bold shadow-none',
      dot: 'bg-[#F87171]',
      icon: 'text-[#F87171]',
      label: 'SHORT',
    };
  }

  return {
    tone: 'NEUTRAL',
    text: 'text-[#94A3B8]',
    bg: 'bg-[#141E30]',
    border: 'border-[#23324B]',
    badge: 'text-[#94A3B8] bg-[#141E30] border border-[#23324B]',
    solidButton: 'bg-[#1B283E] hover:bg-[#141E30] border border-[#23324B] text-[#E2E8F0]',
    dot: 'bg-[#94A3B8]',
    icon: 'text-[#94A3B8]',
    label: 'NEUTRAL',
  };
}

/**
 * Global PnL polarity helper (> 0 Green, < 0 Red, === 0 Neutral Slate).
 */
export function getPnlColorClasses(value: number | null | undefined): SideColorClasses {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num) || Math.abs(num) < 1e-6) {
    return getSideColorClasses('NEUTRAL');
  }
  return num > 0 ? getSideColorClasses('LONG') : getSideColorClasses('SHORT');
}
