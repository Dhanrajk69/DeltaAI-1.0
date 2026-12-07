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
      text: 'text-emerald-400',
      bg: 'bg-emerald-500/15',
      border: 'border-emerald-500/40',
      badge: 'text-emerald-400 bg-emerald-500/15 border border-emerald-500/40',
      solidButton:
        'bg-emerald-600 hover:bg-emerald-500 border border-emerald-400/60 text-white shadow-[0_0_20px_rgba(16,185,129,0.35),inset_0_1px_1px_rgba(255,255,255,0.25)]',
      dot: 'bg-emerald-400',
      icon: 'text-emerald-400',
      label: 'LONG',
    };
  }

  if (tone === 'BEARISH') {
    return {
      tone: 'BEARISH',
      text: 'text-rose-400',
      bg: 'bg-rose-500/15',
      border: 'border-rose-500/40',
      badge: 'text-rose-400 bg-rose-500/15 border border-rose-500/40',
      solidButton:
        'bg-rose-600 hover:bg-rose-500 border border-rose-400/60 text-white shadow-[0_0_20px_rgba(244,63,94,0.35),inset_0_1px_1px_rgba(255,255,255,0.25)]',
      dot: 'bg-rose-400',
      icon: 'text-rose-400',
      label: 'SHORT',
    };
  }

  return {
    tone: 'NEUTRAL',
    text: 'text-slate-400',
    bg: 'bg-slate-500/10',
    border: 'border-slate-500/30',
    badge: 'text-slate-400 bg-slate-500/10 border border-slate-500/30',
    solidButton: 'bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200',
    dot: 'bg-slate-400',
    icon: 'text-slate-400',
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
