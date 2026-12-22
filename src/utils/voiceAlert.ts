import { isGlobalAudioMuted } from '../hooks/useSoundEffects';
import { shouldDispatchVoiceAlert } from './notificationGuard';

export const AI_VOICE_URI_STORAGE_KEY = 'delta_ai_voice_uri';
export const VOICE_ENABLED_STORAGE_KEY = 'delta_voice_assistant_enabled';
export const VOICE_SETTINGS_EVENT = 'delta-voice-settings-changed';
export const VOICE_ACTIVATED_PHRASE = 'DeltaAI voice alerts activated';
export const ANNOUNCED_VOICE_EVENTS_STORAGE_KEY = 'deltaai_announced_voice_events_v1';

export const VOICE_DEDUPE_COOLDOWN_MS = 45_000;

export const DEFAULT_VOICE_CADENCE = {
  pitch: 1.0,
  rate: 1.02,
  volume: 1,
} as const;

export interface VoiceAlertOptions {
  rate?: number;
  pitch?: number;
  volume?: number;
  force?: boolean;
  urgent?: boolean;
  eventKey?: string;
  bypassCooldown?: boolean;
  onEnd?: () => void;
}

interface QueuedVoiceItem {
  text: string;
  options: VoiceAlertOptions;
}

/**
 * Deduplication cache keyed by normalized message text (`text:...`) and optional
 * unique `eventKey` (`event:...`) mapped to last spoken timestamp (ms).
 */
export const recentlySpokenMap = new Map<string, number>();

/**
 * SessionStorage-backed deduplication set so refreshing the browser NEVER replays
 * historical fills or audit-log events.
 */
const announcedEventIds = new Set<string>();
let announcedIdsHydrated = false;

function hydrateAnnouncedEventIds(): void {
  if (announcedIdsHydrated || typeof window === 'undefined') return;
  announcedIdsHydrated = true;
  try {
    const raw = window.sessionStorage.getItem(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === 'string' && id.trim()) {
          announcedEventIds.add(id.trim());
        }
      }
    }
  } catch {
    // Ignore storage access errors in private browsing
  }
}

function persistAnnouncedEventIds(): void {
  if (typeof window === 'undefined') return;
  try {
    const latest = Array.from(announcedEventIds).slice(-600);
    window.sessionStorage.setItem(ANNOUNCED_VOICE_EVENTS_STORAGE_KEY, JSON.stringify(latest));
  } catch {
    // Ignore storage quota errors
  }
}

export function hasAnnouncedVoiceEvent(eventId: string): boolean {
  hydrateAnnouncedEventIds();
  const key = String(eventId || '').trim();
  if (!key) return false;
  return announcedEventIds.has(key) || recentlySpokenMap.has(`event:${key}`);
}

export function markVoiceEventAnnounced(eventId: string): void {
  hydrateAnnouncedEventIds();
  const key = String(eventId || '').trim();
  if (!key) return;
  announcedEventIds.add(key);
  recentlySpokenMap.set(`event:${key}`, Date.now());
  persistAnnouncedEventIds();
}

/**
 * Seeds existing historical audit-log and fill IDs on first mount so page reloads
 * never replay past trades.
 */
export function seedAnnouncedVoiceEvents(eventIds: string[]): void {
  hydrateAnnouncedEventIds();
  let mutated = false;
  for (const rawId of eventIds) {
    const key = String(rawId || '').trim();
    if (!key) continue;
    if (!announcedEventIds.has(key)) {
      announcedEventIds.add(key);
      recentlySpokenMap.set(`event:${key}`, Date.now());
      mutated = true;
    }
  }
  if (mutated) {
    persistAnnouncedEventIds();
  }
}

const NATURAL_ENGLISH_TOKENS = [
  'natural',
  'female',
  'woman',
  'aria',
  'jenny',
  'samantha',
  'zira',
  'heera',
  'neerja',
  'raveena',
  'google',
];

/**
 * Strong references to active SpeechSynthesisUtterance instances until onend/onerror
 * so Chromium garbage collection never cancels speech mid-sentence.
 */
export const activeUtterances = new Set<SpeechSynthesisUtterance>();

const speechQueue: QueuedVoiceItem[] = [];
let isProcessingQueue = false;
let cachedResolvedVoice: SpeechSynthesisVoice | null = null;
let voicesChangedBound = false;
let autoplayUnlockBound = false;
let autoplayUnlocked = false;
let activeUtteranceToken = 0;

function normalizeLang(lang?: string): string {
  return (lang || '').replace('_', '-').toLowerCase();
}

function isPreferredEnglishLocale(lang?: string): boolean {
  const norm = normalizeLang(lang);
  return norm.startsWith('en-in') || norm.startsWith('en-us');
}

function isTargetEnglishLocale(lang?: string): boolean {
  const norm = normalizeLang(lang);
  return norm.startsWith('en-in') || norm.startsWith('en-us') || norm.startsWith('en-gb');
}

function isAnyEnglish(lang?: string): boolean {
  return normalizeLang(lang).startsWith('en');
}

let voiceAlertsEnabledMemory = true;
let selectedVoiceUriMemory: string | null = null;

export function setVoiceAlertsEnabledMemory(enabled: boolean): void {
  voiceAlertsEnabledMemory = Boolean(enabled);
}

export function isVoiceAlertsEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  if (isGlobalAudioMuted()) return false;
  return voiceAlertsEnabledMemory;
}

export function persistSelectedVoiceUri(voice: SpeechSynthesisVoice | null): void {
  if (!voice?.voiceURI) return;
  selectedVoiceUriMemory = voice.voiceURI;
}

/**
 * Resolves an explicit English-only voice (`en-IN` or `en-US` prioritized, natural voices first).
 */
export function resolvePreferredEnglishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!Array.isArray(voices) || voices.length === 0) return null;

  const byName = (v: SpeechSynthesisVoice) => (v.name || '').toLowerCase();

  // Tier 1: High-clarity en-IN / en-US voices
  const tier1 =
    voices.find((v) => normalizeLang(v.lang).startsWith('en-in') && NATURAL_ENGLISH_TOKENS.some((t) => byName(v).includes(t))) ||
    voices.find((v) => byName(v).includes('google us english')) ||
    voices.find((v) => byName(v).includes('microsoft aria online')) ||
    voices.find((v) => byName(v).includes('microsoft jenny online')) ||
    voices.find((v) => byName(v).includes('microsoft neerja')) ||
    voices.find((v) => byName(v).includes('microsoft heera')) ||
    voices.find((v) => byName(v).includes('microsoft zira'));
  if (tier1) return tier1;

  // Tier 2: Any en-IN or en-US voice
  const tier2 =
    voices.find((v) => normalizeLang(v.lang).startsWith('en-in')) ||
    voices.find((v) => normalizeLang(v.lang).startsWith('en-us'));
  if (tier2) return tier2;

  // Tier 3: Natural en-GB / en voice
  const tier3 =
    voices.find((v) => byName(v).includes('google uk english female')) ||
    voices.find((v) => isAnyEnglish(v.lang) && NATURAL_ENGLISH_TOKENS.some((t) => byName(v).includes(t)));
  if (tier3) return tier3;

  // Tier 4: Previously selected voice URI in memory if valid English
  if (selectedVoiceUriMemory) {
    const savedMatch = voices.find((v) => v.voiceURI === selectedVoiceUriMemory && isAnyEnglish(v.lang));
    if (savedMatch) return savedMatch;
  }

  return (
    voices.find((v) => isPreferredEnglishLocale(v.lang)) ||
    voices.find((v) => isTargetEnglishLocale(v.lang)) ||
    voices.find((v) => isAnyEnglish(v.lang)) ||
    null
  );
}

function bindVoicesChangedListener(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
    return null;
  }

  const synth = window.speechSynthesis;
  const refreshVoice = () => {
    try {
      const voices = synth.getVoices();
      const resolved = resolvePreferredEnglishVoice(voices);
      if (resolved) {
        cachedResolvedVoice = resolved;
        persistSelectedVoiceUri(resolved);
      }
      return resolved;
    } catch {
      return cachedResolvedVoice;
    }
  };

  if (!voicesChangedBound) {
    voicesChangedBound = true;
    try {
      synth.addEventListener?.('voiceschanged', refreshVoice);
      const prevOnVoicesChanged = synth.onvoiceschanged;
      synth.onvoiceschanged = (ev) => {
        refreshVoice();
        if (typeof prevOnVoicesChanged === 'function') {
          prevOnVoicesChanged.call(synth, ev);
        }
      };
    } catch {}
  }

  return refreshVoice();
}

/**
 * Registers a one-time global `pointerdown` / `keydown` listener on `window`
 * that silently warms up `window.speechSynthesis` on the user's first interaction
 * anywhere in the app so Chrome autoplay blocks never silence automated trade alerts.
 */
export function ensureVoiceAutoplayUnlock(): void {
  if (typeof window === 'undefined' || autoplayUnlockBound || autoplayUnlocked) return;
  if (!('speechSynthesis' in window) || !window.speechSynthesis) return;

  autoplayUnlockBound = true;
  bindVoicesChangedListener();

  const cleanup = () => {
    window.removeEventListener('pointerdown', handleFirstUserGesture, true);
    window.removeEventListener('keydown', handleFirstUserGesture, true);
  };

  function handleFirstUserGesture() {
    if (autoplayUnlocked) {
      cleanup();
      return;
    }
    autoplayUnlocked = true;
    cleanup();

    try {
      const synth = window.speechSynthesis;
      bindVoicesChangedListener();

      if (!synth.speaking && !synth.pending) {
        const warmup = new SpeechSynthesisUtterance('');
        const voice = cachedResolvedVoice || resolvePreferredEnglishVoice(synth.getVoices());
        if (voice) {
          warmup.voice = voice;
          warmup.lang = voice.lang || 'en-US';
        } else {
          warmup.lang = 'en-US';
        }
        warmup.volume = 0;
        warmup.rate = DEFAULT_VOICE_CADENCE.rate;
        warmup.pitch = DEFAULT_VOICE_CADENCE.pitch;

        activeUtterances.add(warmup);
        const release = () => {
          activeUtterances.delete(warmup);
        };
        warmup.onend = release;
        warmup.onerror = release;

        synth.speak(warmup);
      }
    } catch {
      // Non-fatal in headless or restricted environments
    }
  }

  window.addEventListener('pointerdown', handleFirstUserGesture, { once: true, capture: true });
  window.addEventListener('keydown', handleFirstUserGesture, { once: true, capture: true });
}

if (typeof window !== 'undefined') {
  hydrateAnnouncedEventIds();
  ensureVoiceAutoplayUnlock();
}

export function clearVoiceAlertQueue(): void {
  activeUtteranceToken += 1;
  speechQueue.length = 0;
  isProcessingQueue = false;
  activeUtterances.clear();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
}

function pumpVoiceQueue(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
    speechQueue.length = 0;
    isProcessingQueue = false;
    return;
  }

  if (isProcessingQueue) return;
  const nextItem = speechQueue.shift();
  if (!nextItem) return;

  isProcessingQueue = true;
  const { text, options } = nextItem;

  try {
    ensureVoiceAutoplayUnlock();
    const synth = window.speechSynthesis;
    const myToken = ++activeUtteranceToken;

    if (options.urgent) {
      synth.cancel();
    }
    synth.resume();

    const utterance = new SpeechSynthesisUtterance(text);
    const voices = synth.getVoices();
    const voice = resolvePreferredEnglishVoice(voices) || cachedResolvedVoice || bindVoicesChangedListener();

    if (voice) {
      cachedResolvedVoice = voice;
      utterance.voice = voice;
      utterance.lang = voice.lang || 'en-US';
      persistSelectedVoiceUri(voice);
    } else {
      utterance.lang = 'en-US';
    }

    utterance.volume = options.volume ?? DEFAULT_VOICE_CADENCE.volume;
    utterance.rate = options.rate ?? DEFAULT_VOICE_CADENCE.rate;
    utterance.pitch = options.pitch ?? DEFAULT_VOICE_CADENCE.pitch;

    activeUtterances.add(utterance);

    let finished = false;
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;

    const handleDone = (invokeCallback: boolean) => {
      if (safetyTimer) {
        clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      activeUtterances.delete(utterance);
      if (finished) return;
      finished = true;
      isProcessingQueue = false;
      if (invokeCallback && myToken === activeUtteranceToken) {
        options.onEnd?.();
      }
      if (speechQueue.length > 0) {
        setTimeout(pumpVoiceQueue, 120);
      }
    };

    // Guard against Chromium hanging onend on rapid queued utterances
    safetyTimer = setTimeout(() => handleDone(true), 12_000);

    utterance.onend = () => handleDone(true);
    utterance.onerror = (ev) => {
      const canceled = ev?.error === 'canceled' || ev?.error === 'interrupted';
      handleDone(!canceled);
    };

    synth.speak(utterance);
  } catch (err) {
    console.warn('[VoiceAlert] SpeechSynthesis error:', err);
    isProcessingQueue = false;
    if (speechQueue.length > 0) {
      setTimeout(pumpVoiceQueue, 150);
    }
  }
}

/**
 * Chrome-safe, English-only Web Speech API broadcaster with:
 * - Permanent sessionStorage-backed deduplication by `eventKey`
 * - 45s identical-text cooldown (unless `bypassCooldown`)
 * - Non-overlapping queue for rapid TP + Ladder updates
 * - Immediate preemption (`urgent: true`) ONLY for critical Stop-Loss / Kill Switch alerts
 */
export function speakVoiceAlert(
  text: string,
  eventKeyOrOptions?: string | VoiceAlertOptions,
  maybeOptions?: VoiceAlertOptions
): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) {
    return false;
  }

  hydrateAnnouncedEventIds();

  const options: VoiceAlertOptions =
    typeof eventKeyOrOptions === 'string'
      ? { ...(maybeOptions || {}), eventKey: eventKeyOrOptions }
      : (eventKeyOrOptions || maybeOptions || {});

  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleanText) return false;
  if (!options.force && !isVoiceAlertsEnabled()) return false;

  const now = Date.now();
  const normalizedTextKey = `text:${cleanText.toLowerCase()}`;
  const rawEventKey = options.eventKey ? String(options.eventKey).trim() : '';

  if (!options.bypassCooldown) {
    if (
      !shouldDispatchVoiceAlert({
        text: cleanText,
        eventKey: rawEventKey || undefined,
        force: options.force,
        bypassCooldown: options.bypassCooldown,
        nowMs: now,
      })
    ) {
      return false;
    }
    if (rawEventKey && hasAnnouncedVoiceEvent(rawEventKey)) {
      return false;
    }
    const lastSpokenAt = recentlySpokenMap.get(normalizedTextKey);
    if (lastSpokenAt !== undefined && now - lastSpokenAt < VOICE_DEDUPE_COOLDOWN_MS) {
      return false;
    }
  }

  for (const [k, ts] of recentlySpokenMap.entries()) {
    if (k.startsWith('text:') && now - ts >= VOICE_DEDUPE_COOLDOWN_MS) {
      recentlySpokenMap.delete(k);
    }
  }

  recentlySpokenMap.set(normalizedTextKey, now);
  if (rawEventKey) {
    markVoiceEventAnnounced(rawEventKey);
  }

  if (options.urgent) {
    speechQueue.length = 0;
    isProcessingQueue = false;
    speechQueue.unshift({ text: cleanText, options });
  } else {
    // Keep queue concise (max 6 pending notifications)
    if (speechQueue.length >= 6) {
      speechQueue.shift();
    }
    speechQueue.push({ text: cleanText, options });
  }

  pumpVoiceQueue();
  return true;
}

export function announceVoiceActivated(): boolean {
  autoplayUnlocked = true;
  return speakVoiceAlert(VOICE_ACTIVATED_PHRASE, { force: true, bypassCooldown: true, urgent: true });
}

export function announceTestVoice(): boolean {
  autoplayUnlocked = true;
  return speakVoiceAlert(
    'DeltaAI English voice alerts active. Order execution, stop loss, profit booking, and Profit Ladder notifications are online.',
    { force: true, bypassCooldown: true, urgent: true }
  );
}

export function formatVoiceSymbol(symbol: string): string {
  const raw = String(symbol || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (raw.endsWith('USDT')) return raw.slice(0, -1);
  if (raw.endsWith('USD')) return raw;
  return raw || 'BTCUSD';
}

export function formatVoicePrice(price?: number): string {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return '0';
  if (price >= 100) return Math.round(price).toLocaleString('en-US');
  if (price >= 1) {
    return Number(price.toFixed(2)).toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  }
  return Number(price.toFixed(4)).toString();
}

function formatVoiceUsd(usd: number): string {
  const abs = Math.abs(Number(usd || 0));
  if (!Number.isFinite(abs)) return '0';
  return abs >= 10 ? abs.toFixed(2).replace(/\.00$/, '') : abs.toFixed(2);
}

/**
 * 1. Order Execution (Entry Filled)
 * "Order executed. [PAIR] [LONG/SHORT], [QTY] contracts at [PRICE]."
 */
export function announceOrderExecuted(params: {
  eventId: string;
  pair: string;
  side: 'LONG' | 'SHORT' | string;
  qty: number;
  price: number;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const sideLabel = String(params.side || 'LONG').toUpperCase() === 'SHORT' ? 'Short' : 'Long';
  const qty = Math.max(1, Math.round(Math.abs(Number(params.qty || 1))));
  const priceStr = formatVoicePrice(params.price);
  return speakVoiceAlert(
    `Order executed. ${pair} ${sideLabel}, ${qty} contracts at ${priceStr}.`,
    { eventKey: params.eventId }
  );
}

/**
 * 2. Stop-Loss Hit
 * "Stop loss hit on [PAIR]. Net loss [USD] dollars."
 */
export function announceStopLossHit(params: {
  eventId: string;
  pair: string;
  lossUsd: number;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const lossStr = formatVoiceUsd(params.lossUsd);
  return speakVoiceAlert(
    `Stop loss hit on ${pair}. Net loss ${lossStr} dollars.`,
    { eventKey: params.eventId, urgent: true }
  );
}

/**
 * 3. Full Profit Booked
 * "Profit booked on [PAIR]. Net profit [USD] dollars."
 */
export function announceProfitBooked(params: {
  eventId: string;
  pair: string;
  profitUsd: number;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const profitStr = formatVoiceUsd(params.profitUsd);
  return speakVoiceAlert(
    `Profit booked on ${pair}. Net profit ${profitStr} dollars.`,
    { eventKey: params.eventId }
  );
}

/**
 * 4. Partial Profit Booked
 * "Partial profit booked on [PAIR] at [STAGE]. Realized [USD] dollars."
 */
export function announcePartialProfitBooked(params: {
  eventId: string;
  pair: string;
  stage: string;
  profitUsd: number;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const stage = String(params.stage || 'TP1').trim();
  const profitStr = formatVoiceUsd(params.profitUsd);
  return speakVoiceAlert(
    `Partial profit booked on ${pair} at ${stage}. Realized ${profitStr} dollars.`,
    { eventKey: params.eventId }
  );
}

/**
 * 5. 4-Stage Profit Ladder / Auto-Hedge Update
 * "Ladder stage update on [PAIR]. Step [01/02/03/04] active, stop loss moved to [NEW_SL]."
 */
export function announceLadderStageUpdate(params: {
  eventId: string;
  pair: string;
  stepLabel: string;
  newStopLoss: number;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  const slStr = formatVoicePrice(params.newStopLoss);
  return speakVoiceAlert(
    `Ladder stage update on ${pair}. ${params.stepLabel} active, stop loss moved to ${slStr}.`,
    { eventKey: params.eventId }
  );
}

/**
 * 6. Options 0.50 Delta Auto-Roll Executed
 * "Options delta roll executed on [PAIR]."
 */
export function announceOptionsDeltaRoll(params: {
  eventId: string;
  pair: string;
}): boolean {
  const pair = formatVoiceSymbol(params.pair);
  return speakVoiceAlert(`Options delta roll executed on ${pair}.`, {
    eventKey: params.eventId,
    urgent: true,
  });
}

